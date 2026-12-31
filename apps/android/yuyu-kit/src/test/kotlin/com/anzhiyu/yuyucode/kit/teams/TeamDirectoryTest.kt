package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

/** What a phone knows about the teams of one account, against a service with real records and keys. */
class TeamDirectoryTest {
    @Test
    fun copyingRequiresTheSameLiveVersionAndActiveScope() {
        val resource = TeamResourceView("r", 1, TeamResourceKind.SKILL, "Guide")
        val project = TeamProjectView("p", resources = listOf(resource))
        val view = TeamView("team", "Team", standing = TeamStanding.APPROVED, resources = listOf(resource), projects = listOf(project))
        val stop = TeamStop("paused", atMs = 1)
        assertTrue(view.canCopy(resource))
        assertTrue(view.canCopy(resource, "p"))
        assertFalse(view.copy(stop = stop).canCopy(resource))
        assertFalse(view.copy(ending = TeamEnding.LEFT).canCopy(resource))
        assertFalse(view.copy(projects = emptyList()).canCopy(resource, "p"))
        assertFalse(view.copy(projects = listOf(project.copy(stop = stop))).canCopy(resource, "p"))
        assertFalse(view.copy(projects = emptyList(), resources = listOf(resource.copy(version = 2))).canCopy(resource))
        assertFalse(view.copy(projects = listOf(project.copy(resources = emptyList()))).canCopy(resource, "p"))
    }

    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val tang = Person("Tang Tang")
    private val desk = Gear(lin, model = "MacBook Pro")
    private val team = world.team("Payments", desk)

    /** Tang Tang's, unless a test is about somebody else. */
    private val phone by lazy { WorldPhone(world, tang, folder) }
    private val rules = UUID.randomUUID().toString()
    private val checklist = UUID.randomUUID().toString()

    /** Lets the phone in, with a project and something shared in it and in the whole team. */
    private fun settle(): WorldProject {
        phone.identify(team)
        team.admit(phone.gear)
        val project = team.project("Settlement")
        project.place(tang)
        project.repository("https://git.example.com/pay/settlement", branch = "main")
        val shared = team.records.resource(desk, checklist, "Release checklist", "Check twice.", kind = 2)
        val own = project.records.resource(desk, rules, "Settlement rules", "Round half up.", summary = "Now with rounding")
        project.activate(Triple(rules, false, own), Triple(checklist, true, shared))
        return project
    }

    private val state get() = phone.app.state.value
    private val view get() = phone.view(team)

    /** Has [answer] come once in place of the service's own, to the next request for [part]. True once it did. */
    private fun once(part: String, answer: AccountHttpResponse): () -> Boolean {
        var isLeft = true
        world.instead = { path -> answer.takeIf { isLeft && part in path }?.also { isLeft = false } }
        return { !isLeft }
    }

    private fun askedSince(mark: Int, part: String): Int = world.asked.drop(mark).count { part in it }

    private fun viewOf(project: WorldProject) = view.projects.single { it.id == project.id }

    /** What is shown apart from why nothing new is taken. */
    private fun TeamView.withoutStops() = copy(stop = null, projects = projects.map { it.copy(stop = null) })

    @Test
    fun `a team is read, checked and shown`() = runTest {
        settle()
        phone.app.refresh()

        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(TeamRowState.ORDINARY, view.rowState(state.reach))
        assertEquals("Payments", view.name)
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertEquals(TeamAccess.READY, view.access)
        assertEquals(TeamRole.MEMBER, view.role)
        assertEquals(world.now, view.savedAtMs)
        assertEquals(0, view.rejected)
        assertFalse(view.isFilling)
        assertEquals(listOf("Lin Xiao" to TeamRole.OWNER, "Tang Tang" to TeamRole.MEMBER), view.members.map { it.name to it.role })
        assertEquals(listOf(1, 1), view.members.map { it.deviceCount })
        assertEquals(listOf(false, true), view.members.map { it.isMe })

        val project = view.projects.single()
        assertEquals("Settlement", project.name)
        assertEquals(TeamRepositoryView("https://git.example.com/pay/settlement", "main"), project.repository)
        assertEquals(listOf("Lin Xiao"), project.leads.map { it.name })
        assertEquals(setOf(lin.account, tang.account), project.members.map { it.account }.toSet())
        assertEquals(listOf("Settlement rules", "Release checklist"), project.resources.map { it.name })
        assertEquals(listOf(null, "Now with rounding"), view.resources.map { it.summary })
        assertEquals(listOf(TeamResourceKind.PROMPT, TeamResourceKind.SKILL), view.resources.map { it.kind })
        assertEquals("Round half up.", phone.text(team, project.resources[0]))
        assertEquals("Check twice.", phone.text(team, project.resources[1]))

        val device = view.devices.single()
        assertTrue(device.isThisPhone)
        assertEquals("Pixel 9", device.model)
        assertEquals("Lin Xiao", device.approvedBy)
        assertEquals(TeamIdentity.fingerprint(phone.gear.keys.keys()), device.fingerprint)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a phone that was not let in asks for nothing sealed`() = runTest {
        settle()
        val visitor = Person("Zhou Yuan")
        team.people[visitor.account] = visitor
        val phone = WorldPhone(world, visitor, File(folder, "visitor"))
        phone.app.refresh()

        val view = phone.view(team)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(TeamRowState.NOT_APPROVED, view.rowState(phone.app.state.value.reach))
        assertEquals(setOf("Lin Xiao", "Tang Tang", "Zhou Yuan"), view.members.map { it.name }.toSet())
        assertTrue(view.projects.isEmpty() && view.resources.isEmpty())
        assertEquals(0, askedSince(0, "/envelopes/") + askedSince(0, "/resources") + askedSince(0, "/versions/"))
        assertNull(view.stop)
    }

    @Test
    fun `without a network everything stays as it was read, also after a restart`() = runTest {
        val project = settle()
        // One of each was taken back, so there is a list of those to keep as well.
        val old = UUID.randomUUID().toString()
        project.records.resource(desk, old, "Old rules", "Round down.")
        project.records.withdraw(desk, Triple(old, false, 1))
        team.records.withdraw(desk, Triple(checklist, true, 1))
        phone.app.refresh()
        val read = view
        assertEquals(listOf("Settlement rules"), read.projects.single().resources.map { it.name })
        assertEquals(listOf("Settlement rules"), read.resources.map { it.name })

        world.isOffline = true
        repeat(2) {
            phone.app.refresh()
            assertEquals(read, view)
            assertEquals(TeamRowState.UNREACHABLE, view.rowState(state.reach))
        }
        phone.restart()
        phone.app.load()
        assertEquals(read, view)
        phone.app.refresh()
        assertEquals(read, view)
        assertEquals(TeamRowState.UNREACHABLE, view.rowState(state.reach))
        assertEquals("Round half up.", phone.text(team, view.resources.first { it.id == rules }))

        world.isOffline = false
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(read, view)
        assertEquals(TeamRowState.ORDINARY, view.rowState(state.reach))
        // It goes on from its last record, and opens nothing twice.
        assertEquals(0, askedSince(mark, "/chain/from/0") + askedSince(mark, "/versions/") + askedSince(mark, "/envelopes/"))
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `one answer from somebody else changes nothing`() = runTest {
        val project = settle()
        phone.app.refresh()
        val read = view
        val parts = listOf(
            "/teams", "/teams/${team.id}/chain/", "/teams/${team.id}/members", "/teams/${team.id}/projects", "/teams/${team.id}/devices",
            "/devices/requests", "/projects/${project.id}/chain/", "/teams/${team.id}/resources", "/projects/${project.id}/resources",
        )
        val answers = listOf(
            TeamWorld.foreign(404),
            TeamWorld.foreign(403),
            TeamWorld.foreign(200),
            TeamWorld.foreign(502),
            // The service itself, in trouble.
            TeamWorld.refusal(503, "unavailable"),
        )
        for (part in parts) for (answer in answers) {
            val wasAsked = once(part, answer)
            phone.app.refresh()
            val case = "$part HTTP ${answer.statusCode}"
            assertTrue(wasAsked(), case)
            assertEquals(read, view, case)
            assertEquals(TeamReach.UNREACHABLE, state.reach, case)
            assertNotNull(phone.keys(team)!!.of(project.id)[project.records.state.epoch], case)

            phone.app.refresh()
            assertEquals(read, view, case)
            assertEquals(TeamReach.ANSWERED, state.reach, case)
        }
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a team waiting to read its members does not defer other teams`() = runTest {
        settle()
        val other = world.team("Design", desk)
        phone.identify(other)
        other.admit(phone.gear)
        val limited = "/teams/${team.id}/members"
        val available = "/teams/${other.id}/members"
        world.instead = { if (it.endsWith(limited)) TeamWorld.tooMany(90) else null }
        repeat(2) { phone.app.refresh() }
        assertEquals(1, world.asked.count { it.endsWith(limited) })
        assertEquals(2, world.asked.count { it.endsWith(available) })
    }

    @Test
    fun `a service that was asked enough for now is not out of reach`() = runTest {
        val project = settle()
        val limited = TeamWorld.refusal(429, "rate_limited")
        // The list of teams was never there, which is not the same as none.
        once("/teams", limited)
        phone.app.refresh()
        assertEquals(TeamsState(isLoaded = true), state)

        phone.app.refresh()
        val read = view
        val parts = listOf(
            "/teams", "/teams/${team.id}/chain/", "/teams/${team.id}/members", "/teams/${team.id}/projects", "/teams/${team.id}/devices",
            "/devices/requests", "/projects/${project.id}/chain/", "/teams/${team.id}/resources", "/projects/${project.id}/resources",
        )
        for (part in parts) {
            val wasAsked = once(part, limited)
            val mark = world.asked.size
            phone.app.refresh()
            assertTrue(wasAsked(), part)
            // Only the request list is independent of the rest of the reading.
            if (part == "/devices/requests") {
                assertEquals(1, world.asked.drop(mark).count { part in it })
                assertTrue(world.asked.drop(mark).any { it.endsWith("/projects/${project.id}/resources") })
            } else {
                assertTrue(part in world.asked.last(), part)
            }
            assertTrue(world.asked.size > mark, part)
            assertEquals(TeamReach.ANSWERED, state.reach, part)
            assertEquals(read, view, part)
        }

        world.isOffline = true
        phone.app.refresh()
        assertEquals(TeamReach.UNREACHABLE, state.reach)
        world.isOffline = false
        once("/teams", limited)
        phone.app.refresh()
        assertEquals(TeamReach.UNKNOWN, state.reach)
        assertEquals(read, view)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a reading that has asked enough goes on in the next one`() = runTest {
        settle()
        repeat(120) { team.records.resource(desk, UUID.randomUUID().toString(), "Prompt $it", "Text $it.", kind = 2) }
        val other = world.team("Support", desk)
        phone.identify(other)
        other.admit(phone.gear)

        // The service takes 120 requests a minute from a sign-in, and other parts of the app ask it as well.
        phone.app.refresh()
        assertEquals(100, world.asked.size)
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals("Settlement", view.projects.single().name)
        assertFalse(view.areResourcesRead)
        assertEquals(TeamStanding.UNKNOWN, phone.view(other).standing)

        // What had no turn comes first.
        val mark = world.asked.size
        phone.app.refresh()
        assertTrue(world.asked[mark + 1].startsWith("/teams/${other.id}/"))
        assertTrue(world.asked.size - mark < 100)
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(TeamStanding.APPROVED, phone.view(other).standing)
        assertTrue(view.areResourcesRead)
        assertEquals(122, view.resources.size)

        // Checking again is about the records, and asks for nothing that was opened already.
        val again = world.asked.size
        phone.app.resync(team.id)
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(1, askedSince(again, "/teams/${team.id}/chain/from/0"))
        assertEquals(0, askedSince(again, "/versions/"))
        assertEquals(122, view.resources.size)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a first reading that was cut off goes on where it was`() = runTest {
        settle()
        // Two pages of the team's record come, and then the network is gone.
        world.instead = { path -> if ("/members" in path) TeamWorld.foreign(502) else null }
        phone.app.refresh()
        assertEquals(TeamReach.UNREACHABLE, state.reach)
        assertNull(view.savedAtMs)

        world.instead = { null }
        phone.restart()
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(0, askedSince(mark, "/teams/${team.id}/chain/from/0"))
        assertEquals("Settlement", view.projects.single().name)
    }

    @Test
    fun `a key that was not asked for yet is not said to be missing`() = runTest {
        settle()
        world.instead = { path -> if ("/envelopes/" in path) TeamWorld.foreign(502) else null }
        phone.app.refresh()
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertEquals(TeamAccess.UNREAD, view.access)

        world.instead = { null }
        phone.app.refresh()
        assertEquals(TeamAccess.READY, view.access)
    }

    // Leaving.

    @Test
    fun `an account that was taken out of a team keeps nothing of it`() = runTest {
        settle()
        val other = world.team("Support", desk)
        phone.identify(other)
        other.admit(phone.gear)
        phone.app.refresh()
        assertTrue(phone.keys(team)!!.projects.isNotEmpty())

        team.people.remove(tang.account)
        phone.app.refresh()
        val left = TeamView(team.id, "Payments", ending = TeamEnding.REMOVED)
        assertEquals(left, view)
        assertEquals(TeamRowState.ENDED, view.rowState(state.reach))
        assertNull(phone.keys(team))
        assertEquals(listOf(TeamSession.STATE), phone.files(team))
        assertEquals(TeamStanding.APPROVED, phone.view(other).standing)
        assertNotNull(phone.keys(other)!!.team[other.records.state.epoch])

        phone.restart()
        phone.app.load()
        assertEquals(left, view)
        phone.app.forget(team.id)
        phone.restart()
        phone.app.load()
        assertEquals(listOf(other.id), state.teams.map { it.id })
    }

    @Test
    fun `neither the list nor the team alone takes it from the phone`() = runTest {
        settle()
        phone.app.refresh()
        val read = view

        world.instead = { path -> TeamWorld.answer { putJsonArray("teams") {} }.takeIf { path == "/teams" } }
        phone.app.refresh()
        assertEquals(read, view)
        world.instead = { path -> TeamWorld.refusal(404, "not_found").takeIf { path != "/teams" } }
        phone.app.refresh()
        assertEquals(read, view)
        // The list is without it, and something on the way refuses the rest.
        world.instead = { path -> if (path == "/teams") TeamWorld.answer { putJsonArray("teams") {} } else TeamWorld.foreign(404) }
        phone.app.refresh()
        assertEquals(read, view)

        world.instead = { null }
        phone.app.refresh()
        assertEquals(read, view)
        assertNotNull(phone.keys(team))
    }

    @Test
    fun `a phone that was taken out clears its keys and what it read`() = runTest {
        settle()
        phone.app.refresh()
        val other = Gear(tang, model = "ThinkPad")
        team.add(other, by = phone.gear)
        team.revoke(phone.gear, by = other)
        phone.app.refresh()

        assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.REVOKED), view)
        assertNull(phone.keys(team))
        assertEquals(listOf(TeamSession.STATE), phone.files(team))

        // The account is still in the team, and could have the phone let in again.
        phone.app.refresh()
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(TeamRowState.NOT_APPROVED, view.rowState(state.reach))
        assertTrue(view.projects.isEmpty() && view.resources.isEmpty())
        assertNull(phone.keys(team))
    }

    @Test
    fun `the records say how it ended`() = runTest {
        val endings = listOf(1L to TeamEnding.REMOVED, 2L to TeamEnding.SUSPENDED, 3L to TeamEnding.SUSPENDED)
        for ((reason, ending) in endings) {
            val person = Person("Zhou Yuan")
            val phone = WorldPhone(world, person, File(folder, "reason-$reason"))
            phone.identify(team)
            team.admit(phone.gear)
            phone.app.refresh()
            assertNotNull(phone.keys(team)!!.team[team.records.state.epoch])

            team.remove(person, reason = reason)
            phone.app.refresh()
            val over = TeamView(team.id, "Payments", ending = ending)
            assertEquals(over, phone.view(team))
            assertEquals(TeamRowState.ENDED, phone.view(team).rowState(phone.app.state.value.reach))
            assertNull(phone.keys(team))
            assertEquals(listOf(TeamSession.STATE), phone.files(team))

            // It stays said while the server has the account out as well.
            team.people.remove(person.account)
            phone.app.refresh()
            assertEquals(over, phone.view(team))

            // Back in, it starts anew, and the phone has to be let in again.
            team.people[person.account] = person
            phone.app.refresh()
            assertNull(phone.view(team).ending)
            assertEquals(TeamStanding.NOT_APPROVED, phone.view(team).standing)
        }
    }

    @Test
    fun `a phone that is back before the records had it out knows that its former device is of no use`() = runTest {
        settle()
        phone.app.refresh()
        assertFalse(view.devices.single().isLost)
        team.people.remove(tang.account)
        phone.app.refresh()
        assertEquals(TeamEnding.REMOVED, view.ending)

        team.people[tang.account] = tang
        phone.app.refresh()
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(TeamIds.text(phone.gear.id), view.devices.single().id)
        assertTrue(view.devices.single().isLost)
    }

    @Test
    fun `a stopped team lets go of a phone that was taken out`() = runTest {
        settle()
        team.records.withdraw(desk, Triple(checklist, true, 1))
        team.records.items.remove("withdrawals/versions/1")
        phone.app.refresh()
        assertEquals("invalid_object", view.stop?.reason)
        assertNotNull(phone.keys(team))

        team.revoke(phone.gear)
        phone.app.refresh()
        assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.REVOKED), view)
        assertNull(phone.keys(team))
    }

    @Test
    fun `records without this phone are no proof that it was taken out`() = runTest {
        team.people[tang.account] = tang
        phone.identify(team)
        phone.app.refresh()
        assertNull(view.ending)
        assertEquals(TeamStop(TeamSync.DEVICE_MISSING, null, world.now, isAnotherRecord = true), view.stop)
        assertNotNull(phone.keys(team)?.device)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `refresh after readmission finishes clearing before opening the team`() = runTest {
        settle()
        phone.app.refresh()
        team.people.remove(tang.account)
        phone.secrets.isStuck = true
        phone.app.refresh()
        assertEquals(TeamDirectory.STATE_DAMAGED, view.stop?.reason)

        team.people[tang.account] = tang
        phone.app.refresh()
        assertTrue(view.projects.isEmpty())
        assertNotNull(view.stop)
        phone.secrets.isStuck = false
        phone.app.refresh()
        assertNull(phone.keys(team))
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertTrue(view.projects.isEmpty())
        assertTrue(view.devices.single().isLost)
    }

    @Test
    fun `clearing goes on until everything is gone`() = runTest {
        settle()
        phone.app.refresh()
        team.people.remove(tang.account)
        phone.secrets.isStuck = true
        phone.app.refresh()
        // It is over for the pages at once, and does not count as over before the keys are gone.
        assertTrue(view.projects.isEmpty())
        assertNull(view.ending)
        assertEquals(TeamDirectory.STATE_DAMAGED, view.stop?.reason)
        // What was found out before a restore stands.
        world.isRestoring = true
        phone.app.refresh()
        assertFalse(view.isRestoring)
        assertEquals(TeamDirectory.STATE_DAMAGED, view.stop?.reason)
        world.isRestoring = false

        // Taken back into the team, nothing of before comes back.
        team.people[tang.account] = tang
        phone.app.resync(team.id)
        assertTrue(view.projects.isEmpty())
        assertNotNull(view.stop)
        team.people.remove(tang.account)

        phone.restart()
        phone.app.load()
        assertNull(view.ending)
        assertNotNull(view.stop)
        assertTrue(view.projects.isEmpty())

        phone.secrets.isStuck = false
        phone.restart()
        phone.app.load()
        assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.REMOVED), view)
        assertNull(phone.keys(team))
        assertEquals(listOf(TeamSession.STATE), phone.files(team))
    }

    @Test
    fun `the owner's phone keeps a team that the server has lost`() = runTest {
        val phone = WorldPhone(world, lin, folder)
        phone.identify(team)
        team.add(phone.gear, by = desk)
        team.project("Settlement").records.handOverAll(phone.gear)
        phone.app.refresh()
        val keys = phone.keys(team)!!
        assertEquals("Settlement", phone.view(team).projects.single().name)

        world.teams.remove(team.id)
        world.isRestoring = true
        phone.app.refresh()
        assertTrue(phone.view(team).isRestoring)
        assertNull(phone.view(team).stop)
        // Nobody else can bring it back once that is over.
        world.isRestoring = false
        repeat(2) { phone.app.refresh() }
        val view = phone.view(team)
        assertNull(view.ending)
        assertFalse(view.isRestoring)
        assertEquals(TeamStop(TeamSync.TEAM_MISSING, null, world.now, isAnotherRecord = true), view.stop)
        assertEquals("Settlement", view.projects.single().name)
        assertEquals(keys.team.keys, phone.keys(team)!!.team.keys)
        assertTrue(world.alarms.isEmpty())

        world.teams[team.id] = team
        phone.app.refresh()
        assertNotNull(phone.view(team).stop)
        phone.app.resync(team.id)
        assertNull(phone.view(team).stop)
        assertEquals("Settlement", phone.view(team).projects.single().name)
    }

    @Test
    fun `a restore in the list does not hide removal from another team`() = runTest {
        settle()
        val other = world.team("Support", desk)
        phone.identify(other)
        other.admit(phone.gear)
        phone.app.refresh()
        val read = view

        team.isRestoring = true
        team.records.loseFrom(1)
        world.teams.remove(other.id)
        phone.app.refresh()
        assertEquals(read.copy(isRestoring = true), view)
        assertEquals(TeamView(other.id, "Support", ending = TeamEnding.REMOVED), phone.view(other))
        assertNull(phone.keys(other))
        assertTrue(world.alarms.isEmpty())
    }

    private fun pauseTeamReads() {
        world.instead = { path ->
            TeamWorld.refusal(409, "restore_replay_mode").takeIf { path.startsWith("/teams/${team.id}/chain/") }
        }
    }

    @Test
    fun `a restore before the first record never shows a removal`() = runTest {
        team.people[tang.account] = tang
        pauseTeamReads()
        val endings = mutableListOf<TeamEnding>()
        backgroundScope.launch(Dispatchers.Unconfined) {
            phone.app.state.collect { state -> endings.addAll(state.teams.mapNotNull { it.ending }) }
        }
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertTrue(view.isRestoring)
        assertNull(view.stop)
        assertTrue(endings.isEmpty())
        assertEquals(listOf(TeamSession.STATE), phone.files(team))

        phone.restart()
        phone.app.load()
        assertTrue(view.isRestoring)
        assertNull(view.ending)
        once("/teams/${team.id}/chain/", TeamWorld.refusal(409, "not_initialized"))
        phone.app.resync(team.id)
        assertTrue(view.isRestoring)
        team.people.remove(tang.account)
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertNull(view.ending)
        team.people[tang.account] = tang
        world.instead = { null }
        phone.app.refresh()
        assertFalse(view.isRestoring)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
    }

    @Test
    fun `a shorter chain keeps the last restore time until the records catch up`() = runTest {
        checkRestoreWhileBehind(recordsLeft = 1)
    }

    @Test
    fun `not_initialized keeps the last restore time until the records catch up`() = runTest {
        checkRestoreWhileBehind(recordsLeft = 0)
    }

    private suspend fun checkRestoreWhileBehind(recordsLeft: Int) {
        settle()
        phone.app.refresh()
        val keys = phone.keys(team)!!.encoded()
        fun missingAt() = SavedTeam.decode(phone.store.read(tang.account, team.id, TeamSession.STATE)!!).missingAtMs

        team.people.remove(tang.account)
        pauseTeamReads()
        phone.app.refresh()
        world.now += 60_000
        phone.app.refresh()
        val last = world.now
        assertEquals(last, missingAt())

        world.now += 60_000
        world.instead = { null }
        team.people[tang.account] = tang
        val catchUp = team.records.loseFrom(recordsLeft)
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(1, askedSince(mark, "/teams/${team.id}/chain/"))
        assertEquals(last, missingAt())

        team.people.remove(tang.account)
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertTrue(keys.contentEquals(phone.keys(team)?.encoded()))
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))
        assertEquals(last, missingAt())

        catchUp()
        team.people[tang.account] = tang
        phone.app.refresh()
        assertNull(missingAt())
        assertFalse(view.isRestoring)
    }

    @Test
    fun `unreadable state keeps the keys and records of a missing team on restart`() = runTest {
        val project = settle()
        phone.app.refresh()
        val keys = phone.keys(team)!!.encoded()
        val records = listOf(TeamSession.TEAM_RECORDS, TeamSession.PROJECT_RECORDS + project.id)
            .associateWith { phone.store.read(tang.account, team.id, it)!! }
        team.people.remove(tang.account)
        pauseTeamReads()
        phone.app.refresh()
        assertTrue(view.isRestoring)

        world.instead = { null }
        val file = phone.file(team, TeamSession.STATE)
        val damage = "damaged".toByteArray()
        file.writeBytes(damage)
        phone.restart()
        phone.app.refresh()
        assertEquals(TeamDirectory.STATE_DAMAGED, view.stop?.reason)
        assertNull(view.ending)
        assertTrue(keys.contentEquals(phone.keys(team)?.encoded()))
        assertTrue(damage.contentEquals(file.readBytes()))
        for ((name, bytes) in records) assertTrue(bytes.contentEquals(phone.store.read(tang.account, team.id, name)))
    }

    @Test
    fun `a missing team waits a week from its last restore reply across logins and restarts`() = runTest {
        val project = settle()
        phone.app.refresh()
        val waiting = view.copy(isRestoring = true)
        val keys = phone.keys(team)!!.encoded()
        val ledgers = listOf(TeamSession.TEAM_RECORDS, TeamSession.PROJECT_RECORDS + project.id)
            .associateWith { phone.store.read(tang.account, team.id, it)!! }
        val day = 24 * 3_600_000L
        team.people.remove(tang.account)
        pauseTeamReads()
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(waiting, view)
        // The team's own answer suffices without probing the whole server.
        assertEquals(1, world.asked.drop(mark).count { it == "/teams" })
        world.now += 2 * day
        phone.app.refresh()
        val last = world.now
        phone.signIn.isSignedIn = false
        phone.app.refresh()
        assertEquals(TeamReach.SIGN_IN, state.reach)
        assertEquals(waiting, view)

        world.instead = { null }
        val other = WorldPhone(world, lin, folder)
        other.app.refresh()
        assertFalse(other.view(team).isRestoring)
        phone.signIn.isSignedIn = true
        phone.restart()
        phone.app.load()
        assertEquals(waiting, view)
        assertTrue(keys.contentEquals(phone.keys(team)!!.encoded()))
        for ((name, records) in ledgers) assertTrue(records.contentEquals(phone.store.read(tang.account, team.id, name)))
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))

        // A list that briefly includes the team cannot settle membership without its records.
        team.people[tang.account] = tang
        once("/teams/${team.id}/chain/", TeamWorld.foreign(502))
        phone.app.refresh()
        assertEquals(waiting, view)
        team.people.remove(tang.account)
        phone.restart()
        world.now = last + 7 * day - 10 * 60_000L
        phone.app.refresh()
        assertEquals(waiting, view)
        world.now = last + 7 * day - 1
        phone.app.refresh()
        assertEquals(waiting, view)
        assertTrue(keys.contentEquals(phone.keys(team)!!.encoded()))
        world.now++
        phone.app.refresh()
        assertEquals(TeamEnding.REMOVED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `a signed removal counts even in the week after the team was restored`() = runTest {
        settle()
        phone.app.refresh()
        team.people.remove(tang.account)
        pauseTeamReads()
        phone.app.refresh()
        assertTrue(view.isRestoring)
        world.instead = { null }
        team.people[tang.account] = tang
        team.remove(tang)
        phone.app.refresh()
        assertEquals(TeamEnding.REMOVED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `whoever came after the backup keeps the keys until the team is back`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        val keys = phone.keys(team)!!
        fun assertKept(expected: TeamView) {
            assertEquals(expected, view)
            assertEquals(keys.team.keys, phone.keys(team)!!.team.keys)
            assertEquals(keys.projects.keys, phone.keys(team)!!.projects.keys)
        }

        // The server does not have the account in the team, and nothing it says tells why.
        team.people.remove(tang.account)
        val answers = listOf(
            TeamWorld.refusal(429, "rate_limited") to TeamReach.ANSWERED,
            TeamWorld.refusal(403, "forbidden") to TeamReach.UNREACHABLE,
            TeamWorld.refusal(409, "team_conflict") to TeamReach.UNREACHABLE,
            TeamWorld.foreign(400) to TeamReach.UNREACHABLE,
            TeamWorld.foreign(409) to TeamReach.UNREACHABLE,
            TeamWorld.answer { put("id", team.id) } to TeamReach.UNREACHABLE,
        )
        for ((answer, reach) in answers) {
            world.toNoName = answer
            phone.app.refresh()
            assertEquals(reach, state.reach)
            assertKept(read)
        }

        world.toNoName = null
        world.isRestoring = true
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertKept(read.copy(isRestoring = true))
        phone.app.resync(team.id)
        assertKept(read.copy(isRestoring = true))

        // It takes changes again, and the records of the team are still to come.
        world.isRestoring = false
        phone.restart()
        phone.app.refresh()
        assertKept(read.copy(isRestoring = true))
        team.people[tang.account] = tang
        phone.app.refresh()
        assertKept(read)

        // With the team back, being taken out counts at once again.
        team.people.remove(tang.account)
        phone.app.refresh()
        assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.REMOVED), view)
        assertNull(phone.keys(team))
    }

    @Test
    fun `cancelling a refresh while the list is in flight stops the team reads`() = runTest {
        settle()
        val pass = launch(start = CoroutineStart.LAZY) { phone.app.refresh() }
        world.waits = { _, path -> if (path == "/teams") pass.cancel() }
        pass.join()
        assertEquals(listOf("/teams"), world.asked)
        world.waits = { _, _ -> }
        phone.app.refresh()
        assertEquals(TeamStanding.APPROVED, view.standing)
    }

    private val week = 7 * 24 * 3_600_000L

    private suspend fun missingAfterRestore() {
        settle()
        phone.app.refresh()
        team.people.remove(tang.account)
        pauseTeamReads()
        phone.app.refresh()
        world.instead = { null }
        assertTrue(view.isRestoring)
    }

    @Test
    fun `changing the date neither advances a timed retry nor ends restore protection`() = runTest {
        missingAfterRestore()
        val keys = phone.keys(team)!!.encoded()
        world.now += 60_000L
        phone.wallOffsetMs = week + 24 * 3_600_000L
        world.asked.clear()
        phone.app.refresh(timed = true)
        assertEquals(listOf("/teams"), world.asked)
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertTrue(keys.contentEquals(phone.keys(team)?.encoded()))
        phone.wallOffsetMs = -2 * week
        phone.app.refresh()
        phone.wallOffsetMs = 0
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))
    }

    @Test
    fun `a full week of elapsed time ends protection even with the date set back`() = runTest {
        missingAfterRestore()
        world.now += week - 1
        phone.wallOffsetMs = -week
        phone.app.refresh()
        assertTrue(view.isRestoring)
        world.now++
        phone.app.refresh()
        assertEquals(TeamEnding.REMOVED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `an expired saved restore needs another absence ten minutes after the first on this run`() = runTest {
        missingAfterRestore()
        phone.wallOffsetMs = 2 * week
        phone.restart()
        phone.app.load()
        world.now += 30 * 60_000L
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertNotNull(phone.keys(team))
        world.now += 10 * 60_000L - 1
        phone.app.refresh()
        assertNotNull(phone.keys(team))
        world.now++
        phone.app.refresh()
        assertEquals(TeamEnding.REMOVED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `a future restore date is corrected on load and a later date change does not shorten the week`() = runTest {
        missingAfterRestore()
        phone.wallOffsetMs = -2 * week
        phone.restart()
        phone.app.load()
        val saved = SavedTeam.decode(phone.store.read(tang.account, team.id, TeamSession.STATE)!!)
        assertEquals(world.now + phone.wallOffsetMs, saved.missingAtMs)
        phone.wallOffsetMs = 0
        phone.app.refresh()
        world.now += 10 * 60_000L
        phone.app.refresh()
        assertTrue(view.isRestoring)
        assertNotNull(phone.keys(team))
    }

    @Test
    fun `a team that is not back a week after a restore is over`() = runTest {
        settle()
        phone.app.refresh()
        world.isRestoring = true
        team.people.remove(tang.account)
        phone.app.refresh()
        world.isRestoring = false
        val seen = world.now
        for ((days, ending) in listOf(6 to null, 8 to TeamEnding.REMOVED)) {
            world.now = seen + days * 24 * 3_600_000L
            phone.app.refresh()
            assertEquals(ending, view.ending)
            assertEquals(ending == null, phone.keys(team) != null)
        }
    }

    @Test
    fun `records that took this phone out count during a restore as well`() = runTest {
        settle()
        phone.app.refresh()
        world.isRestoring = true
        team.revoke(phone.gear)
        phone.app.refresh()
        assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.REVOKED), view)
        assertNull(phone.keys(team))
    }

    @Test
    fun `a project that is still being put back stays as it was`() = runTest {
        val project = settle()
        val other = team.project("Checkout")
        other.place(tang)
        phone.app.refresh()
        val read = view
        val keys = phone.keys(team)!!.projects.keys

        // The team is complete again. One project lacks its last records, and the other is not there at all.
        team.isRestoring = true
        project.records.loseFrom(2)
        team.projects.remove(other.id)
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(read.copy(isRestoring = true, projectCount = 1, areResourcesRead = false), view)
        // Not even its first record is there.
        project.records.loseFrom(0)
        phone.app.refresh()
        assertEquals(read.projects, view.projects)
        assertEquals(keys, phone.keys(team)!!.projects.keys)
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))
        // The last record is named before it is there, of the project and then of the team.
        for (chain in listOf("/teams/${team.id}/projects/${project.id}/chain/", "/teams/${team.id}/chain/")) {
            val mark = world.asked.size
            world.instead = { path -> TeamWorld.naming(ChainHead(99, ByteArray(32))).takeIf { path.startsWith(chain) } }
            phone.app.refresh()
            assertTrue(askedSince(mark, chain) > 0)
            assertNull(view.stop)
            assertEquals(read.projects, view.projects)
        }
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a server that went back to a backup and does not say so takes no project from the phone`() = runTest {
        settle()
        val project = team.project("Checkout")
        val backup = listOf(team.records, project.records).map { it to it.rows.size }
        // This account came to the project after the backup, and then somebody else to the team.
        project.place(tang)
        val zhou = Person("Zhou Yuan")
        team.admit(Gear(zhou))
        phone.app.refresh()
        val read = view
        assertEquals(setOf("Settlement", "Checkout"), read.projects.map { it.name }.toSet())
        fun kept() = phone.keys(team)!!.projects.mapValues { it.value.keys }
        val keys = kept()
        assertTrue(project.id in keys)

        val bringBack = backup.map { (records, count) -> records.loseFrom(count) }
        project.people.remove(tang.account)
        team.people.remove(zhou.account)
        repeat(2) {
            phone.app.refresh()
            assertEquals(TeamReach.ANSWERED, state.reach)
            assertEquals(read, view)
            assertEquals(keys, kept())
            phone.restart()
        }
        assertTrue(world.alarms.isEmpty())

        // Once all of it is there again, the phone goes on with the keys it has.
        bringBack.forEach { it() }
        project.people[tang.account] = tang
        team.people[zhou.account] = zhou
        project.rename("Checkout 2")
        phone.app.refresh()
        assertEquals("Checkout 2", viewOf(project).name)
        assertEquals(keys, kept())
    }

    @Test
    fun `a project without any records yet holds up nothing`() = runTest {
        val project = settle()
        val empty = team.project("Checkout")
        empty.place(tang)
        empty.records.loseFrom(0)
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(TeamProjectView(empty.id), viewOf(empty))
        assertEquals("Settlement", viewOf(project).name)
        assertEquals(2, view.resources.size)
        assertEquals(world.now, view.savedAtMs)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a project that was left is cleared, and the others stay`() = runTest {
        val project = settle()
        val other = team.project("Checkout")
        other.place(tang)
        phone.app.refresh()
        assertEquals(setOf("Settlement", "Checkout"), view.projects.map { it.name }.toSet())
        assertTrue(phone.files(team).any { project.id in it && it.startsWith("text-") })

        project.people.remove(tang.account)
        phone.app.refresh()
        assertEquals(listOf("Checkout"), view.projects.map { it.name })
        assertEquals(1, view.projectCount)
        assertTrue(view.resources.none { it.project == project.id })
        assertNull(view.stop)
        assertEquals(setOf(other.id), phone.keys(team)!!.projects.keys)
        assertTrue(phone.files(team).none { project.id in it })
        assertFalse(project.id in phone.store.read(tang.account, team.id, TeamSession.STATE)!!.toString(Charsets.UTF_8))
    }

    @Test
    fun `neither the list nor the project alone takes a project from the phone`() = runTest {
        val project = settle()
        phone.app.refresh()
        val read = view
        val list = "/teams/${team.id}/projects"
        val none = TeamWorld.answer { putJsonArray("projects") {} }

        world.instead = { path -> none.takeIf { path == list } }
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(read.projects to read.resources, view.projects to view.resources)
        world.instead = { path -> TeamWorld.refusal(404, "not_found").takeIf { "/projects/${project.id}/" in path } }
        phone.app.refresh()
        assertEquals(read.projects to read.resources, view.projects to view.resources)
        // The list is without it, and something on the way refuses the rest.
        world.instead = { path -> if (path == list) none else TeamWorld.foreign(404).takeIf { "/projects/${project.id}/" in path } }
        phone.app.refresh()
        assertEquals(TeamReach.UNREACHABLE, state.reach)
        assertEquals(read.projects to read.resources, view.projects to view.resources)
        assertNotNull(phone.keys(team)!!.projects[project.id])

        // Its records say so while the server still gives them.
        world.instead = { path -> none.takeIf { path == list } }
        project.remove(tang)
        phone.app.refresh()
        assertTrue(view.projects.isEmpty())
        assertNull(phone.keys(team)!!.projects[project.id])
    }

    @Test
    fun `a stopped project that was left is cleared as well`() = runTest {
        val project = settle()
        phone.app.refresh()
        project.records.resource(desk, rules, "Settlement rules", "Round to even.")
        phone.app.refresh()
        project.records.resources[rules] = 1
        phone.app.refresh()
        assertEquals(TeamSync.VERSION_ROLLBACK, viewOf(project).stop?.reason)

        project.people.remove(tang.account)
        phone.app.refresh()
        assertTrue(view.projects.isEmpty())
        assertNull(phone.keys(team)!!.projects[project.id])
    }

    @Test
    fun `the only lead of a project keeps it when the server has lost it`() = runTest {
        val phone = WorldPhone(world, lin, folder)
        phone.identify(team)
        team.add(phone.gear, by = desk)
        val lost = team.project("Settlement")
        val other = team.project("Checkout")
        lost.records.resource(desk, rules, "Settlement rules", "Round half up.")
        phone.app.refresh()
        val since = world.now
        fun stopOfLost() = phone.view(team).projects.single { it.id == lost.id }.stop

        team.projects.remove(lost.id)
        repeat(2) {
            phone.app.refresh()
            assertEquals(TeamStop(TeamSync.PROJECT_MISSING, lost.id, since), stopOfLost())
            world.now += 60_000
        }
        // Neither the team nor another project is held up by that, and all of it can still be read.
        assertNull(phone.view(team).stop)
        assertEquals(TeamRowState.ORDINARY, phone.view(team).rowState(TeamReach.ANSWERED))
        assertEquals(listOf("Checkout", "Settlement"), phone.view(team).projects.map { it.name })
        assertEquals(setOf(lost.id, other.id), phone.keys(team)!!.projects.keys)
        assertEquals("Round half up.", phone.text(team, phone.view(team).resources.single()))

        phone.app.resync(team.id)
        assertEquals(TeamStop(TeamSync.PROJECT_MISSING, lost.id, since, isConfirmed = true), stopOfLost())
        assertEquals(setOf(lost.id, other.id), phone.keys(team)!!.projects.keys)
        assertEquals("Round half up.", phone.text(team, phone.view(team).resources.single()))
        team.projects[lost.id] = lost
        phone.app.resync(team.id)
        assertNull(stopOfLost())
    }

    // What does not pass.

    @Test
    fun `a record that is another one than before stops the team`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        val last = team.records.seq.toInt() - 1
        team.records.loseFrom(last)
        team.admit(Gear(Person("He Jia")))
        phone.app.refresh()
        assertStopped(read, "chain_conflict", isAnotherRecord = true)

        // Told once, and nothing more is taken from the server.
        team.admit(Gear(Person("Zhou Yuan")))
        val mark = world.asked.size
        phone.app.refresh()
        phone.restart()
        phone.app.refresh()
        assertStopped(read, "chain_conflict", isAnotherRecord = true)
        // Only its records are looked at, for whether this phone is still in it.
        assertEquals(setOf("/teams", "/teams/${team.id}/chain/from/${last + 1}"), world.asked.drop(mark).toSet())
        assertEquals(1, world.alarms.size)
        assertEquals(last.toString(), world.alarms.single().getValue("seq").jsonPrimitive.content)
    }

    @Test
    fun `another record stops a team or project wherever it ends`() = runTest {
        // It ends before the one that this phone has, together with it, or after it.
        val places = listOf(1, 2, 3).flatMap { count ->
            val team = world.team("Team $count", desk)
            phone.identify(team)
            team.admit(phone.gear)
            repeat(2) { team.admit(Gear(Person("Person $it"))) }
            val around = world.team("Team with project $count", desk)
            phone.identify(around)
            around.admit(phone.gear)
            val project = around.project("Settlement")
            project.place(tang)
            repeat(2) { project.rename("Settlement $it") }
            listOf(Triple(team, null, count), Triple(around, project, count))
        }
        phone.app.refresh()
        fun stopOf(team: WorldTeam, project: WorldProject?) =
            if (project == null) phone.view(team).stop else phone.view(team).projects.single().stop
        for ((team, project) in places) assertNull(stopOf(team, project))

        for ((team, project, count) in places) {
            val records = project?.records ?: team.records
            records.loseFrom(records.seq.toInt() - 2)
            repeat(count) { if (project == null) team.admit(Gear(Person("Zhou $it"))) else project.rename("Checkout $it") }
        }
        phone.app.refresh()
        for ((team, project, count) in places) {
            assertEquals(TeamStop("chain_conflict", project?.id, world.now, isAnotherRecord = true), stopOf(team, project), "$count")
        }
        assertEquals(List(places.size) { "chain_conflict" }, world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content })

        // Checked again from the first record, it is still another one.
        for ((team, project, count) in places) {
            phone.app.resync(team.id)
            val stop = TeamStop("chain_conflict", project?.id, world.now, isAnotherRecord = true, isConfirmed = true)
            assertEquals(stop, stopOf(team, project), "$count")
        }
    }

    @Test
    fun `a server with fewer of the same records has nothing new`() = runTest {
        val project = settle()
        team.admit(Gear(Person("Zhou Yuan")))
        phone.app.refresh()
        val read = view
        val keys = phone.keys(team)!!.projects.keys
        for ((records, expected) in listOf(project.records to read.copy(areResourcesRead = false), team.records to read)) {
            // Down to none at all, and then all of them again.
            val lost = (records.seq.toInt() - 1 downTo 0).map { left ->
                records.loseFrom(left).also {
                    phone.app.refresh()
                    assertEquals(TeamReach.ANSWERED, state.reach, "$left")
                    assertEquals(expected, view, "$left")
                }
            }
            lost.asReversed().forEach { bringBack -> bringBack() }
            phone.app.refresh()
            assertEquals(read, view)
        }
        assertEquals(keys, phone.keys(team)!!.projects.keys)
        assertTrue(world.alarms.isEmpty())

        team.admit(Gear(Person("He Jia")))
        project.rename("Settlement 2")
        phone.app.refresh()
        assertEquals(read.members.size + 1, view.members.size)
        assertEquals("Settlement 2", viewOf(project).name)
    }

    private fun assertStopped(read: TeamView, reason: String, isAnotherRecord: Boolean = false) {
        assertEquals(TeamRowState.STOPPED, view.rowState(state.reach))
        assertEquals(TeamStop(reason, null, world.now, isAnotherRecord), view.stop)
        assertEquals(read, view.copy(stop = null))
        assertNotNull(phone.keys(team))
        assertEquals(listOf(reason), world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content })
    }

    @Test
    fun `a receipt that is not the server's stops the team`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        team.admit(Gear(Person("Zhou Yuan")))
        team.records.rows.last().receipt[0]++
        phone.app.refresh()
        assertStopped(read, "invalid_receipt")
    }

    @Test
    fun `a record that the server names and does not give holds the team`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        team.admit(Gear(Person("Zhou Yuan")))
        val chain = "/teams/${team.id}/chain/"
        // The next look can have what was made in between.
        val wasAsked = once(chain, TeamWorld.naming(team.records.state.head!!))
        phone.app.refresh()
        assertTrue(wasAsked())
        assertNull(view.stop)
        assertEquals(read.members.size + 1, view.members.size)

        val before = view
        team.admit(Gear(Person("He Jia")))
        world.instead = { path -> TeamWorld.naming(team.records.state.head!!).takeIf { path.startsWith(chain) } }
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(4, askedSince(mark, chain))
        assertEquals(TeamStop("sync_required", null, world.now), view.stop)
        assertEquals(before, view.copy(stop = null))
        // It proves nothing that somebody would have to hear about.
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a server's new receipt key is asked for`() = runTest {
        settle()
        phone.app.refresh()
        world.changeReceiptKey()
        team.admit(Gear(Person("Zhou Yuan")))

        // Another server's word is no answer to that, nor is one that brings no key.
        val here = world.server
        for (server in listOf(TeamWorld().server, TeamServer(here.instance, here.mode, emptyList()))) {
            world.saysItIs = { server }
            phone.app.refresh()
            assertEquals(TeamReach.UNREACHABLE, state.reach)
            assertNull(view.stop)
            assertEquals(2, view.members.size)
        }

        world.saysItIs = { world.server }
        phone.app.refresh()
        assertNull(view.stop)
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertEquals(3, view.members.size)
    }

    @Test
    fun `a key that is not the signed one is not used`() = runTest {
        val project = settle()
        val epoch = project.records.state.epoch
        val good = project.records.envelopes.getValue(epoch to phone.gear.hex)
        project.records.envelopes[epoch to phone.gear.hex] = ByteArray(good.size)
        phone.app.refresh()
        assertEquals(TeamAccess.BROKEN, view.projects.single().access)
        assertNull(view.projects.single().name)
        assertNull(phone.keys(team)!!.of(project.id)[epoch])
        assertEquals(listOf("invalid_envelope"), world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content })
        assertEquals(project.id, world.alarms.single().getValue("projectId").jsonPrimitive.content)
        // The rest of the team is not touched by that, and it is no content that was left out.
        assertNull(view.stop)
        assertEquals(0, view.rejected)
        assertEquals("Release checklist", view.resources.single().name)

        project.records.envelopes[epoch to phone.gear.hex] = good
        phone.app.refresh()
        assertEquals(TeamAccess.READY, view.projects.single().access)
        assertEquals("Settlement", view.projects.single().name)
        assertEquals(1, world.alarms.size)
    }

    @Test
    fun `a kept key that does not match is fetched again`() = runTest {
        settle()
        phone.app.refresh()
        val epoch = team.records.state.epoch
        val keys = phone.keys(team)!!
        phone.store.saveKeys(tang.account, team.id, keys.with(null, mapOf(epoch to ByteArray(32))))
        phone.restart()
        phone.app.refresh()
        assertEquals(TeamAccess.READY, view.access)
        assertTrue(keys.team.getValue(epoch).contentEquals(phone.keys(team)!!.team.getValue(epoch)))
    }

    @Test
    fun `something published that the server holds back stops its project`() = runTest {
        val project = settle()
        val other = team.project("Checkout")
        other.place(tang)
        val held = project.records.items.keys.single { it.startsWith("repositories/") }
        val item = project.records.items.remove(held)!!
        phone.app.refresh()
        // It is there and says so, although nothing of it was ever read.
        assertEquals(TeamProjectView(project.id, stop = TeamStop("invalid_object", project.id, world.now)), viewOf(project))
        assertNull(view.stop)
        assertEquals(TeamRowState.ORDINARY, view.rowState(state.reach))
        assertTrue(view.canSign)
        assertEquals("Checkout", viewOf(other).name)
        assertEquals("Release checklist", view.resources.single { it.project == null }.name)
        assertEquals(project.id, world.alarms.single().getValue("projectId").jsonPrimitive.content)

        project.records.items[held] = item
        phone.app.refresh()
        assertNotNull(viewOf(project).stop)
        phone.app.resync(team.id)
        assertNull(viewOf(project).stop)
        assertEquals("https://git.example.com/pay/settlement", viewOf(project).repository?.address)
    }

    @Test
    fun `a text in use that is not there yet stops nothing`() = runTest {
        val project = settle()
        val place = "resources/$rules/versions/1"
        val item = project.records.items.remove(place)!!
        phone.app.refresh()
        assertNull(viewOf(project).stop)
        assertEquals(listOf("Release checklist"), viewOf(project).resources.map { it.name })
        assertTrue(viewOf(project).lacksTexts)
        assertEquals(0, view.rejected)
        assertTrue(world.alarms.isEmpty())

        project.records.items[place] = item
        phone.app.refresh()
        assertEquals(listOf("Settlement rules", "Release checklist"), viewOf(project).resources.map { it.name })
        assertFalse(viewOf(project).lacksTexts)
    }

    @Test
    fun `whoever is out of a project meanwhile gets no alarm`() = runTest {
        val project = settle()
        var isOut = false
        world.instead = { path ->
            if ("/projects/${project.id}/versions/" in path) isOut = true
            TeamWorld.refusal(404, "not_found").takeIf { isOut && "/projects/${project.id}/" in path }
        }
        phone.app.refresh()
        assertTrue(isOut)
        assertTrue(view.stop == null && view.projects.all { it.stop == null })
        assertTrue(world.alarms.isEmpty())
        assertEquals(TeamReach.ANSWERED, state.reach)
    }

    @Test
    fun `something else than what was announced is not shown`() = runTest {
        val project = settle()
        val address = project.records.items.keys.single { it.startsWith("repositories/") }
        val id = project.records.items.getValue(address).context.id
        fun at(place: String) = TeamCbor.fields(CborUint(1), CborText("https://git.example.com/$place"))
        // The same device signed both from the same records, and announced one of them.
        val other = project.records.seal(desk, 2, id, 2, at("else/where"))
        project.records.publish(desk, 2, id, at("pay/settlement"))
        project.records.items.getValue(address.removeSuffix("1") + "2").sealed = other.sealed
        phone.app.refresh()
        assertEquals("invalid_object", viewOf(project).stop?.reason)
        assertNull(viewOf(project).repository)
    }

    @Test
    fun `a project uses the exact text that was switched on`() = runTest {
        val project = settle()
        val item = project.records.items.getValue("resources/$rules/versions/1")
        val other = TeamCbor.fields(CborUint(1), CborText("Settlement rules"), CborText("Round down."))
        item.sealed = project.records.seal(desk, 3, item.context.id, 1, other).sealed
        // It is left out and counted as one thing, however often it is looked at.
        repeat(2) {
            phone.app.refresh()
            assertEquals(listOf("Release checklist"), viewOf(project).resources.map { it.name })
            assertEquals(1, view.rejected)
        }
        assertFalse(viewOf(project).lacksTexts)
        assertNull(viewOf(project).stop)
        assertTrue(world.alarms.isEmpty())

        val odd = team.ask(Gear(tang))
        team.requests.getValue(odd).record.signature[0]++
        phone.app.refresh()
        assertEquals(2, view.rejected)
        world.instead = { if (it.endsWith("/devices/requests")) TeamWorld.tooMany(90) else null }
        repeat(2) {
            phone.app.refresh()
            // Retain the rejected request, count the project text only once per reading.
            assertEquals(2, view.rejected)
        }
    }

    @Test
    fun `an older version than the one seen before is not taken`() = runTest {
        val project = settle()
        project.records.resource(desk, rules, "Settlement rules", "Round to even.")
        phone.app.refresh()
        val read = view
        assertEquals("Round to even.", phone.text(team, read.resources.single { it.id == rules }))

        // A cache on the way can give an old answer once.
        project.records.resources[rules] = 1
        val stale = project.records.read("resources")
        project.records.resources[rules] = 2
        val wasAsked = once("/projects/${project.id}/resources", stale)
        phone.app.refresh()
        assertTrue(wasAsked())
        assertEquals(read, view)

        project.records.resources[rules] = 1
        phone.app.refresh()
        assertEquals(TeamStop(TeamSync.VERSION_ROLLBACK, project.id, world.now), viewOf(project).stop)
        assertEquals(2, view.resources.single { it.id == rules }.version)
        assertEquals("Round to even.", phone.text(team, view.resources.single { it.id == rules }))
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a newer version goes by records as new as those of the older one`() = runTest {
        val project = settle()
        val id = UUID.randomUUID().toString()
        val content = TeamCbor.fields(CborUint(1), CborText("Naming"), CborText("Long names."))
        val early = project.records.seal(desk, 3, TeamIds.bytes(id), 2, content)
        project.rename("Settlement")
        project.records.resource(desk, id, "Naming", "Short names.")
        phone.app.refresh()
        val read = view
        assertEquals(1, read.resources.single { it.id == id }.version)

        project.records.items["resources/$id/versions/2"] = early
        project.records.resources[id] = 2
        phone.app.refresh()
        assertEquals(TeamStop("chain_conflict", project.id, world.now), viewOf(project).stop)
        assertEquals(read, view.withoutStops().copy(areResourcesRead = true))
    }

    @Test
    fun `one resource that is gone does not hide the others`() = runTest {
        val project = settle()
        val other = UUID.randomUUID().toString()
        project.records.resource(desk, other, "Naming", "Short names.")
        project.records.items.remove("resources/$other/versions/1")
        phone.app.refresh()
        assertNull(viewOf(project).stop)
        assertEquals(setOf("Settlement rules", "Release checklist"), view.resources.map { it.name }.toSet())
    }

    @Test
    fun `a version that was taken back is not listed, and the older one a project uses is`() = runTest {
        val project = settle()
        project.records.resource(desk, rules, "Settlement rules", "Round to even.")
        phone.app.refresh()
        assertEquals(2, view.resources.single { it.id == rules }.version)
        assertEquals(1, viewOf(project).resources.single { it.id == rules }.version)

        project.records.resource(desk, rules, "Settlement rules", "Round down.")
        project.records.withdraw(desk, Triple(rules, false, 3))
        phone.app.refresh()
        assertEquals(1, view.resources.single { it.id == rules }.version)
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))
        // No older version is the newest one because of that.
        project.records.resources[rules] = 2
        phone.app.refresh()
        assertEquals(TeamSync.VERSION_ROLLBACK, viewOf(project).stop?.reason)
        project.records.resources[rules] = 3
        phone.app.resync(team.id)

        project.activate()
        phone.app.refresh()
        assertNull(viewOf(project).stop)
        assertTrue(view.resources.none { it.id == rules })
        assertTrue(viewOf(project).resources.isEmpty() && viewOf(project).areResourcesRead)
    }

    @Test
    fun `what was taken back stays so while a newer list of that is closed`() = runTest {
        val project = settle()
        project.records.withdraw(desk, Triple(rules, false, 1))
        phone.app.refresh()
        assertEquals(listOf("Release checklist"), view.resources.map { it.name })

        project.place(Person("Zhou Yuan").also { team.admit(Gear(it)) })
        project.records.withdraw(desk, Triple(rules, false, 1), Triple(UUID.randomUUID().toString(), false, 1))
        project.records.envelopes.remove(project.records.state.epoch to phone.gear.hex)
        repeat(2) {
            phone.app.refresh()
            assertEquals(TeamAccess.WAITING, viewOf(project).access)
            assertEquals(listOf("Release checklist"), view.resources.map { it.name })
        }
    }

    // Keys that come later.

    @Test
    fun `a device without keys waits, and shows what it can once they come`() = runTest {
        val project = settle()
        val second = WorldPhone(world, tang, File(folder, "second"))
        second.identify(team)
        team.add(second.gear, by = phone.gear, withKeys = false)
        second.app.refresh()
        var view = second.view(team)
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertEquals(TeamAccess.WAITING, view.access)
        assertEquals(1, view.projectCount)
        assertEquals(TeamAccess.WAITING, view.projects.single().access)
        assertNull(view.projects.single().name)
        assertTrue(view.resources.isEmpty())
        assertNull(view.stop)

        team.records.handOverAll(second.gear)
        project.records.handOverAll(second.gear)
        second.app.refresh()
        view = second.view(team)
        assertEquals(TeamAccess.READY, view.access)
        assertEquals("Settlement", view.projects.single().name)
        assertEquals(2, view.resources.size)
        assertFalse(view.isFilling)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `older content opens once its key is wrapped again`() = runTest {
        val project = settle()
        val late = WorldPhone(world, Person("Zhou Yuan"), File(folder, "late"))
        late.identify(team)
        team.admit(late.gear)
        project.place(late.person, rewraps = false)
        late.app.refresh()
        var view = late.view(team)
        assertEquals(TeamAccess.READY, view.access)
        assertTrue(view.isFilling)
        assertNull(view.projects.single().name)
        assertTrue(view.resources.isEmpty())
        assertNull(view.stop)
        // All of it is there, and only this phone cannot tell what it is.
        assertFalse(view.areResourcesRead)
        assertFalse(view.projects.single().run { isRepositoryRead || areResourcesRead })

        team.records.rewrap(desk)
        project.records.rewrap(desk)
        // One that does not pass is passed over.
        val item = project.records.items.getValue("resources/$rules/versions/1")
        item.wraps.add(0, SignedRecord(item.wraps.single().body, ByteArray(64)))
        // What did not open is asked for again after a while.
        world.now += 5 * 60_000
        late.app.refresh()
        view = late.view(team)
        assertEquals("Settlement", view.projects.single().name)
        assertEquals(2, view.resources.size)
        assertFalse(view.isFilling)
        assertEquals("Round half up.", late.text(team, view.resources.single { it.id == rules }))
        assertTrue(view.areResourcesRead)
        assertTrue(view.projects.single().run { isRepositoryRead && areResourcesRead })
        assertEquals(0, view.rejected)
    }

    @Test
    fun `a project without anything is told apart from one that was not read`() = runTest {
        phone.identify(team)
        team.admit(phone.gear)
        val project = team.project("Settlement")
        project.place(tang)
        phone.app.refresh()
        assertTrue(viewOf(project).run { isRepositoryRead && repository == null })
        assertTrue(viewOf(project).run { areResourcesRead && resources.isEmpty() && !lacksTexts })
        assertTrue(view.areResourcesRead && view.resources.isEmpty())
    }

    @Test
    fun `a name stays while the newest key is still to come`() = runTest {
        val project = settle()
        phone.app.refresh()
        project.place(Person("Zhou Yuan").also { team.admit(Gear(it)) })
        project.records.envelopes.remove(project.records.state.epoch to phone.gear.hex)
        project.rename("Settlement 2")
        phone.app.refresh()
        assertEquals(TeamAccess.WAITING, view.projects.single().access)
        assertEquals("Settlement", view.projects.single().name)
        assertNull(view.stop)
    }

    // Checking again.

    @Test
    fun `checking again ends a stop only when everything passes`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        team.admit(Gear(Person("Zhou Yuan")))
        val receipt = team.records.rows.last().receipt
        receipt[0]++
        phone.app.refresh()
        assertStopped(read, "invalid_receipt")
        val since = view.stop!!.atMs
        world.now += 60_000

        // Without an answer nothing has been checked.
        world.isOffline = true
        phone.app.resync(team.id)
        assertEquals(false, view.stop?.isConfirmed)
        world.isOffline = false
        val wasAsked = once("/chain/from/2", TeamWorld.foreign(502))
        phone.app.resync(team.id)
        assertTrue(wasAsked())
        assertEquals(false, view.stop?.isConfirmed)
        assertEquals(read, view.copy(stop = null))

        // It is the same stop, not another one that somebody has not seen yet.
        phone.app.resync(team.id)
        assertEquals(TeamStop("invalid_receipt", null, since, isConfirmed = true), view.stop)
        assertEquals(read, view.copy(stop = null))
        assertEquals(1, world.alarms.size)

        receipt[0]--
        // Not all of the records that were there before are there now.
        val bringBack = team.records.loseFrom(1)
        phone.app.resync(team.id)
        assertEquals(TeamStop("invalid_receipt", null, since, isConfirmed = true), view.stop)
        assertEquals(read, view.copy(stop = null))
        bringBack()

        phone.app.refresh()
        assertNotNull(view.stop)
        phone.app.resync(team.id)
        assertNull(view.stop)
        assertEquals(3, view.members.size)
        assertEquals(read.projects, view.projects)
        assertEquals("Round half up.", phone.text(team, view.resources.single { it.id == rules }))

        phone.restart()
        phone.app.refresh()
        assertNull(view.stop)
        assertEquals(3, view.members.size)
        assertEquals(1, world.alarms.size)
    }

    @Test
    fun `a project that still does not pass holds up neither the team nor the others`() = runTest {
        val project = settle()
        val other = team.project("Checkout")
        other.place(tang)
        phone.app.refresh()
        // The records of one project are other ones, and the team has one that does not pass either.
        val read = viewOf(project)
        project.records.loseFrom(3)
        project.rename("Settlement 2")
        phone.app.refresh()
        assertEquals(TeamStop("chain_conflict", project.id, world.now, isAnotherRecord = true), viewOf(project).stop)
        team.admit(Gear(Person("Zhou Yuan")))
        val receipt = team.records.rows.last().receipt
        receipt[0]++
        phone.app.refresh()
        assertEquals("invalid_receipt", view.stop?.reason)

        receipt[0]--
        other.rename("Checkout 2")
        repeat(2) {
            phone.app.resync(team.id)
            assertNull(view.stop)
            assertEquals(3, view.members.size)
            assertEquals("Checkout 2", viewOf(other).name)
            assertEquals(read, viewOf(project).copy(stop = null))
            assertEquals(TeamStop("chain_conflict", project.id, world.now, isAnotherRecord = true, isConfirmed = true), viewOf(project).stop)
            phone.restart()
            phone.app.load()
        }
        // What is left of its records is the same as before, which does not tell how they go on.
        project.records.loseFrom(3)
        phone.app.resync(team.id)
        assertNull(view.stop)
        assertEquals(TeamStop("chain_conflict", project.id, world.now, isAnotherRecord = true, isConfirmed = true), viewOf(project).stop)
        assertEquals(read, viewOf(project).copy(stop = null))
    }

    @Test
    fun `checking again keeps a project that is still being put back`() = runTest {
        val project = settle()
        val other = team.project("Checkout")
        other.place(tang)
        other.records.resource(desk, UUID.randomUUID().toString(), "Tags", "Tag it.")
        project.records.resource(desk, rules, "Settlement rules", "Round to even.")
        phone.app.refresh()
        val read = view
        project.records.resources[rules] = 1
        phone.app.refresh()
        assertNotNull(viewOf(project).stop)

        project.records.resources[rules] = 2
        team.isRestoring = true
        team.projects.remove(other.id)
        phone.app.resync(team.id)
        assertNull(viewOf(project).stop)
        assertEquals(read.projects.toSet(), view.projects.toSet())
        assertEquals("Tag it.", phone.text(team, view.resources.single { it.project == other.id }))
        assertNotNull(phone.keys(team)!!.projects[other.id])

        // What was checked before still counts once it is there again.
        phone.restart()
        team.isRestoring = false
        team.projects[other.id] = other
        other.records.loseFrom(2)
        other.rename("Checkout 2")
        phone.app.refresh()
        assertEquals(TeamStop("chain_conflict", other.id, world.now, isAnotherRecord = true), viewOf(other).stop)
    }

    @Test
    fun `other records than the ones checked before do not pass by themselves`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        team.records.loseFrom(1)
        team.admit(phone.gear)
        team.admit(Gear(Person("Zhou Yuan")))
        phone.app.refresh()
        assertStopped(read, "chain_conflict", isAnotherRecord = true)

        phone.app.resync(team.id)
        assertEquals(true, view.stop?.isConfirmed)
        // Not even when what was kept of the records is lost.
        phone.file(team, TeamSession.TEAM_RECORDS).delete()
        phone.restart()
        phone.app.refresh()
        phone.app.resync(team.id)
        assertEquals("chain_conflict", view.stop?.reason)
        assertEquals(true, view.stop?.isAnotherRecord)
    }

    @Test
    fun `checking again brings no cleared key back`() = runTest {
        settle()
        phone.app.refresh()
        val other = Gear(tang, model = "ThinkPad")
        team.add(other, by = phone.gear)
        val receipt = team.records.rows.last().receipt
        receipt[0]++
        phone.app.refresh()
        assertNotNull(view.stop)

        receipt[0]--
        team.revoke(phone.gear, by = other)
        phone.app.resync(team.id)
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertNull(phone.keys(team))
        phone.app.refresh()
        assertNull(phone.keys(team))
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
    }

    @Test
    fun `damaged notes hold the team until it was checked again`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        val damage = "damaged".toByteArray()
        for ((name, left) in listOf(TeamSession.STATE to damage, TeamSession.TEAM_RECORDS to damage, TeamSession.TEAM_RECORDS to null)) {
            val file = phone.file(team, name)
            if (left == null) file.delete() else file.writeBytes(left)
            phone.restart()
            phone.app.refresh()
            assertEquals(TeamDirectory.STATE_DAMAGED, view.stop?.reason, name)
            // Nothing is written over it.
            assertEquals(left?.toList(), file.takeIf { it.exists() }?.readBytes()?.toList(), name)
            assertNotNull(phone.keys(team), name)

            phone.app.resync(team.id)
            assertEquals(read, view, name)
            phone.restart()
            phone.app.load()
            assertEquals(read, view, name)
        }
        assertTrue(world.alarms.isEmpty())
    }

    // Everything else a page shows.

    @Test
    fun `a server without teams shows none`() = runTest {
        val phone = WorldPhone(world, Person("Zhou Yuan"), folder)
        phone.app.refresh()
        assertEquals(TeamsState(reach = TeamReach.ANSWERED, isLoaded = true), phone.app.state.value)
        world.instead = { TeamWorld.refusal(404, "not_found") }
        phone.app.refresh()
        assertEquals(TeamsState(reach = TeamReach.ANSWERED, isLoaded = true), phone.app.state.value)
        world.instead = { TeamWorld.foreign(404) }
        phone.app.refresh()
        assertEquals(TeamReach.UNREACHABLE, phone.app.state.value.reach)
    }

    @Test
    fun `a sign-in that is over is told apart from no connection`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        phone.signIn.isSignedIn = false
        phone.app.refresh()
        assertEquals(TeamRowState.SIGN_IN, view.rowState(state.reach))
        assertEquals(read, view)
    }

    @Test
    fun `a waiting device is shown to who may let it in`() = runTest {
        settle()
        val mine = Gear(tang, model = "ThinkPad")
        val newcomer = Person("Zhou Yuan")
        team.people[newcomer.account] = newcomer
        val request = team.ask(mine)
        val fromWeb = team.ask(Gear(newcomer, kind = 2), invite = UUID.randomUUID().toString())
        // One whose signature is not its own, and one that was let in since.
        val odd = team.ask(Gear(tang))
        team.requests.getValue(odd).record.signature[0]++
        team.ask(phone.gear)
        // One that was made for another team.
        val other = world.team("Support", desk)
        val stray = other.ask(Gear(tang))
        team.requests[stray] = other.requests.getValue(stray)

        phone.app.refresh()
        val waiting = view.waiting.single()
        assertEquals(request, waiting.request)
        assertEquals(TeamDeviceKind.COMPUTER, waiting.kind)
        assertEquals(world.now, waiting.askedAtMs)
        assertEquals(world.now + 48 * 3_600_000L, waiting.expiresAtMs)
        assertTrue(waiting.isMine)
        assertEquals(2, view.rejected)
        assertEquals(TeamRowState.WAITING_FOR_ME, view.rowState(state.reach))

        val owner = WorldPhone(world, lin, File(folder, "owner"))
        owner.identify(team)
        team.add(owner.gear, by = desk)
        owner.app.refresh()
        // Tang Tang lets the computer in with the phone, so it takes nobody else.
        val seen = owner.view(team).waiting.single()
        assertEquals(fromWeb, seen.request)
        assertEquals("Zhou Yuan", seen.name)
        assertEquals(JoinedBy.WEB_LINK, seen.joinedBy)

        team.revoke(phone.gear)
        owner.app.refresh()
        val waitingNow = owner.view(team).waiting.associateBy { it.request }
        assertEquals(setOf(request, fromWeb), waitingNow.keys)
        assertFalse(waitingNow.getValue(request).isMine)
        assertNull(waitingNow.getValue(request).joinedBy)
    }

    @Test
    fun `everybody hears once that somebody's devices were all replaced`() = runTest {
        val zhou = Person("Zhou Yuan")
        val early = Gear(zhou)
        team.admit(early)
        team.revoke(early, by = early)
        team.admit(Gear(zhou))
        settle()
        phone.app.refresh()
        // That was before this phone was let in.
        assertTrue(view.notices.isEmpty())

        val hers = team.gear.values.last { it.person === zhou }
        team.revoke(hers, by = hers)
        phone.app.refresh()
        assertTrue(view.notices.isEmpty())
        team.admit(Gear(zhou))
        phone.app.refresh()
        val notice = view.notices.single()
        assertEquals(TeamNoticeKind.DEVICES_REPLACED to "Zhou Yuan", notice.kind to notice.name)
        assertFalse(notice.isRead)

        phone.app.markRead(team.id, notice.id)
        assertTrue(view.notices.single().isRead)
        phone.restart()
        phone.app.refresh()
        assertTrue(view.notices.single().isRead)
    }

    @Test
    fun `everybody hears that the company changed the owner`() = runTest {
        val team = world.team("Payments", desk, recovery = 2)
        phone.identify(team)
        team.admit(phone.gear)
        val zhou = Gear(Person("Zhou Yuan"))
        team.admit(zhou)
        phone.app.refresh()
        team.recoverTo(zhou)
        phone.app.refresh()
        val view = phone.view(team)
        val notice = view.notices.single()
        assertEquals(TeamNoticeKind.OWNER_RECOVERED, notice.kind)
        assertEquals("Lin Xiao" to "Zhou Yuan", notice.name to notice.otherName)
        assertEquals(TeamRole.OWNER, view.members.single { it.name == "Zhou Yuan" }.role)
    }

    @Test
    fun `the most pressing thing comes first`() {
        val stop = TeamStop("chain_conflict", atMs = 0)
        val waiting = WaitingDevice("r", "a", kind = TeamDeviceKind.PHONE, fingerprint = "", askedAtMs = 0, expiresAtMs = 0)
        val everything = TeamView(
            "t", "Payments", standing = TeamStanding.NOT_APPROVED, waiting = listOf(waiting), stop = stop, ending = TeamEnding.REMOVED,
        )
        assertEquals(TeamRowState.ENDED, everything.copy(ending = TeamEnding.SUSPENDED).rowState(TeamReach.ANSWERED))
        assertEquals(TeamRowState.UNREACHABLE, everything.rowState(TeamReach.UNREACHABLE))
        assertEquals(TeamRowState.SIGN_IN, everything.rowState(TeamReach.SIGN_IN))
        val answered = TeamReach.ANSWERED
        assertEquals(TeamRowState.ENDED, everything.rowState(answered))
        assertEquals(TeamRowState.STOPPED, everything.copy(ending = null).rowState(answered))
        assertEquals(TeamRowState.NOT_APPROVED, everything.copy(ending = null, stop = null).rowState(answered))
        val approved = everything.copy(ending = null, stop = null, standing = TeamStanding.APPROVED)
        assertEquals(TeamRowState.WAITING_FOR_ME, approved.rowState(answered))
        assertEquals(TeamRowState.ORDINARY, approved.copy(waiting = emptyList()).rowState(answered))
        assertEquals(TeamRowState.NOT_APPROVED, approved.copy(ending = TeamEnding.REVOKED).rowState(answered))
    }

    @Test
    fun `a device is offered for approval only while nothing is in the way`() {
        val waiting = WaitingDevice("r", "a", kind = TeamDeviceKind.PHONE, fingerprint = "", askedAtMs = 0, expiresAtMs = 10)
        val well = TeamView("t", "Payments", standing = TeamStanding.APPROVED, waiting = listOf(waiting))
        assertEquals(listOf(waiting), well.devicesToApprove(nowMs = 9))
        assertTrue(well.devicesToApprove(nowMs = 10).isEmpty())
        val held = listOf(
            well.copy(standing = TeamStanding.NOT_APPROVED),
            well.copy(stop = TeamStop("chain_conflict", atMs = 0)),
            well.copy(ending = TeamEnding.REVOKED),
            well.copy(isRestoring = true),
            well.copy(updateRequired = true),
        )
        assertTrue(held.none { it.canSign || it.devicesToApprove(nowMs = 9).isNotEmpty() })
    }
}
