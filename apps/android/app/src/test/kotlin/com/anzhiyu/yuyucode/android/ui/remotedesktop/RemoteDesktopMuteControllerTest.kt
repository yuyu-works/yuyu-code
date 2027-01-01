package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMuteState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopMuteControllerTest {
    private val bothCaps = listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY, REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY)

    private fun FakeBinarySession.muteRequests(): List<Boolean> =
        sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.AudioMute>().map { it.on }

    private fun FakeBinarySession.reportMute(
        state: RemoteDesktopMuteState,
        requested: Boolean,
        denied: Boolean = false,
    ) {
        emit(
            RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.AudioMuteState(state, requested, denied),
            ),
        )
    }

    @Test
    fun `mute remote preference is opt in per computer and independent from sound`() {
        val saved = hashMapOf<String, Any?>()
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = false)
        assertFalse(prefs.muteRemote("office"))
        assertFalse(prefs.sound("office"))

        prefs.setMuteRemote("office", true)
        val reopened = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = true)
        assertTrue(reopened.muteRemote("office"))
        assertFalse(reopened.muteRemote("home"))
        assertFalse(reopened.sound("office"))

        reopened.setMuteRemote("home", true)
        reopened.setMuteRemote("office", false)
        assertFalse(prefs.muteRemote("office"))
        assertTrue(prefs.muteRemote("home"))
    }

    @Test
    fun `old computer keeps mute remote hidden and never sends mute`() = runTest {
        val saved = hashMapOf<String, Any?>("mute-remote-office" to true)
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = false)
        val listening = MutableStateFlow(true)
        val h = createHarness(
            muteChoice = DesktopMuteChoice({ prefs.muteRemote("office") }, { prefs.setMuteRemote("office", it) }, listening),
        )
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(
                session,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId, capabilities = listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY)),
            )
            renderVideo(session)
            runCurrent()

            assertNull(h.controller.uiState.value.muteRemote)
            h.controller.toggleMuteRemote()
            runCurrent()
            assertTrue(session.muteRequests().isEmpty())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `controller wires tap dedup persistence view only quality change and full reconnect`() = runTest {
        val saved = hashMapOf<String, Any?>()
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = false)
        val listening = MutableStateFlow(false)
        val phoneClipboard = object : RemoteDesktopPhoneClipboard {
            override val stamp: Long = 1L
            override fun read(images: Boolean, physical: Boolean) =
                RemoteDesktopPhoneClipboard.Held(stamp, "clipboard-text", false)
            override fun write(text: String): Boolean = true
        }
        val h = createHarness(
            phoneClipboard = phoneClipboard,
            muteChoice = DesktopMuteChoice({ prefs.muteRemote("office") }, { prefs.setMuteRemote("office", it) }, listening),
        )
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(
                first,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(first.viewerId, capabilities = bothCaps).withSideDisplay().copy(clipboard = true),
            )
            renderVideo(first)
            runCurrent()
            assertNull(h.controller.uiState.value.muteRemote)

            // Opening sound shows the toggle unlit.
            listening.value = true
            runCurrent()
            assertEquals(false, h.controller.uiState.value.muteRemote)

            // Tapping sends on=true once; rapid taps before reply do not resend.
            h.controller.toggleMuteRemote()
            h.controller.toggleMuteRemote()
            runCurrent()
            assertEquals(listOf(true), first.muteRequests())
            assertEquals(false, h.controller.uiState.value.muteRemote)

            // Reply lights it up and persists the per-host choice.
            first.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)
            assertTrue(prefs.muteRemote("office"))

            // Quality change and display switch on the same viewer do not resend mute.
            h.controller.setQuality(RemoteDesktopQuality.CRISP)
            h.controller.selectDisplay(1)
            renderVideo(first, display = 1)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)
            assertEquals(listOf(true), first.muteRequests())

            // Input, video, and clipboard sharing remain unaffected while muted.
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            h.controller.sendInput(RemoteDesktopInputEvent.Text("hello"))
            assertTrue(h.controller.pasteFromPhone())
            runCurrent()
            assertTrue(first.sentMessages.any { it is RemoteDesktopViewerToHostControl.Input })
            assertTrue(first.sentMessages.any { it is RemoteDesktopViewerToHostControl.Clipboard })

            // Local view-only hides the toggle; leaving view-only auto-sends once.
            h.controller.clipboardAccess.setLocalViewOnly(true)
            runCurrent()
            assertNull(h.controller.uiState.value.muteRemote)
            h.controller.clipboardAccess.setLocalViewOnly(false)
            runCurrent()
            assertEquals(listOf(true, true), first.muteRequests())
            first.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)

            // Server mode VIEW hides the toggle; regaining CONTROL auto-sends once.
            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.ModeChanged(first.viewerId, RemoteDesktopMode.VIEW, null),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.muteRemote)
            first.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.ModeChanged(first.viewerId, RemoteDesktopMode.CONTROL, null),
                ),
            )
            runCurrent()
            assertEquals(listOf(true, true, true), first.muteRequests())
            first.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)

            // Full reconnect hides during reconnect, then auto-sends once after the new viewer renders.
            first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            listening.value = false
            runCurrent()
            assertNull(h.controller.uiState.value.muteRemote)

            val second = sessions.last()
            assertTrue(second !== first)
            bringToLive(
                second,
                RemoteDesktopRouteKind.P2P,
                ready = sampleSessionReady(second.viewerId, capabilities = bothCaps),
            )
            listening.value = true
            runCurrent()
            // Still reconnecting until the first picture renders on the new viewer.
            assertNull(h.controller.uiState.value.muteRemote)
            assertTrue(second.muteRequests().isEmpty())

            renderVideo(second)
            runCurrent()
            assertEquals(listOf(true), second.muteRequests())
            assertEquals(false, h.controller.uiState.value.muteRemote)
            second.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `controller toasts once for local unsupported and denied with expected persistence`() = runTest {
        val saved = hashMapOf<String, Any?>("mute-remote-office" to true)
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = false)
        val listening = MutableStateFlow(true)
        val toasts = mutableListOf<String>()
        val h = createHarness(
            onToast = { toasts.add(it) },
            muteChoice = DesktopMuteChoice({ prefs.muteRemote("office") }, { prefs.setMuteRemote("office", it) }, listening),
        )
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(
                first,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(first.viewerId, capabilities = bothCaps),
            )
            renderVideo(first)
            runCurrent()
            assertEquals(listOf(true), first.muteRequests())

            // Denied: one toast, preference stays true.
            first.reportMute(RemoteDesktopMuteState.OFF, requested = false, denied = true)
            runCurrent()
            assertEquals(listOf(YuyuStrings.t("Take control to mute that computer.")), toasts)
            assertTrue(prefs.muteRemote("office"))

            // Manual tap succeeds, then local turns it off, toasts once, and clears saved preference.
            h.controller.toggleMuteRemote()
            runCurrent()
            first.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)

            first.reportMute(RemoteDesktopMuteState.LOCAL, requested = false)
            first.reportMute(RemoteDesktopMuteState.LOCAL, requested = false)
            runCurrent()
            assertEquals(false, h.controller.uiState.value.muteRemote)
            assertFalse(prefs.muteRemote("office"))
            assertEquals(
                listOf(
                    YuyuStrings.t("Take control to mute that computer."),
                    YuyuStrings.t("Someone there changed the sound, so it's no longer muted."),
                ),
                toasts,
            )

            // Re-enable: host first replies LOCAL,true then ON,true -> lights up, saves preference, no extra toast.
            h.controller.toggleMuteRemote()
            runCurrent()
            first.reportMute(RemoteDesktopMuteState.LOCAL, requested = true)
            first.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, h.controller.uiState.value.muteRemote)
            assertTrue(prefs.muteRemote("office"))

            first.reportMute(RemoteDesktopMuteState.UNSUPPORTED, requested = false)
            first.reportMute(RemoteDesktopMuteState.UNSUPPORTED, requested = false)
            runCurrent()
            assertNull(h.controller.uiState.value.muteRemote)
            assertTrue(prefs.muteRemote("office"))
            assertEquals(
                listOf(
                    YuyuStrings.t("Take control to mute that computer."),
                    YuyuStrings.t("Someone there changed the sound, so it's no longer muted."),
                    YuyuStrings.t("That computer can't be muted on its own."),
                ),
                toasts,
            )
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `panel tile row accommodates mute remote across narrow landscape and max font scale`() {
        val widths = listOf(280f, 320f, 330f, 360f, 393f, 480f)
        val scales = listOf(1f, 1.15f, RemoteDesktopMetrics.MAX_FONT_SCALE)
        for (panelWidth in widths) {
            for (scale in scales) {
                for (count in 7..10) {
                    val width = panelTileWidth(panelWidth, count = count, fontScale = scale)
                    assertTrue(width >= 76f) { "Tile width $width too narrow for $count tiles in $panelWidth at $scale" }
                    val shown = (panelWidth - RemoteDesktopMetrics.PANEL_PADDING) %
                        (width + RemoteDesktopMetrics.PANEL_TILE_GAP) / width
                    assertTrue(shown in 0.3f..0.7f) {
                        "Peeking fraction $shown out of range for $count tiles in $panelWidth at $scale"
                    }
                }
            }
        }
    }

    @Test
    fun `closeAndRelease cancels mute collectors and ignores later listening and view only changes`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val saved = hashMapOf<String, Any?>("mute-remote-office" to true)
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), tablet = false)
        val listening = MutableStateFlow(true)
        val toasts = mutableListOf<String>()
        val transport = FakeRemoteTransport()
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x22 }),
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = dispatcher,
        )
        val controller = RemoteDesktopSessionController(
            host = host,
            scope = this,
            onRemoteCursorUpdate = {},
            onToast = { toasts.add(it) },
            remoteTransport = transport,
            mainExecutor = { it() },
            elapsedRealtimeMs = { testScheduler.currentTime },
            elapsedRealtimeNanos = { testScheduler.currentTime * 1_000_000L },
            decoderExecutor = InlineDecoderExecutor(),
            codecFactory = VideoCodecFactory { _, config ->
                RemoteDesktopVideoDecoderTest.FakeCodecInstance(config, inputCapacity = 1024)
            },
            muteChoice = DesktopMuteChoice({ prefs.muteRemote("office") }, { prefs.setMuteRemote("office", it) }, listening),
        )
        try {
            controller.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
            controller.start()
            runCurrent()
            val session = transport.openedSessions.single()
            bringToLive(
                session,
                RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId, capabilities = bothCaps),
            )
            renderVideo(session)
            runCurrent()
            assertEquals(listOf(true), session.muteRequests())
            session.reportMute(RemoteDesktopMuteState.ON, requested = true)
            runCurrent()
            assertEquals(true, controller.uiState.value.muteRemote)

            controller.closeAndRelease()
            runCurrent()
            assertNull(controller.uiState.value.muteRemote)

            val sentBefore = session.muteRequests().size
            val stateAfterClose = controller.uiState.value
            listening.value = false
            listening.value = true
            controller.clipboardAccess.setLocalViewOnly(true)
            controller.clipboardAccess.setLocalViewOnly(false)
            controller.toggleMuteRemote()
            runCurrent()

            assertEquals(sentBefore, session.muteRequests().size)
            assertEquals(stateAfterClose, controller.uiState.value)
            assertTrue(toasts.isEmpty())
        } finally {
            controller.closeAndRelease()
            host.stop()
        }
    }
}
