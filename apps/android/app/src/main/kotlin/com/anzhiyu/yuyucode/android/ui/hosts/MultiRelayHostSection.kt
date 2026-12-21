package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode
import com.anzhiyu.yuyucode.kit.remote.RelayUiModel

/**
 * Read-only three-tier multi-relay host section shown in Remote Access settings when the host
 * advertises `multiRelay == true`:
 * - Current routing mode (`Priority` vs `Auto`) and explanation;
 * - Live normal & Remote Desktop QoS route preview strip;
 * - Read-only Relay Combination list (Official Relay Pro, Community Sponsored Pool, and
 *   configured self-hosted relays) with live status and priority ranks;
 * - Host-side guidance banner, since Desktop rejects `officialRelay`, `communityRelay`,
 *   `addOwnRelay`, `updateOwnRelay`, `removeOwnRelay`, `reorderRelays`, and `setRelayMode`
 *   mutations from Android paired devices (`invalid_params` / `forbidden`).
 */
@Composable
internal fun MultiRelayHostSection(
    displayHostName: String,
    isDaemon: Boolean,
    remote: HostSettings.Remote,
    status: RemoteAccessStatus?,
    hasOfficialEntitlement: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
) {
    val colors = Palette.colors

    val entries = remember(remote, status, hasOfficialEntitlement) {
        RelayUiModel.buildRelayChainEntries(
            remote = remote,
            status = status,
            hasOfficialEntitlement = hasOfficialEntitlement,
        )
    }
    val mode = remote.relayMode ?: status?.relay?.mode ?: RelayRoutingMode.PRIORITY
    val preview = remember(entries, mode) { RelayUiModel.buildRoutePreview(entries, mode) }
    val rdNode = RelayDisplay.desktopRelay(regionSnapshot)
        ?.takeIf { entries.any { entry -> entry.kind == RelayUiModel.ChainSlotKind.COMMUNITY && entry.enabled } }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // 1. Read-only routing policy + live normal & RD route preview strip.
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            YuyuSectionHeader(title = YuyuStrings.t("Routing policy"))
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(14.dp)) {
                HostReadOnlyValueRow(
                    title = YuyuStrings.t("Routing policy"),
                    value = if (mode == RelayRoutingMode.PRIORITY) {
                        YuyuStrings.t("Priority order")
                    } else {
                        YuyuStrings.t("Auto fastest")
                    },
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = if (mode == RelayRoutingMode.PRIORITY) {
                        YuyuStrings.t("Connects strictly in list order. Instantly fails over when a higher tier is unreachable and auto-fails back after 60 seconds.")
                    } else {
                        YuyuStrings.t("Measures latency and stability across all enabled relays and picks the best path automatically.")
                    },
                    style = YuyuType.facts,
                    color = colors.ink3,
                )

                Spacer(Modifier.height(10.dp))
                HostCardDivider(startIndent = 0.dp)
                Spacer(Modifier.height(10.dp))

                // Live Route Preview Strip (Normal + Remote Desktop QoS)
                RoutePreviewRow(
                    label = YuyuStrings.t("Normal traffic"),
                    chain = if (preview.normalSlots.isEmpty()) {
                        YuyuStrings.t("Local network / VPN only")
                    } else {
                        val sep = if (mode == RelayRoutingMode.PRIORITY) " → " else " · "
                        preview.normalSlots.joinToString(sep) { entry ->
                            multiRelayEntryShortName(entry)
                        }
                    },
                    accent = false,
                )
                Spacer(Modifier.height(6.dp))
                RoutePreviewRow(
                    label = YuyuStrings.t("Remote Desktop"),
                    chain = buildList {
                        add(YuyuStrings.t("Direct / P2P"))
                        for (entry in preview.remoteDesktopRelaySlots) {
                            add(multiRelayEntryShortName(entry))
                        }
                        rdNode?.let { add(it.localizedName(RelayDisplay.activeRegionLanguageTag())) }
                    }.joinToString(" → "),
                    accent = preview.remoteDesktopRelaySlots.isNotEmpty() || rdNode != null,
                )
            }
        }

        // 2. Read-only Relay Combination list
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            YuyuSectionHeader(
                title = YuyuStrings.t("Relay combination"),
                count = entries.count { it.enabled && !it.locked },
            )
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                entries.forEachIndexed { index, entry ->
                    if (index > 0) HostCardDivider(startIndent = 0.dp)
                    MultiRelayChainRow(
                        entry = entry,
                        mode = mode,
                        regionSnapshot = regionSnapshot,
                        relayMain = relayMain,
                    )
                }
            }
            Text(
                text = YuyuStrings.t("Remote Desktop tries LAN or VPN first, then P2P. Only sponsored nodes marked for Remote Desktop can relay video."),
                style = YuyuType.facts,
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            HostBanner(
                text = hostOnlyRelayGuidance(displayHostName, isDaemon),
                icon = YuyuIcon.Lock,
                tone = "neutral",
            )
        }
    }
}

@Composable
private fun RoutePreviewRow(
    label: String,
    chain: String,
    accent: Boolean,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(if (accent) colors.primaryBg.copy(alpha = 0.45f) else colors.subtle)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = if (accent) colors.primaryInk else colors.ink2,
        )
        Text(
            text = chain,
            style = YuyuType.facts,
            color = colors.ink,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun MultiRelayChainRow(
    entry: RelayUiModel.RelayChainEntry,
    mode: RelayRoutingMode,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
) {
    val colors = Palette.colors
    val rowTitle = multiRelayEntryTitle(entry)
    val dotColor = when {
        entry.locked || !entry.enabled -> colors.faint
        entry.isConnected -> colors.ok
        entry.isConnecting -> colors.warning
        entry.isFailed -> colors.dangerStrong
        else -> colors.warning
    }

    val statusText = when {
        entry.locked -> YuyuStrings.t("Available on Pro · dedicated low-latency nodes with Remote Desktop support")
        !entry.enabled -> when (entry.kind) {
            RelayUiModel.ChainSlotKind.OFFICIAL -> YuyuStrings.t("Off · Dedicated Kettu nodes with Remote Desktop support")
            RelayUiModel.ChainSlotKind.COMMUNITY -> YuyuStrings.t("Off · Free relay")
            RelayUiModel.ChainSlotKind.OWN -> OwnRelay.name(entry.ownConfig?.url.orEmpty())
        }
        entry.kind == RelayUiModel.ChainSlotKind.OWN -> {
            val hostLabel = OwnRelay.name(entry.ownConfig?.url.orEmpty())
            val state = entry.ownReport?.connection?.state
            val stateLabel = when (state) {
                "connected" -> entry.bestRttMs?.let { "${YuyuStrings.t("Connected")} · $it ms" } ?: YuyuStrings.t("Connected")
                "connecting", null -> YuyuStrings.t("Connecting…")
                else -> YuyuStrings.t("Unreachable")
            }
            if (entry.ownConfig?.name.isNullOrBlank()) stateLabel else "$hostLabel · $stateLabel"
        }
        else -> {
            val connectedRegions = entry.cloudRelays.filter { it.connection.state == "connected" }
            val best = connectedRegions.minByOrNull { it.rtt ?: Int.MAX_VALUE }
            val regionLabel = best?.let { RelayDisplay.resolveRemoteAccessRegionName(it, regionSnapshot, relayMain) }
            when {
                regionLabel != null && best.rtt != null -> "$regionLabel · ${best.rtt} ms"
                regionLabel != null -> "${YuyuStrings.t("Connected")} · $regionLabel"
                entry.isConnecting -> YuyuStrings.t("Connecting…")
                entry.isFailed -> YuyuStrings.t("Retrying…")
                else -> YuyuStrings.t("Standby")
            }
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (entry.locked) 0.72f else 1f)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (mode == RelayRoutingMode.PRIORITY && entry.priorityRank != null) {
                    YuyuTag(
                        text = "#${entry.priorityRank}",
                        color = if (entry.priorityRank == 1) colors.primaryInk else colors.ink2,
                        background = if (entry.priorityRank == 1) colors.primaryBg else colors.subtle,
                    )
                }
                Text(
                    text = rowTitle,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                when (entry.kind) {
                    RelayUiModel.ChainSlotKind.OFFICIAL -> {
                        YuyuTag(
                            text = "Pro",
                            color = colors.primaryInk,
                            background = colors.primaryBg,
                        )
                    }
                    RelayUiModel.ChainSlotKind.COMMUNITY -> {
                        YuyuTag(
                            text = YuyuStrings.t("Free · Unlimited"),
                            color = colors.success,
                            background = colors.successTint,
                        )
                    }
                    RelayUiModel.ChainSlotKind.OWN -> {
                        if (!entry.ownConfig?.pin.isNullOrBlank() || entry.ownReport?.pinned == true) {
                            YuyuTag(
                                text = YuyuStrings.t("Pinned"),
                                color = colors.ink2,
                                background = colors.subtle,
                            )
                        }
                    }
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(dotColor),
                )
                Text(
                    text = statusText,
                    style = YuyuType.facts,
                    color = if (entry.isFailed && entry.enabled) colors.dangerStrong else colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (entry.locked) {
            YuyuTag(
                text = YuyuStrings.t("Pro only"),
                color = colors.ink3,
                background = colors.subtle,
            )
        } else {
            YuyuTag(
                text = if (entry.enabled) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                color = if (entry.enabled) colors.success else colors.ink3,
                background = if (entry.enabled) colors.successTint else colors.subtle,
            )
        }
    }
}

internal fun multiRelayEntryTitle(entry: RelayUiModel.RelayChainEntry): String = when (entry.kind) {
    RelayUiModel.ChainSlotKind.OFFICIAL -> YuyuStrings.t("Official Relay")
    RelayUiModel.ChainSlotKind.COMMUNITY -> YuyuStrings.t("Community Sponsored Pool")
    RelayUiModel.ChainSlotKind.OWN ->
        entry.ownConfig?.name?.takeIf { it.isNotBlank() }
            ?: entry.ownReport?.name?.takeIf { it.isNotBlank() }
            ?: OwnRelay.name(entry.ownConfig?.url ?: entry.ownReport?.url.orEmpty())
}

internal fun multiRelayEntryShortName(entry: RelayUiModel.RelayChainEntry): String = when (entry.kind) {
    RelayUiModel.ChainSlotKind.OFFICIAL -> YuyuStrings.t("Official (Pro)")
    RelayUiModel.ChainSlotKind.COMMUNITY -> YuyuStrings.t("Community pool")
    RelayUiModel.ChainSlotKind.OWN -> multiRelayEntryTitle(entry)
}
