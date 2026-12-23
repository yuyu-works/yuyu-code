package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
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
        assertEquals(setOf("Release checklist", "Old rules"), read.resources.filter { it.isWithdrawn }.map { it.name }.toSet())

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
            // The service itself, in trouble or asked too much.
            TeamWorld.refusal(503, "unavailable"),
            TeamWorld.refusal(429, "rate_limited"),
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
        repeat(2) { phone.app.refresh() }
        val view = phone.view(team)
        assertNull(view.ending)
        assertEquals(TeamSync.TEAM_MISSING, view.stop?.reason)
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
    fun `a server that is being put back takes nothing from the phone`() = runTest {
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
        assertNull(phone.view(other).ending)
        assertNotNull(phone.keys(other))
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
    fun `the only lead of a project keeps it when the server has lost it`() = runTest {
        val phone = WorldPhone(world, lin, folder)
        phone.identify(team)
        team.add(phone.gear, by = desk)
        val lost = team.project("Settlement")
        val other = team.project("Checkout")
        phone.app.refresh()

        team.projects.remove(lost.id)
        phone.app.refresh()
        val view = phone.view(team)
        assertEquals(lost.id, view.stop?.project)
        assertEquals(TeamSync.PROJECT_MISSING, view.stop?.reason)
        assertEquals(setOf("Settlement", "Checkout"), view.projects.map { it.name }.toSet())
        assertEquals(setOf(lost.id, other.id), phone.keys(team)!!.projects.keys)

        phone.app.resync(team.id)
        assertEquals(true, phone.view(team).stop?.isConfirmed)
        assertEquals(setOf(lost.id, other.id), phone.keys(team)!!.projects.keys)
        team.projects[lost.id] = lost
        phone.app.resync(team.id)
        assertNull(phone.view(team).stop)
    }

    // What does not pass.

    @Test
    fun `a record that is another one than before stops the team`() = runTest {
        settle()
        phone.app.refresh()
        val read = view
        val lost = team.records.seq.toInt() - 1
        team.records.loseFrom(lost)
        phone.app.refresh()
        assertStopped(read, "chain_conflict", isAnotherRecord = true)

        // Told once, and nothing more is taken from the server.
        team.admit(Gear(Person("Zhou Yuan")))
        val mark = world.asked.size
        phone.app.refresh()
        phone.restart()
        phone.app.refresh()
        assertStopped(read, "chain_conflict", isAnotherRecord = true)
        assertEquals(0, askedSince(mark, "/chain/"))
        assertEquals(1, world.alarms.size)
        assertEquals(lost.toString(), world.alarms.single().getValue("seq").jsonPrimitive.content)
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
        val head = team.records.state.head!!
        val short = TeamWorld.answer {
            putJsonObject("head") {
                put("seq", head.seq)
                put("hash", TeamBytes.encode(head.hash))
            }
            putJsonArray("commits") {}
            put("hasMore", false)
        }
        val wasAsked = once("/teams/${team.id}/chain/", short)
        phone.app.refresh()
        assertTrue(wasAsked())
        assertEquals(TeamStop("sync_required", null, world.now), view.stop)
        assertEquals(read, view.copy(stop = null))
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
        // The rest of the team is not touched by that.
        assertNull(view.stop)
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
        assertEquals(TeamStop("invalid_object", project.id, world.now), view.stop)
        assertEquals("Checkout", view.projects.single { it.id == other.id }.name)
        assertEquals("Release checklist", view.resources.single { it.project == null }.name)
        assertEquals(project.id, world.alarms.single().getValue("projectId").jsonPrimitive.content)

        project.records.items[held] = item
        phone.app.resync(team.id)
        assertNull(view.stop)
        assertEquals("https://git.example.com/pay/settlement", view.projects.single { it.id == project.id }.repository?.address)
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
        assertNull(view.stop)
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
        assertEquals("invalid_object", view.stop?.reason)
        assertTrue(view.projects.none { it.repository != null })
    }

    @Test
    fun `a project uses the exact text that was switched on`() = runTest {
        val project = settle()
        val item = project.records.items.getValue("resources/$rules/versions/1")
        val other = TeamCbor.fields(CborUint(1), CborText("Settlement rules"), CborText("Round down."))
        item.sealed = project.records.seal(desk, 3, item.context.id, 1, other).sealed
        phone.app.refresh()
        assertEquals(TeamStop("invalid_object", project.id, world.now), view.stop)
        assertTrue(view.projects.none { it.resources.isNotEmpty() })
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
        assertEquals(TeamStop(TeamSync.VERSION_ROLLBACK, project.id, world.now), view.stop)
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
        assertEquals(TeamStop("chain_conflict", project.id, world.now), view.stop)
        assertEquals(read, view.copy(stop = null))
    }

    @Test
    fun `one resource that is gone does not hide the others`() = runTest {
        val project = settle()
        val other = UUID.randomUUID().toString()
        project.records.resource(desk, other, "Naming", "Short names.")
        project.records.items.remove("resources/$other/versions/1")
        phone.app.refresh()
        assertNull(view.stop)
        assertEquals(setOf("Settlement rules", "Release checklist"), view.resources.map { it.name }.toSet())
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

        team.records.rewrap(desk)
        project.records.rewrap(desk)
        // What did not open is asked for again after a while.
        world.now += 5 * 60_000
        late.app.refresh()
        view = late.view(team)
        assertEquals("Settlement", view.projects.single().name)
        assertEquals(2, view.resources.size)
        assertFalse(view.isFilling)
        assertEquals("Round half up.", late.text(team, view.resources.single { it.id == rules }))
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

        phone.app.resync(team.id)
        assertEquals(true, view.stop?.isConfirmed)
        assertEquals(read, view.copy(stop = null))
        assertEquals(1, world.alarms.size)

        receipt[0]--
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
        val seen = owner.view(team).waiting.associateBy { it.request }
        assertEquals(setOf(request, fromWeb), seen.keys)
        assertEquals("Zhou Yuan", seen.getValue(fromWeb).name)
        assertTrue(seen.getValue(fromWeb).isFromWeb)
        assertFalse(seen.getValue(request).isMine || seen.getValue(request).isFromWeb)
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
        val waiting = WaitingDevice("r", "a", kind = TeamDeviceKind.PHONE, askedAtMs = 0, expiresAtMs = 0)
        val everything = TeamView(
            "t", "Payments", standing = TeamStanding.NOT_APPROVED, waiting = listOf(waiting), stop = stop, ending = TeamEnding.REMOVED,
        )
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
        val waiting = WaitingDevice("r", "a", kind = TeamDeviceKind.PHONE, askedAtMs = 0, expiresAtMs = 10)
        val well = TeamView("t", "Payments", standing = TeamStanding.APPROVED, waiting = listOf(waiting))
        assertEquals(listOf(waiting), well.devicesToApprove(nowMs = 9))
        assertTrue(well.devicesToApprove(nowMs = 10).isEmpty())
        val held = listOf(
            well.copy(standing = TeamStanding.NOT_APPROVED),
            well.copy(stop = TeamStop("chain_conflict", atMs = 0)),
            well.copy(ending = TeamEnding.REVOKED),
            well.copy(isRestoring = true),
        )
        assertTrue(held.none { it.canSign || it.devicesToApprove(nowMs = 9).isNotEmpty() })
    }
}
