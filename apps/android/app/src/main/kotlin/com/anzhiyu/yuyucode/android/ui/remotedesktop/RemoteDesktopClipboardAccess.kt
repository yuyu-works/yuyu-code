package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.View
import android.view.ViewTreeObserver
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal class RemoteDesktopClipboardAccess(
    private val releaseInputs: (keepPasteRepeat: Boolean) -> Unit,
    private val loseFocus: () -> Unit,
    private val interrupt: () -> Unit,
) : ViewTreeObserver.OnWindowFocusChangeListener {
    private var focused by mutableStateOf(true)
    val hasFocus: Boolean get() = focused
    val acceptsInput get() = focused && allowed

    /** Explicit host OS from screen/input callers; falls back to [HostModel] platform metadata. */
    var macHost: Boolean? = null

    fun isMacHost(host: HostModel): Boolean = macHost ?: host.isMacHost()

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        focused = hasFocus
        if (!hasFocus) {
            loseFocus()
            releaseInputs(true)
        }
    }

    @Composable
    fun WatchFocus(view: View) {
        DisposableEffect(view, this) {
            focused = view.hasWindowFocus()
            val observer = view.viewTreeObserver
            observer.addOnWindowFocusChangeListener(this@RemoteDesktopClipboardAccess)
            onDispose {
                if (observer.isAlive) observer.removeOnWindowFocusChangeListener(this@RemoteDesktopClipboardAccess)
            }
        }
    }

    var viewOnly by mutableStateOf(false)
        private set

    private val _viewOnlyFlow = MutableStateFlow(false)
    val viewOnlyFlow: StateFlow<Boolean> = _viewOnlyFlow.asStateFlow()

    private var locked by mutableStateOf(false)
    private var blockedNow: () -> Boolean = { false }
    val allowed get() = !viewOnly && !locked && !blockedNow()

    fun updateLock(value: Boolean, current: () -> Boolean, temporary: Boolean = false) {
        blockedNow = current
        locked = value
        if (value) {
            interrupt()
            releaseInputs(temporary)
        }
    }

    fun setLocalViewOnly(value: Boolean) {
        viewOnly = value
        _viewOnlyFlow.value = value
        if (value) {
            interrupt()
            releaseInputs(false)
        }
    }
}

internal fun HostModel.isMacHost(): Boolean {
    val ui = state.value
    val sys = (ui.hostDetails?.system ?: ui.platform).orEmpty().lowercase()
    return sys.contains("mac") || sys.contains("darwin")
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
