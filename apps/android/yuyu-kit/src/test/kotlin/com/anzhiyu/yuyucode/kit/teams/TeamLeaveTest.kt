package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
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
    private var soleMemberPath: String? = null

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

    /** Only the active grants are needed for the extra projects. */
    private suspend fun prepareTeamLeave(count: Int): List<String> {
        join()
        app.refresh()
        world.now += 60_000
        world.asked.clear()
        val ids = List(count) { UUID.randomUUID().toString() }
        val projects = TeamWorld.answer {
            putJsonArray("projects") {
                for (id in ids) addJsonObject {
                    put("id", id)
                    put("code", "P")
                    put("role", "member")
                }
            }
        }
        fun grants(alone: Boolean) = TeamWorld.answer {
            putJsonArray("members") {
                addJsonObject {
                    put("accountId", me.account)
                    put("role", "member")
                }
                if (!alone) addJsonObject {
                    put("accountId", owner.account)
                    put("role", "lead")
                }
            }
        }
        val members = grants(alone = false)
        val alone = grants(alone = true)
        val recent = ArrayDeque<Long>()
        world.instead = { path ->
            while (recent.isNotEmpty() && recent.first() <= world.now - 60_000) recent.removeFirst()
            recent.addLast(world.now)
            when {
                recent.size > 120 -> TeamWorld.tooMany()
                path.endsWith("/projects") -> projects
                path == soleMemberPath -> alone
                path.endsWith("/members") -> members
                else -> null
            }
        }
        return ids.map { "/teams/${team.id}/projects/$it/members" }
    }

    @ParameterizedTest
    @ValueSource(ints = [0, 3, 38, 39, 48, 49])
    fun `team preview both rechecks and one submission share a rolling minute`(count: Int) = runTest {
        val members = prepareTeamLeave(count)
        val start = world.now
        val question = preview()
        val first = listOf("/teams", "/teams/${team.id}/projects") + members
        assertEquals(first, world.asked)
        assertEquals(TeamLeave.Left(false), app.confirmLeave(question))
        assertEquals(first + first + "/teams/${team.id}/projects" + members.reversed() + "/teams/${team.id}/leave", world.asked)
        assertEquals(if (count <= 38) 0L else 60_000L, world.now - start)
    }

    @Test
    fun `a refresh between preview and confirmation shares the leave window`() = runTest {
        val members = prepareTeamLeave(38)
        val question = preview()
        val serve = world.instead
        world.instead = { null }
        val before = world.asked.size
        app.refresh()
        assertTrue(world.asked.size > before)
        world.instead = serve
        checkChangeWhileWaiting(question, members)
    }

    @ParameterizedTest
    @ValueSource(ints = [39, 48, 49])
    fun `a project becoming empty during the wait needs a new confirmation`(count: Int) = runTest {
        val members = prepareTeamLeave(count)
        checkChangeWhileWaiting(preview(), members)
    }

    private suspend fun checkChangeWhileWaiting(question: TeamLeave.Confirmation, members: List<String>) {
        assertTrue(question.emptyProjects.isEmpty())
        var atWait = -1
        world.waitForLeave = { remaining ->
            assertEquals(-1, atWait)
            atWait = world.asked.size
            soleMemberPath = members.last()
            world.now += remaining
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        assertTrue(atWait >= 0)
        assertEquals(listOf("/teams/${team.id}/projects") + members.reversed(), world.asked.drop(atWait))
        assertTrue(posts.isEmpty())
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        assertEquals(listOf("P"), preview().emptyProjects)
    }

    @Test
    fun `a renewed read counts and time spent confirming reduces the wait`() = runTest {
        val members = prepareTeamLeave(38)
        val serve = world.instead
        world.instead = { path ->
            val answer = serve(path)
            if (world.asked.size == 1) TeamWorld.refusal(401, "invalid_token") else answer
        }
        val question = preview()
        world.now += 17_000
        world.waitForLeave = { remaining ->
            assertEquals(43_000L, remaining)
            assertEquals(81, world.asked.size)
            world.now += remaining
        }
        assertEquals(TeamLeave.Left(false), app.confirmLeave(question))
        assertEquals(121, world.asked.size)
        assertEquals(listOf(members.first(), "/teams/${team.id}/leave"), world.asked.takeLast(2))
    }

    @Test
    fun `the reverse pass waits for just enough earlier reads to expire`() = runTest {
        prepareTeamLeave(39)
        world.waits = { _, _ ->
            if (world.asked.size == 3) world.now += 1_000
            if (world.asked.size == 4) world.now += 16_000
        }
        val question = preview()
        // Three reads must expire. The first two are 17 seconds old and the third is 16.
        world.waitForLeave = { remaining ->
            assertEquals(82, world.asked.size)
            assertEquals(44_000L, remaining)
            world.now += remaining
        }
        assertEquals(TeamLeave.Left(false), app.confirmLeave(question))
        assertEquals(1, posts.size)
    }

    @Test
    fun `a renewed read cannot split the reverse pass at the limit`() = runTest {
        val members = prepareTeamLeave(38)
        val question = preview()
        val serve = world.instead
        world.instead = { path ->
            val answer = serve(path)
            if (world.asked.size == 119) TeamWorld.refusal(401, "invalid_token") else answer
        }
        world.waitForLeave = { error("Already checking the final list") }
        assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), app.confirmLeave(question))
        assertEquals(119, world.asked.size)
        assertEquals(members.first(), world.asked.last())
        assertTrue(posts.isEmpty())
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
    }

    @Test
    fun `a reverse pass larger than the window stops without waiting forever`() = runTest {
        prepareTeamLeave(119)
        val question = preview()
        var waits = 0
        world.waitForLeave = { remaining ->
            assertEquals(0, waits++)
            world.now += remaining
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), app.confirmLeave(question))
        assertTrue(posts.isEmpty())
    }

    @Test
    fun `a wait never carries the previous sign-in to another account`() = runTest {
        prepareTeamLeave(39)
        val question = preview()
        world.waitForLeave = { remaining ->
            phone.signIn.isSignedIn = false
            world.now += remaining
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.SIGN_IN), app.confirmLeave(question))
        assertEquals(82, world.asked.size)
        assertTrue(posts.isEmpty())
        assertNotNull(phone.keys(team))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `cancelling a wait during the last recheck leaves no intent to recover`() = runTest {
        prepareTeamLeave(39)
        val question = preview()
        world.waitForLeave = { awaitCancellation() }
        val job = launch { app.confirmLeave(question) }
        runCurrent()
        assertTrue(job.isActive)
        assertEquals(82, world.asked.size)
        job.cancelAndJoin()
        assertTrue(posts.isEmpty())
        assertEquals(TeamLeave.Blocked(TeamTrouble.CHANGED), app.confirmLeave(question))
        phone.restart()
        app.load()
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertNotNull(phone.keys(team))
    }

    @ParameterizedTest
    @ValueSource(ints = [401, 429])
    fun `a refused team submission is never replayed`(status: Int) = runTest {
        join()
        app.refresh()
        val question = preview()
        val before = phone.keys(team)!!.encoded()
        world.instead = { path ->
            if (!path.endsWith("/leave")) null
            else if (status == 401) TeamWorld.refusal(401, "invalid_token") else TeamWorld.tooMany(1)
        }
        val reason = if (status == 401) TeamTrouble.SIGN_IN else TeamTrouble.TOO_OFTEN
        assertEquals(TeamLeave.Blocked(reason), app.confirmLeave(question))
        assertEquals(1, posts.size)
        assertArrayEquals(before, phone.keys(team)!!.encoded())
        assertEquals(TeamStanding.APPROVED, view.standing)
    }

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
