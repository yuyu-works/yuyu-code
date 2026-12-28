package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Filters raw `ConnectivityManager.NetworkCallback` events so initial registration callbacks,
 * duplicate `onAvailable` calls for the same network handle, unchanged `LinkProperties` renewals,
 * and stale callbacks for superseded networks do not evict HTTP pools or interrupt
 * cold-start relay dials.
 *
 * Link-property changes that arrive inside the post-transition debounce window (for example a VPN
 * tunnel or DNS switch right after Wi-Fi recovery) are coalesced into a single deferred retry
 * instead of overwriting the baseline and getting dropped. Cold-start DHCP address/DNS completion
 * on the initial network within the first debounce window updates the baseline quietly so startup
 * dials are never disrupted.
 */
internal class NetworkTransitionFilter(
    private val initialNetworkHandle: Long?,
    initialCellularOnly: Boolean?,
    private val debounceMs: Long = DEFAULT_DEBOUNCE_MS,
) {
    enum class Transition {
        /** No real network transition occurred; callers must leave connections intact. */
        NONE,

        /** The active default network was lost. */
        LOST,

        /** The active default network's transport or link properties materially changed. */
        CHANGED,

        /** A new default network became available (initial offline recovery or network handoff). */
        RECOVERED,
    }

    data class Decision(
        val transition: Transition,
        val cellularOnly: Boolean?,
        val generation: Long,
        val stale: Boolean = false,
        val retryAfterMs: Long? = null,
    )

    private var generation = 0L
    private var activeNetworkHandle: Long? = initialNetworkHandle
    private var sawInitialAvailable: Boolean = false
    private var inInitialRegistrationWindow: Boolean = initialNetworkHandle != null
    private var lastCellularOnly: Boolean? = initialCellularOnly
    private var lastNotifyAtMs: Long? = null
    private var lastLinkFingerprint: String? = null

    private var pendingChange: Boolean = false
    private var pendingLinkFingerprint: String? = null
    private var pendingCellularOnly: Boolean? = initialCellularOnly
    private var pendingNotifyAtMs: Long = 0L

    fun hasPendingChange(): Boolean = synchronized(this) { pendingChange }

    private fun decision(transition: Transition, stale: Boolean = false, retryAfterMs: Long? = null): Decision {
        if (transition != Transition.NONE) generation++
        return Decision(transition, lastCellularOnly, generation, stale, retryAfterMs)
    }

    // A queued handoff can learn its own transport, but never borrow the next network's.
    @Synchronized
    fun forDelivery(decision: Decision): Decision? {
        if (decision.stale || decision.generation != generation) return null
        if (decision.cellularOnly == lastCellularOnly) return decision
        if (decision.transition == Transition.NONE) return null
        return decision.copy(cellularOnly = lastCellularOnly)
    }

    fun onAvailable(networkHandle: Long, cellularOnly: Boolean?, nowMs: Long): Decision = synchronized(this) {
        if (!sawInitialAvailable && initialNetworkHandle != null && networkHandle == initialNetworkHandle) {
            sawInitialAvailable = true
            if (cellularOnly != null) lastCellularOnly = cellularOnly
            lastNotifyAtMs = nowMs
            return@synchronized decision(Transition.NONE)
        }
        sawInitialAvailable = true
        if (activeNetworkHandle == networkHandle) {
            return@synchronized updateCapabilities(cellularOnly ?: lastCellularOnly, nowMs)
        }
        clearPendingLocked()
        activeNetworkHandle = networkHandle
        lastLinkFingerprint = null
        lastCellularOnly = cellularOnly
        lastNotifyAtMs = nowMs
        inInitialRegistrationWindow = false
        decision(Transition.RECOVERED)
    }

    fun onLost(networkHandle: Long, nowMs: Long): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        sawInitialAvailable = true
        clearPendingLocked()
        activeNetworkHandle = null
        lastLinkFingerprint = null
        lastCellularOnly = null
        lastNotifyAtMs = nowMs
        inInitialRegistrationWindow = false
        decision(Transition.LOST)
    }

    fun onCapabilitiesChanged(networkHandle: Long, cellularOnly: Boolean?, nowMs: Long): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        updateCapabilities(cellularOnly, nowMs)
    }

    private fun staleDecision() = decision(Transition.NONE, stale = true)

    // Learning the type for the first time is not a change of transport.
    private fun updateCapabilities(cellularOnly: Boolean?, nowMs: Long): Decision {
        val previous = lastCellularOnly
        lastCellularOnly = cellularOnly
        if (previous == null || cellularOnly == null || previous == cellularOnly) {
            return decision(Transition.NONE)
        }
        lastNotifyAtMs = nowMs
        pendingLinkFingerprint?.let { lastLinkFingerprint = it }
        clearPendingLocked()
        inInitialRegistrationWindow = false
        return decision(Transition.CHANGED)
    }

    fun onLinkPropertiesChanged(
        networkHandle: Long,
        linkFingerprint: String?,
        cellularOnly: Boolean?,
        nowMs: Long,
    ): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        // A snapshot lookup can fail even after the current network reported its capabilities.
        val currentType = cellularOnly ?: lastCellularOnly
        val sameLink = linkFingerprint == lastLinkFingerprint
        val flipped = lastCellularOnly != null && currentType != lastCellularOnly
        if (linkFingerprint != null && (lastLinkFingerprint == null || (sameLink && !flipped))) {
            lastLinkFingerprint = linkFingerprint
            clearPendingLocked()
            if (lastNotifyAtMs == null && inInitialRegistrationWindow) lastNotifyAtMs = nowMs
            return@synchronized updateCapabilities(currentType, nowMs)
        }
        val lastAt = lastNotifyAtMs
        if (lastAt != null && (nowMs - lastAt) in 0L until debounceMs) {
            if (inInitialRegistrationWindow &&
                initialNetworkHandle != null &&
                activeNetworkHandle == initialNetworkHandle &&
                currentType == lastCellularOnly
            ) {
                // Cold-start DHCP/IPv6 completion on the initial network only refines the baseline.
                if (linkFingerprint != null) lastLinkFingerprint = linkFingerprint
                clearPendingLocked()
                return@synchronized decision(Transition.NONE)
            }
            pendingChange = true
            pendingLinkFingerprint = linkFingerprint
            pendingCellularOnly = currentType
            pendingNotifyAtMs = lastAt + debounceMs
            val retryAfterMs = (pendingNotifyAtMs - nowMs).coerceAtLeast(1L)
            return@synchronized decision(Transition.NONE, retryAfterMs = retryAfterMs)
        }
        clearPendingLocked()
        if (linkFingerprint != null) lastLinkFingerprint = linkFingerprint
        lastCellularOnly = currentType
        lastNotifyAtMs = nowMs
        inInitialRegistrationWindow = false
        decision(Transition.CHANGED)
    }

    /**
     * Evaluates a previously debounced link change once its scheduled debounce delay elapses.
     * Emits [Transition.CHANGED] only if the pending link fingerprint or cellular flag still
     * differs from the last notified state.
     */
    fun onDebounceElapsed(nowMs: Long): Decision = synchronized(this) {
        if (!pendingChange) {
            return@synchronized decision(Transition.NONE)
        }
        if (nowMs < pendingNotifyAtMs) {
            val remainingMs = (pendingNotifyAtMs - nowMs).coerceAtLeast(1L)
            return@synchronized decision(Transition.NONE, retryAfterMs = remainingMs)
        }
        val fp = pendingLinkFingerprint
        val cellular = pendingCellularOnly ?: lastCellularOnly
        val linkChanged = fp == null || fp != lastLinkFingerprint
        val cellularChanged = cellular != lastCellularOnly
        clearPendingLocked()
        if (!linkChanged && !cellularChanged) {
            return@synchronized decision(Transition.NONE)
        }
        if (fp != null) lastLinkFingerprint = fp
        lastCellularOnly = cellular
        lastNotifyAtMs = nowMs
        inInitialRegistrationWindow = false
        decision(Transition.CHANGED)
    }

    private fun clearPendingLocked() {
        pendingChange = false
        pendingLinkFingerprint = null
        pendingCellularOnly = lastCellularOnly
        pendingNotifyAtMs = 0L
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS: Long = 1_500L
    }
}

/**
 * Serializes [NetworkTransitionFilter] callback updates with its deferred debounce flush coroutine
 * so ConnectivityManager binder callbacks and delayed retries never race.
 */
internal class NetworkTransitionCoordinator(
    private val filter: NetworkTransitionFilter,
    private val scope: CoroutineScope,
    private val clockMs: () -> Long,
    private val onDecision: (NetworkTransitionFilter.Decision) -> Unit,
    private val delayFn: suspend (Long) -> Unit = { delay(it) },
) {
    private val lock = Any()
    private var pendingRetryJob: Job? = null

    fun onAvailable(networkHandle: Long, cellularOnly: Boolean?) {
        dispatch { nowMs -> filter.onAvailable(networkHandle, cellularOnly, nowMs) }
    }

    fun onLost(networkHandle: Long) {
        dispatch { nowMs -> filter.onLost(networkHandle, nowMs) }
    }

    fun onCapabilitiesChanged(networkHandle: Long, cellularOnly: Boolean?) {
        dispatch { nowMs -> filter.onCapabilitiesChanged(networkHandle, cellularOnly, nowMs) }
    }

    fun onLinkPropertiesChanged(networkHandle: Long, linkFingerprint: String?, cellularOnly: Boolean?) {
        dispatch { nowMs -> filter.onLinkPropertiesChanged(networkHandle, linkFingerprint, cellularOnly, nowMs) }
    }

    private fun dispatch(step: (Long) -> NetworkTransitionFilter.Decision) {
        val decision = synchronized(lock) {
            val result = step(clockMs())
            syncRetryLocked(result.retryAfterMs)
            result
        }
        onDecision(decision)
    }

    private fun syncRetryLocked(retryAfterMs: Long?) {
        if (retryAfterMs != null) {
            pendingRetryJob?.cancel()
            lateinit var scheduledJob: Job
            scheduledJob = scope.launch(start = CoroutineStart.LAZY) {
                delayFn(retryAfterMs)
                val decision = synchronized(lock) {
                    if (pendingRetryJob !== scheduledJob) return@launch
                    pendingRetryJob = null
                    val next = filter.onDebounceElapsed(clockMs())
                    if (next.retryAfterMs != null) {
                        syncRetryLocked(next.retryAfterMs)
                    }
                    next
                }
                if (decision.transition != NetworkTransitionFilter.Transition.NONE) {
                    onDecision(decision)
                }
            }
            pendingRetryJob = scheduledJob
            scheduledJob.start()
        } else if (!filter.hasPendingChange()) {
            pendingRetryJob?.cancel()
            pendingRetryJob = null
        }
    }
}
