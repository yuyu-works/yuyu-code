package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.io.File
import java.util.UUID

class TeamProjectRotationTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val team = world.team("Payments", Gear(Person("Owner")))
    private val old = Gear(Person("Member"))
    private val lead by lazy { WorldPhone(world, Person("Lead"), File(folder, "lead")) }
    private val replacement by lazy { WorldPhone(world, old.person, File(folder, "replacement")) }

    private fun projects(
        count: Int,
        approvedHere: Boolean = false,
        team: WorldTeam = this.team,
        beforeRevocation: (List<WorldProject>) -> Unit = {},
    ): List<WorldProject> {
        lead.identify(team)
        replacement.identify(team)
        team.admit(lead.gear)
        team.promote(lead.person)
        team.admit(old)
        val projects = List(count) { team.project("Project $it", lead.gear) }
        for (project in setOf(projects.first(), projects.last())) project.place(old.person)
        // A project cannot publish with a revoked recipient until its key has rotated.
        beforeRevocation(projects)
        team.revoke(old)
        team.admit(replacement.gear, by = if (approvedHere) lead.gear else team.owner)
        return projects
    }

    @Test
    fun aSplittingProjectBatchLeavesRoomForTheTeam() = runTest {
        val project = prepareBothDeliveries()
        val target = "/projects/${project.id}/envelopes"
        world.instead = { if (it.endsWith(target)) TeamWorld.refusal(409, TeamCallException.CONFLICT) else null }
        lead.app.refresh()
        assertTrue(world.asked.count { it.endsWith(target) } >= 2)
        assertTrue(team.handedOver.any { it.first == null })
        assertTrue(world.asked.size <= 100)
    }

    @Test
    fun aSplittingTeamBatchLeavesRoomForAProject() = runTest {
        val project = prepareBothDeliveries(approvedHere = true)
        val target = "/teams/${team.id}/envelopes"
        world.instead = { if (it.endsWith(target)) TeamWorld.refusal(409, TeamCallException.CONFLICT) else null }
        lead.app.refresh()
        assertTrue(world.asked.count { it.endsWith(target) } >= 2)
        assertTrue(team.handedOver.any { it.first == project.id && it.third == replacement.gear.hex })
        assertTrue(world.asked.size <= 100)
    }

    @Test
    fun aLostTeamReceiptLeavesItsBatchPendingWhileProjectsAndOtherTeamsProceed() = runTest {
        val project = prepareBothDeliveries()
        val other = world.team("Support", team.owner)
        val next = projects(1, team = other).single()
        val target = "/teams/${team.id}/envelopes"
        fun saved() = SavedTeam.decode(lead.store.read(lead.person.account, team.id, TeamSession.STATE)!!)
        world.losesAnswer = { method, path -> method == "POST" && path == target }
        lead.app.refresh()
        assertEquals(1, world.asked.count { it == target })
        assertTrue(team.handedOver.any { it.first == null })
        assertFalse(saved().handed.keys.any { it.startsWith("${SavedTeam.WHOLE_TEAM}/") })
        assertTrue(team.handedOver.any { it.first == project.id && it.third == replacement.gear.hex })
        assertTrue(other.handedOver.any { it.first == next.id && it.third == replacement.gear.hex })
        assertTrue(world.asked.size <= 100)

        lead.restart()
        world.now += 61_000
        world.losesAnswer = { _, _ -> false }
        world.asked.clear()
        lead.app.refresh()
        assertEquals(listOf(target), world.asked.filter { it.endsWith("/envelopes") })
        assertTrue(saved().handed.keys.any { it.startsWith("${SavedTeam.WHOLE_TEAM}/") })
    }

    @Test
    fun aFailedSharedTaskRecheckStopsHandoffsForThatTeam() = runTest {
        val project = prepareBothDeliveries()
        val tasks = "/teams/${team.id}/rekey"
        // The initial reading succeeds. Only the check immediately before the team post fails.
        var checks = 0
        world.instead = { path ->
            if (path == tasks && ++checks == 2) TeamWorld.refusal(403, "forbidden") else null
        }
        lead.app.refresh()
        assertEquals(2, checks)
        assertTrue(world.asked.none { it.endsWith("/envelopes") })

        world.instead = { null }
        lead.app.refresh()
        assertTrue(team.handedOver.any { it.first == null })
        assertTrue(team.handedOver.any { it.first == project.id && it.third == replacement.gear.hex })
    }

    // This phone approved one replacement. It also owes a project handoff, either
    // as the approver of that same device or as a colleague of the other person.
    // Either batch can split often enough to consume a whole reading on its own.
    private fun prepareBothDeliveries(approvedHere: Boolean = false): WorldProject {
        lead.identify(team)
        replacement.identify(team)
        team.admit(lead.gear)
        team.promote(lead.person)
        team.admit(old)
        val other = Gear(Person("Another member"))
        team.admit(other)
        val project = team.project("Expenses", lead.gear)
        project.place(old.person)
        repeat(9) {
            val peer = Gear(Person("Peer $it"))
            team.admit(peer)
            project.place(peer.person)
        }
        team.revoke(old)
        team.revoke(other)
        team.admit(replacement.gear, by = if (approvedHere) lead.gear else team.owner)
        team.admit(Gear(other.person), by = if (approvedHere) team.owner else lead.gear)
        return project
    }

    @ParameterizedTest
    @ValueSource(booleans = [false, true])
    fun aProjectKeyReadLimitDoesNotHoldUpAnotherVerifiedProject(atGateway: Boolean) = runTest {
        val (ready, waiting) = projects(2)
        waiting.records.resource(lead.gear, UUID.randomUUID().toString(), "Guide", "Keep this text.")
        team.demand("restore")
        lead.app.refresh()
        assertTrue(team.handedOver.isEmpty())
        val before = lead.view(team)
        val guide = before.resources.single()
        val keys = lead.keys(team)!!
        lead.store.saveKeys(lead.person.account, team.id, keys.without(waiting.id))
        lead.restart()
        team.tasks.clear()
        world.asked.clear()
        fun keyRead(path: String) = "/projects/${waiting.id}/devices/" in path && "/envelopes/from/" in path
        val limited = if (atGateway) {
            AccountHttpResponse(429, "<html>Busy</html>".toByteArray(), mapOf("Retry-After" to "90"))
        } else TeamWorld.tooMany(90)
        world.instead = { if (keyRead(it)) limited else null }
        val sent = Triple(ready.id, 2L, replacement.gear.hex)
        repeat(2) {
            lead.app.refresh()
            assertEquals(listOf(sent), team.handedOver)
            assertEquals(1, world.asked.count(::keyRead))
            val view = lead.view(team)
            assertEquals(before.projects.last().name, view.projects.last().name)
            assertEquals(guide, view.resources.single())
            val saved = SavedTeam.decode(lead.store.read(lead.person.account, team.id, TeamSession.STATE)!!)
            assertEquals(waiting.id, saved.nextProject)
        }
        world.now += 90_000
        world.instead = { null }
        lead.app.refresh()
        assertEquals(2, world.asked.count(::keyRead))
        assertEquals(listOf(sent, Triple(waiting.id, 2L, replacement.gear.hex)), team.handedOver)
        assertEquals("Keep this text.", lead.text(team, guide))
    }

    @Test
    fun aHundredProjectsTakeTurnsAcrossRestartsWithoutLosingEarlierWork() = runTest {
        val all = projects(100)
        val first = all.first()
        val last = all.last()
        first.records.resource(lead.gear, UUID.randomUUID().toString(), "Guide", "Keep this text.")
        val shared = listOf(first, last)
        val expected = shared.map { Triple(it.id, 2L, replacement.gear.hex) }

        suspend fun refresh(): String {
            world.asked.clear()
            lead.app.refresh()
            assertTrue(world.asked.size <= 100)
            assertEquals(all.map { it.id }, lead.view(team).projects.map { it.id })
            return world.asked.first { "/projects/" in it && "/chain/from/" in it }.substringBefore("/chain/")
        }
        val start = refresh()
        assertEquals(expected.take(1), team.handedOver)
        assertFalse(lead.view(team).areResourcesRead)
        val guide = lead.view(team).resources.single()
        lead.restart()
        world.now += 61_000
        assertNotEquals(start, refresh())
        assertEquals("Keep this text.", lead.text(team, guide))
        for (pass in 1..20) {
            if (team.handedOver == expected && lead.view(team).projects.all { it.name != null }) break
            world.now += 61_000
            refresh()
        }
        assertEquals(expected, team.handedOver)
        assertEquals(List(100) { "Project $it" }, lead.view(team).projects.map { it.name })
        assertTrue(lead.view(team).areResourcesRead)
        assertEquals("Keep this text.", lead.text(team, guide))
        replacement.app.refresh()
        for (project in shared) {
            val keys = replacement.keys(team)!!.of(project.id)
            assertEquals(setOf(2L), keys.keys)
            assertArrayEquals(project.records.keys.getValue(2L), keys.getValue(2L))
        }
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun aSecondLargeTeamGetsTheNextFullTurnEvenIfItsReadAlreadyStarted() = runTest {
        val other = world.team("Support", team.owner)
        val first = projects(20)
        val second = projects(20, team = other)
        // Leave just one request for the other team. It starts reading but cannot reach its grants.
        val prefix = "/teams/${team.id}/projects/"
        world.waits = { _, path ->
            if (path.startsWith(prefix) && path.endsWith("/resources")) {
                val last = world.asked.last { it.startsWith(prefix) && it.endsWith("/chain/from/0") }
                if (path == last.substringBefore("/chain/") + "/resources") {
                    val project = team.projects.getValue(path.removePrefix(prefix).substringBefore('/'))
                    repeat(99 - world.asked.size) {
                        project.records.resource(lead.gear, UUID.randomUUID().toString(), "Guide $it", "Notes.")
                    }
                }
            }
        }
        lead.app.refresh()
        assertEquals(100, world.asked.size)
        assertTrue(world.asked.last().startsWith("/teams/${other.id}/chain/"))
        assertTrue(other.handedOver.isEmpty())
        world.waits = { _, _ -> }
        repeat(5) { pass ->
            world.now += 61_000
            world.asked.clear()
            lead.app.refresh()
            assertTrue(world.asked.size <= 100)
            if (pass == 0) assertTrue(world.asked[1].startsWith("/teams/${other.id}/chain/"))
        }
        for ((group, projects) in listOf(team to first, other to second)) {
            val shared = listOf(projects.first(), projects.last())
            assertEquals(shared.map { Triple(it.id, 2L, replacement.gear.hex) }, group.handedOver)
        }
    }

    @Test
    fun aLongProjectLeavesRoomToCheckAndSubmitForTheOneBeforeIt() = runTest {
        // Another team's texts leave enough for the first grant and part of the second chain.
        lead.identify(team)
        team.admit(lead.gear)
        repeat(56) { team.records.resource(team.owner, UUID.randomUUID().toString(), "Guide $it", "Notes.") }
        val other = world.team("Support", team.owner)
        val (first, last) = projects(2, team = other) { projects ->
            repeat(40) { projects.last().rename("Revision $it") }
        }
        lead.app.refresh()
        val history = "/projects/${last.id}/chain/from/"
        assertTrue(world.asked.any { it.endsWith(history + "0") })
        assertTrue(world.asked.size <= 100)
        val firstBatch = Triple(first.id, 2L, replacement.gear.hex)
        assertEquals(listOf(firstBatch), other.handedOver)

        lead.restart()
        world.asked.clear()
        world.now += 61_000
        lead.app.refresh()
        assertTrue(world.asked.size <= 100)
        assertNotEquals("0", world.asked.first { history in it }.substringAfter(history))
        assertEquals(listOf(firstBatch, Triple(last.id, 2L, replacement.gear.hex)), other.handedOver)
    }

    @Test
    fun anActivatedTextWaitsUntilAfterTheGrantAndDelivery() = runTest { activatedText(approvedHere = false) }

    @Test
    fun anApproverAlsoDeliversBeforeReadingActivatedTexts() = runTest { activatedText(approvedHere = true) }

    private suspend fun activatedText(approvedHere: Boolean) {
        val id = UUID.randomUUID().toString()
        val project = projects(1, approvedHere) { projects ->
            val shared = projects.single()
            shared.activate(Triple(id, false, shared.records.resource(lead.gear, id, "Guide", "A copy.")))
        }.single()
        lead.app.refresh()
        val delivered = world.asked.indexOfFirst { it.endsWith("/projects/${project.id}/envelopes") }
        val opened = world.asked.indexOfFirst { "/resources/$id/versions/" in it }
        assertTrue(delivered in 0 until opened)
        assertEquals(listOf(Triple(project.id, 2L, replacement.gear.hex)), team.handedOver.filter { it.first == project.id })
        assertEquals("A copy.", lead.text(team, lead.view(team).projects.single().resources.single()))
    }
}
