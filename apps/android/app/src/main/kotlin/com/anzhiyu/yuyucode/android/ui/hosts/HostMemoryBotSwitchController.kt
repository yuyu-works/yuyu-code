package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.kit.model.MemoryOverview

/**
 * Visible state for the computer-wide "Bot memory" switch row on [HostMemoryPage].
 *
 * A `null` result from [HostMemoryBotSwitchController.rowState] means the computer omitted
 * `botEnabled` (older host), so the row stays hidden without guessing a default.
 */
internal data class HostMemoryBotRowState(
    val checked: Boolean,
    val busy: Boolean,
)

/**
 * Per-computer state machine for the independent "Bot memory" switch on [HostMemoryPage].
 *
 * - Shows the row whenever `overview.botEnabled != null`, independent of `overview.enabled`.
 * - Tracks in-flight writes per `hostId`, locking only this row while submitting so rapid taps
 *   never send duplicate requests.
 * - Reloads the overview on success while the same computer is still active, or reverts to the
 *   confirmed overview value and reports the error on failure.
 * - Ignores stale completions or errors if the user switched to another computer mid-request.
 */
internal class HostMemoryBotSwitchController(initialHostId: String) {

    private data class PendingWrite(
        val target: Boolean,
        val token: Long,
    )

    @Volatile
    var activeHostId: String = initialHostId
        private set

    private var nextToken: Long = 0L
    private val pendingByHost = mutableStateMapOf<String, PendingWrite>()

    fun selectHost(hostId: String) {
        activeHostId = hostId
    }

    fun rowState(hostId: String, overview: MemoryOverview?): HostMemoryBotRowState? {
        val confirmed = overview?.botEnabled ?: return null
        val pending = pendingByHost[hostId]
        return HostMemoryBotRowState(
            checked = pending?.target ?: confirmed,
            busy = pending != null,
        )
    }

    fun isBusy(hostId: String): Boolean = pendingByHost.containsKey(hostId)

    fun toggle(
        scope: CoroutineScope,
        hostId: String,
        overview: MemoryOverview?,
        enabled: Boolean,
        setBotEnabled: suspend (Boolean) -> Unit,
        reload: suspend () -> Unit,
        onClearError: () -> Unit,
        onError: (Throwable) -> Unit,
    ): Job? {
        val confirmed = overview?.botEnabled ?: return null
        if (pendingByHost.containsKey(hostId)) return null
        if (confirmed == enabled) return null
        val token = ++nextToken
        pendingByHost[hostId] = PendingWrite(target = enabled, token = token)
        if (activeHostId == hostId) {
            onClearError()
        }
        return scope.launch {
            try {
                setBotEnabled(enabled)
                if (activeHostId == hostId) {
                    reload()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (activeHostId == hostId) {
                    onError(e)
                }
            } finally {
                if (pendingByHost[hostId]?.token == token) {
                    pendingByHost.remove(hostId)
                }
            }
        }
    }
}
