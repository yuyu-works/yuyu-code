package com.anzhiyu.yuyucode.android.ui.home

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.HostCache
import com.anzhiyu.yuyucode.kit.model.Project

class VerticalDragReorderStateTest {

    private data class CommitRecord(
        val fromIndex: Int,
        val toIndex: Int,
        val initial: List<String>,
        val final: List<String>,
    )

    private fun buildLayout(
        keys: List<String>,
        heights: Map<String, Int> = emptyMap(),
        defaultHeight: Int = 100,
        gap: Int = 0,
        startIndex: Int = 0,
        startOffset: Int = 0,
        viewportStart: Int = 0,
        viewportEnd: Int = 1000,
        prefixSlots: List<VerticalDragItemSlot> = emptyList(),
        suffixSlots: List<VerticalDragItemSlot> = emptyList(),
    ): VerticalDragLayoutSnapshot {
        val slots = ArrayList<VerticalDragItemSlot>(prefixSlots.size + keys.size + suffixSlots.size)
        slots.addAll(prefixSlots)
        var offset = startOffset
        keys.forEachIndexed { idx, key ->
            val size = heights[key] ?: defaultHeight
            slots.add(
                VerticalDragItemSlot(
                    key = key,
                    index = startIndex + idx,
                    offset = offset,
                    size = size,
                ),
            )
            offset += size + gap
        }
        slots.addAll(suffixSlots)
        return VerticalDragLayoutSnapshot(
            visibleItems = slots,
            viewportStartOffset = viewportStart,
            viewportEndOffset = viewportEnd,
        )
    }

    @Test
    fun `dragging middle project down past last project keeps new order and commits`() {
        val initial = listOf("h1/A", "h1/B", "h1/C")
        var snapshot = buildLayout(initial)
        var pinCount = 0
        var swapHaptics = 0
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = { pinCount++ },
            onStartHaptic = {},
            onSwapHaptic = { swapHaptics++ },
        )

        state.startDrag("list_single_h1:unpin", "h1/B", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }

        // Cross C's midpoint (C is at 200..300, center 250; B starts at 100..200, center 150).
        state.onDragDelta(deltaY = 105f, edgeThresholdPx = 68f)

        // Downward swap must NOT be reversed synchronously by the upward branch.
        assertEquals(listOf("h1/A", "h1/C", "h1/B"), state.workingOrder)
        assertEquals(5f, state.dragOffsetY, 0.001f)
        assertEquals(1, swapHaptics)
        assertEquals(1, pinCount)

        // High-refresh-rate pointer events arriving BEFORE Compose re-lays out must not undo the swap.
        state.onDragDelta(deltaY = 4f, edgeThresholdPx = 68f)
        assertEquals(listOf("h1/A", "h1/C", "h1/B"), state.workingOrder)
        assertEquals(9f, state.dragOffsetY, 0.001f)
        assertEquals(1, swapHaptics)

        // Compose finishes laying out the new workingOrder.
        snapshot = buildLayout(state.workingOrder!!)
        state.onFrame(edgeThresholdPx = 68f)
        assertEquals(listOf("h1/A", "h1/C", "h1/B"), state.workingOrder)
        assertEquals(9f, state.dragOffsetY, 0.001f)

        state.endDrag(cancelled = false)

        assertNotNull(commit)
        assertEquals(1, commit!!.fromIndex)
        assertEquals(2, commit!!.toIndex)
        assertEquals(initial, commit!!.initial)
        assertEquals(listOf("h1/A", "h1/C", "h1/B"), commit!!.final)
        assertNull(state.draggingItemKey)
        assertNull(state.workingOrder)
    }

    @Test
    fun `dragging middle project up past first project does not reverse before layout sync`() {
        val initial = listOf("h1/A", "h1/B", "h1/C")
        var snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("list_single_h1:unpin", "h1/B", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }

        state.onDragDelta(deltaY = -105f, edgeThresholdPx = 68f)
        assertEquals(listOf("h1/B", "h1/A", "h1/C"), state.workingOrder)
        assertEquals(-5f, state.dragOffsetY, 0.001f)

        // Extra move event before Compose finishes layout must NOT reverse the upward swap either.
        state.onDragDelta(deltaY = -3f, edgeThresholdPx = 68f)
        assertEquals(listOf("h1/B", "h1/A", "h1/C"), state.workingOrder)
        assertEquals(-8f, state.dragOffsetY, 0.001f)

        snapshot = buildLayout(state.workingOrder!!)
        state.onFrame(edgeThresholdPx = 68f)
        state.endDrag(cancelled = false)

        assertEquals(
            CommitRecord(1, 0, initial, listOf("h1/B", "h1/A", "h1/C")),
            commit,
        )
    }

    @Test
    fun `dragging first item down across multiple rows reaches bottom and commits`() {
        val initial = listOf("A", "B", "C", "D")
        var snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "A", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }

        // Step 1: A -> past B
        state.onDragDelta(105f, 68f)
        assertEquals(listOf("B", "A", "C", "D"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        // Step 2: A -> past C
        state.onDragDelta(100f, 68f)
        assertEquals(listOf("B", "C", "A", "D"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        // Step 3: A -> past D
        state.onDragDelta(100f, 68f)
        assertEquals(listOf("B", "C", "D", "A"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        state.endDrag(cancelled = false)
        assertEquals(
            CommitRecord(0, 3, initial, listOf("B", "C", "D", "A")),
            commit,
        )
    }

    @Test
    fun `fast single-delta downward swipe across two rows settles via onFrame without extra pointer move`() {
        val initial = listOf("A", "B", "C", "D")
        var snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "A", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }

        // One large downward drag crossing both B (center 150) and C (center 250) to center 310.
        state.onDragDelta(260f, 68f)
        assertEquals(listOf("B", "A", "C", "D"), state.workingOrder)
        assertEquals(160f, state.dragOffsetY, 0.001f)

        // Frame 1 lays out [B, A, C, D]; onFrame advances A past C automatically.
        snapshot = buildLayout(state.workingOrder!!)
        state.onFrame(68f)
        assertEquals(listOf("B", "C", "A", "D"), state.workingOrder)
        assertEquals(60f, state.dragOffsetY, 0.001f)

        // Frame 2 lays out [B, C, A, D]; A's center (200 + 50 + 60 = 310) is above D's center (350).
        snapshot = buildLayout(state.workingOrder!!)
        state.onFrame(68f)
        assertEquals(listOf("B", "C", "A", "D"), state.workingOrder)

        state.endDrag(cancelled = false)
        assertEquals(CommitRecord(0, 2, initial, listOf("B", "C", "A", "D")), commit)
    }

    @Test
    fun `dragging down then reversing direction up updates order cleanly`() {
        val initial = listOf("A", "B", "C")
        var snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "B", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }

        // Down past C
        state.onDragDelta(110f, 68f)
        assertEquals(listOf("A", "C", "B"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        // Back up past C
        state.onDragDelta(-120f, 68f)
        assertEquals(listOf("A", "B", "C"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        // Continue up past A
        state.onDragDelta(-100f, 68f)
        assertEquals(listOf("B", "A", "C"), state.workingOrder)
        snapshot = buildLayout(state.workingOrder!!)

        state.endDrag(cancelled = false)
        assertEquals(CommitRecord(1, 0, initial, listOf("B", "A", "C")), commit)
    }

    @Test
    fun `variable-height rows with gap preserve exact visual position on downward and upward swaps`() {
        val initial = listOf("A", "B", "C")
        val heights = mapOf("A" to 90, "B" to 80, "C" to 140)
        val gap = 8
        var snapshot = buildLayout(initial, heights = heights, gap = gap)

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "B", initial) { _, _, _, _ -> }

        // B is at 98..178 (center 138), C is at 186..326 (center 256).
        // Drag B down +120 -> visual top = 98 + 120 = 218, visual center = 258 > 256.
        val expectedVisualTopDown = 98f + 120f
        state.onDragDelta(120f, 68f)
        assertEquals(listOf("A", "C", "B"), state.workingOrder)

        // After layout: A(0..90), C(98..238), B(246..326).
        snapshot = buildLayout(state.workingOrder!!, heights = heights, gap = gap)
        val newBSlot = snapshot.visibleItems.first { it.key == "B" }
        assertEquals(246, newBSlot.offset)
        assertEquals(expectedVisualTopDown, newBSlot.offset + state.dragOffsetY, 0.001f)

        // Layout catches up -> must not oscillate back up.
        state.onFrame(68f)
        assertEquals(listOf("A", "C", "B"), state.workingOrder)

        // Now drag B back up by -95 -> visual top = 218 - 95 = 123, visual center = 163 < C.center (168).
        val expectedVisualTopUp = expectedVisualTopDown - 95f
        state.onDragDelta(-95f, 68f)
        assertEquals(listOf("A", "B", "C"), state.workingOrder)

        snapshot = buildLayout(state.workingOrder!!, heights = heights, gap = gap)
        val restoredBSlot = snapshot.visibleItems.first { it.key == "B" }
        assertEquals(98, restoredBSlot.offset)
        assertEquals(expectedVisualTopUp, restoredBSlot.offset + state.dragOffsetY, 0.001f)
    }

    @Test
    fun `non-group LazyColumn headers and other buckets do not break sync or group isolation`() {
        val initial = listOf("h1/A", "h1/B", "h1/C")
        val headers = listOf(
            VerticalDragItemSlot(key = "home_greeting", index = 0, offset = 0, size = 80),
            VerticalDragItemSlot(key = "host_hdr_h1", index = 1, offset = 80, size = 40),
            VerticalDragItemSlot(key = "h1/:none", index = 2, offset = 120, size = 60),
        )
        var snapshot = buildLayout(
            keys = initial,
            startIndex = 3,
            startOffset = 180,
            prefixSlots = headers,
        )

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("list_host_h1:unpin", "h1/B", initial) { _, _, _, _ -> }
        state.onDragDelta(105f, 68f)

        assertEquals(listOf("h1/A", "h1/C", "h1/B"), state.workingOrder)
        assertEquals(
            listOf("h1/A", "h1/C", "h1/B"),
            state.orderedForGroup("list_host_h1:unpin", initial) { it },
        )
        // Other buckets remain untouched.
        val pinned = listOf("h1/P1", "h1/P2")
        assertEquals(
            pinned,
            state.orderedForGroup("list_host_h1:pin", pinned) { it },
        )
    }

    @Test
    fun `releasing immediately after downward swap before next layout pass still commits`() {
        val initial = listOf("h1/A", "h1/B", "h1/C")
        val snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "h1/B", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }
        state.onDragDelta(105f, 68f)
        // Release before layout updates.
        state.endDrag(cancelled = false)

        assertEquals(CommitRecord(1, 2, initial, listOf("h1/A", "h1/C", "h1/B")), commit)
    }

    @Test
    fun `cancelled drag clears state without committing`() {
        val initial = listOf("A", "B", "C")
        val snapshot = buildLayout(initial)
        var committed = false

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "B", initial) { _, _, _, _ -> committed = true }
        state.onDragDelta(105f, 68f)
        state.endDrag(cancelled = true)

        assertEquals(false, committed)
        assertNull(state.draggingItemKey)
        assertNull(state.workingOrder)
        assertEquals(0f, state.dragOffsetY, 0.001f)
        assertEquals(0f, state.overscrollVelocity, 0.001f)
    }

    @Test
    fun `bottom edge auto-scroll triggers downward swap and keeps overscroll projected while awaiting layout`() {
        val initial = listOf("A", "B", "C")
        // Viewport 0..250: B at 100..200, C at 200..300.
        var snapshot = buildLayout(initial, viewportStart = 0, viewportEnd = 250)

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("g", "B", initial) { _, _, _, _ -> }

        // Drag down 45px: B bottom is 245 (> 250 - 68 = 182), triggering downward overscroll.
        state.onDragDelta(45f, edgeThresholdPx = 68f)
        assertTrue(state.overscrollVelocity > 0f)
        assertEquals(initial, state.workingOrder)

        // Simulate list scrolling down by 60px (item offsets shift by -60, consumedY = +60).
        snapshot = buildLayout(initial, startOffset = -60, viewportStart = 0, viewportEnd = 250)
        state.onAutoScrolled(consumedY = 60f, edgeThresholdPx = 68f)

        // B visual center = (-60 + 100) + 50 + (45 + 60) = 195 > C center (-60 + 200 + 50 = 190) -> swaps!
        assertEquals(listOf("A", "C", "B"), state.workingOrder)
        assertTrue(state.overscrollVelocity > 0f)

        // Another delta before layout sync keeps positive bottom-edge overscroll using projected offset.
        state.onDragDelta(2f, edgeThresholdPx = 68f)
        assertEquals(listOf("A", "C", "B"), state.workingOrder)
        assertTrue(state.overscrollVelocity > 0f)

        // If dragged item leaves visible items, overscrollVelocity clears safely.
        snapshot = VerticalDragLayoutSnapshot(emptyList(), 0, 250)
        state.onDragDelta(1f, edgeThresholdPx = 68f)
        assertEquals(0f, state.overscrollVelocity, 0.001f)
    }

    @Test
    fun `committed downward reorder maps cleanly to HostCache moveProject semantics`() {
        val cache = HostCache()
        cache.loadProjects(
            listOf(
                Project(path = "/a", name = "A", order = 0.0, movable = true),
                Project(path = "/b", name = "B", order = 1.0, movable = true),
                Project(path = "/c", name = "C", order = 2.0, movable = true),
            ),
        )
        val initial = listOf("h1//a", "h1//b", "h1//c")
        val snapshot = buildLayout(initial)
        var commit: CommitRecord? = null

        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )

        state.startDrag("list_single_h1:unpin", "h1//b", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }
        state.onDragDelta(105f, 68f)
        state.endDrag(cancelled = false)

        val record = commit!!
        val prefix = "h1/"
        val movedPath = record.initial[record.fromIndex].removePrefix(prefix)
        val beforePath = record.final.getOrNull(record.toIndex + 1)?.removePrefix(prefix)
        assertEquals("/b", movedPath)
        assertNull(beforePath)
        assertTrue(cache.moveProject(movedPath, before = beforePath))
        assertEquals(listOf("/a", "/c", "/b"), cache.projects.map { it.path })
    }

    @Test
    fun `normal release over gap tail header top bar or bottom bar commits while consumed cancel reverts`() {
        // Compose delivers ACTION_CANCEL as !pressed + isConsumed == true; normal release has isConsumed == false.
        assertFalse(shouldCancelDragOnPointerEnd(stillPressed = false, isConsumed = false))
        assertTrue(shouldCancelDragOnPointerEnd(stillPressed = false, isConsumed = true))
        assertTrue(shouldCancelDragOnPointerEnd(stillPressed = true, isConsumed = false))

        val initial = listOf("s1", "s2", "s3")
        // Tail row and header sit outside the draggable group keys; dragging onto top bar / bottom tab bar
        // must stop overscroll once the item reaches its group edge and still commit on release.
        var snapshot = buildLayout(
            keys = initial,
            startOffset = 100,
            viewportStart = 0,
            viewportEnd = 500,
            prefixSlots = listOf(VerticalDragItemSlot(key = "heading:p1", index = 0, offset = 0, size = 100)),
            suffixSlots = listOf(VerticalDragItemSlot(key = "tail:p1", index = 4, offset = 400, size = 44)),
            startIndex = 1,
        )
        var commit: CommitRecord? = null
        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
        )
        state.startDrag("rows:p1", "s1", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }
        // Drag past s2, sync layout, then drag far past s3 onto the tail row & bottom tab bar (y > 500).
        state.onDragDelta(110f, 68f)
        assertEquals(listOf("s2", "s1", "s3"), state.workingOrder)
        snapshot = buildLayout(
            keys = listOf("s2", "s1", "s3"),
            startOffset = 100,
            viewportStart = 0,
            viewportEnd = 500,
            prefixSlots = listOf(VerticalDragItemSlot(key = "heading:p1", index = 0, offset = 0, size = 100)),
            suffixSlots = listOf(VerticalDragItemSlot(key = "tail:p1", index = 4, offset = 400, size = 44)),
            startIndex = 1,
        )
        state.onFrame(68f)
        state.onDragDelta(110f, 68f)
        assertEquals(listOf("s2", "s3", "s1"), state.workingOrder)
        snapshot = buildLayout(
            keys = listOf("s2", "s3", "s1"),
            startOffset = 100,
            viewportStart = 0,
            viewportEnd = 500,
            prefixSlots = listOf(VerticalDragItemSlot(key = "heading:p1", index = 0, offset = 0, size = 100)),
            suffixSlots = listOf(VerticalDragItemSlot(key = "tail:p1", index = 4, offset = 400, size = 44)),
            startIndex = 1,
        )
        state.onFrame(68f)
        // Finger moves onto bottom tab bar (way past viewportEnd=500): already at lastIndex & visible -> no overscroll!
        state.onDragDelta(350f, 68f)
        assertEquals(0f, state.overscrollVelocity, 0.001f)
        state.endDrag(cancelled = shouldCancelDragOnPointerEnd(stillPressed = false, isConsumed = false))
        assertEquals(CommitRecord(0, 2, initial, listOf("s2", "s3", "s1")), commit)

        // Drag s3 up to index 0 and keep moving onto top bar (y < 0): stops upward overscroll and commits on release.
        commit = null
        snapshot = buildLayout(keys = initial, startOffset = 100, viewportStart = 0, viewportEnd = 500)
        state.startDrag("rows:p1", "s3", initial) { from, to, start, end ->
            commit = CommitRecord(from, to, start, end)
        }
        state.onDragDelta(-110f, 68f)
        snapshot = buildLayout(keys = listOf("s1", "s3", "s2"), startOffset = 100, viewportStart = 0, viewportEnd = 500)
        state.onFrame(68f)
        state.onDragDelta(-110f, 68f)
        snapshot = buildLayout(keys = listOf("s3", "s1", "s2"), startOffset = 100, viewportStart = 0, viewportEnd = 500)
        state.onFrame(68f)
        state.onDragDelta(-300f, 68f) // onto top bar above viewportStart
        assertEquals(0f, state.overscrollVelocity, 0.001f)
        state.endDrag(cancelled = shouldCancelDragOnPointerEnd(stillPressed = false, isConsumed = false))
        assertEquals(CommitRecord(2, 0, initial, listOf("s3", "s1", "s2")), commit)
    }

    @Test
    fun `post-drop align loop retries measure-adjust-remeasure up to 5 passes`() = runBlocking {
        // Off-screen on pass 1 (estimated jump), off by 90px on pass 2 (scrollBy), exact on pass 3.
        val offsets = ArrayDeque<Int?>(listOf(null, 510, 420))
        var jumps = 0
        val scrollDeltas = mutableListOf<Float>()
        val passes = runPostDropAlignLoop(
            desiredOffsetPx = 420,
            awaitFrame = { true },
            currentSlotOffset = { offsets.removeFirst() },
            scrollToEstimatedAnchor = { jumps++; true },
            scrollBy = { delta -> scrollDeltas.add(delta); delta },
        )
        assertEquals(3, passes)
        assertEquals(1, jumps)
        assertEquals(listOf(90f), scrollDeltas)

        // Never exceeds MAX_POST_DROP_ALIGN_PASSES (5) even if layout keeps shifting.
        val capped = runPostDropAlignLoop(
            desiredOffsetPx = 420,
            awaitFrame = { true },
            currentSlotOffset = { 600 },
            scrollToEstimatedAnchor = { true },
            scrollBy = { delta -> delta },
        )
        assertEquals(MAX_POST_DROP_ALIGN_PASSES, capped)
    }

    @Test
    fun `heading collapse anchors by collapsed heights and drop re-expansion keeps dropped row on screen`() {
        // Pure math: 10 items (notices=100, headings=60 each), targetIndex=8 at desiredOffset=320 -> (idx=2, scrollOff=40).
        val collapsedHeights = listOf(100, 60, 60, 60, 60, 60, 60, 60, 60, 60)
        assertEquals(2 to 40, computeAnchorScrollPosition(collapsedHeights, targetIndex = 8, desiredOffsetPx = 320))
        // Short list: only 160px above targetIndex=2 < desiredOffset=400 -> clamps to (0, 0).
        assertEquals(0 to 0, computeAnchorScrollPosition(collapsedHeights, targetIndex = 2, desiredOffsetPx = 400))

        // Case 1: Heavy collapse above p8 -> startDrag computes scroll target from collapsed order/heights
        // synchronously (never relying on p8 remaining mounted), and endDrag restores expanded position.
        val initial = listOf("p1", "p2", "p3")
        var snapshot = buildLayout(initial, startOffset = 500, viewportStart = 0, viewportEnd = 1000)
        val scrollRequests = mutableListOf<Pair<Int, Int>>()
        val collapsedLayout = HomeLazyItemsLayout(
            indexByKey = mapOf("p1" to 1, "p2" to 2, "p3" to 3),
            heightsPx = listOf(100, 60, 60, 60),
        )
        // After drop, p1 re-expands with 6 cards (6 * 80px = 480px) above p2!
        val expandedLayout = HomeLazyItemsLayout(
            indexByKey = mapOf("p1" to 1, "p2" to 8, "p3" to 9),
            heightsPx = listOf(100, 60, 80, 80, 80, 80, 80, 80, 60, 60),
        )
        val state = VerticalDragReorderState(
            layoutSnapshot = { snapshot },
            pinViewport = {},
            onStartHaptic = {},
            onSwapHaptic = {},
            requestScrollToPosition = { idx, off -> scrollRequests.add(idx to off) },
        )
        state.setHeadingLayoutResolver { collapsed -> if (collapsed) collapsedLayout else expandedLayout }

        // p2 is at offset 600 before collapsing expanded sections above.
        state.startDrag("projects", "p2", initial, collapseOtherSections = true) { _, _, _, _ -> }
        assertTrue(state.awaitingCollapseCompensation)
        assertEquals(600, state.headingAnchorOffset)
        // Collapsed height above p2 is 100+60=160 < 600 -> immediately requests (0, 0) synchronously!
        assertEquals(listOf(0 to 0), scrollRequests)

        // Deltas arriving before the collapsed frame settles must not trigger premature swaps.
        state.onDragDelta(-200f, 68f)
        assertEquals(initial, state.workingOrder)

        // Simulate sufficient content above (settled at exact 600): zero shortfall, swaps immediately.
        assertEquals(-420f, computeHeadingCollapseScrollDelta(beforeOffset = 600, afterOffset = 180))
        val exact = state.completeCollapseCompensation(settledOffset = 600, minDragAfterShortfallPx = 72f)
        assertEquals(0f, exact.shortfallPx)
        assertEquals(0f, exact.swapGuardPx)
        assertFalse(state.awaitingCollapseCompensation)
        state.onDragDelta(-105f, 68f)
        assertEquals(listOf("p2", "p1", "p3"), state.workingOrder)

        // Release -> sections re-expand; endDrag anchors expanded scroll so p2 stays on screen!
        scrollRequests.clear()
        state.endDrag(cancelled = false)
        assertNotNull(state.pendingDropRestore)
        assertEquals("p2", state.pendingDropRestore?.key)
        // Expanded heights above p2 (index 8) sum to 640px >= drop offset (~595px), so scroll anchors p2 on screen.
        assertEquals(1, scrollRequests.size)
        assertTrue(scrollRequests.single().first >= 0)

        // Case 2: list is too short to scroll back (settled at 280 instead of 600 -> shortfall 320px).
        snapshot = buildLayout(initial, startOffset = 500, viewportStart = 0, viewportEnd = 1000)
        state.startDrag("projects", "p2", initial, collapseOtherSections = true) { _, _, _, _ -> }
        val shortComp = state.completeCollapseCompensation(settledOffset = 280, minDragAfterShortfallPx = 80f)
        assertEquals(320f, shortComp.shortfallPx)
        assertEquals(80f, shortComp.swapGuardPx)
        snapshot = buildLayout(initial, startOffset = 180, viewportStart = 0, viewportEnd = 1000)
        // Small accidental movement (< 80px guard) must NOT swap.
        state.onDragDelta(-60f, 68f)
        assertEquals(initial, state.workingOrder)
        // Deliberate extra drag clears the guard and crosses p1's midpoint -> swaps cleanly.
        state.onDragDelta(-45f, 68f)
        assertEquals(listOf("p2", "p1", "p3"), state.workingOrder)
        state.endDrag(cancelled = true)
    }
}
