package com.anzhiyu.yuyucode.android.app

/**
 * Filters raw `ConnectivityManager.NetworkCallback` events so initial registration callbacks,
 * duplicate `onAvailable` calls for the same network handle, unchanged `LinkProperties` renewals,
 * and stale callbacks for superseded networks do not evict HTTP pools or interrupt
 * cold-start relay dials.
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
    )

    private var generation = 0L
    private var activeNetworkHandle: Long? = initialNetworkHandle
    private var sawInitialAvailable: Boolean = false
    private var lastCellularOnly: Boolean? = initialCellularOnly
    private var lastNotifyAtMs: Long = 0L
    private var lastLinkFingerprint: String? = null

    private fun decision(transition: Transition, stale: Boolean = false): Decision {
        if (transition != Transition.NONE) generation++
        return Decision(transition, lastCellularOnly, generation, stale)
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
        activeNetworkHandle = networkHandle
        lastLinkFingerprint = null
        lastCellularOnly = cellularOnly
        lastNotifyAtMs = nowMs
        decision(Transition.RECOVERED)
    }

    fun onLost(networkHandle: Long, nowMs: Long): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        sawInitialAvailable = true
        activeNetworkHandle = null
        lastLinkFingerprint = null
        lastCellularOnly = null
        lastNotifyAtMs = nowMs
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
            return@synchronized updateCapabilities(currentType, nowMs)
        }
        if (lastNotifyAtMs != 0L && (nowMs - lastNotifyAtMs) < debounceMs) {
            if (linkFingerprint != null) lastLinkFingerprint = linkFingerprint
            lastCellularOnly = currentType
            return@synchronized decision(Transition.NONE)
        }
        if (linkFingerprint != null) lastLinkFingerprint = linkFingerprint
        lastCellularOnly = cellularOnly
        lastNotifyAtMs = nowMs
        decision(Transition.CHANGED)
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS: Long = 1_500L
    }
}
