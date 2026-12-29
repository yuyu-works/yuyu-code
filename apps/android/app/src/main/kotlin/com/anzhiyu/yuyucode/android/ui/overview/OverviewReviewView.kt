package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.requests.NeedItemMark
import com.anzhiyu.yuyucode.android.ui.requests.formatCompactRelativeMs
import com.anzhiyu.yuyucode.android.ui.teams.DeviceToApprove
import com.anzhiyu.yuyucode.android.ui.teams.WaitingDeviceMark
import com.anzhiyu.yuyucode.android.ui.teams.title
import com.anzhiyu.yuyucode.kit.model.OverviewDecisionGroup
import com.anzhiyu.yuyucode.kit.model.OverviewDecisionGroups
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind

/**
 * View 1 · Needs review queue:
 * - Compact category filter pills shown ONLY when total open review items > 3.
 * - The devices that wait to be let into a team, before everything else.
 * - Three decision tiers (`Blocking`, `Delivery & review`, `Failures`) rendered as clean neutral
 *   hairline cards with strictly zero left colored vertical bars.
 * - Safe-permission batch multi-select mode with sticky bottom action bar.
 * - Bottom floating capsule (`N jobs running ›`) jumping straight into Panorama on phone layouts.
 */
@Composable
internal fun OverviewReviewQueuePane(
    filteredTeamItems: List<DeviceToApprove>,
    filteredGroups: OverviewDecisionGroups<OverviewReviewItem>,
    activeFilter: OverviewReviewFilter,
    filterCounts: OverviewReviewFilterCounts,
    onSelectFilter: (OverviewReviewFilter) -> Unit,
    selectedItemKey: String?,
    highlightSelection: Boolean,
    selecting: Boolean,
    selectedBatchEntryIds: Set<String>,
    visibleSafeEntryIds: Set<String>,
    batchBusy: Boolean,
    onToggleSelectEntry: (String) -> Unit,
    onToggleSelectAllSafe: () -> Unit,
    onRunBatchAllow: (Boolean) -> Unit,
    onOpenItem: (OverviewReviewItem) -> Unit,
    onOpenTeamItem: (DeviceToApprove) -> Unit,
    allHostStates: Map<String, HostUiState>,
    answersByHost: Map<String, Map<String, SessionAnswers>>,
    requestSnapshot: RequestStore.Snapshot,
    showHostInRows: Boolean,
    nowMs: Long,
    runningJobsCount: Int,
    showFloatingPanoramaFooter: Boolean,
    onGoToPanorama: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val allSafeSelected = visibleSafeEntryIds.isNotEmpty() && visibleSafeEntryIds.all { it in selectedBatchEntryIds }
    val showFilterPills = filterCounts.all > OVERVIEW_FILTER_MIN_ITEMS
    val showBatchBar = selecting && selectedBatchEntryIds.any { it in visibleSafeEntryIds }
    val showFooter = !showBatchBar && showFloatingPanoramaFooter && filterCounts.all > 0
    val footerBelowList = showFooter && LocalDensity.current.fontScale > 1.3f

    Box(modifier = modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            if (showFilterPills) {
                ReviewFilterPillRow(
                    activeFilter = activeFilter,
                    counts = filterCounts,
                    onSelectFilter = onSelectFilter,
                )
            }

            if (selecting && visibleSafeEntryIds.isNotEmpty()) {
                val selectedCount = selectedBatchEntryIds.count { it in visibleSafeEntryIds }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                        .clickable(onClick = onToggleSelectAllSafe)
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    BatchCheckboxCircle(checked = allSafeSelected, enabled = true)
                    Text(
                        text = if (allSafeSelected) {
                            YuyuStrings.t("Clear selection")
                        } else {
                            YuyuStrings.t("Select all safe permissions")
                        },
                        style = YuyuType.buttonSmall,
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = if (selectedCount > 0) {
                            YuyuStrings.tf("%lld safe selected", selectedCount.toLong())
                        } else {
                            "${visibleSafeEntryIds.size}"
                        },
                        style = YuyuType.facts.tabular,
                        color = colors.ink3,
                    )
                }
            }

            if (filterCounts.all == 0) {
                ReviewCaughtUpEmptyState(
                    runningJobsCount = runningJobsCount,
                    onGoToPanorama = onGoToPanorama,
                )
            } else if (filteredGroups.counts.total == 0 && filteredTeamItems.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .padding(32.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("No review items match this filter"),
                            style = YuyuType.rowTitle,
                            color = colors.ink2,
                        )
                        YuyuButton(
                            text = YuyuStrings.t("All"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            onClick = { onSelectFilter(OverviewReviewFilter.All) },
                        )
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .then(if (footerBelowList) Modifier else Modifier.navigationBarsPadding()),
                    contentPadding = PaddingValues(
                        start = 16.dp,
                        end = 16.dp,
                        top = if (showFilterPills) 4.dp else 10.dp,
                        bottom = when {
                            showBatchBar -> 96.dp
                            footerBelowList -> 8.dp
                            showFloatingPanoramaFooter -> 84.dp
                            else -> 24.dp
                        },
                    ),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val hasTeamItems = filteredTeamItems.isNotEmpty()
                    if (hasTeamItems) {
                        item(key = "tier_team_header") {
                            ReviewTierHeader(
                                title = YuyuTeamStrings.t("Teams"),
                                count = filteredTeamItems.size,
                            )
                        }
                        items(filteredTeamItems, key = { "team:${it.team.id}:${it.device.request}" }) { item ->
                            ReviewCard(
                                row = item.rowPresentation(),
                                isDestructive = false,
                                nowMs = nowMs,
                                selected = false,
                                selecting = selecting,
                                checked = false,
                                onClick = { if (!selecting) onOpenTeamItem(item) },
                            ) { WaitingDeviceMark(item.device, size = 28.dp) }
                        }
                    }

                    if (filteredGroups.blocking.isNotEmpty()) {
                        item(key = "tier_blocking_header") {
                            ReviewTierHeader(
                                title = YuyuStrings.t("Blocking"),
                                count = filteredGroups.blocking.size,
                                topPadding = if (hasTeamItems) 8.dp else 0.dp,
                            )
                        }
                        items(filteredGroups.blocking, key = { it.key }) { item ->
                            val row = buildReviewRowPresentation(
                                item = item,
                                allHostStates = allHostStates,
                                snapshot = requestSnapshot,
                                answersByHost = answersByHost,
                                showHost = showHostInRows,
                            )
                            val blockingEntryId = (item as? OverviewReviewItem.Blocking)?.entry?.id
                            ReviewDecisionCard(
                                item = item,
                                row = row,
                                allHostStates = allHostStates,
                                nowMs = nowMs,
                                selected = highlightSelection && item.key == selectedItemKey,
                                selecting = selecting,
                                checked = blockingEntryId != null && blockingEntryId in selectedBatchEntryIds,
                                onClick = {
                                    if (selecting) {
                                        if (row.batchEligible && blockingEntryId != null) {
                                            onToggleSelectEntry(blockingEntryId)
                                        }
                                    } else {
                                        onOpenItem(item)
                                    }
                                },
                            )
                        }
                    }

                    if (filteredGroups.delivery.isNotEmpty()) {
                        item(key = "tier_delivery_header") {
                            ReviewTierHeader(
                                title = YuyuStrings.t("Delivery & review"),
                                count = filteredGroups.delivery.size,
                                topPadding = if (hasTeamItems || filteredGroups.blocking.isNotEmpty()) 8.dp else 0.dp,
                            )
                        }
                        items(filteredGroups.delivery, key = { it.key }) { item ->
                            val row = buildReviewRowPresentation(
                                item = item,
                                allHostStates = allHostStates,
                                snapshot = requestSnapshot,
                                answersByHost = answersByHost,
                                showHost = showHostInRows,
                            )
                            ReviewDecisionCard(
                                item = item,
                                row = row,
                                allHostStates = allHostStates,
                                nowMs = nowMs,
                                selected = highlightSelection && item.key == selectedItemKey,
                                selecting = selecting,
                                checked = false,
                                onClick = {
                                    if (!selecting) onOpenItem(item)
                                },
                            )
                        }
                    }

                    if (filteredGroups.failure.isNotEmpty()) {
                        item(key = "tier_failure_header") {
                            ReviewTierHeader(
                                title = YuyuStrings.t("Failure decisions"),
                                count = filteredGroups.failure.size,
                                topPadding = if (hasTeamItems || filteredGroups.blocking.isNotEmpty() || filteredGroups.delivery.isNotEmpty()) 8.dp else 0.dp,
                            )
                        }
                        items(filteredGroups.failure, key = { it.key }) { item ->
                            val row = buildReviewRowPresentation(
                                item = item,
                                allHostStates = allHostStates,
                                snapshot = requestSnapshot,
                                answersByHost = answersByHost,
                                showHost = showHostInRows,
                            )
                            ReviewDecisionCard(
                                item = item,
                                row = row,
                                allHostStates = allHostStates,
                                nowMs = nowMs,
                                selected = highlightSelection && item.key == selectedItemKey,
                                selecting = selecting,
                                checked = false,
                                onClick = {
                                    if (!selecting) onOpenItem(item)
                                },
                            )
                        }
                    }
                }
            }
            if (footerBelowList) {
                ReviewRunningFloatingCapsule(
                    runningJobsCount = runningJobsCount,
                    onClick = onGoToPanorama,
                    modifier = Modifier.align(Alignment.CenterHorizontally)
                        .navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }

        if (showBatchBar) {
            val activeCount = selectedBatchEntryIds.count { it in visibleSafeEntryIds }
            OverviewBatchActionDock(
                selectedCount = activeCount,
                busy = batchBusy,
                onDenyAll = { onRunBatchAllow(false) },
                onAllowAllOnce = { onRunBatchAllow(true) },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth(),
            )
        } else if (showFooter && !footerBelowList) {
            ReviewRunningFloatingCapsule(
                runningJobsCount = runningJobsCount,
                onClick = onGoToPanorama,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 14.dp),
            )
        }
    }
}

@Composable
private fun ReviewFilterPillRow(
    activeFilter: OverviewReviewFilter,
    counts: OverviewReviewFilterCounts,
    onSelectFilter: (OverviewReviewFilter) -> Unit,
) {
    val colors = Palette.colors
    val chips = buildList {
        add(OverviewReviewFilter.All to YuyuStrings.t("All"))
        if (counts.team > 0 || activeFilter == OverviewReviewFilter.Team) {
            add(OverviewReviewFilter.Team to YuyuTeamStrings.t("Teams"))
        }
        if (counts.permission > 0 || activeFilter == OverviewReviewFilter.Permission) {
            add(OverviewReviewFilter.Permission to YuyuStrings.t("Permissions (inbox)"))
        }
        if (counts.plan > 0 || activeFilter == OverviewReviewFilter.Plan) {
            add(OverviewReviewFilter.Plan to YuyuStrings.t("Plans & decisions"))
        }
        if (counts.delivery > 0 || activeFilter == OverviewReviewFilter.Delivery) {
            add(OverviewReviewFilter.Delivery to YuyuStrings.t("Deliveries"))
        }
        if (counts.failure > 0 || activeFilter == OverviewReviewFilter.Failure) {
            add(OverviewReviewFilter.Failure to YuyuStrings.t("Failures"))
        }
    }
    LazyRow(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        items(chips, key = { it.first.name }) { (filter, label) ->
            val selected = filter == activeFilter
            val count = counts.countFor(filter)
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (selected) colors.inkFill else colors.card)
                    .border(0.5.dp, if (selected) colors.inkFill else colors.line, RoundedCornerShape(999.dp))
                    .clickable { onSelectFilter(filter) }
                    .padding(horizontal = 11.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Text(
                    text = label,
                    style = YuyuType.tag.copy(
                        fontSize = 12.5.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = if (selected) colors.onFill else colors.ink2,
                )
                Text(
                    text = "$count",
                    style = YuyuType.tag.copy(fontSize = 11.5.sp).tabular,
                    color = if (selected) colors.onFill.copy(alpha = 0.78f) else colors.ink3,
                )
            }
        }
    }
}

@Composable
private fun ReviewTierHeader(
    title: String,
    count: Int,
    topPadding: androidx.compose.ui.unit.Dp = 0.dp,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = topPadding, bottom = 2.dp, start = 2.dp, end = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = title,
            style = YuyuType.tag.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
        )
        Text(
            text = "$count",
            style = YuyuType.tag.copy(fontSize = 11.5.sp).tabular,
            color = colors.ink3,
        )
    }
}

/** What the card of a device that waits to be let into a team says. */
private fun DeviceToApprove.rowPresentation(): OverviewReviewRowPresentation {
    val isPhone = device.kind == TeamDeviceKind.PHONE
    val whose = device.name ?: YuyuTeamStrings.t("the new member")
    return OverviewReviewRowPresentation(
        key = device.request,
        title = when {
            device.isMine -> YuyuTeamStrings.t(if (isPhone) "Approve your new phone" else "Approve your new computer")
            else -> YuyuTeamStrings.tf(if (isPhone) "Approve %@’s phone" else "Approve %@’s computer", whose)
        },
        isTitleMono = false,
        kindLabel = YuyuTeamStrings.t("Device"),
        kindTone = InboxKindTone.Normal,
        sourceLabel = YuyuTeamStrings.tf(
            if (device.isMine) "%@ · Scan" else "%@ · Check 3 groups of digits",
            team.title,
        ),
        projectLabel = null,
        hostName = "",
        hostPlatform = null,
        showHost = false,
        timestampMs = device.askedAtMs,
        unread = false,
        deferred = false,
        batchEligible = false,
        failureMessage = null,
    )
}

@Composable
private fun ReviewDecisionCard(
    item: OverviewReviewItem,
    row: OverviewReviewRowPresentation,
    allHostStates: Map<String, HostUiState>,
    nowMs: Long,
    selected: Boolean,
    selecting: Boolean,
    checked: Boolean,
    onClick: () -> Unit,
) {
    ReviewCard(
        row = row,
        isDestructive = row.kindTone == InboxKindTone.Destructive && item.group == OverviewDecisionGroup.BLOCKING,
        nowMs = nowMs,
        selected = selected,
        selecting = selecting,
        checked = checked,
        onClick = onClick,
    ) { ReviewItemLeadMark(item = item, allHostStates = allHostStates) }
}

@Composable
private fun ReviewCard(
    row: OverviewReviewRowPresentation,
    isDestructive: Boolean,
    nowMs: Long,
    selected: Boolean,
    selecting: Boolean,
    checked: Boolean,
    onClick: () -> Unit,
    leadMark: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val cardShape = RoundedCornerShape(12.dp)
    val borderColor = when {
        selected -> colors.lineStrong
        isDestructive -> colors.dangerBorder
        else -> colors.line
    }
    val containerColor = when {
        selected -> colors.selected
        else -> colors.card
    }
    // A batch answers from here, so what it may allow is whole.
    val whole = selecting && row.batchEligible
    val cardAlpha = when {
        selecting && !row.batchEligible -> 0.52f
        row.deferred -> 0.76f
        else -> 1f
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(cardAlpha)
            .clip(cardShape)
            .background(containerColor)
            .border(if (selected) 1.dp else 0.5.dp, borderColor, cardShape)
            .clickable(enabled = !selecting || row.batchEligible, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (selecting) {
            Box(modifier = Modifier.padding(top = 2.dp)) {
                BatchCheckboxCircle(checked = checked, enabled = row.batchEligible)
            }
        } else {
            Box(modifier = Modifier.padding(top = 2.dp)) { leadMark() }
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (row.unread) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(colors.control),
                    )
                }
                Text(
                    text = if (whole) row.wholeTitle else row.title,
                    style = if (row.isTitleMono) {
                        YuyuType.code.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    } else {
                        YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium)
                    },
                    color = colors.ink,
                    // A row that can be picked for allowing several at once shows all of its request.
                    maxLines = if (row.batchEligible) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = formatCompactRelativeMs(row.timestampMs, nowMs),
                    style = YuyuType.tag.tabular,
                    color = colors.ink3,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val (tagFg, tagBg) = when (row.kindTone) {
                    InboxKindTone.Destructive -> colors.danger to colors.dangerTint
                    InboxKindTone.Risky -> colors.warning to colors.warningTint
                    InboxKindTone.Info -> colors.info to colors.infoTint
                    InboxKindTone.Normal -> colors.ink2 to colors.subtle
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(5.dp))
                        .background(tagBg)
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = row.kindLabel,
                        style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium),
                        color = tagFg,
                        maxLines = 1,
                    )
                }

                val metaParts = buildList {
                    if (row.sourceLabel.isNotBlank()) add(row.sourceLabel)
                    if (!row.projectLabel.isNullOrBlank()) add(row.projectLabel)
                }.joinToString(" · ")
                if (metaParts.isNotEmpty()) {
                    Text(
                        text = metaParts,
                        style = YuyuType.facts.copy(fontSize = 12.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }

                if (row.showHost) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        HostSystemIcon(system = row.hostPlatform, size = 10.dp, tint = colors.faint)
                        Text(
                            text = row.hostName,
                            style = YuyuType.tag.copy(fontSize = 11.sp),
                            color = colors.ink3,
                            maxLines = 1,
                        )
                    }
                }
            }

            if (selecting && !row.batchEligible) {
                Text(
                    text = YuyuStrings.t("Must be answered one by one"),
                    style = YuyuType.tag.copy(fontSize = 11.sp),
                    color = colors.ink3,
                )
            } else if (!row.failureMessage.isNullOrBlank()) {
                Text(
                    text = row.failureMessage,
                    style = YuyuType.tag.copy(fontSize = 11.5.sp),
                    color = colors.danger,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (!selecting) {
            Box(modifier = Modifier.padding(top = 4.dp)) {
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
            }
        }
    }
}

@Composable
internal fun ReviewItemLeadMark(
    item: OverviewReviewItem,
    allHostStates: Map<String, HostUiState>,
) {
    val colors = Palette.colors
    when (item) {
        is OverviewReviewItem.Blocking -> {
            NeedItemMark(
                item = item.entry.needItem,
                bot = item.entry.needItem.bot(allHostStates),
                size = 24.dp,
            )
        }
        is OverviewReviewItem.BotWorktreeDelivery -> {
            val bot = item.bot
            if (bot != null) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 24.dp,
                    botId = bot.id,
                    host = item.host,
                )
            } else {
                YuyuIconView(icon = YuyuIcon.Bot, size = 20.dp, tint = colors.ink2)
            }
        }
        is OverviewReviewItem.InboxMessage -> {
            val msg = item.item
            val bot = msg.botId?.let { item.hostState.bot(it) }
            val msgAgentId = msg.agentId
            when {
                bot != null -> BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 24.dp,
                    botId = bot.id,
                    host = item.host,
                )
                !msgAgentId.isNullOrBlank() -> AgentMark(agentId = msgAgentId, size = 22.dp)
                else -> YuyuIconView(icon = YuyuIcon.Inbox, size = 20.dp, tint = colors.ink2)
            }
        }
    }
}

@Composable
private fun BatchCheckboxCircle(checked: Boolean, enabled: Boolean) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(20.dp)
            .clip(CircleShape)
            .background(if (checked) colors.inkFill else colors.card)
            .border(
                width = if (checked) 0.dp else 1.dp,
                color = if (!enabled) colors.lineSubtle else if (checked) colors.inkFill else colors.lineStrong,
                shape = CircleShape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (checked) {
            YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.onFill)
        }
    }
}

@Composable
private fun ReviewCaughtUpEmptyState(
    runningJobsCount: Int,
    onGoToPanorama: () -> Unit,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Check, size = 20.dp, tint = colors.ok)
            }
            Text(
                text = YuyuStrings.t("All caught up (overview)"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            Text(
                text = if (runningJobsCount > 0) {
                    YuyuStrings.tf("%lld jobs keep running in the background", runningJobsCount.toLong())
                } else {
                    YuyuStrings.t("All review items are cleared. Switch to Panorama to inspect active jobs and recent deliveries.")
                },
                style = YuyuType.facts,
                color = colors.ink3,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
            Spacer(Modifier.height(4.dp))
            YuyuButton(
                text = YuyuStrings.t("Go to panorama"),
                icon = YuyuIcon.Activity,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onGoToPanorama,
            )
        }
    }
}

@Composable
private fun ReviewRunningFloatingCapsule(
    runningJobsCount: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(999.dp)
    Surface(
        modifier = modifier,
        shape = shape,
        color = colors.card,
        shadowElevation = 6.dp,
        border = androidx.compose.foundation.BorderStroke(0.5.dp, colors.line),
    ) {
        Row(
            modifier = Modifier
                .clickable(onClick = onClick)
                .padding(horizontal = 14.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Text(
                text = when {
                    runningJobsCount == 1 -> YuyuStrings.tf("%lld job running", 1L)
                    runningJobsCount > 1 -> YuyuStrings.tf("%lld jobs running", runningJobsCount.toLong())
                    else -> YuyuStrings.t("View panorama & recent deliveries")
                },
                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium).tabular,
                color = colors.ink,
            )
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
        }
    }
}

@Composable
private fun OverviewBatchActionDock(
    selectedCount: Int,
    busy: Boolean,
    onDenyAll: () -> Unit,
    onAllowAllOnce: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .background(colors.card)
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        AnswerRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Deny all"),
                style = YuyuButtonStyle.Danger,
                enabled = !busy && selectedCount > 0,
                onClick = onDenyAll,
                modifier = Modifier.weight(1f),
            )
            YuyuButton(
                text = "${YuyuStrings.t("Allow all once")} ($selectedCount)",
                style = YuyuButtonStyle.Primary,
                enabled = !busy && selectedCount > 0,
                loading = busy,
                onClick = onAllowAllOnce,
                modifier = Modifier.weight(1.4f),
            )
        }
    }
}
