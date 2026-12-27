package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class McpLoginReceiptsTest {
    private val results = mutableListOf<McpLoginResult>()
    private val cancelled = mutableListOf<String>()

    private fun CoroutineScope.receipts(ownsRoute: () -> Boolean = { true }) = McpLoginReceipts(
        hostId = "computer",
        serverId = "service",
        scope = this,
        cancelLogin = { cancelled += it },
        ownsRoute = ownsRoute,
        onResult = { results += it },
    )

    private fun change(
        id: String?,
        connection: MarketConnection = MarketConnection.Connected("saved"),
        error: String? = null,
    ) = MarketConnectionChange("service", connection, id, error)

    private fun device(id: String) = ConnectStart.Device(id, "EXAMPLE", "https://example.invalid", 0.0)

    @Test
    fun `a legacy cancellation echoing another login stays unconfirmed across binding`() = runTest {
        for (start in listOf(device("device"), ConnectStart.Browser("browser", "https://example.invalid"))) {
            val replacement = MarketConnection.Connected(if (start is ConnectStart.Device) "new" else null)
            val events = listOf(change("replacement", replacement), change(start.loginId, replacement.copy()))
            for (earlyCount in 0..events.size) {
                val logins = receipts()
                val attempt = logins.begin()
                val step = attempt.start({ MarketConnection.Disconnected }) {
                    events.take(earlyCount).forEach { logins.receive("computer", it) }
                    start
                }
                assertEquals(earlyCount < events.size, step != null)
                events.drop(earlyCount).forEach { logins.receive("computer", it) }
                logins.receive("computer", change(start.loginId, MarketConnection.Connected("late")))
                logins.cancel()
            }
        }
        assertEquals(List(6) { McpLoginResult.Unconfirmed }, results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `the first matching success stands when another login reports it later before binding`() = runTest {
        val logins = receipts()
        logins.begin().start({ MarketConnection.Disconnected }) {
            logins.receive("computer", change("mine"))
            logins.receive("computer", change("other"))
            logins.receive("computer", change("mine", error = "late"))
            device("mine")
        }
        assertEquals(listOf(McpLoginResult.Connected("saved")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `unrelated logins and failed receipts do not obscure a distinct success`() = runTest {
        val logins = receipts()
        logins.begin().start({ MarketConnection.Connected("previous") }) {
            logins.receive("other", change("remote"))
            logins.receive("computer", change("other-service").copy(serverId = "other"))
            logins.receive("computer", change("failed", error = "cancelled"))
            device("mine")
        }
        logins.receive("computer", change("other", MarketConnection.Connected("different")))
        logins.receive("computer", change("mine"))
        assertEquals(listOf(McpLoginResult.Connected("saved")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `another login cannot redirect cancellation or affect a retry`() = runTest {
        val logins = receipts()
        val attempt = logins.begin()
        attempt.start({ MarketConnection.Disconnected }) { device("mine") }
        logins.receive("computer", change("replacement"))
        assertTrue(attempt.isWaiting)
        assertTrue(results.isEmpty())
        logins.cancel()
        logins.cancel()
        logins.receive("computer", change("mine"))
        logins.begin().start({ MarketConnection.Disconnected }) { device("retry") }
        logins.receive("computer", change("retry"))
        assertEquals(listOf("mine"), cancelled)
        assertEquals(listOf(McpLoginResult.Connected("saved")), results)
    }

    @Test
    fun `a matching error takes precedence over an echoed connection`() = runTest {
        val logins = receipts()
        logins.begin().bind("mine", MarketConnection.Disconnected)
        logins.receive("computer", change("replacement"))
        logins.receive("computer", change("mine", error = "cancelled"))
        logins.cancel()
        assertEquals(listOf(McpLoginResult.Failed("cancelled")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `a full receipt history cannot confirm a connection it could not retain`() = runTest {
        val logins = receipts()
        logins.begin().bind("mine", MarketConnection.Disconnected)
        repeat(32) { logins.receive("computer", change("other-$it", MarketConnection.Connected("other-$it"))) }
        logins.receive("computer", change("replacement"))
        logins.receive("computer", change("mine"))
        assertEquals(listOf(McpLoginResult.Unconfirmed), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `legacy cancellation returning the saved connection cannot confirm either sign-in flow`() = runTest {
        for (start in listOf(ConnectStart.Browser("browser", "https://example.invalid"), device("device"))) {
            val logins = receipts()
            val saved = MarketConnection.Connected("saved")
            logins.begin().start({ saved }) {
                logins.receive("computer", change(start.loginId, saved))
                start
            }
            logins.receive("computer", change(start.loginId, MarketConnection.Connected("late")))
            logins.cancel()
        }
        assertEquals(listOf(McpLoginResult.Unconfirmed, McpLoginResult.Unconfirmed), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `unlabelled accounts and an unavailable baseline do not prove a new connection`() = runTest {
        val logins = receipts()
        logins.begin().start({ MarketConnection.Connected() }) { device("one") }
        logins.receive("computer", change("one", MarketConnection.Connected()))
        logins.begin().start({ error("no snapshot") }) { device("two") }
        logins.receive("computer", change("two"))
        assertEquals(listOf(McpLoginResult.Unconfirmed, McpLoginResult.Unconfirmed), results)
    }

    @Test
    fun `only a matching receipt with a new connection or changed account confirms success`() = runTest {
        val logins = receipts()
        logins.begin().start({ MarketConnection.Disconnected }) { ConnectStart.Open("open") }
        logins.receive("computer", change("open", MarketConnection.Connected()))
        logins.begin().start({ MarketConnection.NeedsReconnect("expired") }) { device("renew") }
        logins.receive("computer", change("renew"))
        logins.begin().start({ MarketConnection.Connected("saved") }) { device("switch") }
        logins.receive("computer", change("switch", MarketConnection.Connected("other")))
        assertEquals(
            listOf(McpLoginResult.Connected(null), McpLoginResult.Connected("saved"), McpLoginResult.Connected("other")),
            results,
        )
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `installed device sign-in ignores old cancellations and snapshots but accepts its own host error`() = runTest {
        val logins = receipts()
        val saved = MarketConnection.Connected("saved")
        val attempt = logins.begin()
        val cancelledLogin = MarketConnection.Error("cancelled")
        assertEquals(device("new"), attempt.start({ saved }) {
            logins.receive("computer", change("old", cancelledLogin, "cancelled"))
            device("new")
        })
        logins.receive("computer", change("old", cancelledLogin, "cancelled"))
        logins.receive("computer", change(null, saved))
        advanceTimeBy(2_501)
        assertTrue(attempt.isWaiting)
        assertTrue(results.isEmpty())
        logins.receive("computer", change("new", cancelledLogin, "cancelled"))
        logins.cancel()
        assertEquals(listOf(McpLoginResult.Failed("cancelled")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `disconnect during preflight start or wait cannot finish on the replacement route`() = runTest {
        var route = 1
        val old = receipts { route == 1 }
        old.begin().start({
            route++
            MarketConnection.Disconnected
        }) {
            error("must not send on a different route")
        }
        val second = receipts { route == 2 }
        second.begin().start({ MarketConnection.Disconnected }) {
            route++
            device("dropped")
        }
        second.receive("computer", change("dropped"))
        second.cancel()
        val waiting = receipts { route == 3 }
        waiting.begin().start({ MarketConnection.Disconnected }) { device("waiting") }
        route++
        waiting.receive("computer", change("waiting"))
        waiting.cancel()
        val live = receipts { route == 4 }
        live.begin().start({ MarketConnection.Disconnected }) { device("live") }
        live.receive("computer", change("dropped", MarketConnection.Error("cancelled"), "cancelled"))
        live.receive("computer", change("live"))
        assertEquals(listOf("dropped", "waiting"), cancelled)
        assertEquals(listOf(McpLoginResult.Connected("saved")), results)
    }

    @Test
    fun `early cancellation beats a saved connection and other early replies`() = runTest {
        val logins = receipts()
        val attempt = logins.begin()
        logins.receive("computer", change("one", error = "cancelled"))
        logins.receive("computer", change("other"))
        logins.receive("computer", change("one"))
        assertTrue(results.isEmpty())
        assertFalse(attempt.bind("one", MarketConnection.Connected("saved")))
        logins.receive("computer", change("one"))
        logins.cancel()
        advanceUntilIdle()
        assertEquals(listOf(McpLoginResult.Failed("cancelled")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `only the matching computer service and login can finish an attempt`() = runTest {
        val logins = receipts()
        val attempt = logins.begin()
        logins.receive("other", change("one", error = "wrong computer"))
        logins.receive("computer", change("one", error = "wrong service").copy(serverId = "other"))
        assertTrue(attempt.bind("one", MarketConnection.Disconnected))
        logins.receive("computer", change(null))
        logins.receive("other", change("one"))
        logins.receive("computer", change("one").copy(serverId = "other"))
        logins.receive("computer", change("old", error = "cancelled"))
        advanceTimeBy(2_500)
        assertTrue(results.isEmpty())
        logins.receive("computer", change("one", MarketConnection.Connected("new")))
        logins.receive("computer", change("one", error = "late"))
        logins.cancel()
        assertEquals(listOf(McpLoginResult.Connected("new")), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `a superseded start cannot consume a newer early receipt`() = runTest {
        val logins = receipts()
        val first = logins.begin()
        val second = logins.begin()
        logins.receive("computer", change("second", MarketConnection.Connected("new")))
        logins.receive("computer", change("first", error = "cancelled"))
        assertFalse(first.bind("first", MarketConnection.Disconnected))
        assertFalse(second.bind("second", MarketConnection.Disconnected))
        logins.cancel()
        assertEquals(listOf("first"), cancelled)
        assertEquals(listOf(McpLoginResult.Connected("new")), results)
    }

    @Test
    fun `a late start returning after the current login binds leaves its wait intact`() = runTest {
        val logins = receipts()
        val old = logins.begin()
        val current = logins.begin()
        assertTrue(current.bind("new", MarketConnection.Disconnected))
        assertFalse(old.bind("old", MarketConnection.Disconnected))
        logins.receive("computer", change("old", MarketConnection.Error("cancelled")))
        assertTrue(current.isWaiting)
        logins.receive("computer", change("new", MarketConnection.Connected()))
        assertEquals(listOf("old"), cancelled)
        assertEquals(listOf(McpLoginResult.Connected(null)), results)
    }

    @Test
    fun `a matching disconnected receipt ends the wait even without an error message`() = runTest {
        val logins = receipts()
        logins.begin().bind("pending", MarketConnection.Disconnected)
        logins.receive("computer", change("pending", MarketConnection.Disconnected))
        logins.receive("computer", change("pending"))
        advanceUntilIdle()
        assertEquals(listOf(McpLoginResult.Failed(null)), results)
        assertTrue(cancelled.isEmpty())
    }

    @Test
    fun `replacing a wait drops its timer and ignores its delayed cancellation`() = runTest {
        val logins = receipts()
        val first = logins.begin()
        assertTrue(first.bind("first", MarketConnection.Disconnected))
        advanceTimeBy(60_000)
        logins.begin().bind("second", MarketConnection.Disconnected)
        logins.receive("computer", change("first", MarketConnection.Error("cancelled")))
        advanceTimeBy(240_001)
        assertTrue(results.isEmpty())
        assertFalse(first.isWaiting)
        logins.receive("computer", change("second", MarketConnection.Error("denied")))
        logins.cancel()
        assertEquals(listOf("first"), cancelled)
        assertEquals(listOf(McpLoginResult.Failed("denied")), results)
    }

    @Test
    fun `saved snapshots cannot complete a login without its receipt`() = runTest {
        val logins = receipts()
        logins.begin().bind("pending", MarketConnection.Disconnected)
        repeat(3) {
            advanceTimeBy(2_500)
            logins.receive("computer", change(null))
        }
        advanceTimeBy(300_000 - 7_500L)
        assertTrue(results.isEmpty())
        runCurrent()
        logins.receive("computer", change("pending"))
        logins.cancel()
        assertEquals(listOf(McpLoginResult.TimedOut), results)
        assertEquals(listOf("pending"), cancelled)
    }

    @Test
    fun `dismissal before the start returns discards early events and cancels only that login`() = runTest {
        val logins = receipts()
        val old = logins.begin()
        logins.receive("computer", change("old"))
        logins.cancel()
        assertFalse(old.bind("old", MarketConnection.Disconnected))
        logins.begin().bind("next", MarketConnection.Disconnected)
        logins.cancel()
        logins.cancel()
        advanceUntilIdle()
        assertEquals(listOf("old", "next"), cancelled)
        assertTrue(results.isEmpty())
    }

    @Test
    fun `a late sign-in error does not replace a saved connection or mask a disconnect`() {
        val store = MarketplaceStateHolder()
        val saved = MarketConnection.Connected("new")
        store.applyConnectionChange("service", saved)
        store.applyConnectionChange("service", MarketConnection.Error("old login cancelled"))
        assertEquals(saved, store.state.value.connections["service"])
        assertTrue(store.state.value.installedDirty)
        store.applyConnectionChange("service", MarketConnection.Disconnected)
        assertEquals(MarketConnection.Disconnected, store.state.value.connections["service"])
    }
}
