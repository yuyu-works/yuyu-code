package com.anzhiyu.yuyucode.android.ui.common

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RichBlockRendererTest {

    private fun mathKey(
        tex: String,
        display: Boolean = false,
        dark: Boolean = false,
        colorHex: String = "#1F1F1F",
        fontSizeCss: Int = 16,
    ): RichRenderKey = RichRenderKey(
        kind = if (display) RichRenderKind.DISPLAY_MATH else RichRenderKind.INLINE_MATH,
        source = tex,
        dark = dark,
        colorHex = colorHex,
        fontSizeCss = fontSizeCss,
        densityBucket = 300,
    )

    private fun diagramKey(code: String, svg: Boolean = false): RichRenderKey = RichRenderKey(
        kind = if (svg) RichRenderKind.SVG else RichRenderKind.MERMAID,
        source = code,
        dark = false,
        densityBucket = 300,
    )

    @Test
    fun `RichRenderLruCache promotes entries on get and enforces entry and byte budgets`() {
        val cache = RichRenderLruCache<String, Int>(
            maxEntries = 4,
            maxBytes = 100L,
            sizeOf = { it.toLong() },
        )

        assertEquals(emptyList<String>(), cache.put("a", 30))
        assertEquals(emptyList<String>(), cache.put("b", 30))
        assertEquals(emptyList<String>(), cache.put("c", 30))
        assertEquals(90L, cache.totalBytes)

        // Touch "a" so "b" becomes least-recently-used.
        assertEquals(30, cache.get("a"))

        // Adding 40 bytes pushes total to 130 > 100, evicting "b" first (leaving 100 bytes).
        val evicted = cache.put("d", 40)
        assertEquals(listOf("b"), evicted)
        assertEquals(100L, cache.totalBytes)
        assertTrue(cache.contains("a"))
        assertFalse(cache.contains("b"))
        assertTrue(cache.contains("c"))
        assertTrue(cache.contains("d"))

        // Updating an existing key recalculates totalBytes without double counting.
        assertEquals(emptyList<String>(), cache.put("d", 20))
        assertEquals(80L, cache.totalBytes)

        // Single oversized entry still remains cached instead of being evicted immediately.
        val evictedAllOthers = cache.put("huge", 500)
        assertEquals(listOf("c", "a", "d"), evictedAllOthers)
        assertEquals(1, cache.size)
        assertEquals(500L, cache.totalBytes)
        assertEquals(500, cache.get("huge"))
    }

    @Test
    fun `RichRenderCacheStore isolates math pool from large diagram entries and scales past 128 formulas`() {
        val store = RichRenderCacheStore(
            maxMathEntries = 512,
            maxMathBytes = 24L * 1024L * 1024L,
            maxDiagramEntries = 4,
            maxDiagramBytes = 8L * 1024L * 1024L,
            sizeOf = { result ->
                when (result) {
                    is RichRenderResult.Failed -> result.errorStart.toLong().coerceAtLeast(256L)
                    is RichRenderResult.Drawn -> estimateRichRenderResultBytes(result)
                }
            },
        )

        // Cache 300 distinct formulas (well above the previous 128-entry cap).
        for (i in 0 until 300) {
            val key = mathKey("x_$i + y_$i", display = i % 5 == 0)
            val evicted = store.put(key, RichRenderResult.Failed(message = "", errorStart = 16_384))
            assertEquals(emptyList<RichRenderKey>(), evicted)
        }
        assertEquals(300, store.mathSize)

        // Fill diagram pool beyond its byte cap; math entries must remain completely untouched.
        for (i in 0 until 6) {
            store.put(diagramKey("graph TD; A$i-->B$i"), RichRenderResult.Failed(message = "", errorStart = 4_000_000))
        }
        assertEquals(300, store.mathSize)
        assertTrue(store.diagramSize <= 2)
        assertNotNull(store.get(mathKey("x_0 + y_0", display = true)))
        assertNotNull(store.get(mathKey("x_299 + y_299", display = false)))
    }

    @Test
    fun `RichRenderQueue coalesces consecutive inline and display math keys up to batch limit`() {
        val queue = RichRenderQueue()
        val keys = (1..10).map { mathKey("a_$it", display = it % 3 == 0) }
        assertTrue(queue.acquireAll(keys) { false })

        val batch1 = queue.pollNextWork(maxMathBatchSize = 4) { false }
        assertEquals(RichRenderWork.MathBatch(keys.subList(0, 4)), batch1)

        val batch2 = queue.pollNextWork(maxMathBatchSize = 4) { false }
        assertEquals(RichRenderWork.MathBatch(keys.subList(4, 8)), batch2)

        val batch3 = queue.pollNextWork(maxMathBatchSize = 4) { false }
        assertEquals(RichRenderWork.MathBatch(keys.subList(8, 10)), batch3)

        assertNull(queue.pollNextWork(maxMathBatchSize = 4) { false })
    }

    @Test
    fun `RichRenderQueue stops batching at diagrams and emits Single for lone math items`() {
        val queue = RichRenderQueue()
        val m1 = mathKey("x")
        val diagram = diagramKey("graph LR; A-->B")
        val m2 = mathKey("y")
        val m3 = mathKey("z")

        queue.acquireAll(listOf(m1, diagram, m2, m3)) { false }

        assertEquals(RichRenderWork.Single(m1), queue.pollNextWork(maxMathBatchSize = 8) { false })
        assertEquals(RichRenderWork.Single(diagram), queue.pollNextWork(maxMathBatchSize = 8) { false })
        assertEquals(RichRenderWork.MathBatch(listOf(m2, m3)), queue.pollNextWork(maxMathBatchSize = 8) { false })
    }

    @Test
    fun `RichRenderQueue drops off-screen released formulas before rendering while keeping active ones`() {
        val queue = RichRenderQueue()
        val offScreen1 = mathKey("\\alpha")
        val offScreen2 = mathKey("\\beta")
        val visible1 = mathKey("\\gamma")
        val visible2 = mathKey("\\delta")

        queue.acquireAll(listOf(offScreen1, offScreen2, visible1, visible2)) { false }
        // Simulate fast scroll disposing off-screen paragraphs before the worker drains.
        queue.releaseAll(listOf(offScreen1, offScreen2))

        val next = queue.pollNextWork(maxMathBatchSize = 24) { false }
        assertEquals(RichRenderWork.MathBatch(listOf(visible1, visible2)), next)
        assertNull(queue.pollNextWork(maxMathBatchSize = 24) { false })
    }

    @Test
    fun `RichRenderQueue preserves order on synchronous release and re-acquire and deduplicates in-flight keys`() {
        val queue = RichRenderQueue()
        val k1 = mathKey("a")
        val k2 = mathKey("b")
        val k3 = mathKey("c")

        queue.acquireAll(listOf(k1, k2)) { false }
        // Simulate streaming recomposition replacing [k1, k2] with [k1, k2, k3] synchronously.
        queue.releaseAll(listOf(k1, k2))
        queue.acquireAll(listOf(k1, k2, k3)) { false }

        val work = queue.pollNextWork(maxMathBatchSize = 2) { false }
        assertEquals(RichRenderWork.MathBatch(listOf(k1, k2)), work)

        // Acquiring an in-flight key again must not re-enqueue a duplicate render.
        assertFalse(queue.acquire(k1, isResolved = false))
        assertEquals(RichRenderWork.Single(k3), queue.pollNextWork(maxMathBatchSize = 2) { false })

        queue.completeWork(listOf(k1, k2, k3))
        assertFalse(queue.hasPending())
    }

    @Test
    fun `RichRenderQueue requeueDeferred preserves order and isolates oversized formulas to Single`() {
        val queue = RichRenderQueue()
        val k1 = mathKey("short_1")
        val wide = mathKey("\\begin{pmatrix}1&2&3&4&5&6&7&8\\end{pmatrix}", display = true)
        val k3 = mathKey("short_3")
        val k4 = mathKey("short_4")

        queue.acquireAll(listOf(k1, wide, k3, k4)) { false }
        val batch = queue.pollNextWork(maxMathBatchSize = 4) { false }
        assertEquals(RichRenderWork.MathBatch(listOf(k1, wide, k3, k4)), batch)

        // k1 finished; wide was oversized; k3 and k4 overflowed the sheet height.
        queue.completeWork(listOf(k1))
        queue.requeueDeferred(listOf(k3, k4), markOversized = false)
        queue.requeueDeferred(listOf(wide), markOversized = true)

        assertEquals(RichRenderWork.Single(wide), queue.pollNextWork(maxMathBatchSize = 4) { false })
        assertEquals(RichRenderWork.MathBatch(listOf(k3, k4)), queue.pollNextWork(maxMathBatchSize = 4) { false })
    }

    @Test
    fun `RichRenderQueue retains untracked demand across deferred requeue until completeWork`() {
        val queue = RichRenderQueue()
        val k1 = mathKey("u_1")
        val k2 = mathKey("u_2")

        assertTrue(queue.requestUntracked(k1, isResolved = false))
        assertTrue(queue.requestUntracked(k2, isResolved = false))

        assertEquals(RichRenderWork.MathBatch(listOf(k1, k2)), queue.pollNextWork(maxMathBatchSize = 4) { false })
        queue.completeWork(listOf(k1))
        queue.requeueDeferred(listOf(k2), markOversized = false)

        assertTrue(queue.isDemanded(k2))
        assertEquals(RichRenderWork.Single(k2), queue.pollNextWork(maxMathBatchSize = 4) { false })
        queue.completeWork(listOf(k2))
        assertFalse(queue.isDemanded(k2))
    }

    @Test
    fun `computeMathBatchSheetLimits bounds physical side and pixel budget across densities`() {
        val densities = listOf(2f, 2.625f, 3f, 3.5f, 4f)
        for (dpr in densities) {
            val sidePx = defaultOffscreenViewportSidePx(dpr)
            val limits = computeMathBatchSheetLimits(
                viewportWidthPx = sidePx,
                viewportHeightPx = sidePx,
                pixelRatio = dpr,
            )
            assertTrue(limits.maxCssWidth in 160..MAX_MATH_BATCH_CSS_WIDTH, "dpr=$dpr width=${limits.maxCssWidth}")
            assertTrue(limits.maxCssHeight in 160..MAX_MATH_BATCH_CSS_HEIGHT, "dpr=$dpr height=${limits.maxCssHeight}")
            val maxPhysicalW = limits.maxCssWidth * dpr
            val maxPhysicalH = limits.maxCssHeight * dpr
            assertTrue(maxPhysicalW <= MAX_MATH_BATCH_SIDE_PX + 1f, "dpr=$dpr maxPhysicalW=$maxPhysicalW")
            assertTrue(maxPhysicalH <= MAX_MATH_BATCH_SIDE_PX + 1f, "dpr=$dpr maxPhysicalH=$maxPhysicalH")
            assertTrue(
                maxPhysicalW.toLong() * maxPhysicalH.toLong() <= MAX_MATH_BATCH_BITMAP_PIXELS + 10_000L,
                "dpr=$dpr pixels=${maxPhysicalW.toLong() * maxPhysicalH.toLong()}",
            )
            assertTrue(maxPhysicalW < sidePx, "dpr=$dpr must fit inside default viewport without resize")
            assertTrue(maxPhysicalH < sidePx, "dpr=$dpr must fit inside default viewport without resize")
        }
    }

    @Test
    fun `computeMathBatchCrop preserves sub-pixel bounds and baseline alignment`() {
        val dpr = 2.625f
        val crop = computeMathBatchCrop(
            leftCss = 100.3f,
            topCss = 50.6f,
            widthCss = 40.2f,
            heightCss = 20.1f,
            baselineCss = 14.5f,
            pixelRatio = dpr,
            sheetWidthPx = 2000,
            sheetHeightPx = 1000,
        )
        assertNotNull(crop)
        crop!!
        assertEquals(263, crop.srcX)
        assertEquals(132, crop.srcY)
        assertEquals(106, crop.widthPx)
        assertEquals(54, crop.heightPx)
        assertEquals(106f / dpr, crop.widthDp, 1e-4f)
        assertEquals(54f / dpr, crop.heightDp, 1e-4f)
        // Baseline in physical sheet coordinates is (50.6 + 14.5) * 2.625 = 170.8875 px;
        // relative to srcY = 132 that is 38.8875 px -> 38.8875 / 2.625 dp.
        assertEquals(38.8875f / dpr, crop.baselineDp, 1e-3f)

        assertNull(
            computeMathBatchCrop(
                leftCss = 0f,
                topCss = 0f,
                widthCss = 0f,
                heightCss = 10f,
                baselineCss = 5f,
                pixelRatio = dpr,
                sheetWidthPx = 100,
                sheetHeightPx = 100,
            ),
        )
    }

    @Test
    fun `shouldWaitForViewportPaint skips redundant sync when viewport already covers required bounds`() {
        assertFalse(
            shouldWaitForViewportPaint(
                viewportResized = false,
                reportedViewportWidthCss = 800f,
                reportedViewportHeightCss = 800f,
                requiredCssWidth = 740f,
                requiredCssHeight = 320f,
            ),
        )
        assertTrue(
            shouldWaitForViewportPaint(
                viewportResized = true,
                reportedViewportWidthCss = 800f,
                reportedViewportHeightCss = 800f,
                requiredCssWidth = 740f,
                requiredCssHeight = 320f,
            ),
        )
        assertTrue(
            shouldWaitForViewportPaint(
                viewportResized = false,
                reportedViewportWidthCss = 400f,
                reportedViewportHeightCss = 800f,
                requiredCssWidth = 740f,
                requiredCssHeight = 320f,
            ),
        )
        assertTrue(
            shouldWaitForViewportPaint(
                viewportResized = false,
                reportedViewportWidthCss = 0f,
                reportedViewportHeightCss = 800f,
                requiredCssWidth = 100f,
                requiredCssHeight = 40f,
            ),
        )
    }

    @Test
    fun `buildMathBatchInvocation serializes escaped LaTeX and mode flags accurately`() {
        val keys = listOf(
            mathKey(tex = "\\frac{a}{b}\n\"quoted\"\u2028", display = false, colorHex = "#1F1F1F", fontSizeCss = 16),
            mathKey(tex = "\\sum_{i=1}^n x_i", display = true, colorHex = "#E9E9EA", fontSizeCss = 18),
        )
        val script = buildMathBatchInvocation(keys, MathBatchSheetLimits(maxCssWidth = 760, maxCssHeight = 365))
        assertTrue(script.startsWith("window.kettuMathBatch(["))
        assertTrue(script.endsWith("],760,365)"))
        assertTrue(script.contains("\"t\":\"\\\\frac{a}{b}\\n\\\"quoted\\\"\\u2028\""))
        assertTrue(script.contains("\"d\":false"))
        assertTrue(script.contains("\"d\":true"))
        assertTrue(script.contains("\"c\":\"#E9E9EA\""))
        assertTrue(script.contains("\"s\":18"))
    }
}
