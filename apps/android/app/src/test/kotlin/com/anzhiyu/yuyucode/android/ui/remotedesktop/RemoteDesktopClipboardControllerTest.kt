package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardPart
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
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
        var lastWritten: String? = null
        var imageOnly = false
        override var stamp = 1L
        override fun read(images: Boolean, physical: Boolean) =
            if (images || !imageOnly) RemoteDesktopPhoneClipboard.Held(stamp, "words", false).also { reads++ } else null
        override fun write(text: String): Boolean {
            writes++
            stamp++
            lastWritten = text
            return true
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
            assertFalse(h.controller.pasteFromPhone())
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            assertTrue(h.controller.pasteFromPhone())
            assertTrue(session.sentMessages.none { it is RemoteDesktopViewerToHostControl.Clipboard })
            val input = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().single()
            assertEquals(RemoteDesktopInputEvent.Text("words"), input.event)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aReplacementViewerOnlyHonorsItsOwnClipboardLock() = runTest {
        for (lockedFirst in listOf(false, true)) {
            val phone = Phone()
            val h = createHarness(phoneClipboard = phone)
            try {
                h.controller.start()
                runCurrent()
                val session = requireNotNull(h.transport).openedSessions.single()
                fun control(message: RemoteDesktopHostToViewerControl) {
                    session.emit(RemoteDesktopBinaryInbound.Control(message, session.viewerId))
                }
                fun ready() = sampleSessionReady(session.viewerId).copy(clipboard = true)
                control(ready())
                control(RemoteDesktopHostToViewerControl.Notice("screen_locked", "", 90L))
                runCurrent()
                assertTrue(h.controller.uiState.value.hostWait.locked)

                // The first route lost video before opening. The next one shares the same dial.
                session.viewerId = "second"
                if (lockedFirst) control(RemoteDesktopHostToViewerControl.Notice("screen_locked", "", 0L))
                bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready())
                renderVideo(session)
                assertTrue(h.controller.uiState.value.canControl)
                if (lockedFirst) {
                    control(RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "locked")))
                    runCurrent()
                    assertEquals(0, phone.writes)
                    control(RemoteDesktopHostToViewerControl.Notice("screen_unlocked", ""))
                }
                control(RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(2, 0, 1, "second copy")))
                runCurrent()
                assertEquals(1, phone.writes)
                assertEquals("second copy", phone.lastWritten)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aStatusNamingTheNewViewerBeforeItIsReadyKeepsWhatIsOlderHere() = runTest {
        val h = createHarness(phoneClipboard = Phone())
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            fun live(session: FakeBinarySession) {
                val ready = sampleSessionReady(session.viewerId).copy(clipboard = true)
                bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready)
                renderVideo(session)
            }
            val first = sessions.single()
            live(first)
            first.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "words")),
            ))
            first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            assertEquals(2, sessions.size)
            val next = sessions.last()
            h.channel.emit(jsonObj(
                "type" to "remoteDesktop.status",
                "status" to jsonObj("activeController" to jsonObj("viewerId" to next.viewerId)),
            ))
            runCurrent()
            live(next)
            assertFalse(h.controller.pasteFromPhone(physical = true))
            assertTrue(h.controller.pasteFromPhone())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun anotherDeviceStillInControlWhenTheNewViewerIsReadyForgetsWhatIsOlderHere() = runTest {
        // An older host may leave out the mode.
        for (mode in listOf(RemoteDesktopMode.VIEW, null)) {
            val h = createHarness(phoneClipboard = Phone())
            try {
                h.controller.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val first = sessions.single()
                fun ready(session: FakeBinarySession) = sampleSessionReady(session.viewerId).copy(clipboard = true)
                bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = ready(first))
                renderVideo(first)
                first.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "words")),
                ))
                first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                assertEquals(2, sessions.size)
                val next = sessions.last()
                h.channel.emit(jsonObj(
                    "type" to "remoteDesktop.status",
                    "status" to jsonObj("activeController" to jsonObj("viewerId" to "other")),
                ))
                runCurrent()
                val taken = ready(next).copy(mode = mode, activeController = RemoteDesktopControllerInfo("other", "device", "name"))
                bringToLive(next, RemoteDesktopRouteKind.DIRECT, ready = taken)
                renderVideo(next)
                assertEquals("other", h.controller.uiState.value.activeController?.viewerId)
                next.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.ModeChanged(next.viewerId, RemoteDesktopMode.CONTROL, null),
                ))
                runCurrent()
                assertTrue(h.controller.uiState.value.canControl)
                assertTrue(h.controller.pasteFromPhone(physical = true))
                assertEquals(1, next.sentMessages.count { it is RemoteDesktopViewerToHostControl.Clipboard })
            } finally {
                h.tearDown()
            }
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
                val ready = sampleSessionReady(session.viewerId, capabilities = listOf("clipboard.image")).withSideDisplay().copy(clipboard = true)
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
