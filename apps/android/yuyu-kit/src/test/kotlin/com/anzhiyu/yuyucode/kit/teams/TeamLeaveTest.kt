package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.add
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
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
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
    private val previewPath = "/teams/${team.id}/leave/preview"
    private val confirmPath = "/teams/${team.id}/leave/confirm"
    private val posts get() = world.asked.filter { it.endsWith("/leave") || it == confirmPath }
    private val changed = TeamLeave.Blocked(TeamTrouble.CHANGED)

    @Test
    fun onlyMemberRequiresAnExplicitSelfAndCountsSuspendedMembers() {
        val team = TeamView("team", "Studio")
        val self = TeamMemberView("self", role = TeamRole.OWNER, isMe = true)
        val other = TeamMemberView("other", isSuspended = true)
        assertFalse(team.onlyMemberIsMe)
        assertFalse(team.copy(members = listOf(other)).onlyMemberIsMe)
        assertTrue(team.copy(members = listOf(self)).onlyMemberIsMe)
        assertFalse(team.copy(members = listOf(self, other)).onlyMemberIsMe)
    }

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
    fun `a required update at leave confirmation keeps the team visible`() = runTest {
        join()
        app.refresh()
        val before = view
        val question = preview()
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        world.instead = { path -> update.takeIf { path == confirmPath } }
        assertEquals(TeamLeave.Blocked(TeamTrouble.UPDATE_REQUIRED), app.confirmLeave(question))
        assertEquals(before.copy(updateRequired = true), view)
        assertNotNull(phone.keys(team))
        phone.restart()
        phone.app.load()
        assertEquals(before, view)
    }

    @ParameterizedTest
    @ValueSource(ints = [0, 119])
    fun `119 projects need one preview and one explicit confirmation`(count: Int) = runTest {
        join()
        app.refresh()
        world.asked.clear()
        val ids = List(count) { UUID.randomUUID().toString() }
        val opaque = " synthetic/+== "
        world.instead = { path ->
            when (path) {
                previewPath -> TeamWorld.answer {
                    put("scopeToken", opaque)
                    putJsonArray("projects") {
                        ids.forEachIndexed { i, id ->
                            addJsonObject {
                                put("id", id)
                                put("code", "P$i")
                                put("role", if (i == 118) "lead" else "member")
                                put("memberCount", if (i == 118) 1 else 2)
                                put("willEmpty", i == 118)
                            }
                        }
                    }
                }
                confirmPath -> TeamWorld.answer {
                    put("accountId", me.account)
                    put("status", "removed")
                }
                else -> error("Unexpected leave request")
            }
        }
        val question = preview()
        assertEquals(listOf(previewPath), world.asked)
        assertEquals(ids, question.projects.map { it.id })
        if (count != 0) {
            assertEquals("P118", question.projects.single { it.willEmpty }.code)
            assertEquals("lead", question.projects.last().role)
            assertEquals(2L, question.projects.first().memberCount)
        }
        assertFalse(question.toString().contains(opaque))
        assertFalse(phone.file(team, TeamSession.STATE).readText().contains(opaque))
        assertEquals(TeamLeave.Left(false), app.confirmLeave(question))
        assertTrue(app.confirmLeave(question) is TeamLeave.Blocked)
        assertEquals(listOf(previewPath, confirmPath), world.asked)
    }

    @Test
    fun `the reviewed membership must still match even when the count did not change`() = runTest {
        val project = join()
        app.refresh()
        val first = preview()
        project.people.remove(owner.account)
        val other = Person("Other")
        project.people[other.account] = other
        assertEquals(changed, app.confirmLeave(first))
        assertEquals(changed, app.confirmLeave(first))
        assertNotNull(phone.keys(team))
        assertEquals(1, posts.size)
        val next = preview()
        assertFalse(next.projects.single().willEmpty)
        project.people.remove(other.account)
        assertEquals(changed, app.confirmLeave(next))
        val last = preview()
        assertTrue(last.projects.single().willEmpty)
        assertEquals(2, posts.size)
        assertEquals(TeamLeave.Left(false), app.confirmLeave(last))
        assertEquals(3, posts.size)
    }

    @Test
    fun `close replacement switching teams and five minutes invalidate a preview`() = runTest {
        join()
        val other = world.team("Other", desk)
        phone.identify(other)
        other.admit(phone.gear)
        app.refresh()
        val closed = preview()
        closed.discard()
        assertEquals(changed, app.confirmLeave(closed))
        val old = preview()
        val newer = preview()
        assertEquals(changed, app.confirmLeave(old))
        val another = app.checkLeave(other.id) as TeamLeave.Confirmation
        assertEquals(changed, app.confirmLeave(newer))
        world.now += 300_000
        assertEquals(changed, app.confirmLeave(another))
        assertTrue(posts.isEmpty())
        assertNotNull(phone.keys(team))
        assertNotNull(phone.keys(other))
        val valid = preview()
        world.now += 299_999
        assertEquals(TeamLeave.Left(false), app.confirmLeave(valid))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `an unobserved scope is discarded after five minutes even with a stalled wall clock`() = runTest {
        val scope = LeaveScope(YuyuAccount.Session(0), "synthetic", world.now, { world.now }, this)
        advanceTimeBy(300_000)
        runCurrent()
        assertTrue(runCatching { scope.take() }.exceptionOrNull() is TeamTroubleException)
    }

    @Test
    fun `the server cannot return an already expired preview`() = runTest {
        join()
        app.refresh()
        world.waits = { _, path -> if (path == previewPath) world.now += 300_000 }
        assertEquals(changed, app.checkLeave(team.id))
        assertTrue(posts.isEmpty())
        assertEquals(TeamStanding.APPROVED, view.standing)
    }

    @Test
    fun `a failed team intent write consumes the preview without sending the confirmation`() = runTest {
        join()
        app.refresh()
        val question = preview()
        val obstacle = phone.file(team, "${TeamSession.STATE}.tmp")
        assertTrue(obstacle.mkdir())
        assertEquals(TeamLeave.Blocked(TeamTrouble.STORAGE), app.confirmLeave(question))
        assertTrue(obstacle.delete())
        assertEquals(changed, app.confirmLeave(question))
        assertTrue(posts.isEmpty())
        assertNotNull(phone.keys(team))
    }

    @Test
    fun `two simultaneous confirmations can submit only once`() = runTest {
        join()
        app.refresh()
        val question = preview()
        val started = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        world.waits = { _, path ->
            if (path == confirmPath) {
                started.complete(Unit)
                finish.await()
            }
        }
        val first = async { app.confirmLeave(question) }
        started.await()
        val second = async { app.confirmLeave(question) }
        finish.complete(Unit)
        assertEquals(TeamLeave.Left(false), first.await())
        assertTrue(second.await() is TeamLeave.Blocked)
        assertEquals(listOf(confirmPath), posts)
    }

    @Test
    fun `a delayed preview is discarded when the login ends before the reply`() = runTest {
        join()
        app.refresh()
        world.waits = { _, path -> if (path == previewPath) phone.signIn.session.ended.complete(Unit) }
        assertTrue(app.checkLeave(team.id) is TeamLeave.Blocked)
        assertTrue(posts.isEmpty())
        assertNotNull(phone.keys(team))
    }

    @ParameterizedTest
    @ValueSource(ints = [200, 401])
    fun `a late team receipt settles the old leave without signing out a new login`(status: Int) = runTest {
        join()
        app.refresh()
        world.asked.clear()
        val question = preview()
        assertTrue(app.isLeaveLoginCurrent(question))
        world.waits = { _, path ->
            if (path == confirmPath) {
                phone.signIn.session.ended.complete(Unit)
                phone.signIn.session = YuyuAccount.Session(1)
            }
        }
        if (status == 401) world.instead = { TeamWorld.refusal(401, "invalid_token") }
        val result = app.confirmLeave(question)
        assertFalse(app.isLeaveLoginCurrent(question))
        assertEquals(listOf(previewPath, confirmPath), world.asked)
        if (status == 401) {
            assertEquals(changed, result)
            assertEquals(TeamReach.ANSWERED, app.state.value.reach)
            assertEquals(TeamStanding.APPROVED, view.standing)
            assertNotNull(phone.keys(team))
        } else {
            assertEquals(TeamLeave.Left(false), result)
            assertNull(phone.keys(team))
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `cancelling a preview never records a leave`() = runTest {
        join()
        app.refresh()
        world.waits = { _, path -> if (path == previewPath) awaitCancellation() }
        val job = launch { app.checkLeave(team.id) }
        runCurrent()
        assertTrue(job.isActive)
        job.cancelAndJoin()
        assertTrue(posts.isEmpty())
        phone.restart()
        app.load()
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertNotNull(phone.keys(team))
    }

    @ParameterizedTest
    @ValueSource(ints = [401, 403, 429])
    fun `neither leave request retries a refusal or bypasses Retry-After`(status: Int) = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        val reason = when (status) {
            401 -> TeamTrouble.SIGN_IN
            403 -> TeamTrouble.NOT_ALLOWED
            else -> TeamTrouble.TOO_OFTEN
        }
        for (refused in listOf(previewPath, confirmPath)) {
            world.asked.clear()
            world.instead = { path ->
                if (path != refused) null
                else if (status == 429) TeamWorld.tooMany(1).copy(headers = mapOf("retry-after" to "7"))
                else TeamWorld.refusal(status, "forbidden")
            }
            val result = if (refused == previewPath) app.checkLeave(team.id) else {
                val question = preview()
                app.confirmLeave(question).also { assertEquals(changed, app.confirmLeave(question)) }
            }
            assertEquals(TeamLeave.Blocked(reason), result)
            if (status == 429) {
                world.now += 6_999
                assertEquals(TeamLeave.Blocked(reason), app.checkLeave(team.id))
                world.now++
            }
            assertEquals(if (refused == previewPath) listOf(previewPath) else listOf(previewPath, confirmPath), world.asked)
            assertArrayEquals(before, phone.keys(team)!!.encoded())
            assertEquals(TeamStanding.APPROVED, view.standing)
        }
    }

    @ParameterizedTest
    @ValueSource(longs = [90L, 90_000L])
    fun `Retry-After as a date or a long delay blocks preview without scheduling confirmation`(seconds: Long) = runTest {
        join()
        app.refresh()
        world.asked.clear()
        val question = preview()
        val until = world.now + seconds * 1000
        val header = if (seconds == 90L) {
            DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(until).atZone(ZoneOffset.UTC))
        } else {
            seconds.toString()
        }
        world.instead = { TeamWorld.tooMany(1).copy(headers = mapOf("Retry-After" to header)) }
        val limited = TeamLeave.Blocked(TeamTrouble.TOO_OFTEN)
        assertEquals(limited, app.confirmLeave(question))
        world.instead = { null }
        world.now = until - 1
        assertEquals(limited, app.checkLeave(team.id))
        world.now++
        assertEquals(changed, app.confirmLeave(question))
        preview().discard()
        assertEquals(listOf(previewPath, confirmPath, previewPath), world.asked)
    }

    @ParameterizedTest
    @ValueSource(ints = [403, 409])
    fun `an unrecognized leave refusal needs the same membership check as a 404`(status: Int) = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        for (reply in listOf(TeamWorld.answer(status) {}, TeamWorld.refusal(status, "proxy_error"))) {
            for (failed in listOf(previewPath, confirmPath)) {
                world.asked.clear()
                world.instead = { path -> if (path == failed) reply else null }
                val result = if (failed == previewPath) app.checkLeave(team.id) else app.confirmLeave(preview())
                assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), result)
                assertEquals(if (failed == previewPath) emptyList<String>() else listOf(confirmPath), posts)
                assertEquals(failed == confirmPath, app.state.value.teams.isEmpty())
                app.refresh()
                assertEquals(TeamStanding.APPROVED, view.standing)
                assertArrayEquals(before, phone.keys(team)!!.encoded())
            }
        }
    }

    @ParameterizedTest
    @ValueSource(ints = [404, 503])
    fun `an unsupported or unavailable leave never falls back or clears saved data`(status: Int) = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        for (failed in listOf(previewPath, confirmPath)) {
            world.asked.clear()
            world.instead = { path -> if (path == failed) TeamWorld.refusal(status, "not_found") else null }
            val result = if (failed == previewPath) app.checkLeave(team.id) else app.confirmLeave(preview())
            if (failed == previewPath && status == 404) {
                assertEquals(listOf(previewPath, "/teams"), world.asked)
                assertEquals(TeamLeave.Blocked(TeamTrouble.FAILED, previewUnsupported = true), result)
            } else {
                assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), result)
                assertEquals(if (failed == previewPath) listOf(previewPath) else listOf(previewPath, confirmPath), world.asked)
            }
            assertArrayEquals(before, phone.keys(team)!!.encoded())
            app.refresh()
            assertEquals(TeamStanding.APPROVED, view.standing)
            assertArrayEquals(before, phone.keys(team)!!.encoded())
            assertFalse(world.asked.any { it.endsWith("/leave") })
        }
    }

    @Test
    fun `a missing preview cannot rely on cached membership or a different login`() = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        val unavailable = TeamLeave.Blocked(TeamTrouble.UNREACHABLE)
        for (reply in listOf("offline", "absent", "restoring", "another login")) {
            world.asked.clear()
            world.instead = { path ->
                when (path) {
                    previewPath -> TeamWorld.foreign(404)
                    "/teams" -> when (reply) {
                        "offline" -> TeamWorld.foreign(503)
                        "absent" -> TeamWorld.answer { putJsonArray("teams") {} }
                        "restoring" -> null.also { team.isRestoring = true }
                        else -> null.also { phone.signIn.session = YuyuAccount.Session(1) }
                    }
                    else -> error("Unexpected leave request")
                }
            }
            val result = app.checkLeave(team.id)
            team.isRestoring = false
            assertEquals(listOf(previewPath, "/teams"), world.asked)
            assertEquals(if (reply == "another login") changed else unavailable, result)
            assertArrayEquals(before, phone.keys(team)!!.encoded())
            assertEquals(TeamStanding.APPROVED, view.standing)
        }
    }

    @Test
    fun `an unavailable leave scope is distinct from a paused team`() = runTest {
        join()
        app.refresh()
        val before = phone.keys(team)!!.encoded()
        for (refused in listOf(previewPath, confirmPath)) {
            world.asked.clear()
            world.instead = { path -> if (path == refused) TeamWorld.refusal(409, "leave_scope_unavailable") else null }
            val result = if (refused == previewPath) app.checkLeave(team.id) else app.confirmLeave(preview())
            assertEquals(TeamLeave.Blocked(TeamTrouble.STOPPED, scopeUnavailable = true), result)
            assertEquals(if (refused == previewPath) emptyList<String>() else listOf(confirmPath), posts)
            assertEquals(TeamStanding.APPROVED, view.standing)
            assertArrayEquals(before, phone.keys(team)!!.encoded())
        }
    }

    @Test
    fun `a refusal stops the team leave and consumes the preview`() = runTest {
        join()
        app.refresh()
        for ((code, reason) in listOf(
            "leave_scope_changed" to TeamTrouble.CHANGED,
            "leave_scope_unavailable" to TeamTrouble.STOPPED,
            "team_owner" to TeamTrouble.TEAM_OWNER,
            "last_lead" to TeamTrouble.LAST_LEAD,
            "restore_replay_mode" to TeamTrouble.RESTORING,
        )) {
            val question = preview()
            world.instead = { path -> if (path == confirmPath) TeamWorld.refusal(409, code) else null }
            assertEquals(TeamLeave.Blocked(reason, scopeUnavailable = code == "leave_scope_unavailable"), app.confirmLeave(question))
            assertEquals(changed, app.confirmLeave(question))
            assertNotNull(phone.keys(team))
            assertEquals(TeamStanding.APPROVED, view.standing)
        }
        assertEquals(5, posts.size)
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
        assertTrue(question.projects.isEmpty())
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
        assertEquals(listOf(confirmPath), posts)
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
        assertEquals(project.id, question.projects.single { it.willEmpty }.id)
        project.people[owner.account] = owner
        assertEquals(changed, app.confirmLeave(question))
        assertEquals(listOf(confirmPath), posts)
    }

    private fun lastLead(vararg ids: String) = TeamWorld.answer(409) {
        put("error", "last_lead")
        putJsonArray("projectIds") { ids.forEach { add(it) } }
    }

    @Test
    fun `a last lead refusal can use a reviewed project code before its name arrives`() = runTest {
        join()
        app.refresh()
        val id = UUID.randomUUID().toString()
        world.asked.clear()
        world.instead = { path ->
            when (path) {
                previewPath -> TeamWorld.answer {
                    put("scopeToken", "synthetic")
                    putJsonArray("projects") {
                        addJsonObject {
                            put("id", id)
                            put("code", "MAPS-2")
                            put("role", "lead")
                            put("memberCount", 2)
                            put("willEmpty", false)
                        }
                    }
                }
                confirmPath -> lastLead(id)
                else -> error("Unexpected leave request")
            }
        }
        val question = preview()
        assertEquals(TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf("MAPS-2")), app.confirmLeave(question))
        assertEquals(changed, app.confirmLeave(question))
        assertEquals(listOf(previewPath, confirmPath), world.asked)
        assertEquals(TeamStanding.APPROVED, view.standing)
    }

    @ParameterizedTest
    @ValueSource(strings = ["valid", "outside", "invalid", "duplicate", "unknown"])
    fun `a last lead list must match the entire confirmation scope`(sample: String) = runTest {
        val garden = join(isLead = true)
        val maps = team.project("Maps").also { it.place(me, isLead = true) }
        app.refresh()
        assertTrue(view.projects.any { it.name == "Maps" })
        maps.people.remove(me.account)
        world.asked.clear()
        val question = preview()
        assertEquals(garden.id, question.projects.single().id)
        val refusal = when (sample) {
            "valid" -> lastLead(garden.id)
            "outside" -> lastLead(maps.id)
            "invalid" -> lastLead(garden.id, "invalid")
            "duplicate" -> lastLead(garden.id, garden.id)
            else -> lastLead(garden.id, UUID.randomUUID().toString())
        }
        world.instead = { path -> if (path == confirmPath) refusal else null }
        val names = if (sample == "valid") listOf("Garden") else emptyList()
        assertEquals(TeamLeave.Blocked(TeamTrouble.LAST_LEAD, names), app.confirmLeave(question))
        assertEquals(changed, app.confirmLeave(question))
        assertEquals(listOf(previewPath, confirmPath), world.asked)
        assertEquals(TeamStanding.APPROVED, view.standing)
        preview().discard()
    }

    @Test
    fun `a preview refusal cannot follow a new login`() = runTest {
        val atlas = join(isLead = true).also { it.rename("Atlas") }
        app.refresh()
        world.asked.clear()
        world.instead = { lastLead(atlas.id) }
        world.waits = { _, _ ->
            phone.signIn.session.ended.complete(Unit)
            phone.signIn.session = YuyuAccount.Session(1)
        }
        assertEquals(changed, app.checkLeave(team.id))
        world.waits = { _, _ -> }
        assertEquals(TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf("Atlas")), app.checkLeave(team.id))
        world.instead = { lastLead(atlas.id, UUID.randomUUID().toString()) }
        assertEquals(TeamLeave.Blocked(TeamTrouble.LAST_LEAD), app.checkLeave(team.id))
        assertEquals(List(3) { previewPath }, world.asked)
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
        assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), app.checkLeave(team.id, project.id))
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
        world.losesAnswer = { _, path -> path == confirmPath }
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
                if (path == confirmPath) TeamWorld.answer {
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
