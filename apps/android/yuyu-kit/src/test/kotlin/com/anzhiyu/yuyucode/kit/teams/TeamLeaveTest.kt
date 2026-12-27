package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

class TeamLeaveTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val owner = Person("Owner")
    private val desk = Gear(owner)
    private val me = Person("Member")
    private val team = world.team("Studio", desk)
    private val phone by lazy { WorldPhone(world, me, folder) }
    private val app get() = phone.app
    private val view get() = phone.view(team)
    private val posts get() = world.asked.filter { it.endsWith("/leave") }

    private fun join(isLead: Boolean = false): WorldProject {
        phone.identify(team)
        team.admit(phone.gear)
        return team.project("Garden").also { project ->
            project.place(me, isLead)
            val id = UUID.randomUUID().toString()
            val rules = project.records.resource(desk, id, "Rules", "Keep this private")
            project.activate(Triple(id, false, rules))
        }
    }

    private suspend fun preview(project: WorldProject? = null) =
        app.checkLeave(team.id, project?.id) as TeamLeave.Confirmation

    @Test
    fun `project receipt clears only that project even offline after restart`() = runTest {
        val project = join()
        val other = team.project("Orchard").also { it.place(me) }
        app.refresh()
        val rules = view.resources.single()
        assertEquals("Keep this private", phone.text(team, rules))
        val keys = phone.keys(team)!!
        val question = preview(project)
        assertTrue(posts.isEmpty())
        assertTrue(question.emptyProjects.isEmpty())
        assertEquals(TeamLeave.Left(false), app.confirmLeave(question))
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        assertEquals(listOf("/teams/${team.id}/projects/${project.id}/leave"), posts)
        assertEquals("{}", world.sent.last())
        assertTrue(me.account in team.people)
        assertEquals(other.id, view.projects.single().id)

        world.isOffline = true
        phone.restart()
        app.load()
        assertEquals(other.id, view.projects.single().id)
        assertEquals(1, view.projectCount)
        assertTrue(view.resources.isEmpty())
        assertNull(phone.text(team, rules))
        assertFalse(phone.files(team).any { project.id in it })
        val remaining = phone.keys(team)!!
        assertNull(remaining.projects[project.id])
        assertArrayEquals(keys.without(project.id).encoded(), remaining.encoded())
        val state = TeamSession.read(phone.store, me.account, team.id)!!.saved
        assertFalse(state.encoded().decodeToString().contains(project.id))
    }

    @Test
    fun `admin leaves only their own team and can return only as a new device`() = runTest {
        join()
        team.promote(me)
        val other = world.team("Other", desk)
        phone.identify(other)
        other.admit(phone.gear)
        phone.store.saveKeys(owner.account, team.id, TeamKeys(device = desk.keys))
        app.refresh()
        val otherKeys = phone.keys(other)!!.encoded()
        val rules = view.resources.single()
        assertEquals(TeamLeave.Left(false), app.confirmLeave(preview()))
        assertEquals(listOf("/teams/${team.id}/leave"), posts)
        assertEquals("{}", world.sent.last())
        assertTrue(owner.account in team.people)
        assertFalse(me.account in team.people)
        assertNull(phone.keys(team))
        assertNull(phone.text(team, rules))
        assertEquals(listOf(TeamSession.STATE), phone.files(team))
        phone.restart()
        app.load()
        assertEquals(other.id, app.state.value.teams.single().id)
        assertArrayEquals(otherKeys, phone.keys(other)!!.encoded())
        assertNotNull(phone.store.keys(owner.account, team.id)?.device)
        team.people[me.account] = me
        app.refresh()
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertTrue(view.projects.isEmpty())
    }

    @Test
    fun `owner may leave a project with another lead but not the team`() = runTest {
        join(isLead = true)
        val lead = WorldPhone(world, owner, folder)
        lead.identify(team)
        team.add(lead.gear, desk)
        lead.app.refresh()
        assertEquals(TeamLeave.Blocked(TeamTrouble.TEAM_OWNER), lead.app.checkLeave(team.id))
        assertTrue(lead.app.checkLeave(team.id, team.projects.keys.single()) is TeamLeave.Confirmation)
        assertTrue(posts.isEmpty())
    }

    @Test
    fun `active grants block a last lead and distinguish a sole member from an empty project warning`() = runTest {
        val project = join(isLead = true)
        app.refresh()
        project.people.remove(owner.account)
        val another = Person("Another")
        project.people[another.account] = another
        val blocked = TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf("Garden"))
        assertEquals(blocked, app.checkLeave(team.id))
        assertEquals(blocked, app.checkLeave(team.id, project.id))
        project.people.remove(another.account)
        assertEquals(TeamLeave.Blocked(TeamTrouble.LAST_MEMBER), app.checkLeave(team.id, project.id))
        val question = preview()
        assertEquals(listOf("Garden"), question.emptyProjects)
        project.people[owner.account] = owner
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        assertTrue(posts.isEmpty())
    }

    @Test
    fun `recheck earlier projects before submitting and check restore mode again`() = runTest {
        val project = join()
        val second = team.project("Orchard").also { it.place(me) }
        app.refresh()
        val question = preview()
        world.waits = { _, path ->
            if (path.endsWith("/${second.id}/members")) project.people.remove(owner.account)
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        val next = preview()
        world.isRestoring = true
        assertEquals(TeamLeave.Blocked(TeamTrouble.RESTORING), app.confirmLeave(next))
        assertTrue(posts.isEmpty())
    }

    @Test
    fun `a confirmation cannot follow a different account or a restart`() = runTest {
        val project = join()
        app.refresh()
        val question = preview(project)
        val other = WorldPhone(world, owner, folder)
        other.identify(team)
        team.add(other.gear, desk)
        other.app.refresh()
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), other.app.confirmLeave(question))
        phone.restart()
        app.refresh()
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        assertTrue(posts.isEmpty())
    }

    @Test
    fun `refusals keep local access and retry needs a new confirmation`() = runTest {
        val project = join()
        app.refresh()
        val keys = phone.keys(team)!!.encoded()
        for ((code, reason) in listOf(
            "last_lead" to TeamTrouble.LAST_LEAD,
            "last_member" to TeamTrouble.LAST_MEMBER,
            "team_owner" to TeamTrouble.TEAM_OWNER,
            "restore_replay_mode" to TeamTrouble.RESTORING,
            "not_found" to TeamTrouble.GONE,
        )) {
            val question = preview(project)
            world.instead = { path ->
                if (path.endsWith("/leave")) TeamWorld.refusal(if (code == "not_found") 404 else 409, code) else null
            }
            assertEquals(TeamLeave.Blocked(reason), app.confirmLeave(question))
            assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
            assertEquals(project.id, view.projects.single().id)
            assertArrayEquals(keys, phone.keys(team)!!.encoded())
        }
        assertEquals(5, posts.size)
    }

    @Test
    fun `unreadable grants or a failed intent write prevent dispatch`() = runTest {
        val project = join()
        app.refresh()
        val keys = phone.keys(team)!!.encoded()
        world.instead = { path ->
            if (path.endsWith("/${project.id}/members")) TeamWorld.answer { } else null
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), app.checkLeave(team.id))
        world.instead = { null }
        val question = preview(project)
        val obstacle = phone.file(team, "${TeamSession.STATE}.tmp")
        assertTrue(obstacle.mkdir())
        assertEquals(TeamLeave.Blocked(TeamTrouble.STORAGE), app.confirmLeave(question))
        assertTrue(obstacle.delete())
        assertTrue(posts.isEmpty())
        assertArrayEquals(keys, phone.keys(team)!!.encoded())
        assertEquals(project.id, view.projects.single().id)
        assertEquals(TeamLeave.Left(false), app.confirmLeave(preview(project)))
    }

    @Test
    fun `a lost team receipt cannot expose the old view or clear keys during restore`() = runTest {
        join()
        app.refresh()
        val rules = view.resources.single()
        world.losesAnswer = { _, path -> path.endsWith("/leave") }
        assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), app.confirmLeave(preview()))
        assertTrue(app.state.value.teams.isEmpty())
        assertNull(phone.text(team, rules))
        world.isRestoring = true
        phone.restart()
        app.refresh()
        assertTrue(app.state.value.teams.isEmpty())
        assertNotNull(phone.keys(team))
        world.isRestoring = false
        world.now += 8L * 24 * 60 * 60_000
        app.refresh()
        assertNull(phone.keys(team))
        assertEquals(1, posts.size)
    }

    @Test
    fun `wrong account or missing removal status cannot clear the team`() = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        for (wrongAccount in listOf(true, false)) {
            world.instead = { path ->
                if (path.endsWith("/leave")) TeamWorld.answer {
                    put("accountId", if (wrongAccount) owner.account else me.account)
                    if (wrongAccount) put("status", "removed")
                } else null
            }
            assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), app.confirmLeave(preview()))
            assertTrue(app.state.value.teams.isEmpty())
            phone.restart()
            app.load()
            assertTrue(app.state.value.teams.isEmpty())
            assertArrayEquals(before, phone.keys(team)!!.encoded())
            app.refresh()
            assertEquals(TeamStanding.APPROVED, view.standing)
        }
        assertEquals(2, posts.size)
    }

    @Test
    fun `lost receipt isolates project through refresh restore and offline restart without repeating the request`() = runTest {
        val project = join()
        val other = team.project("Orchard").also { it.place(me) }
        app.refresh()
        val rules = view.resources.single()
        world.losesAnswer = { _, path -> path.endsWith("/leave") }
        assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), app.confirmLeave(preview(project)))
        assertEquals(other.id, view.projects.single().id)
        app.refresh()
        world.isOffline = true
        phone.restart()
        app.load()
        assertEquals(other.id, view.projects.single().id)
        assertNull(phone.text(team, rules))
        assertNotNull(phone.keys(team)!!.projects[project.id])
        world.isOffline = false
        world.isRestoring = true
        project.people[me.account] = me
        app.refresh()
        assertEquals(other.id, view.projects.single().id)
        world.isRestoring = false
        app.refresh()
        assertEquals(2, view.projects.size)
        assertEquals("Keep this private", phone.text(team, rules))
        assertEquals(1, posts.size)
    }

    @Test
    fun `confirmed project cleanup resumes offline without the old view or a second request`() = runTest {
        val project = join()
        val other = team.project("Orchard").also { it.place(me) }
        app.refresh()
        val rules = view.resources.single()
        phone.secrets.refusesKeyWrite = true
        assertEquals(TeamLeave.Left(true), app.confirmLeave(preview(project)))
        assertEquals(other.id, view.projects.single().id)
        assertNull(phone.text(team, rules))
        world.isOffline = true
        phone.restart()
        app.load()
        assertEquals(other.id, view.projects.single().id)
        assertNotNull(phone.keys(team)!!.projects[project.id])
        phone.secrets.refusesKeyWrite = false
        app.refresh()
        assertNull(phone.keys(team)!!.projects[project.id])
        assertEquals(other.id, view.projects.single().id)
        assertFalse(phone.files(team).any { project.id in it })
        assertEquals(1, posts.size)
    }

    @Test
    fun `team cleanup stays hidden and resumes offline after a failed deletion`() = runTest {
        join()
        app.refresh()
        phone.secrets.isStuck = true
        assertEquals(TeamLeave.Left(true), app.confirmLeave(preview()))
        assertTrue(app.state.value.teams.isEmpty())
        world.isOffline = true
        phone.restart()
        app.load()
        assertTrue(app.state.value.teams.isEmpty())
        phone.secrets.isStuck = false
        app.refresh()
        assertNull(phone.keys(team))
        assertEquals(listOf(TeamSession.STATE), phone.files(team))
        assertEquals(1, posts.size)
    }
}
