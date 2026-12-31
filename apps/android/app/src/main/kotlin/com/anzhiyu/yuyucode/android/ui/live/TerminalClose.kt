package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.model.TerminalTabs
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A failed attach can mark a running shell stale. Only forget a tab once its shell is gone. */
internal suspend fun TerminalClient.closeSessionTerminal(
    tabs: TerminalTabs,
    term: TerminalInfo,
    inSession: Boolean,
    sameConnection: () -> Boolean,
    onError: (Throwable) -> Unit,
): Boolean {
    fun current(): Boolean = sameConnection() && tabs.terminals.any {
        it.id == term.id && it.createdAt == term.createdAt && it.projectPath == term.projectPath && it.sessionId == term.sessionId
    }

    if (!inSession || !current()) return false
    if (term.id !in tabs.stale) {
        val result = runCatchingActive { kill(term.id) }.onFailure(onError)
        if (!current()) return false
        if (result.isSuccess) return true
    }

    // The normal list decoder skips malformed entries. A partial list cannot prove absence.
    val params = buildJsonObject {
        if (term.projectPath.isNotEmpty()) put("projectPath", term.projectPath)
    }
    val list = runCatchingActive { channel.request("terminals.list", params) }
        .onFailure(onError).getOrNull() as? JsonArray ?: return false
    return current() && list.all { item ->
        val id = item.str("id")
        !id.isNullOrBlank() && id != term.id
    }
}
