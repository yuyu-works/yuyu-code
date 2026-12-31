package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.model.TerminalTabs
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TerminalCloseTest {
    private val term = TerminalInfo("t", "/work", "sh", createdAt = 1.0, busy = true)
    private val tabs = TerminalTabs().apply { upsert(term) }
    private val channel = FixtureChannel()
    private val errors = mutableListOf<Throwable>()
    private var connected = true

    private suspend fun result(inSession: Boolean = true) = TerminalClient(channel).closeSessionTerminal(
        tabs, term, inSession, sameConnection = { connected }, onError = { errors += it },
    )

    private suspend fun close(inSession: Boolean = true) = result(inSession) == TerminalCloseResult.Gone

    @Test
    fun staleTabRecoversWithoutKillingTheListedShell() = runTest {
        for (createdAt in listOf(1.0, 2.0)) {
            tabs.markStale(term.id)
            channel.respondJson(
                "terminals.list",
                """[{"id":"t","projectPath":"/work","shell":"sh","createdAt":$createdAt}]""",
            )
            assertEquals(TerminalCloseResult.Restored, result())
            assertFalse(term.id in tabs.stale)
            assertEquals(term.copy(createdAt = createdAt, busy = false), tabs.terminals.single())
            assertEquals(listOf("terminals.list"), channel.recorded.map { it.method })
            channel.respondOk("terminals.kill")
            if (createdAt == term.createdAt) {
                assertTrue(close())
                assertEquals("terminals.kill", channel.recorded.last().method)
            } else {
                assertFalse(close())
                assertEquals(1, channel.recorded.size)
            }
            channel.clearRecorded()
        }
    }

    @Test
    fun repeatedRestartsShareOneCheckAndOneCreation() = runTest {
        tabs.markStale(term.id)
        channel.respondJson("terminals.list", "[]")
        val pending = mutableSetOf<String>()
        val resume = CompletableDeferred<Unit>()
        var creations = 0
        repeat(2) {
            launchTerminalAction(pending, term.id) {
                resume.await()
                if (close()) creations++
            }
        }
        assertTrue(term.id in pending)
        resume.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertEquals(1, creations)
        assertTrue(pending.isEmpty())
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
        channel.handle("terminals.kill") {
            tabs.upsert(term.copy(createdAt = 2.0))
            null
        }
        assertFalse(close())
        assertFalse(close())
        assertEquals(2, channel.recorded.size)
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
        assertTrue(errors.isNotEmpty())
        channel.respondJson("terminals.list", """[{"id":"other"}]""")
        assertTrue(close())
    }

    @Test
    fun staleDoesNotProveRemovalAndAChangedConnectionCannotConfirmIt() = runTest {
        tabs.markStale(term.id)
        channel.respondJson("terminals.list", """[{"id":"t"}]""")
        assertFalse(close())
        channel.handle("terminals.list") {
            connected = false
            kotlinx.serialization.json.JsonArray(emptyList())
        }
        assertFalse(close())
        assertEquals(listOf("terminals.list", "terminals.list"), channel.recorded.map { it.method })
    }
}
