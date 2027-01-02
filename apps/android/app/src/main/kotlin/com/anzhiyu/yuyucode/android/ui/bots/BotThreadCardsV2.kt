package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.ui.session.displayTitle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.DeliveryWork
import com.anzhiyu.yuyucode.android.app.HandoffReview
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.work
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.resolveThreadRefRoute
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.common.filesText
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.requests.AskedAccessRows
import com.anzhiyu.yuyucode.android.ui.requests.BotChannelReplyAskLine
import com.anzhiyu.yuyucode.android.ui.requests.BotChannelReplyFilesSection
import com.anzhiyu.yuyucode.android.ui.requests.ExpandableRequestText
import com.anzhiyu.yuyucode.android.ui.requests.buildBotTargetAccessCardSummary
import com.anzhiyu.yuyucode.android.ui.requests.buildBotSshAccessCardSummary
import com.anzhiyu.yuyucode.android.ui.requests.serverLabel
import com.anzhiyu.yuyucode.android.ui.requests.RequestCodePreviewBox
import com.anzhiyu.yuyucode.android.ui.requests.RequestReasonQuote
import com.anzhiyu.yuyucode.android.ui.requests.PermissionDiffsSection
import com.anzhiyu.yuyucode.android.ui.requests.PermissionRequestDetails
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.localizedPermissionOptionLabel
import com.anzhiyu.yuyucode.android.ui.requests.permissionActionTagKey
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText
import com.anzhiyu.yuyucode.kit.model.AnsweredQuestion
import com.anzhiyu.yuyucode.kit.model.AskingBot
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.BotDeliveryChoice
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.BotDeliveryStepKind
import com.anzhiyu.yuyucode.kit.model.BotDeliveryStepState
import com.anzhiyu.yuyucode.kit.model.BotEventEntry
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotNoticeEntry
import com.anzhiyu.yuyucode.kit.model.BotReceiptEntry
import com.anzhiyu.yuyucode.kit.model.BotReceiptJob
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.interruptedRoutineId
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotSshAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotSshAccessEntry
import com.anzhiyu.yuyucode.kit.model.BotSshAccessOutcome
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome
import com.anzhiyu.yuyucode.kit.model.botTargetAccessReceipt
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_BOT_MCP_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_SESSION_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionResult
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.approvalWords
import java.util.Locale
import com.anzhiyu.yuyucode.android.ui.requests.AllowStep
import com.anzhiyu.yuyucode.android.ui.requests.allowStep

internal sealed interface WorkSessionOpenResult {
    data class Navigate(val route: AppRoute) : WorkSessionOpenResult
    data class Toast(val message: String) : WorkSessionOpenResult
    data object Ignored : WorkSessionOpenResult
}

/**
 * Shared routing policy for opening a Bot work/dispatched session from both BotChatScreen and
 * SessionScreen cards:
 * - Bot's own chat opens that Bot's chat when the Bot still exists, or falls back to the session.
 * - Other sessions open on the computer they run on, never guessing another host.
 * - Unpaired computers report unpaired; offline computers without a cached session report offline.
 */
internal fun resolveWorkSessionOpen(
    currentHostId: String,
    targetHostId: String?,
    workSessionId: String?,
    hostStatesById: Map<String, HostUiState>,
): WorkSessionOpenResult {
    val sid = workSessionId?.trim()?.takeIf { it.isNotEmpty() } ?: return WorkSessionOpenResult.Ignored
    val resolvedHostId = targetHostId?.trim()?.takeIf { it.isNotEmpty() } ?: currentHostId
    val targetState = hostStatesById[resolvedHostId]?.takeIf { it.isPairedBotHomeHost }
        ?: return WorkSessionOpenResult.Toast(YuyuStrings.t("Target computer is not paired on this device."))
    val session = targetState.session(sid)
    if (session != null) {
        val route = resolveThreadRefRoute(
            ThreadRefRecord(hostId = resolvedHostId, session = session, request = null, requestHostId = null),
            hostStatesById,
        ) ?: AppRoute.Session(SessionRef(resolvedHostId, sid))
        return WorkSessionOpenResult.Navigate(route)
    }
    if (targetState.effectiveLinkVisual() != HostLinkVisual.Online) {
        return WorkSessionOpenResult.Toast(YuyuStrings.t("Computer is offline"))
    }
    return WorkSessionOpenResult.Navigate(AppRoute.Session(SessionRef(resolvedHostId, sid)))
}

internal fun openBotWorkSession(
    app: AppModel,
    currentHost: HostModel,
    targetHostId: String?,
    workSessionId: String?,
    onNavigate: (AppRoute) -> Unit,
) {
    val hostStatesById = buildMap {
        for (h in app.state.value.hosts) {
            if (h.isPairedBotHomeHost) put(h.id, h.state.value)
        }
        if (currentHost.id !in this && currentHost.isPairedBotHomeHost) {
            put(currentHost.id, currentHost.state.value)
        }
    }
    when (val result = resolveWorkSessionOpen(currentHost.id, targetHostId, workSessionId, hostStatesById)) {
        is WorkSessionOpenResult.Navigate -> onNavigate(result.route)
        is WorkSessionOpenResult.Toast -> app.showToast(result.message)
        WorkSessionOpenResult.Ignored -> Unit
    }
}

// ============================================================================
// 1. BotReceiptCard (`bot_receipt`)
// ============================================================================

/** Lightweight receipt card listing one or more jobs dispatched by a Bot. */
@Composable
fun BotReceiptCard(
    entry: BotReceiptEntry,
    host: HostModel,
    hostState: HostUiState,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    if (entry.jobs.isEmpty()) return
    val shape = RoundedCornerShape(14.dp)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            entry.jobs.forEachIndexed { idx, job ->
                val liveReq = remember(hostState.botRequests, job.requestId) {
                    hostState.botRequests.firstOrNull { it.id == job.requestId }
                }
                BotReceiptJobRow(
                    job = job,
                    liveRequest = liveReq,
                    botId = entry.botId,
                    fallbackHostName = hostState.name,
                    onClick = {
                        val sid = liveReq?.sessionId ?: job.sessionId
                        val thid = liveReq?.targetHostId ?: job.targetHostId
                        if (!sid.isNullOrBlank()) {
                            onOpenWorkSession(thid, sid)
                        } else if (entry.botId.isNotBlank()) {
                            onOpenTask(entry.botId, job.requestId)
                        }
                    },
                )
                if (idx < entry.jobs.lastIndex) {
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = colors.lineSubtle,
                        modifier = Modifier.padding(start = 42.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun BotReceiptJobRow(
    job: BotReceiptJob,
    liveRequest: BotRequest?,
    botId: String,
    fallbackHostName: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val status = liveRequest?.status ?: job.status
    val title = (liveRequest?.title ?: job.title).ifBlank { YuyuStrings.t("Bot task") }
    val projectLabel = when {
        job.workspace == true -> YuyuStrings.t("Bot space")
        job.projectName.isNotBlank() -> job.projectName
        job.projectPath.isNotBlank() -> BotV2Labels.shortenGrantPath(job.projectPath)
        else -> ""
    }
    val hostLabel = job.targetHostName.ifBlank { fallbackHostName }
    val subtitle = buildList {
        if (projectLabel.isNotBlank()) add(projectLabel)
        if (hostLabel.isNotBlank() && job.targetHostId != null) add(hostLabel)
        val branch = liveRequest?.branch ?: job.branch
        if (!branch.isNullOrBlank()) add(branch)
    }.joinToString(" · ")

    val statusTint = when (status) {
        BotRequestStatus.WaitingUser -> colors.att
        BotRequestStatus.Running -> colors.fox
        BotRequestStatus.Delivered -> colors.success
        BotRequestStatus.Failed, BotRequestStatus.ApprovalTimeout -> colors.dangerStrong
        else -> colors.ink3
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(modifier = Modifier.size(20.dp), contentAlignment = Alignment.Center) {
            when (status) {
                BotRequestStatus.Running -> DotMatrix(size = 14.dp, color = colors.fox, animated = true)
                BotRequestStatus.WaitingUser -> YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.att)
                BotRequestStatus.Delivered -> YuyuIconView(icon = YuyuIcon.CheckCircle, size = 16.dp, tint = colors.success)
                BotRequestStatus.Failed, BotRequestStatus.ApprovalTimeout -> YuyuIconView(icon = YuyuIcon.XCircle, size = 16.dp, tint = colors.dangerStrong)
                BotRequestStatus.WaitingHost -> YuyuIconView(icon = YuyuIcon.WifiOff, size = 15.dp, tint = colors.ink3)
                else -> YuyuIconView(icon = YuyuIcon.Clock, size = 15.dp, tint = colors.ink3)
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        job.level?.let { BotGrantLevelPill(it) }
        Text(
            text = BotV2Labels.requestStatusLabel(status, liveRequest),
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = statusTint,
            maxLines = 1,
        )
        if (botId.isNotBlank() || !job.sessionId.isNullOrBlank()) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
        }
    }
}

// ============================================================================
// 2. BotDeliveryCard (`bot_delivery`) + reusable BotDeliveryDetailBlock
// ============================================================================

/** 3-state code delivery card inside Bot chat with interactive delivery actions. */
@Composable
fun BotDeliveryCard(
    entry: BotDeliveryEntry,
    host: HostModel,
    hostState: HostUiState,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val liveRequest = remember(hostState.botRequests, entry.requestId) {
        hostState.botRequests.firstOrNull { it.id == entry.requestId }
    }
    val liveDelivery = liveRequest?.delivery ?: entry.delivery
    val workActive = liveRequest?.blocksDeliveryActions == true
    val needsAction = !workActive && liveDelivery.waits
    val shape = RoundedCornerShape(14.dp)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(if (needsAction) 1.dp else 0.5.dp, if (needsAction) colors.attRing else colors.line),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                        if (!entry.sessionId.isNullOrBlank()) {
                            onOpenWorkSession(entry.targetHostId, entry.sessionId!!)
                        } else if (entry.botId.isNotBlank() && entry.requestId.isNotBlank()) {
                            onOpenTask(entry.botId, entry.requestId)
                        }
                    },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Pr,
                    size = 16.dp,
                    tint = if (needsAction) colors.att else colors.ink2,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = entry.title.ifBlank { entry.projectName.ifBlank { YuyuStrings.t("Code delivery") } },
                        style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val meta = buildList {
                        if (entry.projectName.isNotBlank()) add(entry.projectName)
                        if (!entry.branch.isNullOrBlank()) add(entry.branch!!)
                    }.joinToString(" · ")
                    if (meta.isNotBlank()) {
                        Text(
                            text = meta,
                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                BotMiniTag(
                    text = BotV2Labels.deliveryHeadline(liveDelivery),
                    fg = when {
                        needsAction -> colors.att
                        liveDelivery.isPassed -> colors.ink2
                        liveDelivery.triaging == true -> colors.fox
                        liveDelivery.steps.any { it.state == BotDeliveryStepState.FAILED } -> colors.dangerStrong
                        liveDelivery.steps.any { it.state == BotDeliveryStepState.RUNNING } -> colors.att
                        else -> colors.success
                    },
                    bg = when {
                        needsAction -> colors.attTint
                        liveDelivery.isPassed -> colors.subtle
                        liveDelivery.triaging == true -> colors.controlTint
                        liveDelivery.steps.any { it.state == BotDeliveryStepState.FAILED } -> colors.dangerTint
                        liveDelivery.steps.any { it.state == BotDeliveryStepState.RUNNING } -> colors.attTint
                        else -> colors.successTint
                    },
                )
            }

            BotDeliveryDetailBlock(
                delivery = liveDelivery,
                work = entry.work(host),
                workActive = workActive,
            )
        }
    }
}

/** Shared delivery detail block rendered inside both `BotDeliveryCard` and `BotTaskDetailScreen`. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BotDeliveryDetailBlock(
    delivery: BotDelivery,
    work: DeliveryWork,
    workActive: Boolean,
    modifier: Modifier = Modifier,
) {
    val host = work.host
    val requestId = work.requestId
    val branch = work.branch
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var busyAction by remember(requestId) { mutableStateOf<BotDeliveryAction?>(null) }
    var actionError by remember(requestId, delivery.reportedAt) { mutableStateOf<String?>(null) }
    var confirmDiscard by remember(requestId, delivery, workActive) { mutableStateOf(false) }

    fun trigger(action: BotDeliveryAction) {
        if (busyAction != null || requestId.isBlank()) return
        busyAction = action
        actionError = null
        scope.launch {
            val questions = host.app?.worktreeQuestions
            val sent = questions?.answerDelivery(work, action) ?: host.botDeliveryAction(requestId, action)
            sent
                .onSuccess {
                    haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                }
                .onFailure { err ->
                    actionError = err.message ?: YuyuStrings.t("Action failed")
                }
            busyAction = null
        }
    }

    if (confirmDiscard) {
        BotDiscardDialog(
            onDismiss = { confirmDiscard = false },
            onDiscard = { trigger(BotDeliveryAction.DISCARD) },
        )
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val summary = remember(delivery.summary) { ReplyCard.plain(delivery.summary) }
        if (summary.isNotBlank()) {
            Text(
                text = summary,
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }

        // Diff stats + branch/base info
        val hasDiffStats = (delivery.files ?: 0) > 0 || (delivery.added ?: 0) > 0 || (delivery.removed ?: 0) > 0
        if (hasDiffStats || !delivery.base.isNullOrBlank()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (!branch.isNullOrBlank() && !delivery.base.isNullOrBlank()) {
                    BotMiniTag(
                        text = "$branch → ${delivery.base}",
                        fg = colors.ink2,
                        bg = colors.subtle,
                    )
                }
                delivery.files?.takeIf { it > 0 }?.let { f ->
                    BotMiniTag(
                        text = filesText(f),
                        fg = colors.ink2,
                        bg = colors.subtle,
                    )
                }
                delivery.added?.takeIf { it > 0 }?.let { a ->
                    BotMiniTag(text = "+$a", fg = colors.success, bg = colors.successTint)
                }
                delivery.removed?.takeIf { it > 0 }?.let { r ->
                    BotMiniTag(text = "-$r", fg = colors.dangerStrong, bg = colors.dangerTint)
                }
            }
        }

        // Self-checks strip
        if (delivery.checks.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                delivery.checks.forEach { chk ->
                    val label = if (chk.count != null) "${chk.name} (${chk.count})" else chk.name
                    BotMiniTag(
                        text = if (chk.ok) "✓ $label" else "✕ $label",
                        fg = if (chk.ok) colors.success else colors.dangerStrong,
                        bg = if (chk.ok) colors.successTint else colors.dangerTint,
                    )
                }
            }
        }

        // Delivery pipeline steps
        if (delivery.steps.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                delivery.steps.forEach { step ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(modifier = Modifier.size(15.dp), contentAlignment = Alignment.Center) {
                            when (step.state) {
                                BotDeliveryStepState.RUNNING -> DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                                BotDeliveryStepState.DONE -> YuyuIconView(icon = YuyuIcon.CheckCircle, size = 14.dp, tint = colors.success)
                                BotDeliveryStepState.FAILED -> YuyuIconView(icon = YuyuIcon.XCircle, size = 14.dp, tint = colors.dangerStrong)
                                BotDeliveryStepState.TODO -> YuyuIconView(icon = YuyuIcon.Circle, size = 13.dp, tint = colors.faint)
                            }
                        }
                        val stepTitle = buildString {
                            append(BotV2Labels.deliveryStepKindLabel(step.kind))
                            if (step.kind == BotDeliveryStepKind.PR && step.pr != null) {
                                append(" #${step.pr}")
                            }
                            if (step.kind == BotDeliveryStepKind.CI && step.passed != null && step.total != null) {
                                append(" (${step.passed}/${step.total})")
                            }
                            if (step.kind == BotDeliveryStepKind.MERGE && !step.into.isNullOrBlank()) {
                                append(" → ${step.into}")
                            }
                        }
                        Text(
                            text = stepTitle,
                            style = YuyuType.facts,
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = BotV2Labels.deliveryStepStateLabel(step.state),
                            style = YuyuType.tag,
                            color = when (step.state) {
                                BotDeliveryStepState.DONE -> colors.success
                                BotDeliveryStepState.FAILED -> colors.dangerStrong
                                BotDeliveryStepState.RUNNING -> colors.fox
                                BotDeliveryStepState.TODO -> colors.ink3
                            },
                        )
                    }
                }
            }
        }

        if (!actionError.isNullOrBlank()) {
            Text(text = actionError!!, style = YuyuType.tag, color = colors.dangerStrong)
        }

        if (delivery.choice == BotDeliveryChoice.DISCARD) {
            Text(
                text = YuyuStrings.t(
                    if (delivery.cleanedAt == null) "Discarded · worktree kept" else "Discarded · worktree cleaned up",
                ),
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }

        // Interactive action controls
        val online = host.isOnline
        when {
            !workActive && delivery.canPushPr -> {
                val resume = delivery.hasSteps
                AnswerRow {
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(BotDeliveryAction.PUSH_PR),
                        style = if (resume) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = online && busyAction == null,
                        modifier = if (resume) Modifier.weight(1.2f) else Modifier.mainAnswer().weight(1.2f),
                        onClick = { trigger(BotDeliveryAction.PUSH_PR) },
                    )
                    val action = if (resume) BotDeliveryAction.CONTINUE else BotDeliveryAction.MERGE
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(action),
                        style = if (resume) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = online && busyAction == null,
                        modifier = if (resume) Modifier.mainAnswer().weight(1f) else Modifier.weight(1f),
                        onClick = { trigger(action) },
                    )
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(BotDeliveryAction.DISCARD),
                        style = if (resume) YuyuButtonStyle.Danger else YuyuButtonStyle.Ghost,
                        compact = true,
                        enabled = online && busyAction == null,
                        modifier = if (resume) Modifier.weight(1f) else Modifier,
                        onClick = { confirmDiscard = true },
                    )
                }
            }

            delivery.isHeld -> {
                AnswerRow {
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(BotDeliveryAction.CONTINUE),
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = online && busyAction == null,
                        modifier = Modifier.mainAnswer().weight(1f),
                        onClick = { trigger(BotDeliveryAction.CONTINUE) },
                    )
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(BotDeliveryAction.DISCARD),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = online && busyAction == null,
                        modifier = Modifier.weight(1f),
                        onClick = { confirmDiscard = true },
                    )
                }
            }

            delivery.canHold -> {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                ) {
                    YuyuButton(
                        text = BotV2Labels.deliveryActionLabel(BotDeliveryAction.HOLD),
                        icon = YuyuIcon.Pause,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = online && busyAction == null,
                        onClick = { trigger(BotDeliveryAction.HOLD) },
                    )
                }
            }
        }
    }
}

// ============================================================================
// 3. BotNoticeCard (`bot_notice`)
// ============================================================================

/** Owner-only notice recording an external trigger (channel, webhook, routine) in a Bot's chat. */
@Composable
fun BotNoticeCard(
    entry: BotNoticeEntry,
    hostState: HostUiState,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val liveReq = remember(hostState.botRequests, entry.job.requestId) {
        hostState.botRequests.firstOrNull { it.id == entry.job.requestId }
    }
    val status = liveReq?.status ?: entry.job.status
    val sourceLabel = entry.sourceLabel.ifBlank { botSourceShortLabel(entry.sourceKind) }
    val shape = RoundedCornerShape(14.dp)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(shape)
            .clickable {
                val sid = liveReq?.sessionId ?: entry.job.sessionId
                val thid = liveReq?.targetHostId ?: entry.job.targetHostId
                if (!sid.isNullOrBlank()) {
                    onOpenWorkSession(thid, sid)
                } else if (entry.botId.isNotBlank() && entry.job.requestId.isNotBlank()) {
                    onOpenTask(entry.botId, entry.job.requestId)
                }
            },
        shape = shape,
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                BotMiniTag(
                    text = sourceLabel,
                    fg = colors.info,
                    bg = colors.infoTint,
                )
                entry.senderLabel?.takeIf { it.isNotBlank() }?.let { sender ->
                    Text(
                        text = sender,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.weight(1f))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 11.dp, tint = colors.ink3)
                    Text(
                        text = YuyuStrings.t("Visible only to you"),
                        style = YuyuType.tag.copy(fontSize = 11.sp),
                        color = colors.ink3,
                    )
                }
            }

            if (entry.asked.isNotBlank()) {
                Text(
                    text = entry.asked,
                    style = YuyuType.facts,
                    color = colors.ink,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (status == BotRequestStatus.Running) {
                    DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                }
                Text(
                    text = (liveReq?.title ?: entry.job.title).ifBlank { YuyuStrings.t("External task") },
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = BotV2Labels.requestStatusLabel(status, liveReq),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = when (status) {
                        BotRequestStatus.WaitingUser -> colors.att
                        BotRequestStatus.Running -> colors.fox
                        BotRequestStatus.Delivered -> colors.success
                        BotRequestStatus.Failed -> if (liveReq?.interruptedRoutineId != null) colors.ink3 else colors.dangerStrong
                        else -> colors.ink3
                    },
                )
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
            }
        }
    }
}

// ============================================================================
// 4. BotEventLine (`bot_event`)
// ============================================================================

/** Inline paused / resumed timeline divider row inside a Bot conversation. */
@Composable
fun BotEventLine(
    entry: BotEventEntry,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val botLabel = entry.botName.ifBlank { YuyuStrings.t("Bot") }
    val text = when (entry.event) {
        BotEventEntry.EventKind.PAUSED -> YuyuStrings.tf("%@ paused", botLabel)
        BotEventEntry.EventKind.RESUMED -> YuyuStrings.tf("%@ resumed", botLabel)
    }
    val icon = when (entry.event) {
        BotEventEntry.EventKind.PAUSED -> YuyuIcon.Pause
        BotEventEntry.EventKind.RESUMED -> YuyuIcon.Play
    }
    val timeText = BotV2Labels.formatRelativeTime(entry.at.takeIf { it > 0.0 })

    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        HorizontalDivider(modifier = Modifier.weight(1f), thickness = 0.5.dp, color = colors.lineSubtle)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            YuyuIconView(icon = icon, size = 12.dp, tint = colors.ink3)
            Text(
                text = if (timeText.isNotBlank()) "$text · $timeText" else text,
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        HorizontalDivider(modifier = Modifier.weight(1f), thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

// ============================================================================
// 5. BotTargetAccessCard & BotTargetAccessLine (`bot_target_access`)
// ============================================================================

/** In-place resource access approval card or settled receipt line for a project/folder/computer. */
@Composable
fun BotTargetAccessCard(
    entry: BotTargetAccessEntry,
    sessionId: String,
    host: HostModel,
    modifier: Modifier = Modifier,
) {
    val outcome = entry.outcome
    if (outcome != null) {
        BotTargetAccessLine(entry = entry, outcome = outcome, modifier = modifier)
        return
    }
    key(host, sessionId, entry) {
        PendingBotTargetCard(entry, sessionId, host, modifier)
    }
}

@Composable
private fun PendingBotTargetCard(
    entry: BotTargetAccessEntry,
    sessionId: String,
    host: HostModel,
    modifier: Modifier,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var selectedLevel by remember { mutableStateOf(entry.requestedLevel) }
    var levelMenuOpen by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val registerOnly = entry.registerProjectOnly
    val canPromoteProject = entry.requestedFolder == true &&
        entry.hostId == null &&
        !entry.requestedProjectPath.isNullOrBlank() &&
        !registerOnly
    val allowedLevels = remember(entry.requestedLevel) {
        BotGrantLevel.upTo(entry.requestedLevel)
    }
    val summary = remember(entry, selectedLevel) { buildBotTargetAccessCardSummary(entry, selectedLevel) }
    val targetTitle = summary.title
    val scopeIcon = when {
        summary.isHandoff -> YuyuIcon.Bot
        registerOnly -> YuyuIcon.FolderAdd
        entry.requestedFolder == true -> YuyuIcon.Folder
        !entry.requestedProjectPath.isNullOrBlank() -> YuyuIcon.Branch
        else -> YuyuIcon.Computer
    }

    val folds = remember { RequestFolds() }

    val isHandoff = summary.isHandoff
    val review = remember(host, sessionId, entry) { if (isHandoff) HandoffReview(entry) else null }

    fun submit(decision: BotTargetAccessDecision, registerProject: Boolean = false) {
        if (folds.interceptAllow(decision != BotTargetAccessDecision.DECLINE)) return
        if (busy) return
        error = null
        if (isHandoff) {
            val payload = when (decision) {
                BotTargetAccessDecision.ALLOW_ONCE -> review?.payloadFor(entry) ?: return
                BotTargetAccessDecision.DECLINE -> emptyMap()
                else -> return
            }
            host.answers.answer(
                sessionId = sessionId,
                request = ThreadRequest.BotTargetAccess(entry),
                decision = decision.rawValue,
                payload = payload,
                onAccepted = { busy = true },
                onFailed = { error = it },
                onAnswered = { haptic.performHapticFeedback(HapticFeedbackType.Confirm) },
                onSettled = { busy = false },
            )
            return
        }
        busy = true
        val reviewedLevel = selectedLevel
        scope.launch {
            val paths = entry.requestedProjectPath?.let { listOf(it) }
            val mode = if (paths != null) {
                BotHostProjectMode.SELECTED_PROJECTS
            } else {
                BotHostProjectMode.ALL_PROJECTS
            }
            host.answerBotTargetAccess(
                sessionId = sessionId,
                entryId = entry.id,
                decision = decision,
                projectMode = if (decision != BotTargetAccessDecision.DECLINE) mode else null,
                projectPaths = if (decision != BotTargetAccessDecision.DECLINE) paths else null,
                level = if (decision != BotTargetAccessDecision.DECLINE) reviewedLevel else null,
                grantRevision = entry.grantRevision,
                preview = summary.preview,
                registerProject = if (decision == BotTargetAccessDecision.ALLOW_PERMANENT && registerProject) true else null,
            )?.onSuccess {
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
            }?.onFailure { err ->
                error = err.message ?: YuyuStrings.t("Action failed")
            }
            busy = false
        }
    }

    val shape = RoundedCornerShape(14.dp)
    RequestFoldsScope(folds) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = scopeIcon, size = 17.dp, tint = colors.att)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = if (registerOnly) {
                            YuyuStrings.tf("Register %@ as project", targetTitle)
                        } else {
                            targetTitle
                        },
                        style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        softWrap = true,
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (!isHandoff) {
                            HostSystemIcon(system = entry.platform, size = 11.dp, tint = colors.ink3)
                        }
                        val hostSubtitle = listOfNotNull(
                            summary.hostName, summary.scopeLabel, summary.levelLabel.takeIf { isHandoff },
                        ).joinToString(" · ")
                        Text(
                            text = hostSubtitle.ifBlank { YuyuStrings.t("Resource access") },
                            style = YuyuType.tag,
                            color = colors.ink3,
                            softWrap = true,
                        )
                    }
                }
                if (!isHandoff) {
                    Box {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.subtle)
                                .clickable(enabled = !busy && allowedLevels.size > 1) { levelMenuOpen = true }
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = BotV2Labels.grantLevelLabel(selectedLevel),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = if (selectedLevel == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                            )
                            if (allowedLevels.size > 1) {
                                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 12.dp, tint = colors.ink3)
                            }
                        }
                        DropdownMenu(
                            expanded = levelMenuOpen,
                            onDismissRequest = { levelMenuOpen = false },
                            containerColor = colors.raised,
                        ) {
                            allowedLevels.forEach { lvl ->
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = BotV2Labels.grantLevelLabel(lvl),
                                            style = YuyuType.facts,
                                            color = if (lvl == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                                        )
                                    },
                                    trailingIcon = if (lvl == selectedLevel) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        selectedLevel = lvl
                                        levelMenuOpen = false
                                    },
                                )
                            }
                        }
                    }
                }
            }

            summary.projectNote?.let {
                Text(
                    text = it, style = YuyuType.facts,
                    color = if (summary.preview?.level == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                )
            }
            if (isHandoff) {
                summary.handoffText?.let { handoffBody ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        ExpandableRequestText(
                            text = handoffBody,
                            preserveWhitespace = true,
                            maxLines = 6,
                            style = YuyuType.facts,
                            color = colors.ink,
                            countInFolds = true,
                            handoffReview = review,
                            onExpand = folds::openAll,
                        )
                    }
                }
                if (review?.incomplete == true) {
                    Text(YuyuStrings.t("Preview truncated"), style = YuyuType.tag, color = colors.dangerStrong)
                }
            } else {
                val rawPath = entry.requestedProjectPath?.trim()?.takeIf { it.isNotEmpty() }
                if (rawPath != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                    ) {
                        ExpandableRequestText(
                            text = rawPath,
                            maxLines = 3,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink2,
                        )
                    }
                }

                if (entry.reason.isNotBlank()) {
                    Text(
                        text = visibleRequestText(entry.reason),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            }

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.tag, color = colors.dangerStrong)
            }

            if (folds.any) {
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        onClick = { submit(BotTargetAccessDecision.DECLINE) },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Show all"),
                        icon = YuyuIcon.ChevronDown,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = { folds.openAll() },
                    )
                }
            } else if (isHandoff) {
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        onClick = { submit(BotTargetAccessDecision.DECLINE) },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Allow once"),
                        icon = YuyuIcon.Check,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = host.isOnline && !busy && review?.canAllow == true,
                        modifier = Modifier.mainAnswer().weight(1f),
                        onClick = { submit(BotTargetAccessDecision.ALLOW_ONCE) },
                    )
                }
            } else if (registerOnly) {
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        onClick = { submit(BotTargetAccessDecision.DECLINE) },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Add as project & allow"),
                        icon = YuyuIcon.FolderAdd,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        modifier = Modifier.weight(1f),
                        onClick = { submit(BotTargetAccessDecision.ALLOW_PERMANENT, registerProject = true) },
                    )
                }
            } else {
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        onClick = { submit(BotTargetAccessDecision.DECLINE) },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Allow once"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        modifier = Modifier.mainAnswer().weight(1f),
                        onClick = { submit(BotTargetAccessDecision.ALLOW_ONCE) },
                    )
                    YuyuButton(
                        text = if (canPromoteProject) YuyuStrings.t("Allow folder") else YuyuStrings.t("Always allow"),
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        modifier = Modifier.weight(1f),
                        onClick = { submit(BotTargetAccessDecision.ALLOW_PERMANENT) },
                    )
                }
                if (canPromoteProject) {
                    YuyuButton(
                        text = YuyuStrings.t("Add as project & allow"),
                        icon = YuyuIcon.FolderAdd,
                        style = YuyuButtonStyle.Subtle,
                        maxLines = Int.MAX_VALUE,
                        compact = true,
                        enabled = host.isOnline && !busy,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { submit(BotTargetAccessDecision.ALLOW_PERMANENT, registerProject = true) },
                    )
                }
            }
        }
    }
    }
}

private fun normalizeBotTargetPath(path: String, platform: String): String {
    val trimmed = path.trim()
    val windows = platform.equals("win32", ignoreCase = true) || platform.equals("windows", ignoreCase = true)
    if (windows) {
        val backslashed = trimmed.replace('/', '\\')
        val stripped = backslashed.trimEnd('\\')
        val base = if (stripped.length == 2 && stripped[1] == ':') "$stripped\\" else stripped.ifEmpty { backslashed }
        return base.lowercase(java.util.Locale.ROOT)
    }
    val stripped = trimmed.trimEnd('/')
    return stripped.ifEmpty { if (trimmed.startsWith("/")) "/" else trimmed }
}

private fun botTargetPathLeaf(path: String): String =
    path.split('/', '\\').lastOrNull { it.isNotEmpty() } ?: path

private fun botTargetAccessReceiptNames(
    entry: BotTargetAccessEntry,
    outcome: BotTargetAccessOutcome.Allowed,
): String {
    val raw = when {
        outcome.projectMode == BotHostProjectMode.ALL_PROJECTS -> {
            val host = entry.hostName.trim()
            val whole = YuyuStrings.t("Whole computer")
            if (host.isNotEmpty()) "$host · $whole" else whole
        }
        outcome.projectPaths.isNotEmpty() -> {
            val requestedKey = entry.requestedProjectPath?.let { normalizeBotTargetPath(it, entry.platform) }
            outcome.projectPaths.joinToString(", ") { path ->
                val key = normalizeBotTargetPath(path, entry.platform)
                entry.availableProjects
                    .firstOrNull { normalizeBotTargetPath(it.path, entry.platform) == key }
                    ?.name
                    ?.takeIf { it.isNotBlank() }
                    ?: entry.requestedProjectName
                        ?.takeIf { it.isNotBlank() && (entry.requestedProjectPath == path || requestedKey == key) }
                    ?: botTargetPathLeaf(path)
            }
        }
        else -> {
            entry.requestedProjectName?.takeIf { it.isNotBlank() }
                ?: entry.requestedProjectPath?.takeIf { it.isNotBlank() }?.let(::botTargetPathLeaf)
                ?: entry.hostName.ifBlank { YuyuStrings.t("Resource") }
        }
    }
    return visibleRequestSingleLine(raw)
}

internal fun botTargetAccessRegistrationReceiptText(
    entry: BotTargetAccessEntry,
    outcome: BotTargetAccessOutcome.Allowed,
): String? {
    if (!outcome.registrationIncomplete) return null
    val name = botTargetAccessReceiptNames(entry, outcome)
    val status = outcome.registrationStatus
    val available = status?.availableLevel
    return when {
        status?.archived == true -> YuyuStrings.tf(
            "“%@” is archived. To show it in the sidebar, restore it from Archived projects in Settings.",
            name,
        )
        available != null -> YuyuStrings.tf(
            "Couldn’t confirm project registration. The Bot can still access %@ (%@). Try adding the project again.",
            name,
            BotV2Labels.grantLevelLabel(available),
        )
        status != null -> YuyuStrings.tf(
            "Couldn’t confirm project registration. The Bot can’t access %@ yet. Try adding the project again.",
            name,
        )
        else -> {
            val level = botTargetAccessReceipt(entry, outcome).level
            val levelText = level?.let { BotV2Labels.grantLevelLabel(it) }
                ?: YuyuStrings.t("Access level unknown. Check on that computer.")
            YuyuStrings.tf(
                "The grant for %@ (%@) was saved. Project registration and current folder access are unconfirmed.",
                name,
                levelText,
            )
        }
    }
}

internal fun botTargetAccessLineStatus(
    entry: BotTargetAccessEntry,
    outcome: BotTargetAccessOutcome.Allowed,
): String {
    if (entry.unregisterProjectOnly || outcome.unregisteredProjects) {
        return YuyuStrings.t("Removed from sidebar")
    }
    if (entry.handoff != null) {
        return if (outcome.permanent) {
            YuyuStrings.t("Always allowed")
        } else {
            YuyuStrings.t("Allowed once")
        }
    }
    botTargetAccessRegistrationReceiptText(entry, outcome)?.let { return it }
    val receipt = botTargetAccessReceipt(entry, outcome)
    val level = receipt.level ?: return YuyuStrings.t("Allowed")
    val lvl = " · ${BotV2Labels.grantLevelLabel(level)}"
    val prefix = when {
        receipt.registered -> YuyuStrings.t("Added as project & allowed")
        outcome.permanent -> YuyuStrings.t("Always allowed")
        else -> YuyuStrings.t("Allowed once")
    }
    return "$prefix$lvl"
}

@Composable
private fun BotTargetAccessLine(
    entry: BotTargetAccessEntry,
    outcome: BotTargetAccessOutcome,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    if (entry.handoff == null && !entry.unregisterProjectOnly && outcome is BotTargetAccessOutcome.Allowed && !outcome.unregisteredProjects) {
        val incompleteMessage = botTargetAccessRegistrationReceiptText(entry, outcome)
        if (incompleteMessage != null) {
            val shape = RoundedCornerShape(11.dp)
            Row(
                modifier = modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 3.dp)
                    .clip(shape)
                    .background(colors.subtle)
                    .border(0.5.dp, colors.lineSubtle, shape)
                    .padding(horizontal = 11.dp, vertical = 8.dp),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.XCircle,
                    size = 14.dp,
                    tint = colors.dangerStrong,
                    modifier = Modifier.padding(top = 2.dp),
                )
                Text(
                    text = incompleteMessage,
                    style = YuyuType.facts,
                    color = colors.dangerStrong,
                    modifier = Modifier.weight(1f),
                )
            }
            return
        }
    }
    val target = if (entry.handoff != null && !entry.unregisterProjectOnly) {
        buildBotTargetAccessCardSummary(entry).title
    } else {
        entry.requestedProjectName?.takeIf { it.isNotBlank() }
            ?: entry.hostName.ifBlank { YuyuStrings.t("Resource") }
    }
    val (label, tint) = when (outcome) {
        is BotTargetAccessOutcome.Allowed -> botTargetAccessLineStatus(entry, outcome) to colors.success
        BotTargetAccessOutcome.Declined -> YuyuStrings.t("Declined") to colors.dangerStrong
        BotTargetAccessOutcome.Expired -> YuyuStrings.t("Expired") to colors.ink3
        BotTargetAccessOutcome.Ended -> YuyuStrings.t("Ended") to colors.ink3
    }
    BotSettledCardLine(
        icon = when {
            entry.handoff != null -> YuyuIcon.Bot
            outcome is BotTargetAccessOutcome.Allowed && outcome.promotedProject -> YuyuIcon.FolderAdd
            else -> YuyuIcon.FolderOpen
        },
        title = target,
        status = label,
        statusTint = tint,
        modifier = modifier,
    )
}

// ============================================================================
// 6. BotSshAccessCard & BotSshAccessLine (`bot_ssh_access`)
// ============================================================================

/** In-place Managed SSH server access approval card or settled receipt line. */
@Composable
fun BotSshAccessCard(
    entry: BotSshAccessEntry,
    sessionId: String,
    host: HostModel,
    modifier: Modifier = Modifier,
) {
    val outcome = entry.outcome
    if (outcome != null) {
        BotSshAccessLine(entry = entry, outcome = outcome, modifier = modifier)
        return
    }

    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var selectedLevel by remember(entry.id) { mutableStateOf(entry.level) }
    var busy by remember(entry.id) { mutableStateOf(false) }
    var error by remember(entry.id) { mutableStateOf<String?>(null) }

    fun submit(decision: BotSshAccessDecision) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            host.answerBotSshAccess(
                sessionId = sessionId,
                entryId = entry.id,
                decision = decision,
                level = if (decision != BotSshAccessDecision.DECLINE) selectedLevel else null,
            )?.onSuccess {
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
            }?.onFailure { err ->
                error = err.message ?: YuyuStrings.t("Action failed")
            }
            busy = false
        }
    }

    val shape = RoundedCornerShape(14.dp)
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(1.dp, if (entry.production) colors.dangerBorder else colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Server,
                    size = 17.dp,
                    tint = if (entry.production) colors.dangerStrong else colors.att,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    val summary = buildBotSshAccessCardSummary(entry)
                    FlowRow(
                        itemVerticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = summary.title,
                            style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                        )
                        if (entry.production) {
                            BotMiniTag(
                                text = YuyuStrings.t("Production"),
                                fg = colors.dangerStrong,
                                bg = colors.dangerTint,
                                border = colors.dangerBorder,
                            )
                        }
                    }
                    if (summary.endpoint != null) {
                        Text(
                            text = summary.endpoint,
                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                            color = colors.ink3,
                            softWrap = true,
                        )
                    }
                }
            }

            if (entry.reason.isNotBlank()) {
                Text(text = visibleRequestText(entry.reason), style = YuyuType.facts, color = colors.ink2)
            }

            if (entry.level == BotSshGrantLevel.EXEC) {
                YuyuSegmentedControl(
                    options = listOf(
                        BotSshGrantLevel.READ to BotV2Labels.sshLevelLabel(BotSshGrantLevel.READ),
                        BotSshGrantLevel.EXEC to BotV2Labels.sshLevelLabel(BotSshGrantLevel.EXEC),
                    ),
                    selected = selectedLevel,
                    onSelect = { selectedLevel = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.tag, color = colors.dangerStrong)
            }

            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    style = YuyuButtonStyle.Ghost,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    onClick = { submit(BotSshAccessDecision.DECLINE) },
                )
                YuyuButton(
                    text = YuyuStrings.t("Allow once"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    modifier = Modifier.mainAnswer().weight(1f),
                    onClick = { submit(BotSshAccessDecision.ALLOW_ONCE) },
                )
                YuyuButton(
                    text = YuyuStrings.t("Always allow"),
                    style = if (entry.production) YuyuButtonStyle.Danger else YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    modifier = Modifier.weight(1f),
                    onClick = { submit(BotSshAccessDecision.ALLOW_PERMANENT) },
                )
            }
        }
    }
}

@Composable
private fun BotSshAccessLine(
    entry: BotSshAccessEntry,
    outcome: BotSshAccessOutcome,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val target = entry.serverLabel(YuyuStrings.t("SSH server"))
    val (label, tint) = when (outcome) {
        is BotSshAccessOutcome.Allowed -> {
            val prefix = if (outcome.permanent) YuyuStrings.t("Always allowed") else YuyuStrings.t("Allowed once")
            "$prefix · ${BotV2Labels.sshLevelLabel(outcome.level)}" to colors.success
        }
        BotSshAccessOutcome.Declined -> YuyuStrings.t("Declined") to colors.dangerStrong
        BotSshAccessOutcome.Expired -> YuyuStrings.t("Expired") to colors.ink3
        BotSshAccessOutcome.Ended -> YuyuStrings.t("Ended") to colors.ink3
    }
    BotSettledCardLine(
        icon = YuyuIcon.Server,
        title = target,
        status = label,
        statusTint = tint,
        modifier = modifier,
    )
}

// ============================================================================
// 7. BotChannelReplyCard & BotChannelReplyLine (`bot_channel_reply`)
// ============================================================================

/** Group channel reply review card with edit modal, or settled receipt line. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotChannelReplyCard(
    entry: BotChannelReplyEntry,
    host: HostModel,
    modifier: Modifier = Modifier,
) {
    if (entry.state != BotChannelReplyEntry.State.WAITING) {
        BotChannelReplyLine(entry = entry, modifier = modifier)
        return
    }

    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var busy by remember(entry.id) { mutableStateOf(false) }
    var error by remember(entry.id) { mutableStateOf<String?>(null) }
    var editingOpen by remember(entry.id) { mutableStateOf(false) }
    var editedBody by remember(entry.id, entry.body) { mutableStateOf(entry.body) }
    val folds = remember(entry.id) { RequestFolds() }

    fun answer(sendToChannel: Boolean, text: String? = null, bypassFolds: Boolean = false) {
        if (busy) return
        if (!bypassFolds && folds.interceptAllow(allows = sendToChannel)) return
        busy = true
        error = null
        scope.launch {
            host.answerBotChannelReply(
                botId = entry.botId,
                replyId = entry.replyId,
                sendToChannel = sendToChannel,
                text = text,
            )?.onSuccess {
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                editingOpen = false
            }?.onFailure { err ->
                error = err.message ?: YuyuStrings.t("Action failed")
            }
            busy = false
        }
    }

    val targetTitle = listOfNotNull(
        entry.channelTitle.takeIf { it.isNotBlank() },
        entry.chatTitle?.takeIf { it.isNotBlank() },
    ).joinToString(" · ").ifBlank { YuyuStrings.t("Channel reply") }

    val shape = RoundedCornerShape(14.dp)
    RequestFoldsScope(folds) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Send, size = 15.dp, tint = colors.att)
                Text(
                    text = targetTitle,
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                BotMiniTag(
                    text = YuyuStrings.t("Review reply"),
                    fg = colors.att,
                    bg = colors.attTint,
                )
            }

            BotChannelReplyAskLine(ask = entry.ask, compact = false)

            if (entry.body.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .padding(10.dp),
                ) {
                    ExpandableRequestText(
                        text = entry.body,
                        maxLines = 8,
                        style = YuyuType.facts,
                        color = colors.ink,
                        countInFolds = true,
                    )
                }
            }

            BotChannelReplyFilesSection(files = entry.files.orEmpty(), compact = false)

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.tag, color = colors.dangerStrong)
            }

            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Keep internal"),
                    style = YuyuButtonStyle.Ghost,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    onClick = { answer(sendToChannel = false) },
                )
                YuyuButton(
                    text = YuyuStrings.t("Edit…"),
                    icon = YuyuIcon.Edit,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    onClick = {
                        editedBody = entry.body
                        editingOpen = true
                    },
                )
                YuyuButton(
                    text = if (folds.any) YuyuStrings.t("Show all") else YuyuStrings.t("Send"),
                    icon = if (folds.any) YuyuIcon.ChevronDown else YuyuIcon.Send,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = host.isOnline && !busy,
                    onClick = { answer(sendToChannel = true) },
                )
            }
        }
    }
    }

    if (editingOpen) {
        ModalBottomSheet(
            onDismissRequest = { if (!busy) editingOpen = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .imePadding()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Edit reply before sending"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                Text(
                    text = targetTitle,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                            .padding(12.dp),
                    ) {
                        BasicTextField(
                            value = editedBody,
                            onValueChange = { editedBody = it },
                            textStyle = YuyuType.body.copy(color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            minLines = 4,
                            maxLines = 12,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    BotChannelReplyFilesSection(
                        files = entry.files.orEmpty(),
                        compact = false,
                        collapsible = false,
                    )
                }
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                        onClick = { editingOpen = false },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Send edited"),
                        icon = YuyuIcon.Send,
                        style = YuyuButtonStyle.Primary,
                        enabled = host.isOnline && !busy && editedBody.isNotBlank(),
                        modifier = Modifier.weight(1.2f),
                        onClick = { answer(sendToChannel = true, text = editedBody.trim(), bypassFolds = true) },
                    )
                }
            }
        }
    }
}

@Composable
private fun BotChannelReplyLine(
    entry: BotChannelReplyEntry,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val target = entry.chatTitle?.takeIf { it.isNotBlank() }
        ?: entry.channelTitle.ifBlank { YuyuStrings.t("Channel reply") }
    val (status, tint) = when (entry.state) {
        BotChannelReplyEntry.State.SENT -> {
            val label = if (entry.edited == true) YuyuStrings.t("Sent (edited)") else YuyuStrings.t("Sent")
            label to colors.success
        }
        BotChannelReplyEntry.State.KEPT -> YuyuStrings.t("Kept internal") to colors.ink3
        BotChannelReplyEntry.State.FAILED -> (entry.error?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Failed")) to colors.dangerStrong
        BotChannelReplyEntry.State.WAITING -> YuyuStrings.t("Waiting for review") to colors.att
    }
    BotSettledCardLine(
        icon = YuyuIcon.Send,
        title = target,
        status = status,
        statusTint = tint,
        modifier = modifier,
    )
}

// ============================================================================
// 8. BotWorkRequestCard (`bot_work_request`)
// ============================================================================

/** Bot 主对话时间线中展示的工作会话升级审批卡片（提交目标始终为当前 Bot 主对话 sessionId）。 */
@Composable
fun BotWorkRequestCard(
    entry: BotWorkRequestEntry,
    app: AppModel,
    host: HostModel,
    hostState: HostUiState,
    sessionId: String,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onAnswer: ((decision: String, payload: Map<String, Any?>) -> Unit)? = null,
    onFocusPending: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    @Suppress("UNUSED_PARAMETER")
    val ignoredApp = app
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var busy by remember(entry.id) { mutableStateOf(false) }
    var error by remember(entry.id) { mutableStateOf<String?>(null) }

    val title = entry.displayTitle.ifBlank {
        entry.workSessionTitle.ifBlank { YuyuStrings.t("Work approval") }
    }

    val asker = entry.askedBy
    val askingBot = asker?.let { hostState.bot(it.botId) }

    if (!entry.waits) {
        val answered = (entry.permissionResult as? PermissionResult.Answered)?.details?.questions?.singleOrNull()
        if (asker != null && answered != null) {
            BotAnsweredQuestion(asker = asker, askingBot = askingBot, answered = answered, host = host, modifier = modifier)
            return
        }
        val (status, tint) = when (val res = entry.permissionResult) {
            is PermissionResult.Answered -> {
                val allowed = res.kind.allows || res.optionId.lowercase(Locale.ROOT).contains("allow")
                val label = when (res.optionId) {
                    KETTU_ALLOW_BOT_MCP_OPTION_ID -> YuyuStrings.t("Always allowed for this Bot")
                    KETTU_ALLOW_SESSION_OPTION_ID -> YuyuStrings.t("Allowed in this session")
                    else -> if (allowed) YuyuStrings.t("Allowed") else YuyuStrings.t("Declined")
                }
                label to (if (allowed) colors.success else colors.dangerStrong)
            }
            else -> YuyuStrings.t("Ended") to colors.ink3
        }
        BotSettledCardLine(
            icon = YuyuIcon.Shield,
            title = listOfNotNull(asker?.botName, title).joinToString(" · "),
            status = status,
            statusTint = tint,
            onClick = if (entry.workSessionId.isNotBlank()) {
                { onOpenWorkSession(entry.workHostId, entry.workSessionId) }
            } else null,
            modifier = modifier,
        )
        return
    }

    val perm = entry.permission ?: return
    val needsComplexInteraction = !perm.questions.isNullOrEmpty() ||
        perm.plan != null ||
        perm.elicitation != null

    val folds = remember(entry.id) { RequestFolds() }

    fun answerOption(kind: PermissionKind, optionId: String) {
        if (folds.interceptAllow(kind.allows)) return
        val answer = onAnswer ?: return
        error = null
        answer(kind.rawValue, mapOf("optionId" to optionId))
    }

    val words = remember(entry, title) { entry.approvalWords(title) }
    val presentation = remember(entry) { botWorkPermission(entry)?.let(::buildPermissionRequestPresentation) }
    val shape = RoundedCornerShape(14.dp)
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (askingBot != null) {
                    BotAvatarView(
                        avatar = askingBot.avatar,
                        name = askingBot.name,
                        size = 24.dp,
                        botId = askingBot.id,
                        host = host,
                    )
                } else {
                    AgentMark(agentId = entry.workAgentId, size = 18.dp)
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    if (asker != null) {
                        Text(
                            text = if (entry.workSessionTitle.isBlank()) {
                                YuyuStrings.tf("%@ asks you", asker.botName)
                            } else {
                                YuyuStrings.tf("%@ asks you: %@", asker.botName, entry.workSessionTitle)
                            },
                            style = YuyuType.tag,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = presentation?.let { YuyuStrings.t(it.actionTagKey) }
                            ?: words.heading
                            ?: YuyuStrings.t(permissionActionTagKey(entry.toolKind)),
                        style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val meta = if (asker != null) "" else listOfNotNull(
                        entry.workSessionTitle.takeIf { it.isNotBlank() },
                        entry.workHostName?.takeIf { it.isNotBlank() },
                    ).joinToString(" · ")
                    if (meta.isNotBlank()) {
                        Text(
                            text = meta,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (entry.workSessionId.isNotBlank()) {
                    Text(
                        text = YuyuStrings.t("Open"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(7.dp))
                            .background(colors.controlTint)
                            .clickable { onOpenWorkSession(entry.workHostId, entry.workSessionId) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }

            RequestFoldsScope(folds) {
            val diffs = remember(entry.content) { entry.content.filterIsInstance<ToolContent.Diff>() }
            val diffPaths = remember(diffs) { diffs.map { it.path }.toSet() }
            if (presentation != null) {
                PermissionDiffsSection(diffs = diffs, maxLines = 4)
                PermissionRequestDetails(presentation = presentation, maxLines = 4, diffPaths = diffPaths)
                AskedAccessRows(syntheticBotWorkToolEntry(entry))
            } else {
                PermissionDiffsSection(diffs = diffs, maxLines = 4)
                words.command?.let { RequestCodePreviewBox(text = it, openHeight = 260.dp) }
                AskedAccessRows(syntheticBotWorkToolEntry(entry))
                words.reason?.let { RequestReasonQuote(it) }
            }

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.tag, color = colors.dangerStrong)
            }

            if (needsComplexInteraction) {
                if (onFocusPending != null) {
                    YuyuButton(
                        text = YuyuStrings.t(if (perm.questions.isNullOrEmpty()) "Review below" else "Answer below"),
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = onFocusPending,
                    )
                }
            } else {
                val options = perm.options
                val rejectOpt = options.firstOrNull { it.kind == PermissionKind.REJECT_ONCE }
                    ?: options.firstOrNull { !it.kind.allows }
                // With no text to decide on, the work session's own card is where it can be allowed.
                val step = presentation?.let { allowStep(it, inOwnSession = false, folded = folds.any) }
                val opens = step == AllowStep.OPEN
                val showingAll = !opens && folds.any
                val allowable = if (opens || showingAll) emptyList() else options
                val allowOnce = allowable.firstOrNull {
                    it.kind == PermissionKind.ALLOW_ONCE
                } ?: allowable.firstOrNull { it != rejectOpt }
                val botMcpOpt = allowable.firstOrNull { it.id == KETTU_ALLOW_BOT_MCP_OPTION_ID }
                val otherAllowAlways = allowable.firstOrNull {
                    it != rejectOpt && it != allowOnce && it != botMcpOpt && it.kind == PermissionKind.ALLOW_ALWAYS
                }
                val inlineAlways = otherAllowAlways ?: botMcpOpt
                val extraBotMcpOpt = if (otherAllowAlways != null) botMcpOpt else null

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    AnswerRow {
                        if (rejectOpt != null) {
                            YuyuButton(
                                text = localizedPermissionOptionLabel(rejectOpt).ifBlank { YuyuStrings.t("Deny") },
                                style = YuyuButtonStyle.Ghost,
                                compact = true,
                                enabled = host.isOnline && !busy,
                                onClick = { answerOption(rejectOpt.kind, rejectOpt.id) },
                            )
                        }
                        if (inlineAlways != null) {
                            YuyuButton(
                                text = localizedPermissionOptionLabel(inlineAlways).ifBlank { YuyuStrings.t("Allow always") },
                                icon = if (inlineAlways.id == KETTU_ALLOW_BOT_MCP_OPTION_ID) YuyuIcon.Bot else null,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = host.isOnline && !busy,
                                modifier = Modifier.weight(1f),
                                onClick = { answerOption(inlineAlways.kind, inlineAlways.id) },
                            )
                        }
                        if (opens && entry.workSessionId.isNotBlank()) {
                            YuyuButton(
                                text = YuyuStrings.t("Open session"),
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                modifier = Modifier.weight(1f),
                                onClick = { onOpenWorkSession(entry.workHostId, entry.workSessionId) },
                            )
                        } else if (showingAll) {
                            YuyuButton(
                                text = YuyuStrings.t("Show all"),
                                icon = YuyuIcon.ChevronDown,
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                modifier = Modifier.weight(1f),
                                onClick = { folds.openAll() },
                            )
                        }
                        if (allowOnce != null) {
                            YuyuButton(
                                text = localizedPermissionOptionLabel(allowOnce).ifBlank { YuyuStrings.t("Allow") },
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                enabled = host.isOnline && !busy,
                                modifier = Modifier.weight(1f),
                                onClick = { answerOption(allowOnce.kind, allowOnce.id) },
                            )
                        }
                    }
                    if (extraBotMcpOpt != null) {
                        YuyuButton(
                            text = localizedPermissionOptionLabel(extraBotMcpOpt),
                            maxLines = Int.MAX_VALUE,
                            icon = YuyuIcon.Bot,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = host.isOnline && !busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { answerOption(extraBotMcpOpt.kind, extraBotMcpOpt.id) },
                        )
                    }
                }
            }
            }
        }
    }
}

/** An answered question of another Bot: what it asked, and what the user said. */
@Composable
private fun BotAnsweredQuestion(
    asker: AskingBot,
    askingBot: BotView?,
    answered: AnsweredQuestion,
    host: HostModel,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(11.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 3.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, shape)
            .padding(horizontal = 11.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (askingBot != null) {
            BotAvatarView(
                avatar = askingBot.avatar,
                name = askingBot.name,
                size = 18.dp,
                botId = askingBot.id,
                host = host,
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = YuyuStrings.tf("%@ asked: %@", asker.botName, answered.question),
                style = YuyuType.tag,
                color = colors.ink3,
            )
            Text(
                text = when {
                    !answered.answered -> YuyuStrings.t("You skipped it")
                    answered.answer.isNullOrBlank() -> YuyuStrings.t("Answered")
                    else -> YuyuStrings.tf("You answered: %@", answered.answer)
                },
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }
    }
}

// ============================================================================
// Shared quiet settled line helper
// ============================================================================

@Composable
private fun BotSettledCardLine(
    icon: YuyuIcon,
    title: String,
    status: String,
    statusTint: androidx.compose.ui.graphics.Color,
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(11.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 3.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, shape)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 11.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = icon, size = 14.dp, tint = colors.ink3)
        Text(
            text = title,
            style = YuyuType.facts,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = status,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = statusTint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (onClick != null) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.faint)
        }
    }
}

// ============================================================================
// 9. BotWorkReadOnlyBar (SessionScreen bottom footer for BOT_WORK sessions)
// ============================================================================

/**
 * Read-only bottom bar shown on `SessionScreen` when viewing a Bot work session (`SessionOrigin.BOT_WORK`).
 * Offers `Stop` (when running), `Tell <Bot>` (opens Bot chat with context quote prefilled),
 * and `Copy as my session` (`bots.copyAsMySession`, replacing legacy detach).
 */
@Composable
fun BotWorkReadOnlyBar(
    sessionId: String,
    sessionTitle: String,
    botRef: BotSessionRef,
    bot: BotView?,
    homeHostId: String,
    homeHost: HostModel?,
    host: HostModel,
    isRunning: Boolean,
    isOnline: Boolean,
    onStop: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onToast: (String) -> Unit,
    modifier: Modifier = Modifier,
    executionLevel: BotGrantLevel? = null,
    applyBottomInsets: Boolean = true,
    canOpenBotChat: Boolean = homeHost != null,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var showCopyDialog by remember { mutableStateOf(false) }
    var copying by remember { mutableStateOf(false) }

    val botDisplayName = bot?.name ?: botRef.botName ?: YuyuStrings.t("Bot")
    val resolvedChatId = remember(bot, botRef.requestId, homeHost?.state?.value?.botRequests) {
        val req = botRef.requestId?.let { rid ->
            homeHost?.state?.value?.botRequests?.firstOrNull { it.id == rid }
        }
        req?.source?.chatId?.takeIf { it.isNotBlank() }
            ?: bot?.defaultChat?.id
            ?: "main"
    }

    val trayShape = RoundedCornerShape(26.dp)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .then(
                if (applyBottomInsets) {
                    Modifier.bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp)
                } else {
                    Modifier
                },
            )
            .padding(horizontal = 8.dp, vertical = 2.dp)
            .yuyuGlass(
                shape = trayShape,
                style = YuyuGlassStyle.Tray,
            ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (bot != null && homeHost != null) {
                    BotAvatarView(
                        avatar = bot.avatar,
                        name = bot.name,
                        size = 24.dp,
                        botId = bot.id,
                        host = homeHost,
                        status = if (isRunning) com.anzhiyu.yuyucode.kit.model.BotStatus.RUNNING else null,
                    )
                } else {
                    YuyuIconView(icon = YuyuIcon.Bot, size = 18.dp, tint = colors.ink2)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isRunning) {
                            YuyuStrings.tf("%@ is running this session · Watch-only", botDisplayName)
                        } else {
                            YuyuStrings.tf("%@ ran this session · Watch-only", botDisplayName)
                        },
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = YuyuStrings.t("You can only watch here. Guide the Bot in chat or copy this session to take over."),
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (executionLevel != null) {
                    val isFull = executionLevel == BotGrantLevel.FULL
                    BotMiniTag(
                        text = if (isRunning) {
                            YuyuStrings.tf("Runs at %@", BotV2Labels.grantLevelLabel(executionLevel))
                        } else {
                            YuyuStrings.tf("Ran at %@", BotV2Labels.grantLevelLabel(executionLevel))
                        },
                        fg = if (isFull) colors.dangerStrong else colors.ink2,
                        bg = if (isFull) colors.dangerTint else colors.subtle,
                        border = if (isFull) colors.dangerBorder else colors.lineSubtle,
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (isRunning && isOnline) {
                    YuyuButton(
                        text = YuyuStrings.t("Stop"),
                        icon = YuyuIcon.Stop,
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        onClick = onStop,
                    )
                }
                if (canOpenBotChat && homeHost != null) {
                    YuyuButton(
                        text = YuyuStrings.tf("Tell %@", botDisplayName),
                        icon = YuyuIcon.Chat,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            val quote = if (sessionTitle.isNotBlank()) {
                                YuyuStrings.tf("About “%@”: ", sessionTitle)
                            } else {
                                null
                            }
                            onNavigate(
                                AppRoute.BotChat(
                                    hostId = homeHostId,
                                    botId = botRef.botId,
                                    chatId = resolvedChatId,
                                    draftQuote = quote,
                                ),
                            )
                        },
                    )
                }
                YuyuButton(
                    text = if (copying) YuyuStrings.t("Copying…") else YuyuStrings.t("Copy as mine"),
                    icon = YuyuIcon.Copy,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = isOnline && !copying,
                    onClick = { showCopyDialog = true },
                )
            }
        }
    }

    if (showCopyDialog) {
        AlertDialog(
            onDismissRequest = { if (!copying) showCopyDialog = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.t("Copy as my session?"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf(
                        "Creates a regular session you own with the conversation so far. %@ keeps its original record untouched.",
                        botDisplayName,
                    ),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(enabled = !copying, onClick = { showCopyDialog = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !copying,
                    onClick = {
                        copying = true
                        scope.launch {
                            host.copyBotWorkAsMySession(sessionId)
                                .onSuccess { res ->
                                    copying = false
                                    showCopyDialog = false
                                    haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                                    onToast(YuyuStrings.t("Copied to your sessions"))
                                    val destHostId = res.hostId ?: host.id
                                    onNavigate(AppRoute.Session(SessionRef(destHostId, res.session.id)))
                                }
                                .onFailure { err ->
                                    copying = false
                                    showCopyDialog = false
                                    onToast(err.message ?: YuyuStrings.t("Copy failed"))
                                }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Copy"), color = colors.control)
                }
            },
        )
    }
}

/**
 * `BOT_WORK` 工作会话存在待审批权限/问答/计划/表单请求时的底部停靠引导栏：
 * 主机禁止对工作会话直连调用 `permissions.respond`，因此直接引导跳回 Bot 主对话完成审批，
 * 避免在工作会话页提交报错或陷入互跳死循环。
 */
@Composable
fun BotWorkEscalatedApprovalBar(
    sessionId: String,
    botRef: BotSessionRef,
    bot: BotView?,
    homeHostId: String,
    homeHost: HostModel?,
    canOpenBotMainChat: Boolean,
    host: HostModel,
    pendingTitle: String?,
    pendingCount: Int,
    isRunning: Boolean,
    isOnline: Boolean,
    onStop: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onToast: (String) -> Unit,
    modifier: Modifier = Modifier,
    applyBottomInsets: Boolean = true,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var showCopyDialog by remember { mutableStateOf(false) }
    var copying by remember { mutableStateOf(false) }

    val botDisplayName = bot?.name ?: botRef.botName ?: YuyuStrings.t("Bot")
    val mainChatId = remember(bot) { resolveBotMainChatId(bot) }

    val trayShape = RoundedCornerShape(26.dp)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .then(
                if (applyBottomInsets) {
                    Modifier.bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp)
                } else {
                    Modifier
                },
            )
            .padding(horizontal = 8.dp, vertical = 2.dp)
            .yuyuGlass(
                shape = trayShape,
                style = YuyuGlassStyle.Tray,
                borderColor = colors.attRing,
                borderWidth = 1.dp,
            ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AttentionDot(size = 8.dp)
                Text(
                    text = if (pendingCount > 1) {
                        YuyuStrings.tf("%lld waiting for approval", pendingCount.toLong())
                    } else {
                        YuyuStrings.t("Waiting for approval")
                    },
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.att,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (bot != null && homeHost != null) {
                    BotAvatarView(
                        avatar = bot.avatar,
                        name = bot.name,
                        size = 20.dp,
                        botId = bot.id,
                        host = homeHost,
                        status = null,
                    )
                }
            }

            if (!pendingTitle.isNullOrBlank()) {
                Text(
                    text = pendingTitle,
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Text(
                text = if (canOpenBotMainChat) {
                    YuyuStrings.t("Respond to this request in the Bot's chat.")
                } else {
                    YuyuStrings.tf("Approve this request on the computer hosting %@.", botDisplayName)
                },
                style = YuyuType.facts,
                color = colors.ink2,
            )

            if (canOpenBotMainChat) {
                YuyuButton(
                    text = YuyuStrings.tf("Handle in %@", botDisplayName),
                    maxLines = Int.MAX_VALUE,
                    icon = YuyuIcon.Chat,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        onNavigate(
                            AppRoute.BotChat(
                                hostId = homeHostId,
                                botId = botRef.botId,
                                chatId = mainChatId,
                            ),
                        )
                    },
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (isRunning && isOnline) {
                    YuyuButton(
                        text = YuyuStrings.t("Stop"),
                        icon = YuyuIcon.Stop,
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = onStop,
                    )
                }
                YuyuButton(
                    text = if (copying) YuyuStrings.t("Copying…") else YuyuStrings.t("Copy as mine"),
                    icon = YuyuIcon.Copy,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = isOnline && !copying,
                    modifier = Modifier.weight(1f),
                    onClick = { showCopyDialog = true },
                )
            }
        }
    }

    if (showCopyDialog) {
        AlertDialog(
            onDismissRequest = { if (!copying) showCopyDialog = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.t("Copy as my session?"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf(
                        "Creates a regular session you own with the conversation so far. %@ keeps its original record untouched.",
                        botDisplayName,
                    ),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(enabled = !copying, onClick = { showCopyDialog = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !copying,
                    onClick = {
                        copying = true
                        scope.launch {
                            host.copyBotWorkAsMySession(sessionId)
                                .onSuccess { res ->
                                    copying = false
                                    showCopyDialog = false
                                    haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                                    onToast(YuyuStrings.t("Copied to your sessions"))
                                    val destHostId = res.hostId ?: host.id
                                    onNavigate(AppRoute.Session(SessionRef(destHostId, res.session.id)))
                                }
                                .onFailure { err ->
                                    copying = false
                                    showCopyDialog = false
                                    onToast(err.message ?: YuyuStrings.t("Copy failed"))
                                }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Copy"), color = colors.control)
                }
            },
        )
    }
}
