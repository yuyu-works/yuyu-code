package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.ui.common.allowExternalUrl
import com.anzhiyu.yuyucode.android.ui.session.displayTitle
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isSpecified
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.ConflictReloadStatus
import com.anzhiyu.yuyucode.android.app.HandoffReview
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.sshTargets
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerAllows
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.bots.BotDiscardDialog
import com.anzhiyu.yuyucode.android.ui.bots.botWorkPermission
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkApprovalSubRequest
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.secretFieldKeyboardOptions
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LocalAnswerPause
import com.anzhiyu.yuyucode.android.ui.common.answerPauseAlpha
import com.anzhiyu.yuyucode.android.ui.common.answersPaused
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.isRejectRequestDecision
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.marketplace.rememberPublishingAccount
import com.anzhiyu.yuyucode.android.ui.marketplace.PublisherHandleProblem
import com.anzhiyu.yuyucode.android.ui.marketplace.validPublisherHandle
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.android.ui.routines.RoutineChangeRequestBody
import com.anzhiyu.yuyucode.android.ui.routines.routineChangeActionTitle
import com.anzhiyu.yuyucode.android.ui.session.McpCall
import com.anzhiyu.yuyucode.android.ui.session.McpChangeDock
import com.anzhiyu.yuyucode.android.ui.session.SshAccessDockBody
import com.anzhiyu.yuyucode.android.ui.session.SshExecDockBody
import com.anzhiyu.yuyucode.android.ui.session.SshRolloutDockBody
import com.anzhiyu.yuyucode.android.ui.session.isSshCanaryFailed
import com.anzhiyu.yuyucode.android.ui.session.mcpChangeHeadline
import com.anzhiyu.yuyucode.android.ui.session.sshAccessHeadline
import com.anzhiyu.yuyucode.android.ui.session.sshExecHeadline
import com.anzhiyu.yuyucode.android.ui.session.sshRolloutHeadline
import com.anzhiyu.yuyucode.android.ui.settings.formatByteSize
import com.anzhiyu.yuyucode.android.ui.workflow.paceName
import com.anzhiyu.yuyucode.android.ui.workflow.startsText
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import com.anzhiyu.yuyucode.kit.model.ControlAskEntry
import com.anzhiyu.yuyucode.kit.model.ControlSurface
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.DeviceAccessEntry
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.FileAccessCategory
import com.anzhiyu.yuyucode.kit.model.FileAccessEntry
import com.anzhiyu.yuyucode.kit.model.FileAccessMode
import com.anzhiyu.yuyucode.kit.model.FormField
import com.anzhiyu.yuyucode.kit.model.FormValue
import com.anzhiyu.yuyucode.kit.model.HostRequestEntry
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_BOT_MCP_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_SESSION_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.MemoryWriteEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PendingQuestion
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.PlanDiff
import com.anzhiyu.yuyucode.kit.model.PlanLine
import com.anzhiyu.yuyucode.kit.model.ProblemReportEntry
import com.anzhiyu.yuyucode.kit.model.ProjectHooksEntry
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.SettingsChangeEntry
import com.anzhiyu.yuyucode.kit.model.SurfaceAccessEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.describeFileAccessPath
import com.anzhiyu.yuyucode.kit.model.inferFileAccessHomeDir
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import com.anzhiyu.yuyucode.kit.yuyu.wordedName
import kotlin.math.ceil
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog

// ============================================================================
// 全部 15 种 ThreadRequest 底部回答停靠区（RequestDock）
// 1:1 复刻 iOS RequestDock.swift / RequestCard.swift / WaitingCards.swift
// ============================================================================

/**
 * 会话页底部请求停靠区（代替 Composer 展示）：
 * - 支持多请求 `< 1 / 3 >` 翻页指示与左右切换
 * - 支持 "Reply instead" 临时切换回输入框（用文字回复替代审批）
 * - 完整覆盖全部 15 种 `ThreadRequest` 交互形态
 */
@Composable
internal fun RequestDock(
    requests: List<ThreadRequest>,
    /** Kept by the page, which tells it while the composer stands here instead. */
    pause: AnswerPause,
    activeIndex: Int,
    onSelectIndex: (Int) -> Unit,
    replyInstead: Boolean,
    onToggleReplyInstead: (Boolean) -> Unit,
    onAnswer: (ThreadRequest, String, Map<String, Any?>) -> Unit,
    modifier: Modifier = Modifier,
    allowReplyInstead: Boolean = true,
    failure: (ThreadRequest) -> String? = { null },
    problemReportSaveOnly: Boolean = false,
    problemReportBusy: String? = null,
    onProblemReportSend: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onProblemReportSave: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onProblemReportEdit: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onJumpToEntry: ((String) -> Unit)? = null,
    hostState: HostUiState? = null,
    onOpenRoutine: ((String) -> Unit)? = null,
    onEditBotChange: ((com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill) -> Unit)? = null,
    sessionId: String? = null,
    host: HostModel? = null,
    selectedDecisionOptionId: ((String) -> String?)? = null,
    onSelectDecisionOption: ((entryId: String, optionId: String) -> Unit)? = null,
    onOpenDecisionCompare: ((DecisionEntry) -> Unit)? = null,
    keyboardInsets: WindowInsets = WindowInsets.ime,
    onOpenWorkSession: ((hostId: String?, sessionId: String) -> Unit)? = null,
) {
    if (requests.isEmpty()) return
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val dockScope = rememberCoroutineScope()
    val safeIndex = activeIndex.coerceIn(0, requests.lastIndex)
    val current = requests[safeIndex]
    val dockAnswersBySession = host?.answers?.state?.collectAsState()?.value
    val dockReloadStatus = sessionId?.let { sid ->
        dockAnswersBySession?.get(sid)?.conflictReloadStatus(current)
    }

    val density = LocalDensity.current
    val imeBottomPx = keyboardInsets.getBottom(density)
    pause.show(
        item = AnswerableItem(
            id = current.answerKey,
            // Answering one request here opens the way only to the next of the session's own requests.
            mayFollowAnswer = current !is ThreadRequest.BotWorkRequest && current !is ThreadRequest.Decision,
        ) {
            host != null && sessionId != null && host.answers.answeredHere(sessionId, current)
        },
        waiting = requests.map { it.answerKey },
        subject = current as? ThreadRequest.BotTargetAccess,
        keyboardUp = imeBottomPx > 0,
    )
    // The keyboard goes with the composer, and the answers come down with it.
    pause.settle(moving = pause.whileWriting && imeBottomPx > 0, place = imeBottomPx)
    val pauseView = pause.view()
    val sessionAgentName = resolveSessionAgentName(hostState, sessionId)
    AnnounceItemByItself(pauseView, formatRequestHeaderHeadline(requestHeadline(current, hostState?.name, sessionAgentName)))

    val dockShape = RoundedCornerShape(30.dp)
    val config = LocalConfiguration.current
    val screenHeightDp = config.screenHeightDp
    val adaptive = canAdaptRequestDock(
        config.screenWidthDp, screenHeightDp, config.smallestScreenWidthDp, density.fontScale,
    )
    val imeBottomDp = with(density) { imeBottomPx.toDp().value }
    val visibleBudgetDp = (screenHeightDp - imeBottomDp - 140f).coerceAtLeast(200f)
    val preferredMaxHeight = minOf(
        resolveRequestDockMaxHeightDp(screenHeightDp, if (adaptive) density.fontScale else 1f),
        visibleBudgetDp,
    ).dp
    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        val resolvedMaxHeight = if (constraints.hasBoundedHeight && maxHeight > 0.dp) {
            minOf(maxHeight, preferredMaxHeight)
        } else {
            preferredMaxHeight
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = resolvedMaxHeight)
                .yuyuGlass(
                    shape = dockShape,
                    style = YuyuGlassStyle.Tray,
                    borderColor = colors.attRing,
                    borderWidth = 1.dp,
                ),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                // Header row: icon, clamped 2-line headline, and pager / countdown / Reply instead.
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .padding(top = 1.dp)
                            .size(24.dp)
                            .clip(RoundedCornerShape(7.dp))
                            .background(colors.attTint),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(
                            icon = requestIcon(current),
                            size = 14.dp,
                            tint = colors.attDot,
                        )
                    }
                    Text(
                        text = formatRequestHeaderHeadline(requestHeader(current, hostState?.name, sessionAgentName)),
                        style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                        color = colors.ink,
                        maxLines = REQUEST_HEADER_MAX_LINES,
                        overflow = TextOverflow.Ellipsis,
                        softWrap = true,
                        modifier = Modifier.weight(1f),
                    )

                    // Multi-request pager control < 1 / 3 >
                    if (requests.size > 1) {
                        RequestPagerBar(
                            index = safeIndex,
                            count = requests.size,
                            onPrev = {
                                haptics.segmentTick()
                                onSelectIndex((safeIndex - 1 + requests.size) % requests.size)
                            },
                            onNext = {
                                haptics.segmentTick()
                                onSelectIndex((safeIndex + 1) % requests.size)
                            },
                        )
                    } else {
                        val expires = requestEndsAt(current, hostState)
                        if (expires != null) {
                            RequestCountdownChip(
                                endsAtMs = expires,
                                isSettings = current is ThreadRequest.SettingsChange ||
                                    current is ThreadRequest.RoutineChange ||
                                    current is ThreadRequest.BotChange ||
                                    current is ThreadRequest.ExtensionChange ||
                                    current is ThreadRequest.McpChange,
                            )
                        } else if (allowReplyInstead && supportsReplyInstead(current)) {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { onToggleReplyInstead(!replyInstead) }
                                    .padding(horizontal = 6.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                YuyuIconView(
                                    icon = YuyuIcon.Keyboard,
                                    size = 14.dp,
                                    tint = colors.ink2,
                                )
                                Text(
                                    text = YuyuStrings.t("Reply instead"),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                }

                // Secondary row for countdown / Reply instead when pager occupies the header's trailing slot.
                if (requests.size > 1) {
                    val expires = requestEndsAt(current, hostState)
                    val showReplyToggle = allowReplyInstead && supportsReplyInstead(current)
                    if (expires != null || showReplyToggle) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            if (expires != null) {
                                RequestCountdownChip(
                                    endsAtMs = expires,
                                    isSettings = current is ThreadRequest.SettingsChange ||
                                        current is ThreadRequest.RoutineChange ||
                                        current is ThreadRequest.BotChange ||
                                        current is ThreadRequest.ExtensionChange ||
                                        current is ThreadRequest.McpChange,
                                )
                            } else {
                                Spacer(Modifier.width(1.dp))
                            }
                            if (showReplyToggle) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { onToggleReplyInstead(!replyInstead) }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Keyboard, size = 13.dp, tint = colors.ink3)
                                    Text(
                                        text = YuyuStrings.t("Reply instead"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .dropsPausedTaps(pause),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    AnimatedContent(
                        targetState = current,
                        transitionSpec = { fadeIn() togetherWith fadeOut() },
                        contentKey = { it.answerKey },
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f, fill = false),
                        label = "requestDockBody",
                    ) { req ->
                        val hasSections = req is ThreadRequest.Permission || req is ThreadRequest.Decision
                        val scrollKey = if (hasSections) req else (req as? ThreadRequest.BotTargetAccess)?.entry
                        val scroll = remember(req.answerKey, scrollKey) { ScrollState(0) }
                        Column(
                            modifier = Modifier.fillMaxWidth().then(
                                if (hasSections) Modifier else Modifier.verticalScroll(scroll),
                            ),
                        ) {
                            AnswerPauseScope(pauseView) {
                                val reqReloadStatus = sessionId?.let { sid ->
                                    dockAnswersBySession?.get(sid)?.conflictReloadStatus(req)
                                }
                                RequestInteractiveContent(
                                    request = req,
                                    compact = false,
                                    confirmEnabled = reqReloadStatus == null,
                                    onAnswer = { decision, payload ->
                                        // AnimatedContent can still hold the outgoing card.
                                        if (req !is ThreadRequest.BotTargetAccess || req == current) onAnswer(req, decision, payload)
                                    },
                                    onOpenSession = (req as? ThreadRequest.BotWorkRequest)?.entry
                                        ?.takeIf { it.workSessionId.isNotBlank() && botWorkPermission(it) != null }
                                        ?.let { work ->
                                            onOpenWorkSession?.let { open -> { open(work.workHostId, work.workSessionId) } }
                                        },
                                    inOwnSession = true,
                                    problemReportSaveOnly = problemReportSaveOnly,
                                    problemReportBusy = problemReportBusy,
                                    onProblemReportSend = onProblemReportSend,
                                    onProblemReportSave = onProblemReportSave,
                                    onProblemReportEdit = onProblemReportEdit,
                                    onJumpToEntry = onJumpToEntry,
                                    hostState = hostState,
                                    onOpenRoutine = onOpenRoutine,
                                    onEditBotChange = onEditBotChange,
                                    sessionId = sessionId,
                                    host = host,
                                    selectedDecisionOptionId = selectedDecisionOptionId,
                                    onSelectDecisionOption = onSelectDecisionOption,
                                    onOpenDecisionCompare = onOpenDecisionCompare,
                                    dock = if (hasSections) RequestDockViewport(scroll, adaptive, imeBottomPx > 0) else null,
                                )
                            }
                        }
                    }

                    failure(current)?.let { message ->
                        // The unweighted banner is measured before the request and its retry buttons.
                        BoxWithConstraints {
                            val errors = remember(current.answerKey, message) { ScrollState(0) }
                            HostBanner(
                                text = message,
                                modifier = Modifier.heightIn(max = maxHeight * 0.3f).verticalScroll(errors),
                            )
                        }
                    }
                    if (host != null && sessionId != null) {
                        ConflictReloadAction(
                            reloadStatus = dockReloadStatus,
                            enabled = host.isOnline,
                            onReload = {
                                dockScope.launch { host.answers.retryConflictReload(sessionId, current) }
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConflictReloadAction(
    reloadStatus: ConflictReloadStatus?,
    enabled: Boolean,
    onReload: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (reloadStatus == null) return
    YuyuButton(
        text = YuyuStrings.t("Read again"),
        icon = YuyuIcon.Refresh,
        style = YuyuButtonStyle.Primary,
        compact = true,
        loading = reloadStatus == ConflictReloadStatus.REFRESHING,
        enabled = enabled && reloadStatus != ConflictReloadStatus.REFRESHING,
        onClick = onReload,
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
internal fun ReloadableRequestInteractiveBody(
    request: ThreadRequest,
    host: HostModel,
    hostState: HostUiState,
    sessionId: String?,
    connected: Boolean,
    failure: String?,
    reloadStatus: ConflictReloadStatus?,
    onReload: (() -> Unit)?,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    onOpenSession: () -> Unit,
    onOpenRoutine: (String) -> Unit,
    compact: Boolean = false,
) {
    val needsReload = reloadStatus != null
    RequestInteractiveContent(
        request = request,
        host = host,
        compact = compact,
        confirmEnabled = !needsReload,
        onAnswer = { decision, payload ->
            if (connected && (!needsReload || !answerAllows(request, decision, payload))) {
                onAnswer(decision, payload)
            }
        },
        onOpenSession = onOpenSession,
        hostState = hostState,
        onOpenRoutine = onOpenRoutine,
        sessionId = sessionId,
    )
    if (failure != null) {
        HostBanner(text = failure)
    }
    if (onReload != null) {
        ConflictReloadAction(
            reloadStatus = reloadStatus,
            enabled = connected,
            onReload = onReload,
        )
    }
}

// ============================================================================
// 全部 15 种请求交互实现分发
// ============================================================================

internal fun requestFoldBlocksDecision(
    request: ThreadRequest,
    decision: String,
    payload: Map<String, Any?> = emptyMap(),
): Boolean =
    answerAllows(request, decision, payload) ||
        (request is ThreadRequest.BotDelivery && decision != "discard") ||
        (request is ThreadRequest.MemoryProposal && decision == "remember") ||
        (request is ThreadRequest.WorkflowProposal &&
            (decision == WorkflowSuggestion.Reply.START.rawValue ||
                decision == WorkflowSuggestion.Reply.SAVE.rawValue))

@Composable
internal fun RequestInteractiveContent(
    request: ThreadRequest,
    compact: Boolean,
    onAnswer: (decision: String, payload: Map<String, Any?>) -> Unit,
    onOpenSession: (() -> Unit)?,
    problemReportSaveOnly: Boolean = false,
    problemReportBusy: String? = null,
    onProblemReportSend: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onProblemReportSave: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onProblemReportEdit: ((ThreadRequest.ProblemReport) -> Unit)? = null,
    onJumpToEntry: ((String) -> Unit)? = null,
    hostState: HostUiState? = null,
    onOpenRoutine: ((String) -> Unit)? = null,
    onEditBotChange: ((com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill) -> Unit)? = null,
    sessionId: String? = null,
    host: HostModel? = null,
    selectedDecisionOptionId: ((String) -> String?)? = null,
    onSelectDecisionOption: ((entryId: String, optionId: String) -> Unit)? = null,
    onOpenDecisionCompare: ((DecisionEntry) -> Unit)? = null,
    inOwnSession: Boolean = false,
    dock: RequestDockViewport? = null,
    confirmEnabled: Boolean = true,
) {
    val haptics = rememberYuyuHaptics()
    val pause = LocalAnswerPause.current?.pause
    val folds = remember(request.answerKey, request as? ThreadRequest.BotTargetAccess) { RequestFolds() }
    val hapticOnAnswer: (String, Map<String, Any?>) -> Unit = answer@{ decision, payload ->
        // Also for what is not a tap, such as a screen reader's or a keyboard's click.
        if (pause?.active == true) return@answer
        if (folds.interceptAllow(requestFoldBlocksDecision(request, decision, payload))) return@answer
        if (!confirmEnabled && !isRejectRequestDecision(decision)) return@answer
        if (isRejectRequestDecision(decision)) {
            haptics.reject()
        } else {
            haptics.confirm()
        }
        onAnswer(decision, payload)
    }
    RequestFoldsScope(folds) {
    when (request) {
        is ThreadRequest.Permission ->
            PermissionRequestBody(
                request, compact, hapticOnAnswer, inOwnSession, onOpenSession,
                note = rememberRequestNote(request, host, sessionId),
                dock = dock,
            )
        is ThreadRequest.Questions -> QuestionsRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.PlanApproval -> PlanApprovalRequestBody(
            request, compact, hapticOnAnswer, onOpenSession,
            note = rememberRequestNote(request, host, sessionId),
        )
        is ThreadRequest.Elicitation -> ElicitationRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.DeviceAccess -> DeviceAccessRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.ProjectMcp -> ProjectMcpRequestBody(
            request = request,
            compact = compact,
            onAnswer = hapticOnAnswer,
            sessionAgentName = resolveSessionAgentName(hostState, sessionId),
        )
        is ThreadRequest.HostAccess -> HostAccessRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.MemoryProposal -> MemoryProposalRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.ControlStep -> ControlStepRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.ProjectHooks -> ProjectHooksRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.ProblemReport -> ProblemReportRequestBody(
            request = request,
            compact = compact,
            saveOnly = problemReportSaveOnly,
            busy = problemReportBusy,
            onSend = {
                if (onProblemReportSend != null) onProblemReportSend(request) else onOpenSession?.invoke()
            },
            onSave = {
                if (onProblemReportSave != null) onProblemReportSave(request) else onOpenSession?.invoke()
            },
            onEdit = { onProblemReportEdit?.invoke(request) },
            onDecline = { hapticOnAnswer("skipped", emptyMap()) },
        )
        is ThreadRequest.MarketPublish -> MarketPublishRequestBody(
            request,
            compact,
            canPublish = host != null && rememberPublishingAccount(host, host.state.collectAsState().value) != null,
            onAnswer = hapticOnAnswer,
        )
        is ThreadRequest.SettingsChange -> SettingsChangeRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.SurfaceAccess -> SurfaceAccessRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.WorkflowProposal -> WorkflowProposalRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.BotChange -> BotChangeRequestBody(
            request = request,
            compact = compact,
            onAnswer = hapticOnAnswer,
            onEditFirst = onEditBotChange,
            sessionId = sessionId,
            hostState = hostState,
            host = host,
        )
        is ThreadRequest.BotTargetAccess -> key(host?.id ?: hostState?.id, sessionId, request.entry) {
            BotTargetAccessRequestBody(request, compact, hapticOnAnswer, confirmEnabled = confirmEnabled)
        }
        is ThreadRequest.BotSshAccess -> BotSshAccessRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.BotChannelReply -> BotChannelReplyRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.BotWorkRequest -> BotWorkRequestBody(
            request, compact, hapticOnAnswer, onOpenSession,
            note = rememberRequestNote(request, host, sessionId),
        )
        is ThreadRequest.BotDelivery -> BotDeliveryRequestBody(request, compact, hapticOnAnswer)
        is ThreadRequest.RoutineChange -> RoutineChangeRequestBody(
            entry = request.entry,
            compact = compact,
            onAnswer = hapticOnAnswer,
            hostState = hostState,
            onOpenRoutine = onOpenRoutine,
        )
        is ThreadRequest.ExtensionChange -> {
            val rows = request.entry.previewRows()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RequestKeyValueList(rows, maxVisible = rows.size)
                AdaptiveRequestActionBar(
                    compact = compact,
                    secondaryText = YuyuStrings.t("Decline"),
                    onSecondaryClick = { hapticOnAnswer("decline", emptyMap()) },
                    primaryText = YuyuStrings.t(if (request.entry.install != null) "Install" else "Apply"),
                    onPrimaryClick = { hapticOnAnswer("confirm", emptyMap()) },
                )
            }
        }
        is ThreadRequest.McpChange -> McpChangeDock(
            entry = request.entry,
            hostState = hostState,
            compact = compact,
            onAnswer = hapticOnAnswer,
        )
        is ThreadRequest.GenUi -> GenUiRequestBody(request, hapticOnAnswer, onJumpToEntry, onOpenSession)
        is ThreadRequest.SshAccess -> SshAccessDockBody(
            entry = request.entry,
            hostName = hostState?.name,
            compact = compact,
            onAnswer = hapticOnAnswer,
        )
        is ThreadRequest.SshExec -> SshExecDockBody(
            entry = request.entry,
            hostName = hostState?.name,
            compact = compact,
            onAnswer = hapticOnAnswer,
        )
        is ThreadRequest.SshRollout -> SshRolloutDockBody(
            entry = request.entry,
            compact = compact,
            onAnswer = hapticOnAnswer,
        )
        is ThreadRequest.Decision -> DecisionDockBody(
            request = request,
            compact = compact,
            host = host,
            sessionId = sessionId,
            selectedOptionId = selectedDecisionOptionId?.invoke(request.entry.id),
            onSelectOption = onSelectDecisionOption?.let { cb -> { optId -> cb(request.entry.id, optId) } },
            onOpenCompare = onOpenDecisionCompare?.let { cb -> { cb(request.entry) } },
            onAnswer = hapticOnAnswer,
            note = rememberRequestNote(request, host, sessionId),
            dock = dock,
        )
        is ThreadRequest.FileAccess -> FileAccessRequestBody(
            entry = request.entry,
            compact = compact,
            hostName = hostState?.name,
            onDecline = { hapticOnAnswer("decline", emptyMap()) },
        )
    }
    }
}

// ----------------------------------------------------------------------------
// 1. Permission: readable target command/path/diff preview and full-width options
// ----------------------------------------------------------------------------

@Composable
private fun PermissionRequestBody(
    request: ThreadRequest.Permission,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    inOwnSession: Boolean,
    onOpenSession: (() -> Unit)?,
    note: RequestNote,
    dock: RequestDockViewport?,
) {
    val colors = Palette.colors
    val tool = request.tool
    val presentation = remember(request) { buildPermissionRequestPresentation(request) }
    val clippedEdit = request.isClippedEdit(presentation)
    val options = remember(request.permission.options, clippedEdit) {
        request.permission.options.filterNot { clippedEdit && it.kind == PermissionKind.ALLOW_ALWAYS }
    }

    val diffs = remember(tool) {
        tool.content.filterIsInstance<ToolContent.Diff>()
    }
    val diffTotals = remember(diffs) {
        var added = 0
        var removed = 0
        diffs.forEach { d ->
            val computed = d.computeLineDiff()
            added += computed.insertions
            removed += computed.deletions
        }
        added to removed
    }
    val diffPaths = remember(diffs) { diffs.map { it.path }.toSet() }
    val risk = remember(request.permission, tool.toolKind) {
        resolvePermissionRisk(request.permission, tool.toolKind)
    }
    val folds = LocalRequestFolds.current
    val folded = folds?.sectionsFolded == true
    val allowStep = allowStep(presentation, inOwnSession, folded = folded)
    val mustShowAll = allowStep == AllowStep.SHOW || (allowStep == AllowStep.CONFIRM && folded)
    val orderedOptions = remember(options, risk, allowStep, mustShowAll) {
        distinctPermissionOptionsByLabel(orderPermissionOptions(options, risk))
            .filter { (allowStep != AllowStep.OPEN && !mustShowAll) || !it.option.kind.allows }
    }
    var unseenAllow by remember(request.answerKey, tool.commandInput, tool.rawInput, clippedEdit) {
        mutableStateOf<Pair<String, Map<String, Any?>>?>(null)
    }
    val onAllow: (String, Map<String, Any?>) -> Unit = { decision, payload ->
        when {
            folds?.interceptAllow(true) == true -> Unit
            allowStep == AllowStep.CONFIRM -> unseenAllow = decision to payload
            else -> onAnswer(decision, payload)
        }
    }
    unseenAllow?.let { (decision, payload) ->
        AllowUnseenDialog(
            presentation = presentation,
            onConfirm = {
                unseenAllow = null
                onAnswer(decision, payload)
            },
            onDismiss = { unseenAllow = null },
        )
    }

    RequestSections(
        dock = dock,
        details = {
            // Clarify what kind of permission is being requested above the target preview.
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                YuyuTag(
                    text = YuyuStrings.t(presentation.actionTagKey),
                    color = colors.att,
                    background = colors.attTint,
                )
                if (diffs.isNotEmpty()) {
                    val (insertions, deletions) = diffTotals
                    if (insertions > 0) {
                        Text("+$insertions", style = YuyuType.code.copy(fontSize = 12.sp), color = colors.added)
                    }
                    if (deletions > 0) {
                        Text("−$deletions", style = YuyuType.code.copy(fontSize = 12.sp), color = colors.removed)
                    }
                }
                if (risk != PermissionRisk.SAFE) {
                    Spacer(modifier = Modifier.weight(1f))
                    PermissionRiskTag(risk = risk)
                }
            }

            // Render every edited file's diff preview (selectable and expandable).
            PermissionDiffsSection(diffs = diffs, maxLines = if (compact) 6 else 10)
            PermissionRequestDetails(
                presentation = presentation,
                maxLines = if (compact) 4 else 6,
                diffPaths = diffPaths,
            )
            AskedAccessRows(tool)
        },
    ) {
        // Reject-with-note input flow.
        if (note.noteMode) {
            RequestTextInputBox(
                value = note.text,
                onValueChange = { note.text = it },
                placeholder = YuyuStrings.t("Tell the agent what to do instead…"),
                singleLine = false,
            )
            AdaptiveRequestActionBar(
                compact = compact,
                secondaryText = YuyuStrings.t("Back"),
                onSecondaryClick = { note.noteMode = false },
                primaryText = YuyuStrings.t("Send feedback"),
                primaryStyle = YuyuButtonStyle.Danger,
                primaryIcon = YuyuIcon.Send,
                primaryEnabled = note.text.isNotBlank(),
                onPrimaryClick = {
                    val rejectOpt = options.firstOrNull { it.note == true }
                        ?: options.firstOrNull { it.kind == PermissionKind.REJECT_ONCE }
                        ?: options.firstOrNull { !it.kind.allows }
                    val decision = rejectOpt?.kind?.rawValue ?: "reject_once"
                    val payload = buildMap<String, Any?> {
                        if (rejectOpt != null) put("optionId", rejectOpt.id)
                        put("note", note.text.trim())
                    }
                    onAnswer(decision, payload)
                },
            )
        } else {
            if (allowStep == AllowStep.OPEN && onOpenSession != null) {
                YuyuButton(
                    text = YuyuStrings.t("Open session"),
                    icon = YuyuIcon.External,
                    style = YuyuButtonStyle.Primary,
                    compact = compact,
                    maxLines = if (dock?.adaptive == true) Int.MAX_VALUE else 1,
                    onClick = onOpenSession,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else if (mustShowAll) {
                YuyuButton(
                    text = YuyuStrings.t("Show all"),
                    icon = YuyuIcon.ChevronDown,
                    style = YuyuButtonStyle.Primary,
                    compact = compact,
                    maxLines = if (dock?.adaptive == true) Int.MAX_VALUE else 1,
                    onClick = { folds?.openAll() },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (orderedOptions.isEmpty()) {
                if (allowStep == AllowStep.OPEN || mustShowAll || clippedEdit) {
                    PermissionActionCardButton(
                        label = YuyuStrings.t("Deny"),
                        description = null,
                        role = PermissionActionRole.Destructive,
                        onClick = { onAnswer("reject_once", emptyMap()) },
                    )
                } else if (risk == PermissionRisk.DESTRUCTIVE) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        PermissionActionCardButton(
                            label = YuyuStrings.t("Allow once"),
                            description = null,
                            role = PermissionActionRole.DestructiveAllow,
                            onClick = { onAllow("allow_once", emptyMap()) },
                        )
                        PermissionActionCardButton(
                            label = YuyuStrings.t("Deny"),
                            description = null,
                            role = PermissionActionRole.Destructive,
                            onClick = { onAnswer("reject_once", emptyMap()) },
                        )
                    }
                } else {
                    AdaptiveRequestActionBar(
                        compact = compact,
                        secondaryText = YuyuStrings.t("Reject"),
                        secondaryStyle = YuyuButtonStyle.Danger,
                        secondaryIcon = YuyuIcon.Close,
                        onSecondaryClick = { onAnswer("reject_once", emptyMap()) },
                        primaryText = YuyuStrings.t("Allow"),
                        primaryStyle = YuyuButtonStyle.Primary,
                        primaryIcon = YuyuIcon.Check,
                        onPrimaryClick = { onAllow("allow_once", emptyMap()) },
                    )
                }
            } else {
                // Render every protocol-provided permission option as a full-width multi-line button
                // so narrow phone screens never clip scope labels or descriptions.
                val listModifier = if (orderedOptions.size > 4) {
                    Modifier
                        .fillMaxWidth()
                        .heightIn(max = if (compact) 220.dp else 280.dp)
                        .verticalScroll(rememberScrollState())
                } else {
                    Modifier.fillMaxWidth()
                }
                Column(
                    modifier = listModifier,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    orderedOptions.forEach { ordered ->
                        val opt = ordered.option
                        val optLabel = localizedPermissionOptionLabel(opt)
                        val optIcon = when (opt.id) {
                            KETTU_ALLOW_BOT_MCP_OPTION_ID -> YuyuIcon.Bot
                            KETTU_ALLOW_SESSION_OPTION_ID -> YuyuIcon.ShieldCheck
                            else -> null
                        }
                        PermissionActionCardButton(
                            label = optLabel,
                            description = opt.shownDescription?.let(::visibleRequestText),
                            role = ordered.role,
                            iconOverride = optIcon,
                            onClick = {
                                val answer = if (opt.kind.allows) onAllow else onAnswer
                                answer(opt.kind.rawValue, mapOf("optionId" to opt.id))
                            },
                        )
                    }
                }
                if (!compact) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.End)
                            .heightIn(min = 36.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { note.noteMode = true }
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Edit, size = 13.dp, tint = colors.ink3)
                        Text(
                            text = YuyuStrings.t("Reject with note…"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 2. Questions：多步问答（header 分页、单/多选、自由输入 allowsText、密文 secret）
// ----------------------------------------------------------------------------

/**
 * Builds the question answers to submit, omitting skipped questions and normalizing blank text
 * to null so the payload matches host validation rules.
 */
internal fun buildQuestionAnswers(
    questions: List<PendingQuestion>,
    selected: Map<Int, Set<Int>>,
    texts: Map<Int, String>,
): List<QuestionAnswer> = questions.indices.mapNotNull { i ->
    val question = questions[i]
    val typed = texts[i]?.trim()?.takeIf { it.isNotEmpty() }
    val rawPicked = selected[i].orEmpty().filter { it in question.options.indices }.sorted()
    val picked = if (!question.multiSelect && typed != null) emptyList() else rawPicked
    if (picked.isEmpty() && typed == null) {
        null
    } else {
        QuestionAnswer(question = i, choices = picked, text = typed)
    }
}

@Composable
internal fun QuestionsRequestBody(
    request: ThreadRequest.Questions,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val questions = request.questions
    if (questions.isEmpty()) return

    var stepIndex by remember(request.id) { mutableIntStateOf(0) }
    val selectedMap = remember(request.id) { mutableStateMapOf<Int, Set<Int>>() }
    val textMap = remember(request.id) { mutableStateMapOf<Int, String>() }
    var writingCustom by remember(request.id, stepIndex) { mutableStateOf(false) }
    var showSecret by remember(request.id, stepIndex) { mutableStateOf(false) }

    val safeStep = stepIndex.coerceIn(0, questions.lastIndex)
    val q = questions[safeStep]
    val isLast = safeStep == questions.lastIndex

    fun isStepAnswered(idx: Int): Boolean {
        val picked = selectedMap[idx].orEmpty()
        val typed = textMap[idx].orEmpty().trim()
        return picked.isNotEmpty() || typed.isNotEmpty()
    }

    val answeredCount = questions.indices.count { isStepAnswered(it) }

    fun submitAll() {
        val answers = buildQuestionAnswers(questions, selectedMap, textMap)
        onAnswer("questions", mapOf("answers" to answers))
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // 多步 header 分页标签 + 进度小圆点
        if (questions.size > 1) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                questions.forEachIndexed { idx, item ->
                    val active = idx == safeStep
                    val done = isStepAnswered(idx)
                    val chipBg = when {
                        active -> colors.primaryBg
                        done -> colors.successTint
                        else -> colors.subtle
                    }
                    val chipFg = when {
                        active -> colors.primaryInk
                        done -> colors.success
                        else -> colors.ink2
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(chipBg)
                            .clickable { stepIndex = idx }
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (done && !active) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = chipFg)
                        }
                        Text(
                            text = item.header.ifBlank { "${idx + 1}" },
                            style = YuyuType.pill,
                            color = chipFg,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        // Question prompt and selection hint.
        SelectionContainer {
            Text(
                text = q.question,
                style = YuyuType.body.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                softWrap = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Text(
            text = when {
                q.secret -> YuyuStrings.t("Type your answer") + " · " + YuyuStrings.t("Stays hidden as you type")
                q.multiSelect -> YuyuStrings.t("Pick any that apply")
                q.allowsText -> YuyuStrings.t("Pick one, or type your own")
                else -> YuyuStrings.t("Pick one")
            },
            style = YuyuType.facts,
            color = colors.ink3,
        )

        // Secret / free-text input view vs. full-width stacked selectable option cards.
        if (q.secret || writingCustom || q.options.isEmpty()) {
            val currentText = textMap[safeStep].orEmpty()
            RequestTextInputBox(
                value = currentText,
                onValueChange = {
                    textMap[safeStep] = it
                    if (!q.multiSelect && it.isNotBlank()) selectedMap.remove(safeStep)
                },
                placeholder = YuyuStrings.t("Your answer"),
                singleLine = q.secret,
                secret = q.secret,
                revealSecret = showSecret,
                trailing = if (q.secret) {
                    {
                        YuyuIconView(
                            icon = if (showSecret) YuyuIcon.EyeOff else YuyuIcon.Eye,
                            size = 18.dp,
                            tint = colors.ink3,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable { showSecret = !showSecret }
                                .padding(4.dp),
                        )
                    }
                } else {
                    null
                },
            )
            if (writingCustom && q.options.isNotEmpty() && !q.secret) {
                Row(
                    modifier = Modifier
                        .heightIn(min = 36.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { writingCustom = false }
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.ChevronLeft, size = 13.dp, tint = colors.control)
                    Text(YuyuStrings.t("Back to options"), style = YuyuType.facts, color = colors.control)
                }
            }
        } else {
            val currentSet = selectedMap[safeStep].orEmpty()
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = if (compact) 260.dp else 340.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                q.options.forEachIndexed { optIdx, choice ->
                    val isSelected = optIdx in currentSet
                    val (cleanLabel, recommended) = splitRecommendedOptionLabel(choice.label)
                    SelectableOptionCard(
                        title = cleanLabel,
                        description = choice.description,
                        selected = isSelected,
                        multiSelect = q.multiSelect,
                        recommended = recommended,
                        onClick = {
                            val next = if (q.multiSelect) {
                                if (isSelected) currentSet - optIdx else currentSet + optIdx
                            } else {
                                setOf(optIdx)
                            }
                            selectedMap[safeStep] = next
                            if (!q.multiSelect) textMap.remove(safeStep)
                        },
                    )
                }

                // Custom free-text option card ("Something else…").
                if (q.allowsText) {
                    val typed = textMap[safeStep].orEmpty()
                    val hasTyped = typed.isNotBlank()
                    val shape = RoundedCornerShape(12.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .clip(shape)
                            .background(if (hasTyped) colors.controlTint else colors.card)
                            .border(
                                width = if (hasTyped) 1.25.dp else 0.75.dp,
                                color = if (hasTyped) colors.control else colors.line,
                                shape = shape,
                            )
                            .clickable { writingCustom = true }
                            .padding(horizontal = 12.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.Edit,
                            size = 16.dp,
                            tint = if (hasTyped) colors.primaryInk else colors.ink3,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                        Text(
                            text = typed.ifBlank { YuyuStrings.t("Something else…") },
                            style = YuyuType.body.copy(
                                fontSize = 15.sp,
                                fontWeight = if (hasTyped) FontWeight.Medium else FontWeight.Normal,
                            ),
                            color = if (hasTyped) colors.ink else colors.faint,
                            softWrap = true,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        // Bottom step navigation and submit bar.
        val primaryLabel = when {
            !isLast -> YuyuStrings.t("Next")
            questions.size == 1 -> YuyuStrings.t("Submit")
            answeredCount > 0 -> YuyuStrings.tf("Submit %d answers", answeredCount)
            else -> YuyuStrings.t("Submit")
        }
        AdaptiveRequestActionBar(
            compact = compact,
            secondaryText = if (safeStep > 0) YuyuStrings.t("Back") else YuyuStrings.t("Skip"),
            secondaryIcon = if (safeStep > 0) YuyuIcon.ArrowLeft else null,
            onSecondaryClick = {
                if (safeStep > 0) {
                    stepIndex = (safeStep - 1).coerceAtLeast(0)
                } else {
                    selectedMap.remove(safeStep)
                    textMap.remove(safeStep)
                    if (isLast) submitAll() else stepIndex = safeStep + 1
                }
            },
            primaryText = primaryLabel,
            primaryIcon = if (isLast) YuyuIcon.Check else YuyuIcon.ArrowRight,
            primaryEnabled = !isLast || answeredCount > 0,
            onPrimaryClick = { if (isLast) submitAll() else stepIndex = safeStep + 1 },
        )
    }
}

// ----------------------------------------------------------------------------
// 3. PlanApproval：Plan Markdown 展示 + Plan/Changes 差异切换 + 批准/附言反馈
// ----------------------------------------------------------------------------

@Composable
private fun PlanApprovalRequestBody(
    request: ThreadRequest.PlanApproval,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    onOpenSession: (() -> Unit)?,
    note: RequestNote,
) {
    val colors = Palette.colors
    val plan = request.plan
    val options = request.permission.options
    val hasDiff = !plan.previous.isNullOrBlank()
    var tab by remember(request.id) { mutableStateOf("plan") }

    val buildModes = remember(options) { options.filter { it.kind.allows } }
    val noteOpt = remember(options) {
        options.firstOrNull { it.note == true } ?: options.firstOrNull { !it.kind.allows }
    }
    var selectedModeId by remember(request.id) {
        mutableStateOf(
            buildModes.firstOrNull { it.preferred == true }?.id
                ?: buildModes.firstOrNull()?.id
                ?: "",
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (hasDiff) {
            YuyuSegmentedControl(
                options = listOf(
                    "plan" to YuyuStrings.t("Plan"),
                    "changes" to YuyuStrings.t("Changes"),
                ),
                selected = tab,
                onSelect = { tab = it },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // Plan markdown or diff preview box.
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = if (compact) 160.dp else 240.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(colors.planPaper)
                .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
        ) {
            if (tab == "changes" && hasDiff) {
                val lines = remember(plan.previous, plan.markdown) {
                    PlanDiff.lines(plan.previous.orEmpty(), plan.markdown)
                }
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        lines.forEach { item ->
                            when (item) {
                                is PlanLine.Same -> {
                                    Text(
                                        text = YuyuStrings.tf("%lld lines unchanged", item.count),
                                        style = YuyuType.facts,
                                        color = colors.faint,
                                    )
                                }
                                is PlanLine.Removed -> {
                                    Text(
                                        text = "− ${item.text}",
                                        style = YuyuType.facts,
                                        color = colors.removed,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(colors.diffDel)
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                is PlanLine.Added -> {
                                    Text(
                                        text = "+ ${item.text}",
                                        style = YuyuType.facts,
                                        color = colors.added,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(colors.diffAdd)
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                YuyuMarkdown(markdown = plan.markdown)
            }
        }

        if (note.noteMode) {
            RequestTextInputBox(
                value = note.text,
                onValueChange = { note.text = it },
                placeholder = YuyuStrings.t("What should change?"),
                singleLine = false,
            )
            AdaptiveRequestActionBar(
                compact = compact,
                secondaryText = YuyuStrings.t("Back"),
                onSecondaryClick = { note.noteMode = false },
                primaryText = YuyuStrings.t("Send feedback"),
                primaryStyle = YuyuButtonStyle.Primary,
                primaryIcon = YuyuIcon.Send,
                primaryEnabled = note.text.isNotBlank(),
                onPrimaryClick = {
                    val payload = buildMap<String, Any?> {
                        if (noteOpt != null) put("optionId", noteOpt.id)
                        put("note", note.text.trim())
                    }
                    onAnswer(noteOpt?.kind?.rawValue ?: "reject_once", payload)
                },
            )
        } else {
            // Render multiple plan execution/approval modes as full-width stacked selectable cards
            // instead of a cramped horizontal segmented bar so every mode title and description is readable.
            if (buildModes.size > 1) {
                val modesModifier = if (buildModes.size > 3 || compact) {
                    Modifier
                        .fillMaxWidth()
                        .heightIn(max = if (compact) 180.dp else 240.dp)
                        .verticalScroll(rememberScrollState())
                } else {
                    Modifier.fillMaxWidth()
                }
                Column(
                    modifier = modesModifier,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    buildModes.forEach { mode ->
                        val (cleanLabel, labelRecommended) = splitRecommendedOptionLabel(mode.wordedName ?: mode.name)
                        SelectableOptionCard(
                            title = visibleRequestSingleLine(cleanLabel),
                            description = mode.shownDescription?.let(::visibleRequestText),
                            selected = mode.id == selectedModeId,
                            multiSelect = false,
                            recommended = labelRecommended || mode.preferred == true,
                            onClick = { selectedModeId = mode.id },
                        )
                    }
                }
            }

            val activeMode = buildModes.firstOrNull { it.id == selectedModeId } ?: buildModes.firstOrNull()
            val approveLabel = if (compact) YuyuStrings.t("Approve") else YuyuStrings.t("Start building")
            val onApprove = {
                val payload = if (activeMode != null) mapOf("optionId" to activeMode.id) else emptyMap()
                onAnswer(activeMode?.kind?.rawValue ?: "allow_once", payload)
            }
            if (compact && onOpenSession != null) {
                AdaptiveRequestActionBar(
                    compact = true,
                    secondaryText = YuyuStrings.t("View plan"),
                    secondaryIcon = YuyuIcon.Plan,
                    onSecondaryClick = onOpenSession,
                    primaryText = approveLabel,
                    primaryIcon = YuyuIcon.Check,
                    onPrimaryClick = onApprove,
                )
            } else if (noteOpt != null) {
                AdaptiveRequestActionBar(
                    compact = compact,
                    secondaryText = YuyuStrings.t("Keep planning…"),
                    secondaryIcon = YuyuIcon.Edit,
                    onSecondaryClick = { note.noteMode = true },
                    primaryText = approveLabel,
                    primaryIcon = YuyuIcon.Check,
                    onPrimaryClick = onApprove,
                )
            } else {
                YuyuButton(
                    text = approveLabel,
                    onClick = onApprove,
                    style = YuyuButtonStyle.Primary,
                    icon = YuyuIcon.Check,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp),
                )
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 4. Elicitation：MCP 服务器动态表单 / URL 授权请求
// ----------------------------------------------------------------------------

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ElicitationRequestBody(
    request: ThreadRequest.Elicitation,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors

    when (val elicitation = request.elicitation) {
        is PendingElicitation.Form -> {
            val textValues = remember(request.id) {
                mutableStateMapOf<String, String>().apply {
                    elicitation.fields.forEach { f ->
                        when (val k = f.kind) {
                            is FormField.Kind.Text -> k.default?.let { put(f.key, it) }
                            is FormField.Kind.Number -> k.default?.let {
                                put(f.key, if (k.integer) it.toLong().toString() else it.toString())
                            }
                            is FormField.Kind.Choice -> k.default?.let { put(f.key, it) }
                            else -> Unit
                        }
                    }
                }
            }
            val boolValues = remember(request.id) {
                mutableStateMapOf<String, Boolean>().apply {
                    elicitation.fields.forEach { f ->
                        val k = f.kind as? FormField.Kind.BooleanField
                        if (k != null) put(f.key, k.default ?: false)
                    }
                }
            }
            val multiValues = remember(request.id) {
                mutableStateMapOf<String, Set<String>>().apply {
                    elicitation.fields.forEach { f ->
                        val k = f.kind as? FormField.Kind.Choices
                        if (k != null) put(f.key, k.default?.toSet().orEmpty())
                    }
                }
            }

            // 校验所有必填字段
            val canSubmit = elicitation.fields.all { field ->
                if (!field.required) return@all true
                when (field.kind) {
                    is FormField.Kind.Text -> !textValues[field.key].isNullOrBlank()
                    is FormField.Kind.Number -> textValues[field.key]?.toDoubleOrNull() != null
                    is FormField.Kind.BooleanField -> true
                    is FormField.Kind.Choice -> !textValues[field.key].isNullOrBlank()
                    is FormField.Kind.Choices -> !multiValues[field.key].isNullOrEmpty()
                    is FormField.Kind.Unsupported -> true
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RequestResourceRow(icon = YuyuIcon.Mcp, title = visibleRequestSingleLine(displayElicitationServer(elicitation.server)))
                if (elicitation.message.isNotBlank()) {
                    Text(elicitation.message, style = YuyuType.facts, color = colors.ink2)
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = if (compact) 200.dp else 280.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    elicitation.fields.forEach { field ->
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = field.title,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                if (field.required) {
                                    Text(" *", style = YuyuType.facts, color = colors.dangerStrong)
                                }
                            }
                            if (!field.description.isNullOrBlank()) {
                                Text(field.description!!, style = YuyuType.tag, color = colors.ink3)
                            }
                            when (val k = field.kind) {
                                is FormField.Kind.Text -> {
                                    val isSecret = k.format.equals("password", ignoreCase = true)
                                    RequestTextInputBox(
                                        value = textValues[field.key].orEmpty(),
                                        onValueChange = { textValues[field.key] = it },
                                        placeholder = k.format ?: field.title,
                                        singleLine = true,
                                        secret = isSecret,
                                    )
                                }
                                is FormField.Kind.Number -> {
                                    RequestTextInputBox(
                                        value = textValues[field.key].orEmpty(),
                                        onValueChange = { textValues[field.key] = it },
                                        placeholder = buildString {
                                            append(if (k.integer) "Integer" else "Number")
                                            if (k.minimum != null || k.maximum != null) {
                                                append(" (${k.minimum ?: ""}..${k.maximum ?: ""})")
                                            }
                                        },
                                        singleLine = true,
                                        keyboardType = if (k.integer) KeyboardType.Number else KeyboardType.Decimal,
                                    )
                                }
                                is FormField.Kind.BooleanField -> {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = if (boolValues[field.key] == true) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                        )
                                        YuyuSwitch(
                                            checked = boolValues[field.key] == true,
                                            onCheckedChange = { boolValues[field.key] = it },
                                            label = field.title,
                                        )
                                    }
                                }
                                is FormField.Kind.Choice -> {
                                    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                                        val stackChoices = shouldStackSegmentedChoices(
                                            labels = k.choices.map { it.label },
                                            availableWidthDp = maxWidth.value,
                                        )
                                        if (stackChoices) {
                                            Column(
                                                modifier = Modifier.fillMaxWidth(),
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                k.choices.forEach { ch ->
                                                    SelectableOptionCard(
                                                        title = ch.label,
                                                        description = null,
                                                        selected = textValues[field.key] == ch.value,
                                                        multiSelect = false,
                                                        recommended = false,
                                                        onClick = { textValues[field.key] = ch.value },
                                                    )
                                                }
                                            }
                                        } else {
                                            FlowRow(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                k.choices.forEach { ch ->
                                                    val sel = textValues[field.key] == ch.value
                                                    SelectableFormChip(
                                                        label = ch.label,
                                                        selected = sel,
                                                        onClick = { textValues[field.key] = ch.value },
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                is FormField.Kind.Choices -> {
                                    val cur = multiValues[field.key].orEmpty()
                                    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                                        val stackChoices = shouldStackSegmentedChoices(
                                            labels = k.choices.map { it.label },
                                            availableWidthDp = maxWidth.value,
                                        )
                                        if (stackChoices) {
                                            Column(
                                                modifier = Modifier.fillMaxWidth(),
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                k.choices.forEach { ch ->
                                                    val sel = ch.value in cur
                                                    SelectableOptionCard(
                                                        title = ch.label,
                                                        description = null,
                                                        selected = sel,
                                                        multiSelect = true,
                                                        recommended = false,
                                                        onClick = {
                                                            multiValues[field.key] = if (sel) cur - ch.value else cur + ch.value
                                                        },
                                                    )
                                                }
                                            }
                                        } else {
                                            FlowRow(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                k.choices.forEach { ch ->
                                                    val sel = ch.value in cur
                                                    SelectableFormChip(
                                                        label = ch.label,
                                                        selected = sel,
                                                        onClick = {
                                                            multiValues[field.key] = if (sel) cur - ch.value else cur + ch.value
                                                        },
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                is FormField.Kind.Unsupported -> {
                                    Text(
                                        text = YuyuStrings.tf("Unsupported field type: %@", k.type),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }

                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        onClick = { onAnswer("reject_once", emptyMap()) },
                        style = YuyuButtonStyle.Subtle,
                        modifier = Modifier.weight(1f),
                        compact = compact,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Submit"),
                        onClick = {
                            val assembled = linkedMapOf<String, FormValue>()
                            elicitation.fields.forEach { field ->
                                when (field.kind) {
                                    is FormField.Kind.Text -> {
                                        val v = textValues[field.key]?.takeIf { it.isNotEmpty() }
                                        if (v != null) assembled[field.key] = FormValue.Text(v)
                                    }
                                    is FormField.Kind.Number -> {
                                        val v = textValues[field.key]?.toDoubleOrNull()
                                        if (v != null) assembled[field.key] = FormValue.Number(v)
                                    }
                                    is FormField.Kind.BooleanField -> {
                                        assembled[field.key] = FormValue.Bool(boolValues[field.key] == true)
                                    }
                                    is FormField.Kind.Choice -> {
                                        val v = textValues[field.key]?.takeIf { it.isNotEmpty() }
                                        if (v != null) assembled[field.key] = FormValue.Text(v)
                                    }
                                    is FormField.Kind.Choices -> {
                                        val list = multiValues[field.key].orEmpty().toList()
                                        if (list.isNotEmpty()) assembled[field.key] = FormValue.ListValue(list)
                                    }
                                    is FormField.Kind.Unsupported -> Unit
                                }
                            }
                            onAnswer("allow_once", mapOf("values" to assembled))
                        },
                        style = YuyuButtonStyle.Primary,
                        icon = YuyuIcon.Check,
                        enabled = canSubmit,
                        modifier = Modifier.weight(1.5f),
                        compact = compact,
                    )
                }
            }
        }
        is PendingElicitation.Url -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RequestResourceRow(icon = YuyuIcon.Globe, title = visibleRequestSingleLine(displayElicitationServer(elicitation.server)), subtitle = YuyuStrings.t("Browser sign-in"))
                if (elicitation.message.isNotBlank()) {
                    Text(elicitation.message, style = YuyuType.facts, color = colors.ink2)
                }
                RequestCodePreviewBox(text = elicitation.url, maxLines = 3)
                SelectionContainer {
                    Text(
                        text = YuyuStrings.t("Only open links from MCP servers you trust."),
                        style = YuyuType.tag,
                        color = colors.warning,
                    )
                }
                AnswerRow {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        onClick = { onAnswer("reject_once", emptyMap()) },
                        style = YuyuButtonStyle.Subtle,
                        modifier = Modifier.weight(1f),
                        compact = compact,
                    )
                    val allowOpt = request.permission.options.firstOrNull { it.kind.allows }
                    val urlFolds = LocalRequestFolds.current
                    val urlFolded = urlFolds?.any == true
                    YuyuButton(
                        text = if (urlFolded) YuyuStrings.t("Show all") else YuyuStrings.t("Open in browser"),
                        onClick = onClick@{
                            if (urlFolds?.interceptAllow(true) == true) return@onClick
                            if (allowOpt == null || !allowExternalUrl(elicitation.url)) return@onClick
                            onAnswer(
                                allowOpt.kind.rawValue,
                                mapOf("optionId" to allowOpt.id, "openUrl" to elicitation.url),
                            )
                        },
                        enabled = urlFolded || allowOpt != null,
                        style = YuyuButtonStyle.Primary,
                        icon = if (urlFolded) YuyuIcon.ChevronDown else YuyuIcon.External,
                        modifier = Modifier.weight(1.5f),
                        compact = compact,
                    )
                }
            }
        }
        PendingElicitation.Other -> {
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("reject_once", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = YuyuStrings.t("Allow"),
                    onClick = { onAnswer("allow_once", emptyMap()) },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.weight(1.4f),
                    compact = compact,
                )
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 5. DeviceAccess：请求控制移动设备
// ----------------------------------------------------------------------------

@Composable
private fun DeviceAccessRequestBody(
    request: ThreadRequest.DeviceAccess,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestResourceRow(
            icon = YuyuIcon.Phone,
            title = request.entry.deviceName,
            subtitle = YuyuStrings.t("Screen & input"),
        )
        ThreeChoiceActionBar(
            compact = compact,
            primaryLabel = YuyuStrings.t("This session"),
            primaryDecision = "session",
            secondaryLabel = YuyuStrings.t("Always"),
            secondaryDecision = "always",
            declineLabel = YuyuStrings.t("Deny"),
            declineDecision = "deny",
            onAnswer = onAnswer,
        )
    }
}

// ----------------------------------------------------------------------------
// 6. ProjectMcp：启用项目目录声明的 MCP 服务器
// ----------------------------------------------------------------------------

@Composable
private fun ProjectMcpRequestBody(
    request: ThreadRequest.ProjectMcp,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    sessionAgentName: String? = null,
) {
    val colors = Palette.colors
    val entry = request.entry
    val presentation = remember(entry, sessionAgentName) {
        buildProjectMcpPresentation(entry, sessionAgentName)
    }
    val files = entry.files.orEmpty()
    val selfRun = entry.selfRun.orEmpty()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!presentation.explanation.isNullOrBlank()) {
            Text(
                text = presentation.explanation,
                style = YuyuType.facts,
                color = colors.ink2,
                softWrap = true,
            )
        }
        if (presentation.mode == ProjectMcpMode.PROJECT_CONFIG && files.isNotEmpty()) {
            Text(
                text = YuyuStrings.tf("From %@", visibleRequestText(files.joinToString(", "))),
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }
        if (!presentation.loadsHeading.isNullOrBlank()) {
            Text(
                text = presentation.loadsHeading,
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink3,
            )
        }
        if (presentation.rows.isNotEmpty()) {
            RequestKeyValueList(
                rows = presentation.rows,
                maxVisible = if (compact) 3 else 6,
            )
        }
        if (selfRun.isNotEmpty()) {
            Text(
                text = YuyuStrings.tf(
                    "Run directly by the agent: %@",
                    visibleRequestText(selfRun.joinToString(", ")),
                ),
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }
        if (presentation.secondaryLabel != null) {
            ThreeChoiceActionBar(
                compact = compact,
                primaryLabel = presentation.primaryLabel,
                primaryDecision = "use",
                secondaryLabel = presentation.secondaryLabel,
                secondaryDecision = "all",
                declineLabel = presentation.declineLabel,
                declineDecision = "skip",
                onAnswer = onAnswer,
            )
        } else {
            val showingAll = LocalRequestFolds.current?.any == true
            AnswerRow {
                YuyuButton(
                    text = presentation.declineLabel,
                    onClick = { onAnswer("skip", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = if (showingAll) YuyuStrings.t("Show all") else presentation.primaryLabel,
                    onClick = { onAnswer("use", emptyMap()) },
                    style = YuyuButtonStyle.Primary,
                    icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Check,
                    modifier = Modifier.mainAnswer().weight(1.3f),
                    compact = compact,
                )
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 7. HostAccess：Site / App / ComputerSetup
// ----------------------------------------------------------------------------

@Composable
private fun HostAccessRequestBody(
    request: ThreadRequest.HostAccess,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    when (val subj = request.entry.subject) {
        is HostRequestEntry.Subject.Site -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RequestResourceRow(icon = YuyuIcon.Globe, title = subj.origin, mono = true)
                ThreeChoiceActionBar(
                    compact = compact,
                    primaryLabel = YuyuStrings.t("This session"),
                    primaryDecision = "session",
                    secondaryLabel = YuyuStrings.t("This project"),
                    secondaryDecision = "project",
                    declineLabel = YuyuStrings.t("Deny"),
                    declineDecision = "deny",
                    onAnswer = onAnswer,
                )
            }
        }
        is HostRequestEntry.Subject.App -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RequestResourceRow(icon = YuyuIcon.Browser, title = subj.name)
                ThreeChoiceActionBar(
                    compact = compact,
                    primaryLabel = YuyuStrings.t("This session"),
                    primaryDecision = "session",
                    secondaryLabel = YuyuStrings.t("Always"),
                    secondaryDecision = "always",
                    declineLabel = YuyuStrings.t("Deny"),
                    declineDecision = "deny",
                    onAnswer = onAnswer,
                )
            }
        }
        HostRequestEntry.Subject.ComputerSetup -> {
            val steps = request.entry.steps
            val doneSet = request.entry.done.toSet()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = YuyuStrings.t("Complete these permissions on your computer to let the agent control desktop apps."),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
                if (steps.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        steps.forEach { step ->
                            val isDone = step in doneSet
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(
                                    icon = if (isDone) YuyuIcon.CheckCircle else YuyuIcon.Circle,
                                    size = 16.dp,
                                    tint = if (isDone) colors.ok else colors.faint,
                                )
                                Text(
                                    text = setupStepLabel(step),
                                    style = YuyuType.facts.copy(
                                        fontWeight = if (isDone) FontWeight.Normal else FontWeight.Medium,
                                    ),
                                    color = if (isDone) colors.ink3 else colors.ink,
                                )
                            }
                        }
                    }
                }
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("decline", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Close,
                    modifier = Modifier.fillMaxWidth(),
                    compact = compact,
                )
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 8. MemoryProposal：写入/更新/遗忘全局记忆
// ----------------------------------------------------------------------------

@Composable
private fun MemoryProposalRequestBody(
    request: ThreadRequest.MemoryProposal,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    val title = entry.draft?.title ?: entry.title
    val body = entry.draft?.body

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val scopeBadge = if (entry.layer == MemoryWriteEntry.Layer.BOT) {
            YuyuStrings.t("Bot memory · proposed from an outside chat")
        } else {
            YuyuStrings.t("Global memory always asks")
        }
        YuyuTag(
            text = scopeBadge,
            color = colors.ink2,
            background = colors.subtle,
        )
        RequestResourceRow(icon = YuyuIcon.Brain, title = visibleRequestText(title))
        if (!entry.draft?.description.isNullOrBlank()) {
            ExpandableRequestText(
                text = entry.draft!!.description,
                maxLines = if (compact) 3 else 5,
                style = YuyuType.facts,
                color = colors.ink2,
                countInFolds = true,
            )
        }
        if (!body.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(10.dp),
            ) {
                ExpandableRequestText(
                    text = body,
                    maxLines = if (compact) 4 else 8,
                    style = YuyuType.facts,
                    color = colors.ink,
                    countInFolds = true,
                )
            }
        }
        val showingAll = LocalRequestFolds.current?.any == true
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Skip"),
                onClick = { onAnswer("skip", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = if (showingAll) {
                    YuyuStrings.t("Show all")
                } else {
                    when (entry.action) {
                        MemoryWriteEntry.Action.FORGET -> YuyuStrings.t("Forget")
                        MemoryWriteEntry.Action.UPDATE -> YuyuStrings.t("Update")
                        MemoryWriteEntry.Action.REMEMBER -> YuyuStrings.t("Remember")
                    }
                },
                onClick = { onAnswer("remember", emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Check,
                modifier = Modifier.weight(1.5f),
                compact = compact,
            )
        }
    }
}

// ----------------------------------------------------------------------------
// 9. ControlStep：请人类接管完成的步骤
// ----------------------------------------------------------------------------

@Composable
private fun ControlStepRequestBody(
    request: ThreadRequest.ControlStep,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val entry = request.entry
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!entry.target.isNullOrBlank()) {
            RequestResourceRow(
                icon = controlSurfaceIcon(entry.surface),
                title = entry.target!!,
                subtitle = controlStepLabel(entry.step),
            )
        }
        if (entry.reason.isNotBlank()) {
            RequestReasonQuote(entry.reason)
        }
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Skip"),
                onClick = { onAnswer("skipped", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = YuyuStrings.t("Done"),
                onClick = { onAnswer("done", emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = YuyuIcon.Check,
                modifier = Modifier.weight(1.5f),
                compact = compact,
            )
        }
    }
}

// ----------------------------------------------------------------------------
// 10. ProjectHooks：允许项目 Hooks
// ----------------------------------------------------------------------------

@Composable
private fun ProjectHooksRequestBody(
    request: ThreadRequest.ProjectHooks,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestKeyValueList(
            rows = request.entry.hooks.map { it.event to it.target },
            maxVisible = if (compact) 3 else 6,
        )
        ThreeChoiceActionBar(
            compact = compact,
            primaryLabel = YuyuStrings.t("Use"),
            primaryDecision = "use",
            secondaryLabel = YuyuStrings.t("Allow all"),
            secondaryDecision = "all",
            declineLabel = YuyuStrings.t("Skip"),
            declineDecision = "skip",
            onAnswer = onAnswer,
        )
    }
}

// ----------------------------------------------------------------------------
// 11. ProblemReport: confirm sending / saving locally / editing / declining a drafted report
// ----------------------------------------------------------------------------

@Composable
private fun ProblemReportRequestBody(
    request: ThreadRequest.ProblemReport,
    compact: Boolean,
    saveOnly: Boolean,
    busy: String?,
    onSend: () -> Unit,
    onSave: () -> Unit,
    onEdit: () -> Unit,
    onDecline: () -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    val isBusy = busy != null
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestResourceRow(icon = YuyuIcon.Bug, title = entry.title)
        if (entry.details.isNotBlank()) {
            Text(
                text = entry.details,
                style = YuyuType.facts,
                color = colors.ink2,
                maxLines = if (compact) 3 else 5,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (!entry.error.isNullOrBlank()) {
            RequestCodePreviewBox(text = entry.error!!, maxLines = 3, countInFolds = false)
        }
        if (!compact) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Sent with it"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink3,
                )
                ProblemReportAttachmentLine(YuyuIcon.Info, YuyuStrings.t("Kettu's version and your system"))
                ProblemReportAttachmentLine(YuyuIcon.Doc, YuyuStrings.t("Logs and steps of the last hour"))
                ProblemReportAttachmentLine(YuyuIcon.Chat, YuyuStrings.t("This session and agent"))
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            YuyuButton(
                text = when {
                    saveOnly && busy == "save" -> YuyuStrings.t("Saving…")
                    !saveOnly && busy == "send" -> YuyuStrings.t("Sending…")
                    saveOnly -> YuyuStrings.t("Save locally")
                    else -> YuyuStrings.t("Send to Kettu")
                },
                onClick = { if (saveOnly) onSave() else onSend() },
                style = YuyuButtonStyle.Primary,
                icon = if (saveOnly) YuyuIcon.Download else YuyuIcon.ArrowUp,
                enabled = !isBusy,
                compact = compact,
                modifier = Modifier.fillMaxWidth(),
            )
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Don't send"),
                    onClick = onDecline,
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Close,
                    enabled = !isBusy,
                    compact = compact,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Edit…"),
                    onClick = onEdit,
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Edit,
                    enabled = !isBusy,
                    compact = compact,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun ProblemReportAttachmentLine(
    icon: YuyuIcon,
    text: String,
) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        YuyuIconView(icon = icon, size = 13.dp, tint = colors.ink3)
        Text(
            text = text,
            style = YuyuType.facts,
            color = colors.ink,
        )
    }
}

// ----------------------------------------------------------------------------
// 12. MarketPublish：Marketplace 发布/下架（可见性选择 + 发布说明）
// ----------------------------------------------------------------------------

internal val MarketPublishEntry.Item.visibleName: String
    get() = visibleRequestSingleLine(name)

@Composable
private fun MarketPublishRequestBody(
    request: ThreadRequest.MarketPublish,
    compact: Boolean,
    canPublish: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    var visibility by remember(request.id) { mutableStateOf(entry.visibility) }
    var notes by remember(request.id) { mutableStateOf(entry.notes.orEmpty()) }
    val isUnlist = entry.action == MarketPublishEntry.Action.UNLIST
    val isDelete = entry.action == MarketPublishEntry.Action.DELETE
    val isManaging = isUnlist || isDelete
    val needsHandle = !isManaging && entry.suggestedPublisher != null
    var handle by remember(request.id, canPublish) { mutableStateOf("") }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestResourceRow(
            icon = YuyuIcon.Marketplace,
            title = entry.item.visibleName,
            subtitle = buildString {
                append(entry.item.kind)
                if (!entry.version.isNullOrBlank()) append(" · v${entry.version}")
            },
        )
        if (entry.item.description.isNotBlank()) {
            Text(entry.item.description, style = YuyuType.facts, color = colors.ink2, maxLines = 3)
        }
        if (!isManaging && canPublish) {
            if (needsHandle) {
                RequestTextInputBox(
                    value = handle,
                    onValueChange = { handle = it.lowercase() },
                    placeholder = YuyuStrings.t("Your publisher handle"),
                    singleLine = true,
                )
                PublisherHandleProblem(handle)
            }
            if (entry.isNewListing) YuyuSegmentedControl(
                options = listOf(
                    MarketPublishEntry.Visibility.EVERYONE to YuyuStrings.t("Public"),
                    MarketPublishEntry.Visibility.ONLY_ME to YuyuStrings.t("Only you"),
                ),
                selected = visibility,
                onSelect = { visibility = it },
                modifier = Modifier.fillMaxWidth(),
            )
            if (!compact) {
                RequestTextInputBox(
                    value = notes,
                    onValueChange = { notes = it },
                    placeholder = YuyuStrings.t("Release notes (optional)"),
                    singleLine = false,
                )
            }
        }
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Not now"),
                onClick = { onAnswer("later", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            if (canPublish) YuyuButton(
                enabled = !needsHandle || validPublisherHandle(handle),
                text = when {
                    isDelete -> YuyuStrings.t("Delete")
                    isUnlist -> YuyuStrings.t("Unlist")
                    else -> YuyuStrings.t("Publish")
                },
                onClick = {
                    val payload = buildMap<String, Any?> {
                        if (!isManaging) {
                            if (entry.isNewListing) put("visibility", visibility)
                            if (notes.isNotBlank()) put("notes", notes.trim())
                            if (needsHandle) put("handle", handle.trim())
                        }
                    }
                    onAnswer("confirm", payload)
                },
                style = if (isManaging) YuyuButtonStyle.Danger else YuyuButtonStyle.Primary,
                icon = if (isDelete) YuyuIcon.Trash else if (isUnlist) YuyuIcon.Close else YuyuIcon.Check,
                modifier = Modifier.weight(1.5f),
                compact = compact,
            )
        }
    }
}

// ----------------------------------------------------------------------------
// 13. SettingsChange：逐条渲染设置旧值 → 新值变更清单
// ----------------------------------------------------------------------------

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SettingsChangeRequestBody(
    request: ThreadRequest.SettingsChange,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(colors.subtle)
                .padding(horizontal = 12.dp, vertical = 4.dp),
        ) {
            request.entry.items.forEachIndexed { idx, item ->
                if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                Column(
                    modifier = Modifier.padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = visibleRequestText(item.name),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        softWrap = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    SelectableAsSent(item.from.text, item.to.text) {
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = visibleRequestText(item.from.text),
                                style = YuyuType.facts.copy(textDecoration = TextDecoration.LineThrough),
                                color = colors.faint,
                                softWrap = true,
                            )
                            YuyuIconView(
                                icon = YuyuIcon.ArrowRight,
                                size = 12.dp,
                                tint = colors.ink3,
                                modifier = Modifier.align(Alignment.CenterVertically),
                            )
                            Text(
                                text = visibleRequestText(item.to.text),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                                softWrap = true,
                            )
                        }
                    }
                    if (!item.warning.isNullOrBlank()) {
                        SelectionContainer {
                            Text(
                                text = item.warning!!,
                                style = YuyuType.tag,
                                color = colors.warning,
                            )
                        }
                    }
                }
            }
        }
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Keep current"),
                onClick = { onAnswer("keep", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = YuyuStrings.t("Apply change"),
                onClick = { onAnswer("change", emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = YuyuIcon.Check,
                modifier = Modifier.weight(1.5f),
                compact = compact,
            )
        }
    }
}

// ----------------------------------------------------------------------------
// 14. SurfaceAccess：终端或浏览器标签页访问授权
// ----------------------------------------------------------------------------

@Composable
private fun SurfaceAccessRequestBody(
    request: ThreadRequest.SurfaceAccess,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    val isTerminal = entry.surface == SurfaceAccessEntry.Surface.TERMINAL
    val isRename = isTerminal && !entry.rename.isNullOrBlank()
    val upload = if (!isTerminal) entry.browserUpload else null
    val isBrowserTarget = !isTerminal && entry.browserTarget == true
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestResourceRow(
            icon = when {
                upload != null -> YuyuIcon.Upload
                isRename -> YuyuIcon.Rename
                isTerminal -> YuyuIcon.Terminal
                else -> YuyuIcon.Browser
            },
            title = when {
                isRename -> "${entry.targetName} → ${entry.rename}"
                upload != null -> entry.targetName.ifBlank { upload.url }
                else -> entry.targetName
            },
            mono = isTerminal || upload != null,
            subtitle = when {
                upload != null -> YuyuStrings.tf(
                    "Uploads %lld local files from this computer to %@",
                    upload.files.size,
                    upload.url,
                )
                isBrowserTarget -> YuyuStrings.t("Opens and controls pages in this browser profile, using its sign-ins")
                isRename -> YuyuStrings.t("Wants to rename your terminal")
                entry.readOnly == true -> YuyuStrings.t("Read only")
                isTerminal && entry.passwords == true -> YuyuStrings.t("Reads its recent output and types commands into it.")
                isTerminal -> YuyuStrings.t("Reads its recent output and types commands into it. Passwords stay yours to type.")
                else -> YuyuStrings.t("Opened by you")
            },
        )
        if (upload != null && upload.files.isNotEmpty()) {
            RequestKeyValueList(
                rows = upload.files.map { file -> file.path to formatByteSize(file.size) },
                maxVisible = if (compact) 3 else 6,
            )
        }
        AnswerRow {
            YuyuButton(
                text = when {
                    isRename -> YuyuStrings.t("Keep the name")
                    else -> YuyuStrings.t("Deny")
                },
                onClick = { onAnswer("deny", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                icon = YuyuIcon.Close,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            val surfaceFolded = LocalRequestFolds.current?.any == true
            YuyuButton(
                text = when {
                    surfaceFolded -> YuyuStrings.t("Show all")
                    upload != null -> YuyuStrings.t("Allow upload")
                    isRename -> YuyuStrings.t("Rename")
                    else -> YuyuStrings.t("Allow")
                },
                onClick = { onAnswer("allow", emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = when {
                    surfaceFolded -> YuyuIcon.ChevronDown
                    upload != null -> YuyuIcon.Upload
                    isRename -> YuyuIcon.Rename
                    else -> YuyuIcon.Check
                },
                modifier = Modifier.weight(1.5f),
                compact = compact,
            )
        }
    }
}

// ----------------------------------------------------------------------------
// 15. WorkflowProposal：推荐 Workflow 卡片（Start / Save / Another / Decline）
// ----------------------------------------------------------------------------

@Composable
private fun WorkflowProposalRequestBody(
    request: ThreadRequest.WorkflowProposal,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val s = request.suggestion
    val isSave = s.purpose == WorkflowSuggestion.Purpose.SAVE
    val localeKey = if (YuyuStrings.isChinese()) "zh-CN" else null
    val (wfName, wfDesc) = s.workflow.text(localeKey)
    val rawTitle = s.title?.takeIf { it.isNotBlank() } ?: wfName
    var titleExpanded by remember(s.id, rawTitle) { mutableStateOf(false) }
    var titleCut by remember(s.id, rawTitle) { mutableStateOf(false) }
    RegisterRequestFold(folded = titleCut && !titleExpanded) { titleExpanded = true }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!isSave) Text(s.startsText, style = YuyuType.facts, color = colors.ink2)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = visibleRequestText(rawTitle),
                style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                color = colors.ink,
                modifier = Modifier.weight(1f),
                maxLines = if (titleExpanded) Int.MAX_VALUE else 1,
                overflow = if (titleExpanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                onTextLayout = { if (!titleExpanded && it.hasVisualOverflow) titleCut = true },
                softWrap = true,
            )
            YuyuTag(text = YuyuStrings.tf("%lld steps", s.workflow.steps.size))
            if (!isSave) {
                s.pace?.let { pace ->
                    YuyuTag(
                        text = paceName(pace),
                        color = colors.info,
                        background = colors.infoTint,
                    )
                }
            }
        }
        val descText = s.task.ifBlank { wfDesc }
        if (descText.isNotBlank()) {
            ExpandableRequestText(
                text = descText,
                maxLines = if (compact) 2 else 4,
                style = YuyuType.facts,
                color = colors.ink2,
                countInFolds = true,
            )
        }
        if (s.workflow.steps.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                s.workflow.steps.forEachIndexed { idx, step ->
                    if (idx > 0) {
                        YuyuIconView(icon = YuyuIcon.ArrowRight, size = 11.dp, tint = colors.faint)
                    }
                    YuyuTag(
                        text = s.workflow.stepName(step.id, localeKey),
                        color = colors.ink2,
                        background = colors.subtle,
                    )
                }
            }
        }
        if (isSave) {
            val showingAll = LocalRequestFolds.current?.any == true
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Don't save"),
                    onClick = { onAnswer(WorkflowSuggestion.Reply.NOT_SAVE.rawValue, emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = if (showingAll) YuyuStrings.t("Show all") else YuyuStrings.t("Save"),
                    onClick = { onAnswer(WorkflowSuggestion.Reply.SAVE.rawValue, emptyMap()) },
                    style = YuyuButtonStyle.Primary,
                    icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Save,
                    modifier = Modifier.weight(1.5f),
                    compact = compact,
                )
            }
        } else {
            ThreeChoiceActionBar(
                compact = compact,
                primaryLabel = YuyuStrings.t("Start"),
                primaryDecision = WorkflowSuggestion.Reply.START.rawValue,
                secondaryLabel = YuyuStrings.t("Another"),
                secondaryDecision = WorkflowSuggestion.Reply.ANOTHER.rawValue,
                declineLabel = YuyuStrings.t("Decline"),
                declineDecision = WorkflowSuggestion.Reply.DECLINE.rawValue,
                onAnswer = onAnswer,
            )
        }
    }
}

// ============================================================================
// 对话流历史/活跃请求状态卡片（供 SessionTimelineItems 复用）
// ============================================================================

/**
 * 渲染任意一种请求在对话流中的只读历史卡片或待办高亮提示卡。
 */
@Composable
fun ThreadRequestHistoryCard(
    icon: YuyuIcon,
    title: String,
    detail: String?,
    statusLabel: String,
    statusTone: RequestStatusTone,
    deviceName: String? = null,
    waiting: Boolean = false,
    onFocusDock: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val statusColor = when (statusTone) {
        RequestStatusTone.Waiting -> colors.att
        RequestStatusTone.Allowed -> colors.success
        RequestStatusTone.Declined -> colors.ink3
        RequestStatusTone.Failed -> colors.dangerStrong
    }
    val statusBg = when (statusTone) {
        RequestStatusTone.Waiting -> colors.attTint
        RequestStatusTone.Allowed -> colors.successTint
        RequestStatusTone.Declined -> colors.subtle
        RequestStatusTone.Failed -> colors.dangerTint
    }

    YuyuCard(
        modifier = modifier
            .fillMaxWidth()
            .then(if (waiting && onFocusDock != null) Modifier.clickable(onClick = onFocusDock) else Modifier),
        backgroundColor = if (waiting) colors.attTint.copy(alpha = 0.45f) else colors.card,
        borderColor = if (waiting) colors.attDot.copy(alpha = 0.4f) else colors.line,
        cornerRadius = 13.dp,
        padding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (waiting) {
                AttentionDot(size = 7.dp)
            } else {
                YuyuIconView(icon = icon, size = 16.dp, tint = colors.ink2)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!detail.isNullOrBlank()) {
                    Text(
                        text = detail,
                        style = YuyuType.facts,
                        color = colors.ink2,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            YuyuTag(text = statusLabel, color = statusColor, background = statusBg)
        }
        if (!deviceName.isNullOrBlank()) {
            Spacer(Modifier.height(4.dp))
            Text(
                text = YuyuStrings.tf("Answered on %@", deviceName),
                style = YuyuType.tag,
                color = colors.faint,
            )
        }
    }
}

enum class RequestStatusTone { Waiting, Allowed, Declined, Failed }

// ============================================================================
// 共用微件与工具函数
// ============================================================================

@Composable
internal fun RequestPagerBar(
    index: Int,
    count: Int,
    onPrev: () -> Unit,
    onNext: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(colors.subtle)
            .padding(horizontal = 4.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        YuyuIconView(
            icon = YuyuIcon.ChevronLeft,
            size = 14.dp,
            tint = colors.ink2,
            modifier = Modifier
                .clip(CircleShape)
                .clickable(onClick = onPrev)
                .padding(3.dp),
        )
        Text(
            text = "${index + 1} / $count",
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
            modifier = Modifier.padding(horizontal = 2.dp),
        )
        YuyuIconView(
            icon = YuyuIcon.ChevronRight,
            size = 14.dp,
            tint = colors.ink2,
            modifier = Modifier
                .clip(CircleShape)
                .clickable(onClick = onNext)
                .padding(3.dp),
        )
    }
}

@Composable
private fun RequestCountdownChip(endsAtMs: Double, isSettings: Boolean) {
    val colors = Palette.colors
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(endsAtMs) {
        while (nowMs < endsAtMs) {
            delay(1000L)
            nowMs = System.currentTimeMillis()
        }
    }
    val remainSec = requestSecondsLeft(endsAtMs, nowMs)
    val formatted = String.format("%d:%02d", remainSec / 60, remainSec % 60)
    Text(
        text = if (isSettings) {
            YuyuStrings.tf("Closes in %@", formatted)
        } else {
            YuyuStrings.tf("Auto-deny in %@", formatted)
        },
        style = YuyuType.tag,
        color = colors.ink3,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SelectableOptionCard(
    title: String,
    description: String?,
    selected: Boolean,
    multiSelect: Boolean,
    recommended: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(if (selected) colors.controlTint else colors.card)
            .border(
                width = if (selected) 1.25.dp else 0.75.dp,
                color = if (selected) colors.control else colors.line,
                shape = shape,
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        ChoiceIndicator(multi = multiSelect, selected = selected)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (recommended) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = title,
                        style = YuyuType.body.copy(
                            fontSize = 15.sp,
                            lineHeight = 21.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        ),
                        color = colors.ink,
                        softWrap = true,
                    )
                    YuyuTag(
                        text = YuyuStrings.t("Recommended"),
                        color = colors.primaryInk,
                        background = if (selected) colors.card else colors.primaryBg,
                    )
                }
            } else {
                Text(
                    text = title,
                    style = YuyuType.body.copy(
                        fontSize = 15.sp,
                        lineHeight = 21.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = colors.ink,
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (!description.isNullOrBlank()) {
                Text(
                    text = description,
                    style = YuyuType.facts.copy(lineHeight = 19.sp),
                    color = colors.ink2,
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun PermissionRiskTag(risk: PermissionRisk) {
    val colors = Palette.colors
    val isDestructive = risk == PermissionRisk.DESTRUCTIVE
    val fg = if (isDestructive) colors.dangerStrong else colors.warning
    val bg = if (isDestructive) colors.dangerTint else colors.warningTint
    val borderColor = if (isDestructive) colors.dangerBorder else colors.warning.copy(alpha = 0.3f)
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(bg)
            .border(0.5.dp, borderColor, RoundedCornerShape(6.dp))
            .padding(horizontal = 7.dp, vertical = 2.5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Alert, size = 12.dp, tint = fg)
        Text(
            text = YuyuStrings.t(if (isDestructive) "Destructive" else "Risky"),
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = fg,
        )
    }
}

@Composable
private fun PermissionActionCardButton(
    label: String,
    description: String?,
    role: PermissionActionRole,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    iconOverride: YuyuIcon? = null,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val bg = when (role) {
        PermissionActionRole.Primary -> colors.primaryBg
        PermissionActionRole.Secondary -> colors.subtle
        PermissionActionRole.Destructive -> colors.dangerTint
        PermissionActionRole.DestructiveAlways -> colors.card
        PermissionActionRole.DestructiveAllow -> if (pressed) colors.dangerTint else colors.card
    }
    val border = when (role) {
        PermissionActionRole.Primary -> BorderStroke(1.dp, colors.control.copy(alpha = 0.28f))
        PermissionActionRole.Secondary -> BorderStroke(0.75.dp, colors.lineStrong)
        PermissionActionRole.Destructive -> BorderStroke(0.85.dp, colors.dangerBorder)
        PermissionActionRole.DestructiveAlways -> BorderStroke(0.85.dp, colors.dangerBorder)
        PermissionActionRole.DestructiveAllow -> BorderStroke(0.75.dp, colors.line)
    }
    val titleColor = when (role) {
        PermissionActionRole.Primary -> colors.primaryInk
        PermissionActionRole.Secondary -> colors.ink
        PermissionActionRole.Destructive -> colors.dangerStrong
        PermissionActionRole.DestructiveAlways -> colors.dangerStrong
        PermissionActionRole.DestructiveAllow -> colors.dangerStrong
    }
    val descColor = when (role) {
        PermissionActionRole.Primary -> colors.primaryInk.copy(alpha = 0.85f)
        PermissionActionRole.Secondary -> colors.ink2
        PermissionActionRole.Destructive -> colors.danger.copy(alpha = 0.9f)
        PermissionActionRole.DestructiveAlways -> colors.danger.copy(alpha = 0.9f)
        PermissionActionRole.DestructiveAllow -> colors.danger.copy(alpha = 0.9f)
    }
    val icon = iconOverride ?: when (role) {
        PermissionActionRole.Primary -> YuyuIcon.Check
        PermissionActionRole.Secondary -> YuyuIcon.CheckDouble
        PermissionActionRole.Destructive -> YuyuIcon.Close
        PermissionActionRole.DestructiveAlways -> YuyuIcon.MinusCircle
        PermissionActionRole.DestructiveAllow -> YuyuIcon.Check
    }
    val iconTint = when (role) {
        PermissionActionRole.Primary -> colors.primaryInk
        PermissionActionRole.Secondary -> colors.ok
        PermissionActionRole.Destructive -> colors.dangerStrong
        PermissionActionRole.DestructiveAlways -> colors.dangerStrong
        PermissionActionRole.DestructiveAllow -> colors.dangerStrong
    }

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .alpha(answerPauseAlpha())
            .clip(shape)
            .clickable(
                enabled = !answersPaused(),
                interactionSource = interactionSource,
                indication = if (role == PermissionActionRole.DestructiveAllow) null else LocalIndication.current,
                onClick = onClick,
            ),
        shape = shape,
        color = bg,
        border = border,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 11.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(
                icon = icon,
                size = 18.dp,
                tint = iconTint,
                modifier = Modifier.padding(top = 1.dp),
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = label,
                    style = YuyuType.button.copy(
                        fontWeight = if (role == PermissionActionRole.Primary) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = titleColor,
                    textAlign = TextAlign.Start,
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!description.isNullOrBlank()) {
                    Text(
                        text = description,
                        style = YuyuType.facts,
                        color = descColor,
                        textAlign = TextAlign.Start,
                        softWrap = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

/**
 * Renders a primary/secondary action pair horizontally when both labels are short, or stacks
 * them vertically at full width with multi-line wrapping whenever labels would risk clipping.
 */
@Composable
private fun AdaptiveRequestActionBar(
    compact: Boolean,
    secondaryText: String,
    onSecondaryClick: () -> Unit,
    primaryText: String,
    onPrimaryClick: () -> Unit,
    secondaryStyle: YuyuButtonStyle = YuyuButtonStyle.Subtle,
    secondaryIcon: YuyuIcon? = null,
    secondaryEnabled: Boolean = true,
    primaryStyle: YuyuButtonStyle = YuyuButtonStyle.Primary,
    primaryIcon: YuyuIcon? = null,
    primaryEnabled: Boolean = true,
) {
    val stack = shouldStackActionsVertically(
        labels = listOf(secondaryText, primaryText),
        compact = compact,
    )
    if (stack) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = primaryText,
                onClick = onPrimaryClick,
                style = primaryStyle,
                icon = primaryIcon,
                enabled = primaryEnabled,
                compact = false,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp),
            )
            YuyuButton(
                text = secondaryText,
                onClick = onSecondaryClick,
                style = secondaryStyle,
                icon = secondaryIcon,
                enabled = secondaryEnabled,
                compact = false,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp),
            )
        }
    } else {
        AnswerRow {
            YuyuButton(
                text = secondaryText,
                onClick = onSecondaryClick,
                style = secondaryStyle,
                icon = secondaryIcon,
                enabled = secondaryEnabled,
                compact = false,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp),
            )
            YuyuButton(
                text = primaryText,
                onClick = onPrimaryClick,
                style = primaryStyle,
                icon = primaryIcon,
                enabled = primaryEnabled,
                compact = false,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier
                    .weight(1.35f)
                    .heightIn(min = 44.dp),
            )
        }
    }
}

@Composable
private fun ThreeChoiceActionBar(
    compact: Boolean,
    primaryLabel: String,
    primaryDecision: String,
    secondaryLabel: String,
    secondaryDecision: String,
    declineLabel: String,
    declineDecision: String,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    if (LocalRequestFolds.current?.any == true) {
        AdaptiveRequestActionBar(
            compact = compact,
            secondaryText = declineLabel,
            secondaryStyle = YuyuButtonStyle.Danger,
            secondaryIcon = YuyuIcon.Close,
            onSecondaryClick = { onAnswer(declineDecision, emptyMap()) },
            primaryText = YuyuStrings.t("Show all"),
            primaryStyle = YuyuButtonStyle.Primary,
            primaryIcon = YuyuIcon.ChevronDown,
            onPrimaryClick = { onAnswer(primaryDecision, emptyMap()) },
        )
        return
    }
    if (compact) {
        AdaptiveRequestActionBar(
            compact = true,
            secondaryText = declineLabel,
            secondaryStyle = YuyuButtonStyle.Danger,
            secondaryIcon = YuyuIcon.Close,
            onSecondaryClick = { onAnswer(declineDecision, emptyMap()) },
            primaryText = primaryLabel,
            primaryStyle = YuyuButtonStyle.Primary,
            primaryIcon = YuyuIcon.Check,
            onPrimaryClick = { onAnswer(primaryDecision, emptyMap()) },
        )
    } else {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = primaryLabel,
                onClick = { onAnswer(primaryDecision, emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = YuyuIcon.Check,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp),
            )
            val stackSecondaryRow = shouldStackActionsVertically(
                labels = listOf(secondaryLabel, declineLabel),
                compact = false,
            )
            if (stackSecondaryRow) {
                YuyuButton(
                    text = secondaryLabel,
                    onClick = { onAnswer(secondaryDecision, emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.CheckDouble,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp),
                )
                YuyuButton(
                    text = declineLabel,
                    onClick = { onAnswer(declineDecision, emptyMap()) },
                    style = YuyuButtonStyle.Danger,
                    icon = YuyuIcon.Close,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp),
                )
            } else {
                AnswerRow {
                    YuyuButton(
                        text = secondaryLabel,
                        onClick = { onAnswer(secondaryDecision, emptyMap()) },
                        style = YuyuButtonStyle.Subtle,
                        maxLines = Int.MAX_VALUE,
                        modifier = Modifier
                            .mainAnswer()
                            .weight(1f)
                            .heightIn(min = 44.dp),
                    )
                    YuyuButton(
                        text = declineLabel,
                        onClick = { onAnswer(declineDecision, emptyMap()) },
                        style = YuyuButtonStyle.Danger,
                        icon = YuyuIcon.Close,
                        maxLines = Int.MAX_VALUE,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun RequestResourceRow(
    icon: YuyuIcon,
    title: String,
    mono: Boolean = false,
    subtitle: String? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .padding(horizontal = 11.dp, vertical = 9.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 16.dp,
            tint = colors.ink2,
            modifier = Modifier.padding(top = 2.dp),
        )
        val visibleTexts = listOfNotNull(title, subtitle).toTypedArray()
        SelectableAsSent(*visibleTexts, modifier = Modifier.weight(1f)) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = visibleRequestText(title),
                    style = if (mono) YuyuType.code else YuyuType.facts.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    softWrap = true,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = visibleRequestText(subtitle),
                        style = YuyuType.tag,
                        color = colors.ink3,
                        softWrap = true,
                    )
                }
            }
        }
    }
}

/** Renders every edited file's diff preview for a permission request. */
@Composable
internal fun PermissionDiffsSection(
    diffs: List<ToolContent.Diff>,
    maxLines: Int,
) {
    if (diffs.isEmpty()) return
    val colors = Palette.colors
    val computed = remember(diffs) { diffs.map { it to it.computeLineDiff() } }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        computed.forEach { (diffEntry, lineDiff) ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                SelectableAsSent(diffEntry.path) {
                    Text(
                        text = visibleRequestText(diffEntry.path),
                        style = YuyuType.code.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        softWrap = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                CompactDiffPreview(diff = lineDiff, maxLines = maxLines)
            }
        }
    }
}

/**
 * What a permission request would do, whole or one tap from whole, with the agent's words apart
 * from it. [diffPaths] are files whose changes are already shown above.
 */
@Composable
internal fun PermissionRequestDetails(
    presentation: PermissionRequestPresentation,
    maxLines: Int = 6,
    diffPath: String? = null,
    diffPaths: Set<String> = if (diffPath != null) setOf(diffPath) else emptySet(),
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        presentation.toolName?.let { name ->
            SelectableAsSent(name) {
                Text(
                    text = visibleRequestText(name),
                    style = YuyuType.code.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        val target = presentation.targetText
        val shownInDiff = diffPaths.isNotEmpty() && target != null &&
            target.lines().all { it.isBlank() || it in diffPaths }
        if (target == null && presentation.textMissing) {
            Text(
                text = permissionTextNotSent(presentation),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        } else if (target != null && !shownInDiff) {
            RequestCodePreviewBox(text = target, maxLines = maxLines)
        }
        presentation.inputText?.let { RequestCodePreviewBox(text = it, maxLines = maxLines) }
        if (presentation.inputCut) {
            Text(
                text = allowUnseenMessage(presentation),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        } else if (target != null && presentation.textMissing) {
            Text(
                text = permissionTextNotSent(presentation),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }
        if (presentation.agentWords.isNotEmpty()) {
            Text(
                text = YuyuStrings.t("Agent’s words"),
                style = YuyuType.tag,
                color = colors.ink3,
            )
            presentation.agentWords.forEach { RequestReasonQuote(it) }
        }
    }
}

/** The second question before a request is allowed whose text the computer never sent. */
@Composable
private fun AllowUnseenDialog(
    presentation: PermissionRequestPresentation,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val pause = remember { AnswerPause() }
    pause.show(AnswerableItem("allow-unseen", mayFollowAnswer = false), listOf("allow-unseen"))
    val pauseView = pause.view()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(YuyuStrings.t("Allow without seeing it?"), style = YuyuType.navTitle, color = colors.ink) },
        text = { Text(allowUnseenMessage(presentation), style = YuyuType.body, color = colors.ink2) },
        confirmButton = {
            AnswerPauseScope(pauseView) {
                TextButton(
                    onClick = { if (!pause.active) onConfirm() },
                    enabled = !answersPaused(),
                    modifier = Modifier
                        .dropsPausedTaps(pause)
                        .alpha(answerPauseAlpha()),
                ) {
                    Text(YuyuStrings.t("Allow anyway"), color = colors.dangerStrong)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
    )
}

internal fun allowUnseenMessage(presentation: PermissionRequestPresentation): String = when {
    presentation.inputCut && presentation.toolKind == ToolEntry.Kind.EXECUTE ->
        YuyuStrings.t("The computer only sent part of the command, so you can’t see all of it.")
    presentation.inputCut ->
        YuyuStrings.t("The computer only sent part of what this request would do, so you can’t see all of it.")
    presentation.toolKind == ToolEntry.Kind.EXECUTE ->
        YuyuStrings.t("The computer didn’t send the command, so you can’t see what will run.")
    else ->
        YuyuStrings.t("The computer didn’t send what this request would do, so you can’t see it here.")
}

/** Says that the computer did not send what the request would do, and its size when it sent that. */
internal fun permissionTextNotSent(presentation: PermissionRequestPresentation): String {
    val runs = presentation.toolKind == ToolEntry.Kind.EXECUTE
    val omitted = presentation.omittedInput
    return when {
        omitted != null && runs -> YuyuStrings.tf(
            "The computer didn’t send the command itself, only its size: %lld lines, %@.",
            omitted.lines,
            formatByteSize(omitted.size.toLong()),
        )
        omitted != null -> YuyuStrings.tf(
            "The computer didn’t send what this request would do, only its size: %lld lines, %@.",
            omitted.lines,
            formatByteSize(omitted.size.toLong()),
        )
        runs -> YuyuStrings.t("The computer didn’t send the command itself.")
        else -> YuyuStrings.t("The computer didn’t send what this request would do.")
    }
}

/** A command or path, folded to [maxLines]; opened, it scrolls past [openHeight] where one is given. */
@Composable
internal fun RequestCodePreviewBox(
    text: String,
    maxLines: Int = 4,
    openHeight: Dp = Dp.Unspecified,
    countInFolds: Boolean = true,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.codeBlock)
            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(10.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp),
    ) {
        ExpandableRequestText(
            text = text,
            maxLines = maxLines,
            style = YuyuType.code,
            color = colors.threadInk,
            openHeight = openHeight,
            countInFolds = countInFolds,
        )
    }
}

/** Lets [content] be selected, unless it draws [texts] with marks that a copy would take along. */
@Composable
internal fun SelectableAsSent(
    vararg texts: String,
    modifier: Modifier = Modifier,
    markBlanks: Boolean = true,
    content: @Composable () -> Unit,
) {
    val marked = remember(texts.toList(), markBlanks) { texts.any { visibleRequestText(it, markBlanks) != it } }
    if (marked) Box(modifier) { content() } else SelectionContainer(modifier) { content() }
}

/** Request text with its hidden characters marked. One cut at [maxLines] says so and opens whole. */
@Composable
internal fun ExpandableRequestText(
    text: String,
    maxLines: Int,
    style: TextStyle,
    color: Color,
    charsPerLine: Int = 34,
    offersCopy: Boolean = true,
    openHeight: Dp = Dp.Unspecified,
    countInFolds: Boolean = true,
    preserveWhitespace: Boolean = false,
    handoffReview: HandoffReview? = null,
    onExpand: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val source = if (preserveWhitespace) text else text.trim()
    val shown = remember(source) { visibleRequestText(source) }
    val marked = shown != source
    var expanded by remember(shown, handoffReview) { mutableStateOf(false) }
    if (handoffReview != null) {
        DisposableEffect(handoffReview) { onDispose { handoffReview.clear() } }
    }
    // The estimate can miss a cut with large text or a narrow box, so the layout has the last word.
    var cut by remember(shown, maxLines) { mutableStateOf(false) }
    val expandable = cut || remember(shown, maxLines, charsPerLine) {
        shouldOfferPreviewExpansion(shown, collapsedMaxLines = maxLines, charsPerLine = charsPerLine)
    }
    if (countInFolds) {
        RegisterRequestFold(folded = expandable && !expanded) { expanded = true }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Avoid nested verticalScroll inside RequestDock / RequestSheetPage so scrolling down to
        // approval actions is never intercepted by the expanded text.
        val scrolls = expanded && openHeight.isSpecified
        val body: @Composable () -> Unit = {
            Text(
                text = shown,
                style = style,
                color = color,
                softWrap = true,
                onTextLayout = { layout ->
                    if (!expanded && layout.hasVisualOverflow) cut = true
                    handoffReview?.layout(
                        source,
                        complete = !layout.hasVisualOverflow && layout.layoutInput.text.text == shown &&
                            layout.lineCount > 0 && !layout.isLineEllipsized(layout.lineCount - 1) &&
                            layout.getLineEnd(layout.lineCount - 1) == shown.length,
                    )
                },
                maxLines = if (expanded) Int.MAX_VALUE else maxLines,
                overflow = if (expanded) TextOverflow.Clip else TextOverflow.Ellipsis,
                modifier = if (handoffReview == null) Modifier.fillMaxWidth() else Modifier.fillMaxWidth().drawWithContent {
                    drawContent()
                    handoffReview.drawn(folded = expandable && !expanded)
                },
            )
        }
        // A selection would take the marks along, so marked text is copied whole and as sent.
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    if (scrolls) Modifier.heightIn(max = openHeight).verticalScroll(rememberScrollState()) else Modifier,
                ),
        ) {
            key(handoffReview) {
                if (marked) body() else SelectionContainer { body() }
            }
        }
        if (marked && offersCopy) {
            val clipboard = LocalClipboardManager.current
            Text(
                text = YuyuStrings.t("Copy"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { clipboard.setText(AnnotatedString(text)) }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
            )
        }
        if (expandable) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable {
                        if (expanded) handoffReview?.clear()
                        if (!expanded && onExpand != null) onExpand() else expanded = !expanded
                    }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                    size = 12.dp,
                    tint = colors.control,
                )
                Text(
                    text = if (expanded) YuyuStrings.t("Show less") else YuyuStrings.t("Show more"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
            }
        }
    }
}

@Composable
internal fun RequestReasonQuote(reason: String, countInFolds: Boolean = false) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .width(2.dp)
                .heightIn(min = 18.dp)
                .background(colors.lineStrong, RoundedCornerShape(1.dp)),
        )
        Box(modifier = Modifier.weight(1f)) {
            ExpandableRequestText(
                text = reason,
                maxLines = 4,
                style = YuyuType.facts,
                color = colors.threadMuted,
                charsPerLine = 38,
                countInFolds = countInFolds,
            )
        }
    }
}

@Composable
private fun RequestKeyValueList(
    rows: List<Pair<String, String>>,
    maxVisible: Int,
) {
    val colors = Palette.colors
    var showAll by remember(rows) { mutableStateOf(false) }
    RegisterRequestFold(folded = rows.size > maxVisible && !showAll) { showAll = true }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .padding(horizontal = 12.dp, vertical = 2.dp),
    ) {
        rows.take(if (showAll) rows.size else maxVisible).forEachIndexed { idx, (name, target) ->
            if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
            SelectableAsSent(name, target) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = visibleRequestText(name),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        softWrap = true,
                    )
                    if (target.isNotBlank()) {
                        Text(
                            text = visibleRequestText(target),
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink3,
                            softWrap = true,
                        )
                    }
                }
            }
        }
        if (rows.size > maxVisible) {
            HorizontalDivider(color = colors.line, thickness = 0.5.dp)
            Text(
                text = if (showAll) YuyuStrings.t("Show less") else YuyuStrings.tf("%lld more", rows.size - maxVisible),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { showAll = !showAll }
                    .padding(vertical = 6.dp),
            )
        }
    }
}

private sealed interface CompactDiffDisplayRow {
    data class HunkHeader(val header: String) : CompactDiffDisplayRow
    data class Line(val line: DiffLine) : CompactDiffDisplayRow
}

@Composable
internal fun CompactDiffPreview(
    diff: LineDiff,
    maxLines: Int = 10,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val allRows = remember(diff) {
        if (diff.hunks.size > 1) {
            buildList<CompactDiffDisplayRow> {
                diff.hunks.forEach { hunk ->
                    add(CompactDiffDisplayRow.HunkHeader(hunk.header))
                    val hunkLines = diff.lines.subList(
                        hunk.start.coerceIn(0, diff.lines.size),
                        hunk.endExclusive.coerceIn(0, diff.lines.size),
                    )
                    val interesting = hunkLines.filter { it.kind != DiffLine.Kind.CONTEXT }
                    (interesting.ifEmpty { hunkLines }).forEach { add(CompactDiffDisplayRow.Line(it)) }
                }
            }
        } else {
            val interesting = diff.lines.filter { it.kind != DiffLine.Kind.CONTEXT }
            (interesting.ifEmpty { diff.lines }).map { CompactDiffDisplayRow.Line(it) }
        }
    }
    val hasMore = allRows.size > maxLines
    var expanded by remember(diff) { mutableStateOf(false) }
    RegisterRequestFold(folded = hasMore && !expanded) { expanded = true }
    val visibleRows = remember(allRows, maxLines, expanded) {
        if (expanded) allRows else allRows.take(maxLines)
    }
    val lineTexts = remember(visibleRows) {
        visibleRows.mapNotNull { (it as? CompactDiffDisplayRow.Line)?.line?.text }.toTypedArray()
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.codeBlock)
            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
            .padding(vertical = 4.dp),
    ) {
        val linesModifier = if (expanded) {
            Modifier
                .fillMaxWidth()
                .heightIn(max = 240.dp)
                .verticalScroll(rememberScrollState())
        } else {
            Modifier.fillMaxWidth()
        }
        Box(modifier = linesModifier) {
            SelectableAsSent(*lineTexts, markBlanks = false) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    visibleRows.forEach { row ->
                        when (row) {
                            is CompactDiffDisplayRow.HunkHeader -> {
                                Text(
                                    text = row.header,
                                    style = YuyuType.code.copy(fontSize = 11.sp, lineHeight = 15.sp),
                                    color = colors.ink3,
                                    softWrap = false,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(colors.subtle)
                                        .padding(horizontal = 8.dp, vertical = 2.dp),
                                )
                            }
                            is CompactDiffDisplayRow.Line -> {
                                val line = row.line
                                val bg = when (line.kind) {
                                    DiffLine.Kind.ADDED -> colors.diffAdd
                                    DiffLine.Kind.REMOVED -> colors.diffDel
                                    DiffLine.Kind.CONTEXT -> Color.Transparent
                                }
                                val fg = when (line.kind) {
                                    DiffLine.Kind.ADDED -> colors.added
                                    DiffLine.Kind.REMOVED -> colors.removed
                                    DiffLine.Kind.CONTEXT -> colors.ink2
                                }
                                val prefix = when (line.kind) {
                                    DiffLine.Kind.ADDED -> "+"
                                    DiffLine.Kind.REMOVED -> "−"
                                    DiffLine.Kind.CONTEXT -> " "
                                }
                                Text(
                                    text = "$prefix ${visibleRequestText(line.text, markBlanks = false)}",
                                    style = YuyuType.code.copy(fontSize = 12.sp, lineHeight = 16.sp),
                                    color = fg,
                                    softWrap = true,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(bg)
                                        .padding(horizontal = 8.dp, vertical = 2.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
        if (hasMore) {
            Row(
                modifier = Modifier
                    .padding(horizontal = 8.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                    size = 12.dp,
                    tint = colors.control,
                )
                Text(
                    text = if (expanded) YuyuStrings.t("Show less") else YuyuStrings.t("Show full diff"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
            }
        }
    }
}

@Composable
private fun RequestTextInputBox(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    singleLine: Boolean,
    secret: Boolean = false,
    revealSecret: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.card)
            .border(1.dp, colors.control, shape)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(modifier = Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(
                    text = placeholder,
                    style = YuyuType.body.copy(fontSize = 15.sp),
                    color = colors.faint,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                textStyle = YuyuType.body.copy(fontSize = 15.sp, color = colors.ink),
                singleLine = singleLine,
                maxLines = if (singleLine) 1 else 5,
                cursorBrush = SolidColor(colors.control),
                visualTransformation = if (secret && !revealSecret) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = secretFieldKeyboardOptions(secret, fallbackType = keyboardType),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        trailing?.invoke()
    }
}

@Composable
private fun ChoiceIndicator(multi: Boolean, selected: Boolean) {
    val colors = Palette.colors
    val shape = if (multi) RoundedCornerShape(5.dp) else CircleShape
    Box(
        modifier = Modifier
            .padding(top = 2.dp)
            .size(18.dp)
            .clip(shape)
            .background(if (selected) colors.control else Color.Transparent)
            .border(1.5.dp, if (selected) colors.control else colors.lineStrong, shape),
        contentAlignment = Alignment.Center,
    ) {
        if (selected) {
            if (multi) {
                YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.onFill)
            } else {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(colors.onFill),
                )
            }
        }
    }
}

@Composable
private fun SelectableFormChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(999.dp)
    Box(
        modifier = Modifier
            .heightIn(min = 36.dp)
            .clip(shape)
            .background(if (selected) colors.controlTint else colors.subtle)
            .border(if (selected) 1.dp else 0.8.dp, if (selected) colors.control else colors.line, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = YuyuType.facts.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = if (selected) colors.ink else colors.ink2,
            softWrap = true,
        )
    }
}

private fun supportsReplyInstead(request: ThreadRequest): Boolean = when (request) {
    is ThreadRequest.BotWorkRequest -> request.entry.permission?.let {
        it.questions.isNullOrEmpty() && it.plan == null && it.elicitation == null
    } ?: true
    is ThreadRequest.Permission,
    is ThreadRequest.DeviceAccess,
    is ThreadRequest.ProjectMcp,
    is ThreadRequest.HostAccess,
    is ThreadRequest.MemoryProposal,
    is ThreadRequest.ControlStep,
    is ThreadRequest.ProjectHooks,
    is ThreadRequest.SettingsChange,
    is ThreadRequest.SurfaceAccess,
    is ThreadRequest.BotChange,
    is ThreadRequest.BotTargetAccess,
    is ThreadRequest.BotSshAccess,
    is ThreadRequest.RoutineChange,
    is ThreadRequest.ExtensionChange,
    is ThreadRequest.McpChange,
    is ThreadRequest.GenUi,
    is ThreadRequest.SshAccess,
    is ThreadRequest.SshExec,
    is ThreadRequest.SshRollout,
    is ThreadRequest.Decision,
    -> true
    is ThreadRequest.BotChannelReply,
    is ThreadRequest.BotDelivery,
    is ThreadRequest.Questions,
    is ThreadRequest.PlanApproval,
    is ThreadRequest.Elicitation,
    is ThreadRequest.ProblemReport,
    is ThreadRequest.MarketPublish,
    is ThreadRequest.WorkflowProposal,
    is ThreadRequest.FileAccess,
    -> false
}

/** When [request] ends by this phone's clock, for one of [hostState]'s computer. */
internal fun requestEndsAt(request: ThreadRequest, hostState: HostUiState?): Double? =
    requestExpiresAt(request)?.let { hostState?.phoneTime(it) ?: it }

/** Whole seconds until [endsAtMs], and none once it is over. */
internal fun requestSecondsLeft(endsAtMs: Double, nowMs: Long): Int =
    ceil(((endsAtMs - nowMs) / 1000.0).coerceAtLeast(0.0)).toInt()

private fun requestExpiresAt(request: ThreadRequest): Double? = when (request) {
    is ThreadRequest.DeviceAccess -> request.entry.expiresAt
    is ThreadRequest.HostAccess -> request.entry.expiresAt
    is ThreadRequest.SettingsChange -> request.entry.expiresAt
    is ThreadRequest.SurfaceAccess -> request.entry.expiresAt
    is ThreadRequest.BotChange -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.BotTargetAccess -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.BotSshAccess -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.RoutineChange -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.ExtensionChange -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.McpChange -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.SshAccess -> request.entry.expiresAt.takeIf { it > 0.0 }
    is ThreadRequest.SshExec -> request.entry.expiresAt?.takeIf { it > 0.0 }
    is ThreadRequest.SshRollout -> request.entry.expiresAt?.takeIf { it > 0.0 }
    else -> null
}

internal fun requestIcon(request: ThreadRequest): YuyuIcon = when (request) {
    is ThreadRequest.Permission -> toolKindIcon(request.tool.toolKind)
    is ThreadRequest.Questions -> YuyuIcon.ChatQuestion
    is ThreadRequest.PlanApproval -> YuyuIcon.Plan
    is ThreadRequest.Elicitation -> YuyuIcon.Mcp
    is ThreadRequest.DeviceAccess -> YuyuIcon.Phone
    is ThreadRequest.ProjectMcp -> when {
        request.entry.folderTrust == true -> YuyuIcon.FolderOpen
        request.entry.instructions == true -> YuyuIcon.File
        else -> YuyuIcon.Mcp
    }
    is ThreadRequest.HostAccess -> when (request.entry.subject) {
        is HostRequestEntry.Subject.Site -> YuyuIcon.Globe
        is HostRequestEntry.Subject.App -> YuyuIcon.Browser
        HostRequestEntry.Subject.ComputerSetup -> YuyuIcon.Computer
    }
    is ThreadRequest.MemoryProposal -> YuyuIcon.Brain
    is ThreadRequest.ControlStep -> controlSurfaceIcon(request.entry.surface)
    is ThreadRequest.ProjectHooks -> YuyuIcon.Wrench
    is ThreadRequest.ProblemReport -> YuyuIcon.Bug
    is ThreadRequest.MarketPublish, is ThreadRequest.ExtensionChange -> YuyuIcon.Marketplace
    is ThreadRequest.SettingsChange -> YuyuIcon.Settings
    is ThreadRequest.SurfaceAccess -> if (request.entry.surface == SurfaceAccessEntry.Surface.TERMINAL) YuyuIcon.Terminal else YuyuIcon.Browser
    is ThreadRequest.WorkflowProposal -> YuyuIcon.Workflow
    is ThreadRequest.BotChange -> YuyuIcon.Bot
    is ThreadRequest.BotTargetAccess -> if (request.entry.handoff != null) YuyuIcon.Bot else YuyuIcon.FolderOpen
    is ThreadRequest.BotSshAccess -> YuyuIcon.Terminal
    is ThreadRequest.BotChannelReply -> YuyuIcon.Send
    is ThreadRequest.BotWorkRequest -> if (request.entry.permission?.questions.isNullOrEmpty()) {
        toolKindIcon(request.entry.toolKind)
    } else {
        YuyuIcon.ChatQuestion
    }
    is ThreadRequest.BotDelivery -> YuyuIcon.Bot
    is ThreadRequest.RoutineChange -> YuyuIcon.Routines
    is ThreadRequest.McpChange -> YuyuIcon.Mcp
    is ThreadRequest.GenUi -> YuyuIcon.Shapes
    is ThreadRequest.SshAccess -> YuyuIcon.ServerStack
    is ThreadRequest.SshExec -> YuyuIcon.Terminal
    is ThreadRequest.SshRollout -> if (isSshCanaryFailed(request.entry.canaryResult)) YuyuIcon.Alert else YuyuIcon.CheckCircle
    is ThreadRequest.Decision -> YuyuIcon.Shapes
    is ThreadRequest.FileAccess -> YuyuIcon.Lock
}

internal fun toolKindIcon(kind: ToolEntry.Kind): YuyuIcon = when (kind) {
    ToolEntry.Kind.READ -> YuyuIcon.FileView
    ToolEntry.Kind.EDIT -> YuyuIcon.FileEdit
    ToolEntry.Kind.DELETE -> YuyuIcon.Trash
    ToolEntry.Kind.MOVE -> YuyuIcon.FolderOpen
    ToolEntry.Kind.SEARCH -> YuyuIcon.Search
    ToolEntry.Kind.EXECUTE -> YuyuIcon.Terminal
    ToolEntry.Kind.THINK -> YuyuIcon.Brain
    ToolEntry.Kind.FETCH -> YuyuIcon.Globe
    ToolEntry.Kind.SWITCH_MODE -> YuyuIcon.Sliders
    ToolEntry.Kind.OTHER -> YuyuIcon.Wrench
}

private fun controlSurfaceIcon(surface: ControlSurface): YuyuIcon = when (surface) {
    ControlSurface.BROWSER -> YuyuIcon.Browser
    ControlSurface.DEVICE -> YuyuIcon.Phone
    ControlSurface.TERMINAL -> YuyuIcon.Terminal
    ControlSurface.COMPUTER -> YuyuIcon.Computer
}

private fun controlStepLabel(step: ControlAskEntry.Step): String = when (step) {
    ControlAskEntry.Step.SIGN_IN -> YuyuStrings.t("Sign in")
    ControlAskEntry.Step.CODE -> YuyuStrings.t("Enter a code")
    ControlAskEntry.Step.CHECK -> YuyuStrings.t("Pass a check")
    ControlAskEntry.Step.OTHER -> YuyuStrings.t("Your turn")
}

private fun setupStepLabel(step: HostRequestEntry.SetupStep): String = when (step) {
    HostRequestEntry.SetupStep.ENABLE -> YuyuStrings.t("Enable computer control")
    HostRequestEntry.SetupStep.ACCESSIBILITY -> YuyuStrings.t("Accessibility permission")
    HostRequestEntry.SetupStep.SCREEN_RECORDING -> YuyuStrings.t("Screen recording permission")
}

/** Display-only MCP server label for elicitation cards: renames only the exact built-in server id. */
internal fun displayElicitationServer(server: String): String =
    if (server == McpCall.KETTU) YuyuBrand.shownName(YuyuStrings.isChinese()) else server

internal fun requestHeadline(
    request: ThreadRequest,
    computerName: String? = null,
    sessionAgentName: String? = null,
): String = when (request) {
    is ThreadRequest.Permission -> buildPermissionRequestPresentation(request).headline
    is ThreadRequest.Questions -> request.questions.firstOrNull()?.header?.takeIf { it.isNotBlank() }
        ?: YuyuStrings.t("Questions")
    is ThreadRequest.PlanApproval -> YuyuStrings.t("Plan ready")
    is ThreadRequest.Elicitation -> when (val e = request.elicitation) {
        is PendingElicitation.Form -> visibleRequestSingleLine(displayElicitationServer(e.server))
        is PendingElicitation.Url -> visibleRequestSingleLine(displayElicitationServer(e.server))
        PendingElicitation.Other -> YuyuStrings.t("Input requested")
    }
    is ThreadRequest.DeviceAccess -> YuyuStrings.tf("Use %@", request.entry.deviceName)
    is ThreadRequest.ProjectMcp -> buildProjectMcpPresentation(request.entry, sessionAgentName).title
    is ThreadRequest.HostAccess -> when (val s = request.entry.subject) {
        is HostRequestEntry.Subject.Site -> YuyuStrings.tf("Open %@", s.origin)
        is HostRequestEntry.Subject.App -> YuyuStrings.tf("Use %@", s.name)
        HostRequestEntry.Subject.ComputerSetup -> YuyuStrings.t("Set up computer use")
    }
    is ThreadRequest.MemoryProposal -> if (request.entry.layer == MemoryWriteEntry.Layer.BOT) {
        when (request.entry.action) {
            MemoryWriteEntry.Action.REMEMBER -> YuyuStrings.tf("Remember %@ in Bot memory", request.entry.title)
            MemoryWriteEntry.Action.UPDATE -> YuyuStrings.tf("Change %@ in Bot memory", request.entry.title)
            MemoryWriteEntry.Action.FORGET -> YuyuStrings.tf("Forget %@ from Bot memory", request.entry.title)
        }
    } else {
        when (request.entry.action) {
            MemoryWriteEntry.Action.REMEMBER -> YuyuStrings.t("Save to global memory")
            MemoryWriteEntry.Action.UPDATE -> YuyuStrings.t("Update global memory")
            MemoryWriteEntry.Action.FORGET -> YuyuStrings.t("Forget global memory")
        }
    }
    is ThreadRequest.ControlStep -> controlStepLabel(request.entry.step)
    is ThreadRequest.ProjectHooks -> YuyuStrings.tf("%lld project hooks", request.entry.hooks.size)
    is ThreadRequest.ProblemReport -> YuyuStrings.t("Problem report")
    is ThreadRequest.MarketPublish -> when (request.entry.action) {
        MarketPublishEntry.Action.UNLIST -> YuyuStrings.t("Unlist from Marketplace")
        MarketPublishEntry.Action.DELETE -> YuyuStrings.t("Delete from Marketplace")
        MarketPublishEntry.Action.PUBLISH -> YuyuStrings.t("Publish to Marketplace")
    }
    is ThreadRequest.SettingsChange -> YuyuStrings.tf("Change %lld settings", request.entry.items.size)
    is ThreadRequest.SurfaceAccess -> when {
        request.entry.surface == SurfaceAccessEntry.Surface.BROWSER && request.entry.browserUpload != null ->
            YuyuStrings.t("Upload local files")
        request.entry.surface == SurfaceAccessEntry.Surface.BROWSER && request.entry.browserTarget == true ->
            YuyuStrings.t("Switch to your browser")
        request.entry.surface == SurfaceAccessEntry.Surface.TERMINAL && !request.entry.rename.isNullOrBlank() ->
            YuyuStrings.t("Rename terminal")
        request.entry.surface == SurfaceAccessEntry.Surface.TERMINAL ->
            YuyuStrings.t("Use your terminal")
        else -> YuyuStrings.t("Use your browser tab")
    }
    is ThreadRequest.WorkflowProposal -> if (request.suggestion.purpose == WorkflowSuggestion.Purpose.SAVE) {
        YuyuStrings.t("Save workflow")
    } else {
        YuyuStrings.t("Suggested workflow")
    }
    is ThreadRequest.BotChange -> when (request.entry.action) {
        BotChangeEntry.Action.CREATE -> YuyuStrings.t("Create Bot")
        BotChangeEntry.Action.UPDATE -> YuyuStrings.t("Update Bot")
        BotChangeEntry.Action.DELETE -> YuyuStrings.t("Delete Bot")
        BotChangeEntry.Action.ROLE_EDIT -> YuyuStrings.t("Update Bot role")
    }
    is ThreadRequest.BotTargetAccess -> {
        if (request.entry.handoff != null) {
            buildBotTargetAccessCardSummary(request.entry).title
        } else {
            val target = request.entry.requestedProjectName?.takeIf { it.isNotBlank() }
                ?: request.entry.requestedProjectPath?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
                ?: request.entry.hostName.ifBlank { YuyuStrings.t("Target access") }
            if (request.entry.registerProjectOnly) {
                YuyuStrings.tf("Register %@ as project", target)
            } else {
                target
            }
        }
    }
    is ThreadRequest.BotSshAccess -> request.entry.serverLabel()
    is ThreadRequest.BotChannelReply -> request.entry.chatTitle?.takeIf { it.isNotBlank() }
        ?: request.entry.channelTitle.ifBlank { YuyuStrings.t("Channel reply") }
    is ThreadRequest.BotWorkRequest -> {
        val title = botWorkPermission(request.entry)
            ?.let { buildPermissionRequestPresentation(it).headline }
            ?: request.entry.displayTitle.ifBlank {
                request.entry.workSessionTitle.ifBlank { YuyuStrings.t("Work approval") }
            }
        request.entry.askedBy?.let { YuyuStrings.tf("%@ asks you: %@", it.botName, title) } ?: title
    }
    is ThreadRequest.BotDelivery -> request.entry.title.ifBlank {
        request.entry.projectName.ifBlank { YuyuStrings.t("Code delivery") }
    }
    is ThreadRequest.RoutineChange -> routineChangeActionTitle(request.entry.action)
    is ThreadRequest.ExtensionChange -> request.entry.heading()
    is ThreadRequest.McpChange -> mcpChangeHeadline(request.entry, computerName)
    is ThreadRequest.GenUi -> request.entry.title.ifBlank { YuyuStrings.t("Interactive UI") }
    is ThreadRequest.SshAccess -> sshAccessHeadline(request.entry, computerName)
    is ThreadRequest.SshExec -> sshExecHeadline(request.entry)
    is ThreadRequest.SshRollout -> sshRolloutHeadline(request.entry)
    is ThreadRequest.Decision -> request.entry.title.ifBlank { YuyuStrings.t("Pick an option") }
    is ThreadRequest.FileAccess -> YuyuStrings.t("Needs macOS file access")
}

/** The header over a request's own body: another Bot's question names the Bot, as the body says what it asks. */
internal fun requestHeader(
    request: ThreadRequest,
    computerName: String?,
    sessionAgentName: String? = null,
): String =
    (request as? ThreadRequest.BotWorkRequest)?.entry?.askedBy?.let { YuyuStrings.tf("%@ asks you", it.botName) }
        ?: requestHeadline(request, computerName, sessionAgentName)

private val BUILTIN_MCP_OPTION_CODE_SPAN = Regex("""`(mcp__kettu__[A-Za-z0-9_.-]+)`""")

/** Rule 4: on approval button labels, rename only backtick code spans starting with `mcp__kettu__`. */
private fun displayPermissionOptionCodeSpans(text: String): String =
    if (!text.contains("`mcp__kettu__")) {
        text
    } else {
        BUILTIN_MCP_OPTION_CODE_SPAN.replace(text) { m ->
            "`${McpCall.displayTitle(m.groupValues[1], toolKind = ToolEntry.Kind.EXECUTE)}`"
        }
    }

/** Keeps one button for options that would show the same raw label and mean the same answer. */
internal fun distinctPermissionOptionsByLabel(
    options: List<OrderedPermissionOption>,
): List<OrderedPermissionOption> =
    options.distinctBy { rawPermissionOptionLabel(it.option) to it.option.kind.allows }

private fun localizedPermissionFallback(key: String, zhFallback: String): String {
    val translated = YuyuStrings.t(key)
    return if (YuyuStrings.isChinese() && translated == key) zhFallback else translated
}

internal fun localizedPermissionOptionLabel(option: PendingPermission.Option): String =
    displayPermissionOptionCodeSpans(rawPermissionOptionLabel(option))

private fun rawPermissionOptionLabel(option: PendingPermission.Option): String {
    option.wordedName?.let { return visibleRequestSingleLine(it) }
    // Trim only standard ASCII whitespace so control characters like U+0008 stay visible as marks.
    val trimmed = option.name.trim { it == ' ' || it == '\t' || it == '\n' || it == '\r' }
    val lowered = trimmed.lowercase(java.util.Locale.US)
    val kindDefault = YuyuStrings.t(permissionKindLabelKey(option.kind))
    val genericNames = setOf(
        "",
        "allow", "approve", "yes",
        "allow once", "approve once", "allow this time",
        "always allow", "allow always",
        "deny", "reject", "decline", "no",
        "reject once", "deny once",
        "always deny", "always reject", "reject always", "deny always",
    )
    // Check kind before option id or phrase so an Always option never wears a Once label.
    return when (option.kind) {
        PermissionKind.ALLOW_ONCE -> when {
            option.id == "allow_permissions_turn" ->
                localizedPermissionFallback("Allow for this turn", "这一轮内都允许")
            option.id == "exit-plan-default" -> YuyuStrings.t("Ask before edits")
            lowered == "allow this edit" || lowered == "allow edit" || trimmed == "允许这次修改" ->
                localizedPermissionFallback("Allow this edit", "允许这次修改")
            lowered == "allow for this turn" ->
                localizedPermissionFallback("Allow for this turn", "这一轮内都允许")
            lowered in genericNames -> kindDefault
            else -> visibleRequestSingleLine(trimmed)
        }
        PermissionKind.ALLOW_ALWAYS -> when {
            option.id == KETTU_ALLOW_BOT_MCP_OPTION_ID -> YuyuStrings.t("Always allow for this Bot")
            option.id == KETTU_ALLOW_SESSION_OPTION_ID -> YuyuStrings.t("Always allow in this session")
            option.id == "allow_for_session" || option.id == "allow_permissions_session" ->
                YuyuStrings.t("Allow for this session")
            option.id == "exit-plan-auto" -> YuyuStrings.t("Auto")
            option.id == "exit-plan-accept-edits" -> YuyuStrings.t("Accept edits")
            lowered == "allow all edits in this session" ->
                localizedPermissionFallback("Allow all edits in this session", "允许本会话中的所有修改")
            lowered == "allow for this session" -> YuyuStrings.t("Allow for this session")
            lowered == "always allow in this session" -> YuyuStrings.t("Always allow in this session")
            lowered in genericNames ||
                lowered == "allow this edit" || lowered == "allow edit" ||
                trimmed == "允许这次修改" || trimmed == "允许一次" -> kindDefault
            else -> visibleRequestSingleLine(trimmed)
        }
        PermissionKind.REJECT_ONCE -> when {
            option.id == "reject_permissions" -> kindDefault
            option.id == "decline" -> localizedPermissionFallback("Deny, and keep going", "拒绝，并继续")
            option.id == "cancel" ->
                localizedPermissionFallback("Deny, and say what to do instead", "拒绝，并说明该怎么做")
            option.id == "other" -> YuyuStrings.t("Something else")
            option.id == "reject" -> when {
                lowered == "keep planning" || lowered == "no, keep planning" ||
                    trimmed == "继续规划" || trimmed == "否，继续规划" ->
                    localizedPermissionFallback("Keep planning", "继续规划")
                lowered == "deny, and say what to do instead" ||
                    lowered == "stop and tell it what to do instead" ||
                    trimmed == "拒绝，并说明该怎么做" ->
                    localizedPermissionFallback("Deny, and say what to do instead", "拒绝，并说明该怎么做")
                lowered in genericNames || trimmed == "拒绝" -> kindDefault
                else -> visibleRequestSingleLine(trimmed)
            }
            lowered == "keep planning" || lowered == "no, keep planning" ||
                trimmed == "继续规划" || trimmed == "否，继续规划" ->
                localizedPermissionFallback("Keep planning", "继续规划")
            lowered == "deny, and keep going" ->
                localizedPermissionFallback("Deny, and keep going", "拒绝，并继续")
            lowered == "deny, and say what to do instead" ||
                lowered == "stop and tell it what to do instead" ||
                trimmed == "拒绝，并说明该怎么做" ->
                localizedPermissionFallback("Deny, and say what to do instead", "拒绝，并说明该怎么做")
            lowered == "something else" -> YuyuStrings.t("Something else")
            lowered in genericNames || trimmed == "拒绝" -> kindDefault
            else -> visibleRequestSingleLine(trimmed)
        }
        PermissionKind.REJECT_ALWAYS -> when {
            option.id == "reject_permissions" || lowered in genericNames || trimmed == "拒绝" -> kindDefault
            else -> visibleRequestSingleLine(trimmed)
        }
    }
}

/** The desktop app's words for each kind of answer. */
internal fun permissionKindLabelKey(kind: PermissionKind): String = when (kind) {
    PermissionKind.ALLOW_ONCE -> "Allow once"
    PermissionKind.ALLOW_ALWAYS -> "Always allow"
    PermissionKind.REJECT_ONCE -> "Deny"
    PermissionKind.REJECT_ALWAYS -> "Always deny"
}

@Composable
internal fun rememberTargetGrantLevel(entry: BotTargetAccessEntry) =
    remember(entry) { mutableStateOf(entry.requestedLevel) }

@Composable
private fun BotTargetAccessRequestBody(
    request: ThreadRequest.BotTargetAccess,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    confirmEnabled: Boolean = true,
) {
    val colors = Palette.colors
    val entry = request.entry
    var selectedLevel by rememberTargetGrantLevel(entry)
    val summary = remember(entry, selectedLevel) { buildBotTargetAccessCardSummary(entry, selectedLevel) }
    if (summary.isHandoff) {
        val review = remember(entry) { HandoffReview(entry) }
        val folds = LocalRequestFolds.current
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            RequestResourceRow(
                icon = YuyuIcon.Bot,
                title = summary.title,
                subtitle = "${summary.scopeLabel} · ${summary.levelLabel}",
            )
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
                        maxLines = if (compact) 4 else 6,
                        style = YuyuType.facts,
                        color = colors.ink,
                        countInFolds = true,
                        handoffReview = review,
                        onExpand = folds?.let { it::openAll },
                    )
                }
            }
            if (review.incomplete) {
                Text(YuyuStrings.t("Preview truncated"), style = YuyuType.tag, color = colors.dangerStrong)
            }
            val showingAll = folds?.any == true
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("decline", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = if (showingAll) YuyuStrings.t("Show all") else YuyuStrings.t("Allow once"),
                    icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Check,
                    enabled = showingAll || review.canAllow,
                    onClick = {
                        if (showingAll) folds?.openAll()
                        else review.payloadFor(entry)?.let { onAnswer("allow_once", it) }
                    },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.mainAnswer().weight(1.3f),
                    compact = compact,
                )
            }
        }
        return
    }
    val registerOnly = entry.registerProjectOnly
    val canPromoteProject = entry.requestedFolder == true &&
        entry.hostId == null &&
        !entry.requestedProjectPath.isNullOrBlank() &&
        !registerOnly
    val subtitle = listOfNotNull(
        summary.hostName?.takeIf { it != summary.title },
        summary.scopeLabel,
    ).joinToString(" · ")
    val scopeIcon = when {
        registerOnly -> YuyuIcon.FolderAdd
        summary.isWholeComputer -> YuyuIcon.Computer
        entry.requestedFolder == true -> YuyuIcon.Folder
        else -> YuyuIcon.FolderOpen
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(colors.subtle)
                .padding(horizontal = 11.dp, vertical = 9.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            YuyuIconView(
                icon = scopeIcon,
                size = 16.dp,
                tint = colors.ink2,
                modifier = Modifier.padding(top = 2.dp),
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = summary.title.ifBlank { YuyuStrings.t("Target access") },
                    style = YuyuType.facts.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    softWrap = true,
                )
                if (subtitle.isNotBlank()) {
                    Text(
                        text = subtitle,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        softWrap = true,
                    )
                }
            }
            com.anzhiyu.yuyucode.android.ui.bots.BotGrantLevelPill(selectedLevel)
        }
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
                    maxLines = if (compact) 2 else 3,
                    style = YuyuType.code.copy(fontSize = 12.sp),
                    color = colors.ink2,
                )
            }
        }
        if (entry.reason.isNotBlank()) RequestReasonQuote(entry.reason)
        summary.projectNote?.let {
            if (entry.requestedLevel != BotGrantLevel.READ) {
                YuyuSegmentedControl(
                    options = BotGrantLevel.upTo(entry.requestedLevel).map { level -> level to BotV2Labels.grantLevelLabel(level) },
                    selected = selectedLevel,
                    onSelect = { selectedLevel = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text(
                text = it, style = YuyuType.facts,
                color = if (summary.preview?.level == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
            )
        }
        val paths = entry.requestedProjectPath?.let { listOf(it) }
        val mode = if (paths != null) BotHostProjectMode.SELECTED_PROJECTS else BotHostProjectMode.ALL_PROJECTS
        val payload = buildMap<String, Any?> {
            put("projectMode", mode)
            if (paths != null) put("projectPaths", paths)
            put("level", selectedLevel)
            summary.preview?.let { put("grantPreview", it) }
        }
        val promotePayload = payload + ("registerProject" to true)
        if (LocalRequestFolds.current?.any == true) {
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("decline", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = YuyuStrings.t("Show all"),
                    icon = YuyuIcon.ChevronDown,
                    onClick = { onAnswer("allow_once", payload) },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.mainAnswer().weight(1.4f),
                    compact = compact,
                )
            }
        } else if (registerOnly) {
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("decline", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = YuyuStrings.t("Add as project & allow"),
                    icon = YuyuIcon.FolderAdd,
                    enabled = confirmEnabled,
                    onClick = { onAnswer("allow_permanent", promotePayload) },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.weight(1.6f),
                    compact = compact,
                )
            }
        } else {
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Decline"),
                    onClick = { onAnswer("decline", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = YuyuStrings.t("Allow once"),
                    enabled = confirmEnabled,
                    onClick = { onAnswer("allow_once", payload) },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.mainAnswer().weight(1f),
                    compact = compact,
                )
                YuyuButton(
                    text = if (canPromoteProject) YuyuStrings.t("Allow folder") else YuyuStrings.t("Always allow"),
                    enabled = confirmEnabled,
                    onClick = { onAnswer("allow_permanent", payload) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
            }
            if (canPromoteProject) {
                YuyuButton(
                    text = YuyuStrings.t("Add as project & allow"),
                    icon = YuyuIcon.FolderAdd,
                    enabled = confirmEnabled,
                    onClick = { onAnswer("allow_permanent", promotePayload) },
                    style = YuyuButtonStyle.Subtle,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier.fillMaxWidth(),
                    compact = compact,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotSshAccessRequestBody(
    request: ThreadRequest.BotSshAccess,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    val summary = remember(entry) { buildBotSshAccessCardSummary(entry) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(colors.subtle)
                .padding(horizontal = 11.dp, vertical = 9.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            YuyuIconView(
                icon = YuyuIcon.Server,
                size = 16.dp,
                tint = if (entry.production) colors.dangerStrong else colors.ink2,
                modifier = Modifier.padding(top = 2.dp),
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = summary.title,
                        style = YuyuType.facts.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        softWrap = true,
                    )
                    if (entry.production) {
                        com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                            text = YuyuStrings.t("Production"),
                            fg = colors.dangerStrong,
                            bg = colors.dangerTint,
                            border = colors.dangerBorder,
                        )
                    }
                }
                if (!summary.endpoint.isNullOrBlank()) {
                    SelectableAsSent(entry.endpoint) {
                        Text(
                            text = summary.endpoint,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink3,
                            softWrap = true,
                        )
                    }
                }
            }
            com.anzhiyu.yuyucode.android.ui.bots.BotSshLevelPill(entry.level)
        }
        if (entry.reason.isNotBlank()) RequestReasonQuote(entry.reason)
        val payload = mapOf<String, Any?>("level" to entry.level)
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Decline"),
                onClick = { onAnswer("decline", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = YuyuStrings.t("Allow once"),
                onClick = { onAnswer("allow_once", payload) },
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.mainAnswer().weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = YuyuStrings.t("Always allow"),
                onClick = { onAnswer("allow_permanent", payload) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
        }
    }
}

@Composable
private fun BotChannelReplyRequestBody(
    request: ThreadRequest.BotChannelReply,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
) {
    val colors = Palette.colors
    val entry = request.entry
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RequestResourceRow(
            icon = YuyuIcon.Send,
            title = entry.chatTitle?.takeIf { it.isNotBlank() } ?: entry.channelTitle,
            subtitle = entry.sendAs,
        )
        BotChannelReplyAskLine(ask = entry.ask, compact = compact)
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
                    maxLines = if (compact) 4 else 8,
                    style = YuyuType.facts,
                    color = colors.ink,
                    countInFolds = true,
                )
            }
        }
        BotChannelReplyFilesSection(files = entry.files.orEmpty(), compact = compact)
        val showingAll = LocalRequestFolds.current?.any == true
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Keep in Kettu"),
                onClick = { onAnswer("keep", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            YuyuButton(
                text = if (showingAll) YuyuStrings.t("Show all") else YuyuStrings.t("Send"),
                onClick = { onAnswer("send", emptyMap()) },
                style = YuyuButtonStyle.Primary,
                icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Send,
                modifier = Modifier.weight(1.2f),
                compact = compact,
            )
        }
    }
}

@Composable
private fun BotWorkRequestBody(
    request: ThreadRequest.BotWorkRequest,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    onOpenSession: (() -> Unit)?,
    note: RequestNote,
) {
    val entry = request.entry
    val subRequest = remember(entry) { resolveBotWorkApprovalSubRequest(entry) }
    val sourceMeta = listOfNotNull(
        entry.workSessionTitle.takeIf { it.isNotBlank() },
        entry.workHostName?.takeIf { it.isNotBlank() },
    ).joinToString(" · ").takeIf { it.isNotBlank() }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (sourceMeta != null) {
            RequestResourceRow(
                icon = YuyuIcon.Bot,
                title = sourceMeta,
                subtitle = null,
            )
        }
        when (subRequest) {
            is ThreadRequest.Permission -> PermissionRequestBody(
                subRequest, compact, onAnswer, false, onOpenSession, note, dock = null,
            )
            is ThreadRequest.Questions -> QuestionsRequestBody(subRequest, compact, onAnswer)
            is ThreadRequest.PlanApproval -> PlanApprovalRequestBody(subRequest, compact, onAnswer, onOpenSession, note)
            is ThreadRequest.Elicitation -> ElicitationRequestBody(subRequest, compact, onAnswer)
            else -> {
                if (!entry.reason.isNullOrBlank()) RequestReasonQuote(entry.reason!!)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BotDeliveryRequestBody(
    request: ThreadRequest.BotDelivery,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    showResourceRow: Boolean = true,
) {
    val colors = Palette.colors
    val entry = request.entry
    val delivery = entry.delivery
    if (!delivery.waits) return
    var confirmDiscard by remember(entry.id, delivery) { mutableStateOf(false) }
    if (confirmDiscard) {
        BotDiscardDialog(
            onDismiss = { confirmDiscard = false },
            onDiscard = { onAnswer("discard", emptyMap()) },
        )
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (showResourceRow) {
            RequestResourceRow(
                icon = YuyuIcon.Bot,
                title = entry.title.ifBlank { entry.projectName },
                subtitle = entry.branch,
            )
        }
        val showBranchTag = !showResourceRow && !entry.branch.isNullOrBlank()
        val hasStats = showBranchTag ||
            (delivery.files ?: 0) > 0 ||
            (delivery.added ?: 0) > 0 ||
            (delivery.removed ?: 0) > 0
        if (hasStats) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (showBranchTag) {
                    val branchLabel = if (!delivery.base.isNullOrBlank()) {
                        "${entry.branch} → ${delivery.base}"
                    } else {
                        entry.branch!!
                    }
                    com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                        text = branchLabel,
                        fg = colors.ink2,
                        bg = colors.subtle,
                    )
                }
                delivery.files?.takeIf { it > 0 }?.let { f ->
                    com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                        text = com.anzhiyu.yuyucode.android.ui.common.filesText(f),
                        fg = colors.ink2,
                        bg = colors.subtle,
                    )
                }
                delivery.added?.takeIf { it > 0 }?.let { a ->
                    com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                        text = "+$a",
                        fg = colors.success,
                        bg = colors.successTint,
                    )
                }
                delivery.removed?.takeIf { it > 0 }?.let { r ->
                    com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                        text = "-$r",
                        fg = colors.dangerStrong,
                        bg = colors.dangerTint,
                    )
                }
            }
        }
        val summary = remember(delivery.summary) { ReplyCard.plain(delivery.summary) }
        if (summary.isNotBlank()) RequestReasonQuote(summary, countInFolds = true)
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Discard"),
                onClick = { confirmDiscard = true },
                style = YuyuButtonStyle.Subtle,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            val resume = delivery.isUnfinished
            if (delivery.canPushPr) {
                YuyuButton(
                    text = YuyuStrings.t("Push PR"),
                    onClick = { onAnswer("push_pr", emptyMap()) },
                    style = if (resume) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                    modifier = if (resume) Modifier.weight(1f) else Modifier.mainAnswer().weight(1f),
                    compact = compact,
                )
            }
            if (resume) {
                YuyuButton(
                    text = YuyuStrings.t("Continue"),
                    onClick = { onAnswer("continue", emptyMap()) },
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.mainAnswer().weight(1.2f),
                    compact = compact,
                )
            } else {
                YuyuButton(
                    text = YuyuStrings.t("Merge"),
                    onClick = { onAnswer("merge", emptyMap()) },
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    compact = compact,
                )
            }
        }
    }
}

/** Confirmation body for a Bot self-management proposal (create, update, delete, or role edit). */
@Composable
private fun BotGrantLevelBadge(
    grant: com.anzhiyu.yuyucode.kit.model.BotGrant,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    when (grant) {
        is com.anzhiyu.yuyucode.kit.model.BotGrant.Ssh -> com.anzhiyu.yuyucode.android.ui.bots.BotSshLevelPill(grant.level, modifier = modifier)
        is com.anzhiyu.yuyucode.kit.model.BotGrant.Project -> com.anzhiyu.yuyucode.android.ui.bots.BotGrantLevelPill(grant.level, modifier = modifier)
        is com.anzhiyu.yuyucode.kit.model.BotGrant.Folder -> com.anzhiyu.yuyucode.android.ui.bots.BotGrantLevelPill(grant.level, modifier = modifier)
        is com.anzhiyu.yuyucode.kit.model.BotGrant.Computer -> com.anzhiyu.yuyucode.android.ui.bots.BotGrantLevelPill(grant.level, modifier = modifier)
        is com.anzhiyu.yuyucode.kit.model.BotGrant.McpTool -> com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
            text = YuyuStrings.t("Always allow"),
            fg = colors.control,
            bg = colors.controlTint,
            modifier = modifier,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotChangeRequestBody(
    request: ThreadRequest.BotChange,
    compact: Boolean,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    onEditFirst: ((com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill) -> Unit)? = null,
    sessionId: String? = null,
    hostState: HostUiState? = null,
    host: HostModel? = null,
) {
    val colors = Palette.colors
    val entry = request.entry
    val fields = entry.bot
    val grants = fields.grants.orEmpty()
    val widerIndices = entry.proposer?.widerGrantIndices.orEmpty().toSet()
    var keepSessions by remember(request.id) { mutableStateOf(fields.keepSessions ?: true) }
    val pairedHosts = host?.app?.state?.collectAsState()?.value?.hosts.orEmpty()
    val grantLookup = remember(hostState, pairedHosts) { BotGrantLookup.from(hostState, pairedHosts) }
    val allCardGrants = remember(entry) { entry.bot.grants.orEmpty() + entry.before?.grants.orEmpty() }
    val missingLookup = remember(entry, grantLookup) {
        val missing = botGrantsMissingLookup(allCardGrants, grantLookup)
        if (entry.sshTargets(grantLookup.selfHostId, grantLookup.sshServers) == null) {
            missing.copy(needsSshServers = true)
        } else missing
    }
    BotGrantLookupRefresher(
        cardKey = request.id,
        hostId = host?.id,
        isOnline = host?.isOnline == true,
        missingLookup = missingLookup,
        onRefreshBotTargets = { host?.refreshBotTargets() ?: Result.failure<Unit>(IllegalStateException("Host unavailable")) },
        onRefreshSshServers = { host?.refreshSshServers() ?: Result.failure<Unit>(IllegalStateException("Host unavailable")) },
    )
    val presentation = remember(entry, grantLookup, hostState?.agentOptions, hostState?.providers) {
        buildBotChangePresentation(
            entry = entry,
            grantLookup = grantLookup,
            resolveModelName = { agentId, model ->
                hostState?.formatModelChoiceLabel(agentId, model)
                    ?: AgentProviderRouting.formatModelChoiceLabel(model)
            },
            resolveEffortName = { agentId, model, effort ->
                hostState?.formatEffortChoiceLabel(agentId, model, effort)
                    ?: AgentProviderRouting.formatEffortChoiceLabel(agentId, model, effort)
            },
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val targetLabel = buildString {
            append(visibleRequestSingleLine(fields.name.ifBlank { YuyuStrings.t("Bot") }))
            if (fields.handle.isNotBlank()) {
                append(" (@${visibleRequestSingleLine(fields.handle)})")
            }
        }
        val subtitleParts = buildList {
            add(
                when (entry.action) {
                    BotChangeEntry.Action.CREATE -> YuyuStrings.t("New (create)")
                    BotChangeEntry.Action.UPDATE -> YuyuStrings.t("Update")
                    BotChangeEntry.Action.DELETE -> YuyuStrings.t("Delete")
                    BotChangeEntry.Action.ROLE_EDIT -> "ROLE.md"
                },
            )
            entry.proposer?.botName?.takeIf { it.isNotBlank() }?.let { proposer ->
                add(YuyuStrings.tf("Proposed by %@", visibleRequestSingleLine(proposer)))
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(modifier = Modifier.weight(1f)) {
                RequestResourceRow(
                    icon = YuyuIcon.Bot,
                    title = targetLabel,
                    subtitle = subtitleParts.joinToString(" · "),
                )
            }
            if (widerIndices.isNotEmpty()) {
                com.anzhiyu.yuyucode.android.ui.bots.BotMiniTag(
                    text = YuyuStrings.t("Wider than proposer"),
                    fg = colors.warning,
                    bg = colors.warningTint,
                    border = colors.warning.copy(alpha = 0.3f),
                )
            }
        }

        if (presentation.incompleteOnPhone) {
            HostBanner(
                text = YuyuStrings.t("Some changes cannot be fully shown on this phone. Review and apply on your computer."),
                icon = YuyuIcon.Alert,
                tone = "warn",
            )
        }

        if (presentation.diffRows.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                presentation.diffRows.forEachIndexed { idx, row ->
                    if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = row.label,
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink3,
                        )
                        if (row.beforeText != null) {
                            Text(
                                text = "${YuyuStrings.t("Before")}: ${row.beforeText}",
                                style = YuyuType.tag,
                                color = colors.ink3,
                                softWrap = true,
                            )
                            Text(
                                text = "${YuyuStrings.t("After")}: ${row.afterText}",
                                style = YuyuType.facts,
                                color = colors.ink,
                                softWrap = true,
                            )
                        } else {
                            ExpandableRequestText(
                                text = row.afterText,
                                maxLines = 3,
                                style = YuyuType.facts,
                                color = colors.ink,
                                countInFolds = true,
                            )
                        }
                    }
                }
            }
        }

        if (presentation.toolRows.isNotEmpty()) {
            val maxTools = 4
            var showAllTools by rememberBotChangeListExpanded(request.id, entry)
            RegisterRequestFold(folded = presentation.toolRows.size > maxTools && !showAllTools) {
                showAllTools = true
            }
            val visibleTools = if (showAllTools) presentation.toolRows else presentation.toolRows.take(maxTools)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Skills & MCP"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink3,
                )
                visibleTools.forEachIndexed { idx, tool ->
                    if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (tool.added) "+ ${tool.kindLabel} · ${tool.label}" else "- ${tool.kindLabel} · ${tool.label}",
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = if (tool.added) colors.ink else colors.dangerStrong,
                                softWrap = true,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        if (!tool.note.isNullOrBlank()) {
                            Text(
                                text = tool.note,
                                style = YuyuType.tag,
                                color = colors.dangerStrong,
                                softWrap = true,
                            )
                        }
                    }
                }
                if (presentation.toolRows.size > maxTools) {
                    Text(
                        text = if (showAllTools) {
                            YuyuStrings.t("Show less")
                        } else {
                            YuyuStrings.tf("Show all %lld", presentation.toolRows.size.toLong())
                        },
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { showAllTools = !showAllTools }
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                    )
                }
            }
        }

        if (presentation.grantDiffRows.isNotEmpty()) {
            val maxGrantDiffs = 4
            var showAllGrantDiffs by rememberBotChangeListExpanded(request.id, entry)
            RegisterRequestFold(folded = presentation.grantDiffRows.size > maxGrantDiffs && !showAllGrantDiffs) {
                showAllGrantDiffs = true
            }
            val visibleGrantDiffs = if (showAllGrantDiffs) {
                presentation.grantDiffRows
            } else {
                presentation.grantDiffRows.take(maxGrantDiffs)
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Resources"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink3,
                )
                visibleGrantDiffs.forEachIndexed { idx, row ->
                    if (idx > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(
                            icon = com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels.grantKindIcon(row.grant),
                            size = 13.dp,
                            tint = if (row.kind == BotChangeGrantRow.Kind.REMOVED) colors.dangerStrong else colors.ink2,
                            modifier = Modifier.padding(top = 3.dp),
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            val titleText = when (row.kind) {
                                BotChangeGrantRow.Kind.ADDED -> "+ ${row.title}"
                                BotChangeGrantRow.Kind.REMOVED -> "- ${row.title}"
                                BotChangeGrantRow.Kind.CHANGED -> row.title
                            }
                            Text(
                                text = titleText,
                                style = if (row.kind == BotChangeGrantRow.Kind.CHANGED) {
                                    YuyuType.facts.copy(fontWeight = FontWeight.Medium)
                                } else {
                                    YuyuType.facts
                                },
                                color = if (row.kind == BotChangeGrantRow.Kind.REMOVED) colors.dangerStrong else colors.ink,
                                softWrap = true,
                            )
                            if (!row.detail.isNullOrBlank()) {
                                Text(
                                    text = row.detail,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                                    color = colors.ink3,
                                    softWrap = true,
                                )
                            }
                            if (row.kind == BotChangeGrantRow.Kind.CHANGED && row.previousGrant != null) {
                                FlowRow(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 2.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    BotGrantLevelBadge(
                                        grant = row.previousGrant,
                                        modifier = Modifier.align(Alignment.CenterVertically),
                                    )
                                    Text(
                                        text = "→",
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                        modifier = Modifier.align(Alignment.CenterVertically),
                                    )
                                    BotGrantLevelBadge(
                                        grant = row.grant,
                                        modifier = Modifier.align(Alignment.CenterVertically),
                                    )
                                }
                            }
                        }
                        if (row.kind != BotChangeGrantRow.Kind.CHANGED) {
                            BotGrantLevelBadge(row.grant)
                        }
                    }
                }
                if (presentation.grantDiffRows.size > maxGrantDiffs) {
                    Text(
                        text = if (showAllGrantDiffs) {
                            YuyuStrings.t("Show less")
                        } else {
                            YuyuStrings.tf("Show all %lld", presentation.grantDiffRows.size.toLong())
                        },
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { showAllGrantDiffs = !showAllGrantDiffs }
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                    )
                }
            }
        }

        if (presentation.showCreateGrantsList && presentation.createGrantRows.isNotEmpty()) {
            var showAllGrants by rememberBotChangeListExpanded(request.id, entry)
            RegisterRequestFold(folded = presentation.createGrantRows.size > 4 && !showAllGrants) { showAllGrants = true }
            val visibleGrants = if (showAllGrants) presentation.createGrantRows else presentation.createGrantRows.take(4)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                visibleGrants.forEachIndexed { idx, row ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(
                            icon = com.anzhiyu.yuyucode.android.ui.bots.BotV2Labels.grantKindIcon(row.grant),
                            size = 13.dp,
                            tint = if (idx in widerIndices) colors.warning else colors.ink2,
                            modifier = Modifier.padding(top = 3.dp),
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(1.dp),
                        ) {
                            Text(
                                text = row.title,
                                style = YuyuType.facts,
                                color = colors.ink,
                                softWrap = true,
                            )
                            if (!row.detail.isNullOrBlank()) {
                                Text(
                                    text = row.detail,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                                    color = colors.ink3,
                                    softWrap = true,
                                )
                            }
                        }
                        BotGrantLevelBadge(row.grant)
                    }
                }
                if (grants.size > 4) {
                    Text(
                        text = if (showAllGrants) {
                            YuyuStrings.t("Show less")
                        } else {
                            YuyuStrings.tf("+%lld more", (grants.size - 4).toLong())
                        },
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { showAllGrants = !showAllGrants }
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                    )
                }
            }
        }

        presentation.roleChange?.let { role ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Role"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink3,
                )
                if (!role.beforeMarkdown.isNullOrBlank()) {
                    Text(
                        text = YuyuStrings.t("Before"),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                    ExpandableRequestText(
                        text = role.beforeMarkdown,
                        maxLines = 4,
                        style = YuyuType.facts,
                        color = colors.ink2,
                        countInFolds = true,
                    )
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    Text(
                        text = YuyuStrings.t("After"),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                if (role.afterMarkdown.isBlank()) {
                    Text(
                        text = YuyuStrings.t("None"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                } else {
                    ExpandableRequestText(
                        text = role.afterMarkdown,
                        maxLines = 4,
                        style = YuyuType.facts,
                        color = colors.ink,
                        countInFolds = true,
                    )
                }
            }
        }

        if (entry.action == BotChangeEntry.Action.DELETE) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .kettuSwitchRow(
                        checked = keepSessions,
                        onCheckedChange = { keepSessions = it },
                    )
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Keep existing sessions"),
                    style = YuyuType.facts,
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                YuyuSwitch(
                    checked = keepSessions,
                    onCheckedChange = { keepSessions = it },
                    decorative = true,
                )
            }
        }

        val confirmStyle = if (entry.action == BotChangeEntry.Action.DELETE) {
            YuyuButtonStyle.Danger
        } else {
            YuyuButtonStyle.Primary
        }
        val confirmText = when (entry.action) {
            BotChangeEntry.Action.CREATE -> YuyuStrings.t("Create")
            BotChangeEntry.Action.UPDATE -> YuyuStrings.t("Apply")
            BotChangeEntry.Action.DELETE -> YuyuStrings.t("Delete")
            BotChangeEntry.Action.ROLE_EDIT -> YuyuStrings.t("Apply")
        }
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Cancel"),
                onClick = { onAnswer("decline", emptyMap()) },
                style = YuyuButtonStyle.Subtle,
                icon = YuyuIcon.Close,
                modifier = Modifier.weight(1f),
                compact = compact,
            )
            if (!presentation.incompleteOnPhone) {
                if (entry.action == BotChangeEntry.Action.CREATE && onEditFirst != null) {
                    YuyuButton(
                        text = YuyuStrings.t("Edit first"),
                        onClick = {
                            onEditFirst(
                                com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill(
                                    name = fields.name,
                                    handle = fields.handle,
                                    description = fields.description,
                                    avatar = fields.avatar,
                                    agentId = fields.agentId,
                                    model = fields.model,
                                    effort = fields.effort,
                                    roleMarkdown = fields.roleMarkdown.orEmpty(),
                                    grants = grants,
                                    changeRequestId = entry.id,
                                    changeSessionId = sessionId,
                                    changeHostId = host?.id,
                                ),
                            )
                        },
                        style = YuyuButtonStyle.Subtle,
                        icon = YuyuIcon.Edit,
                        modifier = Modifier.weight(1.1f),
                        compact = compact,
                    )
                }
                val showingAll = LocalRequestFolds.current?.any == true
                YuyuButton(
                    text = if (showingAll) YuyuStrings.t("Show all") else confirmText,
                    onClick = {
                        val payload = if (entry.action == BotChangeEntry.Action.DELETE) {
                            mapOf("keepSessions" to keepSessions)
                        } else {
                            mapOf("sshTargets" to presentation.sshTargets)
                        }
                        onAnswer("confirm", payload)
                    },
                    style = if (showingAll) YuyuButtonStyle.Primary else confirmStyle,
                    icon = if (showingAll) YuyuIcon.ChevronDown else YuyuIcon.Check,
                    modifier = Modifier.weight(1.3f),
                    compact = compact,
                )
            }
        }
    }
}

/** Compact dock guidance for a blocking inline GenUI card living in the conversation thread. */
@Composable
private fun GenUiRequestBody(
    request: ThreadRequest.GenUi,
    onAnswer: (String, Map<String, Any?>) -> Unit,
    onJumpToEntry: ((String) -> Unit)?,
    onOpenSession: (() -> Unit)?,
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = request.entry.spec?.subtitle?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Complete or dismiss the interactive card in the thread above."),
            style = YuyuType.facts,
            color = colors.ink2,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        AnswerRow {
            YuyuButton(
                text = YuyuStrings.t("Dismiss"),
                style = YuyuButtonStyle.Ghost,
                compact = true,
                onClick = { onAnswer("dismiss", emptyMap()) },
            )
            if (onJumpToEntry != null) {
                YuyuButton(
                    text = YuyuStrings.t("Jump to card"),
                    icon = YuyuIcon.ArrowUp,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    onClick = { onJumpToEntry(request.entry.id) },
                    modifier = Modifier.weight(1f),
                )
            } else if (onOpenSession != null) {
                YuyuButton(
                    text = YuyuStrings.t("Open session"),
                    icon = YuyuIcon.External,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    onClick = onOpenSession,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

// ----------------------------------------------------------------------------
// 19. FileAccess: macOS protected-path access card (read-only options + Not now)
// ----------------------------------------------------------------------------

internal fun fileAccessCategoryLabel(category: FileAccessCategory): String = when (category) {
    FileAccessCategory.OTHER_APP -> YuyuStrings.t("Other apps’ data")
    FileAccessCategory.DESKTOP -> YuyuStrings.t("Desktop")
    FileAccessCategory.DOCUMENTS -> YuyuStrings.t("Documents")
    FileAccessCategory.DOWNLOADS -> YuyuStrings.t("Downloads")
    FileAccessCategory.ICLOUD -> YuyuStrings.t("iCloud Drive")
    FileAccessCategory.VOLUMES -> YuyuStrings.t("External & network volumes")
    FileAccessCategory.MAIL -> YuyuStrings.t("Mail")
    FileAccessCategory.MESSAGES -> YuyuStrings.t("Messages")
    FileAccessCategory.SAFARI -> YuyuStrings.t("Safari")
    FileAccessCategory.PROTECTED -> YuyuStrings.t("macOS protected location")
}

internal fun fileAccessCardTitle(entry: FileAccessEntry, agentName: String?): String {
    val agent = agentName?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("The agent")
    return when {
        entry.hasDirectory -> if (entry.access == FileAccessMode.WRITE) {
            YuyuStrings.tf("%@ needs to edit a folder macOS protects", agent)
        } else {
            YuyuStrings.tf("%@ needs to read a folder macOS protects", agent)
        }
        entry.paths.size > 1 -> if (entry.access == FileAccessMode.WRITE) {
            YuyuStrings.tf("%@ needs to edit files macOS protects", agent)
        } else {
            YuyuStrings.tf("%@ needs to read files macOS protects", agent)
        }
        else -> if (entry.access == FileAccessMode.WRITE) {
            YuyuStrings.tf("%@ needs to edit a file macOS protects", agent)
        } else {
            YuyuStrings.tf("%@ needs to read a file macOS protects", agent)
        }
    }
}

@Composable
internal fun FileAccessFileRow(
    rawPath: String,
    homeDir: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val info = remember(rawPath, homeDir) { describeFileAccessPath(rawPath, homeDir) }
    val categoryLabel = fileAccessCategoryLabel(info.category)
    val locationHead = if (!info.appName.isNullOrBlank()) {
        YuyuStrings.tf("%@’s data", info.appName!!)
    } else {
        categoryLabel
    }
    val subtitle = remember(locationHead, info.crumbs) {
        if (info.crumbs.isEmpty()) locationHead
        else "$locationHead · ${info.crumbs.joinToString(" › ")}"
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(10.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(
            icon = if (info.isDirectory) YuyuIcon.Folder else YuyuIcon.File,
            size = 17.dp,
            tint = colors.ink2,
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = info.name,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(colors.card)
                .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                .padding(horizontal = 7.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Lock, size = 10.dp, tint = colors.ink3)
            Text(
                text = categoryLabel,
                style = YuyuType.tag.copy(fontSize = 11.sp),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
internal fun FileAccessRequestBody(
    entry: FileAccessEntry,
    compact: Boolean,
    hostName: String?,
    agentName: String? = null,
    onDecline: () -> Unit,
) {
    val colors = Palette.colors
    val homeDir = remember(entry.paths) { inferFileAccessHomeDir(entry.paths) }
    val visiblePaths = remember(entry.paths) { entry.paths.take(3) }
    val overflow = (entry.paths.size - visiblePaths.size).coerceAtLeast(0)
    val hostLabel = hostName?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("this Mac")
    val allowSingleFile = entry.access == FileAccessMode.READ && !entry.hasDirectory

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!agentName.isNullOrBlank()) {
            Text(
                text = fileAccessCardTitle(entry, agentName),
                style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                color = colors.ink,
            )
        }
        if (visiblePaths.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                visiblePaths.forEach { raw ->
                    FileAccessFileRow(rawPath = raw, homeDir = homeDir)
                }
                if (overflow > 0) {
                    Text(
                        text = YuyuStrings.tf("and %lld more", overflow),
                        style = YuyuType.tag,
                        color = colors.ink3,
                        modifier = Modifier.padding(start = 4.dp),
                    )
                }
            }
        }
        if (!compact) {
            Text(
                text = YuyuStrings.tf(
                    "This is macOS privacy, not %@’s permission mode: macOS decides which files Kettu can open.",
                    agentName?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("the agent"),
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.attTint)
                .border(0.5.dp, colors.attRing, RoundedCornerShape(10.dp))
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Computer, size = 14.dp, tint = colors.att)
            Text(
                text = YuyuStrings.tf("Finish this on %@: macOS asks there.", hostLabel),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
        }
        if (!compact) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FileAccessOptionSummaryRow(
                    number = "1",
                    title = YuyuStrings.t("Turn on Full Disk Access"),
                    badge = YuyuStrings.t("Recommended"),
                    summary = YuyuStrings.t("Once, in System Settings. Every agent and terminal in Kettu can then open files like this."),
                )
                if (allowSingleFile) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                    FileAccessOptionSummaryRow(
                        number = "2",
                        title = YuyuStrings.t("Allow only this file"),
                        badge = null,
                        summary = YuyuStrings.t("Pick it in Finder. Kettu copies it into this session as a read-only copy."),
                    )
                } else {
                    Text(
                        text = YuyuStrings.t("Writing files or reading folders requires Full Disk Access."),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
            }
        }
        YuyuButton(
            text = YuyuStrings.t("Not now"),
            icon = YuyuIcon.Close,
            style = YuyuButtonStyle.Subtle,
            compact = compact,
            onClick = onDecline,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun FileAccessOptionSummaryRow(
    number: String,
    title: String,
    badge: String?,
    summary: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .padding(top = 1.dp)
                .size(18.dp)
                .clip(CircleShape)
                .background(colors.card)
                .border(0.5.dp, colors.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = number,
                style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink3,
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
                if (badge != null) {
                    YuyuTag(
                        text = badge,
                        color = colors.primaryInk,
                        background = colors.primaryBg,
                    )
                }
            }
            Text(
                text = summary,
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }
    }
}
