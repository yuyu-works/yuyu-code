package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import com.anzhiyu.yuyucode.kit.teams.TeamLeave
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotSame
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.lang.reflect.Proxy

class TeamLeaveRequestsTest {
    private val team = LeaveTarget("server", "first", "studio", null)
    private val project = team.copy(project = "garden")
    private val saved = mutableMapOf<String, Any?>(
        "enteredTeams" to setOf("first/studio", "first/studio2", "second/studio"),
        "openTeams" to """{"server":"studio"}""",
    )

    private fun preferences(): SharedPreferences {
        val loader = javaClass.classLoader
        val editor = Proxy.newProxyInstance(loader, arrayOf(SharedPreferences.Editor::class.java)) { self, method, args ->
            if (method.name == "apply") null else self.also { saved[args[0] as String] = args[1] }
        }
        return Proxy.newProxyInstance(loader, arrayOf(SharedPreferences::class.java)) { _, method, args ->
            if (method.name == "edit") editor else saved[args[0]] ?: args[1]
        } as SharedPreferences
    }

    @Test
    fun `a new observer shares one confirmed request and its late refusal until dismissed`() = runTest {
        val app = AppTeams(this, preferences()) { null }
        val before = saved.toMap()
        for (target in listOf(team, project)) {
            val reply = CompletableDeferred<TeamLeave>()
            val request = app.leaves.request(target)
            var sent = 0
            val job = launch(start = CoroutineStart.UNDISPATCHED) {
                app.leaves.submit(target, request, isCurrent = { true }) {
                    sent++
                    reply.await()
                }
            }
            val reopened = app.leaves.request(target.copy())
            assertSame(request, reopened)
            assertTrue(reopened.busy)
            assertNotSame(request, app.leaves.request(target.copy(account = "second")))
            assertNotSame(request, app.leaves.request(target.copy(server = "other")))
            assertNotSame(request, app.leaves.request(target.copy(team = "studio2")))
            assertNotSame(request, app.leaves.request(target.copy(project = "another")))
            app.leaves.dismiss(target, reopened)
            assertNull(app.leaves.submit(target, reopened, isCurrent = { true }) { error("Duplicate leave") })
            val refusal = TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf("Garden"))
            reply.complete(refusal)
            job.join()
            assertEquals(1, sent)
            assertFalse(reopened.busy)
            assertSame(refusal, reopened.answer)
            assertSame(refusal, app.leaves.request(target).answer)
            app.leaves.dismiss(target, reopened)
            assertNull(app.leaves.request(target).answer)
        }
        assertEquals(before, saved)
    }

    @Test
    fun `a saved refusal expires when the same account signs back in`() = runTest {
        val app = AppTeams(this, preferences()) { null }
        val original = app.leaves.request(team)
        val refusal = TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf("Atlas"))
        var login = Any()
        val first = login
        app.leaves.submit(team, original, isCurrent = { login === first }) { refusal }
        assertSame(refusal, app.leaves.request(team.copy()).answer)
        login = Any()
        val reopened = app.leaves.request(team.copy())
        assertNull(reopened.answer)
        assertNotSame(original, reopened)
        assertSame(refusal, app.leaves.submit(team, reopened, isCurrent = { true }) { refusal })
    }

    @Test
    fun `a late team receipt removes only its original membership marker`() = runTest {
        val app = AppTeams(this, preferences()) { null }
        val before = saved.toMap()
        val other = team.copy(account = "second")
        var current = team.account
        val original = app.leaves.request(team)
        val reply = CompletableDeferred<TeamLeave>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            val result = app.leaves.submit(team, original, isCurrent = { current == team.account }) { reply.await() }
            assertNull(result)
        }
        current = other.account
        val active = app.leaves.request(other)
        val refusal = TeamLeave.Blocked(TeamTrouble.TEAM_OWNER)
        app.leaves.submit(other, active, isCurrent = { current == other.account }) { refusal }
        assertEquals(before, saved)
        reply.complete(TeamLeave.Left(cleanupPending = true))
        job.join()
        assertEquals(before + ("enteredTeams" to setOf("first/studio2", "second/studio")), saved)
        assertSame(refusal, app.leaves.request(other).answer)
        assertNull(original.answer)
        assertNotSame(original, app.leaves.request(team))
    }

    @Test
    fun `a project receipt never removes the team marker and a stale confirmation never sends`() = runTest {
        val app = AppTeams(this, preferences()) { null }
        val before = saved.toMap()
        assertNull(app.leaves.submit(team, app.leaves.request(team), isCurrent = { false }) { error("Stale leave") })
        val result = app.leaves.submit(project, app.leaves.request(project), isCurrent = { true }) {
            TeamLeave.Left(false)
        }
        assertEquals(TeamLeave.Left(false), result)
        assertEquals(before, saved)
    }
}
