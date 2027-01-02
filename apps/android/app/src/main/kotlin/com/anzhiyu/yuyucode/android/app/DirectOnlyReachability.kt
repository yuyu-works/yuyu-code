package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.RelayProblem

/**
 * Resolves whether a paired computer's saved record advertises any usable relay:
 * - `true` when any cloud or self-hosted relay is configured;
 * - `false` only when no relay is configured while direct LAN/VPN addresses are present
 *   (or an explicit empty cloud group list leaves no usable relay);
 * - `null` when the record is incomplete or carries an unrecognized relay shape so unknown
 *   state is never treated as "relay is off".
 */
internal fun resolveHasUsableRelay(
    relay: HostRelay?,
    usesOfficialRelay: Boolean,
    ownRelays: List<OwnRelayEndpoint>,
    directAddresses: List<DirectAddress>,
): Boolean? = when {
    usesOfficialRelay || ownRelays.isNotEmpty() || !relay?.groups.isNullOrEmpty() -> true
    relay != null -> if (relay.groups != null) false else null
    directAddresses.isNotEmpty() -> false
    else -> null
}

/**
 * Pure check for the single direct-only unreachable case: the computer's saved record has no
 * usable relay (direct addresses only), it is currently unreachable (not connecting, online,
 * or restarting for update), and no more specific closing/relay/connection reason applies.
 */
internal fun isDirectOnlyUnreachable(
    effectiveLinkVisual: HostLinkVisual,
    hasUsableRelay: Boolean?,
    hasDirectAddresses: Boolean,
    closingReason: ClosingReason?,
    failureReason: ConnectionFailure?,
    missedProblem: RelayProblem?,
    reach: HostReach?,
): Boolean {
    if (effectiveLinkVisual != HostLinkVisual.Failed && effectiveLinkVisual != HostLinkVisual.Offline) {
        return false
    }
    if (hasUsableRelay != false || !hasDirectAddresses) return false
    if (closingReason != null) return false
    if (missedProblem != null || (reach as? HostReach.Missed)?.relay != null) return false
    return failureReason == null || failureReason == ConnectionFailure.DIRECT_UNREACHABLE
}

internal fun HostUiState.isDirectOnlyUnreachable(nowMs: Long = System.currentTimeMillis()): Boolean {
    val effectiveHasUsableRelay = if (
        usesKettuRelay || !ownRelay.isNullOrBlank() || ownRelays.isNotEmpty() || !relayGroups.isNullOrEmpty()
    ) {
        true
    } else {
        hasUsableRelay
    }
    return isDirectOnlyUnreachable(
        effectiveLinkVisual = effectiveLinkVisual(nowMs),
        hasUsableRelay = effectiveHasUsableRelay,
        hasDirectAddresses = directAddresses.isNotEmpty(),
        closingReason = closingReason,
        failureReason = failureReason,
        missedProblem = missedProblem,
        reach = reach,
    )
}

internal fun directOnlyHomeHint(
    hostUi: HostUiState,
    isTablet: Boolean,
    nowMs: Long = System.currentTimeMillis(),
): String? {
    if (!hostUi.isDirectOnlyUnreachable(nowMs)) return null
    return if (isTablet) {
        YuyuStrings.t("Its relay is off, so this device needs to be on the same Wi-Fi.")
    } else {
        YuyuStrings.t("Its relay is off, so your phone needs to be on the same Wi-Fi.")
    }
}

internal fun directOnlyHostPageHint(
    hostUi: HostUiState,
    isTablet: Boolean,
    nowMs: Long = System.currentTimeMillis(),
): String? {
    if (!hostUi.isDirectOnlyUnreachable(nowMs)) return null
    return if (isTablet) {
        YuyuStrings.t(
            "Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
        )
    } else {
        YuyuStrings.t(
            "Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
        )
    }
}
