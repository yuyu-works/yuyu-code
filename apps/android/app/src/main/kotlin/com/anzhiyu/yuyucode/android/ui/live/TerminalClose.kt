package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.ui.terminal.TerminalGridSize
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.terminal.TerminalEmulator
import com.anzhiyu.yuyucode.kit.terminal.TerminalSurfaceTracker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal fun CoroutineScope.launchTerminalAction(pending: MutableSet<String>, id: String, action: suspend () -> Unit) {
    if (!pending.add(id)) return
    launch { action() }.invokeOnCompletion { pending.remove(id) }
}

/** Closing a stale tab is local, even when the computer is offline. */
internal suspend fun TerminalClient.closeSessionTerminal(
    surface: TerminalSurfaceTracker,
    term: TerminalInfo,
    inSession: Boolean,
    sameConnection: () -> Boolean,
    onError: (Throwable) -> Unit,
    staleAtClick: Boolean = term.id in surface.tabs.stale,
): Boolean {
    val tabs = surface.tabs
    fun sameTab() = tabs.terminals.any {
        it.id == term.id && it.createdAt == term.createdAt &&
            it.projectPath == term.projectPath && it.sessionId == term.sessionId
    }

    if (!inSession || !sameTab()) return false
    if (!staleAtClick && term.id !in tabs.stale) {
        if (!sameConnection()) return false
        val killed = runCatchingActive { kill(term.id) }.onFailure(onError)
        if (!sameConnection() || !sameTab()) return false
        if (killed.isFailure) {
            // The normal list decoder skips malformed entries. A partial list cannot prove absence.
            val params = buildJsonObject {
                if (term.projectPath.isNotEmpty()) put("projectPath", term.projectPath)
            }
            val list = runCatchingActive { channel.request("terminals.list", params) }
                .onFailure(onError).getOrNull() as? JsonArray ?: return false
            if (!sameConnection() || !sameTab()) return false
            for (item in list) {
                val id = item.str("id")
                if (id.isNullOrBlank() || id == term.id) return false
            }
        }
    }
    surface.remove(term.id)
    return true
}

internal suspend fun TerminalClient.replaceStaleTerminal(
    surface: TerminalSurfaceTracker, term: TerminalInfo,
    projectPath: String, sessionId: String, grid: TerminalGridSize?,
): TerminalInfo? {
    if (term.id !in surface.tabs.stale) return null
    val created = create(
        projectPath = term.projectPath.ifEmpty { projectPath },
        cols = grid?.cols ?: TerminalEmulator.DEFAULT_COLS,
        rows = grid?.rows ?: TerminalEmulator.DEFAULT_ROWS,
        sessionId = term.sessionId ?: sessionId,
    )
    surface.remove(term.id)
    surface.tabs.upsert(created)
    return created
}
