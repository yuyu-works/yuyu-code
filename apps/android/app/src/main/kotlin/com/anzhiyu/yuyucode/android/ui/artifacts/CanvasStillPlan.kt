package com.anzhiyu.yuyucode.android.ui.artifacts

import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.view.View
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

internal const val CANVAS_MAX_LIVE_FRAMES = 3
internal const val CANVAS_MAX_AUTO_OPENS = 3
internal const val CANVAS_STILL_MAX_WIDTH_PX = 1200
internal const val CANVAS_LOW_MEMORY_PAUSE_MS = 10_000L

internal data class CanvasFrameRect(
    val index: Int,
    val x: Double,
    val y: Double,
    val width: Double,
    val height: Double,
    val eligible: Boolean = true,
)

internal data class CanvasViewport(
    val panX: Double,
    val panY: Double,
    val zoom: Double,
    val fitZoom: Double,
    val width: Double,
    val height: Double,
)

internal data class CanvasStillSize(val widthPx: Int, val heightPx: Int)

internal data class CanvasStillEntry(
    val index: Int,
    val widthPx: Int,
    val heightPx: Int,
    val bytes: Long,
    val shrunk: Boolean = false,
    val shrinking: Boolean = false,
)

internal data class CanvasStillShrink(val index: Int, val widthPx: Int, val heightPx: Int)
internal data class CanvasStillTrimPlan(val shrink: List<CanvasStillShrink>, val evict: List<Int>)

internal fun isCanvasLowMemoryTrimLevel(level: Int): Boolean =
    level != ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN &&
        level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW

internal fun clampAutoOpenCountForRetry(current: Int, maxAutoOpens: Int = CANVAS_MAX_AUTO_OPENS): Int =
    min(max(0, current), max(0, maxAutoOpens - 1))

internal fun clampCanvasPageIndex(index: Int, pageCount: Int): Int =
    if (pageCount <= 0) 0 else index.coerceIn(0, pageCount - 1)

internal fun isCanvasFrameVisible(f: CanvasFrameRect, vp: CanvasViewport): Boolean =
    isCanvasFrameInCaptureRange(f, vp, 0.0)

internal fun canvasLowMemoryPauseUntil(nowMs: Long, pauseMs: Long = CANVAS_LOW_MEMORY_PAUSE_MS): Long =
    nowMs + max(0L, pauseMs)

internal fun isCanvasLowMemoryPaused(pauseUntilMs: Long, nowMs: Long): Boolean = pauseUntilMs > nowMs

internal fun planCanvasReconnectRetries(failed: Set<Int>, retried: Set<Int>): Set<Int> = failed - retried

private fun isRunnable(frames: List<CanvasFrameRect>, i: Int, failed: Set<Int>, stopped: Set<Int>): Boolean =
    i in frames.indices && frames[i].eligible && i !in failed && i !in stopped

internal fun isCanvasFrameInCaptureRange(f: CanvasFrameRect, vp: CanvasViewport, buf: Double = 1.5): Boolean {
    if (vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) return false
    val l = vp.panX + f.x * vp.zoom
    val t = vp.panY + f.y * vp.zoom
    val r = l + f.width * vp.zoom
    val b = t + f.height * vp.zoom
    return if (buf == 0.0) {
        r > 0.0 && l < vp.width && b > 0.0 && t < vp.height
    } else {
        r >= -vp.width * buf && l <= vp.width * (1.0 + buf) &&
            b >= -vp.height * buf && t <= vp.height * (1.0 + buf)
    }
}

internal fun canvasFrameCenterDistSq(f: CanvasFrameRect, vp: CanvasViewport): Double {
    val dx = vp.panX + (f.x + f.width / 2.0) * vp.zoom - vp.width / 2.0
    val dy = vp.panY + (f.y + f.height / 2.0) * vp.zoom - vp.height / 2.0
    return dx * dx + dy * dy
}

internal fun resolveInFlightCanvasCapture(
    frames: List<CanvasFrameRect>,
    vp: CanvasViewport,
    selectedIndex: Int,
    currentIndex: Int?,
    captured: Set<Int>,
    failed: Set<Int>,
    stopped: Set<Int>,
    softPaused: Boolean,
    hardPaused: Boolean,
    shrunk: Set<Int> = emptySet(),
): Int? = when {
    hardPaused || currentIndex == null || currentIndex == selectedIndex -> null
    !isRunnable(frames, currentIndex, failed, stopped) -> null
    currentIndex in captured && currentIndex !in shrunk -> null
    softPaused -> currentIndex
    currentIndex in shrunk -> if (isCanvasFrameVisible(frames[currentIndex], vp)) currentIndex else null
    isCanvasFrameInCaptureRange(frames[currentIndex], vp) -> currentIndex
    else -> null
}

internal fun selectNextCanvasCapture(
    frames: List<CanvasFrameRect>,
    vp: CanvasViewport,
    selectedIndex: Int,
    captured: Set<Int>,
    failed: Set<Int>,
    stopped: Set<Int>,
    paused: Boolean,
    autoOpenCounts: Map<Int, Int> = emptyMap(),
    maxAutoOpens: Int = CANVAS_MAX_AUTO_OPENS,
    shrunk: Set<Int> = emptySet(),
): Int? {
    if (paused || vp.width <= 0.0 || vp.height <= 0.0 || vp.zoom <= 0.0) return null
    return frames
        .filter {
            it.index != selectedIndex &&
                isRunnable(frames, it.index, failed, stopped) &&
                (autoOpenCounts[it.index] ?: 0) < maxAutoOpens &&
                ((it.index !in captured && isCanvasFrameInCaptureRange(it, vp)) ||
                    (it.index in shrunk && isCanvasFrameVisible(it, vp)))
        }
        .minWithOrNull(
            compareBy<CanvasFrameRect> { it.index in captured }
                .thenByDescending { isCanvasFrameVisible(it, vp) }
                .thenBy { canvasFrameCenterDistSq(it, vp) }
                .thenBy { it.index },
        )
        ?.index
}

internal fun selectLiveCanvasFrames(
    frames: List<CanvasFrameRect>,
    vp: CanvasViewport,
    selectedIndex: Int,
    capturingIndex: Int?,
    failed: Set<Int>,
    stopped: Set<Int>,
    focused: Boolean,
    background: Boolean = false,
    lowMemory: Boolean = false,
    maxLive: Int = CANVAS_MAX_LIVE_FRAMES,
): List<Int> {
    if (focused) return emptyList()
    val limit = max(1, maxLive)
    val live = ArrayList<Int>(limit)
    if (isRunnable(frames, selectedIndex, failed, stopped)) live.add(selectedIndex)
    if (!background && !lowMemory && capturingIndex != null && capturingIndex != selectedIndex &&
        isRunnable(frames, capturingIndex, failed, stopped) && live.size < limit
    ) {
        live.add(capturingIndex)
    }
    if (!background && !lowMemory && vp.fitZoom > 0.0 && vp.zoom > vp.fitZoom * 1.5 && live.size < limit) {
        frames
            .filter { isRunnable(frames, it.index, failed, stopped) && it.index !in live && isCanvasFrameVisible(it, vp) }
            .sortedWith(compareBy<CanvasFrameRect> { canvasFrameCenterDistSq(it, vp) }.thenBy { it.index })
            .take(limit - live.size)
            .forEach { live.add(it.index) }
    }
    return live
}

internal fun planCanvasStillTrim(
    frames: List<CanvasFrameRect>,
    vp: CanvasViewport,
    entries: List<CanvasStillEntry>,
    maxBytes: Long = 32L * 1024L * 1024L,
    lowMemory: Boolean = false,
): CanvasStillTrimPlan {
    val (invalid, valid) = entries.partition { frames.getOrNull(it.index) == null }
    val evict = invalid.mapTo(ArrayList()) { it.index }
    val shrinks = LinkedHashMap<Int, CanvasStillShrink>()
    val ordered = valid.sortedWith(
        compareBy<CanvasStillEntry> { isCanvasFrameVisible(frames[it.index], vp) }
            .thenByDescending { canvasFrameCenterDistSq(frames[it.index], vp) }
            .thenByDescending { it.index },
    ).toMutableList()
    fun shrinkAt(pos: Int, targetW: Int): Long {
        val cur = ordered[pos]
        val w = max(64, targetW)
        if (w >= cur.widthPx) return 0L
        val h = max(64, (cur.heightPx.toDouble() * w / max(1, cur.widthPx)).roundToInt())
        val nextBytes = if (cur.bytes <= 0L) {
            0L
        } else {
            max(
                1L,
                min(
                    cur.bytes,
                    (cur.bytes.toDouble() * max(1L, w.toLong() * h) / max(1L, cur.widthPx.toLong() * cur.heightPx)).roundToLong(),
                ),
            )
        }
        ordered[pos] = cur.copy(widthPx = w, heightPx = h, bytes = nextBytes, shrunk = true)
        shrinks[cur.index] = CanvasStillShrink(cur.index, w, h)
        return max(0L, cur.bytes) - nextBytes
    }
    if (lowMemory) {
        ordered.indices.forEach { i ->
            val cur = ordered[i]
            if (!cur.shrinking && !isCanvasFrameVisible(frames[cur.index], vp) && cur.widthPx > 320) {
                shrinkAt(i, 320)
            }
        }
    }
    var total = ordered.sumOf { max(0L, it.bytes) }
    ordered.indices.forEach { i ->
        val cur = ordered[i]
        if (total > maxBytes && !cur.shrunk && !cur.shrinking) {
            total -= shrinkAt(i, cur.widthPx / 2)
        }
    }
    ordered.forEach { cur ->
        if (total <= maxBytes) return@forEach
        if (cur.shrinking) return@forEach
        evict.add(cur.index)
        shrinks.remove(cur.index)
        total -= max(0L, cur.bytes)
    }
    return CanvasStillTrimPlan(shrinks.values.toList(), evict)
}

internal fun computeCanvasStillSize(
    pageWidth: Double,
    pageHeight: Double,
    fitScreenWidthLogical: Double,
    density: Double,
    maxWidthPx: Int = CANVAS_STILL_MAX_WIDTH_PX,
    maxHeightPx: Int = 3000,
): CanvasStillSize {
    var w = min(maxWidthPx, max(64, (max(1.0, fitScreenWidthLogical) * density.coerceIn(1.0, 4.0) * 2.0).roundToInt()))
    var h = max(64, (w * (max(64.0, pageHeight) / max(64.0, pageWidth))).roundToInt())
    if (h > maxHeightPx) {
        w = max(64, (w * (maxHeightPx.toDouble() / h)).roundToInt())
        h = maxHeightPx
    }
    return CanvasStillSize(w, h)
}

internal fun CanvasStillSize.toPreviewSurface(pageWidthCss: Int): CanvasPreviewSurfaceSize =
    CanvasPreviewSurfaceSize(
        widthPx,
        heightPx,
        ((widthPx * 100f) / pageWidthCss.coerceAtLeast(64)).roundToInt().coerceIn(5, 300),
    )

internal fun captureWebViewStill(view: View, targetSize: CanvasStillSize): Bitmap? {
    if (view.width <= 0 || view.height <= 0) return null
    return runCatching {
        val w = targetSize.widthPx.coerceAtLeast(64)
        val h = targetSize.heightPx.coerceAtLeast(64)
        Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { bmp ->
            val c = AndroidCanvas(bmp).apply { drawColor(AndroidColor.WHITE) }
            if (view.width != w || view.height != h) {
                c.scale(w.toFloat() / view.width, h.toFloat() / view.height)
            }
            view.draw(c)
        }
    }.getOrNull()
}

internal data class CanvasFramePreviewSpec(
    val pageIndex: Int,
    val version: Int,
    val pageFile: String,
    val targetStillSize: CanvasStillSize,
    val needsStill: Boolean,
    val retryNonce: Int,
    val fetchFile: suspend (Int, String) -> ByteArray,
    val onPainted: () -> Unit,
    val onStillCaptured: (Bitmap) -> Unit,
    val onFetchFailed: () -> Unit,
)

internal class CanvasStillStore {
    private data class Record(
        val bitmap: Bitmap,
        val shrunk: Boolean,
        val shrinking: Boolean = false,
        val pendingBytes: Long? = null,
    )

    private val records = LinkedHashMap<Int, Record>()

    fun put(index: Int, bitmap: Bitmap) {
        records[index] = Record(bitmap, shrunk = false)
    }

    fun get(index: Int): Bitmap? = records[index]?.bitmap

    fun isShrunk(index: Int): Boolean = records[index]?.let { it.shrunk && !it.shrinking } == true

    fun snapshotKeys(): Set<Int> = records.keys.toSet()

    fun shrunkKeys(): Set<Int> = records.entries.mapNotNullTo(LinkedHashSet()) { (idx, rec) ->
        if (rec.shrunk && !rec.shrinking) idx else null
    }

    fun entries(): List<CanvasStillEntry> = records.entries.map { (idx, rec) ->
        CanvasStillEntry(
            index = idx,
            widthPx = rec.bitmap.width,
            heightPx = rec.bitmap.height,
            bytes = rec.pendingBytes ?: rec.bitmap.allocationByteCount.toLong(),
            shrunk = rec.shrunk,
            shrinking = rec.shrinking,
        )
    }

    fun evictOnly(indices: Collection<Int>): Boolean {
        var changed = false
        for (idx in indices) {
            if (records.remove(idx) != null) changed = true
        }
        return changed
    }

    fun beginShrinks(items: List<CanvasStillShrink>): List<Pair<CanvasStillShrink, Bitmap>> {
        val started = ArrayList<Pair<CanvasStillShrink, Bitmap>>(items.size)
        for (item in items) {
            val rec = records[item.index] ?: continue
            if (rec.shrinking) continue
            val curPixels = max(1L, rec.bitmap.width.toLong() * rec.bitmap.height.toLong())
            val nextPixels = max(1L, item.widthPx.toLong() * item.heightPx.toLong())
            val curBytes = max(1L, rec.bitmap.allocationByteCount.toLong())
            val estBytes = max(1L, min(curBytes, (curBytes.toDouble() * nextPixels / curPixels).roundToLong()))
            records[item.index] = rec.copy(shrinking = true, pendingBytes = estBytes)
            started.add(item to rec.bitmap)
        }
        return started
    }

    fun finishShrink(index: Int, expectedOriginal: Bitmap, scaled: Bitmap?): Boolean {
        val cur = records[index] ?: return false
        if (cur.bitmap !== expectedOriginal) return false
        if (scaled != null) {
            records[index] = Record(scaled, shrunk = true, shrinking = false)
            return true
        }
        records[index] = cur.copy(shrinking = false, pendingBytes = null)
        return false
    }

    fun clear() {
        records.clear()
    }
}

@Stable
internal class CanvasStillRuntimeState(initialOnline: Boolean) {
    var stillVersion by mutableIntStateOf(0)
    var viewportEpoch by mutableIntStateOf(0)
    var capturingIndex by mutableStateOf<Int?>(null)
    var failedIndices by mutableStateOf<Set<Int>>(emptySet())
    var autoRetriedIndices by mutableStateOf<Set<Int>>(emptySet())
    var stoppedIndices by mutableStateOf<Set<Int>>(emptySet())
    var autoOpenCounts by mutableStateOf<Map<Int, Int>>(emptyMap())
    var retryNonces by mutableStateOf<Map<Int, Int>>(emptyMap())
    var isInteracting by mutableStateOf(false)
    var lowMemoryPaused by mutableStateOf(false)
    var lowMemorySeq by mutableIntStateOf(0)
    var wasHostOnline by mutableStateOf(initialOnline)
    var stableLive by mutableStateOf<Set<Int>>(emptySet())

    fun triggerLowMemory() {
        lowMemoryPaused = true
        lowMemorySeq++
    }

    fun handleHostOnlineChange(isHostOnline: Boolean) {
        val cameOnline = !wasHostOnline && isHostOnline
        wasHostOnline = isHostOnline
        val toRetry = if (cameOnline) planCanvasReconnectRetries(failedIndices, autoRetriedIndices) else emptySet()
        if (toRetry.isNotEmpty()) {
            autoRetriedIndices = autoRetriedIndices + toRetry
            failedIndices = failedIndices - toRetry
            autoOpenCounts = autoOpenCounts + toRetry.associateWith { clampAutoOpenCountForRetry(autoOpenCounts[it] ?: 0) }
            retryNonces = retryNonces + toRetry.associateWith { (retryNonces[it] ?: 0) + 1 }
        }
    }

    fun onStillReady(store: CanvasStillStore, idx: Int, bmp: Bitmap) {
        store.put(idx, bmp)
        stillVersion++
        if (capturingIndex == idx) capturingIndex = null
    }

    fun onFrameOutcome(idx: Int, stopped: Boolean) {
        if (stopped) stoppedIndices = stoppedIndices + idx else failedIndices = failedIndices + idx
        if (capturingIndex == idx) capturingIndex = null
    }

    fun retryManual(idx: Int) {
        failedIndices = failedIndices - idx
        stoppedIndices = stoppedIndices - idx
        autoOpenCounts = autoOpenCounts - idx
        retryNonces = retryNonces + (idx to ((retryNonces[idx] ?: 0) + 1))
    }
}
