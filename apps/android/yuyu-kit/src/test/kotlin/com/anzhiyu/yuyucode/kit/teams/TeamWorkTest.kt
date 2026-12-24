package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

/** How something that the user asked for goes on when a server or a team is not ready for it. */
@OptIn(ExperimentalCoroutinesApi::class)
class TeamWorkTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val desk = Gear(lin)
    private val team = world.team("Payments", desk)
    private lateinit var phone: WorldPhone
    private lateinit var new: WorldPhone

    private val task = TeamTask(TeamTask.Kind.APPROVE, team.id, "request")

    /** Lets a phone in, and has another one of the same person ask. */
    private suspend fun TestScope.settle(): TeamWork {
        phone = WorldPhone(world, lin, File(folder, "phone"))
        phone.identify(team)
        team.add(phone.gear, by = desk)
        phone.app.refresh()
        new = WorldPhone(world, lin, File(folder, "new"))
        new.app.refresh()
        assertNull(new.app.ask(team.id))
        return TeamWork(backgroundScope)
    }

    private fun TeamWork.approve() {
        val code = ScannedDevice.of(new.app.state.value.codes.getValue(team.id).scan!!)!!
        start(phone.app, task) { it.approve(code) }
    }

    private val TeamWork.now get() = progress.value[task]

    private suspend fun isIn(): Boolean {
        new.app.look(team.id)
        return new.view(team).standing == TeamStanding.APPROVED
    }

    @Test
    fun `what did not reach the server is done once that answers`() = runTest {
        val work = settle()
        world.isOffline = true
        work.approve()
        advanceTimeBy(60_000)
        assertEquals(TeamProgress.Running(TeamWait.SERVER), work.now)
        world.isOffline = false
        advanceTimeBy(5_000)
        assertEquals(TeamProgress.Done, work.now)
        assertTrue(isIn())
    }

    @Test
    fun `what needs the user to sign in is done after that`() = runTest {
        val work = settle()
        phone.signIn.isSignedIn = false
        work.approve()
        advanceTimeBy(60_000)
        assertEquals(TeamProgress.Running(TeamWait.SIGN_IN), work.now)
        phone.signIn.isSignedIn = true
        advanceTimeBy(5_000)
        assertEquals(TeamProgress.Done, work.now)
        assertTrue(isIn())
    }

    @Test
    fun `what waits for new keys has them made and goes on`() = runTest {
        val work = settle()
        team.demand("restore")
        work.approve()
        runCurrent()
        assertEquals(TeamProgress.Running(TeamWait.KEYS), work.now)
        advanceTimeBy(30_000)
        assertEquals(TeamProgress.Done, work.now)
        assertTrue(team.tasks.isEmpty())
        assertTrue(isIn())
    }

    @Test
    fun `nothing is started a second time while it is under way`() = runTest {
        val work = settle()
        val other = task.copy(about = "another")
        var count = 0
        repeat(2) {
            work.start(phone.app, task) { if (++count == 1) TeamTrouble.UNREACHABLE else null }
        }
        // Anything else goes on beside it.
        work.start(phone.app, other) { null }
        runCurrent()
        assertEquals(1, count)
        assertEquals(mapOf(task to TeamProgress.Running(TeamWait.SERVER), other to TeamProgress.Done), work.progress.value)
        advanceTimeBy(60_000)
        assertEquals(2, count)
        assertEquals(TeamProgress.Done, work.now)
    }

    @Test
    fun `other obstacles are for the user, who can try again`() = runTest {
        val work = settle()
        val answers = mutableListOf(TeamTrouble.CHANGED, null)
        for (outcome in listOf(TeamProgress.Stuck(TeamTrouble.CHANGED), TeamProgress.Done)) {
            work.start(phone.app, task) { answers.removeAt(0) }
            assertEquals(TeamProgress.Running(), work.now)
            advanceTimeBy(60_000)
            assertEquals(outcome, work.now)
        }
        work.end(task)
        assertNull(work.now)
    }

    @Test
    fun `once nobody waits for it only what is under way comes to its end`() = runTest {
        val work = settle()
        world.isOffline = true
        work.approve()
        runCurrent()
        work.end(task)
        world.isOffline = false
        val mark = world.asked.size
        advanceTimeBy(60_000)
        assertEquals(mark, world.asked.size)
        assertFalse(isIn())

        val answer = CompletableDeferred<Unit>()
        world.waits = { _, path -> if (path.endsWith("/approve")) answer.await() }
        work.approve()
        work.start(phone.app, task.copy(about = "another")) {
            answer.await()
            null
        }
        runCurrent()
        work.endAll()
        // The same again only begins after that.
        var hasBegun = false
        work.start(phone.app, task) {
            hasBegun = true
            null
        }
        runCurrent()
        assertFalse(hasBegun)
        answer.complete(Unit)
        runCurrent()
        assertTrue(hasBegun)
        assertEquals(mapOf(task to TeamProgress.Done), work.progress.value)
        assertTrue(isIn())
    }
}
