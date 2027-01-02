package com.anzhiyu.yuyucode.android.ui.artifacts

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Shared canvas still-planning vectors (1:1 identical with HarmonyOS canvas-still-plan.test.mjs):
 * 7 frames, 30 frames, selected at last, focused mode, stopped render process, failed fetches.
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
        // Center of 7 frames in row is index 3; selected is 0.
        val order = mutableListOf<Int>()
        val captured = mutableSetOf(0)
        while (true) {
            val next = selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false) ?: break
            val live = selectLiveCanvasFrames(frames, vp, 0, next, emptySet(), emptySet(), focused = false)
            assertEquals(listOf(0, next), live)
            assertTrue(live.size <= CANVAS_MAX_LIVE_FRAMES)
            order.add(next)
            captured.add(next)
        }
        assertEquals(listOf(3, 2, 4, 1, 5, 6), order)
        assertNull(selectNextCanvasCapture(frames, vp, 0, captured, emptySet(), emptySet(), paused = false))
        assertEquals(listOf(0), selectLiveCanvasFrames(frames, vp, 0, null, emptySet(), emptySet(), focused = false))
    }

    @Test
    fun thirtyFramesSkipBeyondOneAndHalfScreensAndWakeUpToThreeLiveWhenZoomedIn() {
        val frames = rowFrames(30)
        val zoomedVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 400.0, height = 800.0)
        // At zoom=0.5 each stride is 220px; screen is [0..400], 1.5-screen buffer reaches left <= 1000 (indices 0..4).
        val reachable = mutableListOf<Int>()
        val captured = mutableSetOf(0)
        while (true) {
            val next = selectNextCanvasCapture(frames, zoomedVp, 0, captured, emptySet(), emptySet(), paused = false) ?: break
            reachable.add(next)
            captured.add(next)
        }
        assertEquals(listOf(1, 2, 3, 4), reachable)

        // Zoomed in without active capture: selected + nearest 2 visible (max 3).
        assertEquals(
            listOf(0, 1),
            selectLiveCanvasFrames(frames, zoomedVp, 0, null, emptySet(), emptySet(), focused = false),
        )
        // With 3 visible frames (0, 1, 2) and active capture on 3, total live stays capped at 3.
        val wideVp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        assertEquals(
            listOf(0, 3, 1),
            selectLiveCanvasFrames(frames, wideVp, 0, 3, emptySet(), emptySet(), focused = false),
        )
        assertEquals(
            listOf(0, 1, 2),
            selectLiveCanvasFrames(frames, wideVp, 0, null, emptySet(), emptySet(), focused = false),
        )

        // Panning to far frames brings them into capture range.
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
        // Zoomed in near frame 0 with selected at last (29): selected stays live plus nearest 2 visible.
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

        // Focused single-page mode drops all canvas live frames and pauses capture.
        assertEquals(emptyList<Int>(), selectLiveCanvasFrames(frames, vp, 0, 1, emptySet(), emptySet(), focused = true))
        assertNull(selectNextCanvasCapture(frames, vp, 0, emptySet(), emptySet(), emptySet(), paused = true))

        // Stopped process (selected=0 stopped, 1 stopped) is never auto-reopened or captured.
        assertEquals(
            listOf(2, 3, 4),
            selectLiveCanvasFrames(frames, vp, 0, 1, emptySet(), stoppedIndices = setOf(0, 1), focused = false),
        )
        assertEquals(
            2,
            selectNextCanvasCapture(frames, vp, 0, emptySet(), emptySet(), stoppedIndices = setOf(0, 1), paused = false),
        )

        // Failed fetches (0 and 2 failed) are excluded until tapped or retried once on reconnect.
        assertEquals(
            listOf(1, 3),
            selectLiveCanvasFrames(frames, vp, 0, null, failedIndices = setOf(0, 2), stoppedIndices = setOf(4, 5, 6), focused = false),
        )
        assertEquals(
            1,
            selectNextCanvasCapture(frames, vp, 0, emptySet(), failedIndices = setOf(0, 2), stoppedIndices = emptySet(), paused = false),
        )

        // Reconnect auto-retry runs once per failed frame, then stops without looping.
        assertEquals(setOf(0, 2), planCanvasReconnectRetries(failedIndices = setOf(0, 2), autoRetriedIndices = emptySet()))
        assertEquals(emptySet<Int>(), planCanvasReconnectRetries(failedIndices = setOf(0, 2), autoRetriedIndices = setOf(0, 2)))
    }

    @Test
    fun stillEvictionDropsFarthestOverBudgetAndKeepsOnlyVisibleOnLowMemory() {
        val frames = rowFrames(30)
        // Visible frames are 0, 1, 2 (x*0.5 in [0..640], screen width 700).
        val vp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)
        val entries = listOf(0, 1, 2, 10, 20, 29).map { CanvasStillByteEntry(it, 1000L) }

        // Over budget (6000 > 4000): drop the 2 farthest frames (29, 20).
        assertEquals(
            listOf(29, 20),
            selectCanvasStillsToEvict(frames, vp, entries, maxBytes = 4000L, lowMemory = false),
        )
        // Low memory: keep only visible frames (0, 1, 2), evicting 10, 20, 29 even if under byte budget.
        assertEquals(
            listOf(10, 20, 29),
            selectCanvasStillsToEvict(frames, vp, entries, maxBytes = 100_000L, lowMemory = true),
        )
        // Low memory plus tight budget: evicts offscreen first, then farthest visible (0 is farther from center 350 than 2).
        assertEquals(
            listOf(10, 20, 29, 0),
            selectCanvasStillsToEvict(frames, vp, entries, maxBytes = 2000L, lowMemory = true),
        )
    }

    @Test
    fun stillSizeUsesFitWidthTimesDensityTimesTwoCappedAt1200Px() {
        val small = computeCanvasStillSize(pageWidth = 390.0, pageHeight = 844.0, fitScreenWidthLogical = 80.0, density = 3.0)
        assertEquals(480, small.widthPx)
        assertEquals(1039, small.heightPx)

        val capped = computeCanvasStillSize(pageWidth = 1280.0, pageHeight = 800.0, fitScreenWidthLogical = 360.0, density = 3.0)
        assertEquals(1200, capped.widthPx)
        assertEquals(750, capped.heightPx)
    }
}
