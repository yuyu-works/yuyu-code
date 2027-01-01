package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.graphics.Bitmap
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalView
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopPictureSurfaceTest {
    private fun FakeBinarySession.sendStill(seq: UInt) {
        val bytes = ByteArrayOutputStream()
        assertTrue(Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, bytes))
        emit(RemoteDesktopBinaryInbound.Video(RemoteDesktopVideoPacket(
            kind = RemoteDesktopFrameKind.JPEG, displayIndex = 0, cursorIncluded = false,
            hardwareEncoded = false, seq = seq, timestampUs = 0uL,
            width = 16, height = 16, payload = bytes.toByteArray(),
        )))
    }

    @Test
    fun anOlderVideoCallbackCannotUncoverTheSurfaceAfterANewerStill() = runTest {
        lateinit var codec: RemoteDesktopVideoDecoderTest.FakeCodecInstance
        val h = createHarness(codecFactory = VideoCodecFactory { _, config ->
            RemoteDesktopVideoDecoderTest.FakeCodecInstance(config).also { codec = it }
        })
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            renderVideo(session)
            val state = h.controller.uiState
            assertTrue(state.value.hasCurrentPicture)
            codec.deferRendering = true
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u)
            val earlierDraw = codec.rendered
            session.sendStill(4u)
            runCurrent()
            val still = requireNotNull(state.value.fallbackBitmap)
            earlierDraw()
            assertSame(still, state.value.fallbackBitmap)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 5u)
            assertSame(still, state.value.fallbackBitmap)
            codec.rendered()
            assertNull(state.value.fallbackBitmap)
            assertTrue(state.value.hasCurrentPicture)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun videoMountsItsSurfaceUnderTheLastStillAndItsFirstPictureTakesTheStillAway() = runTest {
        val h = createHarness(attachSurface = false)
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId)
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready.copy(codec = RemoteDesktopCodec.JPEG))
            session.sendStill(1u)
            runCurrent()
            val state = h.controller.uiState
            val still = requireNotNull(state.value.fallbackBitmap)
            val shown = mutableStateOf(state.value)
            var root: View? = null
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val view = LocalView.current
                SideEffect { root = view.rootView }
                RemoteDesktopPicture(
                    session = shown.value,
                    controller = h.controller,
                    hostName = "Studio",
                    videoRect = VideoCanvasRect(left = 0f, top = 0f, width = 400f, height = 225f),
                    viewport = { TrackpadViewportState() },
                    showsPointer = false,
                )
            }) {
                fun surfaces(): Int {
                    shown.value = state.value
                    settle()
                    return (root as ViewGroup).descendants.filterIsInstance<SurfaceView>().count()
                }
                assertEquals(0, surfaces())

                // The same display goes on as video, whose first frames arrive before the surface does.
                session.emit(RemoteDesktopBinaryInbound.Control(ready))
                sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 2u)
                sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
                assertEquals(still, state.value.fallbackBitmap)
                assertEquals(1, surfaces())
                fun requests() =
                    session.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                val before = requests()
                h.controller.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 400, 225)
                runCurrent()
                assertEquals(before + 1, requests())
                assertNotNull(state.value.fallbackBitmap)

                sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u)
                assertNull(state.value.fallbackBitmap)
                assertTrue(state.value.hasCurrentPicture)
                assertEquals(1, surfaces())
            }
        } finally {
            h.tearDown()
        }
    }
}
