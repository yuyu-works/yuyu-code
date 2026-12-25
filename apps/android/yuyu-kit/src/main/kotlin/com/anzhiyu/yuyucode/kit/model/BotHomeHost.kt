package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.ClosingReason as RemoteClosingReason

/**
 * Whether a host is still paired to this device and eligible to act as a Bot's home computer.
 * Offline/reconnecting hosts remain paired; computers that removed/rejected this device or
 * signed in to another account do not.
 */
fun isPairedBotHomeHost(
    closingReason: RemoteClosingReason?,
    wasRemoved: Boolean = false,
): Boolean = !wasRemoved &&
    closingReason?.forgetsDevice != true &&
    closingReason != RemoteClosingReason.OTHER_ACCOUNT

/** Per-host ownership snapshot used by [resolveBotHomeHost]. */
data class BotHomeHostSnapshot(
    val hostId: String,
    /** Map from paired client device ID -> confirmed two-way `twoWayHostId`. */
    val pairedDeviceHostIds: Map<String, String> = emptyMap(),
    /** Raw Bot IDs currently owned by this host. */
    val botIds: Set<String> = emptySet(),
    /** Raw Bot work request IDs currently owned by this host. */
    val botRequestIds: Set<String> = emptySet(),
    /** Optional `bot_work` session refs on this host, used to learn device->host across sibling sessions. */
    val workBotRefs: List<BotSessionRef> = emptyList(),
)

/** Extracts confirmed two-way pairing links (`device.id -> device.twoWayHostId`) from paired devices. */
fun extractPairedDeviceHostIds(devices: List<PairedDevice>): Map<String, String> {
    if (devices.isEmpty()) return emptyMap()
    val out = LinkedHashMap<String, String>()
    for (device in devices) {
        val id = device.id.trim()
        val hostId = device.twoWayHostId?.trim()
        if (id.isNotEmpty() && !hostId.isNullOrEmpty()) {
            out[id] = hostId
        }
    }
    return out
}

private fun learnHostFromBotAndRequest(
    deviceId: String,
    sessionHostId: String,
    botId: String?,
    requestId: String?,
    hosts: List<BotHomeHostSnapshot>,
): String? {
    val cleanBotId = botId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val cleanReqId = requestId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    for (candidate in hosts) {
        if (candidate.hostId == deviceId || candidate.hostId == sessionHostId) continue
        if (cleanBotId in candidate.botIds && cleanReqId in candidate.botRequestIds) {
            return candidate.hostId
        }
    }
    return null
}

/**
 * Resolves the owning host ID of a Bot session running on [sessionHostId], matching desktop
 * `resolveBotHomeHost` and `learnDeviceHomeHost`:
 * - Absent/blank `bot.homeHostId` -> [sessionHostId] (same-host Bot).
 * - Confirmed two-way pairing (`pairedDeviceHostIds`) -> paired host ID if known.
 * - Sender host's own Bot + work request record (direct or via sibling `bot_work` sessions with
 *   the same sender device ID) -> sender host ID if known.
 * - Unrecognized ID -> returned as-is, never falling back to [sessionHostId].
 */
fun resolveBotHomeHost(
    sessionHostId: String,
    bot: BotSessionRef?,
    hosts: List<BotHomeHostSnapshot>,
): String {
    val rawHome = bot?.homeHostId?.trim()?.takeIf { it.isNotEmpty() } ?: return sessionHostId

    val knownHostIds = HashSet<String>(hosts.size)
    var sessionHost: BotHomeHostSnapshot? = null
    for (h in hosts) {
        knownHostIds.add(h.hostId)
        if (h.hostId == sessionHostId) sessionHost = h
    }

    // 1. Confirmed two-way pairing (`device.id -> device.twoWayHostId`), preferring the session's
    //    own host (which authenticated that device) and accepting only known paired hosts.
    val onSessionHost = sessionHost?.pairedDeviceHostIds?.get(rawHome)?.trim()?.takeIf { it.isNotEmpty() }
    if (onSessionHost != null && onSessionHost in knownHostIds) {
        return onSessionHost
    }
    for (h in hosts) {
        if (h.hostId == sessionHostId) continue
        val mapped = h.pairedDeviceHostIds[rawHome]?.trim()?.takeIf { it.isNotEmpty() }
        if (mapped != null && mapped in knownHostIds) {
            return mapped
        }
    }

    // 2. Sender host's own Bot + work request record (never learned from a moved `bot_main` chat).
    if (bot.role != BotSessionRef.Role.MAIN) {
        val direct = learnHostFromBotAndRequest(
            deviceId = rawHome,
            sessionHostId = sessionHostId,
            botId = bot.botId,
            requestId = bot.requestId,
            hosts = hosts,
        )
        if (direct != null) return direct

        // 3. Sibling `bot_work` sessions sharing the same sender device ID (when this session's
        //    own requestId is absent or already pruned).
        for (h in hosts) {
            for (ref in h.workBotRefs) {
                if (ref.role == BotSessionRef.Role.MAIN) continue
                if (ref.homeHostId?.trim() != rawHome) continue
                val learned = learnHostFromBotAndRequest(
                    deviceId = rawHome,
                    sessionHostId = h.hostId,
                    botId = ref.botId,
                    requestId = ref.requestId,
                    hosts = hosts,
                )
                if (learned != null) return learned
            }
        }
    }

    // 4. Already a known host ID or unrecognized ID: keep as-is, never fall back to [sessionHostId].
    return rawHome
}

/**
 * Lazy overload of [resolveBotHomeHost] that returns [sessionHostId] immediately without invoking
 * [hostsProvider] when `bot.homeHostId` is absent or blank (same-host Bot).
 */
inline fun resolveBotHomeHost(
    sessionHostId: String,
    bot: BotSessionRef?,
    hostsProvider: () -> List<BotHomeHostSnapshot>,
): String {
    if (bot?.homeHostId?.trim().isNullOrEmpty()) return sessionHostId
    return resolveBotHomeHost(sessionHostId = sessionHostId, bot = bot, hosts = hostsProvider())
}
