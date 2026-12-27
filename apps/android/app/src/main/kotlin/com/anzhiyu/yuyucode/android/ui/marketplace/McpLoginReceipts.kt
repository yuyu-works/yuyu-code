package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal sealed interface McpLoginResult {
    data class Connected(val account: String?) : McpLoginResult
    data class Failed(val message: String?) : McpLoginResult
    data object TimedOut : McpLoginResult
}

/** Owned by one sheet on the UI dispatcher. A saved connection is not a login receipt. */
internal class McpLoginReceipts(
    private val hostId: String,
    private val serverId: String,
    private val scope: CoroutineScope,
    private val cancelLogin: (String) -> Unit,
    private val onResult: (McpLoginResult) -> Unit,
) {
    private var current: Attempt? = null

    fun begin(): Attempt {
        cancel()
        return Attempt().also { current = it }
    }

    // A reconnect can also enter the sheet directly at the browser or device-code step.
    fun attach(loginId: String): Boolean =
        current?.loginId != loginId && begin().bind(loginId)

    fun waiting(loginId: String): Attempt? =
        current?.takeIf { it.loginId == loginId && it.isWaiting }

    fun receive(sourceHostId: String, change: MarketConnectionChange) {
        if (sourceHostId != hostId || change.serverId != serverId) return
        val id = change.loginId?.takeIf { it.isNotBlank() } ?: return
        current?.receive(id, change)
    }

    fun cancel() {
        val previous = current
        current = null
        previous?.stop()
    }

    inner class Attempt {
        private val early = linkedMapOf<String, MarketConnectionChange>()
        private var handle: PendingMcpLoginHandle? = null
        private var timeout: Job? = null
        val loginId: String? get() = handle?.loginId
        val isCurrent: Boolean get() = current === this
        val isWaiting: Boolean get() = isCurrent && timeout != null

        /** True only when the caller should still show an interactive sign-in step. */
        fun bind(id: String): Boolean {
            if (!isCurrent) {
                if (id.isNotBlank() && current?.loginId != id) cancelLogin(id)
                return false
            }
            handle = PendingMcpLoginHandle(id, cancelLogin)
            val receipt = early[id]
            early.clear()
            if (id.isBlank()) {
                onResult(McpLoginResult.Failed(null))
                return false
            }
            if (receipt != null) {
                finish(receipt)
                return false
            }
            timeout = scope.launch {
                delay(5 * 60_000L)
                if (isWaiting) {
                    stop()
                    onResult(McpLoginResult.TimedOut)
                }
            }
            return true
        }

        internal fun receive(id: String, change: MarketConnectionChange) {
            if (handle == null) {
                // Only buffer during market.connect. Keep the first terminal event for each ID.
                if (early.size < 32) early.putIfAbsent(id, change)
            } else if (id == loginId && isWaiting) {
                finish(change)
            }
        }

        private fun finish(change: MarketConnectionChange) {
            handle?.markCompleted()
            stop()
            val connection = change.connection
            // Older hosts can report a denial alongside the still-connected previous account.
            onResult(
                when {
                    change.error != null -> McpLoginResult.Failed(change.error)
                    connection is MarketConnection.Connected -> McpLoginResult.Connected(connection.account)
                    connection is MarketConnection.Error -> McpLoginResult.Failed(connection.message)
                    connection is MarketConnection.NeedsReconnect -> McpLoginResult.Failed(connection.reason)
                    else -> McpLoginResult.Failed(null)
                },
            )
        }

        internal fun stop() {
            early.clear()
            timeout?.cancel()
            timeout = null
            handle?.cancelIfPending()
        }
    }
}
