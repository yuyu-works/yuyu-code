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

internal const val CANVAS_MAX_LIVE_FRAMES = 3
internal const val CANVAS_CAPTURE_RANGE_SCREENS = 1.5
internal const val CANVAS_LIVE_ZOOM_FACTOR = 1.5
internal const val CANVAS_STILL_MAX_WIDTH_PX = 1200
internal const val CANVAS_STILL_MAX_HEIGHT_PX = 3000
internal const val CANVAS_STILL_MIN_EDGE_PX = 64
internal const val CANVAS_STILL_MAX_BYTES = 32L * 1024L * 1024L

internal data class CanvasFrameRect(val index: Int, val x: Double, val y: Double, val width: Double, val height: Double, val eligible: Boolean = true)
internal data class CanvasViewport(val panX: Double, val panY: Double, val zoom: Double, val fitZoom: Double, val width: Double, val height: Double)
internal data class CanvasStillSize(val widthPx: Int, val heightPx: Int)
internal data class CanvasStillByteEntry(val index: Int, val bytes: Long)

internal fun isCanvasFrameVisible(f: CanvasFrameRect, vp: CanvasViewport): Boolean = isCanvasFrameInCaptureRange(f, vp, 0.0)

internal fun isCanvasFrameInCaptureRange(f: CanvasFrameRect, vp: CanvasViewport, buf: Double = CANVAS_CAPTURE_RANGE_SCREENS): Boolean {
    if (vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) return false
    val l = vp.panX + f.x * vp.zoom; val t = vp.panY + f.y * vp.zoom; val r = l + f.width * vp.zoom; val b = t + f.height * vp.zoom
    return if (buf == 0.0) r > 0.0 && l < vp.width && b > 0.0 && t < vp.height
    else r >= -vp.width * buf && l <= vp.width * (1 + buf) && b >= -vp.height * buf && t <= vp.height * (1 + buf)
}

internal fun canvasFrameCenterDistSq(f: CanvasFrameRect, vp: CanvasViewport): Double {
    val dx = vp.panX + (f.x + f.width / 2.0) * vp.zoom - vp.width / 2.0
    val dy = vp.panY + (f.y + f.height / 2.0) * vp.zoom - vp.height / 2.0
    return dx * dx + dy * dy
}

internal fun selectNextCanvasCapture(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, selectedIndex: Int,
    capturedIndices: Set<Int>, failedIndices: Set<Int>, stoppedIndices: Set<Int>, paused: Boolean,
): Int? = if (paused || vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) null else frames
    .filter { it.eligible && it.index != selectedIndex && it.index !in capturedIndices && it.index !in failedIndices && it.index !in stoppedIndices && isCanvasFrameInCaptureRange(it, vp) }
    .minWithOrNull(compareByDescending<CanvasFrameRect> { isCanvasFrameVisible(it, vp) }.thenBy { canvasFrameCenterDistSq(it, vp) }.thenBy { it.index })?.index

internal fun selectLiveCanvasFrames(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, selectedIndex: Int, capturingIndex: Int?,
    failedIndices: Set<Int>, stoppedIndices: Set<Int>, focused: Boolean,
    background: Boolean = false, lowMemory: Boolean = false, maxLive: Int = CANVAS_MAX_LIVE_FRAMES,
): List<Int> {
    if (focused) return emptyList()
    val limit = max(1, maxLive)
    fun ok(i: Int) = i in frames.indices && frames[i].eligible && i !in failedIndices && i !in stoppedIndices
    val live = ArrayList<Int>(limit)
    if (ok(selectedIndex)) live.add(selectedIndex)
    if (!background && !lowMemory && capturingIndex != null && capturingIndex != selectedIndex && ok(capturingIndex) && live.size < limit) live.add(capturingIndex)
    if (!background && !lowMemory && vp.fitZoom > 0.0 && vp.zoom > vp.fitZoom * CANVAS_LIVE_ZOOM_FACTOR && live.size < limit) {
        frames.filter { ok(it.index) && it.index !in live && isCanvasFrameVisible(it, vp) }
            .sortedWith(compareBy<CanvasFrameRect> { canvasFrameCenterDistSq(it, vp) }.thenBy { it.index })
            .take(limit - live.size).forEach { live.add(it.index) }
    }
    return live
}

internal fun selectCanvasStillsToEvict(
    frames: List<CanvasFrameRect>, vp: CanvasViewport, entries: List<CanvasStillByteEntry>,
    maxBytes: Long = CANVAS_STILL_MAX_BYTES, lowMemory: Boolean = false,
): List<Int> {
    val (drop, kept) = entries.partition { val f = frames.getOrNull(it.index); f == null || (lowMemory && !isCanvasFrameVisible(f, vp)) }
    val evict = drop.mapTo(ArrayList()) { it.index }
    var total = kept.sumOf { max(0L, it.bytes) }
    if (total > maxBytes) {
        for (e in kept.sortedWith(compareBy<CanvasStillByteEntry> { isCanvasFrameVisible(frames[it.index], vp) }.thenByDescending { canvasFrameCenterDistSq(frames[it.index], vp) }.thenByDescending { it.index })) {
            if (total <= maxBytes) break
            evict.add(e.index); total -= max(0L, e.bytes)
        }
    }
    return evict
}

internal fun computeCanvasStillSize(
    pageWidth: Double, pageHeight: Double, fitScreenWidthLogical: Double, density: Double,
    maxWidthPx: Int = CANVAS_STILL_MAX_WIDTH_PX, maxHeightPx: Int = CANVAS_STILL_MAX_HEIGHT_PX,
): CanvasStillSize {
    val sw = max(CANVAS_STILL_MIN_EDGE_PX.toDouble(), pageWidth); val sh = max(CANVAS_STILL_MIN_EDGE_PX.toDouble(), pageHeight)
    var w = min(maxWidthPx, max(CANVAS_STILL_MIN_EDGE_PX, (max(1.0, fitScreenWidthLogical) * density.coerceIn(1.0, 4.0) * 2.0).roundToInt()))
    var h = max(CANVAS_STILL_MIN_EDGE_PX, (w * (sh / sw)).roundToInt())
    if (h > maxHeightPx) { w = max(CANVAS_STILL_MIN_EDGE_PX, (w * (maxHeightPx.toDouble() / h)).roundToInt()); h = maxHeightPx }
    return CanvasStillSize(w, h)
}

internal fun planCanvasReconnectRetries(failedIndices: Set<Int>, autoRetriedIndices: Set<Int>): Set<Int> = failedIndices - autoRetriedIndices
internal fun CanvasStillSize.toPreviewSurface(pageWidthCss: Int) = CanvasPreviewSurfaceSize(widthPx, heightPx, ((widthPx * 100f) / pageWidthCss.coerceAtLeast(CANVAS_STILL_MIN_EDGE_PX)).roundToInt().coerceIn(5, 300))

internal fun captureWebViewStill(view: WebView, targetSize: CanvasStillSize): Bitmap? = runCatching {
    val w = targetSize.widthPx.coerceAtLeast(CANVAS_STILL_MIN_EDGE_PX); val h = targetSize.heightPx.coerceAtLeast(CANVAS_STILL_MIN_EDGE_PX)
    Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { bmp ->
        val c = AndroidCanvas(bmp).apply { drawColor(AndroidColor.WHITE) }
        val vw = view.width.coerceAtLeast(1); val vh = view.height.coerceAtLeast(1)
        if (vw != w || vh != h) c.scale(w.toFloat() / vw, h.toFloat() / vh)
        view.draw(c)
    }
}.getOrNull()

internal data class CanvasFramePreviewSpec(
    val pageIndex: Int, val version: Int, val pageFile: String, val targetStillSize: CanvasStillSize,
    val needsStill: Boolean, val retryNonce: Int, val fetchFile: suspend (Int, String) -> ByteArray,
    val onPainted: () -> Unit, val onStillCaptured: (Bitmap) -> Unit, val onFetchFailed: () -> Unit,
)

internal class CanvasStillStore {
    private val bitmaps = LinkedHashMap<Int, Bitmap>()
    private val mainHandler = Handler(Looper.getMainLooper())
    fun put(index: Int, bitmap: Bitmap) { bitmaps.put(index, bitmap)?.takeIf { it !== bitmap }?.let(::recycleLater) }
    fun get(index: Int): Bitmap? = bitmaps[index]?.takeIf { !it.isRecycled }
    fun entries() = bitmaps.entries.map { CanvasStillByteEntry(it.key, it.value.allocationByteCount.toLong()) }
    fun snapshotKeys() = bitmaps.keys.toSet()
    fun evict(indices: List<Int>) = indices.count { bitmaps.remove(it)?.also(::recycleLater) != null } > 0
    fun clearAndRecycle() { val all = bitmaps.values.toList(); bitmaps.clear(); all.forEach(::recycleLater) }
    private fun recycleLater(b: Bitmap) { mainHandler.post { if (!b.isRecycled) b.recycle() } }
}
