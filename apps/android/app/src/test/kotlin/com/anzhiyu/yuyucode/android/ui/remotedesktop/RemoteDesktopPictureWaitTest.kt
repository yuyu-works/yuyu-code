package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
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
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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

    private enum class Replacement { READY_FIRST, VIDEO_FIRST, RPC }

    private fun TestScope.replaceBeforeVideo(
        next: Replacement,
        wake: Boolean = false,
        check: (ControllerHarness, FakeBinarySession) -> Unit,
    ) {
        val ready = sampleSessionReady("second")
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
            legacyOpen(ready.viewerId).forEach { (key, value) -> put(key, value) }
            put("displays", displayTable(ready.displays))
        } }
        val h = createHarness(channel = channel)
        val c = h.controller
        try {
            c.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val session = sessions.single()
            val first = sampleSessionReady(session.viewerId)
            session.emit(RemoteDesktopBinaryInbound.Control(first))
            notify(h, "screen_locked", afterSeq = 90L)
            assertTrue(c.uiState.value.hostWait.locked)
            if (wake) {
                notify(h, "display_asleep")
                c.wakeDisplay(false)
                assertTrue(c.uiState.value.wake.pending)
            }
            advanceTimeBy(2_000)

            // The first control stream reached ready, but its video open failed in this same dial.
            if (next == Replacement.RPC) {
                session.emit(RemoteDesktopBinaryInbound.FallbackRpc(RemoteDesktopRouteKind.DIRECT))
            } else {
                session.viewerId = ready.viewerId
                val control = RemoteDesktopBinaryInbound.Control(ready)
                if (next == Replacement.READY_FIRST) session.emit(control)
                session.emit(RemoteDesktopBinaryInbound.PhaseChanged(
                    RemoteDesktopBinaryInbound.Phase.LIVE, RemoteDesktopRouteKind.RD_RELAY,
                ))
                if (next == Replacement.VIDEO_FIRST) {
                    runCurrent()
                    assertEquals(ready.viewerId, c.uiState.value.viewerId)
                    assertFalse(c.uiState.value.hostWait.active)
                    session.emit(control)
                }
            }
            runCurrent()
            assertEquals(1, sessions.size)
            assertEquals(ready.viewerId, c.uiState.value.viewerId)
            assertNull(c.uiState.value.bannerMessage)
            assertTrue(c.uiState.value.coverPicture)
            assertFalse(c.uiState.value.canControl)
            check(h, session)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun theNextRouteHasItsOwnFirstPictureDeadlineWithoutAnUnlockNotice() = runTest {
        for (next in Replacement.entries) replaceBeforeVideo(next) { h, session ->
            val state = h.controller.uiState
            fun requests() = if (next == Replacement.RPC) h.channel.count("remoteDesktop.requestKeyframe")
                else session.requests()
            assertTrue(state.value.needsFirstFrame)
            assertEquals(0, requests())
            advanceTimeBy(1_500)
            runCurrent()
            assertEquals(1, requests())
            advanceTimeBy(2_500)
            runCurrent()
            assertEquals(2, requests())
            if (next != Replacement.RPC) {
                session.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(session.viewerId)))
                runCurrent()
            }
            advanceTimeBy(10_999)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase)
            assertTrue(state.value.showPictureRetry)
            advanceTimeBy(1)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout), state.value.phase)
            assertTrue(session.isClosed)
            assertEquals(2, requests())
            if (next == Replacement.RPC) assertEquals(1, h.channel.count("remoteDesktop.close"))
        }
    }

    @Test
    fun theNextRouteCanWakeImmediatelyAndItsOwnLockAcceptsSmallerSequences() = runTest {
        for (next in Replacement.entries) replaceBeforeVideo(next, wake = true) { h, session ->
            val state = h.controller.uiState
            fun notice(code: String, after: Long? = null) {
                if (next != Replacement.RPC) return notify(h, code, afterSeq = after)
                h.channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "second")
                    put("code", code)
                    if (after != null) put("afterSeq", after)
                })
                runCurrent()
            }
            assertEquals(DisplayWake.IDLE, state.value.wake)
            notice("display_asleep")
            assertTrue(state.value.canWake(false))
            h.controller.wakeDisplay(false)
            advanceTimeBy(3_000)
            runCurrent()
            assertTrue(state.value.wake.pending)
            if (next == Replacement.RPC) assertEquals(1, h.channel.count("remoteDesktop.input"))
            else assertEquals(2, session.sentMessages.count { it is RemoteDesktopViewerToHostControl.Input })
            advanceTimeBy(2_000)
            runCurrent()
            assertTrue(state.value.canWake(false))
            notice("screen_locked", after = 0L)
            advanceTimeBy(16_000)
            runCurrent()
            assertTrue(state.value.waitingForLockPicture)
            if (next == Replacement.RPC) {
                legacyPacket(h.channel, RemoteDesktopFrameKind.CONFIG, 1, 0, viewer = "second")
                legacyPacket(h.channel, RemoteDesktopFrameKind.KEY, 2, 0, viewer = "second")
            } else renderVideo(session)
            assertTrue(state.value.hostWait.locked)
            assertFalse(state.value.coverPicture)
        }
    }

    @Test
    fun aLockQueuedBehindThePreviousReadyCannotCoverTheNewViewer() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            val old = session.viewerId
            session.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(old), old))
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.Notice("screen_locked", "", 90L), old,
            ))
            // Neither message has reached the controller when the transport advances.
            session.viewerId = "second"
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            assertTrue(h.controller.uiState.value.needsFirstFrame)
            renderVideo(session)
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aSleepOfThePreviousViewerCannotWakeTheOneTheLineAlreadyBelongsTo() = runTest {
        val h = createHarness()
        try {
            val c = h.controller
            c.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            fun inputs() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            session.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(session.viewerId)))
            notify(h, "display_asleep")
            assertTrue(c.uiState.value.canWake(false))
            // The transport has moved on, but its first message is still on the way to the page.
            session.viewerId = "second"
            val move = RemoteDesktopInputEvent.MouseMove(0.25, 0.5)
            c.wakeDisplay(false, move)
            c.wakeDisplay(false)
            assertTrue(inputs().isEmpty())
            assertEquals(DisplayWake.IDLE, c.uiState.value.wake)

            session.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady("second")))
            runCurrent()
            c.wakeDisplay(false, move)
            assertTrue(inputs().isEmpty())
            notify(h, "display_asleep")
            c.wakeDisplay(false, move)
            assertEquals(listOf(move), inputs())
        } finally {
            h.tearDown()
        }
    }

    private enum class SleepOrder { EMPTY_FIRST, SLEEP_FIRST, LOCK_BEFORE_SLEEP }

    @Test
    fun anEmptyHostStatusDoesNotHideWakeWhenTheDisplayFallsAsleep() = runTest {
        for (mode in listOf(RemoteDesktopMode.CONTROL, RemoteDesktopMode.VIEW)) {
            for (order in SleepOrder.entries) live(mode) { h, session ->
                val state = h.controller.uiState
                renderVideo(session)
                if (order == SleepOrder.SLEEP_FIRST) notify(h, "display_asleep")
                // Older hosts report zero displays on the main connection before checking power.
                h.channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.status")
                    put("status", buildJsonObject {
                        put("permissionsReady", true)
                        put("displays", displayTable(emptyList()))
                        put("agentOperator", buildJsonObject { put("sessionId", "status-seen") })
                    })
                })
                runCurrent()
                assertEquals("status-seen", state.value.agentOperator?.sessionId)
                if (order == SleepOrder.LOCK_BEFORE_SLEEP) {
                    session.emit(RemoteDesktopBinaryInbound.Control(
                        RemoteDesktopHostToViewerControl.DisplaysChanged(emptyList(), 0),
                    ))
                    notify(h, "screen_locked", afterSeq = 2L)
                    assertTrue(state.value.displays.isEmpty())
                    notify(h, "display_asleep")
                } else {
                    if (order == SleepOrder.EMPTY_FIRST) notify(h, "display_asleep")
                    notify(h, "screen_locked")
                }
                advanceTimeBy(20_000)
                runCurrent()
                val controls = mode == RemoteDesktopMode.CONTROL
                assertTrue(state.value.showPictureCard)
                assertEquals("display_asleep", state.value.pictureNotice)
                assertEquals(controls, state.value.canWake(false))
                assertFalse(state.value.canControl)
                h.controller.sendScreenInput(RemoteDesktopInputEvent.Text("blocked"))
                h.controller.wakeDisplay(false)
                h.controller.wakeDisplay(false)
                val inputs = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
                val expected = if (controls) listOf(RemoteDesktopInputEvent.Key("ShiftLeft")) else emptyList()
                assertEquals(expected, inputs.map { it.event })
            }
        }
    }

    private enum class SleepLock { NONE, LEGACY, SEQUENCED }

    @Test
    fun aSleepingDisplayRequestsOneFreshPictureWhenItsListReturns() = runTest {
        val flags = listOf(false, true)
        for (mode in RemoteDesktopMode.entries) for (binary in flags) {
            for (emptyFirst in flags) for (lock in SleepLock.entries) for (earlyPicture in flags) {
                restoredDisplay(mode, binary, emptyFirst, lock, earlyPicture)
            }
        }
    }

    private fun TestScope.restoredDisplay(
        mode: RemoteDesktopMode, binary: Boolean, emptyFirst: Boolean, lock: SleepLock, earlyPicture: Boolean,
    ) {
        val case = "$mode binary=$binary emptyFirst=$emptyFirst lock=$lock earlyPicture=$earlyPicture"
        val displays = sampleSessionReady().displays
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
            legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
            put("mode", mode.rawValue)
            put("displays", displayTable(displays))
        } }
        val h = createHarness(useBinaryTransport = binary, channel = channel)
        val state = h.controller.uiState
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport?.openedSessions?.single()
            if (session != null) bringToLive(session, RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId, mode))
            fun requests() = session?.requests() ?: channel.count("remoteDesktop.requestKeyframe")
            fun picture(seq: Int) {
                fun packet(kind: RemoteDesktopFrameKind, number: Int) {
                    if (session != null) sendVideoPacket(session, kind, number.toUInt())
                    else legacyPacket(channel, kind, number, 0, capturedUs = testScheduler.currentTime * 1_000 + number)
                }
                packet(RemoteDesktopFrameKind.CONFIG, seq)
                packet(RemoteDesktopFrameKind.KEY, seq + 1)
            }
            fun listChanged(present: Boolean) {
                val list = if (present) displays else emptyList()
                if (session != null) session.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(list, 0),
                )) else channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.displays")
                    put("viewerId", "rpc")
                    put("activeDisplayIndex", 0)
                    put("displays", displayTable(list))
                })
                runCurrent()
            }
            fun notice(code: String, after: Long? = null) {
                if (session != null) return notify(h, code, afterSeq = after)
                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", code)
                    if (after != null) put("afterSeq", after)
                })
                runCurrent()
            }

            picture(1)
            assertTrue(state.value.hasCurrentPicture, case)
            assertEquals(mode, state.value.mode, case)
            if (emptyFirst) listChanged(false)
            notice("display_asleep")
            val sequenced = lock == SleepLock.SEQUENCED
            if (lock != SleepLock.NONE) notice("screen_locked", if (sequenced) 2L else null)
            if (!emptyFirst) listChanged(false)
            assertEquals(-1, state.value.activeDisplayIndex, case)
            if (!sequenced && mode == RemoteDesktopMode.CONTROL) {
                h.controller.wakeDisplay(false)
                runCurrent()
                assertTrue(state.value.wake.pending, case)
            }
            // A sequenced lock while display 0 is still selected already asks for its own picture.
            val prior = if (sequenced && !emptyFirst) 1 else 0
            if (earlyPicture) picture(3)
            assertTrue(state.value.coverPicture, case)
            assertEquals(prior, requests(), case)
            repeat(2) {
                listChanged(true)
                assertEquals(0, state.value.activeDisplayIndex, case)
                assertEquals(prior + 1, requests(), case)
                assertTrue(state.value.coverPicture, case)
                assertEquals(lock != SleepLock.NONE, state.value.hostWait.locked, case)
                assertEquals(if (sequenced) null else "display_asleep", state.value.pictureNotice, case)
            }
            advanceTimeBy(16_000)
            runCurrent()
            // Only a sequenced lock keeps its two normal watchdog follow-ups.
            assertEquals(prior + (if (sequenced) 3 else 1), requests(), case)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase, case)
            assertEquals(lock != SleepLock.NONE, state.value.hostWait.locked, case)
            assertEquals(if (sequenced) null else "display_asleep", state.value.pictureNotice, case)
            assertEquals(!sequenced, state.value.showPictureCard, case)
            assertTrue(state.value.coverPicture, case)
            picture(5)
            assertTrue(state.value.hasCurrentPicture, case)
            assertFalse(state.value.coverPicture, case)
            assertFalse(state.value.showPictureCard, case)
            assertNull(state.value.pictureNotice, case)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aMissingDisplayKeepsItsExplanationAndRetryThroughLockAndUnlockUntilTheListReturns() = runTest {
        for (mode in listOf(RemoteDesktopMode.CONTROL, RemoteDesktopMode.VIEW)) {
            for (boundary in listOf(null, 7L)) for (lockFirst in listOf(false, true)) {
                missingDisplay(mode, boundary, lockFirst)
            }
        }
    }

    private fun TestScope.missingDisplay(mode: RemoteDesktopMode, boundary: Long?, lockFirst: Boolean) {
        live(mode) { h, session ->
            val state = h.controller.uiState
            renderVideo(session)
            val displays = state.value.displays
            fun listChanged(present: Boolean) {
                session.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(if (present) displays else emptyList(), 0),
                ))
                runCurrent()
            }
            fun checkMissing() {
                assertEquals("no_active_display", state.value.pictureNotice)
                assertTrue(state.value.showPictureCard)
                assertTrue(state.value.showPictureRetry)
                assertNull(state.value.lockPictureHint)
                assertFalse(state.value.canWake(false))
                assertFalse(state.value.canControl)
                assertTrue(state.value.coverPicture)
            }
            listChanged(false)
            if (lockFirst) notify(h, "screen_locked", afterSeq = boundary)
            notify(h, "no_active_display")
            checkMissing()
            if (!lockFirst) notify(h, "screen_locked", afterSeq = boundary)
            assertTrue(state.value.hostWait.locked)
            checkMissing()
            notify(h, "screen_unlocked")
            assertFalse(state.value.hostWait.locked)
            advanceTimeBy(30_000)
            runCurrent()
            checkMissing()
            listChanged(true)
            assertNull(state.value.pictureNotice)
            assertFalse(state.value.canControl)
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 8u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 9u)
            assertFalse(state.value.showPictureCard)
            assertTrue(state.value.hasCurrentPicture)
            assertEquals(mode == RemoteDesktopMode.CONTROL, state.value.canControl)
        }
    }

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
    fun switchingDisplaysDropsThePermissionBannerButKeepsItsReasonUntilANewerPicture() = runTest {
        for (fresh in listOf(false, true)) live(sideDisplay = true) { h, session ->
            val state = h.controller.uiState
            renderVideo(session)
            notify(h, "permission_lost")
            // Only accessibility is missing when the picture goes on.
            if (fresh) sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u)
            assertEquals("permission_lost", state.value.noticeCode)
            val before = session.requests()
            h.controller.selectDisplay(1)
            assertEquals(1, state.value.activeDisplayIndex)
            assertNull(state.value.noticeCode)
            assertNull(state.value.noticeMessage)
            assertEquals(if (fresh) null else "permission_lost", state.value.pictureNotice)
            assertTrue(state.value.showPictureRetry)
            assertTrue(state.value.needsFirstFrame)
            advanceTimeBy(4_000)
            runCurrent()
            assertEquals(before + 2, session.requests())
            advanceTimeBy(11_000)
            runCurrent()
            val reason = if (fresh) RemoteDesktopFailure.FirstFrameTimeout else RemoteDesktopFailure.PermissionsMissing
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(reason), state.value.phase)
        }
    }

    @Test
    fun aMissingPermissionReleasesKeysAndHoldsInputUntilANewerPictureIsDrawn() = runTest {
        for (dismissed in listOf(false, true)) live { h, session ->
            val c = h.controller
            val state = c.uiState
            fun inputs() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            renderVideo(session)
            c.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN))
            // Still waiting for the next frame when the notice arrives.
            c.sendInput(RemoteDesktopInputEvent.MouseMove(0.25, 0.5))
            val before = session.requests()
            notify(h, "permission_lost")
            assertEquals(before + 1, session.requests())
            assertTrue(state.value.hasCurrentPicture)
            assertFalse(state.value.showPictureCard)
            assertEquals(YuyuStrings.t("Screen recording or control permission was revoked"), state.value.bannerMessage)
            if (dismissed) {
                c.dismissNotice()
                assertNull(state.value.bannerMessage)
            }
            // Captured before the notice, whenever it arrives.
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u, capturedUs = testScheduler.currentTime * 1_000 + 2)
            assertFalse(state.value.canControl)
            assertFalse(c.acceptsPointer)
            c.sendInput(RemoteDesktopInputEvent.Text("blocked"))
            c.sendInput(RemoteDesktopInputEvent.Wheel(deltaX = 0.0, deltaY = 1.0))
            c.sendInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
            advanceTimeBy(1_000)
            runCurrent()
            assertEquals(
                listOf(RemoteDesktopKeyAction.DOWN, RemoteDesktopKeyAction.UP),
                inputs().map { (it as RemoteDesktopInputEvent.Key).action },
            )
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 4u)
            assertTrue(state.value.canControl)
            assertEquals(if (dismissed) null else "permission_lost", state.value.noticeCode)
            c.sendInput(RemoteDesktopInputEvent.Text("sent"))
            assertEquals(RemoteDesktopInputEvent.Text("sent"), inputs().last())
            advanceTimeBy(20_000)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase)
            assertEquals(before + 1, session.requests())
        }
    }

    @Test
    fun anOlderHostWithoutCaptureTimesTakesInputAgainWithItsNextPicture() = runTest {
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
            legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
            put("displays", displayTable(sampleSessionReady().displays))
        } }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            val state = h.controller.uiState
            h.controller.start()
            runCurrent()
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
            assertTrue(state.value.canControl)
            channel.emit(buildJsonObject {
                put("type", "remoteDesktop.notice")
                put("viewerId", "rpc")
                put("code", "permission_lost")
            })
            runCurrent()
            assertFalse(state.value.canControl)
            assertEquals(1, channel.count("remoteDesktop.requestKeyframe"))
            h.controller.sendInput(RemoteDesktopInputEvent.Text("blocked"))
            runCurrent()
            assertEquals(0, channel.count("remoteDesktop.input"))
            legacyPacket(channel, RemoteDesktopFrameKind.DELTA, 3, 0)
            assertTrue(state.value.canControl)
            assertEquals("permission_lost", state.value.noticeCode)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aFrameLostBeforeTheSurfaceReturnsIsAskedForOnceTheSurfaceIsThere() = runTest {
        for (binary in listOf(true, false)) for (video in listOf(true, false)) {
            val case = "binary=$binary video=$video"
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                put("displays", displayTable(sampleSessionReady().displays))
            } }
            val h = createHarness(useBinaryTransport = binary, channel = channel)
            try {
                val c = h.controller
                c.start()
                runCurrent()
                val session = h.transport?.openedSessions?.single()
                if (session != null) bringToLive(session, RemoteDesktopRouteKind.DIRECT)
                fun requests() = session?.requests() ?: channel.count("remoteDesktop.requestKeyframe")
                fun packet(kind: RemoteDesktopFrameKind, seq: Int) {
                    if (session != null) sendVideoPacket(session, kind, seq.toUInt())
                    else legacyPacket(channel, kind, seq, 0, capturedUs = testScheduler.currentTime * 1_000 + seq)
                }
                packet(RemoteDesktopFrameKind.CONFIG, 1)
                packet(RemoteDesktopFrameKind.KEY, 2)
                assertTrue(c.uiState.value.hasCurrentPicture, case)
                if (session != null) notify(h, "display_asleep") else {
                    channel.emit(buildJsonObject {
                        put("type", "remoteDesktop.notice")
                        put("viewerId", "rpc")
                        put("code", "display_asleep")
                    })
                    runCurrent()
                }
                // Sleep dropped the config, and the page is being laid out again when the display wakes.
                c.detachSurfaceBlocking()
                advanceTimeBy(1_000)
                if (video) packet(RemoteDesktopFrameKind.KEY, 3)
                assertEquals(0, requests(), case)
                c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
                runCurrent()
                assertEquals(if (video) 1 else 0, requests(), case)
                advanceTimeBy(16_000)
                runCurrent()
                assertEquals(if (video) 1 else 0, requests(), case)
                packet(RemoteDesktopFrameKind.CONFIG, 4)
                packet(RemoteDesktopFrameKind.KEY, 5)
                assertTrue(c.uiState.value.hasCurrentPicture, case)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aNewSurfaceStaysCoveredAndTakesNoInputUntilItsFirstPicture() = runTest {
        live { h, session ->
            val c = h.controller
            val state = c.uiState
            fun inputs() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            fun checkCovered() {
                assertTrue(state.value.coverPicture)
                assertTrue(state.value.showPictureCard)
                assertFalse(state.value.canControl)
                c.sendInput(RemoteDesktopInputEvent.Text("blocked"))
                c.sendInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
                advanceTimeBy(100)
                runCurrent()
                // The key held when the surface went is let go, and nothing else is sent.
                assertEquals(
                    listOf(RemoteDesktopKeyAction.DOWN, RemoteDesktopKeyAction.UP),
                    inputs().map { (it as RemoteDesktopInputEvent.Key).action },
                )
            }
            renderVideo(session)
            c.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN))
            val before = session.requests()
            c.detachSurfaceBlocking()
            checkCovered()
            c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
            runCurrent()
            assertEquals(before + 1, session.requests())
            checkCovered()
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            assertFalse(state.value.coverPicture)
            assertTrue(state.value.canControl)
            c.sendInput(RemoteDesktopInputEvent.Text("sent"))
            assertEquals(RemoteDesktopInputEvent.Text("sent"), inputs().last())
            advanceTimeBy(20_000)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase)
            assertEquals(before + 1, session.requests())
            assertEquals(1, requireNotNull(h.transport).openedSessions.size)
        }
    }

    @Test
    fun aPictureReportedAfterItsSurfaceWentDoesNotUncoverTheNextOne() = runTest {
        val posted = mutableListOf<() -> Unit>()
        val h = createHarness(mainExecutor = { posted.add(it) })
        try {
            val c = h.controller
            c.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            fun deliver() {
                val work = posted.toList()
                posted.clear()
                work.forEach { it() }
            }
            renderVideo(session)
            c.detachSurfaceBlocking()
            c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
            deliver()
            assertFalse(c.uiState.value.hasCurrentPicture)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            deliver()
            assertTrue(c.uiState.value.hasCurrentPicture)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aConnectionLostWhileTheSurfaceIsAwayComesBackWithItsFirstPicture() = runTest {
        live { h, first ->
            val c = h.controller
            val state = c.uiState
            renderVideo(first)
            c.detachSurfaceBlocking()
            first.emit(RemoteDesktopBinaryInbound.Closed(null, transportDropped = true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            assertEquals(2, sessions.size)
            val second = sessions.last()
            bringToLive(second, RemoteDesktopRouteKind.DIRECT)
            assertTrue(state.value.reconnecting)
            c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
            runCurrent()
            assertTrue(state.value.coverPicture)
            assertFalse(state.value.canControl)
            renderVideo(second)
            assertFalse(state.value.coverPicture)
            assertTrue(state.value.canControl)
            assertEquals(2, sessions.size)
        }
    }

    @Test
    fun aPermissionReportOnALockPictureStillAsksForANewerCapture() = runTest {
        live { h, session ->
            notify(h, "screen_locked", afterSeq = 0L)
            renderVideo(session)
            val state = h.controller.uiState
            assertTrue(state.value.hostWait.locked)
            assertTrue(state.value.hasCurrentPicture)
            val before = session.requests()
            notify(h, "permission_lost")
            assertFalse(state.value.canControl)
            assertEquals(before + 1, session.requests())
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            assertTrue(state.value.canControl)
            assertTrue(state.value.hostWait.locked)
        }
    }

    @Test
    fun aNewCaptureAfterAClockRestartOrDroppedFramesRestoresControl() = runTest {
        for (restarted in listOf(true, false)) live { h, session ->
            val state = h.controller.uiState
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 1u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 2u, capturedUs = 60_000_000L)
            advanceTimeBy(500)
            notify(h, "permission_lost")
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u, capturedUs = 60_480_000L)
            assertFalse(state.value.canControl)
            advanceTimeBy(1_500)
            runCurrent()
            assertEquals(2, session.requests())
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 12u, capturedUs = if (restarted) 1L else 62_000_000L)
            assertTrue(state.value.canControl)
            assertFalse(state.value.permissionLost)
        }
    }

    private enum class AfterPermission { NOTHING, LOCK, EMPTY_LIST, SLEEP, MISSING, CAPTURE }

    @Test
    fun aMissingPermissionStaysTheReasonThroughLocksAndMissingDisplaysWithRetryAtHand() = runTest {
        for (next in AfterPermission.entries) for (boundary in listOf(null, 2L)) live { h, session ->
            val c = h.controller
            val state = c.uiState
            renderVideo(session)
            val displays = state.value.displays
            notify(h, "permission_lost")
            c.dismissNotice()
            fun list(present: Boolean) {
                session.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(if (present) displays else emptyList(), 0),
                ))
                runCurrent()
            }
            when (next) {
                AfterPermission.NOTHING -> Unit
                AfterPermission.LOCK -> notify(h, "screen_locked", afterSeq = boundary)
                AfterPermission.EMPTY_LIST -> list(false)
                AfterPermission.SLEEP -> notify(h, "display_asleep")
                AfterPermission.MISSING -> notify(h, "no_active_display")
                AfterPermission.CAPTURE -> notify(h, "capture_failed")
            }
            if (next != AfterPermission.NOTHING) {
                // These waits have no end of their own, so the card stays.
                advanceTimeBy(20_000)
                runCurrent()
                assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase)
                assertTrue(state.value.showPictureCard)
                assertTrue(state.value.showPictureRetry)
                assertNull(state.value.lockPictureHint)
                assertFalse(state.value.canWake(false))
                assertEquals("permission_lost", state.value.pictureNotice, next.name)
                if (state.value.hostWait.display != null) assertNull(state.value.bannerMessage)
            }
            when (next) {
                AfterPermission.NOTHING -> Unit
                AfterPermission.LOCK -> notify(h, "screen_unlocked")
                AfterPermission.EMPTY_LIST -> list(true)
                AfterPermission.SLEEP, AfterPermission.MISSING, AfterPermission.CAPTURE -> notify(h, "display_ready")
            }
            advanceTimeBy(14_999)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, state.value.phase)
            advanceTimeBy(1)
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.PermissionsMissing), state.value.phase)
            c.reconnect()
            runCurrent()
            assertFalse(state.value.permissionLost)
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
            assertTrue(state.value.offersWake(false))
            assertFalse(state.value.canWake(false))
            val inputs = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
            assertEquals(listOf(RemoteDesktopInputEvent.Key("ShiftLeft"), move), inputs.map { it.event })
            advanceTimeBy(5_000)
            runCurrent()
            assertTrue(state.value.canWake(false))
            // Both buttons stay where they are for a repeated tap too.
            h.controller.wakeDisplay(false)
            assertTrue(state.value.offersWake(false))
            assertFalse(state.value.canWake(false))
            assertTrue(state.value.showPictureRetry)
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
            val message = YuyuStrings.t("Screen recording or control permission was revoked")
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
