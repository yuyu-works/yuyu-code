package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.ui.marketplace.pendingLoginIdFor
import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange

/** Result of applying a `market.connectionChanged` event to `SessionMcpSignInSheet`. */
internal sealed interface SessionMcpConnectionOutcome {
    data object Ignore : SessionMcpConnectionOutcome
    data object Connected : SessionMcpConnectionOutcome
    data class Failed(val message: String) : SessionMcpConnectionOutcome
}

/** Filters and translates a `market.connectionChanged` event for the active sign-in sheet. */
internal fun reduceSessionMcpConnectionChange(
    serverId: String,
    activeLoginId: String?,
    change: MarketConnectionChange,
    fallbackError: String,
    starting: Boolean = false,
): SessionMcpConnectionOutcome {
    if (change.serverId != serverId) return SessionMcpConnectionOutcome.Ignore
    return when (val conn = change.connection) {
        is MarketConnection.Connected -> SessionMcpConnectionOutcome.Connected
        is MarketConnection.Error -> {
            if (starting && activeLoginId == null) {
                return SessionMcpConnectionOutcome.Ignore
            }
            if (change.loginId != null && change.loginId != activeLoginId) {
                return SessionMcpConnectionOutcome.Ignore
            }
            val msg = conn.message.ifBlank {
                change.error?.takeIf { it.isNotBlank() } ?: fallbackError
            }
            SessionMcpConnectionOutcome.Failed(msg)
        }
        else -> SessionMcpConnectionOutcome.Ignore
    }
}

/** Whether a failed connection event proves [pendingLoginId] already ended on the host. */
internal fun shouldMarkPendingLoginCompletedOnFailure(
    pendingLoginId: String?,
    eventLoginId: String?,
): Boolean = pendingLoginId != null && eventLoginId != null && eventLoginId == pendingLoginId

/** Pure UI state for the session MCP sign-in flow, covering device-code expiry and retry. */
internal data class SessionMcpSignInState(
    val connectStart: ConnectStart? = null,
    val starting: Boolean = false,
    val error: String? = null,
) {
    /** True when the sheet is showing a failed device-code attempt and should offer Retry instead of the expired code. */
    val showsDeviceErrorRetry: Boolean
        get() = connectStart is ConnectStart.Device && !error.isNullOrBlank()

    fun onBeginConnect(): SessionMcpSignInState =
        copy(connectStart = null, starting = true, error = null)

    fun onConnectStarted(started: ConnectStart): SessionMcpSignInState =
        copy(connectStart = started, starting = false, error = null)

    fun onConnectFailed(message: String): SessionMcpSignInState =
        copy(starting = false, error = message)

    fun onConnectionChange(
        serverId: String,
        change: MarketConnectionChange,
        fallbackError: String,
    ): Pair<SessionMcpSignInState, SessionMcpConnectionOutcome> {
        val outcome = reduceSessionMcpConnectionChange(
            serverId = serverId,
            activeLoginId = pendingLoginIdFor(connectStart),
            change = change,
            fallbackError = fallbackError,
            starting = starting,
        )
        val next = when (outcome) {
            SessionMcpConnectionOutcome.Ignore -> this
            SessionMcpConnectionOutcome.Connected -> copy(error = null)
            is SessionMcpConnectionOutcome.Failed -> copy(starting = false, error = outcome.message)
        }
        return next to outcome
    }
}
