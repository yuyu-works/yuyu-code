package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException

private val closedWord = Regex("Closed: (\\w+)")

internal fun HostRpcException.desktopReason(): String? {
    if (reason == "rd_owner_disconnected") return reason
    val word = closedWord.matchEntire(hostMessage)?.groupValues?.get(1) ?: return null
    return when (word) {
        "host_disconnected", "kicked_by_owner", "plugin_stopped", "disabled" -> word
        else -> "unknown"
    }
}

/** Only older hosts need probing, and only on the connection that opened this picture. */
internal suspend fun desktopStreamEnd(
    error: HostRpcException?, code: Int?, hasLine: Boolean, readsReplaces: Boolean,
    answers: suspend () -> Boolean,
): RemoteDesktopBinaryInbound.Closed {
    val reason = error?.desktopReason()
    val left = code == 1000 || code == 4404
    val refused = code != null && code in 4400..4499 && !left
    val stopped = reason != null || error?.code == "forbidden" || refused ||
        (!readsReplaces && (left || hasLine) && answers())
    return RemoteDesktopBinaryInbound.Closed(reason, transportDropped = !stopped, routeKind = null)
}

internal fun RemoteDesktopBinaryOpenParams.forHost(readsReplaces: Boolean): RemoteDesktopBinaryOpenParams =
    if (readsReplaces) this else copy(replaces = null)
