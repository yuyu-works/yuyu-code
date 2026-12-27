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
        val stale: Boolean = false,
    )

    private var activeNetworkHandle: Long? = initialNetworkHandle
    private var sawInitialAvailable: Boolean = false
    private var lastCellularOnly: Boolean? = initialCellularOnly
    private var lastNotifyAtMs: Long = 0L
    private var lastLinkFingerprint: String? = null

    fun onAvailable(networkHandle: Long, cellularOnly: Boolean?, nowMs: Long): Decision = synchronized(this) {
        if (!sawInitialAvailable && initialNetworkHandle != null && networkHandle == initialNetworkHandle) {
            sawInitialAvailable = true
            if (cellularOnly != null) lastCellularOnly = cellularOnly
            lastNotifyAtMs = nowMs
            return@synchronized Decision(Transition.NONE, lastCellularOnly)
        }
        sawInitialAvailable = true
        if (activeNetworkHandle == networkHandle) {
            return@synchronized updateCapabilities(cellularOnly ?: lastCellularOnly, nowMs)
        }
        activeNetworkHandle = networkHandle
        lastLinkFingerprint = null
        lastCellularOnly = cellularOnly
        lastNotifyAtMs = nowMs
        Decision(Transition.RECOVERED, cellularOnly)
    }

    fun onLost(networkHandle: Long, nowMs: Long): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        sawInitialAvailable = true
        activeNetworkHandle = null
        lastLinkFingerprint = null
        lastCellularOnly = null
        lastNotifyAtMs = nowMs
        Decision(Transition.LOST, null)
    }

    fun onCapabilitiesChanged(networkHandle: Long, cellularOnly: Boolean?, nowMs: Long): Decision = synchronized(this) {
        if (networkHandle != activeNetworkHandle) return@synchronized staleDecision()
        updateCapabilities(cellularOnly, nowMs)
    }

    private fun staleDecision() = Decision(Transition.NONE, lastCellularOnly, stale = true)

    // Learning the type for the first time is not a change of transport.
    private fun updateCapabilities(cellularOnly: Boolean?, nowMs: Long): Decision {
        val previous = lastCellularOnly
        lastCellularOnly = cellularOnly
        if (previous == null || cellularOnly == null || previous == cellularOnly) {
            return Decision(Transition.NONE, cellularOnly)
        }
        lastNotifyAtMs = nowMs
        return Decision(Transition.CHANGED, cellularOnly)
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
            return@synchronized Decision(Transition.NONE, lastCellularOnly)
        }
        if (linkFingerprint != null) lastLinkFingerprint = linkFingerprint
        lastCellularOnly = cellularOnly
        lastNotifyAtMs = nowMs
        Decision(Transition.CHANGED, cellularOnly)
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS: Long = 1_500L
    }
}
