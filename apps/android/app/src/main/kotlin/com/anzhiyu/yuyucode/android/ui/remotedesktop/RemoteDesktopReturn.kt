package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow

private fun List<RemoteDesktopDisplay>.matching(id: Long?) = singleOrNull { it.id >= 0 && it.id == id }

internal val accountChanged = RemoteDesktopSessionUiState.Phase.Closed("account_changed")
internal data class DesktopOwner(val account: String?, val pairing: Any, val host: String)
private data class Saved(val owner: DesktopOwner, val left: Long, val display: RemoteDesktopReturn.Screen,
    val zoom: Float, val x: Float, val y: Float, val quality: RemoteDesktopQuality)
private var last: Saved? = null
private var visit = 0L

internal class RemoteDesktopReturn(
    val owner: DesktopOwner? = null,
    private val currentAccount: () -> String? = { owner?.account },
    private val now: () -> Long = SystemClock::elapsedRealtime,
) {
    val sameAccount get() = owner?.account == currentAccount()
    data class Screen(val id: Long, val index: Int)
    private val page = if (owner == null) 0L else ++visit
    private val saved = last?.takeIf { it.owner == owner && now() - it.left in 0L until 300_000L }
        .also { if (owner != null) last = it }
    val quality = saved?.quality ?: RemoteDesktopQuality.AUTO
    val viewport = mutableStateOf(TrackpadViewportState())
    private var pending = saved?.let { TrackpadViewportState(zoom = it.zoom, panX = it.x, panY = it.y) }
    private var rendered = false
    private var enumerated = false
    var follow = true
    var shown: Screen? = saved?.display
        private set
    var manual: Int? = null
    private var asked: Int? = null
    var probe: Job? = null
    lateinit var hint: MutableStateFlow<Int?>

    // Each open has its own hint. A late status reply cannot change a later dial.
    fun open() = MutableStateFlow<Int?>(null).also {
        hint = it
        manual = null
        asked = null
        follow = shown == null
    }

    fun target(displays: List<RemoteDesktopDisplay>, active: Int): Int {
        val valid = displays.filter { it.index in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX }
        val preferred = manual ?: active.takeIf { shown == null }
        return (if (preferred != null) valid.find { it.index == preferred } else valid.matching(shown?.id))
            ?.index ?: valid.find { it.primary }?.index ?: valid.firstOrNull()?.index ?: -1
    }

    fun resolve(displays: List<RemoteDesktopDisplay>, active: Int, known: Boolean): Pair<Int, Boolean> {
        probe?.cancel()
        probe = null
        if (displays.any { it.index in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX }) enumerated = true
        val index = if (known && enumerated) target(displays, active) else active
        val correction = index.takeIf { it >= 0 && it != active && it != manual }
        val send = correction != null && correction != asked
        asked = correction
        return index to send
    }

    fun displayed(state: RemoteDesktopSessionUiState) {
        val next = state.activeDisplay?.let { Screen(state.displays.matching(it.id)?.id ?: -1L, it.index) }
        if (manual != null || next == null || next.id < 0 || next.id != shown?.id) fit() else {
            follow = false
            pending = pending ?: viewport.value
        }
        manual = null
        shown = next
        rendered = true
    }

    fun fit() {
        pending = null
        viewport.value = viewport.value.resetZoom()
    }

    fun cursor(update: RemoteDesktopCursorState, trackpad: Boolean) {
        viewport.value = viewport.value.withRemoteCursor(update.x.toFloat(), update.y.toFloat(), follow && trackpad)
    }

    fun layout(keyboard: DesktopKeyboardPlacement, area: TrackpadViewportArea, trackpad: Boolean) {
        val view = viewport.value
        val restore = pending.also { pending = null }
        viewport.value = if (restore == null) keyboard.applyBounds(view, area, follow && trackpad)
        else view.copy(area = area, zoom = restore.zoom, panX = restore.panX, panY = restore.panY).normalized()
    }

    fun discard() {
        if (page == visit) last = null
        rendered = false
        shown = null
        fit()
    }

    fun leave(quality: RemoteDesktopQuality) {
        if (!sameAccount) return discard()
        if (owner == null || visit != page || !rendered) return
        val view = pending ?: viewport.value
        last = shown?.let { Saved(owner, now(), it, view.zoom, view.panX, view.panY, quality) }
    }
}
