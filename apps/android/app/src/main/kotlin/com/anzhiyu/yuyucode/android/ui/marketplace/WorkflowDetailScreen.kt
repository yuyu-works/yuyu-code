package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_OPEN_MS
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.addCommunityWorkflow
import com.anzhiyu.yuyucode.kit.client.approveWorkflow
import com.anzhiyu.yuyucode.kit.client.communityInstalled
import com.anzhiyu.yuyucode.kit.client.keepMyWorkflow
import com.anzhiyu.yuyucode.kit.client.marketConnections
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.pinWorkflowStep
import com.anzhiyu.yuyucode.kit.client.refreshWorkflow
import com.anzhiyu.yuyucode.kit.client.removeWorkflow
import com.anzhiyu.yuyucode.kit.client.setWorkflowEnabled
import com.anzhiyu.yuyucode.kit.client.undoWorkflowApprove
import com.anzhiyu.yuyucode.kit.client.workflow
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketUpdateOutcome
import com.anzhiyu.yuyucode.kit.model.MarketVersion
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowFile
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowSource
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionDiff
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionReviewPolicy
import com.anzhiyu.yuyucode.kit.model.modelWords
import com.anzhiyu.yuyucode.kit.model.phoneStepPick
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs

internal sealed class WorkflowDetailPinAction {
    data object DismissOnly : WorkflowDetailPinAction()
    data class Send(val pick: StepPick?) : WorkflowDetailPinAction()
}

internal fun workflowDetailPinAction(
    currentPin: StepPick?,
    tappedAgentId: String?,
): WorkflowDetailPinAction {
    if (tappedAgentId == null) {
        return if (currentPin == null) {
            WorkflowDetailPinAction.DismissOnly
        } else {
            WorkflowDetailPinAction.Send(null)
        }
    }
    if (currentPin?.agentId == tappedAgentId) {
        return WorkflowDetailPinAction.DismissOnly
    }
    return WorkflowDetailPinAction.Send(
        phoneStepPick(StepPick(agentId = tappedAgentId), own = currentPin),
    )
}

// ============================================================================
// WorkflowDetailScreen：Workflow 详情页（流程图、步骤指派、依赖、审批、启停与启动）
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkflowDetailScreen(
    app: AppModel,
    host: HostModel,
    workflowId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current

    var snapshot by remember(host.id, workflowId) { mutableStateOf(WorkflowDetailSnapshot()) }
    val routes = hostUi.marketRoutes
    val keyNames = key(routes) { routes.keyNames.collectAsState().value }
    val latestReloadSeq = remember(host.id, workflowId) { longArrayOf(0L) }
    val file = snapshot.file
    var marketSettings by remember { mutableStateOf<MarketSettings?>(null) }
    var connections by remember { mutableStateOf<Map<String, MarketConnection>>(emptyMap()) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var fileSheetTarget by remember { mutableStateOf<WorkflowFileSheetTarget?>(null) }
    var pinStepTarget by remember { mutableStateOf<WorkflowStep?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    var showOverflowMenu by remember { mutableStateOf(false) }
    var communityUpdateVersion by remember(host.id, workflowId) { mutableStateOf<String?>(null) }
    val isOnline = hostUi.effectiveLinkVisual() == HostLinkVisual.Online

    suspend fun reload(preserveError: Boolean = false) {
        val readToken = snapshot.readGeneration
        val reloadSeq = ++latestReloadSeq[0]
        loading = true
        if (!preserveError) error = null
        try {
            runCatching {
                val loaded = host.client.workflow(workflowId)
                if (snapshot.isCurrentRead(readToken)) {
                    snapshot = snapshot.onReadSucceeded(loaded, readToken)
                    if (!preserveError) error = null
                    val baseline = loaded.entry.settledCommunityVersion
                    val remembered = communityUpdateVersion
                    if (baseline != null && remembered != null && MarketVersion.compare(remembered, baseline) <= 0) {
                        communityUpdateVersion = null
                    }
                    val fetchedMarket = runCatching { host.client.marketplace() }.getOrNull()
                    val fetchedConnections = runCatching { host.client.marketConnections() }.getOrDefault(emptyMap())
                    routes.reloadKeys(host.client)
                    if (snapshot.isCurrentRead(readToken)) {
                        marketSettings = fetchedMarket
                        connections = fetchedConnections
                    }
                }
            }.onFailure {
                if (snapshot.isCurrentRead(readToken) && (!preserveError || error == null)) {
                    error = it.message ?: YuyuStrings.t("Could not load workflow")
                }
            }
        } finally {
            if (reloadSeq == latestReloadSeq[0]) {
                loading = false
            }
        }
    }

    LaunchedEffect(host.id, workflowId, routes) { reload() }

    val entry = file?.entry
    val workflow = entry?.workflow
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val communityOrigin = entry?.origin as? WorkflowOrigin.Community
    val canRefresh = entry?.origin is WorkflowOrigin.GitHub
    val canDelete = entry != null && entry.source != WorkflowSource.OFFICIAL && entry.plugin.isNullOrBlank()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        MarketTopBar(
            title = entry?.name ?: workflowId,
            subtitle = hostUi.name,
            onBack = onBack,
            trailing = {
                if (entry != null) {
                    Box {
                        MarketIconButton(
                            icon = YuyuIcon.More,
                            enabled = !busy,
                            onClick = { showOverflowMenu = true },
                        )
                        DropdownMenu(
                            expanded = showOverflowMenu,
                            onDismissRequest = { showOverflowMenu = false },
                            containerColor = colors.raised,
                        ) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Check for updates"), color = colors.ink) },
                                leadingIcon = { YuyuIconView(YuyuIcon.Refresh, size = 18.dp, tint = colors.ink2) },
                                onClick = {
                                    showOverflowMenu = false
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            when {
                                                canRefresh -> {
                                                    val res = host.client.refreshWorkflow(workflowId)
                                                    snapshot = snapshot.onEntryUpdated(res.entry)
                                                    if (res.changed) reload(preserveError = true)
                                                    app.showToast(
                                                        if (res.changed) YuyuStrings.t("Updated from GitHub — review and approve")
                                                        else YuyuStrings.t("Up to date"),
                                                    )
                                                }
                                                communityOrigin != null -> {
                                                    val ci = host.client.communityInstalled(refresh = true)
                                                    host.marketplaceState.update { it.copy(communityInstalledState = ci) }
                                                    val readToken = snapshot.readGeneration
                                                    val latestFile = runCatching { host.client.workflow(workflowId) }.getOrNull()
                                                    if (latestFile != null) {
                                                        snapshot = snapshot.onReadSucceeded(latestFile, readToken)
                                                    }
                                                    val baseline = (snapshot.file?.entry ?: entry).settledCommunityVersion
                                                        ?: communityOrigin.version
                                                    val nextVer = ci.standings[communityOrigin.listingId]
                                                        ?.updateFrom(baseline)
                                                    communityUpdateVersion = nextVer
                                                    app.showToast(
                                                        if (nextVer != null) YuyuStrings.tf("Update v%@ available", nextVer)
                                                        else YuyuStrings.t("Up to date"),
                                                    )
                                                }
                                                else -> {
                                                    reload()
                                                    app.showToast(YuyuStrings.t("Up to date"))
                                                }
                                            }
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                            if (communityOrigin != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("View in Discover"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Marketplace, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showOverflowMenu = false
                                        onNavigate(AppRoute.MarketItem(host.id, "community", communityOrigin.listingId))
                                    },
                                )
                            }
                            if (canDelete) {
                                HorizontalDivider(color = colors.lineSubtle)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Remove"), color = colors.dangerStrong) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Trash, size = 18.dp, tint = colors.dangerStrong) },
                                    onClick = {
                                        showOverflowMenu = false
                                        confirmRemove = true
                                    },
                                )
                            }
                        }
                    }
                }
            },
        )

        Box(modifier = Modifier.weight(1f)) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 92.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (!error.isNullOrBlank() || (snapshot.awaitingMatchingRead && !loading)) {
                    item(key = "workflow_error_retry") {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                            Text(
                                text = error?.takeIf { it.isNotBlank() }
                                    ?: YuyuStrings.t("Couldn't read the file"),
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                            if (!isOnline) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = workflowOfflineRetryHint(hostUi.name),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            Spacer(Modifier.height(8.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !loading && !busy && isOnline,
                                onClick = { scope.launch { reload() } },
                            )
                        }
                    }
                }

                val visibleCommunityUpdate = communityUpdateVersion?.takeIf { target ->
                    val baseline = entry?.settledCommunityVersion
                    baseline == null || MarketVersion.compare(target, baseline) > 0
                }
                if (visibleCommunityUpdate != null && communityOrigin != null) {
                    item(key = "workflow_community_update") {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f).padding(end = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Update available"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.tf("Update v%@ available", visibleCommunityUpdate),
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                    )
                                }
                                YuyuButton(
                                    text = YuyuStrings.t("Update"),
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    loading = busy,
                                    enabled = !busy,
                                    onClick = {
                                        busy = true
                                        error = null
                                        scope.launch {
                                            runCatching {
                                                val updated = host.client.addCommunityWorkflow(communityOrigin.listingId)
                                                val outcome = MarketUpdateOutcome.forWorkflowUpdate(
                                                    beforeVersion = communityOrigin.version,
                                                    after = updated,
                                                )
                                                snapshot = snapshot.onEntryUpdated(updated)
                                                host.marketplaceState.markInstalledDirty()
                                                communityUpdateVersion = null
                                                reload()
                                                val toastText = when (outcome) {
                                                    MarketUpdateOutcome.UPDATED -> YuyuStrings.t("Updated")
                                                    MarketUpdateOutcome.NEEDS_CONFIRMATION -> {
                                                        val nextVersion = updated.pending?.version
                                                            ?: (updated.origin as? WorkflowOrigin.Community)?.version
                                                        if (!nextVersion.isNullOrBlank()) {
                                                            YuyuStrings.tf(
                                                                "%@ updated to %@. Approve the new version to use it.",
                                                                updated.name,
                                                                nextVersion,
                                                            )
                                                        } else {
                                                            YuyuStrings.t("Waiting for your approval")
                                                        }
                                                    }
                                                    else -> YuyuStrings.t("Up to date")
                                                }
                                                app.showToast(toastText)
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                if (loading && entry == null) {
                    item { MarketLoadingCard(YuyuStrings.t("Loading workflow…")) }
                } else if (entry == null) {
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Workflow not found."), style = YuyuType.body, color = colors.ink3)
                        }
                    }
                } else {
                    val (shownTitle, shownDesc) = workflow?.text(locale) ?: (entry.name to "")

                    val stagedPending = entry.pending
                    if (stagedPending != null) {
                        val pendingTitle = workflowPendingBannerTitle(stagedPending)
                        val pendingBody = workflowPendingBannerBody(entry, stagedPending)
                        item(key = "workflow_pending_version") {
                            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.attRing) {
                                Text(
                                    text = pendingTitle,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = pendingBody,
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                                Spacer(Modifier.height(10.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Compare new version"),
                                    icon = YuyuIcon.GitCompare,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = {
                                        fileSheetTarget = WorkflowFileSheetTarget.PendingVersion(stagedPending.hash)
                                    },
                                )
                            }
                        }
                    }

                    // 1. 头部概要、启停开关与统计指标
                    item {
                        val onToggleWorkflow: (Boolean) -> Unit = { on ->
                            scope.launch {
                                runCatching {
                                    val updated = host.client.setWorkflowEnabled(workflowId, on)
                                    host.marketplaceState.markInstalledDirty()
                                    snapshot = snapshot.onEntryUpdated(updated)
                                }.onFailure { error = it.message }
                            }
                        }
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .kettuSwitchRow(
                                        checked = entry.enabled,
                                        onCheckedChange = onToggleWorkflow,
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = shownTitle,
                                    style = YuyuType.pageTitle.copy(fontSize = 20.sp),
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                val awaitsApproval = entry.approval == WorkflowApproval.PENDING || entry.approval == WorkflowApproval.CHANGED
                                YuyuTag(
                                    text = entry.approval.rawValue.uppercase(Locale.ROOT),
                                    color = if (entry.usable) colors.success else if (awaitsApproval) colors.att else colors.warning,
                                    background = if (entry.usable) colors.successTint else if (awaitsApproval) colors.attTint else colors.warningTint,
                                )
                                YuyuSwitch(
                                    checked = entry.enabled,
                                    onCheckedChange = onToggleWorkflow,
                                    decorative = true,
                                )
                            }
                            if (!entry.plugin.isNullOrBlank()) {
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = YuyuStrings.tf("Included with plugin %@", entry.plugin!!),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                )
                            }
                            if (shownDesc.isNotBlank()) {
                                Spacer(Modifier.height(6.dp))
                                Text(text = shownDesc, style = YuyuType.body, color = colors.ink2)
                            }
                            if (workflow != null) {
                                Spacer(Modifier.height(12.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    WorkflowStatPill(
                                        label = YuyuStrings.t("Steps"),
                                        value = workflow.steps.size.toString(),
                                        modifier = Modifier.weight(1f),
                                    )
                                    WorkflowStatPill(
                                        label = YuyuStrings.t("Reviews"),
                                        value = workflow.steps.count { it.youReview || it.by == StepBy.YOU }.toString(),
                                        modifier = Modifier.weight(1f),
                                    )
                                    WorkflowStatPill(
                                        label = YuyuStrings.t("Send-back limit"),
                                        value = workflow.sendBackLimit.toString(),
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            }
                        }
                    }

                    // 2. 审批横幅（Pending / Changed 时展示时间、查看 Diff 与批准按钮）
                    if (entry.approval == WorkflowApproval.PENDING || entry.approval == WorkflowApproval.CHANGED) {
                        val effectiveApprovedAt = file?.approved?.approvedAt ?: entry.approvedAt
                        val effectiveChangedAt = file?.approved?.changedAt ?: entry.changedAt
                        item {
                            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.attRing) {
                                SelectionContainer {
                                    Text(
                                        text = if (entry.approval == WorkflowApproval.CHANGED) {
                                            if (entry.origin is WorkflowOrigin.GitHub) {
                                                YuyuStrings.t("It changed on GitHub since you approved it. New tasks can't use it until you approve this version.")
                                            } else {
                                                YuyuStrings.t("It changed since you approved it. New tasks can't use it until you approve this version.")
                                            }
                                        } else {
                                            YuyuStrings.t("Review the steps below before letting agents run this workflow.")
                                        },
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                    )
                                }
                                if (entry.approval == WorkflowApproval.CHANGED && (effectiveApprovedAt != null || effectiveChangedAt != null)) {
                                    Spacer(Modifier.height(6.dp))
                                    WorkflowChangedTimesRow(
                                        approvedAt = effectiveApprovedAt,
                                        changedAt = effectiveChangedAt,
                                    )
                                }
                                if (snapshot.awaitingMatchingRead && !loading && !isOnline) {
                                    Spacer(Modifier.height(6.dp))
                                    Text(
                                        text = workflowOfflineRetryHint(hostUi.name),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                Spacer(Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    if (entry.approval == WorkflowApproval.CHANGED && (!file?.text.isNullOrBlank() || entry.file != null)) {
                                        YuyuButton(
                                            text = YuyuStrings.t("View changes"),
                                            icon = YuyuIcon.GitCompare,
                                            style = YuyuButtonStyle.Subtle,
                                            modifier = Modifier.weight(1f),
                                            onClick = { fileSheetTarget = WorkflowFileSheetTarget.Current },
                                        )
                                    }
                                    val currentApprovalHash = snapshot.currentApprovalHash(isOnline)
                                    if (snapshot.awaitingMatchingRead && !loading) {
                                        YuyuButton(
                                            text = YuyuStrings.t("Try again"),
                                            style = YuyuButtonStyle.Subtle,
                                            enabled = !busy && isOnline,
                                            modifier = Modifier.weight(1f),
                                            onClick = { scope.launch { reload() } },
                                        )
                                    }
                                    YuyuButton(
                                        text = if (busy) YuyuStrings.t("Approving…") else YuyuStrings.t("Approve & enable"),
                                        icon = YuyuIcon.CheckCircle,
                                        enabled = !busy && currentApprovalHash != null,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            val targetHash = currentApprovalHash ?: return@YuyuButton
                                            busy = true
                                            error = null
                                            scope.launch {
                                                if (!host.answers.verifyAllow(allows = true)) {
                                                    busy = false
                                                    return@launch
                                                }
                                                val liveHash = snapshot.currentApprovalHash(host.isOnline)
                                                if (liveHash != targetHash) {
                                                    error = YuyuStrings.t("The file changed while you were looking at it. This is the new version; look at it again before you approve.")
                                                    reload(preserveError = true)
                                                    busy = false
                                                    return@launch
                                                }
                                                runCatching {
                                                    val approved = host.client.approveWorkflow(workflowId, targetHash)
                                                    host.marketplaceState.markInstalledDirty()
                                                    snapshot = snapshot.onApprovedCurrent(approved, targetHash)
                                                    app.showToast(YuyuStrings.t("Workflow approved"))
                                                }.onFailure { err ->
                                                    error = if ((err as? HostRpcException)?.code == "conflict") {
                                                        YuyuStrings.t("The file changed while you were looking at it. This is the new version; look at it again before you approve.")
                                                    } else {
                                                        err.message
                                                    }
                                                    reload(preserveError = true)
                                                }
                                                busy = false
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }

                    // 3. 校验错误列表
                    if (entry.problems.isNotEmpty()) {
                        item {
                            YuyuSectionHeader(title = YuyuStrings.t("Validation issues"), count = entry.problems.size)
                            Spacer(Modifier.height(4.dp))
                            YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                                SelectionContainer {
                                    Column {
                                        entry.problems.forEachIndexed { idx, p ->
                                            if (idx > 0) {
                                                Spacer(Modifier.height(6.dp))
                                                MarketCardDivider(startIndent = 0.dp)
                                                Spacer(Modifier.height(6.dp))
                                            }
                                            Text(text = p.at, style = YuyuType.code, color = colors.dangerStrong)
                                            Text(text = p.shownMessage, style = YuyuType.facts, color = colors.ink2)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 4. 步骤流程图可视化预览
                    if (workflow != null) {
                        item {
                            val flowchart = remember(workflow, locale) { workflow.toFlowchart(locale = locale) }
                            YuyuSectionHeader(title = YuyuStrings.t("Flowchart"), count = flowchart.nodes.size)
                            Spacer(Modifier.height(4.dp))
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                flowchart.nodes.forEachIndexed { idx, node ->
                                    val outgoing = flowchart.edges.filter { it.from == node.id }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        verticalAlignment = Alignment.Top,
                                    ) {
                                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Box(
                                                modifier = Modifier
                                                    .size(26.dp)
                                                    .clip(CircleShape)
                                                    .background(colors.subtle)
                                                    .border(
                                                        0.5.dp,
                                                        colors.line,
                                                        CircleShape,
                                                    ),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(
                                                    text = "${idx + 1}",
                                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Bold),
                                                    color = colors.ink2,
                                                )
                                            }
                                            if (idx < flowchart.nodes.lastIndex) {
                                                Canvas(modifier = Modifier.width(2.dp).height(28.dp)) {
                                                    drawLine(
                                                        color = colors.lineStrong,
                                                        start = Offset(size.width / 2f, 0f),
                                                        end = Offset(size.width / 2f, size.height),
                                                        strokeWidth = 2.dp.toPx(),
                                                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 4f)),
                                                    )
                                                }
                                            }
                                        }

                                        Column(
                                            modifier = Modifier
                                                .weight(1f)
                                                .padding(bottom = if (idx < flowchart.nodes.lastIndex) 10.dp else 0.dp),
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(text = node.name, style = YuyuType.rowTitle, color = colors.ink)
                                                YuyuTag(
                                                    text = if (node.by == StepBy.YOU) YuyuStrings.t("You") else YuyuStrings.t("Agent"),
                                                    color = colors.ink2,
                                                    background = colors.subtle,
                                                )
                                                if (node.youReview) {
                                                    YuyuTag(
                                                        text = YuyuStrings.t("Review (step)"),
                                                        color = colors.ink2,
                                                        background = colors.subtle,
                                                    )
                                                }
                                            }
                                            if (outgoing.isNotEmpty()) {
                                                Spacer(Modifier.height(4.dp))
                                                outgoing.forEach { edge ->
                                                    val dest = if (edge.to != null) {
                                                        workflow.stepName(edge.to!!, locale)
                                                    } else {
                                                        edge.end?.rawValue?.uppercase(Locale.ROOT) ?: "END"
                                                    }
                                                    val arrowPrefix = if (edge.back) "↩ " else "→ "
                                                    Text(
                                                        text = "$arrowPrefix${workflow.outcomeName(edge.from, edge.outcome, locale)}: $dest",
                                                        style = YuyuType.facts,
                                                        color = colors.ink3,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // 5. Who does each step（步骤指派 Agent）
                        val agentSteps = workflow.steps.filter { it.by == StepBy.AGENT }
                        if (agentSteps.isNotEmpty()) {
                            item {
                                YuyuSectionHeader(title = YuyuStrings.t("Who does each step"), count = agentSteps.size)
                                Spacer(Modifier.height(4.dp))
                                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                    agentSteps.forEachIndexed { idx, step ->
                                        if (idx > 0) MarketCardDivider()
                                        val pin = entry.pins[step.id]
                                        val pinnedName = pin?.let { p ->
                                            val agName = hostUi.agents.firstOrNull { it.id == p.agentId }?.name ?: p.agentId
                                            val modelLabel = hostUi.formatModelChoiceLabel(p.agentId, p.model)
                                            val effortLabel = hostUi.formatEffortChoiceLabel(p.agentId, p.model, p.effort)
                                            modelWords(agName, modelLabel, effortLabel)
                                        } ?: YuyuStrings.t("Auto pick")
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { pinStepTarget = step }
                                                .padding(horizontal = 14.dp, vertical = 12.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            if (pin != null) {
                                                AgentMark(agentId = pin.agentId, size = 20.dp)
                                            } else {
                                                YuyuIconView(icon = YuyuIcon.Sparkles, size = 18.dp, tint = colors.ink3)
                                            }
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(text = workflow.stepName(step.id, locale), style = YuyuType.rowTitle, color = colors.ink)
                                                Text(text = pinnedName, style = YuyuType.facts, color = colors.ink3)
                                            }
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                        }
                                    }
                                }
                            }
                        }

                        // 6. Uses 工具依赖清单
                        val neededMcp = workflow.steps.flatMap { it.tools.mcp }.distinct()
                        val neededSkills = workflow.steps.flatMap { it.tools.skills }.distinct()
                        if (neededMcp.isNotEmpty() || neededSkills.isNotEmpty()) {
                            item {
                                YuyuSectionHeader(title = YuyuStrings.t("Uses"))
                                Spacer(Modifier.height(4.dp))
                                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                    neededMcp.forEach { name ->
                                        val row = workflowMcpUseState(name, marketSettings, connections, keyNames)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(text = "MCP · ${row.displayName}", style = YuyuType.facts, color = colors.ink)
                                            YuyuTag(
                                                text = when {
                                                    row.unchecked -> YuyuStrings.t("Not checked yet")
                                                    row.ready -> YuyuStrings.t("Ready")
                                                    else -> YuyuStrings.t("Missing")
                                                },
                                                color = if (row.ready) colors.success else colors.warning,
                                                background = if (row.ready) colors.successTint else colors.warningTint,
                                            )
                                        }
                                    }
                                    neededSkills.forEach { name ->
                                        val row = workflowSkillUseState(name, marketSettings)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(text = "Skill · ${row.displayName}", style = YuyuType.facts, color = colors.ink)
                                            YuyuTag(
                                                text = if (row.ready) YuyuStrings.t("Ready") else YuyuStrings.t("Missing"),
                                                color = if (row.ready) colors.success else colors.warning,
                                                background = if (row.ready) colors.successTint else colors.warningTint,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 7. 源文件与 Diff 查看入口
                    val rawSource = file?.text
                    val filePath = entry.file
                    if (!rawSource.isNullOrBlank() || !filePath.isNullOrBlank()) {
                        val effectiveApprovedAt = file?.approved?.approvedAt ?: entry.approvedAt
                        val effectiveChangedAt = file?.approved?.changedAt ?: entry.changedAt
                        item {
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { fileSheetTarget = WorkflowFileSheetTarget.Current },
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(
                                        icon = if (entry.approval == WorkflowApproval.CHANGED) YuyuIcon.GitCompare else YuyuIcon.Doc,
                                        size = 18.dp,
                                        tint = colors.ink2,
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (entry.approval == WorkflowApproval.CHANGED) {
                                                YuyuStrings.t("Changes")
                                            } else {
                                                YuyuStrings.t("File")
                                            },
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        if (!filePath.isNullOrBlank()) {
                                            Text(
                                                text = filePath.substringAfterLast('/'),
                                                style = YuyuType.code.copy(fontSize = 12.sp),
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    if (!rawSource.isNullOrBlank()) {
                                        YuyuButton(
                                            text = YuyuStrings.t("Copy"),
                                            style = YuyuButtonStyle.Ghost,
                                            compact = true,
                                            onClick = {
                                                clipboard.setText(AnnotatedString(rawSource))
                                                app.showToast(YuyuStrings.t("Source copied"))
                                            },
                                        )
                                    }
                                    YuyuIconView(
                                        icon = YuyuIcon.ChevronRight,
                                        size = 16.dp,
                                        tint = colors.faint,
                                    )
                                }
                                if (entry.approval == WorkflowApproval.CHANGED && workflow == null &&
                                    (effectiveApprovedAt != null || effectiveChangedAt != null)
                                ) {
                                    Spacer(Modifier.height(8.dp))
                                    WorkflowChangedTimesRow(
                                        approvedAt = effectiveApprovedAt,
                                        changedAt = effectiveChangedAt,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 底部吸底主操作按钮：使用该 Workflow 发起任务
            if (entry != null) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(colors.app)
                        .border(0.5.dp, colors.lineSubtle)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                ) {
                    YuyuButton(
                        text = YuyuStrings.t("Start task with this workflow"),
                        icon = YuyuIcon.Play,
                        enabled = entry.usable && entry.enabled,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            onNavigate(
                                AppRoute.NewSession(
                                    NewSessionTarget(
                                        hostId = host.id,
                                        draft = "Use workflow \"${entry.name}\": ",
                                    ),
                                ),
                            )
                        },
                    )
                }
            }
        }
    }

    // 步骤 Agent 指派 Sheet
    pinStepTarget?.let { step ->
        val currentPin = entry?.pins?.get(step.id)
        ModalBottomSheet(
            onDismissRequest = { pinStepTarget = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.desk,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("Assign agent for %@", workflow?.stepName(step.id, locale) ?: step.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            pinStepTarget = null
                            when (val action = workflowDetailPinAction(currentPin, tappedAgentId = null)) {
                                WorkflowDetailPinAction.DismissOnly -> Unit
                                is WorkflowDetailPinAction.Send -> scope.launch {
                                    runCatching {
                                        val updated = host.client.pinWorkflowStep(workflowId, step.id, action.pick)
                                        snapshot = snapshot.onEntryUpdated(updated)
                                    }.onFailure { error = it.message }
                                }
                            }
                        },
                    backgroundColor = colors.card,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = YuyuStrings.t("Auto pick (recommended)"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        if (currentPin == null) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                        }
                    }
                }
                hostUi.agents.forEach { ag ->
                    val isSelected = currentPin?.agentId == ag.id
                    val modelDetail = currentPin?.takeIf { isSelected }?.let { pin ->
                        modelWords(
                            hostUi.formatModelChoiceLabel(pin.agentId, pin.model),
                            hostUi.formatEffortChoiceLabel(pin.agentId, pin.model, pin.effort),
                        ).takeIf { it.isNotEmpty() }
                    }
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                pinStepTarget = null
                                when (val action = workflowDetailPinAction(currentPin, tappedAgentId = ag.id)) {
                                    WorkflowDetailPinAction.DismissOnly -> Unit
                                    is WorkflowDetailPinAction.Send -> scope.launch {
                                        runCatching {
                                            val updated = host.client.pinWorkflowStep(workflowId, step.id, action.pick)
                                            snapshot = snapshot.onEntryUpdated(updated)
                                        }.onFailure { error = it.message }
                                    }
                                }
                            },
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            AgentMark(agentId = ag.id, size = 20.dp)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = ag.name, style = YuyuType.rowTitle, color = colors.ink)
                                if (modelDetail != null) {
                                    Text(text = modelDetail, style = YuyuType.facts, color = colors.ink3)
                                }
                            }
                            if (isSelected) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
        }
    }

    val activeSheetTarget = fileSheetTarget
    if (activeSheetTarget != null && entry != null) {
        val shownName = workflow?.text(locale)?.first ?: entry.name
        WorkflowFileSheet(
            host = host,
            entry = entry,
            initialSnapshot = snapshot,
            reviewPendingHash = (activeSheetTarget as? WorkflowFileSheetTarget.PendingVersion)?.hash,
            readGeneration = { snapshot.readGeneration },
            onLoaded = { loaded, readToken ->
                if (snapshot.isCurrentRead(readToken)) {
                    snapshot = snapshot.onReadSucceeded(loaded, readToken)
                    error = null
                }
            },
            onCopy = { text ->
                clipboard.setText(AnnotatedString(text))
                app.showToast(YuyuStrings.t("Source copied"))
            },
            onApprovedPending = { approved, shownHash, reviewedText ->
                val copyId = approved.replacedCopy?.trim()?.takeIf { it.isNotEmpty() }
                snapshot = snapshot.onApprovedPending(approved, shownHash, reviewedText)
                host.marketplaceState.markInstalledDirty()
                scope.launch { reload(preserveError = true) }
                val approvedMsg = YuyuStrings.tf("Approved the new version of %@", shownName)
                if (copyId != null) {
                    app.showAsyncToast(
                        message = "$approvedMsg ${YuyuStrings.t("Your version was kept as a copy first.")}",
                        actionLabel = YuyuStrings.t("Undo"),
                        onAction = {
                            runCatching {
                                val restored = host.client.undoWorkflowApprove(workflowId, copyId)
                                snapshot = snapshot.onUndoneApprove(restored)
                                host.marketplaceState.markInstalledDirty()
                                app.showToast(YuyuStrings.tf("Your version of %@ is back", shownName))
                            }.onFailure { err ->
                                app.showToast(YuyuStrings.tf("Couldn’t undo: %@", err.message ?: ""))
                            }
                            host.marketplaceState.markInstalledDirty()
                            runCatching { reload(preserveError = true) }
                        },
                    )
                } else {
                    app.showToast(approvedMsg)
                }
            },
            onKeptMine = { kept ->
                snapshot = snapshot.onKeptMine(kept)
                host.marketplaceState.markInstalledDirty()
                scope.launch { reload(preserveError = true) }
                app.showToast(
                    "${YuyuStrings.tf("Kept your version of %@", shownName)} ${YuyuStrings.t("This new version won’t be offered again. A newer one will.")}",
                )
            },
            onDismiss = { fileSheetTarget = null },
        )
    }

    if (confirmRemove && entry != null) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Remove %@?", entry.name), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("This workflow will be deleted from this computer."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        scope.launch {
                            runCatching {
                                host.client.removeWorkflow(workflowId)
                                host.marketplaceState.markInstalledDirty()
                                app.showToast(YuyuStrings.t("Workflow removed"))
                                onBack()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Remove"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemove = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

internal fun workflowOfflineRetryHint(hostName: String): String {
    val trimmed = hostName.trim()
    return if (trimmed.isNotEmpty()) {
        YuyuStrings.tf("%@ isn't connected. Try again once it's back.", trimmed)
    } else {
        YuyuStrings.t("The computer isn't connected. Try again once it's back.")
    }
}

internal data class WorkflowDetailSnapshot(
    val file: WorkflowFile? = null,
    /**
     * True when the entry changed out-of-band (for example after undoing an approval or refreshing
     * a changed file) without a matching `workflows.read` snapshot. While true, cached text,
     * baseline, and pending reads are cleared and current approval stays disabled until reload.
     */
    val awaitingMatchingRead: Boolean = false,
    /** Bumped on every mutation receipt so late reads started beforehand are dropped wholesale. */
    val readGeneration: Long = 0L,
) {
    fun isCurrentRead(readToken: Long): Boolean = readToken == readGeneration

    fun onReadSucceeded(
        loaded: WorkflowFile,
        readToken: Long = readGeneration,
    ): WorkflowDetailSnapshot {
        if (readToken != readGeneration) return this
        return WorkflowDetailSnapshot(
            file = loaded,
            awaitingMatchingRead = false,
            readGeneration = readGeneration,
        )
    }

    fun onApprovedPending(
        approved: WorkflowEntry,
        shownHash: String,
        reviewedText: String,
    ): WorkflowDetailSnapshot {
        val cleanEntry = approved.copy(replacedCopy = null)
        val textMatches = cleanEntry.hash.isNotEmpty() &&
            cleanEntry.hash == shownHash &&
            reviewedText.isNotEmpty()
        return WorkflowDetailSnapshot(
            file = WorkflowFile(
                entry = cleanEntry,
                text = if (textMatches) reviewedText else null,
                approved = null,
                pending = null,
            ),
            awaitingMatchingRead = !textMatches,
            readGeneration = readGeneration + 1,
        )
    }

    fun onApprovedCurrent(approved: WorkflowEntry, targetHash: String): WorkflowDetailSnapshot {
        val current = file
        val cleanEntry = approved.copy(replacedCopy = null)
        val sameActive = !awaitingMatchingRead &&
            current != null &&
            cleanEntry.hash.isNotEmpty() &&
            cleanEntry.hash == targetHash &&
            current.entry.hash == targetHash
        val currentPending = current?.pending
        val samePending = sameActive &&
            currentPending != null &&
            currentPending.hash == cleanEntry.pending?.hash
        return WorkflowDetailSnapshot(
            file = WorkflowFile(
                entry = cleanEntry,
                text = if (sameActive && current != null) current.text else null,
                approved = null,
                pending = if (samePending) currentPending else null,
            ),
            awaitingMatchingRead = !sameActive,
            readGeneration = readGeneration + 1,
        )
    }

    fun onUndoneApprove(restored: WorkflowEntry): WorkflowDetailSnapshot =
        WorkflowDetailSnapshot(
            file = WorkflowFile(
                entry = restored.copy(replacedCopy = null),
                text = null,
                approved = null,
                pending = null,
            ),
            awaitingMatchingRead = true,
            readGeneration = readGeneration + 1,
        )

    fun onKeptMine(kept: WorkflowEntry): WorkflowDetailSnapshot {
        val current = file
        val cleanEntry = kept.copy(replacedCopy = null)
        val sameActive = !awaitingMatchingRead &&
            current != null &&
            cleanEntry.hash.isNotEmpty() &&
            cleanEntry.hash == current.entry.hash
        return WorkflowDetailSnapshot(
            file = WorkflowFile(
                entry = cleanEntry,
                text = if (sameActive && current != null) current.text else null,
                approved = if (sameActive && current != null) current.approved else null,
                pending = null,
            ),
            awaitingMatchingRead = !sameActive,
            readGeneration = readGeneration + 1,
        )
    }

    fun onEntryUpdated(updated: WorkflowEntry): WorkflowDetailSnapshot {
        val current = file
        val cleanEntry = updated.copy(replacedCopy = null)
        val sameActive = !awaitingMatchingRead &&
            current != null &&
            cleanEntry.hash.isNotEmpty() &&
            cleanEntry.hash == current.entry.hash
        val currentPending = current?.pending
        val samePending = sameActive &&
            currentPending != null &&
            currentPending.hash == cleanEntry.pending?.hash
        return WorkflowDetailSnapshot(
            file = WorkflowFile(
                entry = cleanEntry,
                text = if (sameActive && current != null) current.text else null,
                approved = if (sameActive && current != null) current.approved else null,
                pending = if (samePending) currentPending else null,
            ),
            awaitingMatchingRead = !sameActive,
            readGeneration = readGeneration + 1,
        )
    }

    /** Current-version approval hash; null while cached file content does not match this entry. */
    fun currentApprovalHash(isOnline: Boolean): String? {
        if (!isOnline || awaitingMatchingRead) return null
        val currentFile = file ?: return null
        val entry = currentFile.entry
        val hash = WorkflowVersionReviewPolicy.currentApprovalHash(entry) ?: return null
        if (entry.file != null && currentFile.text.isNullOrEmpty()) return null
        return hash
    }

    /** True only when `WorkflowFileSheet` in Current mode can safely show `file` without re-reading. */
    fun canReuseForCurrentSheet(entry: WorkflowEntry): Boolean {
        if (awaitingMatchingRead) return false
        val currentFile = file ?: return false
        if (currentFile.entry.hash != entry.hash) return false
        if (entry.file != null && currentFile.text.isNullOrEmpty()) return false
        return true
    }
}

internal enum class WorkflowSheetReadAction {
    NONE,
    READ,
    DISMISS,
}

internal data class WorkflowFileSheetState(
    val isVersionReview: Boolean,
    val loaded: WorkflowFile? = null,
    val loading: Boolean = false,
    val failure: String? = null,
    val activeExpectedHash: String = "",
    val reviewNotice: String? = null,
    val pauseGeneration: Int = 0,
    val loadedReadGeneration: Long? = null,
    val lastReadPendingHash: String? = null,
    val lastAttempt: Int = -1,
    val dismissing: Boolean = false,
) {
    data class ReadStep(
        val state: WorkflowFileSheetState,
        val notifyParent: WorkflowFile? = null,
        val shouldRetry: Boolean = false,
        val shouldDismiss: Boolean = false,
    )

    companion object {
        fun initial(
            isVersionReview: Boolean,
            reusableInitialFile: WorkflowFile?,
            reviewPendingHash: String?,
        ): WorkflowFileSheetState = WorkflowFileSheetState(
            isVersionReview = isVersionReview,
            loaded = reusableInitialFile,
            loading = isVersionReview || reusableInitialFile == null,
            activeExpectedHash = reviewPendingHash.orEmpty(),
        )
    }

    /** Decides whether the sheet effect should stay idle, fetch again, or dismiss. */
    fun effectAction(
        livePendingHash: String?,
        attempt: Int,
        currentReadGeneration: Long,
        isBusy: Boolean,
    ): WorkflowSheetReadAction {
        if (dismissing || isBusy) return WorkflowSheetReadAction.NONE
        if (!isVersionReview) {
            return if (attempt == 0 && loaded != null) {
                WorkflowSheetReadAction.NONE
            } else if (attempt != lastAttempt || (loaded == null && failure == null)) {
                WorkflowSheetReadAction.READ
            } else {
                WorkflowSheetReadAction.NONE
            }
        }
        if (livePendingHash.isNullOrEmpty()) return WorkflowSheetReadAction.DISMISS
        if (attempt != lastAttempt) return WorkflowSheetReadAction.READ
        if (loadedReadGeneration != currentReadGeneration) return WorkflowSheetReadAction.READ
        if (failure != null) {
            return if (lastReadPendingHash != livePendingHash) {
                WorkflowSheetReadAction.READ
            } else {
                WorkflowSheetReadAction.NONE
            }
        }
        val currentLoaded = loaded ?: return WorkflowSheetReadAction.READ
        val loadedEntryPending = currentLoaded.entry.pending?.hash
        if (loadedEntryPending != livePendingHash) return WorkflowSheetReadAction.READ
        val loadedPending = currentLoaded.pending?.hash
        if (loadedPending != null && loadedPending != livePendingHash) return WorkflowSheetReadAction.READ
        return WorkflowSheetReadAction.NONE
    }

    /** Marks the sheet as loading and drops stale review content before issuing a read. */
    fun onReadStarted(attempt: Int, livePendingHash: String?): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = true,
        failure = null,
        pauseGeneration = if (isVersionReview) pauseGeneration + 1 else pauseGeneration,
        lastReadPendingHash = if (isVersionReview) livePendingHash else lastReadPendingHash,
        lastAttempt = attempt,
    )

    /**
     * Checks generation and live pending hash before touching sheet state. A stale success or
     * failure is dropped wholesale so old review text or errors never surface, and a single
     * fresh read is scheduled unless the sheet is busy or closing.
     */
    fun onReadFinished(
        result: Result<WorkflowFile>,
        readToken: Long,
        currentReadGeneration: Long,
        startedPendingHash: String?,
        currentLivePendingHash: String?,
        isBusy: Boolean,
        changedNotice: String = YuyuStrings.t(
            "The file changed while you were looking at it. This is the new version; look at it again before you approve.",
        ),
        defaultError: String = YuyuStrings.t("Couldn't read the file"),
    ): ReadStep {
        if (dismissing) {
            return ReadStep(state = this)
        }
        val pendingShifted = isVersionReview && currentLivePendingHash != startedPendingHash
        if (currentReadGeneration != readToken || pendingShifted) {
            if (isVersionReview && !isBusy && currentLivePendingHash.isNullOrEmpty()) {
                return ReadStep(
                    state = copy(loaded = null, loading = false, dismissing = true),
                    shouldDismiss = true,
                )
            }
            return ReadStep(
                state = this,
                shouldRetry = !isBusy,
            )
        }
        if (result.isFailure) {
            val message = result.exceptionOrNull()?.message ?: defaultError
            return ReadStep(
                state = copy(
                    loading = false,
                    failure = message,
                    loadedReadGeneration = readToken,
                    lastReadPendingHash = if (isVersionReview) startedPendingHash else lastReadPendingHash,
                ),
            )
        }
        val fetched = result.getOrThrow()
        if (isVersionReview && fetched.entry.pending == null) {
            return ReadStep(
                state = copy(loaded = null, loading = false, dismissing = true),
                notifyParent = fetched,
                shouldDismiss = true,
            )
        }
        var nextNotice = reviewNotice
        var nextExpectedHash = activeExpectedHash
        var nextPauseGen = pauseGeneration
        if (isVersionReview) {
            val fetchedPending = fetched.pending
            if (fetchedPending != null && fetchedPending.hash == fetched.entry.pending?.hash) {
                if (activeExpectedHash.isNotEmpty() && activeExpectedHash != fetchedPending.hash) {
                    nextNotice = changedNotice
                }
                nextExpectedHash = fetchedPending.hash
            }
            nextPauseGen = pauseGeneration + 1
        }
        return ReadStep(
            state = copy(
                loaded = fetched,
                loading = false,
                failure = null,
                activeExpectedHash = nextExpectedHash,
                reviewNotice = nextNotice,
                pauseGeneration = nextPauseGen,
                loadedReadGeneration = readToken,
                lastReadPendingHash = if (isVersionReview) fetched.entry.pending?.hash else lastReadPendingHash,
            ),
            notifyParent = fetched,
        )
    }

    fun onConflictReload(
        changedNotice: String = YuyuStrings.t(
            "The file changed while you were looking at it. This is the new version; look at it again before you approve.",
        ),
    ): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = if (isVersionReview) true else loading,
        failure = null,
        reviewNotice = changedNotice,
        pauseGeneration = pauseGeneration + 1,
    )

    fun onActionStarted(): WorkflowFileSheetState = copy(reviewNotice = null)

    fun onActionError(message: String): WorkflowFileSheetState = copy(reviewNotice = message)

    fun onDismissing(): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = false,
        dismissing = true,
    )
}

private sealed class WorkflowFileSheetTarget {
    data object Current : WorkflowFileSheetTarget()
    data class PendingVersion(val hash: String) : WorkflowFileSheetTarget()
}

private enum class WorkflowFileSheetMode { CHANGES, FILE }

/** 格式化已变更 Workflow 的批准时间与修改时间（对齐 iOS `WorkflowChangedTimes.line`）。 */
internal fun formatWorkflowChangedTimes(
    approvedAt: Double?,
    changedAt: Double?,
    exact: Boolean = false,
    nowMs: Double = System.currentTimeMillis().toDouble(),
): String? {
    fun fmt(ms: Double): String {
        if (exact) {
            val dateLocale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
            return DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, dateLocale)
                .format(Date(ms.toLong()))
        }
        val diffSec = ((nowMs - ms) / 1000.0).toLong()
        val absSec = abs(diffSec)
        val isZh = YuyuStrings.isChinese()
        return when {
            absSec < 60L -> if (isZh) "刚刚" else "just now"
            absSec < 3600L -> {
                val m = absSec / 60L
                if (isZh) "${m} 分钟前" else "$m min ago"
            }
            absSec < 86_400L -> {
                val h = absSec / 3600L
                if (isZh) "${h} 小时前" else "$h hr ago"
            }
            else -> {
                val d = absSec / 86_400L
                if (isZh) "${d} 天前" else "${d}d ago"
            }
        }
    }

    val parts = buildList {
        if (approvedAt != null) add(YuyuStrings.tf("Approved %@", fmt(approvedAt)))
        if (changedAt != null) add(YuyuStrings.tf("Changed %@", fmt(changedAt)))
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

@Composable
private fun WorkflowChangedTimesRow(
    approvedAt: Double?,
    changedAt: Double?,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    var exact by remember(approvedAt, changedAt) { mutableStateOf(false) }
    val text = formatWorkflowChangedTimes(approvedAt = approvedAt, changedAt = changedAt, exact = exact) ?: return
    Text(
        text = text,
        style = YuyuType.tag,
        color = colors.ink3,
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .clickable { exact = !exact }
            .padding(vertical = 2.dp),
    )
}

/** Workflow YAML source, approval diff, and pending version comparison bottom sheet. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkflowFileSheet(
    host: HostModel,
    entry: WorkflowEntry,
    initialSnapshot: WorkflowDetailSnapshot,
    reviewPendingHash: String? = null,
    readGeneration: () -> Long = { 0L },
    onLoaded: ((WorkflowFile, Long) -> Unit)? = null,
    onCopy: (String) -> Unit,
    onApprovedPending: ((WorkflowEntry, String, String) -> Unit)? = null,
    onKeptMine: ((WorkflowEntry) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val hostUi by host.state.collectAsState()
    val isOnline = hostUi.effectiveLinkVisual() == HostLinkVisual.Online
    val scope = rememberCoroutineScope()
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val isVersionReview = reviewPendingHash != null
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val reusableInitialFile = if (!isVersionReview && initialSnapshot.canReuseForCurrentSheet(entry)) {
        initialSnapshot.file
    } else {
        null
    }

    val rememberHash = if (isVersionReview) null else entry.hash
    val rememberApproval = if (isVersionReview) null else entry.approval
    val livePendingHash = if (isVersionReview) entry.pending?.hash else null

    var sheetReadState by remember(entry.id, rememberHash, rememberApproval, reviewPendingHash) {
        mutableStateOf(
            WorkflowFileSheetState.initial(
                isVersionReview = isVersionReview,
                reusableInitialFile = reusableInitialFile,
                reviewPendingHash = reviewPendingHash,
            ),
        )
    }
    var attempt by remember(entry.id, rememberHash, rememberApproval, reviewPendingHash) { mutableStateOf(0) }
    var mode by remember(entry.id, rememberHash, rememberApproval, reviewPendingHash) {
        mutableStateOf(WorkflowFileSheetMode.CHANGES)
    }
    var busy by remember(entry.id, reviewPendingHash) { mutableStateOf<WorkflowVersionBusy?>(null) }
    var isPaused by remember(entry.id, reviewPendingHash) { mutableStateOf(isVersionReview) }

    val loaded = sheetReadState.loaded
    val loading = sheetReadState.loading
    val failure = sheetReadState.failure
    val reviewNotice = sheetReadState.reviewNotice
    val pauseGeneration = sheetReadState.pauseGeneration
    val activeExpectedHash = sheetReadState.activeExpectedHash
    val isBusy = busy != null

    LaunchedEffect(pauseGeneration, isVersionReview) {
        if (!isVersionReview) return@LaunchedEffect
        isPaused = true
        delay(ANSWER_PAUSE_OPEN_MS)
        isPaused = false
    }

    val currentReadGeneration by rememberUpdatedState(readGeneration)
    val currentOnLoaded by rememberUpdatedState(onLoaded)
    val currentOnDismiss by rememberUpdatedState(onDismiss)
    val currentLivePendingHash by rememberUpdatedState(livePendingHash)
    val currentIsBusy by rememberUpdatedState(isBusy)

    LaunchedEffect(
        entry.id,
        entry.hash,
        entry.approval,
        reviewPendingHash,
        livePendingHash,
        attempt,
        isBusy,
    ) {
        when (
            sheetReadState.effectAction(
                livePendingHash = currentLivePendingHash,
                attempt = attempt,
                currentReadGeneration = currentReadGeneration(),
                isBusy = currentIsBusy,
            )
        ) {
            WorkflowSheetReadAction.NONE -> return@LaunchedEffect
            WorkflowSheetReadAction.DISMISS -> {
                sheetReadState = sheetReadState.onDismissing()
                currentOnDismiss()
                return@LaunchedEffect
            }
            WorkflowSheetReadAction.READ -> Unit
        }
        while (true) {
            val readToken = currentReadGeneration()
            val startedPendingHash = currentLivePendingHash
            if (isVersionReview) isPaused = true
            sheetReadState = sheetReadState.onReadStarted(attempt, startedPendingHash)
            val outcome = runCatchingActive { host.client.workflow(entry.id) }
            val step = sheetReadState.onReadFinished(
                result = outcome,
                readToken = readToken,
                currentReadGeneration = currentReadGeneration(),
                startedPendingHash = startedPendingHash,
                currentLivePendingHash = currentLivePendingHash,
                isBusy = currentIsBusy,
            )
            if (isVersionReview && step.state.pauseGeneration != sheetReadState.pauseGeneration) {
                isPaused = true
            }
            sheetReadState = step.state
            if (step.notifyParent != null) {
                currentOnLoaded?.invoke(step.notifyParent, readToken)
            }
            if (step.shouldDismiss) {
                currentOnDismiss()
                return@LaunchedEffect
            }
            if (!step.shouldRetry) return@LaunchedEffect
        }
    }

    val latestEntryState = rememberUpdatedState(entry)
    val latestLoadedState = rememberUpdatedState(loaded)
    val currentEntry = loaded?.entry ?: entry
    val decision = remember(activeExpectedHash, loaded, loading, isOnline, isBusy, isPaused, failure) {
        WorkflowVersionReviewPolicy.evaluate(
            expectedHash = activeExpectedHash,
            file = if (loading) null else loaded,
            isOnline = isOnline,
            isBusy = isBusy,
            isPaused = isPaused,
            readError = failure,
        )
    }

    val isChanged = !isVersionReview && currentEntry.approval == WorkflowApproval.CHANGED
    val approvedAt = loaded?.approved?.approvedAt ?: currentEntry.approvedAt
    val changedAt = loaded?.approved?.changedAt ?: currentEntry.changedAt
    val hasTimes = isChanged && (approvedAt != null || changedAt != null)

    val diff = remember(loaded?.text, loaded?.approved?.text, loaded?.pending?.text, isChanged, isVersionReview) {
        if (isVersionReview) {
            val oldText = loaded?.text
            val newText = loaded?.pending?.text
            if (oldText != null && newText != null) LineDiff.compute(oldText, newText, context = 3) else null
        } else {
            val oldText = loaded?.approved?.text
            val newText = loaded?.text
            if (isChanged && oldText != null && newText != null) {
                LineDiff.compute(oldText, newText, context = 3)
            } else {
                null
            }
        }
    }
    val versionDiff = remember(loaded?.entry?.workflow, loaded?.pending?.workflow, loaded?.entry?.pins, isVersionReview) {
        val nextWf = loaded?.pending?.workflow
        if (isVersionReview && nextWf != null) {
            WorkflowVersionDiff.compute(current = loaded?.entry?.workflow, next = nextWf, pins = loaded?.entry?.pins.orEmpty())
        } else {
            null
        }
    }

    val hasDiff = if (isVersionReview) {
        decision.matchedPending != null
    } else {
        diff != null
    }
    val showingDiff = hasDiff && mode == WorkflowFileSheetMode.CHANGES
    val fileTitle = if (isVersionReview) {
        currentEntry.workflow?.text(locale)?.first ?: currentEntry.name
    } else {
        currentEntry.file?.substringAfterLast('/')?.ifBlank { null } ?: currentEntry.name
    }

    fun triggerConflictReload() {
        isPaused = true
        sheetReadState = sheetReadState.onConflictReload()
        attempt++
    }

    ModalBottomSheet(
        onDismissRequest = { if (busy == null) onDismiss() },
        sheetState = sheetState,
        containerColor = colors.card,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = fileTitle,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                val copySource = if (isVersionReview) decision.matchedPending?.text else loaded?.text
                if (!copySource.isNullOrBlank()) {
                    YuyuButton(
                        text = YuyuStrings.t("Copy"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        onClick = { onCopy(copySource) },
                    )
                }
            }

            if (hasDiff) {
                YuyuSegmentedControl(
                    options = listOf(
                        WorkflowFileSheetMode.CHANGES to YuyuStrings.t("Changes"),
                        WorkflowFileSheetMode.FILE to if (isVersionReview) {
                            YuyuStrings.t("Full new file")
                        } else {
                            YuyuStrings.t("Full file")
                        },
                    ),
                    selected = mode,
                    onSelect = { mode = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (isVersionReview && showingDiff && decision.matchedPending != null) {
                Text(
                    text = "${workflowVersionInUseLabel(currentEntry, decision)} → ${workflowVersionNewLabel(decision)}",
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            } else if (hasTimes || (showingDiff && diff != null && (diff.insertions > 0 || diff.deletions > 0))) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    if (hasTimes) {
                        WorkflowChangedTimesRow(
                            approvedAt = approvedAt,
                            changedAt = changedAt,
                            modifier = Modifier.weight(1f),
                        )
                    } else {
                        Spacer(Modifier.weight(1f))
                    }
                    if (showingDiff && diff != null && (diff.insertions > 0 || diff.deletions > 0)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (diff.insertions > 0) {
                                Text(
                                    text = "+${diff.insertions}",
                                    style = YuyuType.code.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                                    color = colors.success,
                                )
                            }
                            if (diff.deletions > 0) {
                                Text(
                                    text = "-${diff.deletions}",
                                    style = YuyuType.code.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                                    color = colors.dangerStrong,
                                )
                            }
                        }
                    }
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 180.dp, max = 440.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (isVersionReview && showingDiff) colors.desk else colors.codeBlock)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp)),
            ) {
                when {
                    loading -> {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(180.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            DotMatrix(size = 18.dp, color = colors.ink3, animated = true)
                        }
                    }
                    failure != null -> {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(text = YuyuStrings.t("Couldn't read the file"), style = YuyuType.rowTitle, color = colors.ink)
                            SelectionContainer {
                                Text(text = failure!!, style = YuyuType.facts, color = colors.dangerStrong)
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { attempt++ },
                            )
                        }
                    }
                    isVersionReview && mode == WorkflowFileSheetMode.FILE -> {
                        val newText = decision.matchedPending?.text
                        if (!newText.isNullOrEmpty()) {
                            SelectionContainer {
                                Text(
                                    text = newText,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 17.sp),
                                    color = colors.ink2,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .verticalScroll(rememberScrollState())
                                        .horizontalScroll(rememberScrollState())
                                        .padding(12.dp),
                                )
                            }
                        } else {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = YuyuStrings.t("The new version can’t be read. Check for updates again to fetch it."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    isVersionReview -> {
                        WorkflowVersionReviewBody(
                            entry = currentEntry,
                            decision = decision,
                            versionDiff = versionDiff,
                            lineDiff = diff,
                            locale = locale,
                            onRetry = { attempt++ },
                        )
                    }
                    showingDiff && diff != null -> {
                        if (diff.hunks.isEmpty()) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = YuyuStrings.t("No differences"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        } else {
                            SelectionContainer {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .verticalScroll(rememberScrollState())
                                        .horizontalScroll(rememberScrollState())
                                        .padding(vertical = 8.dp),
                                ) {
                                    diff.hunks.forEachIndexed { hunkIdx, hunk ->
                                        if (hunkIdx > 0 || hunk.start > 0) {
                                            Text(
                                                text = hunk.header,
                                                style = YuyuType.code.copy(fontSize = 11.sp),
                                                color = colors.ink3,
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .background(colors.subtle)
                                                    .padding(horizontal = 10.dp, vertical = 3.dp),
                                            )
                                        }
                                        for (i in hunk.range) {
                                            val line = diff.lines[i]
                                            val bg = when (line.kind) {
                                                DiffLine.Kind.ADDED -> colors.successTint
                                                DiffLine.Kind.REMOVED -> colors.dangerTint
                                                DiffLine.Kind.CONTEXT -> Color.Transparent
                                            }
                                            val fg = when (line.kind) {
                                                DiffLine.Kind.ADDED -> colors.success
                                                DiffLine.Kind.REMOVED -> colors.dangerStrong
                                                DiffLine.Kind.CONTEXT -> colors.ink2
                                            }
                                            val prefix = when (line.kind) {
                                                DiffLine.Kind.ADDED -> "+"
                                                DiffLine.Kind.REMOVED -> "-"
                                                DiffLine.Kind.CONTEXT -> " "
                                            }
                                            val lineNo = (line.newNumber ?: line.oldNumber)?.toString()?.padStart(3, ' ') ?: "   "
                                            Text(
                                                text = "$lineNo $prefix ${line.text}",
                                                style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 17.sp),
                                                color = fg,
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .background(bg)
                                                    .padding(horizontal = 10.dp, vertical = 1.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                    !loaded?.text.isNullOrEmpty() -> {
                        SelectionContainer {
                            Text(
                                text = loaded!!.text!!,
                                style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 17.sp),
                                color = colors.ink2,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .verticalScroll(rememberScrollState())
                                    .horizontalScroll(rememberScrollState())
                                    .padding(12.dp),
                            )
                        }
                    }
                    else -> {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(24.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = YuyuStrings.t("The file is gone."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }

            if (isVersionReview) {
                WorkflowVersionActionBar(
                    decision = decision,
                    busy = busy,
                    reviewNotice = reviewNotice,
                    onKeepMine = {
                        val snapshot = decision
                        val shownHash = snapshot.keepMineHash ?: return@WorkflowVersionActionBar
                        if (!snapshot.canKeepMine || !isOnline) return@WorkflowVersionActionBar
                        busy = WorkflowVersionBusy.KEEP
                        sheetReadState = sheetReadState.onActionStarted()
                        scope.launch {
                            var succeeded = false
                            runCatching {
                                host.client.keepMyWorkflow(entry.id, shownHash)
                            }.onSuccess { kept ->
                                succeeded = true
                                sheetReadState = sheetReadState.onDismissing()
                                onKeptMine?.invoke(kept)
                                onDismiss()
                            }.onFailure { err ->
                                if ((err as? HostRpcException)?.code == "conflict") {
                                    triggerConflictReload()
                                } else {
                                    sheetReadState = sheetReadState.onActionError(
                                        YuyuStrings.tf("Couldn’t keep your version: %@", err.message ?: ""),
                                    )
                                }
                            }
                            if (!succeeded) busy = null
                        }
                    },
                    onLater = { if (busy == null) onDismiss() },
                    onApprove = {
                        val snapshot = decision
                        val shownHash = snapshot.approveHash ?: return@WorkflowVersionActionBar
                        val reviewedText = snapshot.matchedPending?.text ?: return@WorkflowVersionActionBar
                        if (!snapshot.canApprove || !isOnline) return@WorkflowVersionActionBar
                        busy = WorkflowVersionBusy.APPROVE
                        sheetReadState = sheetReadState.onActionStarted()
                        scope.launch {
                            var succeeded = false
                            if (!host.answers.verifyAllow(allows = true)) {
                                busy = null
                                return@launch
                            }
                            if (!WorkflowVersionReviewPolicy.verifyBeforeApprovePending(shownHash, latestEntryState.value, latestLoadedState.value, host.isOnline)) {
                                triggerConflictReload()
                                busy = null
                                return@launch
                            }
                            runCatching {
                                host.client.approveWorkflow(entry.id, shownHash)
                            }.onSuccess { approved ->
                                succeeded = true
                                sheetReadState = sheetReadState.onDismissing()
                                onApprovedPending?.invoke(approved, shownHash, reviewedText)
                                onDismiss()
                            }.onFailure { err ->
                                if ((err as? HostRpcException)?.code == "conflict") {
                                    triggerConflictReload()
                                } else {
                                    sheetReadState = sheetReadState.onActionError(
                                        YuyuStrings.tf("Couldn’t approve it: %@", err.message ?: ""),
                                    )
                                }
                            }
                            if (!succeeded) busy = null
                        }
                    },
                )
            }
        }
    }
}

internal data class WorkflowUseRowState(
    val displayName: String,
    val ready: Boolean,
    val unchecked: Boolean = false,
)

internal fun workflowMcpUseState(
    name: String,
    marketSettings: MarketSettings?,
    connections: Map<String, MarketConnection>,
    keyNames: Map<String, List<String>>? = null,
): WorkflowUseRowState {
    val srv = marketSettings?.mcp?.firstOrNull { it.name == name || it.id == name }
    if (srv == null && YuyuBrand.isBuiltinWorkflowServer(name)) {
        return WorkflowUseRowState(
            displayName = YuyuBrand.shownName(YuyuStrings.isChinese()),
            ready = true,
        )
    }
    if (marketSettings == null) return WorkflowUseRowState(name, false, unchecked = true)
    val conn = srv?.let { connections[it.id] }
    val ready = srv != null && srv.on && (srv.spec.oauthFlow == null || conn is MarketConnection.Connected)
    val missing = srv?.missingRequiredInputs(keyNames)
    return WorkflowUseRowState(name, ready && missing == false, srv?.on == true && missing == null)
}

internal fun workflowSkillUseState(
    name: String,
    marketSettings: MarketSettings?,
): WorkflowUseRowState {
    val sk = marketSettings?.skills?.firstOrNull { it.name == name || it.id == name }
    if (sk != null) {
        return WorkflowUseRowState(displayName = sk.name, ready = sk.on)
    }
    if (YuyuBrand.isBuiltinSkill(name)) {
        return WorkflowUseRowState(displayName = YuyuBrand.workflowSkillName(name), ready = true)
    }
    return WorkflowUseRowState(displayName = name, ready = false)
}
