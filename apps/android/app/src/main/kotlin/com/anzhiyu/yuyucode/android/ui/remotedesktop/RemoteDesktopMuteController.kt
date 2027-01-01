package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMuteThere
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal class DesktopMuteChoice(
    val read: () -> Boolean,
    val save: (Boolean) -> Unit,
    val listening: StateFlow<Boolean>? = null,
)

internal fun localizedMuteNotice(notice: RemoteDesktopMuteThere.Notice): String = when (notice) {
    RemoteDesktopMuteThere.Notice.LOCAL ->
        YuyuStrings.t("Someone there changed the sound, so it's no longer muted.")
    RemoteDesktopMuteThere.Notice.UNSUPPORTED ->
        YuyuStrings.t("That computer can't be muted on its own.")
    RemoteDesktopMuteThere.Notice.DENIED ->
        YuyuStrings.t("Take control to mute that computer.")
}

internal class RemoteDesktopMuteController(
    scope: CoroutineScope,
    private val uiState: MutableStateFlow<RemoteDesktopSessionUiState>,
    sound: RemoteDesktopSound?,
    private val clipboardAccess: RemoteDesktopClipboardAccess,
    private val choice: DesktopMuteChoice?,
    private val send: (RemoteDesktopViewerToHostControl.AudioMute) -> Unit,
    private val onToast: (String) -> Unit,
    private val pendingMode: () -> RemoteDesktopMode?,
) {
    private val listeningFlow: StateFlow<Boolean> = choice?.listening ?: sound?.listening ?: MutableStateFlow(false)
    private val state = RemoteDesktopMuteThere(remembered = choice?.read() == true)

    private data class Snapshot(
        val viewerId: String?,
        val capabilities: List<String>,
        val phase: RemoteDesktopSessionUiState.Phase,
        val reconnecting: Boolean,
        val mode: RemoteDesktopMode,
    )

    private var closed: Boolean = false
    private val watchJob: Job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        launch(start = CoroutineStart.UNDISPATCHED) {
            uiState.map {
                Snapshot(it.viewerId, it.capabilities, it.phase, it.reconnecting, it.mode)
            }.distinctUntilChanged().collect { syncNow(autoApply = true) }
        }
        launch(start = CoroutineStart.UNDISPATCHED) {
            listeningFlow.drop(1).collect { syncNow(autoApply = true) }
        }
        launch(start = CoroutineStart.UNDISPATCHED) {
            clipboardAccess.viewOnlyFlow.drop(1).collect { syncNow(autoApply = true) }
        }
    }

    fun close() {
        if (closed) return
        closed = true
        watchJob.cancel()
        if (uiState.value.muteRemote != null) {
            uiState.update { it.copy(muteRemote = null) }
        }
    }

    fun onStatus(status: RemoteDesktopHostToViewerControl.AudioMuteState) {
        if (closed) return
        syncNow(autoApply = false)
        apply(state.onStatus(status))
        syncNow(autoApply = true)
    }

    fun toggle() {
        if (closed) return
        syncNow(autoApply = false)
        apply(state.toggle())
    }

    private fun syncNow(autoApply: Boolean) {
        if (closed) return
        val cur = uiState.value
        val reconnecting = cur.reconnecting || cur.phase !is RemoteDesktopSessionUiState.Phase.Live
        val controlling = cur.viewerId != null &&
            !reconnecting &&
            cur.mode == RemoteDesktopMode.CONTROL &&
            !clipboardAccess.viewOnlyFlow.value &&
            pendingMode() != RemoteDesktopMode.VIEW
        val effect = state.update(
            viewerId = cur.viewerId,
            capabilities = cur.capabilities,
            listening = listeningFlow.value,
            controlling = controlling,
            reconnecting = reconnecting,
            autoApply = autoApply,
        )
        apply(effect)
    }

    private fun apply(effect: RemoteDesktopMuteThere.Effect) {
        if (closed) return
        effect.save?.let { choice?.save?.invoke(it) }
        val panel = state.panelState
        if (uiState.value.muteRemote != panel) {
            uiState.update { it.copy(muteRemote = panel) }
        }
        effect.send?.let { send(RemoteDesktopViewerToHostControl.AudioMute(it)) }
        effect.notice?.let { onToast(localizedMuteNotice(it)) }
    }
}
