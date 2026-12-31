package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode

internal class RemoteDesktopClipboardAccess(private val interrupt: () -> Unit) {
    var viewOnly by mutableStateOf(false)
        private set

    private var locked = false
    private var blockedNow: () -> Boolean = { false }
    val allowed get() = !viewOnly && !locked && !blockedNow()

    fun updateLock(value: Boolean, current: () -> Boolean) {
        blockedNow = current
        locked = value
        if (value) interrupt()
    }

    fun setLocalViewOnly(value: Boolean) {
        viewOnly = value
        if (value) interrupt()
    }
}

internal fun RemoteDesktopSessionController.onToggleViewOnly(denied: () -> Unit, toggled: (Boolean) -> Unit) {
    val session = uiState.value
    val watching = session.mode == RemoteDesktopMode.VIEW
    val occupied = !session.activeController?.deviceName.isNullOrBlank()
    if (watching && occupied && !clipboardAccess.viewOnly) return denied()
    clipboardAccess.setLocalViewOnly(!clipboardAccess.viewOnly && !watching)
    toggled(clipboardAccess.viewOnly)
    if (watching && !occupied) requestControl()
}
