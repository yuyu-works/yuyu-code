package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopFocusTest {
    internal class Page(c: RemoteDesktopSessionController) : LifecycleOwner {
        override val lifecycle = LifecycleRegistry.createUnsafe(this)
        val appLock = AppLockController(FakeAppLockPrefs())
        val observer = DesktopSoundLifecycle(lifecycle, appLock,
            { false }, c.clipboardAccess, c) {}

        init {
            lifecycle.addObserver(observer)
        }

        fun pause() {
            lifecycle.currentState = Lifecycle.State.STARTED
            observer.refresh()
        }

        fun resume() {
            lifecycle.currentState = Lifecycle.State.RESUMED
            observer.refresh()
        }
    }

    @Test
    fun aTransientPausePreservesThePendingOpenAndLiveP2pViewer() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val sessions = requireNotNull(h.transport).openedSessions
        try {
            page.pause()
            h.controller.start()
            runCurrent()
            assertTrue(sessions.isEmpty())
            page.resume()
            runCurrent()
            val viewer = sessions.single()
            page.pause()
            assertFalse(viewer.isClosed)
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            bringToLive(viewer, RemoteDesktopRouteKind.P2P)
            renderVideo(viewer)
            page.pause()
            assertFalse(h.controller.acceptsPointer)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            page.resume()
            runCurrent()
            assertTrue(h.controller.acceptsPointer)
            assertEquals(1, sessions.size)
            page.lifecycle.currentState = Lifecycle.State.CREATED
            assertTrue(viewer.isClosed)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun waitingForTheFirstPictureDoesNotSpendItsRequestsUnderAPermissionDialog() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        try {
            page.resume()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val stream = sessions.single()
            bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
            page.pause()
            advanceTimeBy(20_000)
            fun requests() = stream.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
            assertEquals(0, requests())
            page.resume()
            runCurrent()
            assertEquals(1, requests())
            assertEquals(1, sessions.size)
            renderVideo(stream)
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aWakeRetryDueUnderAnOverlayWaitsForResumeAndStopsOnBackground() = runTest {
        for (background in listOf(false, true)) {
            val h = createHarness(paused = true)
            val page = Page(h.controller)
            try {
                page.resume()
                runCurrent()
                val stream = requireNotNull(h.transport).openedSessions.single()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
                renderVideo(stream)
                notify(h, "display_asleep")
                sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, 3u, capturedUs = 0)
                fun requests() = stream.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                assertEquals(1, requests())
                page.pause()
                advanceTimeBy(3100)
                assertEquals(1, requests())
                if (background) page.lifecycle.currentState = Lifecycle.State.CREATED
                page.resume()
                runCurrent()
                assertEquals(if (background) 1 else 2, requests())
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aTemporaryOverlayKeepsImeCompositionAndReleasesHeldKeysWithoutTyping() = runTest {
        for (pause in listOf(false, true)) for (loseWindow in listOf(false, true)) {
            if (!loseWindow && !pause) continue
            val h = createHarness(paused = true)
            val c = h.controller
            val page = Page(c)
            try {
                page.resume()
                runCurrent()
                val viewer = requireNotNull(h.transport).openedSessions.single()
                bringToLive(viewer, RemoteDesktopRouteKind.P2P)
                renderVideo(viewer)
                val ime = DesktopIme(c.clipboardAccess)
                c.openKeyboard {}
                assertFalse(ime.dismissed(true))
                val composing = TextFieldValue("ni", TextRange(2), TextRange(0, 2))
                assertNull(ime.field.onTextFieldValueChange(composing).bytesToSend)
                val shift = RemoteDesktopInputEvent.Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
                c.sendInput(shift)
                if (loseWindow) c.clipboardAccess.onWindowFocusChanged(false)
                if (pause) page.pause()
                assertFalse(c.clipboardAccess.acceptsInput)
                assertTrue(c.uiState.value.canControl)
                assertFalse(ime.dismissed(false))
                for (edit in listOf(TextFieldValue("ni"), TextFieldValue(""))) {
                    val ignored = ime.field.onTextFieldValueChange(edit)
                    assertNull(ignored.bytesToSend)
                    assertEquals(composing, ignored.nextFieldValue)
                }
                c.screenInput.send(RemoteDesktopInputEvent.Text("blocked"))
                fun inputs() = viewer.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
                assertEquals(listOf(shift, shift.copy(action = RemoteDesktopKeyAction.UP)), inputs())
                if (pause) page.resume()
                if (loseWindow) c.clipboardAccess.onWindowFocusChanged(true)
                assertFalse(ime.dismissed(false))
                assertFalse(ime.dismissed(true))
                assertTrue(ime.field.hasActiveComposition)
                val committed = ime.field.onTextFieldValueChange(TextFieldValue("你"))
                val text = RemoteDesktopInputEvent.Text(requireNotNull(committed.bytesToSend))
                c.screenInput.send(text)
                assertEquals(RemoteDesktopInputEvent.Text("你"), inputs().last())
                assertTrue(ime.dismissed(false))
                page.lifecycle.currentState = Lifecycle.State.CREATED
                assertFalse(c.uiState.value.canControl)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun openingRpcCanFinishWhilePausedWithoutSendingAnotherOpen() = runTest {
        val answer = CompletableDeferred<Unit>()
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ ->
            answer.await()
            legacyOpen("rpc")
        }
        val h = createHarness(paused = true, useBinaryTransport = false, channel = channel)
        val page = Page(h.controller)
        try {
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            page.pause()
            answer.complete(Unit)
            runCurrent()
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            assertEquals("rpc", h.controller.uiState.value.viewerId)
            assertEquals(0, channel.count("remoteDesktop.close"))
        } finally {
            answer.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun aMissedFirstDialChecksTheCurrentConnectionOnResumeAndOpensOnce() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val transport = requireNotNull(h.transport)
        val sessions = transport.openedSessions
        try {
            page.resume()
            runCurrent()
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            sessions.single().emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            page.pause()
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 2
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 3
            runCurrent()
            page.observer.refresh()
            transport.sessions.value = 4
            runCurrent()
            assertEquals(2, sessions.size)
            bringToLive(sessions.last(), RemoteDesktopRouteKind.DIRECT)
            renderVideo(sessions.last())
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }
}
