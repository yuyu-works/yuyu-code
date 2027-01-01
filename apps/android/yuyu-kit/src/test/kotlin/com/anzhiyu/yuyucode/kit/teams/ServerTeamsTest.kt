package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.URI
import java.net.URLEncoder
import java.util.UUID
import kotlin.coroutines.CoroutineContext

/** Whose teams a phone shows while people sign in and out, and servers are left and come back to. */
class ServerTeamsTest {
    @TempDir
    lateinit var folder: File

    /** Whether the server is the service that came with the app, and not a company's. */
    private var isHosted = false
    private val world by lazy { TeamWorld(mode = if (isHosted) 1 else 2) }
    private val lin = Person("Lin Xiao")
    private val tang = Person("Tang Tang")

    /** In no team. */
    private val zhou = Person("Zhou Yuan")
    private val desk = Gear(lin)
    private val team by lazy { world.team("Payments", desk) }
    private val other by lazy { world.team("Studio", desk) }
    private val phone = Gear(tang, kind = 2, model = "Pixel 9")
    private val secrets = MemorySecretStore()
    private val instanceId by lazy { TeamIds.text(world.instance) }
    private val server by lazy {
        if (isHosted) return@lazy ServerInstance.official().copy(origin = TeamWorld.ORIGIN)
        ServerInstance(
            key = ServerInstance.deriveCompanyKey(TeamWorld.ORIGIN, instanceId),
            instanceId = instanceId,
            origin = TeamWorld.ORIGIN,
            mode = InstanceMode.SELF_HOSTED,
            name = "Shanque",
        )
    }

    /** The whole server: its teams, what it says it is, and a sign-in for whoever its code names. */
    private inner class Server : AccountHttpFetcher {
        var asked = 0
        var says = document(server.mode)

        override suspend fun fetch(request: AccountHttpRequest): AccountHttpResponse {
            fun answer(body: String) = AccountHttpResponse(200, body.toByteArray())
            return when (URI(request.url).path) {
                "/api/oauth/token" -> {
                    val person = listOf(lin, tang, zhou).single { "code=${it.account}" in request.body!!.decodeToString() }
                    val token = "token-${UUID.randomUUID()}"
                    world.tokens[token] = person
                    answer("""{"access_token":"$token","refresh_token":"next-$token","expires_in":900}""")
                }
                "/api/v1/me" -> {
                    val person = world.tokens.getValue(request.headers.getValue("Authorization").removePrefix("Bearer "))
                    val account = """{"id":"${person.account}","email":"${person.account}@example.com"}"""
                    answer("""{"instanceId":"$instanceId","account":$account,"subscription":{"status":"none"}}""")
                }
                "/api/oauth/revoke" -> answer("{}")
                "/api/v1/instance" -> answer(says)
                else -> {
                    asked++
                    world.fetch(request)
                }
            }
        }
    }

    private fun document(mode: InstanceMode) = """
        {
          "schemaVersion": 1,
          "instanceId": "$instanceId",
          "mode": "${mode.rawValue}",
          "name": "Shanque",
          "identityProviders": [{"type":"oidc","issuer":"https://sso.example","start":"/api/auth/oidc/start"}],
          "endpoints": {"account":"${TeamWorld.ORIGIN}","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
          "minimumClientVersion": "0.1.0",
          "modules": ["account"],
          "egress": "${if (mode == InstanceMode.HOSTED) "hosted" else "internal"}",
          "recovery": "members-only",
          "receiptPk": "${TeamBytes.encode(world.server.receiptKeys.last())}"
        }
    """.trimIndent()

    private fun line(reached: Server = Server()) = ServerTeams.Line(
        account = YuyuAccount(
            service = AccountService(
                baseUrl = TeamWorld.ORIGIN,
                fetcher = reached,
                instanceMode = server.mode,
                expectedInstanceId = instanceId.takeUnless { isHosted },
                oidcStartPath = "/api/auth/oidc/start",
            ),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo(name = "Pixel 9", os = "Android 16", arch = "arm64-v8a", version = "1.0.0"),
            instanceKey = server.key,
            dispatcher = Dispatchers.Unconfined,
        ),
        fetcher = reached,
    )

    private suspend fun YuyuAccount.signInAs(person: Person) {
        val outcome = signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?code=${person.account}&state=$state&iss=" +
                URLEncoder.encode(TeamWorld.ORIGIN, "UTF-8")
        }
        check(outcome is AccountStatus.SignedIn) { "Not signed in: $outcome" }
    }

    private val teams by lazy { start() }

    private fun start(disk: CoroutineDispatcher = Dispatchers.Unconfined) = ServerTeams(
        server = server,
        directory = File(folder, "teams"),
        secrets = secrets,
        nowMs = { world.now },
        elapsedMs = { world.now },
        dispatcher = disk,
    )

    private fun CoroutineScope.follow(line: ServerTeams.Line): Job =
        launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) { teams.follow(line) }

    private val store get() = TeamStore(File(folder, "teams"), secrets)

    /** Has the phone let in to both teams. */
    private fun settle() {
        for (team in listOf(team, other)) {
            store.saveKeys(tang.account, team.id, TeamKeys(device = phone.keys))
            team.admit(phone)
        }
    }

    private fun ServerTeams.names() = directory.value?.state?.value?.teams?.map { it.name }
    private fun ServerTeams.reach() = directory.value?.state?.value?.reach

    @Test
    fun `teams go with whoever is signed in`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        // Nobody was ever signed in.
        assertNull(teams.directory.value)
        assertTrue(teams.isKnown.value)

        line.account.signInAs(tang)
        assertEquals(listOf("Payments", "Studio"), teams.names())
        assertEquals(TeamReach.ANSWERED, teams.reach())

        // What was read stays readable.
        line.account.signOut()
        assertEquals(listOf("Payments", "Studio"), teams.names())
        assertEquals(TeamReach.SIGN_IN, teams.reach())

        world.team("Lin Xiao's own", desk)
        line.account.signInAs(lin)
        assertEquals(listOf("Payments", "Studio", "Lin Xiao's own"), teams.names())
        assertTrue(teams.directory.value!!.state.value.teams.all { it.isManagedByMe })
        following.cancelAndJoin()

        // It is the last one's that is shown without a sign-in, also in an app that started anew.
        val restarted = start()
        restarted.load()
        assertEquals(lin.account, restarted.directory.value?.account)
        assertEquals(3, restarted.names()?.size)
        assertNotNull(store.keys(tang.account, team.id))
    }

    @Test
    fun `whoever comes back finds their teams, and hears of the ones that ended`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        line.account.signInAs(tang)
        line.account.signOut()
        line.account.signInAs(lin)
        assertEquals(lin.account, teams.directory.value?.account)
        following.cancelAndJoin()

        // Meanwhile the app started anew, and one of the teams went on without them.
        other.people.remove(tang.account)
        val restarted = start()
        val again = line()
        val back = launch(Dispatchers.Unconfined) { restarted.follow(again) }
        world.isOffline = true
        again.account.signInAs(tang)
        assertEquals(listOf("Payments", "Studio"), restarted.names())
        assertTrue(restarted.directory.value!!.state.value.teams.all { it.standing == TeamStanding.APPROVED })

        world.isOffline = false
        restarted.directory.value!!.refresh()
        assertEquals(listOf(null, TeamEnding.REMOVED), restarted.directory.value!!.state.value.teams.map { it.ending })
        assertNull(store.keys(tang.account, other.id))
        assertNotNull(store.keys(tang.account, team.id))
        back.cancelAndJoin()
    }

    @Test
    fun `the service that came with the app has teams as well`() = runTest {
        isHosted = true
        settle()
        val reached = Server()
        reached.says = document(InstanceMode.SELF_HOSTED)
        val line = line(reached)
        val following = follow(line)
        line.account.signInAs(tang)
        // It says that it is somebody else's.
        assertEquals(TeamReach.UNREACHABLE, teams.reach())
        assertTrue(teams.directory.value!!.state.value.teams.none { it.standing == TeamStanding.APPROVED })

        reached.says = document(InstanceMode.HOSTED)
        teams.directory.value!!.refresh()
        assertEquals(TeamReach.ANSWERED, teams.reach())
        assertEquals(listOf("Payments", "Studio"), teams.names())
        assertTrue(teams.directory.value!!.state.value.teams.all { it.standing == TeamStanding.APPROVED })
        following.cancelAndJoin()
    }

    @Test
    fun `whoever is signed in is shown, however long the last one's teams take to read`() = runTest {
        settle()
        store.keepLastAccount(tang.account)
        // Does the newest read first, so that one from before ends last.
        val reads = ArrayDeque<Runnable>()
        val disk = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) = reads.addLast(block)
        }
        val teams = start(disk)
        val reading = launch(Dispatchers.Unconfined) { teams.load() }
        reads.removeLast().run()
        assertFalse(teams.isKnown.value)

        val line = line()
        line.account.signInAs(lin)
        val following = launch(Dispatchers.Unconfined) { teams.follow(line) }
        while (reads.isNotEmpty()) reads.removeLast().run()
        assertTrue(reading.isCompleted)
        assertTrue(teams.isKnown.value)
        assertEquals(lin.account, teams.directory.value?.account)
        following.cancel()
    }

    @Test
    fun `nobody else's sign-in is used to ask about teams`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        line.account.signInAs(tang)
        val before = teams.directory.value!!
        line.account.signOut()
        line.account.signInAs(zhou)
        assertEquals(emptyList<String>(), teams.names())
        assertNotNull(line.account.accessToken())

        // A page that still shows the teams of before asks for news of them, and this person has none.
        before.refresh()
        assertEquals(TeamReach.SIGN_IN, before.state.value.reach)
        assertEquals(listOf(null, null), before.state.value.teams.map { it.ending })
        assertNotNull(store.keys(tang.account, team.id))
        following.cancelAndJoin()
    }

    @Test
    fun `a team preview cannot follow another account or a new login to the same directory`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        line.account.signInAs(tang)
        val shown = teams.directory.value!!
        val question = shown.checkLeave(team.id) as TeamLeave.Confirmation
        line.account.signOut()
        line.account.signInAs(lin)
        assertTrue(teams.directory.value!!.confirmLeave(question) is TeamLeave.Blocked)
        line.account.signOut()
        line.account.signInAs(tang)
        assertSame(shown, teams.directory.value)
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), shown.confirmLeave(question))
        assertFalse(world.asked.any { it.endsWith("/leave/confirm") })
        assertNotNull(store.keys(tang.account, team.id))
        following.cancelAndJoin()
    }

    @Test
    fun `signing back into the same account without changing directories still ends the preview`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        line.account.signInAs(tang)
        val shown = teams.directory.value!!
        val question = shown.checkLeave(team.id) as TeamLeave.Confirmation
        line.account.signOut()
        line.account.signInAs(tang)
        assertSame(shown, teams.directory.value)
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), shown.confirmLeave(question))
        assertFalse(world.asked.any { it.endsWith("/leave/confirm") })
        assertNotNull(store.keys(tang.account, team.id))
        following.cancelAndJoin()
    }

    @Test
    fun `a new login can refresh the same directory after an update request`() = runTest {
        settle()
        val line = line()
        val following = follow(line)
        line.account.signInAs(tang)
        val shown = teams.directory.value!!
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        world.instead = { path -> update.takeIf { path == "/teams" } }
        shown.refresh()
        assertTrue(shown.state.value.updateRequired)
        val mark = world.asked.size
        world.instead = { null }
        shown.refresh()
        assertEquals(mark, world.asked.size)

        line.account.signOut()
        line.account.signInAs(tang)
        assertSame(shown, teams.directory.value)
        assertFalse(shown.state.value.updateRequired)
        assertTrue(shown.state.value.teams.none { it.updateRequired })
        assertTrue(world.asked.drop(mark).any { team.id in it })
        following.cancelAndJoin()
    }

    @Test
    fun `a server is only asked while it is in use`() = runTest {
        settle()
        val first = Server()
        val left = line(first)
        val following = follow(left)
        left.account.signInAs(tang)
        val shown = teams.directory.value!!
        following.cancelAndJoin()
        val mark = first.asked
        shown.refresh()
        assertEquals(mark, first.asked)
        assertEquals(TeamReach.SIGN_IN, shown.state.value.reach)

        // Its certificate changed, or it is come back to: the same teams over a new connection.
        val second = Server()
        val again = line(second)
        val back = follow(again)
        again.account.signInAs(tang)
        assertSame(shown, teams.directory.value)
        assertEquals(TeamReach.ANSWERED, shown.state.value.reach)
        assertTrue(second.asked > 0)
        assertEquals(mark, first.asked)
        back.cancelAndJoin()
    }

    @Test
    fun `nothing is asked or kept after the server was removed`() = runTest {
        settle()
        val reached = Server()
        val line = line(reached)
        val following = follow(line)
        line.account.signInAs(tang)
        val shown = teams.directory.value!!

        teams.close()
        File(folder, "teams").deleteRecursively()
        val mark = reached.asked
        shown.refresh()
        shown.resync(team.id)
        shown.markRead(team.id, "1")
        line.account.signInAs(lin)
        assertEquals(mark, reached.asked)
        assertFalse(File(folder, "teams").exists())
        following.cancelAndJoin()
    }
}
