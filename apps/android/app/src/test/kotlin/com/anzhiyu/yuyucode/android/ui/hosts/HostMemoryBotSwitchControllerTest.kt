package com.anzhiyu.yuyucode.android.ui.hosts

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.memoryOverview
import com.anzhiyu.yuyucode.kit.client.setBotMemoryEnabled
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.MemoryOverview

@OptIn(ExperimentalCoroutinesApi::class)
class HostMemoryBotSwitchControllerTest {

    private fun overviewJson(enabled: Boolean, botEnabled: Boolean?): String = buildString {
        append("""{"enabled":$enabled,"global":[],"projects":[],"importable":0""")
        if (botEnabled != null) {
            append(""","botEnabled":$botEnabled""")
        }
        append("}")
    }

    @Test
    fun `bot row stays visible when host memory is off and turns off independently`() = runTest {
        var hostEnabled = false
        var botEnabled = true
        val channel = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", hostEnabled)
                    put("botEnabled", botEnabled)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                botEnabled = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        val client = HostClient(channel)
        val controller = HostMemoryBotSwitchController("host-a")

        var overview: MemoryOverview = client.memoryOverview()
        var error: String? = null

        assertFalse(overview.enabled)
        assertEquals(
            HostMemoryBotRowState(checked = true, busy = false),
            controller.rowState("host-a", overview),
        )

        val job = controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overview,
            enabled = false,
            setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
            reload = { overview = client.memoryOverview() },
            onClearError = { error = null },
            onError = { error = it.message },
        )
        assertNotNull(job)
        advanceUntilIdle()

        assertNull(error)
        assertFalse(overview.enabled)
        assertEquals(false, overview.botEnabled)
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = false),
            controller.rowState("host-a", overview),
        )
        assertEquals(
            listOf("memory.overview", "memory.setBotEnabled", "memory.overview"),
            channel.recorded.map { it.method },
        )
        val setReq = channel.recorded[1]
        assertEquals(setOf("enabled"), setReq.params.keys)
        assertFalse(setReq.params["enabled"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `bot row stays visible when host memory is on and bot memory is false, and turns on independently`() = runTest {
        var hostEnabled = true
        var botEnabled = false
        val channel = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", hostEnabled)
                    put("botEnabled", botEnabled)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                botEnabled = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        val client = HostClient(channel)
        val controller = HostMemoryBotSwitchController("host-a")

        var overview: MemoryOverview = client.memoryOverview()
        var error: String? = null

        assertTrue(overview.enabled)
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = false),
            controller.rowState("host-a", overview),
        )

        val job = controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overview,
            enabled = true,
            setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
            reload = { overview = client.memoryOverview() },
            onClearError = { error = null },
            onError = { error = it.message },
        )
        assertNotNull(job)
        advanceUntilIdle()

        assertNull(error)
        assertTrue(overview.enabled)
        assertEquals(true, overview.botEnabled)
        assertEquals(
            HostMemoryBotRowState(checked = true, busy = false),
            controller.rowState("host-a", overview),
        )
        assertTrue(channel.recorded.none { it.method == "memory.setEnabled" })
        val setReq = channel.recorded.single { it.method == "memory.setBotEnabled" }
        assertEquals(setOf("enabled"), setReq.params.keys)
        assertTrue(setReq.params["enabled"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `older host omitting botEnabled hides row and sends no request`() = runTest {
        val channel = FixtureChannel()
            .respondJson("memory.overview", overviewJson(enabled = true, botEnabled = null))
            .respondOk("memory.setBotEnabled")
        val client = HostClient(channel)
        val controller = HostMemoryBotSwitchController("legacy")

        val overview = client.memoryOverview()
        assertNull(overview.botEnabled)
        assertNull(controller.rowState("legacy", overview))

        assertNull(
            controller.toggle(
                scope = this,
                hostId = "legacy",
                overview = overview,
                enabled = true,
                setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
                reload = { throw AssertionError("reload should not run") },
                onClearError = {},
                onError = { throw AssertionError("onError should not run") },
            ),
        )
        assertNull(
            controller.toggle(
                scope = this,
                hostId = "legacy",
                overview = overview,
                enabled = false,
                setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
                reload = { throw AssertionError("reload should not run") },
                onClearError = {},
                onError = { throw AssertionError("onError should not run") },
            ),
        )
        advanceUntilIdle()

        assertEquals(listOf("memory.overview"), channel.recorded.map { it.method })
    }

    @Test
    fun `rapid clicks submit once, failure reverts to confirmed value with error, and retry succeeds`() = runTest {
        val firstGate = CompletableDeferred<Unit>()
        var attempts = 0
        var savedBotEnabled = true
        val channel = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", true)
                    put("botEnabled", savedBotEnabled)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                attempts++
                if (attempts == 1) {
                    firstGate.await()
                    throw HostRpcException("internal", "disk full")
                }
                savedBotEnabled = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        val client = HostClient(channel)
        val controller = HostMemoryBotSwitchController("host-a")

        var overview = client.memoryOverview()
        var error: String? = null
        var reloadCount = 0

        val firstJob = controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overview,
            enabled = false,
            setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
            reload = {
                reloadCount++
                overview = client.memoryOverview()
            },
            onClearError = { error = null },
            onError = { error = it.message },
        )
        assertNotNull(firstJob)
        runCurrent()

        // While submitting, only this row is locked and displays the requested target.
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = true),
            controller.rowState("host-a", overview),
        )
        assertTrue(controller.isBusy("host-a"))

        // Consecutive clicks while in flight are ignored and do not send extra RPCs.
        assertNull(
            controller.toggle(
                scope = this,
                hostId = "host-a",
                overview = overview,
                enabled = true,
                setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
                reload = { reloadCount++ },
                onClearError = { error = null },
                onError = { error = it.message },
            ),
        )
        assertNull(
            controller.toggle(
                scope = this,
                hostId = "host-a",
                overview = overview,
                enabled = false,
                setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
                reload = { reloadCount++ },
                onClearError = { error = null },
                onError = { error = it.message },
            ),
        )
        runCurrent()
        assertEquals(1, channel.recorded.count { it.method == "memory.setBotEnabled" })

        // First write fails: pending clears, switch reverts to confirmed true, error appears.
        firstGate.complete(Unit)
        advanceUntilIdle()

        assertEquals("disk full", error)
        assertEquals(0, reloadCount)
        assertFalse(controller.isBusy("host-a"))
        assertEquals(
            HostMemoryBotRowState(checked = true, busy = false),
            controller.rowState("host-a", overview),
        )

        // Retrying clears the previous error, submits again, reloads, and lands on false.
        val retryJob = controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overview,
            enabled = false,
            setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
            reload = {
                reloadCount++
                overview = client.memoryOverview()
            },
            onClearError = { error = null },
            onError = { error = it.message },
        )
        assertNotNull(retryJob)
        advanceUntilIdle()

        assertNull(error)
        assertEquals(1, reloadCount)
        assertEquals(2, channel.recorded.count { it.method == "memory.setBotEnabled" })
        assertEquals(false, overview.botEnabled)
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = false),
            controller.rowState("host-a", overview),
        )
    }

    @Test
    fun `switching computers isolates pending state and stale responses from the newly selected computer`() = runTest {
        val gateAFail = CompletableDeferred<Unit>()
        val gateASucceed = CompletableDeferred<Unit>()
        var callsA = 0
        var savedA = true
        val channelA = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", true)
                    put("botEnabled", savedA)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                callsA++
                if (callsA == 1) {
                    gateAFail.await()
                    throw HostRpcException("offline", "host-a offline")
                }
                gateASucceed.await()
                savedA = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        var savedB = true
        val channelB = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", true)
                    put("botEnabled", savedB)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                savedB = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        val clientA = HostClient(channelA)
        val clientB = HostClient(channelB)
        val controller = HostMemoryBotSwitchController("host-a")

        val overviewA = clientA.memoryOverview()
        var overviewB = clientB.memoryOverview()
        var visibleError: String? = null
        var reloadBCount = 0

        // Start a write on host-a, then switch to host-b before host-a replies.
        controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overviewA,
            enabled = false,
            setBotEnabled = { next -> clientA.setBotMemoryEnabled(next) },
            reload = { reloadBCount++ },
            onClearError = { visibleError = null },
            onError = { visibleError = it.message },
        )
        runCurrent()
        assertTrue(controller.isBusy("host-a"))

        controller.selectHost("host-b")
        visibleError = null

        // host-b is unlocked and unaffected by host-a's in-flight write.
        assertEquals(
            HostMemoryBotRowState(checked = true, busy = false),
            controller.rowState("host-b", overviewB),
        )

        // host-a fails while host-b is active: host-b sees no error and no reload.
        gateAFail.complete(Unit)
        advanceUntilIdle()
        assertNull(visibleError)
        assertEquals(0, reloadBCount)
        assertFalse(controller.isBusy("host-a"))

        // Switch back to host-a, start a second write, switch to host-b, let host-a succeed.
        controller.selectHost("host-a")
        controller.toggle(
            scope = this,
            hostId = "host-a",
            overview = overviewA,
            enabled = false,
            setBotEnabled = { next -> clientA.setBotMemoryEnabled(next) },
            reload = { reloadBCount++ },
            onClearError = { visibleError = null },
            onError = { visibleError = it.message },
        )
        runCurrent()
        controller.selectHost("host-b")

        // host-b can still toggle independently while host-a is in flight.
        controller.toggle(
            scope = this,
            hostId = "host-b",
            overview = overviewB,
            enabled = false,
            setBotEnabled = { next -> clientB.setBotMemoryEnabled(next) },
            reload = {
                reloadBCount++
                overviewB = clientB.memoryOverview()
            },
            onClearError = { visibleError = null },
            onError = { visibleError = it.message },
        )
        runCurrent()
        assertEquals(1, reloadBCount)
        assertEquals(false, overviewB.botEnabled)
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = false),
            controller.rowState("host-b", overviewB),
        )

        // Now host-a succeeds late: must not trigger another reload or error on host-b.
        gateASucceed.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, reloadBCount)
        assertNull(visibleError)
        assertFalse(controller.isBusy("host-a"))
    }

    @Test
    fun `leaving and returning to the memory page reads the saved botEnabled value`() = runTest {
        var savedBotEnabled = true
        val channel = FixtureChannel()
            .handle("memory.overview") {
                buildJsonObject {
                    put("enabled", false)
                    put("botEnabled", savedBotEnabled)
                }
            }
            .handle("memory.setBotEnabled") { params ->
                savedBotEnabled = params["enabled"]!!.jsonPrimitive.boolean
                JsonNull
            }
        val client = HostClient(channel)

        val firstVisit = HostMemoryBotSwitchController("host-a")
        var firstOverview = client.memoryOverview()
        assertEquals(
            HostMemoryBotRowState(checked = true, busy = false),
            firstVisit.rowState("host-a", firstOverview),
        )

        firstVisit.toggle(
            scope = this,
            hostId = "host-a",
            overview = firstOverview,
            enabled = false,
            setBotEnabled = { next -> client.setBotMemoryEnabled(next) },
            reload = { firstOverview = client.memoryOverview() },
            onClearError = {},
            onError = { throw AssertionError("unexpected failure: ${it.message}") },
        )
        advanceUntilIdle()
        assertEquals(false, firstOverview.botEnabled)

        // Simulate leaving and reopening HostMemoryPage with a fresh controller and overview fetch.
        val secondVisit = HostMemoryBotSwitchController("host-a")
        val reopenedOverview = client.memoryOverview()
        assertEquals(false, reopenedOverview.enabled)
        assertEquals(false, reopenedOverview.botEnabled)
        assertEquals(
            HostMemoryBotRowState(checked = false, busy = false),
            secondVisit.rowState("host-a", reopenedOverview),
        )
    }
}
