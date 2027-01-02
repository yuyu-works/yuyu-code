package com.anzhiyu.yuyucode.android.ui.artifacts

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Shared canvas still-planning vectors (1:1 identical with HarmonyOS canvas-still-plan.test.mjs):
 * 7 frames, 30 frames, selected at last, focused/paused/stopped/failed, interruption & 3-open cap,
 * shrink-before-evict & re-capture after eviction, and low-memory 10s / gesture recovery.
 */
class CanvasStillPlanTest {
    private fun rowFrames(count: Int, w: Double = 400.0, h: Double = 800.0, gap: Double = 40.0): List<CanvasFrameRect> =
        (0 until count).map { i ->
            CanvasFrameRect(index = i, x = i * (w + gap), y = 0.0, width = w, height = h, eligible = true)
        }

    @Test
    fun sevenFramesOverviewCapturesCenterOutOneByOneAndKeepsOnlySelectedLiveOnceCaptured() {
        val frames = rowFrames(7)
        val vp = CanvasViewport(panX = 20.0, panY = 100.0, zoom = 0.12, fitZoom = 0.12, width = 400.0, height = 800.0)
        val order = mutableListOf<Int>()
        val captured = mutableSetOf(0)
        val opens = mutableMapOf<Int, Int>()
        while (true) {
            val next = selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens)
                ?: break
            val live = selectLiveCanvasFrames(frames, vp, 0, next, emptySet(), emptySet(), focused = false)
            assertEquals(listOf(0, next), live)
            assertTrue(live.size <= CANVAS_MAX_LIVE_FRAMES)
            opens[next] = (opens[next] ?: 0) + 1
            order.add(next)
            captured.add(next)
        }
        assertEquals(listOf(3, 2, 4, 1, 5, 6), order)
        assertNull(selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens))
        assertEquals(listOf(0), selectLiveCanvasFrames(frames, vp, 0, null, emptySet(), emptySet(), focused = false))
    }

    @Test
    fun thirtyFramesSkipBeyondOneAndHalfScreensAndWakeUpToThreeLiveWhenZoomedIn() {
        val frames = rowFrames(30)
        val zoomedVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 400.0, height = 800.0)
        val reachable = mutableListOf<Int>()
        val captured = mutableSetOf(0)
        while (true) {
            val next = selectNextCanvasCapture(frames, zoomedVp, 0, captured, emptySet(), emptySet(), paused = false) ?: break
            reachable.add(next)
            captured.add(next)
        }
        assertEquals(listOf(1, 2, 3, 4), reachable)

        assertEquals(
            listOf(0, 1),
            selectLiveCanvasFrames(frames, zoomedVp, 0, null, emptySet(), emptySet(), focused = false),
        )
        val wideVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        assertEquals(
            listOf(0, 3, 1),
            selectLiveCanvasFrames(frames, wideVp, 0, 3, emptySet(), emptySet(), focused = false),
        )
        assertEquals(
            listOf(0, 1, 2),
            selectLiveCanvasFrames(frames, wideVp, 0, null, emptySet(), emptySet(), focused = false),
        )

        val pannedVp = zoomedVp.copy(panX = -25 * 220.0)
        assertEquals(
            25,
            selectNextCanvasCapture(frames, pannedVp, 0, captured, emptySet(), emptySet(), paused = false),
        )
    }

    @Test
    fun selectedAtLastStaysLiveWhileCaptureFillsVisibleCenterFirst() {
        val frames = rowFrames(7)
        val vp = CanvasViewport(panX = 20.0, panY = 100.0, zoom = 0.12, fitZoom = 0.12, width = 400.0, height = 800.0)
        val next = selectNextCanvasCapture(frames, vp, selectedIndex = 6, emptySet(), emptySet(), emptySet(), paused = false)
        assertEquals(3, next)
        assertEquals(
            listOf(6, 3),
            selectLiveCanvasFrames(frames, vp, selectedIndex = 6, capturingIndex = next, emptySet(), emptySet(), focused = false),
        )
        val thirty = rowFrames(30)
        val zoomedLeft = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        assertEquals(
            listOf(29, 1, 2),
            selectLiveCanvasFrames(thirty, zoomedLeft, selectedIndex = 29, capturingIndex = null, emptySet(), emptySet(), focused = false),
        )
    }

    @Test
    fun focusedModePausedStoppedAndFailedAreExcludedFromLiveAndCapture() {
        val frames = rowFrames(7)
        val vp = CanvasViewport(panX = 20.0, panY = 100.0, zoom = 0.5, fitZoom = 0.12, width = 1000.0, height = 800.0)

        assertEquals(emptyList<Int>(), selectLiveCanvasFrames(frames, vp, 0, 1, emptySet(), emptySet(), focused = true))
        assertNull(selectNextCanvasCapture(frames, vp, 0, emptySet(), emptySet(), emptySet(), paused = true))

        assertEquals(
            listOf(2, 3, 4),
            selectLiveCanvasFrames(frames, vp, 0, 1, emptySet(), stopped = setOf(0, 1), focused = false),
        )
        assertEquals(
            2,
            selectNextCanvasCapture(frames, vp, 0, emptySet(), emptySet(), stopped = setOf(0, 1), paused = false),
        )

        assertEquals(
            listOf(1, 3),
            selectLiveCanvasFrames(frames, vp, 0, null, failed = setOf(0, 2), stopped = setOf(4, 5, 6), focused = false),
        )
        assertEquals(
            1,
            selectNextCanvasCapture(frames, vp, 0, emptySet(), failed = setOf(0, 2), stopped = emptySet(), paused = false),
        )

        assertEquals(setOf(0, 2), planCanvasReconnectRetries(failed = setOf(0, 2), retried = emptySet()))
        assertEquals(emptySet<Int>(), planCanvasReconnectRetries(failed = setOf(0, 2), retried = setOf(0, 2)))
    }

    @Test
    fun interruptedCaptureRetriesUntilStillExistsAndStopsAtThreeAutoOpens() {
        val frames = rowFrames(7)
        val vp = CanvasViewport(panX = 20.0, panY = 100.0, zoom = 0.12, fitZoom = 0.12, width = 400.0, height = 800.0)
        val captured = mutableSetOf(0)
        val opens = mutableMapOf<Int, Int>()

        // Start capturing center frame 3.
        val first = selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens)
        assertEquals(3, first)
        opens[3] = 1

        // Short pause (gesture / inertia / animation) keeps the in-flight capture alive and does not start another.
        assertEquals(
            3,
            resolveInFlightCanvasCapture(frames, vp, 0, 3, captured, emptySet(), emptySet(), softPaused = true, hardPaused = false),
        )
        assertNull(selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = true, autoOpenCounts = opens))

        // Hard pause (focus / background / low memory) releases frame 3 without marking it captured.
        assertNull(
            resolveInFlightCanvasCapture(frames, vp, 0, 3, captured, emptySet(), emptySet(), softPaused = false, hardPaused = true),
        )
        // Returning picks frame 3 again; once its still exists, it is never auto-opened again.
        assertEquals(3, selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens))
        opens[3] = 2
        captured.add(3)
        assertEquals(2, selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens))

        // A frame interrupted 3 times without producing a still hits CANVAS_MAX_AUTO_OPENS and is skipped.
        opens[2] = CANVAS_MAX_AUTO_OPENS
        assertEquals(4, selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens))
    }

    @Test
    fun trimShrinksBeforeEvictingCapsOffscreenAt320PxOnLowMemoryAndAllowsEvictedRecapture() {
        val frames = rowFrames(30)
        // Visible frames are 0, 1, 2 (x*0.5 in [0..640], screen width 700).
        val vp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        val fullEntries = listOf(0, 1, 2, 10, 20, 29).map {
            CanvasStillEntry(index = it, widthPx = 800, heightPx = 1600, bytes = 4000L, shrunk = false)
        }

        // Over budget (24000 > 18000): shrink the 2 farthest stills to half width first (each 4000 -> 1000), evict none.
        val overBudget = planCanvasStillTrim(frames, vp, fullEntries, maxBytes = 18_000L, lowMemory = false)
        assertEquals(
            listOf(CanvasStillShrink(29, 400, 800), CanvasStillShrink(20, 400, 800)),
            overBudget.shrink,
        )
        assertEquals(emptyList<Int>(), overBudget.evict)

        // Low memory under budget: shrink offscreen frames (10, 20, 29) to <= 320px wide, keep visible untouched, evict none.
        val lowMem = planCanvasStillTrim(frames, vp, fullEntries, maxBytes = 100_000L, lowMemory = true)
        assertEquals(
            listOf(
                CanvasStillShrink(29, 320, 640),
                CanvasStillShrink(20, 320, 640),
                CanvasStillShrink(10, 320, 640),
            ),
            lowMem.shrink,
        )
        assertEquals(emptyList<Int>(), lowMem.evict)

        // Already shrunk and still over budget (6000 > 4000): now evict the 2 farthest (29, 20).
        val shrunkEntries = listOf(0, 1, 2, 10, 20, 29).map {
            CanvasStillEntry(index = it, widthPx = 320, heightPx = 640, bytes = 1000L, shrunk = true)
        }
        val evicted = planCanvasStillTrim(frames, vp, shrunkEntries, maxBytes = 4000L, lowMemory = false)
        assertEquals(emptyList<CanvasStillShrink>(), evicted.shrink)
        assertEquals(listOf(29, 20), evicted.evict)

        // Evicted frame 29 can be re-captured once the user pans near it.
        val remainingCaptured = setOf(0, 1, 2, 10)
        val opens = mapOf(29 to 1)
        val pannedTo29 = vp.copy(panX = -28 * 220.0)
        assertEquals(
            29,
            selectNextCanvasCapture(frames, pannedTo29, 0, remainingCaptured, emptySet(), emptySet(), paused = false, autoOpenCounts = opens),
        )
    }

    @Test
    fun lowMemoryPauseRecoversAfterTenSecondsOrNextGesture() {
        val frames = rowFrames(7)
        val vp = CanvasViewport(panX = 20.0, panY = 100.0, zoom = 0.12, fitZoom = 0.12, width = 400.0, height = 800.0)
        val pauseUntil = canvasLowMemoryPauseUntil(nowMs = 1_000L)
        assertEquals(11_000L, pauseUntil)

        // Paused during the 10s window.
        assertTrue(isCanvasLowMemoryPaused(pauseUntil, nowMs = 5_000L))
        assertNull(selectNextCanvasCapture(frames, vp, 0, setOf(0), emptySet(), emptySet(), paused = true))

        // Recovers automatically once 10s elapse and resumes one-by-one capture.
        assertFalse(isCanvasLowMemoryPaused(pauseUntil, nowMs = 11_000L))
        assertEquals(3, selectNextCanvasCapture(frames, vp, 0, setOf(0), emptySet(), emptySet(), paused = false))

        // Or recovers immediately when a gesture finishes and clears the pause deadline.
        assertFalse(isCanvasLowMemoryPaused(pauseUntilMs = 0L, nowMs = 2_000L))
    }

    @Test
    fun stillSizeUsesFitWidthTimesDensityTimesTwoCappedAt1200PxAndCapsTall5000PxPage() {
        val small = computeCanvasStillSize(pageWidth = 390.0, pageHeight = 844.0, fitScreenWidthLogical = 80.0, density = 3.0)
        assertEquals(480, small.widthPx)
        assertEquals(1039, small.heightPx)

        val capped = computeCanvasStillSize(pageWidth = 1280.0, pageHeight = 800.0, fitScreenWidthLogical = 360.0, density = 3.0)
        assertEquals(1200, capped.widthPx)
        assertEquals(750, capped.heightPx)

        // Tall 390x5000 page must clamp height at 3000px while preserving aspect ratio (width -> 234px).
        val tall = computeCanvasStillSize(pageWidth = 390.0, pageHeight = 5000.0, fitScreenWidthLogical = 390.0, density = 3.0)
        assertEquals(234, tall.widthPx)
        assertEquals(3000, tall.heightPx)
        assertTrue(tall.widthPx.toLong() * tall.heightPx.toLong() * 4L <= 14_400_000L)
    }

    @Test
    fun backgroundAndLowMemoryReduceZoomedLiveFramesToSelectedOnly() {
        val frames = rowFrames(30)
        val zoomedWideVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        assertEquals(
            listOf(0, 1, 2),
            selectLiveCanvasFrames(frames, zoomedWideVp, 0, null, emptySet(), emptySet(), focused = false),
        )
        assertEquals(
            listOf(0),
            selectLiveCanvasFrames(frames, zoomedWideVp, 0, 3, emptySet(), emptySet(), focused = false, background = true),
        )
        assertEquals(
            listOf(0),
            selectLiveCanvasFrames(frames, zoomedWideVp, 0, 3, emptySet(), emptySet(), focused = false, lowMemory = true),
        )
    }

    @Test
    fun inFlightCaptureOutOfRangeIsDroppedAndShrunkVisibleFrameUpgradesToCrisp() {
        val frames = rowFrames(30)
        val zoomedVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 400.0, height = 800.0)

        // Frame 25 is well beyond 1.5 screens away: dropped once gesture finishes, kept during soft pause.
        assertNull(
            resolveInFlightCanvasCapture(frames, zoomedVp, 0, 25, emptySet(), emptySet(), emptySet(), softPaused = false, hardPaused = false),
        )
        assertEquals(
            25,
            resolveInFlightCanvasCapture(frames, zoomedVp, 0, 25, emptySet(), emptySet(), emptySet(), softPaused = true, hardPaused = false),
        )

        // Shrunk frame 10 is offscreen -> skipped; shrunk frame 1 is visible -> upgraded after missing frames.
        val allCaptured = (0 until 30).toSet()
        assertNull(
            selectNextCanvasCapture(frames, zoomedVp, 0, allCaptured, emptySet(), emptySet(), paused = false, shrunk = setOf(10)),
        )
        assertEquals(
            1,
            selectNextCanvasCapture(frames, zoomedVp, 0, allCaptured, emptySet(), emptySet(), paused = false, shrunk = setOf(1, 10)),
        )
        assertEquals(
            1,
            resolveInFlightCanvasCapture(frames, zoomedVp, 0, 1, allCaptured, emptySet(), emptySet(), softPaused = false, hardPaused = false, shrunk = setOf(1)),
        )
        // Missing frame 2 takes priority over upgrading shrunk frame 1.
        assertEquals(
            2,
            selectNextCanvasCapture(frames, zoomedVp, 0, allCaptured - 2, emptySet(), emptySet(), paused = false, shrunk = setOf(1)),
        )
    }

    @Test
    fun shrinkingEntriesAreProtectedFromDoubleShrinkAndEvictionAndRetryClampsAutoOpenCount() {
        val frames = rowFrames(30)
        val vp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        val entries = listOf(
            CanvasStillEntry(index = 0, widthPx = 800, heightPx = 1600, bytes = 2000L, shrunk = false, shrinking = false),
            CanvasStillEntry(index = 29, widthPx = 800, heightPx = 1600, bytes = 4000L, shrunk = false, shrinking = true),
        )
        val plan = planCanvasStillTrim(frames, vp, entries, maxBytes = 1000L, lowMemory = true)
        assertFalse(plan.shrink.any { it.index == 29 }, "in-flight shrinking entry must not be scheduled again")
        assertFalse(plan.evict.contains(29), "in-flight shrinking entry must not be evicted before shrink finishes")

        // Reconnect auto-retry clamps a maxed-out auto-open count (3 -> 2) so the frame can reopen once.
        val clamped = clampAutoOpenCountForRetry(CANVAS_MAX_AUTO_OPENS)
        assertEquals(CANVAS_MAX_AUTO_OPENS - 1, clamped)
        val next = selectNextCanvasCapture(
            frames, vp, 0, setOf(0), emptySet(), emptySet(), paused = false,
            autoOpenCounts = mapOf(1 to clamped),
        )
        assertEquals(1, next)

        // Page index clamping after version switch shrinks page count.
        assertEquals(1, clampCanvasPageIndex(6, 2))
        assertEquals(0, clampCanvasPageIndex(3, 0))
        assertEquals(0, clampCanvasPageIndex(-2, 5))
    }
}
