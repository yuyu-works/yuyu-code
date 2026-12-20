package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.client.addOwnRelay
import com.anzhiyu.yuyucode.kit.client.removeOwnRelay
import com.anzhiyu.yuyucode.kit.client.reorderRelays
import com.anzhiyu.yuyucode.kit.client.setRelayMode
import com.anzhiyu.yuyucode.kit.client.updateOwnRelay
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.OwnRelayCheck
import com.anzhiyu.yuyucode.kit.model.OwnRelayProblem
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode
import com.anzhiyu.yuyucode.kit.remote.RelayUiModel

/**
 * Three-tier multi-relay host configuration section shown in Remote Access settings when the host
 * advertises `multiRelay == true`:
 * - Routing mode (`Priority` vs `Auto`);
 * - Live normal & Remote Desktop QoS route preview strip;
 * - Unified sortable Relay Combination list (Official Relay Pro, Community Sponsored Pool, and
 *   0..8 self-hosted relays with up to 5 enabled simultaneously);
 * - Add / Edit self-hosted relay bottom sheet with share-link auto-parsing and live validation.
 */
@Composable
internal fun MultiRelayHostSection(
    host: HostModel,
    displayHostName: String,
    remote: HostSettings.Remote,
    status: RemoteAccessStatus?,
    hasOfficialEntitlement: Boolean,
    canManageRelays: Boolean,
    busy: Boolean,
    thisDeviceId: String?,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onPatchSettings: (HostSettingsPatch) -> Unit,
    onReload: suspend () -> Unit,
    onToast: (String) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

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
    val ownConfigs = remote.effectiveOwnRelays
    val enabledOwnCount = ownConfigs.count { it.enabled }
    val currentOrder = remember(entries) { entries.map { it.slot } }

    var localBusy by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var editingOwn by remember { mutableStateOf<HostSettings.OwnRelayConfig?>(null) }
    var showAddOwnSheet by remember { mutableStateOf(false) }
    var pendingDisableConfirm by remember { mutableStateOf<Pair<RelayUiModel.RelayChainEntry, RelayUiModel.MultiRelayWarning>?>(null) }

    val effectiveBusy = busy || localBusy

    fun applyToggle(entry: RelayUiModel.RelayChainEntry, nextEnabled: Boolean, confirmed: Boolean = false) {
        if (!nextEnabled && !confirmed) {
            val warning = RelayUiModel.evaluateMultiRelayDisableWarning(
                entries = entries,
                targetSlot = entry.slot,
                status = status,
                excludingDeviceId = thisDeviceId,
            )
            if (warning != null) {
                pendingDisableConfirm = entry to warning
                return
            }
        }
        when (entry.kind) {
            RelayUiModel.ChainSlotKind.OFFICIAL -> {
                onPatchSettings(HostSettingsPatch().officialRelay(nextEnabled))
            }
            RelayUiModel.ChainSlotKind.COMMUNITY -> {
                onPatchSettings(HostSettingsPatch().communityRelay(nextEnabled))
            }
            RelayUiModel.ChainSlotKind.OWN -> {
                val cfg = entry.ownConfig ?: return
                if (nextEnabled && enabledOwnCount >= Relay.MAX_ENABLED_OWN_RELAYS) {
                    onToast(YuyuStrings.tf("At most %lld self-hosted relays can be enabled at once.", Relay.MAX_ENABLED_OWN_RELAYS))
                    return
                }
                localBusy = true
                actionError = null
                scope.launch {
                    runCatching {
                        val check = host.client.updateOwnRelay(id = cfg.id, enabled = nextEnabled)
                        if (check is OwnRelayCheck.Failed) {
                            actionError = describeMultiOwnRelayProblem(check.problem)
                        } else {
                            onReload()
                        }
                    }.onFailure { err ->
                        actionError = err.message ?: YuyuStrings.t("Couldn't update relay")
                    }
                    localBusy = false
                }
            }
        }
    }

    fun moveSlot(slot: String, delta: Int) {
        val nextOrder = RelayUiModel.moveRelaySlotByDelta(currentOrder, slot, delta) ?: return
        localBusy = true
        actionError = null
        scope.launch {
            runCatching {
                host.client.reorderRelays(nextOrder)
                onReload()
            }.onFailure { err ->
                actionError = err.message ?: YuyuStrings.t("Couldn't reorder relays")
            }
            localBusy = false
        }
    }

    fun changeMode(nextMode: RelayRoutingMode) {
        if (nextMode == mode) return
        localBusy = true
        actionError = null
        scope.launch {
            runCatching {
                host.client.setRelayMode(nextMode)
                onReload()
            }.onFailure { err ->
                actionError = err.message ?: YuyuStrings.t("Couldn't update routing policy")
            }
            localBusy = false
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!actionError.isNullOrBlank()) {
            HostBanner(
                text = actionError!!,
                tone = "danger",
                onDismiss = { actionError = null },
            )
        }

        // 1. Routing policy mode selector + live normal & RD preview strip.
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            YuyuSectionHeader(title = YuyuStrings.t("Routing policy"))
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(14.dp)) {
                if (canManageRelays) {
                    YuyuSegmentedControl(
                        options = listOf(
                            RelayRoutingMode.PRIORITY to YuyuStrings.t("Priority order"),
                            RelayRoutingMode.AUTO to YuyuStrings.t("Auto fastest"),
                        ),
                        selected = mode,
                        onSelect = ::changeMode,
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else {
                    HostReadOnlyValueRow(
                        title = YuyuStrings.t("Routing policy"),
                        value = if (mode == RelayRoutingMode.PRIORITY) {
                            YuyuStrings.t("Priority order")
                        } else {
                            YuyuStrings.t("Auto fastest")
                        },
                    )
                }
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

        // 2. Unified Sortable Relay Combination List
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
                        index = index,
                        total = entries.size,
                        mode = mode,
                        canManageRelays = canManageRelays,
                        busy = effectiveBusy,
                        regionSnapshot = regionSnapshot,
                        relayMain = relayMain,
                        onMoveUp = { moveSlot(entry.slot, -1) },
                        onMoveDown = { moveSlot(entry.slot, +1) },
                        onToggle = { next -> applyToggle(entry, next) },
                        onEditOwn = {
                            if (canManageRelays && entry.ownConfig != null) {
                                editingOwn = entry.ownConfig
                            }
                        },
                    )
                }

                if (canManageRelays) {
                    HostCardDivider(startIndent = 0.dp)
                    val atSaveLimit = ownConfigs.size >= Relay.MAX_SAVED_OWN_RELAYS
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = !effectiveBusy && !atSaveLimit) {
                                showAddOwnSheet = true
                            }
                            .alpha(if (atSaveLimit) 0.5f else 1f)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Plus, size = 16.dp, tint = colors.primaryInk)
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text(
                                text = YuyuStrings.t("Add self-hosted relay"),
                                style = YuyuType.rowTitle,
                                color = colors.primaryInk,
                            )
                            Text(
                                text = YuyuStrings.tf(
                                    "%lld / %lld saved · %lld / %lld enabled",
                                    ownConfigs.size,
                                    Relay.MAX_SAVED_OWN_RELAYS,
                                    enabledOwnCount,
                                    Relay.MAX_ENABLED_OWN_RELAYS,
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.faint)
                    }
                }
            }
            Text(
                text = YuyuStrings.t("Remote Desktop tries LAN or VPN first, then P2P. Only sponsored nodes marked for Remote Desktop can relay video."),
                style = YuyuType.facts,
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }

    if (showAddOwnSheet) {
        MultiOwnRelayEditorSheet(
            existing = null,
            host = host,
            onSaved = {
                showAddOwnSheet = false
                onToast(YuyuStrings.t("Self-hosted relay added"))
                scope.launch { onReload() }
            },
            onRemoved = { showAddOwnSheet = false },
            onDismiss = { showAddOwnSheet = false },
        )
    }

    editingOwn?.let { target ->
        MultiOwnRelayEditorSheet(
            existing = target,
            host = host,
            onSaved = {
                editingOwn = null
                onToast(YuyuStrings.t("Self-hosted relay updated"))
                scope.launch { onReload() }
            },
            onRemoved = {
                editingOwn = null
                onToast(YuyuStrings.t("Self-hosted relay removed"))
                scope.launch { onReload() }
            },
            onDismiss = { editingOwn = null },
        )
    }

    pendingDisableConfirm?.let { (entry, warning) ->
        val title = if (warning.disablesLastRelay) {
            YuyuStrings.t("Turn off last active relay?")
        } else {
            YuyuStrings.t("Turn off this relay?")
        }
        val body = buildString {
            if (warning.disablesLastRelay) {
                append(
                    YuyuStrings.tf(
                        "With no relays enabled, %@ can only be reached on your local network or VPN.",
                        displayHostName,
                    ),
                )
            }
            if (warning.offlineDevices.isNotEmpty()) {
                if (isNotEmpty()) append("\n\n")
                val names = warning.offlineDevices.take(3).joinToString(", ") { it.name }
                val more = (warning.offlineDevices.size - 3).coerceAtLeast(0)
                val listText = if (more > 0) "$names +$more" else names
                append(
                    YuyuStrings.tf(
                        "%lld paired devices are currently offline (%@) and may not reconnect remotely until they sync the updated relay list.",
                        warning.offlineDevices.size,
                        listText,
                    ),
                )
            }
        }
        AlertDialog(
            onDismissRequest = { pendingDisableConfirm = null },
            containerColor = colors.card,
            title = { Text(title, style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(body, style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingDisableConfirm = null
                        applyToggle(entry, nextEnabled = false, confirmed = true)
                    },
                ) {
                    Text(YuyuStrings.t("Turn off"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDisableConfirm = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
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
    index: Int,
    total: Int,
    mode: RelayRoutingMode,
    canManageRelays: Boolean,
    busy: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onToggle: (Boolean) -> Unit,
    onEditOwn: () -> Unit,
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
            .then(
                if (canManageRelays && entry.kind == RelayUiModel.ChainSlotKind.OWN) {
                    Modifier.clickable(enabled = !busy, onClick = onEditOwn)
                } else {
                    Modifier
                },
            )
            .alpha(if (entry.locked) 0.72f else 1f)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Reorder controls in Priority mode for owners.
        if (canManageRelays && total > 1) {
            Column(
                verticalArrangement = Arrangement.spacedBy(2.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .size(24.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(enabled = !busy && index > 0, onClick = onMoveUp)
                        .alpha(if (index > 0) 1f else 0.25f),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.ChevronUp, size = 14.dp, tint = colors.ink2)
                }
                Box(
                    modifier = Modifier
                        .size(24.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(enabled = !busy && index < total - 1, onClick = onMoveDown)
                        .alpha(if (index < total - 1) 1f else 0.25f),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink2)
                }
            }
        }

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

        if (canManageRelays) {
            if (entry.locked) {
                YuyuTag(
                    text = YuyuStrings.t("Pro only"),
                    color = colors.ink3,
                    background = colors.subtle,
                )
            } else {
                Switch(
                    checked = entry.enabled,
                    onCheckedChange = onToggle,
                    enabled = !busy,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = colors.card,
                        checkedTrackColor = colors.control,
                        uncheckedThumbColor = colors.card,
                        uncheckedTrackColor = colors.line,
                    ),
                )
            }
        } else {
            YuyuTag(
                text = if (entry.enabled && !entry.locked) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                color = if (entry.enabled && !entry.locked) colors.success else colors.ink3,
                background = if (entry.enabled && !entry.locked) colors.successTint else colors.subtle,
            )
        }
    }
}

/** Add or edit a self-hosted relay on a multi-relay host, supporting share-link auto-parsing and live validation. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MultiOwnRelayEditorSheet(
    existing: HostSettings.OwnRelayConfig?,
    host: HostModel,
    onSaved: () -> Unit,
    onRemoved: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val isEdit = existing != null

    var nameText by remember(existing) { mutableStateOf(existing?.name.orEmpty()) }
    var urlText by remember(existing) { mutableStateOf(existing?.url.orEmpty()) }
    var keyText by remember(existing) { mutableStateOf("") }
    var pinText by remember(existing) { mutableStateOf(existing?.pin.orEmpty()) }
    var parsedFromShareLink by remember(existing) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }

    fun tryApplyShareLink(raw: String) {
        val parsed = OwnRelay.parse(raw.trim())
        if (parsed != null && (parsed.key != null || parsed.pin != null)) {
            urlText = parsed.url
            if (!parsed.key.isNullOrBlank()) keyText = parsed.key!!
            if (!parsed.pin.isNullOrBlank()) pinText = parsed.pin!!
            parsedFromShareLink = true
            error = null
        } else {
            urlText = raw
            parsedFromShareLink = false
            error = null
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.ServerStack, size = 19.dp, tint = colors.primaryInk)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isEdit) {
                            YuyuStrings.t("Edit self-hosted relay")
                        } else {
                            YuyuStrings.t("Add self-hosted relay")
                        },
                        style = YuyuType.navTitle.copy(fontSize = 18.sp),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Paste a full kettu-relay link to auto-fill address, access key, and pin."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }

            // Optional display name
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = YuyuStrings.t("Display name (optional)"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
                HostTextField(
                    value = nameText,
                    onValueChange = { nameText = it; error = null },
                    placeholder = YuyuStrings.t("e.g. Home NAS, Office VPS"),
                    enabled = !busy,
                )
            }

            // URL or full share link
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = YuyuStrings.t("Relay URL or share link"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable(enabled = !busy) {
                                val clip = clipboard.getText()?.text?.trim().orEmpty()
                                if (clip.isNotEmpty()) tryApplyShareLink(clip)
                            }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Copy, size = 12.dp, tint = colors.primaryInk)
                        Text(
                            text = YuyuStrings.t("Paste"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.primaryInk,
                        )
                    }
                }
                HostTextField(
                    value = urlText,
                    onValueChange = { tryApplyShareLink(it) },
                    placeholder = "https://relay.example.com#key=krk_...",
                    mono = true,
                    enabled = !busy,
                )
                if (parsedFromShareLink) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.CheckCircle, size = 13.dp, tint = colors.ok)
                        Text(
                            text = if (pinText.isNotBlank()) {
                                YuyuStrings.t("Parsed address, access key, and certificate pin")
                            } else {
                                YuyuStrings.t("Parsed address and access key")
                            },
                            style = YuyuType.facts,
                            color = colors.success,
                        )
                    }
                }
            }

            // Access key
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = YuyuStrings.t("Access key"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
                HostTextField(
                    value = keyText,
                    onValueChange = { keyText = it; error = null },
                    placeholder = if (isEdit) {
                        YuyuStrings.t("Leave empty to keep current key")
                    } else {
                        "krk_..."
                    },
                    mono = true,
                    enabled = !busy,
                )
            }

            // Optional SPKI certificate pin
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = YuyuStrings.t("Certificate pin (optional)"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
                HostTextField(
                    value = pinText,
                    onValueChange = { pinText = it; error = null },
                    placeholder = YuyuStrings.t("Base64url SHA-256 SPKI pin for self-signed HTTPS"),
                    mono = true,
                    enabled = !busy,
                )
            }

            if (!error.isNullOrBlank()) {
                HostBanner(text = error!!, tone = "danger")
            }

            YuyuButton(
                text = if (busy) {
                    YuyuStrings.t("Testing connection…")
                } else if (isEdit) {
                    YuyuStrings.t("Test & save changes")
                } else {
                    YuyuStrings.t("Test & add relay")
                },
                icon = YuyuIcon.Check,
                enabled = !busy && urlText.trim().isNotEmpty() && (isEdit || keyText.trim().isNotEmpty()),
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val trimmedUrl = urlText.trim()
                    val normalizedUrl = Relay.origin(trimmedUrl.substringBefore('#')) ?: trimmedUrl
                    val trimmedName = nameText.trim().takeIf { it.isNotEmpty() }
                    val trimmedKey = keyText.trim().takeIf { it.isNotEmpty() }
                    val trimmedPin = pinText.trim().takeIf { it.isNotEmpty() }
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            val check = if (existing == null) {
                                host.client.addOwnRelay(
                                    url = normalizedUrl,
                                    key = trimmedKey,
                                    pin = trimmedPin,
                                    name = trimmedName,
                                )
                            } else {
                                host.client.updateOwnRelay(
                                    id = existing.id,
                                    name = trimmedName,
                                    includeName = true,
                                    url = normalizedUrl,
                                    key = trimmedKey,
                                    includeKey = trimmedKey != null,
                                    pin = trimmedPin,
                                    includePin = true,
                                )
                            }
                            when (check) {
                                is OwnRelayCheck.Ok -> onSaved()
                                is OwnRelayCheck.Failed -> error = describeMultiOwnRelayProblem(check.problem)
                            }
                        }.onFailure { err ->
                            error = err.message ?: YuyuStrings.t("Couldn't reach relay")
                        }
                        busy = false
                    }
                },
            )

            if (existing != null) {
                YuyuButton(
                    text = YuyuStrings.t("Remove relay"),
                    icon = YuyuIcon.Trash,
                    style = YuyuButtonStyle.Danger,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { confirmRemove = true },
                )
            }

            YuyuButton(
                text = YuyuStrings.t("Cancel"),
                style = YuyuButtonStyle.Subtle,
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
            Spacer(Modifier.height(6.dp))
        }
    }

    if (confirmRemove && existing != null) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Remove self-hosted relay?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf(
                        "Remove %@ from this computer? Paired devices will use the remaining enabled relays.",
                        existing.name?.takeIf { it.isNotBlank() } ?: OwnRelay.name(existing.url),
                    ),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        busy = true
                        scope.launch {
                            runCatching { host.client.removeOwnRelay(existing.id) }
                                .onSuccess { onRemoved() }
                                .onFailure { err -> error = err.message ?: YuyuStrings.t("Couldn't remove relay") }
                            busy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Remove"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemove = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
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

internal fun describeMultiOwnRelayProblem(problem: OwnRelayProblem): String = when (problem) {
    OwnRelayProblem.ADDRESS -> YuyuStrings.t("Enter a valid https:// relay URL.")
    OwnRelayProblem.KETTU -> YuyuStrings.t("That address belongs to Kettu's official relay. Enter your own kettu-relay address instead.")
    OwnRelayProblem.HTTP -> YuyuStrings.t("Plain http:// is only allowed for localhost. Use https:// for remote relays.")
    OwnRelayProblem.KEY -> YuyuStrings.t("Enter a valid access key (krk_...).")
    OwnRelayProblem.UNREACHABLE -> YuyuStrings.t("Couldn't reach this relay. Check the URL and firewall.")
    OwnRelayProblem.CERTIFICATE -> YuyuStrings.t("TLS certificate verification failed. Provide the server's SPKI pin for self-signed certificates.")
    OwnRelayProblem.NOT_KETTU -> YuyuStrings.t("The server answered, but it is not a Kettu relay.")
    OwnRelayProblem.PROTOCOL -> YuyuStrings.t("This kettu-relay version is incompatible. Update kettu-relay and try again.")
    OwnRelayProblem.NO_ACCESS_KEY -> YuyuStrings.t("This relay does not accept access keys.")
    OwnRelayProblem.KEY_REFUSED -> YuyuStrings.t("The relay refused this access key.")
    OwnRelayProblem.DUPLICATE -> YuyuStrings.t("A self-hosted relay with this URL is already configured.")
    OwnRelayProblem.LIMIT_REACHED -> YuyuStrings.t("Maximum number of self-hosted relays reached.")
    OwnRelayProblem.NOT_FOUND -> YuyuStrings.t("This self-hosted relay entry no longer exists on the computer.")
    OwnRelayProblem.INVALID_NAME -> YuyuStrings.t("Display name must be 1–64 characters without control characters.")
    OwnRelayProblem.OTHER -> YuyuStrings.t("Couldn't verify this self-hosted relay.")
}
