package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.kit.client.RemoteDesktopClient
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

private fun List<RemoteDesktopDisplay>.matching(id: Int?) =
    singleOrNull { id != null && id >= 0 && it.id == id }

internal data class DesktopOwner(val account: String?, val pairing: Any, val host: String)

internal class RemoteDesktopReturn(private val owner: DesktopOwner? = null, private val now: () -> Long = SystemClock::elapsedRealtime) {
    data class Screen(val id: Int, val index: Int)
    private data class Saved(val owner: DesktopOwner, val left: Long, val display: Screen,
        val zoom: Float, val x: Float, val y: Float, val quality: RemoteDesktopQuality)
    private companion object {
        var last: Saved? = null
        var visit = 0L
    }
    private val page = if (owner == null) 0L else ++visit
    private val saved = last?.takeIf { it.owner == owner && now() - it.left in 0L until 300_000L }
    init { if (owner != null) last = saved }
    val quality = saved?.quality ?: RemoteDesktopQuality.AUTO
    val viewport = mutableStateOf(TrackpadViewportState())
    private var pending = saved?.let { TrackpadViewportState(zoom = it.zoom, panX = it.x, panY = it.y) }
    private var rendered = false
    var follow = true
    var shown: Screen? = saved?.display
        private set
    var manual: Int? = null
    private var asked: Int? = null
    var probe: Job? = null
    var hint = MutableStateFlow<Int?>(null)

    // The status request races the dial. A late answer can only update this dial's hint.
    fun open(scope: CoroutineScope, client: RemoteDesktopClient) {
        manual = null
        follow = shown == null
        asked = null
        val current = MutableStateFlow<Int?>(null)
        hint = current
        probe = if (shown == null) null else scope.launch(start = CoroutineStart.UNDISPATCHED) {
            runCatching { client.status() }.onSuccess { current.value = target(it.displays, -1).takeIf { it >= 0 } }
        }
    }

    private fun target(displays: List<RemoteDesktopDisplay>, active: Int): Int {
        val valid = displays.filter { it.index in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX }
        val preferred = manual ?: active.takeIf { shown == null }
        return (if (preferred != null) valid.find { it.index == preferred } else valid.matching(shown?.id))
            ?.index ?: valid.find { it.primary }?.index ?: valid.firstOrNull()?.index ?: -1
    }

    fun resolve(displays: List<RemoteDesktopDisplay>, active: Int, known: Boolean): Pair<Int, Boolean> {
        probe?.cancel()
        probe = null
        val index = if (known) target(displays, active) else active
        val correction = index.takeIf { it >= 0 && it != active && it != manual }
        val send = correction != null && correction != asked
        asked = correction
        return index to send
    }

    fun displayed(state: RemoteDesktopSessionUiState) {
        val next = state.activeDisplay?.let { Screen(state.displays.matching(it.id)?.id ?: -1, it.index) }
        if (manual == null && next != null && next.id >= 0 && next.id == shown?.id) {
            pending = pending ?: viewport.value
            follow = false
        } else fit()
        manual = null
        shown = next
        rendered = true
    }

    fun fit() {
        pending = null
        follow = true
        viewport.value = viewport.value.resetZoom()
    }

    fun layout(keyboard: DesktopKeyboardPlacement, area: TrackpadViewportArea, trackpad: Boolean) {
        val view = viewport.value
        val restore = pending
        pending = null
        viewport.value = if (restore == null) keyboard.applyBounds(view, area, follow && trackpad)
        else view.copy(area = area, zoom = restore.zoom, panX = restore.panX, panY = restore.panY).normalized()
    }

    fun leave(quality: RemoteDesktopQuality) {
        if (owner == null || visit != page || !rendered) return
        val view = pending ?: viewport.value
        last = shown?.let { Saved(owner, now(), it, view.zoom, view.panX, view.panY, quality) }
    }
}
