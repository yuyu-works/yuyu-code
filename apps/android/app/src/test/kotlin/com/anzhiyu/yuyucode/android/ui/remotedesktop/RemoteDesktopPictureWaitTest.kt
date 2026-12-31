package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopPictureWaitTest {
    private fun TestScope.live(check: (ControllerHarness, FakeBinarySession) -> Unit) {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            check(h, session)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun captureFailureCoversThePreviousPictureUntilReadyOrANewFrame() = runTest {
        for (ready in listOf(false, true)) live { h, session ->
            val c = h.controller
            val state = c.uiState
            renderVideo(session)
            c.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN))
            notify(h, "capture_failed")
            notify(h, "display_waiting")
            notify(h, "future_code")
            assertEquals("capture_failed", state.value.pictureNotice)
            assertEquals(localizedNoticeMessage("capture_failed", "Studio"), state.value.noticeMessage)
            assertTrue(state.value.showPictureCard)
            assertTrue(state.value.showPictureRetry)
            assertTrue(state.value.coverPicture)
            assertFalse(state.value.canControl)
            c.sendInput(RemoteDesktopInputEvent.Text("blocked"))
            val sent = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
            assertEquals(
                listOf(RemoteDesktopKeyAction.DOWN, RemoteDesktopKeyAction.UP),
                sent.map { (it.event as RemoteDesktopInputEvent.Key).action },
            )
            if (ready) {
                notify(h, "display_ready")
                assertNull(state.value.noticeMessage)
                assertNull(state.value.pictureNotice)
                assertFalse(state.value.canControl)
                assertTrue(c.isFirstFrameWatchdogActive)
            }
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u)
            assertTrue(state.value.canControl)
            assertFalse(state.value.coverPicture)
            assertFalse(state.value.showPictureCard)
            assertFalse(state.value.showPictureRetry)
            assertNull(state.value.pictureNotice)
            assertNull(state.value.noticeCode)
        }
    }

    @Test
    fun captureFailureSuspendsFirstPictureTimeoutAndKeepsRetryAvailable() = runTest {
        live { h, session ->
            val c = h.controller
            advanceTimeBy(10_000)
            notify(h, "capture_failed")
            advanceTimeBy(16_000)
            runCurrent()
            assertTrue(c.uiState.value.showPictureRetry)
            assertEquals("capture_failed", c.uiState.value.pictureNotice)
            assertFalse(c.isFirstFrameWatchdogActive)
            assertFalse(session.isClosed)
            c.reconnect()
            runCurrent()
            assertEquals(2, requireNotNull(h.transport).openedSessions.size)
            assertNull(c.uiState.value.pictureNotice)
        }
    }

    @Test
    fun lockSleepAndWakeKeepOldPixelsCoveredUntilTheLockPicture() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            renderVideo(session)
            notify(h, "screen_locked")
            assertEquals(1, session.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe })
            assertTrue(state.value.coverPicture)
            assertFalse(state.value.showPictureCard)
            notify(h, "display_asleep")
            assertTrue(state.value.coverPicture)
            assertTrue(state.value.showPictureCard)
            assertTrue(state.value.canWake(false))
            assertTrue(state.value.hostWait.locked)
            h.controller.wakeDisplay(false)
            notify(h, "screen_locked")
            assertFalse(state.value.canWake(false))
            assertEquals("display_asleep", state.value.pictureNotice)
            assertTrue(state.value.coverPicture)
            assertEquals("screen_locked", state.value.noticeCode)
            assertTrue(state.value.showPictureCard)
            assertFalse(state.value.showPictureRetry)
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 3u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u, capturedUs = 2L)
            assertTrue(state.value.coverPicture)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 5u)
            assertFalse(state.value.coverPicture)
            assertNull(state.value.noticeCode)
            assertTrue(state.value.hostWait.locked)
            notify(h, "screen_unlocked")
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 6u)
            assertFalse(state.value.hostWait.active)
            assertNull(state.value.noticeMessage)
            assertNull(state.value.pictureNotice)
            assertTrue(state.value.canControl)
        }
    }

    @Test
    fun aFailedWakeOffersRetryBesideWakeUntilTheDisplayRecovers() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            notify(h, "display_asleep")
            notify(h, "screen_locked")
            assertTrue(state.value.canWake(false))
            assertFalse(state.value.showPictureRetry)
            h.controller.wakeDisplay(false)
            advanceTimeBy(4_999)
            notify(h, "screen_locked")
            assertFalse(state.value.canWake(false))
            assertFalse(state.value.showPictureRetry)
            advanceTimeBy(1)
            runCurrent()
            assertTrue(state.value.canWake(false))
            assertTrue(state.value.showPictureRetry)
            assertEquals("display_asleep", state.value.pictureNotice)
            renderVideo(session)
            assertFalse(state.value.canWake(false))
            assertFalse(state.value.showPictureCard)
            notify(h, "display_asleep")
            assertFalse(state.value.showPictureRetry)
        }
    }

    @Test
    fun anOldWakeDeadlineDoesNotOfferRetryDuringAnotherSleep() = runTest {
        live { h, _ ->
            val state = h.controller.uiState
            notify(h, "display_asleep")
            h.controller.wakeDisplay(false)
            advanceTimeBy(4_000)
            notify(h, "display_ready")
            notify(h, "display_asleep")
            advanceTimeBy(1_000)
            runCurrent()
            assertTrue(state.value.canWake(false))
            assertFalse(state.value.showPictureRetry)
        }
    }

    @Test
    fun permissionErrorsUseTheSameGuidanceAtOpenAndDuringViewing() = runTest {
        for (binary in listOf(false, true)) {
            val error = HostRpcException("forbidden", "raw host text", reason = "rd_permissions_missing")
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> throw error }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                h.transport?.openedSessions?.single()?.emit(RemoteDesktopBinaryInbound.Error(error))
                runCurrent()
                val failed = h.controller.uiState.value.phase as RemoteDesktopSessionUiState.Phase.Failed
                assertEquals(RemoteDesktopFailure.PermissionsMissing, failed.failure)
                assertEquals(localizedNoticeMessage("permission_lost", "Studio"), failed.message)
            } finally {
                h.tearDown()
            }
        }
        for (pictureFirst in listOf(true, false)) live { h, session ->
            val state = h.controller.uiState
            val message = localizedNoticeMessage("permission_lost", "Studio")
            if (pictureFirst) renderVideo(session)
            notify(h, "permission_lost")
            if (pictureFirst) {
                assertEquals(message, state.value.bannerMessage)
                assertFalse(state.value.showPictureCard)
            } else {
                assertNull(state.value.bannerMessage)
                assertTrue(state.value.showPictureRetry)
                assertEquals("permission_lost", state.value.pictureNotice)
                renderVideo(session)
            }
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u)
            assertFalse(state.value.showPictureCard)
            assertFalse(state.value.showPictureRetry)
            assertEquals(message, state.value.bannerMessage)
            h.controller.dismissNotice()
            assertNull(state.value.bannerMessage)
            assertNull(state.value.noticeCode)
        }
    }
}
