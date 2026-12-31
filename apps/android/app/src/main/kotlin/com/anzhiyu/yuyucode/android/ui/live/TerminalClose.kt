package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.model.TerminalTabs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

internal enum class TerminalCloseResult { Gone, Restored, Failed }

internal fun CoroutineScope.launchTerminalAction(pending: MutableSet<String>, id: String, action: suspend () -> Unit) {
    if (!pending.add(id)) return
    launch { action() }.invokeOnCompletion { pending.remove(id) }
}

/** A failed attach can mark a running shell stale. Only forget a tab once its shell is gone. */
internal suspend fun TerminalClient.closeSessionTerminal(
    tabs: TerminalTabs,
    term: TerminalInfo,
    inSession: Boolean,
    sameConnection: () -> Boolean,
    onError: (Throwable) -> Unit,
    stale: Boolean = term.id in tabs.stale,
): TerminalCloseResult {
    fun current(target: TerminalInfo = term): Boolean = sameConnection() && tabs.terminals.any {
        it.id == target.id && it.createdAt == target.createdAt &&
            it.projectPath == target.projectPath && it.sessionId == target.sessionId
    }

    if (!inSession || !sameConnection()) return TerminalCloseResult.Failed
    if (!stale) {
        if (!current()) return TerminalCloseResult.Failed
        val result = runCatchingActive { kill(term.id) }.onFailure(onError)
        if (!current()) return TerminalCloseResult.Failed
        if (result.isSuccess) return TerminalCloseResult.Gone
    }

    // The normal list decoder skips malformed entries. A partial list cannot prove absence.
    val params = buildJsonObject {
        if (term.projectPath.isNotEmpty()) put("projectPath", term.projectPath)
    }
    val list = runCatchingActive { channel.request("terminals.list", params) }
        .onFailure(onError).getOrNull() as? JsonArray ?: return TerminalCloseResult.Failed
    val found = list.firstOrNull { it.str("id") == term.id }
    if (found == null) {
        if (!current() || list.any { it.str("id").isNullOrBlank() }) return TerminalCloseResult.Failed
        return TerminalCloseResult.Gone
    }
    if (!stale) return TerminalCloseResult.Failed
    // A reused id belongs to the new shell. Publish its info without replaying the old action.
    val info = runCatching { YuyuJson.decodeFromJsonElement<TerminalInfo>(found) }.getOrNull()
        ?: return TerminalCloseResult.Failed
    if (!current() && !current(info)) return TerminalCloseResult.Failed
    tabs.upsert(info)
    return TerminalCloseResult.Restored
}
