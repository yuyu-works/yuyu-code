package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import java.util.concurrent.atomic.AtomicBoolean
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

@Composable
internal fun rememberMcpLoginReceipts(
    host: HostModel,
    routes: MarketRouteCache,
    serverId: String,
    onResult: (McpLoginResult) -> Unit,
): McpLoginReceipts {
    val scope = rememberCoroutineScope()
    val finish by rememberUpdatedState(onResult)
    val logins = remember(host, routes, serverId) {
        McpLoginReceipts(
            hostId = host.id,
            serverId = serverId,
            scope = scope,
            cancelLogin = host::cancelMarketConnect,
            ownsRoute = { host.state.value.marketRoutes === routes },
            onResult = { finish(it) },
        )
    }
    DisposableEffect(logins) {
        // Subscribe before even an immediate device-code start can publish a receipt.
        val events = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            host.channel.events.collect { raw ->
                val obj = raw.payload as? JsonObject ?: return@collect
                MarketConnectionChange.fromEvent(obj)?.let { logins.receive(host.id, it) }
            }
        }
        onDispose {
            events.cancel()
            logins.cancel()
        }
    }
    return logins
}

/**
 * Tracks a single pending MCP OAuth or device-code login session so `market.cancelConnect` is
 * dispatched at most once on [HostModel]'s long-lived scope when the dialog is dismissed or
 * disposed before authentication completes.
 */
internal class PendingMcpLoginHandle(
    val loginId: String,
    private val dispatchCancel: (String) -> Unit,
) {
    private val settled = AtomicBoolean(false)

    /** Marks the login as completed on the host so subsequent disposal skips cancellation. */
    fun markCompleted() {
        settled.set(true)
    }

    /**
     * Dispatches `market.cancelConnect` once if this login has neither completed nor already been
     * cancelled. Safe to call from both explicit dismiss handlers and `DisposableEffect.onDispose`.
     */
    fun cancelIfPending(): Boolean {
        if (loginId.isBlank()) return false
        if (!settled.compareAndSet(false, true)) return false
        dispatchCancel(loginId)
        return true
    }
}

/**
 * Remembers a [PendingMcpLoginHandle] bound to [host] and [loginId] and cancels the pending host
 * login via [HostModel.cancelMarketConnect] if the dialog leaves composition (or switches host /
 * login ID) without [PendingMcpLoginHandle.markCompleted] being called.
 */
@Composable
internal fun rememberPendingMcpLoginHandle(
    host: HostModel,
    loginId: String?,
): PendingMcpLoginHandle? {
    val handle = remember(host, loginId) {
        loginId?.takeIf { it.isNotBlank() }?.let { id ->
            PendingMcpLoginHandle(loginId = id, dispatchCancel = host::cancelMarketConnect)
        }
    }
    DisposableEffect(handle) {
        onDispose {
            handle?.cancelIfPending()
        }
    }
    return handle
}

/** Returns the pending login ID for an interactive [ConnectStart], or `null` when already open. */
internal fun pendingLoginIdFor(connectStart: ConnectStart?): String? = when (connectStart) {
    is ConnectStart.Browser -> connectStart.loginId
    is ConnectStart.Device -> connectStart.loginId
    is ConnectStart.Open, null -> null
}

/** Returns the pending login ID when [stage] is waiting on browser or device-code sign-in. */
internal fun waitingLoginIdFor(stage: McpInstallFlowStage): String? = when (stage) {
    is McpInstallFlowStage.WaitingBrowser -> stage.loginId
    is McpInstallFlowStage.WaitingDevice -> stage.device.loginId
    is McpInstallFlowStage.Configure,
    is McpInstallFlowStage.ConfirmSignIn,
    is McpInstallFlowStage.StartDevice,
    is McpInstallFlowStage.Ready,
    -> null
}
