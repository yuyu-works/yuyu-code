package com.anzhiyu.yuyucode.android.ui.artifacts

import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

internal const val CANVAS_MAX_LIVE_FRAMES = 3
internal const val CANVAS_MAX_AUTO_OPENS = 3
internal const val CANVAS_STILL_MAX_WIDTH_PX = 1200
internal const val CANVAS_LOW_MEMORY_PAUSE_MS = 10_000L

internal data class CanvasFrameRect(val index: Int, val x: Double, val y: Double, val width: Double, val height: Double, val eligible: Boolean = true)
internal data class CanvasViewport(val panX: Double, val panY: Double, val zoom: Double, val fitZoom: Double, val width: Double, val height: Double)
internal data class CanvasStillSize(val widthPx: Int, val heightPx: Int)
internal data class CanvasStillEntry(val index: Int, val widthPx: Int, val heightPx: Int, val bytes: Long, val shrunk: Boolean = false)
internal data class CanvasStillShrink(val index: Int, val widthPx: Int, val heightPx: Int)
internal data class CanvasStillTrimPlan(val shrink: List<CanvasStillShrink>, val evict: List<Int>)

internal fun isCanvasFrameVisible(f: CanvasFrameRect, vp: CanvasViewport) = isCanvasFrameInCaptureRange(f, vp, 0.0)
internal fun canvasLowMemoryPauseUntil(nowMs: Long, pauseMs: Long = CANVAS_LOW_MEMORY_PAUSE_MS) = nowMs + max(0L, pauseMs)
internal fun isCanvasLowMemoryPaused(pauseUntilMs: Long, nowMs: Long) = pauseUntilMs > nowMs
internal fun planCanvasReconnectRetries(failed: Set<Int>, retried: Set<Int>) = failed - retried
private fun isRunnable(frames: List<CanvasFrameRect>, i: Int, failed: Set<Int>, stopped: Set<Int>) =
    i in frames.indices && frames[i].eligible && i !in failed && i !in stopped

internal fun isCanvasFrameInCaptureRange(f: CanvasFrameRect, vp: CanvasViewport, buf: Double = 1.5): Boolean {
    if (vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) return false
    val l = vp.panX + f.x * vp.zoom
    val t = vp.panY + f.y * vp.zoom
    val r = l + f.width * vp.zoom
    val b = t + f.height * vp.zoom
    return if (buf == 0.0) r > 0.0 && l < vp.width && b > 0.0 && t < vp.height
    else r >= -vp.width * buf && l <= vp.width * (1.0 + buf) && b >= -vp.height * buf && t <= vp.height * (1.0 + buf)
}
internal fun canvasFrameCenterDistSq(f: CanvasFrameRect, vp: CanvasViewport): Double {
    val dx = vp.panX + (f.x + f.width / 2.0) * vp.zoom - vp.width / 2.0
    val dy = vp.panY + (f.y + f.height / 2.0) * vp.zoom - vp.height / 2.0
    return dx * dx + dy * dy
}

internal fun resolveInFlightCanvasCapture(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, selectedIndex: Int, currentIndex: Int?,
    captured: Set<Int>, failed: Set<Int>, stopped: Set<Int>, softPaused: Boolean, hardPaused: Boolean,
): Int? = when {
    hardPaused || currentIndex == null || currentIndex == selectedIndex -> null
    !isRunnable(frames, currentIndex, failed, stopped) || currentIndex in captured -> null
    softPaused || isCanvasFrameInCaptureRange(frames[currentIndex], vp) -> currentIndex
    else -> null
}
internal fun selectNextCanvasCapture(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, selectedIndex: Int,
    captured: Set<Int>, failed: Set<Int>, stopped: Set<Int>, paused: Boolean,
    autoOpenCounts: Map<Int, Int> = emptyMap(), maxAutoOpens: Int = CANVAS_MAX_AUTO_OPENS,
): Int? = if (paused || vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) null else frames
    .filter {
        it.index != selectedIndex && isRunnable(frames, it.index, failed, stopped) && it.index !in captured &&
            (autoOpenCounts[it.index] ?: 0) < maxAutoOpens && isCanvasFrameInCaptureRange(it, vp)
    }
    .minWithOrNull(compareByDescending<CanvasFrameRect> { isCanvasFrameVisible(it, vp) }.thenBy { canvasFrameCenterDistSq(it, vp) }.thenBy { it.index })?.index
internal fun selectLiveCanvasFrames(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, selectedIndex: Int, capturingIndex: Int?,
    failed: Set<Int>, stopped: Set<Int>, focused: Boolean,
    background: Boolean = false, lowMemory: Boolean = false, maxLive: Int = CANVAS_MAX_LIVE_FRAMES,
): List<Int> {
    if (focused) return emptyList()
    val limit = max(1, maxLive)
    val live = ArrayList<Int>(limit)
    if (isRunnable(frames, selectedIndex, failed, stopped)) live.add(selectedIndex)
    if (!background && !lowMemory && capturingIndex != null && capturingIndex != selectedIndex &&
        isRunnable(frames, capturingIndex, failed, stopped) && live.size < limit) live.add(capturingIndex)
    if (!background && !lowMemory && vp.fitZoom > 0.0 && vp.zoom > vp.fitZoom * 1.5 && live.size < limit) {
        frames.filter { isRunnable(frames, it.index, failed, stopped) && it.index !in live && isCanvasFrameVisible(it, vp) }
            .sortedWith(compareBy<CanvasFrameRect> { canvasFrameCenterDistSq(it, vp) }.thenBy { it.index })
            .take(limit - live.size).forEach { live.add(it.index) }
    }
    return live
}

internal fun planCanvasStillTrim(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, entries: List<CanvasStillEntry>,
    maxBytes: Long = 32L * 1024L * 1024L, lowMemory: Boolean = false,
): CanvasStillTrimPlan {
    val (invalid, valid) = entries.partition { frames.getOrNull(it.index) == null }
    val evict = invalid.mapTo(ArrayList()) { it.index }
    val shrinks = LinkedHashMap<Int, CanvasStillShrink>()
    val ordered = valid.sortedWith(
        compareBy<CanvasStillEntry> { isCanvasFrameVisible(frames[it.index], vp) }
            .thenByDescending { canvasFrameCenterDistSq(frames[it.index], vp) }.thenByDescending { it.index },
    ).toMutableList()
    fun shrinkAt(pos: Int, targetW: Int): Long {
        val cur = ordered[pos]
        val w = max(64, targetW)
        if (w >= cur.widthPx) return 0L
        val h = max(64, (cur.heightPx.toDouble() * w / max(1, cur.widthPx)).roundToInt())
        val nextBytes = if (cur.bytes <= 0L) 0L else max(1L, min(cur.bytes, (cur.bytes.toDouble() * max(1L, w.toLong() * h) / max(1L, cur.widthPx.toLong() * cur.heightPx)).roundToLong()))
        ordered[pos] = cur.copy(widthPx = w, heightPx = h, bytes = nextBytes, shrunk = true)
        shrinks[cur.index] = CanvasStillShrink(cur.index, w, h)
        return max(0L, cur.bytes) - nextBytes
    }
    if (lowMemory) ordered.indices.forEach { i -> if (!isCanvasFrameVisible(frames[ordered[i].index], vp) && ordered[i].widthPx > 320) shrinkAt(i, 320) }
    var total = ordered.sumOf { max(0L, it.bytes) }
    ordered.indices.forEach { i -> if (total > maxBytes && !ordered[i].shrunk) total -= shrinkAt(i, ordered[i].widthPx / 2) }
    ordered.forEach { cur ->
        if (total <= maxBytes) return@forEach
        evict.add(cur.index)
        shrinks.remove(cur.index)
        total -= max(0L, cur.bytes)
    }
    return CanvasStillTrimPlan(shrinks.values.toList(), evict)
}
internal fun computeCanvasStillSize(
    pageWidth: Double, pageHeight: Double, fitScreenWidthLogical: Double, density: Double,
    maxWidthPx: Int = 1200, maxHeightPx: Int = 3000,
): CanvasStillSize {
    var w = min(maxWidthPx, max(64, (max(1.0, fitScreenWidthLogical) * density.coerceIn(1.0, 4.0) * 2.0).roundToInt()))
    var h = max(64, (w * (max(64.0, pageHeight) / max(64.0, pageWidth))).roundToInt())
    if (h > maxHeightPx) {
        w = max(64, (w * (maxHeightPx.toDouble() / h)).roundToInt())
        h = maxHeightPx
    }
    return CanvasStillSize(w, h)
}
internal fun CanvasStillSize.toPreviewSurface(pageWidthCss: Int) =
    CanvasPreviewSurfaceSize(widthPx, heightPx, ((widthPx * 100f) / pageWidthCss.coerceAtLeast(64)).roundToInt().coerceIn(5, 300))

internal fun captureWebViewStill(view: WebView, targetSize: CanvasStillSize): Bitmap? = runCatching {
    val w = targetSize.widthPx.coerceAtLeast(64)
    val h = targetSize.heightPx.coerceAtLeast(64)
    Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { bmp ->
        val c = AndroidCanvas(bmp).apply { drawColor(AndroidColor.WHITE) }
        if (view.width != w || view.height != h) c.scale(w.toFloat() / view.width.coerceAtLeast(1), h.toFloat() / view.height.coerceAtLeast(1))
        view.draw(c)
    }
}.getOrNull()

internal data class CanvasFramePreviewSpec(
    val pageIndex: Int, val version: Int, val pageFile: String, val targetStillSize: CanvasStillSize,
    val needsStill: Boolean, val retryNonce: Int, val fetchFile: suspend (Int, String) -> ByteArray,
    val onPainted: () -> Unit, val onStillCaptured: (Bitmap) -> Unit, val onFetchFailed: () -> Unit,
)

internal class CanvasStillStore {
    private data class Record(val bitmap: Bitmap, val shrunk: Boolean)
    private val records = LinkedHashMap<Int, Record>()
    private val mainHandler = Handler(Looper.getMainLooper())
    fun put(index: Int, bitmap: Bitmap) { records.put(index, Record(bitmap, false))?.bitmap?.takeIf { it !== bitmap }?.let(::recycleLater) }
    fun get(index: Int) = records[index]?.bitmap?.takeIf { !it.isRecycled }
    fun snapshotKeys() = records.keys.toSet()
    fun entries() = records.entries.mapNotNull { (idx, rec) ->
        if (rec.bitmap.isRecycled) null
        else CanvasStillEntry(idx, rec.bitmap.width, rec.bitmap.height, rec.bitmap.allocationByteCount.toLong(), rec.shrunk)
    }
    fun applyTrim(plan: CanvasStillTrimPlan): Boolean {
        var changed = false
        for (item in plan.shrink) {
            val prev = records[item.index]?.bitmap?.takeIf { !it.isRecycled } ?: continue
            val scaled = runCatching { Bitmap.createScaledBitmap(prev, item.widthPx, item.heightPx, true) }.getOrNull() ?: continue
            records[item.index] = Record(scaled, true)
            if (scaled !== prev) recycleLater(prev)
            changed = true
        }
        for (idx in plan.evict) {
            val removed = records.remove(idx)?.bitmap ?: continue
            recycleLater(removed)
            changed = true
        }
        return changed
    }
    fun clearAndRecycle() {
        records.values.forEach { recycleLater(it.bitmap) }
        records.clear()
    }
    private fun recycleLater(bitmap: Bitmap) = mainHandler.post { if (!bitmap.isRecycled) bitmap.recycle() }
}
