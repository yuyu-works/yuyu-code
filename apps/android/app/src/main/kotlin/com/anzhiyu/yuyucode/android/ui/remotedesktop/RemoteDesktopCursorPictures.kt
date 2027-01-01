package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorImage
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorImageCache
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/** Decoded custom cursor image ready to draw in [RemoteDesktopCursorOverlay] without rebuilding. */
@Immutable
internal data class RemoteDesktopCursorPicture(
    val id: String,
    val bitmap: ImageBitmap,
    val widthDp: Float,
    val heightDp: Float,
    val hotXDp: Float,
    val hotYDp: Float,
)

/** Pixel rectangle where a custom cursor picture is drawn so its hotspot matches preset cursors. */
internal data class CursorPicturePlacement(
    val leftPx: Int,
    val topPx: Int,
    val widthPx: Int,
    val heightPx: Int,
)

internal fun cursorPicturePlacement(
    viewport: TrackpadViewportState,
    videoRect: VideoCanvasRect,
    density: Float,
    widthDp: Float,
    heightDp: Float,
    hotXDp: Float,
    hotYDp: Float,
): CursorPicturePlacement {
    val (vx, vy) = viewport.desktopToViewportNormalized(viewport.cursorX, viewport.cursorY)
    val px = videoRect.left + vx * videoRect.width
    val py = videoRect.top + vy * videoRect.height
    val widthPx = (widthDp * density).roundToInt().coerceAtLeast(1)
    val heightPx = (heightDp * density).roundToInt().coerceAtLeast(1)
    val leftPx = (px - hotXDp * density).roundToInt()
    val topPx = (py - hotYDp * density).roundToInt()
    return CursorPicturePlacement(leftPx = leftPx, topPx = topPx, widthPx = widthPx, heightPx = heightPx)
}

internal fun decodeRemoteDesktopCursorPicture(image: RemoteDesktopCursorImage): RemoteDesktopCursorPicture? {
    val options = BitmapFactory.Options().apply {
        inScaled = false
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = BitmapFactory.decodeByteArray(image.pngBytes, 0, image.pngBytes.size, options) ?: return null
    if (bitmap.width <= 0 || bitmap.height <= 0) return null
    return RemoteDesktopCursorPicture(
        id = image.id,
        bitmap = bitmap.asImageBitmap(),
        widthDp = image.displayWidthDp,
        heightDp = image.displayHeightDp,
        hotXDp = image.displayHotXDp,
        hotYDp = image.displayHotYDp,
    )
}

/**
 * Owns the session's custom cursor image cache and publishes resolved pictures into [uiState]
 * whenever cursor state changes or a late-arriving image finishes decoding off the main thread.
 */
internal class RemoteDesktopCursorPictures(
    scope: CoroutineScope,
    private val uiState: MutableStateFlow<RemoteDesktopSessionUiState>,
    decodeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    decode: suspend (RemoteDesktopCursorImage) -> RemoteDesktopCursorPicture? = { decodeRemoteDesktopCursorPicture(it) },
) {
    private val lock = Any()
    private var desiredShape: String? = null
    private val cache: RemoteDesktopCursorImageCache<RemoteDesktopCursorPicture> = RemoteDesktopCursorImageCache(
        scope = scope,
        decodeDispatcher = decodeDispatcher,
        decode = decode,
        onChanged = ::sync,
    )

    fun ready(viewerId: String, capabilities: List<String>) {
        cache.ready(viewerId, capabilities)
        sync()
    }

    fun add(image: RemoteDesktopCursorImage) {
        cache.add(image)
    }

    fun cursor(state: RemoteDesktopCursorState): Unit = synchronized(lock) {
        val imageId = state.image.takeIf { cache.enabled }
        val picture = cache.picture(state.visible, imageId)
        val decoding = state.visible && picture == null && cache.isDecoding(imageId)
        uiState.update { cur ->
            val hold = decoding && cur.cursorVisible
            val nextShape = if (hold) cur.cursorShape else state.shape
            val nextPicture = if (hold) cur.cursorPicture else picture
            desiredShape = if (hold) state.shape else null
            if (cur.cursorShape == nextShape &&
                cur.cursorVisible == state.visible &&
                cur.cursorImageId == imageId &&
                cur.cursorPicture === nextPicture
            ) {
                cur
            } else {
                cur.copy(
                    cursorShape = nextShape,
                    cursorVisible = state.visible,
                    cursorImageId = imageId,
                    cursorPicture = nextPicture,
                )
            }
        }
    }

    fun reset(): Unit = synchronized(lock) {
        desiredShape = null
        cache.reset()
        uiState.update { cur ->
            if (cur.cursorImageId == null && cur.cursorPicture == null) cur
            else cur.copy(cursorImageId = null, cursorPicture = null)
        }
    }

    private fun sync(): Unit = synchronized(lock) {
        uiState.update { cur ->
            val imageId = cur.cursorImageId.takeIf { cache.enabled }
            val picture = cache.picture(cur.cursorVisible, imageId)
            val decoding = cur.cursorVisible && picture == null && cache.isDecoding(imageId)
            if (decoding) {
                cur
            } else {
                val nextShape = desiredShape ?: cur.cursorShape
                desiredShape = null
                if (cur.cursorShape == nextShape &&
                    cur.cursorImageId == imageId &&
                    cur.cursorPicture === picture
                ) {
                    cur
                } else {
                    cur.copy(
                        cursorShape = nextShape,
                        cursorImageId = imageId,
                        cursorPicture = picture,
                    )
                }
            }
        }
    }
}
