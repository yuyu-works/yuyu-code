package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.terminal.TerminalSurfaceTracker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TerminalCloseTest {
    private val term = TerminalInfo("t", "/work", "sh", createdAt = 1.0, busy = true)
    private val surface = TerminalSurfaceTracker()
    private val tabs = surface.tabs.apply { upsert(term) }
    private val channel = FixtureChannel()
    private val errors = mutableListOf<Throwable>()
    private var connected = true

    private suspend fun close(inSession: Boolean = true) = TerminalClient(channel).closeSessionTerminal(
        surface, term, inSession, sameConnection = { connected }, onError = { errors += it },
    )

    @Test
    fun closingAStaleTabOnlyRemovesItFromThePhone() = runTest {
        surface.onTerminalsRestarted(listOf(term.id))
        connected = false
        assertTrue(close())
        assertTrue(channel.recorded.isEmpty())
        assertTrue(tabs.terminals.isEmpty())
        assertTrue(tabs.stale.isEmpty())
        tabs.listed(listOf(term))
        assertEquals(listOf(term), tabs.terminals)
    }

    @Test
    fun repeatedStaleRestartsCreateOnlyOneTerminal() = runTest {
        tabs.markStale(term.id)
        val pending = mutableSetOf<String>()
        channel.fail("terminals.create", "offline")
        launchTerminalAction(pending, term.id) {
            val result = runCatching { TerminalClient(channel).replaceStaleTerminal(surface, term, "/work", "s", null) }
            assertTrue(result.isFailure)
        }
        testScheduler.advanceUntilIdle()
        assertTrue(pending.isEmpty())
        assertEquals(listOf(term), tabs.terminals)
        channel.clearRecorded()
        val resume = CompletableDeferred<Unit>()
        channel.handle("terminals.create") {
            resume.await()
            YuyuJson.parseToJsonElement(
                """{"id":"new","projectPath":"/work","shell":"sh"}""",
            )
        }
        fun restart() = launchTerminalAction(pending, term.id) {
            TerminalClient(channel).replaceStaleTerminal(surface, term, "/work", "s", null)
        }
        restart()
        testScheduler.runCurrent()
        restart()
        assertTrue(term.id in pending)
        resume.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("terminals.create"), channel.recorded.map { it.method })
        assertEquals("new", tabs.terminals.single().id)
        assertTrue(pending.isEmpty())
    }

    @Test
    fun cancellationReleasesTheTerminalId() = runTest {
        val pending = mutableSetOf<String>()
        launchTerminalAction(pending, term.id) { throw CancellationException() }
        testScheduler.advanceUntilIdle()
        assertTrue(pending.isEmpty())
    }

    @Test
    fun failedKillKeepsTheTabAndAllowsAnotherClose() = runTest {
        val pending = mutableSetOf<String>()
        channel.fail("terminals.kill", "forbidden")
        channel.respondJson("terminals.list", """[{"id":"t"}]""")
        launchTerminalAction(pending, term.id) { assertFalse(close()) }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(term), tabs.terminals)
        assertTrue(pending.isEmpty())
        channel.respondOk("terminals.kill")
        launchTerminalAction(pending, term.id) { assertTrue(close()) }
        testScheduler.advanceUntilIdle()
        assertTrue(tabs.terminals.isEmpty())
        assertEquals(listOf("terminals.kill", "terminals.list", "terminals.kill"), channel.recorded.map { it.method })
    }

    @Test
    fun computerTabsCannotSendInputOrClose() = runTest {
        for (kind in TerminalInputKind.entries) {
            assertFalse(tabs.canSendTerminalInput(term, term.id, false, true, kind, inSession = false))
        }
        assertFalse(close(inSession = false))
        assertTrue(channel.recorded.isEmpty())
    }

    @Test
    fun aSuccessfulCloseCanDropOnlyTheOriginalTab() = runTest {
        channel.respondOk("terminals.kill")
        assertTrue(close())
        assertEquals(listOf("terminals.kill"), channel.recorded.map { it.method })
        tabs.upsert(term)
        channel.handle("terminals.kill") {
            tabs.upsert(term.copy(createdAt = 2.0))
            null
        }
        assertFalse(close())
        assertFalse(close())
        assertEquals(2, channel.recorded.size)
    }

    @Test
    fun failedKillStillFindsTheTerminalWhenItsProjectCannotBeResolved() = runTest {
        channel.fail("terminals.kill", "forbidden")
        channel.handle("terminals.list") { params ->
            // The host returns an empty project list after a directory move or a lookup timeout.
            YuyuJson.parseToJsonElement(
                if ("projectPath" in params) "[]" else """[{"id":"other"},{"id":"t","projectPath":"/work"}]""",
            )
        }

        assertFalse(close())
        assertTrue(channel.recorded.last().params.isEmpty())
        assertEquals(listOf(term), tabs.terminals)
        assertTrue(tabs.stale.isEmpty())
    }

    @Test
    fun failedKillChecksWhetherTheRemoteStillHasThisTerminal() = runTest {
        channel.fail("terminals.kill", "forbidden")
        for (response in listOf("""[{"id":"t"}]""", "null", "{}", "[{}]", """[{"id":1}]""")) {
            channel.respondJson("terminals.list", response)
            assertFalse(close())
            assertEquals("terminals.list", channel.recorded.last().method)
        }
        channel.fail("terminals.list", "offline")
        assertFalse(close())
        assertEquals(listOf(term), tabs.terminals)
        assertTrue(tabs.stale.isEmpty())
        assertTrue(errors.isNotEmpty())
        channel.respondJson("terminals.list", """[{"id":"other"}]""")
        assertTrue(close())
    }

    @Test
    fun changedConnectionCannotConfirmRemoval() = runTest {
        channel.fail("terminals.kill", "offline")
        channel.handle("terminals.list") {
            connected = false
            kotlinx.serialization.json.JsonArray(emptyList())
        }
        assertFalse(close())
        assertEquals(listOf(term), tabs.terminals)
    }
}
