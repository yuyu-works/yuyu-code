package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.client.RemoteDesktopClient
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

private fun List<RemoteDesktopDisplay>.matching(id: Int?) =
    singleOrNull { id != null && id >= 0 && it.id == id }

internal class RemoteDesktopReturn {
    var shown: RemoteDesktopDisplay? = null
        private set
    private var manual: Int? = null
    fun select(index: Int) {
        manual = index
        asked = index
    }
    var waiting = false
        private set
    var probe: Job? = null
    var hint = MutableStateFlow<Int?>(null)
        private set
    private var asked: Int? = null

    // The status request races the dial. A late answer can only update this dial's hint.
    fun open(scope: CoroutineScope, client: RemoteDesktopClient) {
        manual = null
        asked = null
        waiting = shown != null
        val current = MutableStateFlow<Int?>(null)
        hint = current
        if (waiting) probe = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            runCatching { client.status() }.onSuccess { current.value = target(it.displays, -1).takeIf { it >= 0 } }
        }
    }

    private fun target(displays: List<RemoteDesktopDisplay>, active: Int): Int {
        val valid = displays.filter { it.index in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX }
        val preferred = manual ?: active.takeIf { shown == null }
        return (if (preferred != null) valid.find { it.index == preferred } else valid.matching(shown?.id))
            ?.index ?: valid.find { it.primary }?.index ?: valid.firstOrNull()?.index ?: -1
    }

    fun resolve(displays: List<RemoteDesktopDisplay>, active: Int, known: Boolean): Int {
        probe?.cancel()
        waiting = false
        return if (known) target(displays, active) else active
    }

    fun correct(index: Int, active: Int): Boolean {
        val next = index.takeIf { it >= 0 && it != active }
        val send = next != null && next != asked
        asked = next
        return send
    }

    fun displayed(state: RemoteDesktopSessionUiState) {
        manual = null
        shown = state.activeDisplay?.let { state.displays.matching(it.id) ?: it.copy(id = -1) }
    }
}
