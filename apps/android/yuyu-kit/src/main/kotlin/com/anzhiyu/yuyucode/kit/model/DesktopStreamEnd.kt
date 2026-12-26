package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts.Relay

private val closedWord = Regex("Closed: (\\w+)")

internal fun HostRpcException.desktopReason(): String? {
    if (reason == "rd_owner_disconnected") return reason
    val word = closedWord.matchEntire(hostMessage)?.groupValues?.get(1) ?: return null
    return when (word) {
        "host_disconnected", "kicked_by_owner", "plugin_stopped", "disabled", "rd_owner_disconnected" -> word
        else -> "unknown"
    }
}

/** Access can be withdrawn as a stream error even when the underlying socket also breaks. */
internal fun HostRpcException.desktopAccessDenied(): Boolean =
    code in setOf("forbidden", "permission_denied", "unauthorized", "disabled", "restricted") ||
        reason in setOf("permission_denied", "permission_lost", "permissions_missing", "removed", "other_account", "remote_off")

/** The relay wrapper also carries ordinary route failures, including a lost rd.prepared reply. */
internal fun HostRpcException.mayHaveLostSession(): Boolean = when (dataLaneAttempts?.relay) {
    Relay.NODE_FAILED, Relay.NO_ROUTE, Relay.FAILED -> isOfficialRelayRestricted || !desktopAccessDenied()
    null -> !desktopAccessDenied() && code in setOf("unavailable", "host_offline", "timeout")
    else -> false
}

/** Only older hosts need probing, and only on the connection that opened this picture. */
internal suspend fun desktopStreamEnd(
    error: HostRpcException?, code: Int?, hasLine: Boolean, readsReplaces: Boolean,
    answers: suspend () -> Boolean,
): RemoteDesktopBinaryInbound.Closed {
    val reason = error?.desktopReason()
    val left = code == 1000 || code == 4404
    val refused = code != null && code in 4400..4499 && !left
    val stopped = reason != null || error?.desktopAccessDenied() == true || refused ||
        (!readsReplaces && (left || hasLine) && answers())
    return RemoteDesktopBinaryInbound.Closed(reason, transportDropped = !stopped, routeKind = null)
}

internal fun RemoteDesktopBinaryOpenParams.forHost(readsReplaces: Boolean): RemoteDesktopBinaryOpenParams =
    if (readsReplaces) this else copy(replaces = null)
