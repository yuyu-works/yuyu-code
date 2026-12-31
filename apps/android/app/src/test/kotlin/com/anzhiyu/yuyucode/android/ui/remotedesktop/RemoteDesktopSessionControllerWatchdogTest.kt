package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopSessionControllerWatchdogTest {

    @Test
    fun `times out after 15 seconds when no first frame arrives`() = runTest {
        withBinaryHarness { harness ->
            harness.controller.start()
            runCurrent()

            val port = harness.ports.single()
            port.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)

            advanceTimeBy(1_500L)
            runCurrent()
            assertEquals(
                1,
                port.sent.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe },
            )

            advanceTimeBy(2_500L)
            runCurrent()
            assertEquals(
                2,
                port.sent.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe },
            )

            advanceTimeBy(10_999L)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)
            assertFalse(port.isClosed)

            advanceTimeBy(1L)
            runCurrent()
            val state = harness.controller.uiState.value
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                state.phase,
            )
            val prevLocale = YuyuStrings.currentLocale
            try {
                YuyuStrings.currentLocale = "en"
                assertEquals("No new picture arrived. Try again.", (state.phase as RemoteDesktopSessionUiState.Phase.Failed).message)
                YuyuStrings.currentLocale = "zh-CN"
                assertEquals("未能及时收到画面，请重试。", (state.phase as RemoteDesktopSessionUiState.Phase.Failed).message)
            } finally {
                YuyuStrings.currentLocale = prevLocale
            }
            assertNull(state.viewerId)
            assertTrue(port.isClosed)
        }
    }

    @Test
    fun `preserves SessionClosed reason when host closes before first frame`() = runTest {
        withBinaryHarness { harness ->
            harness.controller.start()
            runCurrent()

            val port = harness.ports.single()
            port.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()

            advanceTimeBy(2_000L)
            runCurrent()
            port.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionClosed(
                        viewerId = port.viewerId,
                        reason = "host_locked",
                    ),
                ),
            )
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("host_locked"),
                harness.controller.uiState.value.phase,
            )

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("host_locked"),
                harness.controller.uiState.value.phase,
            )
        }
    }

    @Test
    fun `preserves binary Closed reason when session closes before first frame`() = runTest {
        withBinaryHarness { harness ->
            harness.controller.start()
            runCurrent()

            val port = harness.ports.single()
            port.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()

            advanceTimeBy(2_000L)
            runCurrent()
            port.emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = "viewer_replaced",
                    transportDropped = false,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("viewer_replaced"),
                harness.controller.uiState.value.phase,
            )

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("viewer_replaced"),
                harness.controller.uiState.value.phase,
            )
        }
    }

    @Test
    fun `preserves legacy RPC Closed reason when host closes before first frame`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val hostKey = NoiseKeyPair.generate()
        val channel = FakeLegacyChannel(viewerId = "v-legacy-1")
        val host = HostModel(
            knownHost = KnownHost(
                name = "Studio",
                publicKey = hostKey.publicKey,
                addresses = listOf(DirectAddress("203.0.113.7", 47821)),
            ),
            channel = channel,
            deviceCache = null,
            dispatcher = dispatcher,
        )
        val controller = RemoteDesktopSessionController(
            host = host,
            scope = this,
            onRemoteCursorUpdate = {},
            onToast = {},
            confirmRdRelay = { false },
            mainExecutor = { it() },
            elapsedRealtimeMs = { 10_000L + testScheduler.currentTime },
            elapsedRealtimeNanos = { (10_000L + testScheduler.currentTime) * 1_000_000L },
            sound = null,
            decoderExecutor = InlineDecoderExecutor(),
        )
        try {
            controller.start()
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, controller.uiState.value.phase)
            assertEquals("v-legacy-1", controller.uiState.value.viewerId)

            advanceTimeBy(2_000L)
            runCurrent()
            channel.push(
                HostEvent(
                    name = "remoteDesktop.closed",
                    payload = buildJsonObject {
                        put("type", "remoteDesktop.closed")
                        put("viewerId", "v-legacy-1")
                        put("reason", "host_disabled")
                    },
                ),
            )
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("host_disabled"),
                controller.uiState.value.phase,
            )

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Closed("host_disabled"),
                controller.uiState.value.phase,
            )
        } finally {
            controller.closeAndRelease()
            host.stop()
        }
    }

    @Test
    fun `preserves non-restricted Error message when failing before first frame`() = runTest {
        withBinaryHarness { harness ->
            harness.controller.start()
            runCurrent()

            val port = harness.ports.single()
            port.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()

            advanceTimeBy(2_000L)
            runCurrent()
            port.emit(
                RemoteDesktopBinaryInbound.Error(
                    HostRpcException("internal", "Capture pipeline crashed"),
                ),
            )
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Failed("Capture pipeline crashed"),
                harness.controller.uiState.value.phase,
            )
            assertFalse(harness.controller.isFirstFrameWatchdogActive)

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Failed("Capture pipeline crashed"),
                harness.controller.uiState.value.phase,
            )
            assertFalse(harness.controller.isFirstFrameWatchdogActive)
        }
    }

    @Test
    fun `does not interrupt P2P auto-reconnect when drop happens before first frame`() = runTest {
        withBinaryHarness(routeKind = RemoteDesktopRouteKind.P2P) { harness ->
            harness.controller.start()
            runCurrent()

            val firstPort = harness.ports.single()
            firstPort.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.P2P,
                ),
            )
            runCurrent()

            // Drop a second before the original watchdog deadline.
            advanceTimeBy(14_000L)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)

            firstPort.emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = RemoteDesktopRouteKind.P2P,
                ),
            )
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Reconnecting,
                harness.controller.uiState.value.phase,
            )
            assertEquals(2, harness.openedParams.size)

            // Cross the original 15s first-frame deadline after the immediate retry.
            advanceTimeBy(1_000L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Reconnecting,
                harness.controller.uiState.value.phase,
            )
            assertEquals(2, harness.openedParams.size)

            // The previous timer must never start another attempt.
            advanceTimeBy(500L)
            runCurrent()
            assertEquals(2, harness.openedParams.size)
            assertTrue(harness.openedParams[1].bypassP2pBackoff)
            assertFalse(harness.controller.uiState.value.phase is RemoteDesktopSessionUiState.Phase.Failed)
        }
    }

    @Test
    fun `cancels first-frame watchdog on lifecycle pause and restarts fresh window on resume`() = runTest {
        withBinaryHarness { harness ->
            harness.controller.start()
            runCurrent()

            val port = harness.ports.single()
            port.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(
                    phase = RemoteDesktopBinaryInbound.Phase.LIVE,
                    routeKind = RemoteDesktopRouteKind.LAN_DIRECT,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)
            assertTrue(harness.controller.isFirstFrameWatchdogActive)

            advanceTimeBy(500L)
            runCurrent()
            harness.controller.setLifecyclePaused(true)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, harness.controller.uiState.value.phase)
            assertFalse(harness.controller.isFirstFrameWatchdogActive)

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, harness.controller.uiState.value.phase)
            assertFalse(port.isClosed)
            assertEquals(0, port.sent.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe })

            // Resuming before any frame renders starts a fresh 15s watchdog window.
            harness.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)
            assertTrue(harness.controller.isFirstFrameWatchdogActive)

            advanceTimeBy(14_999L)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, harness.controller.uiState.value.phase)

            advanceTimeBy(1L)
            runCurrent()
            assertEquals(
                RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                harness.controller.uiState.value.phase,
            )
        }
    }

    @Test
    fun `cancels legacy RPC first-frame watchdog on lifecycle pause and restarts on resume`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val hostKey = NoiseKeyPair.generate()
        val channel = FakeLegacyChannel(viewerId = "v-legacy-pause")
        val host = HostModel(
            knownHost = KnownHost(
                name = "Studio",
                publicKey = hostKey.publicKey,
                addresses = listOf(DirectAddress("203.0.113.7", 47821)),
            ),
            channel = channel,
            deviceCache = null,
            dispatcher = dispatcher,
        )
        val controller = RemoteDesktopSessionController(
            host = host,
            scope = this,
            onRemoteCursorUpdate = {},
            onToast = {},
            confirmRdRelay = { false },
            mainExecutor = { it() },
            elapsedRealtimeMs = { 10_000L + testScheduler.currentTime },
            elapsedRealtimeNanos = { (10_000L + testScheduler.currentTime) * 1_000_000L },
            sound = null,
            decoderExecutor = InlineDecoderExecutor(),
        )
        try {
            controller.start()
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, controller.uiState.value.phase)
            assertTrue(controller.isFirstFrameWatchdogActive)

            advanceTimeBy(500L)
            runCurrent()
            controller.setLifecyclePaused(true)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, controller.uiState.value.phase)
            assertFalse(controller.isFirstFrameWatchdogActive)

            advanceTimeBy(20_000L)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, controller.uiState.value.phase)

            controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, controller.uiState.value.phase)
            assertTrue(controller.isFirstFrameWatchdogActive)
        } finally {
            controller.closeAndRelease()
            host.stop()
        }
    }

    private suspend fun TestScope.withBinaryHarness(
        routeKind: RemoteDesktopRouteKind = RemoteDesktopRouteKind.LAN_DIRECT,
        block: suspend (BinaryHarness) -> Unit,
    ) {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val hostKey = NoiseKeyPair.generate()
        val phoneKey = NoiseKeyPair.generate()
        val channel = RemoteChannel(
            host = KnownHost(
                name = "Studio",
                publicKey = hostKey.publicKey,
                addresses = listOf(DirectAddress("203.0.113.7", 47821)),
            ),
            client = ClientInfo(kind = "android", version = "0.0.0", platform = "android 15"),
            deviceKey = { phoneKey },
            connect = { error("RemoteChannel network connect should not run in watchdog tests") },
        )
        val host = HostModel(
            knownHost = channel.host,
            channel = channel,
            deviceCache = null,
            dispatcher = dispatcher,
        )
        val ports = mutableListOf<FakeBinaryPort>()
        val openedParams = mutableListOf<RemoteDesktopBinaryOpenParams>()
        val transport = object : RemoteDesktopRemoteTransport {
            override val sessions = MutableStateFlow<Int?>(null)
            override val reachState: Flow<HostReach?> = MutableStateFlow(null)
            override fun isOnBlockedRdRelay(): Boolean = false
            override fun closeP2pConnections() = Unit
            override fun openBinarySession(params: RemoteDesktopBinaryOpenParams): RemoteDesktopBinarySessionHandle {
                openedParams += params
                return FakeBinaryPort(
                    viewerId = "v-bin-${ports.size + 1}",
                    routeKind = routeKind,
                ).also { ports += it }
            }
        }
        val controller = RemoteDesktopSessionController(
            host = host,
            scope = this,
            onRemoteCursorUpdate = {},
            onToast = {},
            confirmRdRelay = { false },
            remoteTransport = transport,
            mainExecutor = { it() },
            elapsedRealtimeMs = { 10_000L + testScheduler.currentTime },
            elapsedRealtimeNanos = { (10_000L + testScheduler.currentTime) * 1_000_000L },
            sound = null,
            decoderExecutor = InlineDecoderExecutor(),
        )
        try {
            block(BinaryHarness(controller, ports, openedParams))
        } finally {
            controller.closeAndRelease()
            host.stop()
            channel.stop()
        }
    }

    private class BinaryHarness(
        val controller: RemoteDesktopSessionController,
        val ports: List<FakeBinaryPort>,
        val openedParams: List<RemoteDesktopBinaryOpenParams>,
    )

    private class FakeBinaryPort(
        override val viewerId: String,
        override val routeKind: RemoteDesktopRouteKind?,
    ) : RemoteDesktopBinarySessionHandle {
        override val audioPath: RemoteDesktopAudioPath? = null
        override val clipPath: RemoteDesktopClipPath? = null
        private val channel = Channel<RemoteDesktopBinaryInbound>(Channel.UNLIMITED)
        private var closedFlag = false
        val sent = mutableListOf<RemoteDesktopViewerToHostControl>()

        override val isClosed: Boolean get() = closedFlag
        override val events: ReceiveChannel<RemoteDesktopBinaryInbound> get() = channel

        override fun send(message: RemoteDesktopViewerToHostControl) {
            if (!closedFlag) sent += message
        }

        override fun close() {
            if (closedFlag) return
            closedFlag = true
            channel.close()
        }

        fun emit(event: RemoteDesktopBinaryInbound) {
            channel.trySend(event)
        }
    }

    private class FakeLegacyChannel(
        private val viewerId: String,
    ) : HostChannel {
        private val eventFlow = MutableSharedFlow<HostEvent>(extraBufferCapacity = 16)
        override val events: Flow<HostEvent> get() = eventFlow

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "remoteDesktop.open" -> buildJsonObject {
                put("viewerId", viewerId)
                put("mode", "control")
                put("displays", JsonArray(emptyList()))
                put("activeDisplayIndex", 0)
                put("codec", "h264")
                put("hardwareEncoder", false)
                put("width", 0)
                put("height", 0)
            }
            else -> buildJsonObject { put("ok", true) }
        }

        fun push(event: HostEvent) {
            eventFlow.tryEmit(event)
        }
    }

    private class InlineDecoderExecutor : DecoderExecutor {
        override val isCurrentThread: Boolean get() = true
        override fun post(task: Runnable): Boolean {
            task.run()
            return true
        }
        override fun postAtFrontOfQueue(task: Runnable): Boolean {
            task.run()
            return true
        }
        override fun removeCallbacks(task: Runnable) = Unit
        override fun quitSafely() = Unit
    }
}
