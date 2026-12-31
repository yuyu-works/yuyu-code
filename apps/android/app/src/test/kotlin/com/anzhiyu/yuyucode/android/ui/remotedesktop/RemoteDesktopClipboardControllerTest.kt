package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardPart
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopClipboardControllerTest {
    private class Phone : RemoteDesktopPhoneClipboard {
        var reads = 0
        var writes = 0
        var imageOnly = false
        override var stamp = 1L
        override fun pasteStamp(images: Boolean): Long? = stamp.takeIf { images || !imageOnly }
        override fun read() = RemoteDesktopPhoneClipboard.Held("words", false).also { reads++ }
        override fun write(text: String): Boolean {
            writes++
            return true
        }
    }

    @Test
    fun panelAndPhysicalPasteShareOneDecisionOnAnOlderHost() = runTest {
        val phone = Phone()
        val h = createHarness(phoneClipboard = phone)
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId).copy(clipboard = true)
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready)
            renderVideo(session)
            assertTrue(controller.pasteFromPhone())
            for (mac in listOf(true, false)) {
                val key = RemoteKey("KeyV", externalKeyModifiers(!mac, false, false, mac, mac))
                assertFalse(controller.pasteShortcut(key, mac))
                phone.stamp++
                assertFalse(controller.pasteShortcut(key.copy(modifiers = key.modifiers + RemoteDesktopModifier.SHIFT), mac))
                assertTrue(controller.pasteShortcut(key, mac))
                assertFalse(controller.pasteFromPhone())
            }
            assertEquals(3, phone.reads)
            assertEquals(3, session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Clipboard>().size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun lockedTextStillUsesDirectTypingWithoutClipboardSharing() = runTest {
        val h = createHarness(phoneClipboard = Phone())
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId).copy(clipboard = true)
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready)
            renderVideo(session)
            notify(h, "screen_locked")
            assertTrue(h.controller.pasteFromPhone())
            assertTrue(session.sentMessages.none { it is RemoteDesktopViewerToHostControl.Clipboard })
            val input = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().single()
            assertEquals(RemoteDesktopInputEvent.Text("words"), input.event)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun bothDirectionsUseTheLiveViewerAndItsControlAndLifecycle() = runTest {
        for (reason in listOf("view", "other", "disabled", "lock", "pause", "closed", "display")) {
            val phone = Phone().apply { imageOnly = reason == "lock" }
            val h = createHarness(phoneClipboard = phone)
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val session = requireNotNull(h.transport).openedSessions.single()
                val ready = sampleSessionReady(session.viewerId, capabilities = listOf("clipboard.image")).copy(clipboard = true)
                bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready)
                renderVideo(session)
                fun control(message: RemoteDesktopHostToViewerControl) {
                    session.emit(RemoteDesktopBinaryInbound.Control(message))
                }
                when (reason) {
                    "view" -> control(RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.VIEW, null))
                    "other" -> control(ready.copy(activeController = RemoteDesktopControllerInfo("other", "device", "name")))
                    "disabled" -> control(ready.copy(clipboard = false))
                    "lock" -> notify(h, "screen_locked")
                    "pause" -> controller.setLifecyclePaused(true)
                    "closed" -> session.close()
                    "display" -> controller.selectDisplay(1)
                }
                control(RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "late")))
                runCurrent()
                assertFalse(controller.pasteFromPhone(), reason)
                assertEquals(0, phone.reads, reason)
                assertEquals(0, phone.writes, reason)
            } finally {
                h.tearDown()
            }
        }
    }
}
