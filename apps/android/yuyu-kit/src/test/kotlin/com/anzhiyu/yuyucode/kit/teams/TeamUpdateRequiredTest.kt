package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

class TeamUpdateRequiredTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val desk = Gear(Person("Owner"))
    private val member = Person("Member")
    private val team = world.team("Payments", desk)
    private val phone by lazy { WorldPhone(world, member, folder) }
    private val state get() = phone.app.state.value
    private val view get() = phone.view(team)
    private val update = TeamWorld.refusal(426, "client_upgrade_required")
    private lateinit var project: WorldProject

    @BeforeEach
    fun settle() {
        phone.identify(team)
        team.admit(phone.gear)
        project = team.project("Settlement")
        project.place(member)
        val rules = UUID.randomUUID().toString()
        val text = project.records.resource(desk, rules, "Settlement rules", "Round half up.")
        project.activate(Triple(rules, false, text))
    }

    private fun askedSince(mark: Int, part: String) = world.asked.drop(mark).count { part in it }

    @Test
    fun `an update requested for one team keeps its text and lets other teams sync`() = runTest {
        phone.app.refresh()
        val before = view
        val other = world.team("Other", desk)
        phone.identify(other)
        other.admit(phone.gear)
        world.instead = { path -> update.takeIf { "/teams/${team.id}/chain/" in path } }
        phone.app.refresh()
        assertEquals(TeamStanding.APPROVED, phone.view(other).standing)
        assertEquals(before.copy(updateRequired = true), view)
        assertFalse(view.canSign)
        assertNotNull(phone.keys(team))
        assertEquals("Round half up.", phone.text(team, view.resources.single()))
        assertTrue(world.alarms.isEmpty())

        world.instead = { null }
        val mark = world.asked.size
        phone.app.refresh(timed = true)
        phone.app.look(team.id)
        phone.app.resync(team.id)
        assertEquals(TeamTrouble.UPDATE_REQUIRED, phone.app.ask(team.id))
        assertEquals(0, askedSince(mark, team.id))
        assertTrue(askedSince(mark, other.id) > 0)

        phone.restart()
        phone.app.refresh()
        assertEquals(before, view)
        assertTrue(askedSince(mark, team.id) > 0)
    }

    @Test
    fun `an update on a project request pauses the whole team without losing checked resources`() = runTest {
        phone.app.refresh()
        val before = view
        world.instead = { path -> update.takeIf { "/projects/${project.id}/chain/" in path } }
        phone.app.refresh()
        assertEquals(before.copy(updateRequired = true), view)
        val mark = world.asked.size
        phone.app.lookAtWaiting(team.id)
        phone.app.tend(team.id)
        assertEquals(TeamTrouble.UPDATE_REQUIRED, phone.app.renewKey(team.id, project.id))
        phone.app.refresh(timed = true)
        assertEquals(0, askedSince(mark, team.id))
        assertEquals("Round half up.", phone.text(team, view.projects.single().resources.single()))
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `an update reply to an earlier login leaves the current team active`() = runTest {
        phone.app.refresh()
        world.instead = { path ->
            if ("/teams/${team.id}/chain/" in path) {
                phone.signIn.session = YuyuAccount.Session(1)
                update
            } else null
        }
        phone.app.refresh()
        assertFalse(view.updateRequired)
        val mark = world.asked.size
        world.instead = { null }
        phone.app.refresh()
        assertTrue(askedSince(mark, team.id) > 0)
    }

    @Test
    fun `only the matching update response pauses list polling`() = runTest {
        phone.app.refresh()
        val before = view
        for (other in listOf(
            TeamWorld.refusal(426, "other"),
            TeamWorld.refusal(409, "client_upgrade_required"),
            AccountHttpResponse(426, "<html>".toByteArray()),
        )) {
            world.instead = { path -> other.takeIf { path == "/teams" } }
            phone.app.refresh()
            assertFalse(state.updateRequired)
            assertEquals(before, view)
        }
        val mark = world.asked.size
        world.instead = { path -> update.takeIf { path == "/teams" } }
        phone.app.refresh()
        phone.app.refresh(timed = true)
        phone.app.look(team.id)
        assertTrue(state.updateRequired)
        assertEquals(before.copy(updateRequired = true), view)
        assertEquals(listOf("/teams"), world.asked.drop(mark))
    }
}
