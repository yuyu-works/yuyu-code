package com.anzhiyu.yuyucode.android.ui.artifacts

import android.app.Application
import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CanvasStillStoreTest {

    private fun rowFrames(count: Int): List<CanvasFrameRect> =
        (0 until count).map { i -> CanvasFrameRect(i, i * 440.0, 0.0, 400.0, 800.0, eligible = true) }

    @Test
    fun storeShrinksBeforeEvictingClearsOnResetAndNeverCallsBitmapRecycle() {
        val store = CanvasStillStore()
        val frames = rowFrames(10)
        val vp = CanvasViewport(panX = 0.0, panY = 50.0, zoom = 0.5, fitZoom = 0.03, width = 700.0, height = 800.0)

        val created = (0 until 4).map { idx ->
            val bmp = Bitmap.createBitmap(400, 800, Bitmap.Config.ARGB_8888)
            store.put(idx * 3, bmp)
            bmp
        }
        val singleBytes = created[0].allocationByteCount.toLong()
        assertTrue(singleBytes > 0L)

        // Over budget (4x > 2.5x): shrink farthest first without evicting.
        val shrinkPlan = planCanvasStillTrim(frames, vp, store.entries(), maxBytes = (singleBytes * 5) / 2, lowMemory = false)
        assertTrue(shrinkPlan.shrink.isNotEmpty())
        assertTrue(shrinkPlan.evict.isEmpty())

        val jobs = store.beginShrinks(shrinkPlan.shrink)
        assertEquals(shrinkPlan.shrink.size, jobs.size)
        // While shrinking is in-flight, a second trim pass must not re-shrink or evict the same entries.
        val midPlan = planCanvasStillTrim(frames, vp, store.entries(), maxBytes = singleBytes / 2, lowMemory = true)
        for ((item, _) in jobs) {
            assertFalse(midPlan.shrink.any { it.index == item.index })
            assertFalse(midPlan.evict.contains(item.index))
        }

        val scaledBitmaps = mutableListOf<Bitmap>()
        for ((item, origBmp) in jobs) {
            val scaled = Bitmap.createScaledBitmap(origBmp, item.widthPx, item.heightPx, true)
            scaledBitmaps.add(scaled)
            assertTrue(store.finishShrink(item.index, origBmp, scaled))
            assertFalse("replacing with scaled bitmap must not recycle original", origBmp.isRecycled)
            assertTrue(store.isShrunk(item.index))
        }

        // Still over an aggressive budget after shrinking -> evicts farthest without recycling.
        val evictPlan = planCanvasStillTrim(frames, vp, store.entries(), maxBytes = singleBytes / 2, lowMemory = false)
        assertTrue(evictPlan.evict.isNotEmpty())
        assertTrue(store.evictOnly(evictPlan.evict))
        for (bmp in created + scaledBitmaps) {
            assertFalse("evicting still must not call Bitmap.recycle()", bmp.isRecycled)
        }

        // Put overwrite and version/sheet clear also never call Bitmap.recycle().
        val replacement = Bitmap.createBitmap(400, 800, Bitmap.Config.ARGB_8888)
        store.put(0, replacement)
        assertFalse(created[0].isRecycled)
        assertFalse(store.isShrunk(0))

        store.clear()
        assertTrue(store.snapshotKeys().isEmpty())
        assertTrue(store.entries().isEmpty())
        assertNull(store.get(0))
        for (bmp in created + scaledBitmaps + listOf(replacement)) {
            assertFalse("clear() must drop references without calling Bitmap.recycle()", bmp.isRecycled)
        }
    }

    @Test
    fun uiHiddenIsNotLowMemoryAndZeroSizedWebViewSkipsCapture() {
        assertFalse(isCanvasLowMemoryTrimLevel(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertFalse(isCanvasLowMemoryTrimLevel(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(isCanvasLowMemoryTrimLevel(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(isCanvasLowMemoryTrimLevel(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(isCanvasLowMemoryTrimLevel(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND))

        val view = View(RuntimeEnvironment.getApplication())
        assertEquals(0, view.width)
        assertEquals(0, view.height)
        assertNull(captureWebViewStill(view, CanvasStillSize(400, 800)))

        view.layout(0, 0, 200, 400)
        val captured = captureWebViewStill(view, CanvasStillSize(200, 400))
        assertNotNull(captured)
        assertEquals(200, captured!!.width)
        assertEquals(400, captured.height)
    }
}
