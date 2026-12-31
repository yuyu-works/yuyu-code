package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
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
    private fun TestScope.live(
        mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
        sideDisplay: Boolean = false,
        check: (ControllerHarness, FakeBinarySession) -> Unit,
    ) {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val ready = sampleSessionReady(session.viewerId, mode)
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = if (sideDisplay) ready.withSideDisplay() else ready)
            check(h, session)
        } finally {
            h.tearDown()
        }
    }

    private fun FakeBinarySession.requests() =
        sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }

    @Test
    fun wakingToASequencedLockRequestsItsPictureAndUnlockGetsAFreshDeadline() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            notify(h, "display_asleep")
            notify(h, "screen_locked", afterSeq = 7L)
            notify(h, "display_asleep")
            assertTrue(state.value.canWake(false))
            h.controller.wakeDisplay(false)
            val before = session.requests()
            notify(h, "screen_locked", afterSeq = 9L)
            assertNull(state.value.pictureNotice)
            assertFalse(state.value.showPictureCard)
            assertTrue(state.value.waitingForLockPicture)
            assertEquals(YuyuStrings.tf("%@ is locked", "Studio"), state.value.bannerMessage)
            assertEquals(before + 1, session.requests())

            advanceTimeBy(10_000)
            val locked = session.requests()
            assertEquals(before + 3, locked)
            notify(h, "screen_unlocked")
            assertFalse(state.value.hostWait.active)
            assertNull(state.value.bannerMessage)
            assertTrue(state.value.showPictureRetry)
            assertEquals(locked + 1, session.requests())
            for ((gap, count) in listOf(1_500L to 2, 2_500L to 3)) {
                advanceTimeBy(gap)
                assertEquals(locked + count - 1, session.requests())
                runCurrent()
                assertEquals(locked + count, session.requests())
                assertTrue(state.value.showPictureRetry)
            }
            advanceTimeBy(11_000)
            assertTrue(state.value.showPictureRetry)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout), state.value.phase)
        }
    }

    @Test
    fun onlyAHostThatCanShowTheLockScreenExplainsTheCoverUntilItsFirstFreshPicture() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            notify(h, "screen_locked")
            assertTrue(state.value.coverPicture)
            assertNull(state.value.lockPictureHint)
            notify(h, "screen_locked", afterSeq = 0L)
            assertEquals(YuyuStrings.t("Waiting for the lock screen…"), state.value.lockPictureHint)
            notify(h, "display_asleep")
            assertNull(state.value.lockPictureHint)
            assertTrue(state.value.showPictureCard)
            notify(h, "display_ready")
            assertEquals(YuyuStrings.t("Waiting for the lock screen…"), state.value.lockPictureHint)
            assertTrue(state.value.showPictureRetry)
            notify(h, "screen_locked", afterSeq = 2L)
            renderVideo(session)
            assertEquals(YuyuStrings.t("Waiting for the lock screen…"), state.value.lockPictureHint)
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 3u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u)
            assertFalse(state.value.coverPicture)
            assertNull(state.value.lockPictureHint)
            notify(h, "screen_locked", afterSeq = 4L)
            assertEquals(YuyuStrings.t("Waiting for the lock screen…"), state.value.lockPictureHint)
            notify(h, "screen_unlocked")
            assertNull(state.value.lockPictureHint)
            assertTrue(state.value.showPictureRetry)
        }
    }

    @Test
    fun aLockImmediatelyFollowedBySleepKeepsTheOriginalWakeDeadline() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            notify(h, "display_asleep")
            h.controller.wakeDisplay(false)
            advanceTimeBy(2_000)
            notify(h, "screen_locked", afterSeq = 0L)
            assertTrue(state.value.waitingForLockPicture)
            notify(h, "display_asleep")
            assertFalse(h.controller.isFirstFrameWatchdogActive)
            assertFalse(state.value.canWake(false))
            advanceTimeBy(2_999)
            runCurrent()
            h.controller.wakeDisplay(false)
            assertEquals(1, session.sentMessages.count { it is RemoteDesktopViewerToHostControl.Input })
            assertFalse(state.value.showPictureRetry)
            advanceTimeBy(1)
            runCurrent()
            assertTrue(state.value.canWake(false))
            assertTrue(state.value.showPictureRetry)
        }
    }

    @Test
    fun anOldHostUnlockLetsAViewerRetryEvenWhenSleepWasTheLastBanner() = runTest {
        for (sleepLast in listOf(false, true)) live(mode = RemoteDesktopMode.VIEW) { h, session ->
            val state = h.controller.uiState
            if (!sleepLast) notify(h, "display_asleep")
            notify(h, "screen_locked")
            assertEquals(
                YuyuStrings.tf("%@ is locked. Unlock it at the computer itself.", "Studio"),
                state.value.bannerMessage,
            )
            if (sleepLast) notify(h, "display_asleep")
            assertEquals("display_asleep", state.value.pictureNotice)
            assertFalse(state.value.canWake(false))
            assertFalse(state.value.showPictureRetry)
            val before = session.requests()
            notify(h, "screen_unlocked")
            assertNull(state.value.pictureNotice)
            assertNull(state.value.bannerMessage)
            assertTrue(state.value.showPictureRetry)
            assertEquals(before + 1, session.requests())
        }
    }

    @Test
    fun switchingDisplaysDropsThePreviousPermissionWarningAndTimesOutNormally() = runTest {
        live(sideDisplay = true) { h, session ->
            val state = h.controller.uiState
            renderVideo(session)
            notify(h, "permission_lost")
            assertEquals("permission_lost", state.value.noticeCode)
            val before = session.requests()
            h.controller.selectDisplay(1)
            assertEquals(1, state.value.activeDisplayIndex)
            assertNull(state.value.noticeCode)
            assertNull(state.value.noticeMessage)
            assertNull(state.value.pictureNotice)
            assertTrue(state.value.needsFirstFrame)
            advanceTimeBy(4_000)
            runCurrent()
            assertEquals(before + 2, session.requests())
            advanceTimeBy(11_000)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout), state.value.phase)
        }
    }

    @Test
    fun mouseWakeAfterTimeoutKeepsRetryVisibleAndThrottlesFurtherMovement() = runTest {
        live { h, session ->
            val state = h.controller.uiState
            val move = RemoteDesktopInputEvent.MouseMove(0.25, 0.5)
            notify(h, "display_asleep")
            h.controller.wakeDisplay(false)
            advanceTimeBy(5_000)
            runCurrent()
            assertTrue(state.value.showPictureRetry)
            h.controller.wakeDisplay(false, move)
            h.controller.wakeDisplay(false, move)
            assertTrue(state.value.showPictureRetry)
            assertFalse(state.value.canWake(false))
            val inputs = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
            assertEquals(listOf(RemoteDesktopInputEvent.Key("ShiftLeft"), move), inputs.map { it.event })
            advanceTimeBy(5_000)
            runCurrent()
            assertTrue(state.value.canWake(false))
            h.controller.wakeDisplay(false)
            assertFalse(state.value.showPictureRetry)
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
