package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.ProjectAnchor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommit
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommitCodec
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

/** What a phone signs when somebody or some device leaves a team, and with which keys the others go on. */
@OptIn(ExperimentalCoroutinesApi::class)
class TeamKeyChangesTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val he = Person("Su He")
    private val tang = Person("Tang Tang")
    private val zhou = Person("Zhou Yuan")
    private val desk = Gear(lin)
    private val hers = Gear(he)
    private val laptop = Gear(tang, model = "MacBook Air")
    private var team = world.team("Payments", desk)

    /** Tang Tang's, who manages nothing, unless a test is about somebody else. */
    private lateinit var phone: WorldPhone
    private var phones = 0

    private val view get() = phone.view(team)
    private val records get() = team.records

    private fun newPhone(person: Person) = WorldPhone(world, person, File(folder, "phone-${phones++}"))

    /** Starts anew, with a team of three and a phone of [person] that is in. */
    private suspend fun settle(person: Person = tang, recovery: Int = 1) {
        world.teams.clear()
        team = world.team("Payments", desk, recovery)
        team.admit(hers)
        team.admit(laptop)
        phone = newPhone(person)
        phone.identify(team)
        team.add(phone.gear, by = if (person === lin) desk else laptop)
        phone.app.refresh()
        assertEquals(TeamStanding.APPROVED, view.standing)
        world.alarms.clear()
        world.sent.clear()
    }

    /** A project that Tang Tang is in, led with [lead]. */
    private fun project(name: String = "Settlement", lead: Gear = desk): WorldProject =
        team.project(name, lead).also { if (lead.person !== tang) it.place(tang) }

    private fun viewOf(project: WorldProject) = view.projects.single { it.id == project.id }

    private fun last(records: WorldRecords): TeamCommit = TeamCommitCodec.parseCommit(records.rows.last().record.body)

    /** What a record does before it changes the key. */
    private val TeamCommit.steps get() = ops.dropLast(1).also { assertTrue(ops.last().code == 8 || ops.last().code == 27) }
    private val TeamCommit.asked get() = events.map(TeamIds::text)

    private fun alarms() = world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content }

    private suspend fun revoke(gear: Gear): TeamTrouble? = phone.app.revoke(team.id, TeamIds.text(gear.id))

    /** Nothing waits any more, and this phone goes on with the newest keys. */
    private fun assertDone() {
        assertTrue(team.tasks.isEmpty())
        assertFalse(view.isRekeying)
        assertEquals(TeamAccess.READY, view.access)
        assertTrue(view.projects.all { it.access == TeamAccess.READY })
        assertUntroubled()
    }

    private fun assertUntroubled() {
        assertNull(view.stop)
        assertTrue(view.projects.all { it.stop == null })
        assertTrue(world.alarms.isEmpty())
    }

    // What the server asks for.

    @Test
    fun `whoever the server let go leaves the records, for the reason it gives`() = runTest {
        val reasons = listOf(
            Triple("member_removed", 1, 2),
            Triple("member_suspended", 2, 2),
            Triple("account_disabled", 3, 3),
            Triple("account_erased", 4, 4),
        )
        for ((reason, ofTeam, ofProject) in reasons) {
            settle()
            val second = Gear(he, kind = 2)
            team.add(second, by = hers)
            val project = project().also { it.place(he) }
            phone.app.refresh()
            assertFalse(view.isRekeying)

            team.letGo(he, reason)
            val (first, inProject) = team.tasks.toList()
            world.now += 60_000
            phone.app.refresh()
            assertEquals(first.atMs, view.rekeyingSinceMs)
            assertEquals(inProject.atMs, viewOf(project).rekeyingSinceMs)
            phone.app.changeKeys()

            val left = last(records)
            assertArrayEquals(phone.gear.id, left.signer)
            assertEquals(TeamOperation.MemberRemove(he.id, ofTeam), left.steps.first())
            assertEquals(setOf(hers, second).map { TeamOperation.DeviceRevoke(it.id, 2) }.toSet(), left.steps.drop(1).toSet())
            assertEquals(listOf(first.id), left.asked)
            // The project comes after that, and goes by it.
            val leftProject = last(project.records)
            assertEquals(listOf(TeamOperation.ProjectRevokeMember(he.id, ofProject)), leftProject.steps)
            assertEquals(records.state.head, leftProject.teamHead)
            assertTrue(inProject.id in leftProject.asked)
            assertDone()
        }
    }

    @Test
    fun `the last records of all projects go with somebody who signed something there`() = runTest {
        settle()
        team.promote(he)
        val shared = project("Refunds", lead = hers)
        // One that this phone knows nothing about, and one in which only others did something.
        val own = team.project("Billing", lead = hers)
        project("Settlement")
        phone.app.refresh()
        team.letGo(he)
        phone.app.refresh()
        phone.app.changeKeys()
        assertEquals(setOf(shared.id, own.id), last(records).anchors.map { TeamIds.text(it.project) }.toSet())
        assertTrue(he.hex !in shared.records.state.members)
        assertFalse(view.isRekeying)
        assertUntroubled()
        // Nobody is left in that one, and it is no business of this phone.
        assertTrue(team.tasks.isNotEmpty() && team.tasks.all { it.project === own })
    }

    @Test
    fun `whoever is out of a project alone stays in the team`() = runTest {
        settle()
        val project = project().also { it.place(he) }
        val rows = records.rows.size
        team.letGo(he, project = project)
        phone.app.refresh()
        assertNull(view.rekeyingSinceMs)
        assertNotNull(viewOf(project).rekeyingSinceMs)
        phone.app.changeKeys()
        assertEquals(listOf(TeamOperation.ProjectRevokeMember(he.id, 1)), last(project.records).steps)
        assertEquals(rows, records.rows.size)
        assertDone()
    }

    @Test
    fun `a device that the server shut out leaves the records, and its projects change their keys`() = runTest {
        // Another device of the same person as well.
        for (lost in listOf(hers, laptop)) {
            settle()
            team.add(Gear(he, kind = 2), by = hers)
            team.promote(lost.person)
            // It signed something in this one, whose last record goes along.
            val project = project(lead = lost).also { if (lost.person !== he) it.place(he) }
            phone.app.refresh()
            val asked = team.shutOut(lost)
            phone.app.refresh()
            assertNull(viewOf(project).rekeyingSinceMs)
            phone.app.changeKeys()
            val left = last(records)
            assertEquals(listOf(TeamOperation.DeviceRevoke(lost.id, 1)), left.steps)
            assertEquals(listOf(asked.id), left.asked)
            assertEquals(listOf(project.id), left.anchors.map { TeamIds.text(it.project) })
            assertTrue(last(project.records).steps.isEmpty())
            assertTrue((records.state.recipients + project.records.state.recipients).none { it.contentEquals(lost.id) })
            assertTrue(lost.person.hex in records.state.members && lost.person.hex in project.records.state.members)
            assertDone()
        }
    }

    @Test
    fun `a code that somebody kept for a project goes with them, and with nobody else`() = runTest {
        for (leaving in listOf(he, zhou)) {
            settle()
            team.admit(Gear(zhou))
            team.promote(he)
            val project = project(lead = hers).also { it.place(zhou) }
            project.keepCode(hers)
            val code = project.records.state.devices.entries.single { it.value.kind == 4 }.key
            phone.app.refresh()
            team.letGo(leaving)
            phone.app.refresh()
            phone.app.changeKeys()
            assertEquals(leaving === he, project.records.state.devices.getValue(code).revoked)
            assertEquals(if (leaving === he) 2 else 1, last(project.records).steps.size)
            assertDone()
        }
    }

    @Test
    fun `a project deals with all that waits in one record`() = runTest {
        settle()
        val project = project()
        val leaving = List(5) { Person("Somebody") }
        for (person in leaving) {
            team.admit(Gear(person))
            project.place(person)
        }
        phone.app.refresh()
        for (person in leaving) team.letGo(person, project = project)
        val since = world.now
        world.now += 60_000
        team.demand("wrap_limit", project)
        val rows = project.records.rows.size
        val asked = team.tasks.map { it.id }
        phone.app.refresh()
        assertEquals(since, viewOf(project).rekeyingSinceMs)
        phone.app.changeKeys()
        assertEquals(rows + 1, project.records.rows.size)
        assertEquals(leaving.size, last(project.records).steps.size)
        assertEquals(asked.toSet(), last(project.records).asked.toSet())
        assertDone()

        // A record has room for so many reasons. The new key does for the rest as well.
        repeat(70) { team.demand("restore", project) }
        phone.app.refresh()
        phone.app.changeKeys()
        assertEquals(rows + 2, project.records.rows.size)
        assertDone()
    }

    @Test
    fun `what waits is shown all the while a team is read again`() = runTest {
        settle()
        val project = project()
        team.demand("restore", project)
        phone.app.refresh()
        val since = viewOf(project).rekeyingSinceMs
        assertNotNull(since)
        val shown = HashSet<Long?>()
        world.waits = { _, _ -> shown.add(viewOf(project).rekeyingSinceMs) }
        phone.app.refresh()
        assertEquals(setOf(since), shown)
    }

    @Test
    fun `what the records have already only takes a new key`() = runTest {
        val before: List<() -> Unit> = listOf(
            {
                team.remove(he)
                team.people.remove(he.account)
                team.demand("member_removed", person = he)
            },
            {
                val lost = Gear(he, kind = 2)
                team.add(lost, by = hers)
                team.revoke(lost)
                team.demand("device_revoked", device = lost)
            },
            { team.demand("restore") },
            { team.demand("wrap_limit") },
        )
        for (happened in before) {
            settle()
            happened()
            val asked = team.tasks.single()
            val rows = records.rows.size
            phone.app.refresh()
            phone.app.changeKeys()
            assertEquals(rows + 1, records.rows.size)
            assertTrue(last(records).steps.isEmpty())
            assertEquals(listOf(asked.id), last(records).asked)
            assertDone()
        }
    }

    @Test
    fun `whom the records of a project let go already is not let go once more`() = runTest {
        settle()
        val project = project().also { it.place(he) }
        phone.app.refresh()
        project.remove(he)
        team.letGo(he, project = project)
        val asked = team.tasks.single()
        phone.app.refresh()
        phone.app.changeKeys()
        assertArrayEquals(phone.gear.id, last(project.records).signer)
        assertTrue(last(project.records).steps.isEmpty())
        assertEquals(listOf(asked.id), last(project.records).asked)
        assertDone()
    }

    @Test
    fun `what this app does not know is left to others`() = runTest {
        settle()
        val project = project()
        for (place in listOf(null, project)) team.demand("something_new", place, he, hers)
        phone.app.refresh()
        assertTrue(view.rekeyingSinceMs != null && viewOf(project).rekeyingSinceMs != null)
        phone.app.changeKeys()
        assertTrue(world.sent.isEmpty())
        assertUntroubled()
    }

    @Test
    fun `a server that wants the owner or a code on paper out is not followed`() = runTest {
        val demands = listOf<() -> Unit>(
            { team.demand("member_removed", person = lin) },
            { team.demand("account_disabled", person = lin) },
            { team.demand("device_revoked", device = desk) },
            { team.demand("device_revoked", device = team.codes.single()) },
        )
        for ((index, demand) in demands.withIndex()) {
            settle()
            val project = project()
            phone.app.refresh()
            demand()
            val rows = records.rows.size to project.records.rows.size
            phone.app.refresh()
            assertEquals("commit_forbidden", view.stop?.reason, "$index")
            assertEquals(listOf("commit_forbidden"), alarms())
            phone.app.changeKeys()
            assertEquals(rows, records.rows.size to project.records.rows.size)

            team.tasks.clear()
            phone.app.resync(team.id)
            assertNull(view.stop)
        }

        // It is looked at again right before something is signed.
        settle()
        team.demand("restore")
        phone.app.refresh()
        val changing = launch { phone.app.changeKeys() }
        advanceTimeBy(1_000)
        team.tasks.clear()
        team.demand("member_removed", person = lin)
        val rows = records.rows.size
        changing.join()
        assertEquals("commit_forbidden", view.stop?.reason)
        assertEquals(rows, records.rows.size)
    }

    @Test
    fun `an owner leaves a project like everybody else`() = runTest {
        settle()
        val left = project("Refunds")
        // As for somebody who left the team, and came back to own it.
        val before = project("Billing")
        val spare = Gear(lin)
        team.add(spare, by = desk)
        phone.app.refresh()
        team.letGo(lin, project = left)
        team.demand("member_removed", before, lin)
        team.revoke(spare, by = desk)
        for (project in listOf(left, before)) team.demand("device_revoked", project, device = spare)
        phone.app.refresh()
        phone.app.changeKeys()
        assertEquals(listOf(TeamOperation.ProjectRevokeMember(lin.id, 1)), last(left.records).steps)
        assertEquals(listOf(TeamOperation.ProjectRevokeMember(lin.id, 2)), last(before.records).steps)
        assertDone()
    }

    @Test
    fun `whoever owned the team until a moment ago can be let go`() = runTest {
        settle(recovery = 2)
        var isNext = true
        world.waits = { _, path ->
            // Right after the records were read.
            if (isNext && path.endsWith("/rekey")) {
                isNext = false
                team.recoverTo(hers)
                team.letGo(lin)
            }
        }
        phone.app.refresh()
        assertFalse(isNext)
        assertUntroubled()
        phone.app.changeKeys()
        assertEquals(TeamOperation.MemberRemove(lin.id, 1), last(records).steps.first())
        assertDone()
    }

    // Who does it, and when.

    @Test
    fun `the phone waits a while, and leaves alone what another device has done by then`() = runTest {
        settle()
        val waits = HashSet<Long>()
        repeat(4) {
            val lost = Gear(he, kind = 2)
            team.add(lost, by = hers)
            team.shutOut(lost)
            phone.app.refresh()
            assertTrue(view.isRekeying)
            val start = testScheduler.currentTime
            val mark = world.asked.size
            val changing = launch { phone.app.changeKeys() }
            advanceTimeBy(8_000)
            assertEquals(mark, world.asked.size)
            team.revoke(lost, by = hers)
            team.tasks.clear()
            val rows = records.rows.size
            changing.join()
            waits.add(testScheduler.currentTime - start)
            assertEquals(rows, records.rows.size)
            assertDone()
        }
        assertTrue(waits.size > 1 && waits.all { it in 8_000..20_000 }, "$waits")
        assertTrue(world.sent.isEmpty())
    }

    @Test
    fun `nothing is asked or waited for while no key has to change`() = runTest {
        settle()
        val mark = world.asked.size
        val start = testScheduler.currentTime
        phone.app.changeKeys()
        assertEquals(mark, world.asked.size)
        assertEquals(start, testScheduler.currentTime)
    }

    @Test
    fun `a phone that is shut out itself signs nothing, and clears the team once the records say so`() = runTest {
        settle()
        val project = project()
        phone.app.refresh()
        // The one who makes the next key of the project knows it.
        team.demand("project_member_removed", project, tang)
        team.demand("restore", project)
        phone.app.refresh()
        phone.app.changeKeys()
        assertTrue(world.sent.isEmpty())
        team.tasks.clear()

        team.shutOut(phone.gear)
        team.demand("restore")
        phone.app.refresh()
        phone.app.changeKeys()
        assertTrue(world.sent.isEmpty())
        assertEquals(TeamTrouble.NOT_ALLOWED, revoke(laptop))
        assertFalse(team.isRevoked(laptop))
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertEquals("Settlement", viewOf(project).name)
        assertUntroubled()

        team.revoke(phone.gear)
        phone.app.refresh()
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `a team whose server shut this phone out holds up no other team`() = runTest {
        settle()
        val other = world.team("Membership", desk)
        other.admit(phone.gear)
        phone.identify(other)
        phone.app.refresh()
        val before = view
        team.shutOut(phone.gear)
        // What a service still gives to a login whose devices are all out.
        val open = Regex("members|projects|devices|devices/requests|rekey|(projects/[^/]+/)?chain/from/\\d+")
        world.instead = { path ->
            val asked = path.removePrefix("/teams/${team.id}/")
            TeamWorld.refusal(403, "device_not_allowed").takeIf { asked != path && !open.matches(asked) }
        }
        other.project("Points").place(tang)
        world.now += 60_000
        phone.app.refresh()
        assertEquals(TeamReach.ANSWERED, phone.app.state.value.reach)
        assertEquals("Points", phone.view(other).projects.single().name)
        assertEquals(before.savedAtMs, view.savedAtMs)
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertNull(view.stop)
        assertNotNull(phone.keys(team))
    }

    @Test
    fun `a project that cannot change its key holds up no other one`() = runTest {
        settle()
        val stopped = project("Refunds")
        val refused = project("Billing")
        val fine = project("Settlement")
        val lost = UUID.randomUUID().toString()
        stopped.repository("https://git.example.com/pay/refunds", id = lost)
        stopped.records.items.remove("repositories/$lost/versions/1")
        phone.app.refresh()
        assertNotNull(viewOf(stopped).stop)
        val projects = listOf(stopped, refused, fine)
        for (project in projects) team.demand("restore", project)
        world.instead = { path -> TeamWorld.refusal(403, "forbidden").takeIf { path.endsWith("${refused.id}/chain") } }
        val rows = projects.map { it.records.rows.size }
        phone.app.refresh()
        phone.app.changeKeys()
        assertEquals(listOf(rows[0], rows[1], rows[2] + 1), projects.map { it.records.rows.size })
        assertEquals(listOf(true, true, false), projects.map { viewOf(it).rekeyingSinceMs != null })
        assertNull(view.stop)
    }

    @Test
    fun `nothing is signed while the server is being put back`() = runTest {
        settle()
        team.demand("restore")
        phone.app.refresh()
        val changing = launch { phone.app.changeKeys() }
        advanceTimeBy(1_000)
        team.isRestoring = true
        changing.join()
        assertTrue(view.isRestoring)
        val start = testScheduler.currentTime
        phone.app.changeKeys()
        assertEquals(start, testScheduler.currentTime)
        assertTrue(world.sent.isEmpty())
        team.isRestoring = false
        phone.app.refresh()

        // It may not be on the list again yet.
        team.people.remove(tang.account)
        world.toNoName = TeamWorld.refusal(409, "restore_replay_mode")
        phone.app.changeKeys()
        assertTrue(view.isRestoring)
        assertEquals(TeamTrouble.RESTORING, revoke(laptop))
        world.toNoName = null
        team.people[tang.account] = tang
        // A server that is behind may lack the very thing that somebody else just did.
        val bringBack = records.loseFrom(records.rows.size - 1)
        phone.app.refresh()
        assertTrue(view.isRekeying)
        phone.app.changeKeys()
        assertEquals(TeamTrouble.FAILED, revoke(laptop))
        assertTrue(world.sent.all { it == "{}" })
        bringBack()
        phone.app.refresh()
        phone.app.changeKeys()
        assertDone()
    }

    @Test
    fun `whoever the server's list does not have takes nothing out`() = runTest {
        settle()
        team.people.remove(tang.account)
        val rows = records.rows.size
        assertEquals(TeamTrouble.NOT_ALLOWED, revoke(laptop))
        assertEquals(TeamEnding.REMOVED, view.ending)
        assertNull(phone.keys(team))
        assertEquals(rows, records.rows.size)
    }

    @Test
    fun `a record that came first is read, and what waits is signed after it`() = runTest {
        settle()
        val second = Gear(he, kind = 2)
        team.add(second, by = hers)
        val project = project().also { it.place(he) }
        val first = team.shutOut(hers)
        team.shutOut(second)
        team.letGo(he, project = project)
        phone.app.refresh()
        var isInTeam = true
        var isInProject = true
        world.waits = { method, path ->
            // Another device does a part of it at the very moment, first in the team and then in the project.
            if (method == "POST" && isInTeam && path.endsWith("${team.id}/chain")) {
                isInTeam = false
                team.revoke(hers, by = desk)
                team.tasks.remove(first)
            }
            if (method == "POST" && isInProject && path.endsWith("${project.id}/chain")) {
                isInProject = false
                team.promote(tang)
                project.records.record(desk, listOf(project.records.rotation(project.records.state)))
                team.tasks.removeAll { it.project === project && it.device != null }
            }
        }
        phone.app.changeKeys()
        assertFalse(isInTeam || isInProject)
        assertTrue(records.state.devices.getValue(second.hex).revoked)
        assertEquals(listOf(TeamOperation.ProjectRevokeMember(he.id, 1)), last(project.records).steps)
        assertEquals(1, last(project.records).events.size)
        assertDone()

        // It goes by the team as that is by then, also when nothing came first in the project itself.
        team.demand("restore", project)
        phone.app.refresh()
        isInProject = true
        world.waits = { method, path ->
            if (method == "POST" && isInProject && path.endsWith("${project.id}/chain")) {
                isInProject = false
                team.promote(he)
            }
        }
        phone.app.changeKeys()
        assertFalse(isInProject)
        assertEquals(records.state.head, last(project.records).teamHead)
        assertDone()

        // When nothing is left of it, nothing is signed.
        team.demand("restore", project)
        phone.app.refresh()
        isInProject = true
        world.waits = { method, path ->
            if (method == "POST" && isInProject && path.endsWith("${project.id}/chain")) {
                isInProject = false
                project.records.record(desk, listOf(project.records.rotation(project.records.state)))
                team.tasks.clear()
            }
        }
        phone.app.changeKeys()
        assertFalse(isInProject)
        assertArrayEquals(desk.id, last(project.records).signer)
        assertDone()
    }

    @Test
    fun `what the server does not take or goes on asking for is not tried without end`() = runTest {
        settle()
        team.demand("restore")
        phone.app.refresh()
        world.instead = { path -> TeamWorld.refusal(409, "chain_conflict").takeIf { path.endsWith("/chain") } }
        val mark = world.asked.size
        phone.app.changeKeys()
        assertEquals(2, world.asked.drop(mark).count { it.endsWith("/chain") })
        assertTrue(view.isRekeying)
        assertUntroubled()

        world.instead = { null }
        team.forgetsWhatIsDone = true
        val rows = records.rows.size
        phone.app.changeKeys()
        assertEquals(rows + 1, records.rows.size)
        assertTrue(view.isRekeying)
        assertUntroubled()
    }

    @Test
    fun `where the server takes no record of this phone, others have some time for that`() = runTest {
        settle()
        val project = project()
        suspend fun beRefused() {
            phone.app.refresh()
            world.instead = { path -> TeamWorld.refusal(403, "commit_forbidden").takeIf { path.endsWith("/chain") } }
            phone.app.changeKeys()
            world.instead = { null }
        }
        for (place in listOf(null, project)) {
            val scope = place?.records ?: records
            val rows = scope.rows.size
            team.demand("restore", place)
            beRefused()
            val mark = world.asked.size
            world.now += 9 * 60_000
            phone.app.changeKeys()
            assertEquals(mark, world.asked.size)
            world.now += 2 * 60_000
            phone.app.changeKeys()
            assertEquals(rows + 1, scope.rows.size)
            assertDone()
        }

        // The user does not have to wait for others.
        val somebody = Person("Somebody")
        team.admit(Gear(somebody))
        project.place(somebody)
        breakKey(project.records)
        val asked = team.demand("restore", project)
        beRefused()
        assertEquals(TeamAccess.BROKEN, viewOf(project).access)
        assertNull(phone.app.renewKey(team.id, project.id))
        assertEquals(listOf(asked.id), last(project.records).asked)
    }

    @Test
    fun `a last record that this phone knows to be another one is not signed`() = runTest {
        val others = listOf<(WorldProject, ProjectAnchor) -> ChainHead>(
            { _, anchor -> anchor.head.copy(hash = ByteArray(32) { 7 }) },
            { project, anchor -> project.records.states[anchor.head.seq.toInt() - 1].head!! },
        )
        for (other in others) {
            settle()
            team.promote(tang)
            val project = project(lead = laptop)
            phone.app.refresh()
            team.anchorsAre = { it.copy(head = other(project, it)) }
            val rows = records.rows.size
            assertEquals(TeamTrouble.DIFFERENT, revoke(laptop))
            assertEquals("chain_conflict", view.stop?.reason)
            assertNull(viewOf(project).stop)
            assertEquals(TeamTrouble.STOPPED, revoke(laptop))
            assertEquals(rows, records.rows.size)

            settle()
            team.promote(he)
            val led = project(lead = hers)
            phone.app.refresh()
            team.letGo(he)
            team.anchorsAre = { it.copy(head = other(led, it)) }
            phone.app.refresh()
            phone.app.changeKeys()
            assertEquals("chain_conflict", view.stop?.reason)
            assertEquals(listOf("chain_conflict"), alarms())
            assertTrue(he.hex in records.state.members)
        }
    }

    // A key that came and does not work.

    /** The newest key, which this phone has not asked for so far, is something that does not open. */
    private fun breakKey(place: WorldRecords) {
        place.envelopes[place.state.epoch to phone.gear.hex] = ByteArray(80)
    }

    @Test
    fun `a key that does not work is changed when the user says so`() = runTest {
        settle()
        val project = project()
        for (place in listOf(records, project.records)) {
            val id = project.id.takeIf { place !== records }
            fun access() = if (id == null) view.access else viewOf(project).access
            // A newcomer brings a new key.
            val somebody = Person("Somebody")
            team.admit(Gear(somebody))
            if (id != null) project.place(somebody)
            breakKey(place)
            val epoch = place.state.epoch
            phone.app.refresh()
            assertEquals(TeamAccess.BROKEN, access())
            // Something is written there that this phone has not heard of.
            if (id == null) team.promote(somebody) else project.rename("Refunds")
            assertNull(phone.app.renewKey(team.id, id))
            assertEquals(epoch + 1, place.state.epoch)
            assertTrue(last(place).steps.isEmpty() && last(place).events.isEmpty())
            phone.app.look(team.id)
            assertEquals(TeamAccess.READY, access())
            assertNull(view.stop)
        }
    }

    @Test
    fun `no key is changed that came all right in the meantime, or that is still to come`() = runTest {
        settle()
        team.admit(Gear(Person("Somebody")))
        val place = records.state.epoch to phone.gear.hex
        val good = records.envelopes.getValue(place)
        breakKey(records)
        phone.app.refresh()
        assertEquals(TeamAccess.BROKEN, view.access)
        val rows = records.rows.size
        records.envelopes.remove(place)
        assertNull(phone.app.renewKey(team.id))
        records.envelopes[place] = good
        assertNull(phone.app.renewKey(team.id))
        assertEquals(rows, records.rows.size)
        phone.app.look(team.id)
        assertEquals(TeamAccess.READY, view.access)
    }

    @Test
    fun aManualRotationCooldownDoesNotBlockRevokingAnotherDevice() = runTest {
        settle()
        team.admit(Gear(Person("Somebody")))
        breakKey(records)
        val path = "/teams/${team.id}/chain"
        world.instead = { if (it == path) TeamWorld.tooMany(90) else null }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.renewKey(team.id))
        world.instead = { null }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.renewKey(team.id))
        assertEquals(1, world.asked.count { it == path })
        assertNull(revoke(laptop))
        assertTrue(team.isRevoked(laptop))
        assertEquals(2, world.asked.count { it == path })
    }

    @Test
    fun aProjectRotationLimitLetsOtherProjectsAndPendingTasksProceed() = runTest {
        settle()
        val first = project()
        val other = project("Migration")
        breakKey(first.records)
        breakKey(other.records)
        phone.app.refresh()
        val path = "/teams/${team.id}/projects/${first.id}/chain"
        world.instead = { if (it == path) TeamWorld.tooMany(90) else null }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.renewKey(team.id, first.id))
        world.instead = { null }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.renewKey(team.id, first.id))
        val epoch = other.records.state.epoch
        assertNull(phone.app.renewKey(team.id, other.id))
        assertEquals(epoch + 1, other.records.state.epoch)
        val task = team.demand("restore", first)
        assertNull(phone.app.renewKey(team.id, first.id))
        assertEquals(listOf(task.id), last(first.records).asked)
        assertEquals(2, world.asked.count { it == path })
    }

    @Test
    fun `changing a key goes along with what waits, and only so often without that`() = runTest {
        settle()
        team.admit(Gear(Person("Somebody")))
        breakKey(records)
        val asked = team.shutOut(hers)
        phone.app.refresh()
        assertNull(phone.app.renewKey(team.id))
        assertEquals(listOf(asked.id), last(records).asked)
        assertTrue(team.rotations.isEmpty())

        repeat(6) {
            breakKey(records)
            assertNull(phone.app.renewKey(team.id))
        }
        breakKey(records)
        val rows = records.rows.size
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.renewKey(team.id))
        assertEquals(rows, records.rows.size)
    }

    // Devices of the same person.

    @Test
    fun `another device of the same person leaves with a record of this phone`() = runTest {
        settle()
        team.promote(tang)
        val project = project(lead = laptop)
        phone.app.refresh()
        assertEquals(setOf(laptop, phone.gear).map { TeamIds.text(it.id) }.toSet(), view.devices.map { it.id }.toSet())
        assertNull(revoke(laptop))
        val left = last(records)
        assertEquals(listOf(TeamOperation.DeviceRevoke(laptop.id, 1)), left.steps)
        assertTrue(left.events.isEmpty())
        assertEquals(listOf(project.id), left.anchors.map { TeamIds.text(it.project) })
        phone.app.look(team.id)
        assertTrue(view.devices.single().isThisPhone)
        assertEquals(TeamAccess.READY, view.access)

        // The project follows without anybody's hand.
        assertNotNull(viewOf(project).rekeyingSinceMs)
        phone.app.changeKeys()
        assertTrue(project.records.state.recipients.none { it.contentEquals(laptop.id) })
        assertDone()
    }

    @Test
    fun `only the devices of the same person are taken out here, and once`() = runTest {
        settle()
        val rows = records.rows.size
        assertEquals(TeamTrouble.NOT_ALLOWED, revoke(hers))
        assertEquals(TeamTrouble.NOT_ALLOWED, revoke(desk))
        assertEquals(TeamTrouble.GONE, revoke(Gear(tang)))
        assertEquals(rows, records.rows.size)
        team.revoke(laptop, by = laptop)
        assertNull(revoke(laptop))
        assertEquals(rows + 1, records.rows.size)
        assertUntroubled()
    }

    @Test
    fun `a device leaves after the keys that wait were changed`() = runTest {
        settle()
        team.demand("restore")
        assertEquals(TeamTrouble.REKEYING, revoke(laptop))
        assertFalse(team.isRevoked(laptop))
        phone.app.look(team.id)
        phone.app.changeKeys()
        assertNull(revoke(laptop))
        assertTrue(team.isRevoked(laptop))
        phone.app.look(team.id)
        assertDone()
    }

    @Test
    fun `a device that the server shut out is on its way until the records have it`() = runTest {
        settle()
        val id = TeamIds.text(laptop.id)
        assertEquals(listOf(id), view.otherDevices.map { it.id })
        team.shutOut(laptop)
        phone.app.look(team.id)
        fun assertLeaving() {
            assertEquals(listOf(id), view.devices.filter { it.isLeaving }.map { it.id })
            // It lets nothing in any more.
            assertTrue(view.otherDevices.isEmpty())
        }
        assertLeaving()
        // Reading the team again shows it that way all along.
        var isAsked = false
        world.waits = { _, path ->
            if (path.endsWith("/rekey")) {
                isAsked = true
                assertLeaving()
            }
        }
        phone.app.look(team.id)
        assertTrue(isAsked)
        world.waits = { _, _ -> }
        phone.app.changeKeys()
        phone.app.look(team.id)
        assertEquals(listOf(true), view.devices.map { it.isThisPhone && !it.isLeaving })
        assertDone()
    }

    @Test
    fun `a device leaves after a record that came first, but not after one again and again`() = runTest {
        settle()
        var isLeft = 1
        world.waits = { method, path ->
            if (method == "POST" && path.endsWith("/chain") && isLeft-- > 0) team.admit(Gear(Person("Somebody")))
        }
        assertNull(revoke(laptop))
        assertTrue(team.isRevoked(laptop))

        settle()
        isLeft = 2
        assertEquals(TeamTrouble.CHANGED, revoke(laptop))
        assertFalse(team.isRevoked(laptop))
        assertNull(revoke(laptop))
        assertUntroubled()
    }

    @Test
    fun `a phone can take itself out, also as the last device of the owner`() = runTest {
        settle()
        assertNull(revoke(phone.gear))
        assertEquals(listOf(TeamOperation.DeviceRevoke(phone.gear.id, 1)), last(records).steps)
        phone.app.look(team.id)
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertNull(phone.keys(team))
        assertTrue(world.alarms.isEmpty())

        settle(lin)
        assertNull(revoke(desk))
        phone.app.look(team.id)
        assertEquals(1, view.devices.size)
        assertNull(revoke(phone.gear))
        phone.app.look(team.id)
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertNull(phone.keys(team))
    }

    @Test
    fun `whoever has none of their devices at hand has the server shut them out, and asks anew`() = runTest {
        settle()
        val old = phone
        val new = newPhone(tang)
        new.app.refresh()
        assertNull(new.app.ask(team.id))
        val first = new.view(team).request!!.id
        val lost = setOf(laptop, old.gear).mapTo(HashSet()) { TeamIds.text(it.id) }

        // That takes a sign-in of just now.
        world.isSignInOld = true
        assertEquals(TeamTrouble.SIGN_IN_AGAIN, new.app.replace(team.id, lost))
        assertTrue(team.tasks.isEmpty())
        assertEquals(first, new.view(team).request!!.id)
        world.isSignInOld = false
        // Neither does it work with one whose own devices the team took out.
        world.instead = { path -> TeamWorld.refusal(403, "device_not_allowed").takeIf { "/devices/" in path } }
        assertEquals(TeamTrouble.SIGN_IN_AGAIN, new.app.replace(team.id, lost))
        world.instead = { null }
        assertNull(new.app.replace(team.id, lost))
        assertEquals(setOf(laptop.hex, old.gear.hex), team.tasks.map { it.device!!.hex }.toSet())
        val second = new.view(team).request!!
        assertNotEquals(first, second.id)
        assertEquals(RequestStage.WAITING, second.stage)
        assertEquals("withdrawn", team.requests.getValue(first).outcome)

        // One that is out already is no obstacle.
        team.revoke(laptop)
        team.tasks.clear()
        assertNull(new.app.replace(team.id, lost))
        assertEquals(old.gear.hex, team.tasks.single().device!!.hex)
    }

    @Test
    fun `whoever is in, or owns the team, has another way to take out lost devices`() = runTest {
        settle()
        val devices = setOf(TeamIds.text(laptop.id))
        assertEquals(TeamTrouble.NOT_ALLOWED, phone.app.replace(team.id, devices))
        val new = newPhone(lin)
        new.app.refresh()
        assertEquals(TeamTrouble.NOT_ALLOWED, new.app.replace(team.id, setOf(TeamIds.text(desk.id))))
        assertNull(new.view(team).request)
        assertTrue(team.tasks.isEmpty())
    }

    @Test
    fun `a phone that is to forget the server leaves the teams it is in`() = runTest {
        settle()
        val other = world.team("Membership", desk)
        other.admit(phone.gear)
        phone.identify(other)
        val third = world.team("Points", desk)
        third.people[tang.account] = tang
        phone.app.refresh()
        world.isOffline = true
        val mark = world.asked.size
        phone.app.leaveAll()
        assertEquals(mark + 1, world.asked.size)
        world.isOffline = false
        assertFalse(team.isRevoked(phone.gear))
        phone.app.leaveAll()
        assertTrue(team.isRevoked(phone.gear) && other.isRevoked(phone.gear))
        assertEquals(1, third.records.rows.size)
    }
}
