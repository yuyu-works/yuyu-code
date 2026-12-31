package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.graphics.Bitmap
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopJpegPictureTest {
    @Test
    fun jpegCarriesItsOwnCursorFlagToTheMainThread() = runTest {
        val posted = mutableListOf<() -> Unit>()
        val h = createHarness(mainExecutor = { posted.add(it) })
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId).copy(codec = RemoteDesktopCodec.JPEG)
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready)
            val bytes = ByteArrayOutputStream()
            val image = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888)
            assertTrue(image.compress(Bitmap.CompressFormat.JPEG, 90, bytes))
            val state = h.controller.uiState
            for ((index, included) in listOf(false, true, false).withIndex()) {
                val before = state.value
                session.emit(RemoteDesktopBinaryInbound.Video(RemoteDesktopVideoPacket(
                    kind = RemoteDesktopFrameKind.JPEG, displayIndex = 0, cursorIncluded = included,
                    hardwareEncoded = false, seq = index.toUInt() + 1u, timestampUs = 0uL,
                    width = 16, height = 16, payload = bytes.toByteArray(),
                )))
                runCurrent()
                assertEquals(before.cursorIncluded, state.value.cursorIncluded)
                assertEquals(before.fallbackBitmap, state.value.fallbackBitmap)
                posted.toList().forEach { it() }
                posted.clear()
                assertNotNull(state.value.fallbackBitmap)
                assertTrue(state.value.canControl)
                assertEquals(included, state.value.cursorIncluded)
            }
            assertFalse(state.value.cursorIncluded)
        } finally {
            h.tearDown()
        }
    }
}
