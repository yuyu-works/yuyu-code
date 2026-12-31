package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.FleetHostPhase
import com.anzhiyu.yuyucode.kit.model.FleetOverallPhase
import com.anzhiyu.yuyucode.kit.model.FleetUpdateStrategy
import com.anzhiyu.yuyucode.kit.model.UpdateConfirmationAction
import com.anzhiyu.yuyucode.kit.remote.KnownHost

@OptIn(ExperimentalCoroutinesApi::class)
class FleetUpdateControllerTest {

    private class FakeUpdateHostChannel : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 64)
        override val events: Flow<HostEvent> = _events

        val downloadCalls = mutableListOf<Unit>()
        val downloadOnlyCalls = mutableListOf<Unit>()
        val restartCalls = mutableListOf<Unit>()
        val cancelCalls = mutableListOf<Unit>()
        val confirmCalls = mutableListOf<Pair<String, String>>()

        var hostInfoHandler: suspend () -> JsonElement? = { null }
        var statusHandler: suspend () -> JsonElement? = { null }
        var downloadHandler: suspend () -> JsonElement? = { null }
        var downloadOnlyHandler: suspend () -> JsonElement? = { null }
        var restartHandler: suspend () -> JsonElement? = { null }
        var cancelHandler: suspend () -> JsonElement? = { null }
        var confirmHandler: suspend (requestId: String, action: String) -> JsonElement? = { _, _ -> null }

        suspend fun emitUpdateStatus(statusJson: JsonObject) {
            _events.emit(
                HostEvent(
                    name = "updates.changed",
                    payload = buildJsonObject {
                        put("type", "updates.changed")
                        put("status", statusJson)
                    },
                ),
            )
        }

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "host.info" -> hostInfoHandler()
            "updates.status" -> statusHandler()
            "updates.download" -> {
                downloadCalls += Unit
                downloadHandler()
            }
            "updates.downloadOnly" -> {
                downloadOnlyCalls += Unit
                downloadOnlyHandler()
            }
            "updates.restart" -> {
                restartCalls += Unit
                restartHandler()
            }
            "updates.cancel" -> {
                cancelCalls += Unit
                cancelHandler()
            }
            "updates.confirm" -> {
                val requestId = params.str("requestId").orEmpty()
                val action = params.str("action").orEmpty()
                confirmCalls += requestId to action
                confirmHandler(requestId, action)
            }
            else -> null
        }
    }

    @BeforeEach
    fun resetLocale() {
        YuyuStrings.currentLocale = "en"
    }

    private fun newHost(
        name: String,
        keyByte: Byte,
    ): Pair<HostModel, FakeUpdateHostChannel> {
        val channel = FakeUpdateHostChannel()
        val host = HostModel(
            knownHost = KnownHost(
                name = name,
                publicKey = ByteArray(32) { keyByte },
            ),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        return host to channel
    }

    private fun hostInfoJson(
        name: String = "Mac Studio",
        version: String = "0.2.18",
        updates: Boolean = true,
        remoteDownloadOnly: Boolean? = null,
    ): JsonObject = buildJsonObject {
        put("name", name)
        put("version", version)
        put("system", "macOS 15.0 (arm64)")
        put("updates", updates)
        if (remoteDownloadOnly != null) put("remoteDownloadOnly", remoteDownloadOnly)
    }

    private fun statusJson(
        current: String = "0.1.82",
        stateKind: String,
        version: String? = null,
        percent: Double? = null,
        phase: String? = null,
        updatedFrom: String? = null,
        errorMessage: String? = null,
        confirmation: JsonObject? = null,
    ): JsonObject = buildJsonObject {
        put("current", current)
        put("mode", "install")
        if (phase != null) put("phase", phase)
        if (updatedFrom != null) put("updatedFrom", updatedFrom)
        if (confirmation != null) put("confirmation", confirmation)
        put(
            "state",
            buildJsonObject {
                put("kind", stateKind)
                if (version != null) put("version", version)
                if (percent != null) put("percent", percent)
                if (stateKind == "available") put("mode", "install")
                if (errorMessage != null) put("message", errorMessage)
            },
        )
    }

    private fun confirmationJson(
        requestId: String,
        version: String = "0.1.83",
        unsavedFiles: Int = 0,
        sessions: Int = 1,
        choices: List<String> = listOf("whenIdle", "now", "cancel"),
    ): JsonObject = buildJsonObject {
        put("requestId", requestId)
        put("version", version)
        put(
            "initiator",
            buildJsonObject {
                put("kind", "remote")
                put("deviceId", "android-1")
                put("deviceName", "Pixel")
            },
        )
        put(
            "busy",
            buildJsonObject {
                put("sessions", sessions)
                put("waitableSessions", sessions)
                put("terminals", 0)
                put("unsavedFiles", unsavedFiles)
            },
        )
        put("choices", JsonArray(choices.map { JsonPrimitive(it) }))
        put("requestedAt", 1_000_000.0)
    }

    @Test
    fun `skip marks host skipped before awaiting cancel RPC and blocks subsequent Ready auto-restart and auto-confirm`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x11)
        val (hostB, channelB) = newHost("Mac Mini", 0x22)
        val hosts = listOf(hostA, hostB)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            // Both hosts start with 0.1.83 available.
            channelA.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))

            channelA.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 40.0, phase = "downloading")
            }
            channelB.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 50.0, phase = "downloading")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertTrue(controller.state.value.batchActive)
            assertEquals(setOf(hostA.id, hostB.id), controller.state.value.batchHostIds)

            // hostA enters awaiting_confirmation with unsaved files (auto-confirm is blocked).
            channelA.emitUpdateStatus(
                statusJson(
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-unsaved", unsavedFiles = 2),
                ),
            )
            advanceUntilIdle()
            assertTrue(channelA.confirmCalls.isEmpty())
            assertTrue(channelA.restartCalls.isEmpty())

            // Hold hostA's CANCEL confirmation RPC open so we can verify state updates before await completes.
            val cancelRpcGate = CompletableDeferred<JsonElement?>()
            channelA.confirmHandler = { _, _ -> cancelRpcGate.await() }

            controller.skip(hostA)

            // Immediately (before cancel RPC even runs), hostA must be skipped and removed from batchHostIds.
            assertTrue(hostA.id in controller.state.value.skippedHostIds)
            assertFalse(hostA.id in controller.state.value.batchHostIds)
            assertEquals(setOf(hostB.id), controller.state.value.batchHostIds)
            assertTrue(controller.state.value.batchActive)

            runCurrent()
            assertEquals(listOf("req-unsaved" to "cancel"), channelA.confirmCalls)

            // While CANCEL RPC is still in flight, new confirmation or Ready events on hostA must be ignored.
            channelA.emitUpdateStatus(
                statusJson(
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-followup", unsavedFiles = 0),
                ),
            )
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            runCurrent()
            assertEquals(listOf("req-unsaved" to "cancel"), channelA.confirmCalls)
            assertTrue(channelA.restartCalls.isEmpty())

            // CANCEL RPC finishes and host pushes Ready (confirmation == null): hostA must still not restart.
            cancelRpcGate.complete(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelA.restartCalls.isEmpty())
            assertEquals(listOf("req-unsaved" to "cancel"), channelA.confirmCalls)

            // Skipped host is marked non-triggerable so another Update All ignores it.
            val snap = controller.summary(hosts)
            assertFalse(snap.primaryHosts.first { it.id == hostA.id }.canTrigger)

            // Sibling hostB is still in the batch and auto-restarts normally when Ready arrives.
            channelB.restartHandler = {
                statusJson(stateKind = "ready", version = "0.1.83", phase = "restarting")
            }
            channelB.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertEquals(1, channelB.restartCalls.size)
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun `skip on last remaining batch host deactivates batch immediately`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x31)
        val hosts = listOf(hostA)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            channelA.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelA.downloadHandler = {
                statusJson(
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-only", unsavedFiles = 1),
                )
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertTrue(controller.state.value.batchActive)

            controller.skip(hostA)
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())
            assertEquals(setOf(hostA.id), controller.state.value.skippedHostIds)

            advanceUntilIdle()
            assertEquals(listOf("req-only" to "cancel"), channelA.confirmCalls)

            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelA.restartCalls.isEmpty())
        } finally {
            hostA.stop()
        }
    }

    @Test
    fun `cancelRemaining closes batch gate before awaiting cancel RPCs, runs cancels concurrently, and prevents restarts`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x41)
        val (hostB, channelB) = newHost("Mac Mini", 0x42)
        val (hostC, channelC) = newHost("MacBook Air", 0x43)
        val hosts = listOf(hostA, hostB, hostC)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.setStrategy(FleetUpdateStrategy.Now)
            controller.bind(hosts)

            channelA.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelC.emitUpdateStatus(statusJson(stateKind = "idle", phase = "idle"))

            channelA.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 20.0, phase = "downloading")
            }
            channelB.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 80.0, phase = "downloading")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertTrue(controller.state.value.batchActive)
            assertEquals(setOf(hostA.id, hostB.id), controller.state.value.batchHostIds)

            // hostA's cancel RPC hangs while hostB finishes downloading.
            val cancelAGate = CompletableDeferred<JsonElement?>()
            channelA.cancelHandler = { cancelAGate.await() }
            channelB.cancelHandler = {
                statusJson(stateKind = "available", version = "0.1.83", phase = "cancelled")
            }

            controller.cancelRemaining(hosts)

            // Batch gate and batchHostIds must close synchronously before any cancel RPC resolves.
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())

            runCurrent()
            // Both cancel RPCs must have been dispatched concurrently without hostA blocking hostB.
            assertEquals(1, channelA.cancelCalls.size)
            assertEquals(1, channelB.cancelCalls.size)

            // While hostA's cancel is still suspended, hostB reporting Ready or AwaitingConfirmation must NOT restart/confirm.
            channelB.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            channelB.emitUpdateStatus(
                statusJson(
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-after-cancel", unsavedFiles = 0),
                ),
            )
            runCurrent()
            assertTrue(channelB.restartCalls.isEmpty())
            assertTrue(channelB.confirmCalls.isEmpty())

            cancelAGate.complete(statusJson(stateKind = "available", version = "0.1.83", phase = "cancelled"))
            advanceUntilIdle()
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())

            // Starting a later single-host update for hostC must not resurrect hostA/hostB into batchHostIds.
            channelC.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelC.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 10.0, phase = "downloading")
            }
            controller.updateOne(hostC, joinBatch = true)
            advanceUntilIdle()
            assertEquals(setOf(hostC.id), controller.state.value.batchHostIds)
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelA.restartCalls.isEmpty())
        } finally {
            hostA.stop()
            hostB.stop()
            hostC.stop()
        }
    }

    @Test
    fun `batchActive resets automatically once all hosts finish so later versions never auto-restart without dismissCompleted`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x51)
        val (hostB, channelB) = newHost("Mac Mini", 0x52)
        val hosts = listOf(hostA, hostB)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            channelA.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "available", version = "0.1.83", phase = "available"))

            channelA.downloadHandler = {
                statusJson(current = "0.1.82", stateKind = "downloading", version = "0.1.83", percent = 50.0, phase = "downloading")
            }
            channelB.downloadHandler = {
                statusJson(current = "0.1.82", stateKind = "downloading", version = "0.1.83", percent = 25.0, phase = "downloading")
            }
            channelA.restartHandler = {
                statusJson(current = "0.1.82", stateKind = "ready", version = "0.1.83", phase = "restarting")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertTrue(controller.state.value.batchActive)

            // hostA finishes download -> auto-restarts -> reconnects updated on 0.1.83.
            channelA.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertEquals(1, channelA.restartCalls.size)
            assertTrue(controller.state.value.batchActive)

            channelA.emitUpdateStatus(
                statusJson(current = "0.1.83", stateKind = "idle", phase = "idle", updatedFrom = "0.1.82"),
            )
            advanceUntilIdle()

            // hostA is now terminal and pruned, while hostB is still downloading.
            assertFalse(hostA.id in controller.state.value.batchHostIds)
            assertEquals(setOf(hostB.id), controller.state.value.batchHostIds)
            assertTrue(controller.state.value.batchActive)

            // Even while hostB is still active, a new 0.1.84 Ready on already-finished hostA must NOT auto-restart.
            channelA.emitUpdateStatus(statusJson(current = "0.1.83", stateKind = "ready", version = "0.1.84", phase = "ready"))
            advanceUntilIdle()
            assertEquals(1, channelA.restartCalls.size)

            // Restore hostA's updated summary state check, then finish hostB with a failure.
            channelB.emitUpdateStatus(
                statusJson(
                    current = "0.1.82",
                    stateKind = "error",
                    version = "0.1.83",
                    phase = "failed",
                    errorMessage = "Checksum mismatch",
                ),
            )
            advanceUntilIdle()

            // All batch hosts are now terminal -> batchActive auto-resets without calling dismissCompleted().
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())

            // Summary still preserves Updated and Failed display states for the UI.
            val summary = controller.summary(hosts)
            assertEquals(FleetOverallPhase.Attention, summary.overallPhase)
            assertEquals(FleetHostPhase.Updated, summary.primaryHosts.first { it.id == hostA.id }.phase)
            assertEquals(FleetHostPhase.Failed, summary.primaryHosts.first { it.id == hostB.id }.phase)

            // Later release arriving on either host must NOT trigger auto-restart or auto-confirm.
            channelA.emitUpdateStatus(statusJson(current = "0.1.83", stateKind = "ready", version = "0.1.85", phase = "ready"))
            channelB.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "ready", version = "0.1.85", phase = "ready"))
            channelB.emitUpdateStatus(
                statusJson(
                    current = "0.1.82",
                    stateKind = "ready",
                    version = "0.1.85",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-later", version = "0.1.85", unsavedFiles = 0),
                ),
            )
            advanceUntilIdle()
            assertEquals(1, channelA.restartCalls.size)
            assertTrue(channelB.restartCalls.isEmpty())
            assertTrue(channelB.confirmCalls.isEmpty())
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun `DownloadOnly batch converges to inactive once hosts reach Ready so switching strategy does not auto-restart`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x61)
        val hosts = listOf(hostA)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.setStrategy(FleetUpdateStrategy.DownloadOnly)
            controller.bind(hosts)

            val availableStatus = statusJson(stateKind = "available", version = "0.1.83", phase = "available")
            channelA.hostInfoHandler = { hostInfoJson(name = "Mac Studio", remoteDownloadOnly = true) }
            channelA.statusHandler = { availableStatus }
            hostA.refreshUpdateAdminState()
            channelA.downloadOnlyHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 60.0, phase = "downloading")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertEquals(1, channelA.downloadOnlyCalls.size)
            assertTrue(channelA.downloadCalls.isEmpty())
            assertTrue(controller.state.value.batchActive)

            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()

            assertTrue(channelA.restartCalls.isEmpty())
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())

            // Switching strategy afterwards and receiving another Ready status must not auto-restart.
            controller.setStrategy(FleetUpdateStrategy.Now)
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelA.restartCalls.isEmpty())
        } finally {
            hostA.stop()
        }
    }

    @Test
    fun `desktop cancellation and explicit CANCEL confirmation remove host from batch and block follow-up Ready restart`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x71)
        val (hostB, channelB) = newHost("Mac Mini", 0x72)
        val hosts = listOf(hostA, hostB)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            channelA.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelA.downloadHandler = {
                statusJson(stateKind = "downloading", version = "0.1.83", percent = 30.0, phase = "downloading")
            }
            channelB.downloadHandler = {
                statusJson(
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-b", unsavedFiles = 1),
                )
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()
            assertEquals(setOf(hostA.id, hostB.id), controller.state.value.batchHostIds)

            // hostA is cancelled on desktop -> removed from batchHostIds immediately.
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "cancelled"))
            advanceUntilIdle()
            assertFalse(hostA.id in controller.state.value.batchHostIds)
            assertTrue(controller.state.value.batchActive)

            // Later Ready on hostA must not auto-restart.
            channelA.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelA.restartCalls.isEmpty())

            // Explicit confirm(..., CANCEL) on hostB removes it and closes the batch.
            channelB.confirmHandler = { _, _ ->
                statusJson(stateKind = "ready", version = "0.1.83", phase = "ready")
            }
            controller.confirm(hostB, "req-b", UpdateConfirmationAction.CANCEL)
            assertFalse(controller.state.value.batchActive)
            assertTrue(hostB.id in controller.state.value.skippedHostIds)

            advanceUntilIdle()
            channelB.emitUpdateStatus(statusJson(stateKind = "ready", version = "0.1.83", phase = "ready"))
            advanceUntilIdle()
            assertTrue(channelB.restartCalls.isEmpty())
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun `cancelRemaining or skip before startUpdateAll coroutine dispatches prevents download and batch resurrection`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x7A)
        val (hostB, channelB) = newHost("Mac Mini", 0x7B)
        val hosts = listOf(hostA, hostB)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            channelA.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(stateKind = "available", version = "0.1.83", phase = "available"))

            // Queue startUpdateAll, then immediately skip hostA before the dispatcher runs.
            controller.startUpdateAll(hosts)
            controller.skip(hostA)
            advanceUntilIdle()

            assertTrue(channelA.downloadCalls.isEmpty())
            assertEquals(1, channelB.downloadCalls.size)
            assertTrue(hostA.id in controller.state.value.skippedHostIds)
            assertEquals(setOf(hostB.id), controller.state.value.batchHostIds)

            // Now reset and test cancelRemaining immediately after startUpdateAll before dispatch.
            controller.dismissCompleted(hosts)
            channelA.downloadCalls.clear()
            channelB.downloadCalls.clear()

            controller.startUpdateAll(hosts)
            controller.cancelRemaining(hosts)
            advanceUntilIdle()

            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())
            assertTrue(channelA.downloadCalls.isEmpty())
            assertTrue(channelB.downloadCalls.isEmpty())
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun `non-skipped batch host auto-confirms whenIdle, stays active while waiting for idle, and already-Ready host restarts once`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x7C)
        val (hostB, channelB) = newHost("Mac Mini", 0x7D)
        val hosts = listOf(hostA, hostB)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.setStrategy(FleetUpdateStrategy.WhenIdle)
            controller.bind(hosts)

            // hostA starts Available; hostB is already Ready.
            channelA.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "available", version = "0.1.83", phase = "available"))
            channelB.emitUpdateStatus(statusJson(current = "0.1.82", stateKind = "ready", version = "0.1.83", phase = "ready"))

            channelA.downloadHandler = {
                statusJson(current = "0.1.82", stateKind = "downloading", version = "0.1.83", percent = 50.0, phase = "downloading")
            }
            channelA.confirmHandler = { _, _ ->
                buildJsonObject {
                    put("current", "0.1.82")
                    put("mode", "install")
                    put("phase", "waiting_for_idle")
                    put("restartWhenIdle", buildJsonObject { put("sessions", 1); put("terminals", 0) })
                    put("state", buildJsonObject { put("kind", "ready"); put("version", "0.1.83") })
                }
            }
            // hostB returns Ready (same version) on restart RPC -> must NOT loop into a second restart call.
            channelB.restartHandler = {
                statusJson(current = "0.1.82", stateKind = "ready", version = "0.1.83", phase = "ready")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()

            assertEquals(1, channelA.downloadCalls.size)
            assertEquals(1, channelB.restartCalls.size)
            // hostB settled back to Ready with version already attempted, so it is pruned while hostA stays active.
            assertEquals(setOf(hostA.id), controller.state.value.batchHostIds)
            assertTrue(controller.state.value.batchActive)

            // hostA enters awaiting_confirmation with 0 unsaved files -> auto-confirms whenIdle.
            channelA.emitUpdateStatus(
                statusJson(
                    current = "0.1.82",
                    stateKind = "ready",
                    version = "0.1.83",
                    phase = "awaiting_confirmation",
                    confirmation = confirmationJson(requestId = "req-busy-safe", unsavedFiles = 0),
                ),
            )
            advanceUntilIdle()
            assertEquals(listOf("req-busy-safe" to "whenIdle"), channelA.confirmCalls)
            // While waiting for idle, batchActive must remain true.
            assertTrue(controller.state.value.batchActive)
            assertEquals(setOf(hostA.id), controller.state.value.batchHostIds)

            // Once hostA upgrades and reconnects, batch converges to inactive.
            channelA.emitUpdateStatus(
                statusJson(current = "0.1.83", stateKind = "idle", phase = "idle", updatedFrom = "0.1.82"),
            )
            advanceUntilIdle()
            assertFalse(controller.state.value.batchActive)
            assertTrue(controller.state.value.batchHostIds.isEmpty())
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun `DownloadOnly sends updates downloadOnly to supported hosts, skips old and ready hosts, and preserves other strategies`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (newHost, newChannel) = newHost("New Mac", 0x91.toByte())
        val (oldHost, oldChannel) = newHost("Old Mac", 0x92.toByte())
        val (readyHost, readyChannel) = newHost("Ready Mac", 0x93.toByte())
        val (busyHost, busyChannel) = newHost("Busy Mac", 0x94.toByte())
        val hosts = listOf(newHost, oldHost, readyHost, busyHost)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)

            val available = statusJson(current = "0.2.17", stateKind = "available", version = "0.2.19", phase = "available")
            val ready = statusJson(current = "0.2.17", stateKind = "ready", version = "0.2.19", phase = "ready")
            val downloading = statusJson(current = "0.2.17", stateKind = "downloading", version = "0.2.19", percent = 45.0, phase = "downloading")

            newChannel.hostInfoHandler = { hostInfoJson(name = "New Mac", version = "0.2.17", remoteDownloadOnly = true) }
            newChannel.statusHandler = { available }
            oldChannel.hostInfoHandler = { hostInfoJson(name = "Old Mac", version = "0.2.14", remoteDownloadOnly = null) }
            oldChannel.statusHandler = { available }
            readyChannel.hostInfoHandler = { hostInfoJson(name = "Ready Mac", version = "0.2.17", remoteDownloadOnly = true) }
            readyChannel.statusHandler = { ready }
            busyChannel.hostInfoHandler = { hostInfoJson(name = "Busy Mac", version = "0.2.17", remoteDownloadOnly = true) }
            busyChannel.statusHandler = { downloading }

            for (host in hosts) host.refreshUpdateAdminState()

            controller.setStrategy(FleetUpdateStrategy.DownloadOnly)
            val downloadOnlySummary = controller.summary(hosts)
            val newSnap = downloadOnlySummary.primaryHosts.first { it.id == newHost.id }
            val oldSnap = downloadOnlySummary.primaryHosts.first { it.id == oldHost.id }
            val readySnap = downloadOnlySummary.primaryHosts.first { it.id == readyHost.id }
            val busySnap = downloadOnlySummary.primaryHosts.first { it.id == busyHost.id }
            assertTrue(newSnap.canTrigger)
            assertFalse(newSnap.downloadOnlyUnsupported)
            assertFalse(oldSnap.canTrigger)
            assertTrue(oldSnap.downloadOnlyUnsupported)
            assertFalse(readySnap.canTrigger)
            assertFalse(readySnap.downloadOnlyUnsupported)
            assertFalse(busySnap.canTrigger)
            assertFalse(busySnap.downloadOnlyUnsupported)

            newChannel.downloadOnlyHandler = {
                statusJson(current = "0.2.17", stateKind = "downloading", version = "0.2.19", percent = 20.0, phase = "downloading")
            }
            controller.startUpdateAll(hosts)
            advanceUntilIdle()

            assertEquals(1, newChannel.downloadOnlyCalls.size)
            assertTrue(newChannel.downloadCalls.isEmpty())
            assertTrue(oldChannel.downloadOnlyCalls.isEmpty())
            assertTrue(oldChannel.downloadCalls.isEmpty())
            assertTrue(readyChannel.downloadOnlyCalls.isEmpty())
            assertTrue(readyChannel.downloadCalls.isEmpty())
            assertTrue(readyChannel.restartCalls.isEmpty())
            assertTrue(busyChannel.downloadOnlyCalls.isEmpty())
            assertTrue(busyChannel.downloadCalls.isEmpty())

            // Direct single-host update (not batch strategy) still downloads and installs.
            oldChannel.downloadHandler = {
                statusJson(current = "0.2.14", stateKind = "downloading", version = "0.2.19", percent = 10.0, phase = "downloading")
            }
            controller.updateOne(oldHost, joinBatch = false)
            advanceUntilIdle()
            assertEquals(1, oldChannel.downloadCalls.size)
            assertTrue(oldChannel.downloadOnlyCalls.isEmpty())

            // WhenIdle and Now strategies keep existing updates.download and updates.restart behavior.
            oldChannel.downloadCalls.clear()
            newChannel.downloadCalls.clear()
            newChannel.downloadOnlyCalls.clear()
            readyChannel.restartCalls.clear()
            newChannel.downloadHandler = {
                statusJson(current = "0.2.17", stateKind = "downloading", version = "0.2.19", percent = 15.0, phase = "downloading")
            }
            readyChannel.restartHandler = {
                statusJson(current = "0.2.17", stateKind = "ready", version = "0.2.19", phase = "restarting")
            }
            for ((index, strategy) in listOf(FleetUpdateStrategy.WhenIdle, FleetUpdateStrategy.Now).withIndex()) {
                oldChannel.emitUpdateStatus(available)
                newChannel.emitUpdateStatus(available)
                readyChannel.emitUpdateStatus(ready)
                controller.setStrategy(strategy)
                val snap = controller.summary(hosts)
                assertTrue(snap.primaryHosts.none { it.downloadOnlyUnsupported })
                assertTrue(snap.primaryHosts.first { it.id == oldHost.id }.canTrigger)
                assertTrue(snap.primaryHosts.first { it.id == newHost.id }.canTrigger)
                assertTrue(snap.primaryHosts.first { it.id == readyHost.id }.canTrigger)
                controller.startUpdateAll(hosts)
                advanceUntilIdle()
                assertEquals(index + 1, oldChannel.downloadCalls.size)
                assertEquals(index + 1, newChannel.downloadCalls.size)
                assertTrue(newChannel.downloadOnlyCalls.isEmpty())
                assertEquals(index + 1, readyChannel.restartCalls.size)
            }
        } finally {
            for (host in hosts) host.stop()
        }
    }

    @Test
    fun `DownloadOnly conflict while another device is already downloading refreshes host status without fallback`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val controllerScope = TestScope(dispatcher)
        val (hostA, channelA) = newHost("Mac Studio", 0x95.toByte())
        val hosts = listOf(hostA)
        try {
            val controller = FleetUpdateController(
                hostsProvider = { hosts },
                checkLocalUpdate = {},
                scope = controllerScope,
            )
            controller.bind(hosts)
            val available = statusJson(current = "0.2.17", stateKind = "available", version = "0.2.19", phase = "available")
            val activeDownload = statusJson(current = "0.2.17", stateKind = "downloading", version = "0.2.19", percent = 55.0, phase = "downloading")
            channelA.hostInfoHandler = { hostInfoJson(name = "Mac Studio", version = "0.2.17", remoteDownloadOnly = true) }
            channelA.statusHandler = { available }
            hostA.refreshUpdateAdminState()

            controller.setStrategy(FleetUpdateStrategy.DownloadOnly)
            channelA.statusHandler = { activeDownload }
            channelA.downloadOnlyHandler = {
                throw HostRpcException("conflict", "Nothing to download")
            }

            controller.startUpdateAll(hosts)
            advanceUntilIdle()

            assertEquals(1, channelA.downloadOnlyCalls.size)
            assertTrue(channelA.downloadCalls.isEmpty())
            assertTrue(controller.state.value.localErrors.isEmpty())
            val snap = controller.summary(hosts).primaryHosts.first { it.id == hostA.id }
            assertEquals(FleetHostPhase.Downloading(55), snap.phase)
        } finally {
            hostA.stop()
        }
    }
}
