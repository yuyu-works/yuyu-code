package com.anzhiyu.yuyucode.android.ui.composer

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key as compositionKey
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionProviderNotice
import com.anzhiyu.yuyucode.android.app.SessionUiState
import com.anzhiyu.yuyucode.android.app.modelOrigin
import com.anzhiyu.yuyucode.android.app.resolvePendingSwitchOptions
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ContextPie
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.LocalRecompositionProbe
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.forSession
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.android.ui.common.ImageViewerDialog
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.shareImage
import com.anzhiyu.yuyucode.android.ui.common.YuyuRaise
import com.anzhiyu.yuyucode.android.ui.common.rememberAskingPress
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.SiteIconBadge
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.yuyuRaised
import com.anzhiyu.yuyucode.android.ui.common.rememberBottomRowHorizontalPadding
import com.anzhiyu.yuyucode.android.ui.common.rememberImeVisibleState
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketIconTile
import com.anzhiyu.yuyucode.android.ui.requests.usesBlockingBottomDock
import com.anzhiyu.yuyucode.android.ui.session.formatRewoundTurnsLabel
import com.anzhiyu.yuyucode.android.voice.VoiceMicButton
import com.anzhiyu.yuyucode.android.voice.VoiceRecordingBar
import com.anzhiyu.yuyucode.android.voice.rememberVoiceInput
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.files
import com.anzhiyu.yuyucode.kit.client.searchMentions
import com.anzhiyu.yuyucode.kit.model.ActiveSpeed
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.BotPermissionMode
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.CardWindow
import com.anzhiyu.yuyucode.kit.model.ComposerChipExtractor
import com.anzhiyu.yuyucode.kit.model.ComposerGitHubChip
import com.anzhiyu.yuyucode.kit.model.ComposerTrayFoldPolicy
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.ModelOrigin
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.GitHubIssue
import com.anzhiyu.yuyucode.kit.model.GitHubReference
import com.anzhiyu.yuyucode.kit.model.IssueLookup
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.kit.model.PastedText
import com.anzhiyu.yuyucode.kit.model.PathFilter
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PlanLimitDisplayMode
import com.anzhiyu.yuyucode.kit.model.PluginMention
import com.anzhiyu.yuyucode.kit.model.PluginMentionDecl
import com.anzhiyu.yuyucode.kit.model.PluginMentionItem
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import com.anzhiyu.yuyucode.kit.model.PluginMentionResult
import com.anzhiyu.yuyucode.kit.model.PluginRefSource
import com.anzhiyu.yuyucode.kit.model.PluginText
import com.anzhiyu.yuyucode.kit.model.PromptCachePhase
import com.anzhiyu.yuyucode.kit.model.PromptSuggestion
import com.anzhiyu.yuyucode.kit.model.PullRequest
import com.anzhiyu.yuyucode.kit.model.ReturnKeyAction
import com.anzhiyu.yuyucode.kit.model.ReturnKeyModifiers
import com.anzhiyu.yuyucode.kit.model.ReturnKeyPolicy
import com.anzhiyu.yuyucode.kit.model.RunningSendMode
import com.anzhiyu.yuyucode.kit.model.SessionBrowserTab
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionUsage
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import com.anzhiyu.yuyucode.android.ui.board.BoardWorkButton
import com.anzhiyu.yuyucode.kit.model.SessionBoardWork
import com.anzhiyu.yuyucode.kit.model.QueuePresentationState
import com.anzhiyu.yuyucode.kit.model.ReplyAnnotation
import com.anzhiyu.yuyucode.kit.model.SlashCommand
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.UnsentMessage
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.activeSpeed
import com.anzhiyu.yuyucode.kit.model.filterMentionBots
import com.anzhiyu.yuyucode.kit.model.latestWorkflow
import com.anzhiyu.yuyucode.kit.model.lengthMs
import com.anzhiyu.yuyucode.kit.model.matchLeadingBotHandoff
import com.anzhiyu.yuyucode.kit.model.mergedWithFileCommands
import com.anzhiyu.yuyucode.kit.model.model
import com.anzhiyu.yuyucode.kit.model.modelName
import com.anzhiyu.yuyucode.kit.model.modelWords
import com.anzhiyu.yuyucode.kit.model.resolvePromptCacheSnapshot
import com.anzhiyu.yuyucode.kit.model.scope
import com.anzhiyu.yuyucode.kit.model.showingPendingModel
import com.anzhiyu.yuyucode.kit.model.shownEffortLabel
import com.anzhiyu.yuyucode.kit.model.stripLeadingBotMention
import com.anzhiyu.yuyucode.kit.model.switches
import com.anzhiyu.yuyucode.kit.yuyu.shownChoiceName
import java.util.Locale
import kotlin.math.roundToInt

// ============================================================================
// 会话底部灰色托盘与白色圆角卡片输入区（1:1 复刻 iOS Composer.swift）
// ============================================================================

/** Character threshold above which pasted text collapses into a text attachment chip. */
private const val PASTE_COLLAPSE_THRESHOLD = 10_000

/**
 * Semantic states for the circular composer action face:
 * - [Idle]: disabled / empty draft (`selected` ground + `disabled` arrow)
 * - [Send], [Queue], [Steer]: active primary action (`primaryBg` ground + `primaryInk` glyph)
 * - [Stop]: active turn cancellation (`inkFill` ground + `onFill` rounded square)
 * - [Sending]: turns until the computer takes what was sent, where nothing else can go meanwhile
 */
enum class SendFace {
    Idle,
    Send,
    Queue,
    Steer,
    Stop,
    Sending,
}

internal data class SendFacePalette(
    val background: Color,
    val foreground: Color,
)

internal fun resolveSendFaceColors(
    face: SendFace,
    colors: YuyuColors,
): SendFacePalette = when (face) {
    SendFace.Idle,
    SendFace.Sending,
    -> SendFacePalette(background = colors.selected, foreground = colors.disabled)
    SendFace.Send,
    SendFace.Queue,
    SendFace.Steer,
    -> SendFacePalette(background = colors.primaryBg, foreground = colors.primaryInk)
    SendFace.Stop -> SendFacePalette(background = colors.inkFill, foreground = colors.onFill)
}

/**
 * Circular composer send / queue / steer / stop face with `160ms` scale + opacity cross-fade
 * between faces. [stopping] while the computer has not answered a Stop.
 */
@Composable
fun ComposerSendFace(
    face: SendFace,
    modifier: Modifier = Modifier,
    size: Dp = 34.dp,
    stopping: Boolean = false,
) {
    val colors = Palette.colors
    val target = resolveSendFaceColors(face = face, colors = colors)
    val bg by animateColorAsState(
        targetValue = target.background,
        animationSpec = tween(durationMillis = 160),
        label = "sendFaceBg",
    )
    val fg by animateColorAsState(
        targetValue = target.foreground,
        animationSpec = tween(durationMillis = 160),
        label = "sendFaceFg",
    )

    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(bg),
        contentAlignment = Alignment.Center,
    ) {
        AnimatedContent(
            targetState = face,
            transitionSpec = {
                (scaleIn(initialScale = 0.8f, animationSpec = tween(160)) + fadeIn(tween(160)))
                    .togetherWith(
                        scaleOut(targetScale = 0.8f, animationSpec = tween(120)) + fadeOut(tween(120)),
                    )
            },
            label = "sendFaceGlyph",
        ) { currentFace ->
            when (currentFace) {
                SendFace.Stop -> if (stopping) {
                    DotMatrix(size = 14.dp, color = fg)
                } else {
                    Box(
                        modifier = Modifier
                            .size(11.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(fg),
                    )
                }
                SendFace.Sending -> DotMatrix(size = 14.dp, color = fg)
                SendFace.Queue -> YuyuIconView(icon = YuyuIcon.Queue, size = 16.dp, tint = fg)
                SendFace.Steer -> YuyuIconView(icon = YuyuIcon.Bolt, size = 16.dp, tint = fg)
                SendFace.Send,
                SendFace.Idle,
                -> YuyuIconView(icon = YuyuIcon.ArrowUp, size = 18.dp, tint = fg)
            }
        }
    }
}

/**
 * Shared concentric `30dp / 25dp` Liquid Glass composer shell:
 * an inner `25.dp` raised input card inset `5.dp` inside a `30.dp` frosted glass outer tray,
 * with an optional [footer] nested cleanly inside the lower tray band when unfolded.
 */
@Composable
fun YuyuGlassComposerTray(
    modifier: Modifier = Modifier,
    folded: Boolean = false,
    footer: (@Composable () -> Unit)? = null,
    fieldContent: @Composable ColumnScope.() -> Unit,
) {
    val colors = Palette.colors
    val outerShape = RoundedCornerShape(30.dp)
    val innerShape = RoundedCornerShape(25.dp)
    val showFooter = !folded && footer != null
    val outerBottomPad by animateDpAsState(
        targetValue = if (showFooter) 0.dp else 5.dp,
        animationSpec = tween(
            durationMillis = if (showFooter) 200 else 180,
            easing = FastOutSlowInEasing,
        ),
        label = "composerTrayBottomPad",
    )

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp)
            .padding(bottom = 2.dp)
            .yuyuGlass(
                shape = outerShape,
                style = YuyuGlassStyle.Tray,
            )
            .padding(bottom = outerBottomPad),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 5.dp, end = 5.dp, top = 5.dp)
                .yuyuRaised(
                    raise = YuyuRaise.Card,
                    shape = innerShape,
                    fill = colors.composerCard,
                    borderColor = colors.line,
                ),
        ) {
            ThemeBackgroundLayer(
                region = YuyuThemeBackgroundRegion.COMPOSER,
                modifier = Modifier.matchParentSize(),
            )
            Column(
                modifier = Modifier.fillMaxWidth(),
                content = fieldContent,
            )
        }
        // 底行状态栏随软键盘开合平滑展开与收起，避免硬切导致落底时突然弹跳
        if (footer != null) {
            AnimatedVisibility(
                visible = !folded,
                enter = expandVertically(
                    animationSpec = tween(durationMillis = 200, easing = FastOutSlowInEasing),
                    expandFrom = Alignment.Top,
                ) + fadeIn(animationSpec = tween(durationMillis = 160)),
                exit = shrinkVertically(
                    animationSpec = tween(durationMillis = 180, easing = FastOutSlowInEasing),
                    shrinkTowards = Alignment.Top,
                ) + fadeOut(animationSpec = tween(durationMillis = 120)),
            ) {
                footer()
            }
        }
    }
}

// The parent has already removed the IME and system insets. Use the remaining
// height at measurement time, including during the keyboard animation.
private fun Modifier.leaveRoomBelow(height: Dp) = layout { measurable, constraints ->
    val available = if (constraints.hasBoundedHeight) {
        (constraints.maxHeight - height.roundToPx()).coerceAtLeast(constraints.minHeight)
    } else {
        constraints.maxHeight
    }
    val child = measurable.measure(constraints.copy(maxHeight = available))
    layout(child.width, child.height) { child.placeRelative(0, 0) }
}

private data class ComposerSessionSlice(
    val state: SessionUiState,
    val hasBlockingPendingRequests: Boolean,
    val hasTurns: Boolean,
)

/**
 * Session bottom Liquid Glass composer tray:
 * - Concentric `30dp` frosted outer tray wrapping a `25dp` input card and nested footer info row
 * - Contextual strips above the tray: Reply instead, offline outbox, queued prompts, switch agent, rewind
 * - Inline attachments, annotations, collapsed pastes, `/` slash commands, and `@` mentions
 * - Action row: `+` tools sheet, permission mode & model capsules, and animated [ComposerSendFace]
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ComposerTray(
    board: SessionBoardWork,
    openBoard: () -> Unit,
    sessionModel: SessionModel,
    host: HostModel,
    onNavigate: (AppRoute) -> Unit,
    onOpenSideChat: (initialQuote: String?) -> Unit,
    modifier: Modifier = Modifier,
    onOpenLink: (String) -> Unit = {},
    applyBottomInsets: Boolean = true,
    topStrip: (@Composable () -> Unit)? = null,
) {
    LocalRecompositionProbe.current?.invoke("ComposerTray")
    val colors = Palette.colors
    val context = LocalContext.current
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()

    val sessionSlice by sessionModel.state.collectSliceAsState(host.id, sessionModel.ref.sessionId) { state ->
        ComposerSessionSlice(
            state = state.copy(
                thread = null,
                threadRevision = 0L,
                entries = state.entries.filterIsInstance<ThreadEntry.User>(),
                olderCursor = null,
                snapshotPlanEntry = null,
            ),
            hasBlockingPendingRequests = state.pendingRequests.any { it.usesBlockingBottomDock },
            hasTurns = state.hasTurns,
        )
    }
    val sessionState = sessionSlice.state
    val hasBlockingPendingRequests = sessionSlice.hasBlockingPendingRequests
    val hasTurns = sessionSlice.hasTurns
    val hostState by host.state.collectSliceAsState(host.id, sessionModel.ref.sessionId) { state ->
        state.forSession(sessionModel.ref.sessionId, includeDescendants = false)
    }
    val appPrefs = host.app?.state?.collectSliceAsState(host.id) {
        Triple(it.planLimitDisplayMode, it.returnToSend, it.runningSendMode)
    }?.value
    val planDisplayMode = appPrefs?.first ?: PlanLimitDisplayMode.USED
    val returnToSend = appPrefs?.second ?: false
    val runningSendMode = appPrefs?.third ?: RunningSendMode.QUEUE

    val view = sessionState.sessionView
    val summary = sessionState.summary
    val agentId = view?.agentId ?: summary?.agentId ?: "claude-code"
    val projectFolder = summary?.folder ?: view?.projectPath ?: ""
    val options = remember(
        sessionState.configOptions,
        sessionState.effectiveProvider,
        sessionState.baseProvider,
        sessionState.pendingConfigPicks,
        sessionState.pendingSwitchAgentId,
        agentId,
        hostState.providers,
        hostState.agentOptions,
    ) {
        sessionState.resolvedConfigOptions(hostState.providers, hostState.agentOptions)
    }
    val isRunning = sessionState.isRunning
    val isOnline = host.isOnline
    val isArchived = summary?.archivedAt != null || hostState.isSessionArchived(sessionState.ref.sessionId)
    val workflowRuns = remember(hostState.tasks, sessionState.ref.sessionId) {
        latestWorkflow(hostState.tasks, sessionState.ref.sessionId)?.status == TaskStatus.RUNNING
    }
    val isBotSession = view?.origin == SessionOrigin.BOT_MAIN ||
        summary?.isBotMain == true ||
        view?.bot?.role == BotSessionRef.Role.MAIN ||
        summary?.isBotWork == true

    // Pending agent switch binds model, effort, speed, and mode controls to the target agent.
    val rawSwitchTargetId = sessionState.pendingSwitchAgentId?.takeIf { it.isNotBlank() }
    val switchTargetId = rawSwitchTargetId?.takeIf { it != agentId }
    val effectiveAgentId = switchTargetId ?: agentId
    // A handoff to another account of the same agent starts afresh too, so its options are staged alike.
    val stagedAgentId = switchTargetId ?: agentId.takeIf { it == rawSwitchTargetId }
    val activeProvider = sessionState.effectiveProvider
    val activeProviderRecord = remember(activeProvider, hostState.providers) {
        activeProvider?.let { ap -> hostState.providers.firstOrNull { it.id == ap.providerId } }
    }
    val activeProviderModelName = remember(activeProvider, activeProviderRecord) {
        activeProvider?.let { ap ->
            val entry = activeProviderRecord?.models?.firstOrNull { it.id == ap.model }
            AgentProviderRouting.displayModelName(ap.model, entry?.name)
        }
    }
    var loadingSwitchOptions by remember(host.id, switchTargetId, isOnline) {
        mutableStateOf(
            switchTargetId != null &&
                isOnline &&
                hostState.agentOptions.none { it.agentId == switchTargetId },
        )
    }
    var switchOptionsLoadFailed by remember(host.id, switchTargetId, isOnline) {
        mutableStateOf(false)
    }
    val pendingSwitchConfig = remember(
        stagedAgentId,
        sessionState.pendingSwitchOptions,
        activeProvider,
        hostState.providers,
        hostState.agentOptions,
    ) {
        if (stagedAgentId != null) {
            hostState.served(
                options = resolvePendingSwitchOptions(
                    targetAgentId = stagedAgentId,
                    pendingPicks = sessionState.pendingSwitchOptions,
                    agentOptions = hostState.agentOptions,
                ),
                provider = activeProvider,
                agentId = stagedAgentId,
                picks = sessionState.pendingSwitchOptions,
            )
        } else {
            emptyList()
        }
    }
    val effectiveOptions = remember(pendingSwitchConfig, switchTargetId, options) {
        pendingSwitchConfig.ifEmpty { if (switchTargetId != null) emptyList() else options.showingPendingModel() }
    }

    val sessionModelOption = remember(options) {
        options.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    }
    val modeOption = remember(effectiveOptions) {
        effectiveOptions.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    }
    val modelOption = remember(effectiveOptions) {
        effectiveOptions.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    }
    val effortOption = remember(effectiveOptions) {
        effectiveOptions.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean }
    }
    val activeSpeed = remember(effectiveOptions) { effectiveOptions.activeSpeed() }
    val ultracodeOn = remember(effectiveOptions) {
        effectiveOptions.switches().any {
            it.id.contains("ultra", ignoreCase = true) && it.isBooleanOn
        }
    }

    var previewingImages by remember(sessionState.ref.sessionId) {
        mutableStateOf<ComposerViewerState?>(null)
    }

    LaunchedEffect(
        sessionState.attachments,
        sessionState.uploadingAttachments,
        sessionState.attachmentPreviewUris,
        previewingImages,
    ) {
        val open = previewingImages ?: return@LaunchedEffect
        val next = reconcileComposerViewerState(
            current = open,
            attachments = sessionState.attachments,
            uploading = sessionState.uploadingAttachments,
            localPreviewUris = sessionState.attachmentPreviewUris,
            resolveCompletedAttachment = { localId ->
                sessionModel.completedAttachmentForUpload(localId)
            },
        )
        if (next != open) {
            previewingImages = next
        }
    }

    // 弹窗与菜单开关状态
    var showModelPicker by remember { mutableStateOf(false) }
    var showModePicker by remember { mutableStateOf(false) }
    var showSessionInfo by remember { mutableStateOf(false) }
    var showPlusSheet by remember { mutableStateOf(false) }
    var showFilePickerSheet by remember { mutableStateOf(false) }
    var showCommandsSheet by remember { mutableStateOf(false) }
    var showHistorySheet by remember { mutableStateOf(false) }
    var queuePresentation by rememberSaveable(
        sessionState.ref,
        stateSaver = Saver<QueuePresentationState, Boolean>({ it.expanded }, { QueuePresentationState(it) }),
    ) {
        mutableStateOf(QueuePresentationState(expanded = false))
    }
    LaunchedEffect(sessionState.ref, sessionState.queuedPrompts.size) {
        queuePresentation = queuePresentation.onQueueSizeChanged(sessionState.queuedPrompts.size)
    }

    // 项目文件缓存（供 @ 提及模糊搜索使用）
    var projectFiles by remember(projectFolder) { mutableStateOf<List<String>>(emptyList()) }
    var projectFilesLoaded by remember(projectFolder) { mutableStateOf(false) }
    var loadingProjectFiles by remember(projectFolder) { mutableStateOf(false) }

    fun ensureProjectFilesLoaded() {
        if (projectFilesLoaded || loadingProjectFiles || projectFolder.isBlank() || !isOnline) return
        loadingProjectFiles = true
        scope.launch {
            runCatching { host.client.files(projectFolder) }
                .onSuccess { list ->
                    projectFiles = list.paths
                    projectFilesLoaded = true
                }
            loadingProjectFiles = false
        }
    }

    // Multi-select photo library and document pickers
    fun uploadPickedUris(uris: List<Uri>, mode: AttachmentPickMode) {
        if (uris.isEmpty()) return
        val appContext = context.applicationContext
        val requests = buildPickedUriUploadRequests(appContext, uris, mode)
        sessionModel.attachPicked(
            requests = requests,
            onAdded = { haptics.contextClick() },
        )
    }

    val attachmentPickers = rememberMultiAttachmentPickers(
        onImagesPicked = { uris -> uploadPickedUris(uris, AttachmentPickMode.IMAGE) },
        onFilesPicked = { uris -> uploadPickedUris(uris, AttachmentPickMode.FILE) },
        onLauncherUnavailable = { msg -> host.reportActionError(msg) },
    )
    val cameraPicker = rememberCameraAttachmentPicker(
        onPhotoCaptured = { uri, cleanup ->
            val appContext = context.applicationContext
            sessionModel.attachPicked(
                requests = listOf(buildCameraUploadRequest(appContext, uri, cleanup)),
                onAdded = { haptics.contextClick() },
            )
        },
        onError = { msg -> host.reportActionError(msg) },
    )

    // 显式维护 TextFieldValue（含选区与 IME composing），并在外部草稿变化时当帧同步，避免 1 帧滞后与光标停留在旧前缀
    val rawDraft = sessionState.draft
    val editorFocusRequester = remember { FocusRequester() }
    var textFieldValue by remember(sessionState.ref.sessionId) {
        mutableStateOf(programmaticDraftValue(rawDraft))
    }
    val draftSync = reconcileComposerDraft(
        current = textFieldValue,
        composedDraft = rawDraft,
        latestModelDraft = sessionModel.state.value.draft,
    )
    val effectiveTextFieldValue = draftSync.value
    if (draftSync.shouldCommit) {
        SideEffect {
            textFieldValue = draftSync.value
        }
    }
    val draft = effectiveTextFieldValue.text
    var asksSeen by remember(sessionState.ref.sessionId) { mutableIntStateOf(sessionState.composerAsks) }
    LaunchedEffect(sessionState.composerAsks) {
        if (sessionState.composerAsks == asksSeen) return@LaunchedEffect
        asksSeen = sessionState.composerAsks
        runCatching { editorFocusRequester.requestFocus() }
    }

    fun applyProgrammaticDraftValue(nextValue: TextFieldValue, requestFocus: Boolean = false) {
        textFieldValue = nextValue
        sessionModel.updateDraft(nextValue.text)
        if (requestFocus) {
            runCatching { editorFocusRequester.requestFocus() }
        }
    }

    fun applyProgrammaticDraft(nextText: String, requestFocus: Boolean = false) {
        applyProgrammaticDraftValue(programmaticDraftValue(nextText), requestFocus = requestFocus)
    }

    // 合并 Agent 自带命令与主机 Kettu 命令，并按当前光标位置解析活跃的 `/` 触发段
    val availableCommands = remember(view?.commands, hostState.kettuCommands) {
        view?.commands.orEmpty().mergedWithFileCommands(hostState.kettuCommands)
    }
    val activeSlashTrigger = remember(effectiveTextFieldValue, availableCommands) {
        findActiveSlashTrigger(effectiveTextFieldValue, availableCommands)
    }
    LaunchedEffect(activeSlashTrigger != null, isOnline, host.id) {
        if (activeSlashTrigger != null && isOnline) {
            host.refreshYuyuCommands()
        }
    }
    val inlineCommands = remember(activeSlashTrigger, availableCommands) {
        val trigger = activeSlashTrigger ?: return@remember emptyList()
        filterSlashCommands(availableCommands, trigger.query, limit = 8)
    }

    val inlineAtToken = remember(draft) { extractTrailingAtQuery(draft) }
    val pluginMentionSources = hostState.pluginMentionSources
    val sessionBrowserTabs = hostState.browserTabsBySession[sessionState.ref.sessionId].orEmpty()
    var pluginMentionGroups by remember(host.id) { mutableStateOf<List<PluginMentionGroup>>(emptyList()) }
    var loadingPluginMentions by remember(host.id) { mutableStateOf(false) }

    LaunchedEffect(inlineAtToken, isOnline) {
        if (inlineAtToken != null) {
            ensureProjectFilesLoaded()
            if (isOnline) {
                host.refreshBrowserTabs(sessionState.ref.sessionId)
                if (hostState.pluginRefSources.isEmpty()) {
                    host.refreshPluginRefs()
                }
            }
        }
    }

    LaunchedEffect(inlineAtToken, isOnline, pluginMentionSources) {
        val query = inlineAtToken
        if (query == null || !isOnline || pluginMentionSources.isEmpty()) {
            pluginMentionGroups = emptyList()
            loadingPluginMentions = false
            return@LaunchedEffect
        }
        loadingPluginMentions = true
        delay(180L)
        val results = coroutineScope {
            pluginMentionSources.map { (plugin, source) ->
                async {
                    try {
                        when (val res = host.client.searchMentions(plugin.pluginId, source.id, query)) {
                            is PluginMentionResult.Found -> PluginMentionGroup(
                                plugin = plugin,
                                source = source,
                                items = res.items,
                            )
                            is PluginMentionResult.Failed -> PluginMentionGroup(
                                plugin = plugin,
                                source = source,
                                items = emptyList(),
                                failure = res.error.code,
                            )
                        }
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        PluginMentionGroup(
                            plugin = plugin,
                            source = source,
                            items = emptyList(),
                            failure = "unavailable",
                        )
                    }
                }
            }.awaitAll()
        }
        pluginMentionGroups = results
        loadingPluginMentions = false
    }

    val visiblePluginGroups = remember(pluginMentionGroups) {
        pluginMentionGroups.filter { it.items.isNotEmpty() || it.failure != null }
    }
    val inlineMentionBots = remember(inlineAtToken, hostState.bots, isBotSession) {
        val q = inlineAtToken ?: return@remember emptyList()
        if (isBotSession) emptyList() else filterMentionBots(hostState.bots, q, limit = 6)
    }
    val leadingBotHandoff = remember(draft, hostState.bots, isBotSession) {
        if (isBotSession) null else matchLeadingBotHandoff(draft, hostState.bots, requireDelimiter = true)
    }
    val hasBotHandoffBody = remember(
        leadingBotHandoff,
        sessionState.pasted,
        sessionState.annotations,
        sessionState.pendingFiles,
    ) {
        val h = leadingBotHandoff ?: return@remember false
        h.body.isNotBlank() ||
            sessionState.pasted.isNotEmpty() ||
            sessionState.annotations.isNotEmpty() ||
            sessionState.pendingFiles.isNotEmpty()
    }
    val inlineBrowserTabs = remember(inlineAtToken, sessionBrowserTabs) {
        val q = inlineAtToken ?: return@remember emptyList()
        sessionBrowserTabs.filter { it.matches(q) }.take(6)
    }
    val inlineMentionFiles = remember(inlineAtToken, projectFiles) {
        val q = inlineAtToken ?: return@remember emptyList()
        if (projectFiles.isEmpty()) emptyList()
        else if (q.isEmpty()) projectFiles.take(8)
        else PathFilter.filter(q, projectFiles, 8).matches.map { it.path }
    }

    // Extract inline GitHub PR/Issue URLs from the draft and lazily resolve titles/states.
    val draftGitHubChips = remember(draft) { ComposerChipExtractor.extractGitHubLinks(draft) }
    val gitHubLookups = remember(host.id) { mutableStateMapOf<String, IssueLookup>() }
    LaunchedEffect(draftGitHubChips, isOnline) {
        if (!isOnline || draftGitHubChips.isEmpty()) return@LaunchedEffect
        draftGitHubChips.forEach { chip ->
            if (chip.key !in gitHubLookups) {
                launch {
                    host.lookupGitHubIssue(chip.rawUrl)?.let { resolved ->
                        gitHubLookups[chip.key] = resolved
                    }
                }
            }
        }
    }

    // 合并历史发送记录（本机历史 + 会话已有用户消息）
    val combinedHistory = remember(sessionState.sentHistory, sessionState.entries) {
        combineComposerHistory(sessionState.sentHistory, sessionState.entries)
    }

    // 当前会话原智能体（上下文、流式插话与 Prompt 缓存归属始终保持原智能体）
    val currentAgent = remember(agentId, hostState.agents) {
        hostState.agents.firstOrNull { it.id == agentId }
    }
    val composerAgent = remember(effectiveAgentId, hostState.agents) {
        hostState.agents.firstOrNull { it.id == effectiveAgentId }
    }

    val promptCacheSnapshot = remember(view, summary, currentAgent?.account, hostState.clockOffsetMs) {
        resolvePromptCacheSnapshot(
            session = view,
            summary = summary,
            account = currentAgent?.account,
            clockOffsetMs = hostState.clockOffsetMs,
        )
    }
    var cacheNowMs by remember(promptCacheSnapshot.expiry) {
        mutableLongStateOf(System.currentTimeMillis())
    }
    LaunchedEffect(promptCacheSnapshot.expiry) {
        val expiry = promptCacheSnapshot.expiry ?: return@LaunchedEffect
        while (true) {
            val now = System.currentTimeMillis()
            cacheNowMs = now
            val waitMs = nextPromptCacheTickDelayMs(expiry, now) ?: break
            delay(waitMs)
        }
    }
    var dismissedExpiredCacheAtMs by remember(sessionState.ref.sessionId) { mutableStateOf<Long?>(null) }
    var summarizeBeforeExpiredSend by remember(sessionState.ref.sessionId) { mutableStateOf(false) }

    // 计算当前是否可发送
    val hasPayload = if (leadingBotHandoff != null) hasBotHandoffBody else sessionState.hasDraftPayload
    val uploading = sessionState.uploading > 0
    val supportsSteering = remember(agentId, hostState.agents) {
        hostState.agents.firstOrNull { it.id == agentId }?.capabilities?.steering == true
    }
    val effectiveRunningMode = runningSendMode.effectiveMode(supportsSteering = supportsSteering)
    val steersByDefault = effectiveRunningMode == RunningSendMode.STEER

    val expiredCacheExpiry = promptCacheSnapshot.expiry?.takeIf {
        it.phaseAt(cacheNowMs) == PromptCachePhase.EXPIRED
    }
    val cachePopShown = expiredCacheExpiry != null &&
        dismissedExpiredCacheAtMs != expiredCacheExpiry.expiresAtMs &&
        hasPayload &&
        switchTargetId == null &&
        !isRunning &&
        !isArchived &&
        isOnline &&
        promptCacheSnapshot.cachedContextTokens > 0

    fun maybeSummarizeAndSend(runningMode: RunningSendMode?, steerNow: Boolean) {
        val shouldSummarize = summarizeBeforeExpiredSend && cachePopShown && switchTargetId == null && !isRunning
        summarizeBeforeExpiredSend = false
        if (shouldSummarize) {
            expiredCacheExpiry?.let { dismissedExpiredCacheAtMs = it.expiresAtMs }
            val hasCompact = availableCommands.any { it.name == "compact" }
            if (hasCompact) {
                scope.launch {
                    runCatching {
                        host.sendOnce.send("compact", sessionState.ref.sessionId, listOf("/compact")) { requestId ->
                            host.client.queue(
                                sessionState.ref.sessionId,
                                listOf(UserContent.Text("/compact")),
                                requestId = requestId,
                            )
                        }
                    }
                    sessionModel.send(runningMode = RunningSendMode.QUEUE)
                }
                return
            }
            val trimmed = sessionModel.state.value.draft.trim()
            if (trimmed.isNotEmpty()) {
                applyProgrammaticDraft("First summarize the earlier conversation concisely, then handle this request:\n\n$trimmed")
            }
        }
        if (runningMode != null) {
            sessionModel.send(runningMode = runningMode)
        } else {
            sessionModel.send(steerNow = steerNow)
        }
    }

    fun dispatchSend(steerNow: Boolean = false) {
        if (!hasPayload || isArchived || uploading) return
        maybeSummarizeAndSend(runningMode = null, steerNow = steerNow)
    }

    fun dispatchDefaultSend() {
        // Voice can populate an empty draft and send it in the same frame.
        val current = sessionModel.state.value
        if (!current.hasDraftPayload || isArchived || current.uploading > 0) return
        if (isRunning) {
            sessionModel.send(runningMode = runningSendMode)
        } else {
            maybeSummarizeAndSend(runningMode = null, steerNow = false)
        }
    }

    val voice = compositionKey(sessionModel, isArchived) {
        rememberVoiceInput(
            host.app, isSample = host.channel is FixtureChannel, draftHostOnline = isOnline,
            draft = VoiceDraft(host, { sessionModel.state.value.draft }, sessionModel::saveInterruptedVoice),
        ) { text, send ->
            if (!sessionModel.isScopeActive) return@rememberVoiceInput
            val next = insertVoiceTranscript(effectiveTextFieldValue, text, sessionModel.state.value.draft)
                ?: return@rememberVoiceInput
            applyProgrammaticDraftValue(next)
            if (send) dispatchDefaultSend()
        }
    }

    fun openModelPicker() {
        showModelPicker = true
        val targetId = switchTargetId
        if (targetId != null &&
            switchOptionsLoadFailed &&
            isOnline &&
            !loadingSwitchOptions &&
            hostState.agentOptions.none { it.agentId == targetId }
        ) {
            loadingSwitchOptions = true
            switchOptionsLoadFailed = false
            scope.launch {
                var failed = false
                try {
                    failed = host.refreshAgentOptions().isFailure
                } finally {
                    loadingSwitchOptions = false
                    switchOptionsLoadFailed = failed &&
                        host.isOnline &&
                        host.state.value.agentOptions.none { it.agentId == targetId }
                }
            }
        }
    }

    // 待切换智能体时若本地尚未缓存目标智能体的启动配置，在线拉取一次以供模型/推理强度选择与限额池匹配
    LaunchedEffect(host.id, switchTargetId, isOnline, hostState.agentOptions) {
        val targetId = switchTargetId ?: run {
            loadingSwitchOptions = false
            switchOptionsLoadFailed = false
            return@LaunchedEffect
        }
        if (isOnline && hostState.agentOptions.none { it.agentId == targetId }) {
            loadingSwitchOptions = true
            switchOptionsLoadFailed = false
            var failed = false
            try {
                failed = host.refreshAgentOptions().isFailure
            } finally {
                if (isActive) {
                    loadingSwitchOptions = false
                    switchOptionsLoadFailed = failed &&
                        host.isOnline &&
                        host.state.value.agentOptions.none { it.agentId == targetId }
                }
            }
        } else {
            loadingSwitchOptions = false
            switchOptionsLoadFailed = false
        }
    }
    val usage = sessionState.sessionUsage

    val imeVisible by rememberImeVisibleState()
    // 底行仅在屏幕底部圆角安全区展示，固定使用收起态水平圆角安全距，防止退场动画期间水平横跳
    val footerHorizontalPadding = rememberBottomRowHorizontalPadding(
        minBottomWhenNoNavBar = 14.dp,
        baseHorizontal = 18.dp,
        imeVisible = false,
    )
    val trayFooterHorizontalPadding = (footerHorizontalPadding - 8.dp).coerceAtLeast(14.dp)
    val foldFooterForSoftIme = ComposerTrayFoldPolicy.shouldFoldFooter(softImeVisible = imeVisible)
    val density = LocalDensity.current

    ComposerBottomBackdrop(
        modifier = modifier.fillMaxWidth(),
        fadeHeight = 16.dp,
        surfaceColor = colors.app,
        applyBottomInsets = applyBottomInsets,
    ) {

        // 1. 「Reply instead」返回请求卡片提示条
        AnimatedVisibility(
            visible = sessionState.replyInsteadMode && hasBlockingPendingRequests,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.attTint)
                    .clickable { sessionModel.setReplyInstead(false) }
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Reply, size = 14.dp, tint = colors.att)
                Text(
                    text = YuyuStrings.t("Replying instead of answering request"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.att,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = YuyuStrings.t("Back to card"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
            }
        }

        // 2. 离线待发队列条
        AnimatedVisibility(
            visible = sessionState.unsent.isNotEmpty() || sessionState.slowSends.isNotEmpty(),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            UnsentMessagesStrip(
                messages = sessionState.unsent,
                sending = sessionState.slowSends,
                agentName = { id -> hostState.agents.firstOrNull { it.id == id }?.name ?: id },
                isOnline = isOnline,
                onSendNow = { sessionModel.flushOfflineOutbox() },
                onRetry = { sessionModel.retryUnsent(it) },
                onEdit = { sessionModel.editUnsent(it) },
                onRemove = { sessionModel.removeUnsent(it) },
            )
        }

        val hasSecondaryChips = sessionState.hasContextChips || draftGitHubChips.isNotEmpty()
        val draftLine = with(density) { 26.sp.toDp().coerceAtLeast(26.dp) }
        val fieldMinimum = 40.dp + 8.dp + draftLine + if (hasSecondaryChips) 40.dp else 0.dp
        val hasCards = sessionState.attachments.isNotEmpty() || uploading
        // Tray and card padding (33dp), then one attachment row and its gap if present.
        val trayMinimum = 33.dp + fieldMinimum + if (hasCards) 72.dp else 0.dp
        Column(
            modifier = Modifier.fillMaxWidth().leaveRoomBelow(trayMinimum).verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val shareHeader = sessionState.queuedPrompts.isNotEmpty() &&
                (view?.queuePaused == true || (sessionState.queuedPrompts.size > 1 && queuePresentation.expanded))
            if (!shareHeader) BoardWorkButton(board, imeVisible, openBoard, Modifier.fillMaxWidth())

            // 3. Message queue preview above the composer (default collapsed, expand on tap).
            AnimatedVisibility(
                visible = sessionState.queuedPrompts.isNotEmpty(),
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut(),
            ) {
                QueuedPromptsStrip(
                    board = board,
                    openBoard = openBoard,
                    prompts = sessionState.queuedPrompts,
                    paused = view?.queuePaused == true,
                    isRunning = sessionState.isRunning,
                    expanded = queuePresentation.expanded,
                    imeVisible = imeVisible,
                    sendingPromptId = sessionState.sendingQueuedPromptId,
                    supportsQueueReorder = hostState.supportsQueueReorder,
                    ownDeviceName = hostState.deviceName,
                    sessionTitleLookup = { sid -> host.sessionSummary(sid)?.title },
                    onToggleExpanded = { queuePresentation = queuePresentation.toggle() },
                    onCollapse = { queuePresentation = queuePresentation.collapse() },
                    onResumeQueue = { sessionModel.resumeQueue() },
                    onSendNow = { sessionModel.sendQueuedNow(it) },
                    onEditPrompt = { sessionModel.editQueuedPrompt(it) },
                    onRemovePrompt = { sessionModel.removeQueuedPrompt(it) },
                    onReorderPrompt = { plan, onSettled -> sessionModel.moveQueuedPrompt(plan, onSettled) },
                )
            }
        }

        // 3.9 Pending next-turn or handoff provider switch banner
        val providerNotice = sessionState.providerSwitchNotice
        AnimatedVisibility(
            visible = providerNotice != null && switchTargetId == null &&
                (providerNotice.mode != SessionProviderNotice.Mode.HANDOFF || sessionState.switchWaits),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (providerNotice != null) {
                ProviderSwitchBanner(
                    agentId = effectiveAgentId,
                    notice = providerNotice,
                    onUndo = { sessionModel.undoProviderSwitch() },
                )
            }
        }

        // 4. 换 Agent 确认横幅（含目标模型与推理强度摘要、Summarize context 开关与取消按钮）
        AnimatedVisibility(
            visible = switchTargetId != null && sessionState.switchWaits,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (switchTargetId != null) {
                val targetName = hostState.agents.firstOrNull { it.id == switchTargetId }?.name ?: switchTargetId
                val targetSummary = remember(pendingSwitchConfig, hostState, activeProvider, activeProviderModelName) {
                    formatPendingSwitchConfigSummary(
                        options = pendingSwitchConfig,
                        origin = hostState.modelOrigin(switchTargetId, activeProvider, pendingSwitchConfig)?.text,
                        providerModel = activeProviderModelName,
                    )
                }
                SwitchAgentBanner(
                    targetAgentId = switchTargetId,
                    targetAgentName = targetName,
                    modelSummary = targetSummary,
                    loadingOptions = loadingSwitchOptions,
                    summarize = sessionState.summarizeBeforeSwitch,
                    onPickModel = {
                        haptics.contextClick()
                        openModelPicker()
                    },
                    onToggleSummarize = { sessionModel.setSummarizeBeforeSwitch(it) },
                    onCancel = { sessionModel.cancelAgentSwitch() },
                )
            }
        }

        AnimatedVisibility(
            visible = sessionState.handingOver,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            HandoverBanner(
                agentId = effectiveAgentId,
                name = providerNotice?.let { modelWords(it.targetOrigin, it.targetModelName) }
                    ?: hostState.agents.firstOrNull { it.id == effectiveAgentId }?.name ?: effectiveAgentId,
                slowNotice = hostState.slowNotice,
            )
        }

        // 4.1. Pending permission mode switch banner (matches Desktop ModeSwitchStrip)
        val pendingMode = if (switchTargetId == null) modeOption?.pending else null
        AnimatedVisibility(
            visible = pendingMode != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            val activeModeOption = modeOption
            if (pendingMode != null && activeModeOption != null) {
                ModeSwitchBanner(
                    agentId = effectiveAgentId,
                    option = activeModeOption,
                    pending = pendingMode,
                    onCancel = if (pendingMode.wait != ConfigOption.PendingWait.RESTARTING) {
                        {
                            haptics.contextClick()
                            sessionModel.setConfigOption(activeModeOption.id, activeModeOption.value)
                        }
                    } else {
                        null
                    },
                )
            }
        }

        // 4.2. Leading `@<handle>` Bot handoff banner (regular sessions only)
        AnimatedVisibility(
            visible = leadingBotHandoff != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            val handoff = leadingBotHandoff
            if (handoff != null) {
                BotHandoffBanner(
                    bot = handoff.bot,
                    host = host,
                    onCancel = {
                        haptics.contextClick()
                        applyProgrammaticDraft(
                            stripLeadingBotMention(draft, handoff.bot.handle),
                            requestFocus = true,
                        )
                    },
                )
            }
        }

        // 4.5. Pending Edit from here banner showing set-aside turns and Put back action.
        val rewound = sessionState.rewound
        AnimatedVisibility(
            visible = rewound != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (rewound != null) {
                RewoundBanner(
                    turns = rewound.turns,
                    busy = sessionState.puttingBack || !isOnline || isArchived,
                    onPutBack = {
                        haptics.contextClick()
                        sessionModel.putBackRewound()
                    },
                )
            }
        }

        // 5. 内联 `/` 斜杠命令补全浮层
        AnimatedVisibility(
            visible = inlineCommands.isNotEmpty(),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            InlineSlashCommandPopup(
                commands = inlineCommands,
                onPick = { cmd ->
                    applyProgrammaticDraftValue(
                        applySlashCommandSelection(
                            current = effectiveTextFieldValue,
                            chosen = cmd,
                            availableCommands = availableCommands,
                            trigger = activeSlashTrigger,
                        ),
                    )
                    haptics.contextClick()
                },
            )
        }

        // 6. Inline `@` mention popup (Bots + browser tabs + project files + installed plugin mention sources)
        AnimatedVisibility(
            visible = inlineAtToken != null &&
                (inlineMentionBots.isNotEmpty() || inlineBrowserTabs.isNotEmpty() || inlineMentionFiles.isNotEmpty() || visiblePluginGroups.isNotEmpty() || loadingProjectFiles || loadingPluginMentions),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            InlineMentionFilesPopup(
                host = host,
                bots = inlineMentionBots,
                browserTabs = inlineBrowserTabs,
                paths = inlineMentionFiles,
                pluginGroups = visiblePluginGroups,
                loading = loadingProjectFiles || loadingPluginMentions,
                onPickBot = { pickedBot ->
                    applyProgrammaticDraft(
                        replaceTrailingAtQuery(draft, "@${pickedBot.handle} "),
                        requestFocus = true,
                    )
                    haptics.contextClick()
                },
                onPickBrowserTab = { tab ->
                    applyProgrammaticDraft(replaceTrailingAtQuery(draft, "${tab.mentionToken} "))
                    sessionModel.addPageMention(tab)
                    haptics.contextClick()
                },
                onPickFile = { path ->
                    applyProgrammaticDraft(replaceTrailingAtQuery(draft, "@$path "))
                    sessionModel.addSharedFile(path)
                    haptics.contextClick()
                },
                onPickPlugin = { group, item ->
                    val ref = group.toRef(item)
                    applyProgrammaticDraft(replaceTrailingAtQuery(draft, "@${ref.word} "))
                    sessionModel.addPluginMention(ref)
                    haptics.contextClick()
                },
            )
        }

        // 6.5 Prompt cache expired notice with optional "Summarize first" toggle (matches iOS CacheExpiredPop)
        AnimatedVisibility(
            visible = cachePopShown,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            val exp = expiredCacheExpiry
            if (exp != null) {
                CacheExpiredNoticeCard(
                    tokens = promptCacheSnapshot.cachedContextTokens,
                    estimate = exp.estimate,
                    summarizeFirst = summarizeBeforeExpiredSend,
                    onSummarizeFirstChange = { summarizeBeforeExpiredSend = it },
                    onDismiss = {
                        dismissedExpiredCacheAtMs = exp.expiresAtMs
                        summarizeBeforeExpiredSend = false
                    },
                )
            }
        }

        // 7. Concentric 30dp / 25dp Liquid Glass composer tray with nested footer info row
        val projectPath = summary?.projectPath ?: view?.projectPath ?: ""
        val isScratch = summary?.scratch == true
        val resolvedProject = remember(isScratch, projectPath, hostState.projects) {
            if (isScratch) null else hostState.projects.firstOrNull { it.path == projectPath }
        }
        val resolvedProjectName = resolvedProject?.name
        val resolvedProjectIcon = resolvedProject?.icon
        val resolvedProjectIsRepo = resolvedProject?.isRepository == true
        // 底栏限额胶囊：待切换智能体时跟随目标智能体及其模型池，避免与旧智能体限额错配
        val pendingModelOption = if (switchTargetId != null) modelOption else null
        val tightestLimitWindow = remember(
            agentId,
            switchTargetId,
            hostState.agents,
            sessionModelOption,
            pendingModelOption,
            summary?.model,
            hostState.agentOptions,
            cacheNowMs,
        ) {
            resolveComposerTightestLimitWindow(
                sessionAgentId = agentId,
                pendingSwitchAgentId = switchTargetId,
                agents = hostState.agents,
                sessionModelOption = sessionModelOption,
                summaryModel = summary?.model,
                agentOptions = hostState.agentOptions,
                nowMs = cacheNowMs.toDouble(),
                pendingModelOption = pendingModelOption,
            )
        }
        val promptCacheIndicator = remember(
            promptCacheSnapshot,
            isRunning,
            cacheNowMs,
            YuyuStrings.currentLocale,
        ) {
            buildPromptCacheFooterIndicator(
                snapshot = promptCacheSnapshot,
                running = isRunning,
                nowMs = cacheNowMs,
            )
        }
        val footerModel = remember(
            hostState.name,
            projectFolder,
            resolvedProjectName,
            isScratch,
            tightestLimitWindow,
            planDisplayMode,
            usage,
            promptCacheIndicator,
            YuyuStrings.currentLocale,
        ) {
            buildComposerFooterModel(
                hostName = hostState.name,
                projectFolder = projectFolder,
                projectName = resolvedProjectName,
                isScratch = isScratch,
                tightestLimit = tightestLimitWindow,
                planDisplayMode = planDisplayMode,
                usage = usage,
                promptCache = promptCacheIndicator,
            )
        }

        topStrip?.invoke()

        YuyuGlassComposerTray(
            modifier = Modifier.padding(top = 4.dp),
            folded = foldFooterForSoftIme,
            footer = {
                ComposerFooterRow(
                    model = footerModel,
                    hostPlatform = hostState.platform,
                    linkVisual = hostState.linkVisual,
                    isOnline = isOnline,
                    asWritten = draft.isNotEmpty() && draft == sessionState.offeredDraft,
                    projectIcon = resolvedProjectIcon,
                    isRepository = resolvedProjectIsRepo,
                    isScratch = isScratch,
                    horizontalPadding = trayFooterHorizontalPadding,
                    onClick = { showSessionInfo = true },
                )
            },
        ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 8.dp, end = 8.dp, top = 12.dp, bottom = 5.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // 7.1 Selected image thumbnails, file cards, upload progress, and attachment errors
            ComposerAttachmentCardsStrip(
                attachments = sessionState.attachments,
                uploadingCount = sessionState.uploading,
                errors = sessionState.attachmentErrors,
                onRemoveAttachment = { sessionModel.removeAttachment(it) },
                onDismissErrors = { sessionModel.dismissAttachmentErrors() },
                uploadingAttachments = sessionState.uploadingAttachments,
                localPreviewUris = sessionState.attachmentPreviewUris,
                onOpenImage = { selection ->
                    val appContext = context.applicationContext
                    previewingImages = buildComposerViewerState(
                        selection = selection,
                        readUriBytes = { uri -> withContext(Dispatchers.IO) { readUriPreviewBytes(appContext, uri) } },
                        readAttachmentBytes = { att ->
                            loadHostComposerAttachmentBytes(
                                host = host,
                                attachment = att,
                                sessionId = sessionState.ref.sessionId,
                            )
                        },
                        resolveCompletedAttachment = { localId ->
                            sessionModel.completedAttachmentForUpload(localId)
                        },
                    )
                },
                modifier = Modifier.padding(horizontal = 4.dp)
                    .leaveRoomBelow(fieldMinimum + 8.dp)
                    .verticalScroll(rememberScrollState()),
            )
            if (sessionState.pendingSend != null) {
                UnsureSendNotice(words = host.unsureWords, modifier = Modifier.padding(horizontal = 4.dp))
            }

            // 7.1b Annotations, collapsed long pastes, mentioned files, plugin mentions, browser pages, and GitHub PR/Issue chips
            if (hasSecondaryChips) {
                ComposerContextChips(sessionState = sessionState, sessionModel = sessionModel) { maxChipWidth ->
                    draftGitHubChips.forEach { chip ->
                        ComposerGitHubLinkChip(
                            chip = chip,
                            lookup = gitHubLookups[chip.key],
                            maxWidth = maxChipWidth,
                            onOpen = { onOpenLink(chip.rawUrl) },
                            onRemove = {
                                val cleaned = ComposerChipExtractor.removeLinkFromDraft(draft, chip.rawUrl)
                                applyProgrammaticDraft(cleaned)
                            },
                        )
                    }
                }
            }

            if (voice.active) {
                VoiceRecordingBar(voice, canSend = !uploading && !isArchived)
                return@Column
            }

            // 7.2 Multi-line auto-sizing input box with Plan B1 inline next-message suggestion (`→|`)
            val visibleSuggestion = remember(
                sessionState.activeSuggestion,
                draft,
                hasSecondaryChips,
                sessionState.attachments.size,
                isRunning,
                isArchived,
                isOnline,
                hasBlockingPendingRequests,
                sessionState.replyInsteadMode,
                view?.heldOutside,
                switchTargetId,
                sessionState.rewound,
                sessionState.suggestionHoldingSend,
                effectiveTextFieldValue.composition,
            ) {
                val input = PromptSuggestion.VisibilityInput(
                    suggestion = sessionState.activeSuggestion,
                    draftText = draft,
                    hasAttachments = sessionState.attachments.isNotEmpty() || hasSecondaryChips,
                    isRunning = isRunning,
                    isDisabled = isArchived || !isOnline,
                    hasPendingRequests = hasBlockingPendingRequests && !sessionState.replyInsteadMode,
                    isHeldOut = view?.heldOutside == true,
                    isSwitchingAgent = switchTargetId != null,
                    isRewound = sessionState.rewound != null,
                    isInFlightSend = sessionState.suggestionHoldingSend,
                    isComposingMarkedText = effectiveTextFieldValue.composition != null,
                )
                if (PromptSuggestion.canDisplay(input)) sessionState.activeSuggestion else null
            }

            fun acceptVisibleSuggestion() {
                val accepted = PromptSuggestion.acceptedText(visibleSuggestion) ?: return
                applyProgrammaticDraft(accepted, requestFocus = true)
            }

            val swipeAcceptThresholdPx = with(density) { 36.dp.toPx() }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    // Measure the action row first. The editor scrolls in the space left over.
                    .weight(1f, fill = false)
                    .padding(horizontal = 6.dp)
                    .heightIn(min = 26.dp, max = 148.dp)
                    .then(
                        if (visibleSuggestion != null) {
                            Modifier.pointerInput(visibleSuggestion, swipeAcceptThresholdPx) {
                                var totalDragX = 0f
                                var triggered = false
                                detectHorizontalDragGestures(
                                    onDragStart = {
                                        totalDragX = 0f
                                        triggered = false
                                    },
                                    onHorizontalDrag = { _, dragAmount ->
                                        totalDragX += dragAmount
                                        if (!triggered && totalDragX >= swipeAcceptThresholdPx) {
                                            triggered = true
                                            haptics.threshold()
                                            acceptVisibleSuggestion()
                                        }
                                    },
                                )
                            }
                        } else {
                            Modifier
                        },
                    ),
                contentAlignment = Alignment.TopStart,
            ) {
                val canReturnSubmit = hasPayload && !isArchived && !uploading && !sessionState.handingOver
                BasicTextField(
                    value = effectiveTextFieldValue,
                    onValueChange = { incomingValue ->
                        val incoming = incomingValue.text
                        val delta = incoming.length - draft.length
                        if (delta > PASTE_COLLAPSE_THRESHOLD) {
                            val pastedText = extractInsertedSegment(draft, incoming)
                            if (pastedText.length > PASTE_COLLAPSE_THRESHOLD) {
                                sessionModel.addPaste(pastedText)
                                haptics.contextClick()
                                return@BasicTextField
                            }
                        }
                        textFieldValue = incomingValue
                        if (incoming != sessionModel.state.value.draft) {
                            sessionModel.updateDraft(incoming)
                        }
                    },
                    enabled = !isArchived,
                    textStyle = YuyuType.body.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(
                        imeAction = if (returnToSend) ImeAction.Send else ImeAction.Default,
                    ),
                    keyboardActions = KeyboardActions(
                        onSend = {
                            if (returnToSend && canReturnSubmit) {
                                haptics.confirm()
                                dispatchDefaultSend()
                            }
                        },
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(editorFocusRequester)
                        .onPreviewKeyEvent { keyEvent ->
                            if (keyEvent.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                            if (
                                keyEvent.key == Key.Tab &&
                                visibleSuggestion != null &&
                                !keyEvent.isShiftPressed &&
                                !keyEvent.isCtrlPressed &&
                                !keyEvent.isMetaPressed &&
                                !keyEvent.isAltPressed
                            ) {
                                haptics.contextClick()
                                acceptVisibleSuggestion()
                                return@onPreviewKeyEvent true
                            }
                            if (keyEvent.key != Key.Enter && keyEvent.key != Key.NumPadEnter) {
                                return@onPreviewKeyEvent false
                            }
                            val action = ReturnKeyPolicy.resolveHardwareReturn(
                                returnToSend = returnToSend,
                                hasSubmitHandler = canReturnSubmit,
                                isComposing = effectiveTextFieldValue.composition != null,
                                modifiers = ReturnKeyModifiers(
                                    shift = keyEvent.isShiftPressed,
                                    alt = keyEvent.isAltPressed,
                                    meta = keyEvent.isMetaPressed,
                                    ctrl = keyEvent.isCtrlPressed,
                                ),
                            )
                            if (action == ReturnKeyAction.SUBMIT) {
                                haptics.confirm()
                                dispatchDefaultSend()
                                true
                            } else {
                                false
                            }
                        },
                )

                if (visibleSuggestion != null) {
                    SuggestionInlineOverlay(
                        rawSuggestion = visibleSuggestion,
                        textStyle = YuyuType.body,
                        onAccept = { acceptVisibleSuggestion() },
                        onSendNow = {
                            haptics.confirm()
                            sessionModel.sendSuggestion(visibleSuggestion, runningMode = runningSendMode)
                        },
                        onDismiss = {
                            haptics.contextClick()
                            sessionModel.dismissSuggestion()
                        },
                    )
                } else if (draft.isEmpty()) {
                    val hint = when {
                        isArchived -> YuyuStrings.t("Session is archived")
                        !isOnline -> YuyuStrings.t("Offline — messages queue until reconnected")
                        switchTargetId != null -> YuyuStrings.t("Message for new agent…")
                        isRunning && steersByDefault -> YuyuStrings.t("Send into this turn…")
                        isRunning -> YuyuStrings.t("Queue a follow-up…")
                        workflowRuns -> YuyuStrings.t("Keep chatting, the workflow carries on")
                        else -> YuyuStrings.t("Message…")
                    }
                    Text(
                        text = hint,
                        style = YuyuType.body,
                        color = colors.faint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // 7.3 Control row: bare +, bare mode, right-aligned bare model chip, and trailing actions
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                ComposerPlusButton(
                    contentDescription = YuyuStrings.t("Attachments and tools"),
                    enabled = !isArchived,
                    onClick = {
                        haptics.contextClick()
                        showPlusSheet = true
                    },
                )

                // Right-aligned bare model chip (follows target agent and active custom provider)
                val effectiveOfficialDisabled = hostState.isOfficialDisabled(effectiveAgentId)
                val hideOfficialModelLabel = effectiveOfficialDisabled &&
                    activeProvider == null &&
                    (switchTargetId != null || !hasTurns)
                val currentModelName = activeProviderModelName
                    ?: if (hideOfficialModelLabel) {
                        YuyuStrings.t("No sources")
                    } else {
                        modelOption?.let { opt ->
                            val curVal = (opt.value as? ConfigValue.Text)?.value
                            val choice = opt.choices?.firstOrNull { it.value == curVal }
                            choice?.modelName?.short ?: opt.valueName
                        } ?: (composerAgent?.name ?: effectiveAgentId)
                    }
                val effortSuffix = if (ultracodeOn || hideOfficialModelLabel) {
                    null
                } else {
                    effortOption?.let(::shownEffortLabel)
                }
                val chipSpeed = if (activeProvider != null || hideOfficialModelLabel) null else activeSpeed
                val modelOrigin = remember(hostState, effectiveAgentId, activeProvider, effectiveOptions) {
                    hostState.modelOrigin(effectiveAgentId, activeProvider, effectiveOptions)
                }.takeUnless { hideOfficialModelLabel }

                ComposerModeAndModel(
                    modifier = Modifier.weight(1f),
                    mode = { label ->
                        if (modeOption != null) {
                            ComposerModeIconButton(
                                agentId = effectiveAgentId,
                                option = modeOption,
                                open = showModePicker,
                                enabled = !isArchived && !sessionState.switchTaken,
                                showShortLabel = label,
                                onClick = {
                                    haptics.contextClick()
                                    showModePicker = true
                                },
                            )
                        }
                    },
                    model = { compactSpeed ->
                        ModelComposerPill(
                            agentId = effectiveAgentId,
                            modelName = currentModelName,
                            origin = modelOrigin,
                            activeSpeed = chipSpeed,
                            effortLabel = effortSuffix,
                            ultracodeOn = ultracodeOn,
                            compactSpeed = compactSpeed,
                            online = isOnline,
                            open = showModelPicker,
                            enabled = !sessionState.switchTaken,
                            onClick = { openModelPicker() },
                        )
                    },
                )

                VoiceMicButton(voice, enabled = !isArchived)

                // Trailing action controls: primary fixed on rightmost edge; separate Stop slides in on the left
                val actionState = resolveComposerActionControls(
                    isRunning = isRunning,
                    hasPayload = hasPayload,
                    canSendPayload = !uploading && !isArchived,
                    steersByDefault = steersByDefault,
                    isArchived = isArchived,
                    handingOver = sessionState.handingOver,
                )
                ComposerActionControls(
                    state = actionState,
                    steersByDefault = steersByDefault,
                    onSendDefault = {
                        haptics.confirm()
                        dispatchDefaultSend()
                    },
                    onSendExplicit = { steerNow ->
                        haptics.confirm()
                        dispatchSend(steerNow = steerNow)
                    },
                    onStop = {
                        haptics.reject()
                        sessionModel.stopTurn()
                    },
                )
            }
        }
        }
    }

    // ------------------------------------------------------------------------
    // 各类底部弹窗
    // ------------------------------------------------------------------------

    if (showModelPicker) {
        ModelPickerSheet(
            agentId = effectiveAgentId,
            host = host,
            options = effectiveOptions,
            running = if (switchTargetId != null) false else isRunning,
            isOnline = isOnline,
            loading = if (switchTargetId != null) {
                loadingSwitchOptions
            } else {
                sessionState.loading ||
                    (view == null && sessionState.error == null) ||
                    view?.status == SessionStatus.STARTING
            },
            loadError = if (switchTargetId != null) {
                if (switchOptionsLoadFailed && hostState.agentOptions.none { it.agentId == switchTargetId }) {
                    YuyuStrings.t("Could not refresh models. Reopen to retry.")
                } else {
                    null
                }
            } else if (view == null) {
                sessionState.error
            } else {
                null
            },
            activeSwitchSourceAgentId = if (switchTargetId != null) agentId else null,
            activeProvider = activeProvider,
            baseProvider = sessionState.baseProvider,
            hasTurns = if (switchTargetId != null) false else hasTurns,
            onPickProvider = { selection -> sessionModel.selectProvider(selection) },
            onSetOption = { optId, value ->
                if (stagedAgentId != null) {
                    sessionModel.setPendingSwitchOption(optId, value)
                } else {
                    sessionModel.setConfigOption(optId, value)
                }
            },
            onSwitchAgent = { targetId -> sessionModel.stageAgentSwitch(targetId) },
            onDismiss = { showModelPicker = false },
        )
    }

    if (showModePicker && modeOption != null) {
        PermissionModeSheet(
            agentId = effectiveAgentId,
            option = modeOption,
            running = if (switchTargetId != null) false else isRunning,
            onSelect = { chosen ->
                val choice = modeOption.choices.orEmpty().firstOrNull { it.value == chosen }
                val apply = {
                    if (stagedAgentId != null) {
                        sessionModel.setPendingSwitchOption(modeOption.id, ConfigValue.Text(chosen))
                    } else {
                        sessionModel.setConfigOption(modeOption.id, ConfigValue.Text(chosen))
                    }
                }
                if (choice == null) {
                    apply()
                } else {
                    scope.pickMode(host.app?.lock, effectiveAgentId, choice, modeOption.stringValue, apply)
                }
            },
            onDismiss = { showModePicker = false },
        )
    }

    if (showSessionInfo) {
        SessionInfoSheet(
            sessionModel = sessionModel,
            host = host,
            onNavigate = onNavigate,
            onDismiss = { showSessionInfo = false },
        )
    }

    if (showPlusSheet) {
        ComposerPlusSheet(
            hasCommands = availableCommands.isNotEmpty(),
            hasHistory = combinedHistory.isNotEmpty(),
            hasProjectFolder = projectFolder.isNotBlank(),
            canCapturePhoto = cameraPicker.isAvailable,
            onTakePhoto = {
                showPlusSheet = false
                cameraPicker.capturePhoto()
            },
            onPickImage = {
                showPlusSheet = false
                attachmentPickers.pickImages()
            },
            onPickFile = {
                showPlusSheet = false
                attachmentPickers.pickFiles()
            },
            onMentionProjectFile = {
                showPlusSheet = false
                ensureProjectFilesLoaded()
                showFilePickerSheet = true
            },
            onOpenCommands = {
                showPlusSheet = false
                if (isOnline) {
                    scope.launch { host.refreshYuyuCommands() }
                }
                showCommandsSheet = true
            },
            onOpenHistory = {
                showPlusSheet = false
                showHistorySheet = true
            },
            onOpenSideChat = {
                showPlusSheet = false
                onOpenSideChat(null)
            },
            onDismiss = { showPlusSheet = false },
        )
    }

    if (showFilePickerSheet) {
        MentionFilePickerSheet(
            paths = projectFiles,
            loading = loadingProjectFiles,
            onPick = { path ->
                sessionModel.addSharedFile(path)
                applyProgrammaticDraft(appendFileMentionDraftText(draft, path))
                showFilePickerSheet = false
            },
            onDismiss = { showFilePickerSheet = false },
        )
    }

    if (showCommandsSheet) {
        SlashCommandsSheet(
            commands = availableCommands,
            onPick = { cmd ->
                applyProgrammaticDraftValue(
                    applySlashCommandSelection(
                        current = effectiveTextFieldValue,
                        chosen = cmd,
                        availableCommands = availableCommands,
                    ),
                    requestFocus = true,
                )
                showCommandsSheet = false
            },
            onDismiss = { showCommandsSheet = false },
        )
    }

    if (showHistorySheet) {
        SentHistorySheet(
            items = combinedHistory,
            onPick = { text ->
                applyProgrammaticDraft(text)
                showHistorySheet = false
            },
            onDismiss = { showHistorySheet = false },
        )
    }

    previewingImages?.let { viewer ->
        ImageViewerDialog(
            images = viewer.images,
            startIndex = viewer.startIndex,
            title = YuyuStrings.t("Image"),
            onShare = { bytes, mimeType ->
                scope.launch { shareImage(context, bytes, mimeType) }
            },
            onCurrentImageChange = { imageId ->
                if (imageId != null && previewingImages?.activeImageId != imageId) {
                    previewingImages = previewingImages?.copy(activeImageId = imageId)
                }
            },
            onDismiss = { previewingImages = null },
        )
    }
}

// ============================================================================
// 上方提示条：离线待发 / 排队中 / 换 Agent 横幅
// ============================================================================

/**
 * Messages on their way for a while, those sent while the computer was away, which go once it is
 * back, and those it did not take, each with why: Retry sends one again, tapping it puts it back
 * in the box to change it.
 */
@Composable
internal fun UnsentMessagesStrip(
    messages: List<UnsentMessage>,
    sending: List<UnsentMessage> = emptyList(),
    agentName: (String) -> String = { it },
    isOnline: Boolean,
    onSendNow: () -> Unit,
    onRetry: (String) -> Unit,
    onEdit: (String) -> Unit,
    onRemove: (String) -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.warningTint)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        sending.forEach { item ->
            Row(
                modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                DotMatrix(size = 14.dp, color = colors.ink3)
                Column(
                    modifier = Modifier.weight(1f).padding(vertical = 2.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = unsentLabel(item),
                        style = YuyuType.facts,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(text = YuyuStrings.t("Sending…"), style = YuyuType.tag, color = colors.ink3, maxLines = 1)
                }
            }
        }
        messages.forEach { item ->
            val failure = item.failure
            val unsure = item.send?.unsure == true
            val failureColor = if (unsure) colors.warning else colors.dangerStrong
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(
                    icon = if (failure == null) YuyuIcon.Clock else YuyuIcon.AlertCircle,
                    size = 14.dp,
                    tint = if (failure == null) colors.warning else failureColor,
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(
                            enabled = failure != null,
                            onClickLabel = YuyuStrings.t("Edit"),
                            onClick = { onEdit(item.id) },
                        )
                        .padding(vertical = 2.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = unsentLabel(item),
                        style = YuyuType.facts,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (failure != null) {
                        SelectionContainer {
                            Text(
                                text = failure,
                                style = YuyuType.tag,
                                color = failureColor,
                                maxLines = if (unsure) Int.MAX_VALUE else 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    } else {
                        Text(
                            text = item.switchAgentId?.takeIf { it.isNotBlank() }
                                ?.let { YuyuStrings.tf("Goes to %@ when it is back", agentName(it)) }
                                ?: YuyuStrings.t("Sends when it is back"),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                val actionLabel = when {
                    failure != null -> YuyuStrings.t("Retry")
                    isOnline -> YuyuStrings.t("Send now")
                    else -> null
                }
                if (actionLabel != null) {
                    Text(
                        text = actionLabel,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { if (failure != null) onRetry(item.id) else onSendNow() }
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
                YuyuIconView(
                    icon = YuyuIcon.Close,
                    size = 14.dp,
                    tint = colors.ink3,
                    modifier = Modifier
                        .clip(CircleShape)
                        .clickable(onClickLabel = YuyuStrings.t("Remove")) { onRemove(item.id) }
                        .padding(4.dp),
                )
            }
        }
    }
}

/** A message's text on one line, or the names of what it carries when it has none. */
private fun unsentLabel(message: UnsentMessage): String {
    val text = message.text.replace("\n", " ").trim()
    if (text.isNotEmpty()) return text
    return message.content
        .mapNotNull { (it as? UserContent.Ref)?.ref }
        .mapNotNull { ref ->
            when (ref) {
                is ContentRef.AttachmentRef -> ref.attachment.name
                is ContentRef.Link -> ref.name
                else -> null
            }
        }
        .joinToString(", ")
}

@Composable
private fun RewoundBanner(
    turns: Int,
    busy: Boolean,
    onPutBack: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.composerCard)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Undo, size = 14.dp, tint = colors.ink2)
        Text(
            text = formatRewoundTurnsLabel(turns),
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = YuyuStrings.t("Put back"),
            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
            color = if (busy) colors.ink3 else colors.control,
            modifier = Modifier
                .alpha(if (busy) 0.55f else 1f)
                .clip(RoundedCornerShape(6.dp))
                .clickable(enabled = !busy, onClick = onPutBack)
                .padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

/**
 * Formats the target agent's effective model, speed tier, and reasoning effort summary displayed
 * in [SwitchAgentBanner] before the handoff message is sent.
 */
internal fun formatPendingSwitchConfigSummary(
    options: List<ConfigOption>,
    origin: String? = null,
    providerModel: String? = null,
): String? {
    val modelOpt = options.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    val modelName = providerModel ?: modelOpt?.let { opt ->
        val curVal = (opt.value as? ConfigValue.Text)?.value
        opt.choices?.firstOrNull { it.value == curVal }?.modelName?.short ?: opt.valueName
    }?.takeIf { it.isNotBlank() }
    val ultracodeOn = options.switches().any {
        it.id.contains("ultra", ignoreCase = true) && it.isBooleanOn
    }
    val effortOpt = options.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean }
    val effortLabel = if (ultracodeOn) {
        "Ultracode"
    } else {
        effortOpt?.let(::shownEffortLabel)?.takeIf { it.isNotBlank() }
    }
    val speedLabel = options.activeSpeed()?.label?.takeIf { it.isNotBlank() }
    val parts = listOfNotNull(origin.takeIf { modelName != null }, modelName, speedLabel, effortLabel)
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

@Composable
internal fun SwitchAgentBanner(
    targetAgentId: String,
    targetAgentName: String,
    modelSummary: String? = null,
    loadingOptions: Boolean = false,
    summarize: Boolean,
    onPickModel: (() -> Unit)? = null,
    onToggleSummarize: (Boolean) -> Unit,
    onCancel: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.primaryBg)
            .border(0.5.dp, colors.control.copy(alpha = 0.25f), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 9.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AgentMark(agentId = targetAgentId, size = 18.dp)
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("Next message switches to %@", targetAgentName),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.primaryInk,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (modelSummary != null || loadingOptions) {
                    val pillA11y = YuyuStrings.t("Change model and effort")
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.composerCard.copy(alpha = 0.85f))
                            .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                            .then(
                                if (onPickModel != null) {
                                    Modifier
                                        .semantics(mergeDescendants = true) {
                                            contentDescription = pillA11y
                                            role = Role.Button
                                        }
                                        .clickable(onClick = onPickModel)
                                } else {
                                    Modifier
                                },
                            )
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = modelSummary ?: YuyuStrings.t("Loading models…"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = if (modelSummary != null) colors.ink else colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (onPickModel != null) {
                            YuyuIconView(
                                icon = YuyuIcon.ChevronDown,
                                size = 11.dp,
                                tint = colors.ink3,
                            )
                        }
                    }
                }
            }
            Text(
                text = YuyuStrings.t("Cancel"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink2,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onCancel)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .kettuSwitchRow(
                    checked = summarize,
                    onCheckedChange = onToggleSummarize,
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = YuyuStrings.t("Summarize context"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                )
                Text(
                    text = YuyuStrings.t("Hand off a concise summary instead of raw turns"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            YuyuSwitch(checked = summarize, onCheckedChange = onToggleSummarize, decorative = true)
        }
    }
}

/**
 * Shown while the message that hands the session to another agent waits for the computer's answer,
 * with [slowNotice] while that is long in coming.
 */
@Composable
internal fun HandoverBanner(agentId: String, name: String, slowNotice: String?) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.composerCard)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .semantics(mergeDescendants = true) {}
            .animateContentSize()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AgentMark(agentId = agentId, size = 18.dp)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = YuyuStrings.tf("Handing over to %@…", name),
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (slowNotice != null) {
                Text(
                    text = slowNotice,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
        }
        DotMatrix(size = 14.dp, color = colors.ink3)
    }
}

@Composable
private fun BotHandoffBanner(
    bot: BotView,
    host: HostModel,
    onCancel: () -> Unit,
) {
    val colors = Palette.colors
    val removeLabel = YuyuStrings.t("Remove Bot handoff")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.composerCard)
            .border(0.5.dp, colors.lineStrong, RoundedCornerShape(12.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BotAvatarView(
            avatar = bot.avatar,
            name = bot.name,
            size = 22.dp,
            botId = bot.id,
            host = host,
            status = bot.effectiveStatus,
            showStatusDot = true,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            Text(
                text = YuyuStrings.tf("Hand off to Bot %@", bot.name),
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "@${bot.handle} · ${YuyuStrings.t("Uses context from this session")}",
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(
            icon = YuyuIcon.Close,
            size = 14.dp,
            tint = colors.ink3,
            modifier = Modifier
                .clip(CircleShape)
                .semantics {
                    contentDescription = removeLabel
                    role = Role.Button
                }
                .clickable(onClickLabel = removeLabel, onClick = onCancel)
                .padding(4.dp),
        )
    }
}

// ============================================================================
// 内联斜杠命令 & @ 文件补全浮层
// ============================================================================

@Composable
internal fun InlineSlashCommandPopup(
    commands: List<SlashCommand>,
    onPick: (SlashCommand) -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.raised)
            .border(0.5.dp, colors.lineStrong, RoundedCornerShape(14.dp))
            .heightIn(max = 200.dp)
            .verticalScroll(rememberScrollState()),
    ) {
        commands.forEachIndexed { idx, cmd ->
            if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onPick(cmd) }
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "/${cmd.name}",
                    style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
                Text(
                    text = cmd.description,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** One plugin mention source's search results for the composer's `@` menu. */
internal data class PluginMentionGroup(
    val plugin: PluginRefSource,
    val source: PluginMentionDecl,
    val items: List<PluginMentionItem>,
    val failure: String? = null,
) {
    val id: String get() = "${plugin.pluginId}:${source.id}"

    fun toRef(item: PluginMentionItem): PluginMentionRef = PluginMentionRef(
        pluginId = plugin.pluginId,
        source = source.id,
        item = item.id,
        word = PluginMention.wordFor(item),
        name = item.title,
    )
}

@Composable
private fun InlineMentionFilesPopup(
    host: HostModel,
    bots: List<BotView>,
    browserTabs: List<SessionBrowserTab>,
    paths: List<String>,
    pluginGroups: List<PluginMentionGroup>,
    loading: Boolean,
    onPickBot: (BotView) -> Unit,
    onPickBrowserTab: (SessionBrowserTab) -> Unit,
    onPickFile: (String) -> Unit,
    onPickPlugin: (PluginMentionGroup, PluginMentionItem) -> Unit,
) {
    val colors = Palette.colors
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.raised)
            .border(0.5.dp, colors.lineStrong, RoundedCornerShape(14.dp))
            .heightIn(max = 260.dp)
            .verticalScroll(rememberScrollState()),
    ) {
        if (loading && bots.isEmpty() && browserTabs.isEmpty() && paths.isEmpty() && pluginGroups.isEmpty()) {
            Text(
                text = YuyuStrings.t("Loading project files…"),
                style = YuyuType.facts,
                color = colors.ink3,
                modifier = Modifier.padding(12.dp),
            )
        } else {
            if (bots.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Bot, size = 11.dp, tint = colors.ink2)
                    }
                    Text(
                        text = YuyuStrings.t("Bots"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                        maxLines = 1,
                    )
                }
                bots.forEachIndexed { idx, bot ->
                    if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onPickBot(bot) }
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        BotAvatarView(
                            avatar = bot.avatar,
                            name = bot.name,
                            size = 20.dp,
                            botId = bot.id,
                            host = host,
                            status = bot.effectiveStatus,
                            showStatusDot = true,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = bot.name,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (bot.paused) {
                                    Text(
                                        text = YuyuStrings.t("Paused"),
                                        style = YuyuType.tag,
                                        color = colors.warning,
                                        maxLines = 1,
                                    )
                                }
                            }
                            if (bot.description.isNotBlank()) {
                                Text(
                                    text = bot.description,
                                    style = YuyuType.tag,
                                    color = colors.faint,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Text(
                            text = "@${bot.handle}",
                            style = YuyuType.code.copy(fontSize = 11.sp),
                            color = colors.ink3,
                            maxLines = 1,
                        )
                    }
                }
                if (browserTabs.isNotEmpty() || paths.isNotEmpty() || pluginGroups.isNotEmpty()) {
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                }
            }

            if (browserTabs.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Browser, size = 11.dp, tint = colors.ink2)
                    }
                    Text(
                        text = YuyuStrings.t("Browser tabs"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                        maxLines = 1,
                    )
                }
                browserTabs.forEachIndexed { idx, tab ->
                    if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onPickBrowserTab(tab) }
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SiteIconBadge(
                            url = tab.webUrl,
                            size = 16.dp,
                            cornerRadius = 4.dp,
                            fallbackIcon = YuyuIcon.Browser,
                            fallbackTint = colors.ink2,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text(
                                    text = tab.displayName,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (tab.active) {
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(colors.online),
                                    )
                                }
                            }
                            tab.subtitle?.let { sub ->
                                Text(
                                    text = sub,
                                    style = YuyuType.tag,
                                    color = colors.faint,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Text(
                            text = tab.mentionToken,
                            style = YuyuType.code.copy(fontSize = 11.sp),
                            color = colors.ink3,
                            maxLines = 1,
                        )
                    }
                }
                if (paths.isNotEmpty() || pluginGroups.isNotEmpty()) {
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                }
            }

            paths.forEachIndexed { idx, path ->
                if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onPickFile(path) }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.File, size = 14.dp, tint = colors.ink3)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = path.substringAfterLast('/'),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val folder = path.substringBeforeLast('/', "")
                        if (folder.isNotEmpty()) {
                            Text(
                                text = folder,
                                style = YuyuType.tag,
                                color = colors.faint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            pluginGroups.forEachIndexed { groupIdx, group ->
                if (paths.isNotEmpty() || groupIdx > 0) {
                    HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    MarketIconTile(
                        title = group.plugin.title,
                        iconUrl = group.source.icon ?: group.plugin.icon,
                        fallbackIcon = YuyuIcon.Puzzle,
                        size = 18.dp,
                        cornerRadius = 5.dp,
                        accentBackground = colors.primaryBg,
                        accentTint = colors.primaryInk,
                    )
                    Text(
                        text = PluginText.pick(group.source.title, group.source.id, locale),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (group.items.isEmpty()) {
                    Text(
                        text = YuyuStrings.tf("%@ couldn't answer", group.plugin.title),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp),
                    )
                } else {
                    group.items.take(6).forEachIndexed { itemIdx, item ->
                        if (itemIdx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onPickPlugin(group, item) }
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val itemIcon = item.icon?.takeIf { it.isNotBlank() }
                            if (itemIcon != null) {
                                MarketIconTile(
                                    title = item.title,
                                    iconUrl = itemIcon,
                                    fallbackIcon = YuyuIcon.Puzzle,
                                    size = 20.dp,
                                    cornerRadius = 5.dp,
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = item.title,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val sub = item.subtitle?.takeIf { it.isNotBlank() }
                                if (sub != null) {
                                    Text(
                                        text = sub,
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            val end = item.end?.takeIf { it.isNotBlank() }
                            if (end != null) {
                                Text(
                                    text = end,
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

// ============================================================================
// 卡片内芯片与胶囊组件
// ============================================================================

/**
 * What a session's composer holds besides its text and attachments, as one row of chips: notes on
 * replies, long pastes, pages, files and mentions. The Bot chat's composer shows the same row, so
 * nothing the draft holds is sent unseen. [trailing] adds the caller's own chips, given their widest.
 */
@Composable
internal fun ComposerContextChips(
    sessionState: SessionUiState,
    sessionModel: SessionModel,
    trailing: @Composable (maxChipWidth: Dp) -> Unit = {},
) {
    var previewingPaste by remember(sessionModel) { mutableStateOf<PastedText?>(null) }
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val maxChipWidth = ComposerChipExtractor.clampedChipMaxWidthDp(maxWidth.value).dp
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            sessionState.annotations.forEach { ann ->
                AnnotationChip(
                    annotation = ann,
                    onRemove = { sessionModel.removeAnnotation(ann.id) },
                )
            }
            sessionState.pasted.forEach { block ->
                PastedBlockChip(
                    block = block,
                    onPreview = { previewingPaste = block },
                    onRemove = { sessionModel.removePaste(block.id) },
                )
            }
            sessionState.pendingPages.forEach { page ->
                AttachmentChip(
                    icon = YuyuIcon.Browser,
                    label = page.name,
                    onRemove = { sessionModel.removePageRef(page.tabId) },
                )
            }
            sessionState.pendingFiles.forEach { path ->
                AttachmentChip(
                    icon = YuyuIcon.File,
                    label = path.substringAfterLast('/'),
                    onRemove = { sessionModel.removeSharedFile(path) },
                )
            }
            sessionState.pendingPluginMentions.forEach { mention ->
                AttachmentChip(
                    icon = YuyuIcon.Puzzle,
                    label = "@${mention.word}",
                    onRemove = { sessionModel.removePluginMention(mention) },
                )
            }
            trailing(maxChipWidth)
        }
    }

    previewingPaste?.let { block ->
        PastedBlockPreviewDialog(
            block = block,
            onRemove = {
                sessionModel.removePaste(block.id)
                previewingPaste = null
            },
            onDismiss = { previewingPaste = null },
        )
    }
}

@Composable
private fun AnnotationChip(
    annotation: ReplyAnnotation,
    onRemove: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.primaryBg)
            .border(0.5.dp, colors.control.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Quote, size = 12.dp, tint = colors.primaryInk)
        Text(
            text = "${annotation.quote.take(24).replace("\n", " ")} · ${annotation.note.take(24)}",
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.primaryInk,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        YuyuIconView(
            icon = YuyuIcon.Close,
            size = 12.dp,
            tint = colors.primaryInk,
            modifier = Modifier.clickable(onClick = onRemove),
        )
    }
}

@Composable
private fun PastedBlockChip(
    block: PastedText,
    onPreview: () -> Unit,
    onRemove: () -> Unit,
) {
    val colors = Palette.colors
    val sizeLabel = String.format(Locale.US, "%.1fk", block.text.length / 1000.0)
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
            .clickable(onClick = onPreview)
            .padding(horizontal = 9.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.File, size = 13.dp, tint = colors.iconInk)
        Text(
            text = YuyuStrings.tf("Pasted text · %@ chars", sizeLabel),
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
        )
        YuyuIconView(
            icon = YuyuIcon.Close,
            size = 12.dp,
            tint = colors.ink3,
            modifier = Modifier.clickable(onClick = onRemove),
        )
    }
}

@Composable
private fun AttachmentChip(
    icon: YuyuIcon,
    label: String,
    onRemove: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        YuyuIconView(icon = icon, size = 13.dp, tint = colors.ink2)
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        YuyuIconView(
            icon = YuyuIcon.Close,
            size = 12.dp,
            tint = colors.ink3,
            modifier = Modifier.clickable(onClick = onRemove),
        )
    }
}

/**
 * Compact inline chip for a GitHub PR or Issue URL pasted/typed into the composer,
 * clamped to [maxWidth] so narrow viewports never clip or overlap adjacent chips.
 */
@Composable
private fun ComposerGitHubLinkChip(
    chip: ComposerGitHubChip,
    lookup: IssueLookup?,
    maxWidth: Dp,
    onOpen: () -> Unit,
    onRemove: () -> Unit,
) {
    val colors = Palette.colors
    val icon: YuyuIcon
    val accent: Color
    val resolvedTitle: String?
    when (lookup) {
        is IssueLookup.Pull -> {
            val st = lookup.pullRequest.state
            icon = when (st) {
                PullRequest.State.MERGED -> YuyuIcon.Merge
                PullRequest.State.CLOSED -> YuyuIcon.PrClosed
                PullRequest.State.DRAFT -> YuyuIcon.PrDraft
                else -> YuyuIcon.Pr
            }
            accent = when (st) {
                PullRequest.State.OPEN -> colors.ghOpen
                PullRequest.State.MERGED -> colors.ghMerged
                PullRequest.State.CLOSED -> colors.ghClosed
                PullRequest.State.DRAFT -> colors.ghDraft
                PullRequest.State.OTHER -> colors.ink2
            }
            resolvedTitle = lookup.pullRequest.title
        }
        is IssueLookup.Issue -> {
            icon = YuyuIcon.Github
            accent = when (lookup.issue.state) {
                GitHubIssue.State.OPEN -> colors.ghOpen
                GitHubIssue.State.COMPLETED -> colors.ghMerged
                GitHubIssue.State.NOT_PLANNED -> colors.ghClosed
            }
            resolvedTitle = lookup.issue.title
        }
        null -> {
            icon = if (chip.reference.kind == GitHubReference.Kind.PULL) YuyuIcon.Pr else YuyuIcon.Github
            accent = colors.ink2
            resolvedTitle = null
        }
    }
    val detail = resolvedTitle?.takeIf { it.isNotBlank() } ?: "${chip.reference.owner}/${chip.reference.repo}"

    Row(
        modifier = Modifier
            .widthIn(max = maxWidth)
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
            .clickable(onClick = onOpen)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        YuyuIconView(icon = icon, size = 13.dp, tint = accent)
        Text(
            text = chip.numberLabel,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
            color = accent,
            maxLines = 1,
            softWrap = false,
        )
        Text(
            text = detail,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        YuyuIconView(
            icon = YuyuIcon.Close,
            size = 12.dp,
            tint = colors.ink3,
            modifier = Modifier.clickable(onClick = onRemove),
        )
    }
}

/**
 * Bare muted `+` attachments/tools button inside the composer control row (no circular pill fill),
 * with a `34dp × 40dp` hit area and subtle press hover tint.
 */
@Composable
internal fun ComposerPlusButton(
    contentDescription: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val interactionSource = remember { MutableInteractionSource() }
    val isPressed by interactionSource.collectIsPressedAsState()

    Box(
        modifier = modifier
            .size(width = 34.dp, height = 40.dp)
            .alpha(if (enabled) 1f else 0.45f)
            .semantics {
                this.contentDescription = contentDescription
                role = Role.Button
            }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                enabled = enabled,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .yuyuPressScale(
                    pressedScale = 0.90f,
                    enabled = enabled,
                    interactionSource = interactionSource,
                )
                .clip(RoundedCornerShape(10.dp))
                .background(if (isPressed) colors.hover else Color.Transparent),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = YuyuIcon.Plus,
                size = 20.dp,
                tint = colors.threadMuted,
            )
        }
    }
}

/**
 * Bare icon-only permission mode button inside the composer control row:
 * transparent at rest, subtle `colors.hover` fill only while pressed or open, red alert glyph
 * for Full access and primary ink glyph for all other modes.
 */
@Composable
internal fun ComposerModeIconButton(
    agentId: String?,
    option: ConfigOption,
    open: Boolean = false,
    enabled: Boolean = true,
    showShortLabel: Boolean = false,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val pending = option.pending
    val modeValue = pending?.value ?: option.stringValue.orEmpty()
    val modeName = option.choiceName(modeValue).ifBlank { modeValue }
    val shownName = option.shownChoiceName(modeValue).ifBlank { modeValue }
    val dangerous = BotPermissionMode.isFullAccess(modeValue, agentId, modeName)
    val a11yLabel = if (pending != null) {
        pendingModeBannerMessage(pending, shownName)
    } else {
        YuyuStrings.tf("Mode, %@", shownName)
    }
    val shortLabel = remember(agentId, modeValue, modeName, shownName, YuyuStrings.currentLocale) {
        if (BotPermissionMode.isKimiAuto(agentId, modeValue)) shownName else compactModeLabel(modeName, shownName)
    }
    val interactionSource = remember { MutableInteractionSource() }
    val isPressed by interactionSource.collectIsPressedAsState()

    if (showShortLabel && shortLabel.isNotBlank()) {
        val tint = if (dangerous) colors.dangerStrong else colors.ink2
        val bg = when {
            isPressed || open -> colors.hover
            dangerous -> colors.dangerTint
            pending != null -> colors.hover
            else -> Color.Transparent
        }
        Box(
            modifier = modifier
                .heightIn(min = 40.dp)
                .widthIn(min = 40.dp)
                .alpha(if (enabled) 1f else 0.45f)
                .clearAndSetSemantics {
                    contentDescription = a11yLabel
                    role = Role.Button
                }
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    enabled = enabled,
                    onClick = onClick,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Row(
                modifier = Modifier
                    .heightIn(min = 34.dp)
                    .yuyuPressScale(
                        pressedScale = 0.94f,
                        enabled = enabled,
                        interactionSource = interactionSource,
                    )
                    .clip(RoundedCornerShape(10.dp))
                    .background(bg)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                YuyuIconView(
                    icon = permissionModeIcon(agentId, modeValue, modeName),
                    size = 16.dp,
                    tint = tint,
                )
                Text(
                    text = shortLabel,
                    style = YuyuType.facts.copy(
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                    color = tint,
                    maxLines = 1,
                    softWrap = false,
                )
                if (pending != null) {
                    YuyuIconView(
                        icon = YuyuIcon.Clock,
                        size = 12.dp,
                        tint = tint.copy(alpha = 0.8f),
                    )
                }
            }
        }
        return
    }

    Box(
        modifier = modifier
            .size(width = 40.dp, height = 40.dp)
            .alpha(if (enabled) 1f else 0.45f)
            .clearAndSetSemantics {
                contentDescription = a11yLabel
                role = Role.Button
            }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                enabled = enabled,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        val iconBg = when {
            isPressed || open -> colors.hover
            pending != null && dangerous -> colors.dangerTint
            pending != null -> colors.hover
            else -> Color.Transparent
        }
        Box(
            modifier = Modifier
                .size(34.dp)
                .yuyuPressScale(
                    pressedScale = 0.92f,
                    enabled = enabled,
                    interactionSource = interactionSource,
                )
                .clip(RoundedCornerShape(10.dp))
                .background(iconBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = permissionModeIcon(agentId, modeValue, modeName),
                size = 18.dp,
                tint = if (dangerous) colors.dangerStrong else colors.ink,
            )
            if (pending != null) {
                YuyuIconView(
                    icon = YuyuIcon.Clock,
                    size = 10.dp,
                    tint = if (dangerous) colors.dangerStrong else colors.control,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(3.dp),
                )
            }
        }
    }
}

/**
 * Shared composer middle row (used identically across Session, New Session, and Bot Chat):
 * mode button at the start and model trigger at the end. When width is tight, mode collapses to
 * icon-only first (preserving its touch target and full accessibility label), then the model
 * trigger compacts speed/padding and lets [ModelWithOrigin] shorten effort and trim origin before
 * truncating the model name last.
 */
@Composable
internal fun ComposerModeAndModel(
    mode: @Composable (label: Boolean) -> Unit,
    model: @Composable (compact: Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Layout(
        contents = listOf({ mode(true) }, { mode(false) }, { model(false) }, { model(true) }),
        modifier = modifier,
    ) { (labelled, icon, whole, compact), constraints ->
        val gap = 4.dp.roundToPx()
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        fun List<Measurable>.width() = firstOrNull()?.maxIntrinsicWidth(Constraints.Infinity) ?: 0
        val modeFits = labelled.width() + gap + whole.width() <= loose.maxWidth
        val start = (if (modeFits) labelled else icon).firstOrNull()?.measure(loose)
        val room = (loose.maxWidth - (start?.let { it.width + gap } ?: 0)).coerceAtLeast(0)
        val end = (if (whole.width() <= room) whole else compact).firstOrNull()?.measure(loose.copy(maxWidth = room))
        val height = maxOf(start?.height ?: 0, end?.height ?: 0)
        layout(loose.maxWidth, height) {
            start?.placeRelative(0, (height - start.height) / 2)
            end?.placeRelative(loose.maxWidth - end.width, (height - end.height) / 2)
        }
    }
}

/** Agent mark with a crisp bottom-end green online indicator dot while its computer is connected. */
@Composable
internal fun OnlineAgentMark(
    agentId: String,
    size: Dp = 16.dp,
    online: Boolean = true,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Box(
        modifier = modifier.size(size),
        contentAlignment = Alignment.Center,
    ) {
        AgentMark(agentId = agentId, size = size)
        if (online) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .offset(x = 2.dp, y = 2.dp)
                    .size((size / 3f).coerceAtLeast(5.dp))
                    .clip(CircleShape)
                    .background(colors.online)
                    .border(1.5.dp, colors.composerCard, CircleShape),
            )
        }
    }
}

/** Shortens verbose effort labels when the composer model trigger is width-constrained. */
internal fun compactComposerEffortLabel(raw: String): String {
    val trimmed = raw.trim()
    return when {
        trimmed.equals("Extra high", ignoreCase = true) -> "XHigh"
        trimmed.equals("Extra-high", ignoreCase = true) -> "XHigh"
        trimmed.equals("Xhigh", ignoreCase = true) -> "XHigh"
        trimmed.equals("Medium", ignoreCase = true) -> "Med"
        trimmed.equals("Minimal", ignoreCase = true) -> "Min"
        trimmed.equals("Maximum", ignoreCase = true) -> "Max"
        trimmed.equals("Standard", ignoreCase = true) -> "Std"
        trimmed.equals("Balanced", ignoreCase = true) -> "Bal"
        trimmed.equals("Extended", ignoreCase = true) -> "Ext"
        trimmed == "中等" -> "中"
        else -> trimmed
    }
}

/** Resolved layout & interaction state for the composer's trailing Stop and Send/Queue controls. */
internal data class ComposerActionControlsState(
    val showSeparateStop: Boolean,
    val primaryFace: SendFace,
    val primaryEnabled: Boolean,
    val primaryShowsRunningMenu: Boolean,
)

/**
 * Resolves the trailing composer controls so the primary action is ALWAYS anchored on the
 * rightmost edge and a separate Stop circle slides in to its left only when running with a
 * sendable draft payload.
 */
internal fun resolveComposerActionControls(
    isRunning: Boolean,
    hasPayload: Boolean,
    canSendPayload: Boolean,
    steersByDefault: Boolean,
    isArchived: Boolean = false,
    handingOver: Boolean = false,
): ComposerActionControlsState {
    val showSeparateStop = isRunning && hasPayload && canSendPayload && !isArchived && !handingOver
    val primaryFace = when {
        handingOver -> SendFace.Sending
        showSeparateStop -> if (steersByDefault) SendFace.Steer else SendFace.Queue
        isRunning -> SendFace.Stop
        hasPayload && canSendPayload && !isArchived -> SendFace.Send
        else -> SendFace.Idle
    }
    val primaryEnabled = when (primaryFace) {
        SendFace.Idle, SendFace.Sending -> false
        SendFace.Stop -> !isArchived
        SendFace.Send, SendFace.Queue, SendFace.Steer -> canSendPayload && !isArchived
    }
    return ComposerActionControlsState(
        showSeparateStop = showSeparateStop,
        primaryFace = primaryFace,
        primaryEnabled = primaryEnabled,
        primaryShowsRunningMenu = showSeparateStop,
    )
}

/**
 * Shared trailing composer action cluster:
 * - Primary circular button (`Send` / `Idle` / `Stop` / `Queue` / `Steer`) stays anchored on the
 *   rightmost edge.
 * - Separate `Stop` button slides in on the left (`8dp` gap) when running with a sendable draft.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ComposerActionControls(
    state: ComposerActionControlsState,
    steersByDefault: Boolean,
    onSendDefault: () -> Unit,
    onSendExplicit: (steerNow: Boolean) -> Unit,
    onStop: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val stopPress = rememberAskingPress()
    var showRunningMenu by remember { mutableStateOf(false) }

    LaunchedEffect(state.primaryShowsRunningMenu) {
        if (!state.primaryShowsRunningMenu) showRunningMenu = false
    }

    val hitWidth = if (state.showSeparateStop) 38.dp else 40.dp

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Separate Stop button slides in cleanly to the LEFT of the primary Queue/Steer button.
        AnimatedVisibility(
            visible = state.showSeparateStop,
            enter = expandHorizontally(expandFrom = Alignment.End, animationSpec = tween(160)) +
                scaleIn(initialScale = 0.85f, animationSpec = tween(160)) +
                fadeIn(tween(160)),
            exit = shrinkHorizontally(shrinkTowards = Alignment.End, animationSpec = tween(120)) +
                scaleOut(targetScale = 0.85f, animationSpec = tween(120)) +
                fadeOut(tween(120)),
        ) {
            val stopLabel = YuyuStrings.t("Stop")
            val stopInteraction = remember { MutableInteractionSource() }
            Box(
                modifier = Modifier
                    .padding(end = 8.dp)
                    .size(width = 38.dp, height = 40.dp)
                    .semantics {
                        contentDescription = stopLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .clickable(
                        interactionSource = stopInteraction,
                        indication = null,
                    ) { stopPress.run(onStop) },
                contentAlignment = Alignment.Center,
            ) {
                ComposerSendFace(
                    face = SendFace.Stop,
                    stopping = stopPress.shows,
                    modifier = Modifier.yuyuPressScale(
                        pressedScale = 0.90f,
                        interactionSource = stopInteraction,
                    ),
                )
            }
        }

        // Primary button is ALWAYS anchored on the rightmost edge.
        val primaryLabel = when (state.primaryFace) {
            SendFace.Stop -> YuyuStrings.t("Stop")
            SendFace.Queue -> YuyuStrings.t("Queue it")
            SendFace.Steer -> YuyuStrings.t("Send now")
            SendFace.Sending -> YuyuStrings.t("Sending…")
            SendFace.Send, SendFace.Idle -> YuyuStrings.t("Send")
        }
        val primaryInteraction = remember { MutableInteractionSource() }
        Box {
            Box(
                modifier = Modifier
                    .size(width = hitWidth, height = 40.dp)
                    .semantics {
                        contentDescription = primaryLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .then(
                        if (state.primaryShowsRunningMenu) {
                            Modifier.combinedClickable(
                                interactionSource = primaryInteraction,
                                indication = null,
                                enabled = state.primaryEnabled,
                                onClick = onSendDefault,
                                onLongClick = {
                                    haptics.longPress()
                                    showRunningMenu = true
                                },
                            )
                        } else {
                            Modifier.clickable(
                                interactionSource = primaryInteraction,
                                indication = null,
                                enabled = state.primaryEnabled,
                            ) {
                                if (state.primaryFace == SendFace.Stop) {
                                    stopPress.run(onStop)
                                } else {
                                    onSendDefault()
                                }
                            }
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ComposerSendFace(
                    face = state.primaryFace,
                    stopping = stopPress.shows,
                    modifier = Modifier.yuyuPressScale(
                        pressedScale = 0.90f,
                        enabled = state.primaryEnabled,
                        interactionSource = primaryInteraction,
                    ),
                )
            }

            if (state.primaryShowsRunningMenu) {
                DropdownMenu(
                    expanded = showRunningMenu,
                    onDismissRequest = { showRunningMenu = false },
                    modifier = Modifier.background(colors.raised),
                ) {
                    val menuOrder = if (steersByDefault) {
                        listOf(RunningSendMode.STEER, RunningSendMode.QUEUE)
                    } else {
                        listOf(RunningSendMode.QUEUE, RunningSendMode.STEER)
                    }
                    menuOrder.forEach { mode ->
                        if (mode == RunningSendMode.STEER) {
                            DropdownMenuItem(
                                text = {
                                    Column {
                                        Text(
                                            text = YuyuStrings.t("Send now"),
                                            style = YuyuType.body.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                            color = colors.control,
                                        )
                                        Text(
                                            text = YuyuStrings.t("Sends it into this turn straight away"),
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }
                                },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Bolt, size = 16.dp, tint = colors.control) },
                                onClick = {
                                    showRunningMenu = false
                                    onSendExplicit(true)
                                },
                            )
                        } else {
                            DropdownMenuItem(
                                text = {
                                    Column {
                                        Text(
                                            text = YuyuStrings.t("Queue it"),
                                            style = YuyuType.body.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = YuyuStrings.t("Sends when this turn ends"),
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }
                                },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Queue, size = 16.dp, tint = colors.control) },
                                onClick = {
                                    showRunningMenu = false
                                    onSendExplicit(false)
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Formats the TalkBack accessibility label for the composer model trigger: where the model comes from,
 * its name, and the active speed tier (and optional effort/mode label).
 */
internal fun formatModelAccessibilityLabel(
    modelName: String,
    activeSpeed: ActiveSpeed? = null,
    effortLabel: String? = null,
    origin: String? = null,
): String {
    val detail = buildList {
        origin?.takeIf { it.isNotBlank() }?.let { add(it) }
        add(modelName)
        activeSpeed?.label?.takeIf { it.isNotBlank() }?.let { add(it) }
        effortLabel?.takeIf { it.isNotBlank() }?.let { add(it) }
    }.joinToString(", ")
    return YuyuStrings.tf("Model, %@", detail)
}

/**
 * Bare composer model trigger (transparent at rest, subtle `colors.hover` fill only when pressed
 * or open): online agent mark, muted [origin] before the medium ink model name, speed indicator, muted effort
 * or Ultracode suffix, and always-visible trailing chevron. [ModelWithOrigin] says what gives way in a narrow one.
 */
@Composable
internal fun ModelComposerPill(
    agentId: String,
    modelName: String,
    activeSpeed: ActiveSpeed?,
    effortLabel: String?,
    ultracodeOn: Boolean,
    compactSpeed: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    origin: ModelOrigin? = null,
    online: Boolean = true,
    open: Boolean = false,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    val interactionSource = remember { MutableInteractionSource() }
    val isPressed by interactionSource.collectIsPressedAsState()
    val a11yLabel = formatModelAccessibilityLabel(
        modelName = modelName,
        activeSpeed = activeSpeed,
        effortLabel = if (ultracodeOn) "Ultracode" else effortLabel,
        origin = origin?.text,
    )
    val fullEffort = effortLabel?.trim()?.takeIf { it.isNotEmpty() }
    val shortEffort = fullEffort?.let(::compactComposerEffortLabel)?.takeIf { it != fullEffort }
    val modelTextStyle = YuyuType.facts.copy(
        fontSize = 14.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Medium,
    )
    val effortTextStyle = YuyuType.facts.copy(
        fontSize = 14.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Normal,
    )
    val horizontalPad = if (compactSpeed) 4.dp else 8.dp
    val itemSpacing = if (compactSpeed) 4.dp else 6.dp

    Row(
        modifier = modifier
            .heightIn(min = 34.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (isPressed || open) colors.hover else Color.Transparent)
            .alpha(if (enabled) 1f else 0.5f)
            .semantics(mergeDescendants = true) {
                contentDescription = a11yLabel
                role = Role.Button
            }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                enabled = enabled,
                onClick = onClick,
            )
            .padding(horizontal = horizontalPad, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(itemSpacing),
    ) {
        OnlineAgentMark(agentId = agentId, size = 16.dp, online = online)
        ModelWithOrigin(
            origin = origin,
            name = modelName,
            nameStyle = modelTextStyle,
            quietStyle = effortTextStyle,
            quietColor = colors.threadMuted,
            modifier = Modifier.weight(1f, fill = false),
            effort = fullEffort?.takeUnless { ultracodeOn },
            shortEffort = shortEffort?.takeUnless { ultracodeOn },
        ) {
            if (activeSpeed != null || ultracodeOn) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (activeSpeed != null) SpeedTierIndicator(speed = activeSpeed, compact = compactSpeed)
                    if (ultracodeOn) {
                        Text(
                            text = if (compactSpeed) "Ultra" else "Ultracode",
                            style = modelTextStyle,
                            color = colors.ultra,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
            }
        }
        YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.threadFaint)
    }
}

@Composable
internal fun ModeSwitchBanner(
    agentId: String,
    option: ConfigOption,
    pending: ConfigOption.Pending,
    onCancel: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val modeName = option.choiceName(pending.value)
    val dangerous = BotPermissionMode.isFullAccess(pending.value, agentId, modeName)
    val message = pendingModeBannerMessage(pending, option.shownChoiceName(pending.value))
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.card)
            .border(0.5.dp, colors.line, RoundedCornerShape(14.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(
            icon = permissionModeIcon(agentId, pending.value, modeName),
            size = 16.dp,
            tint = if (dangerous) colors.dangerStrong else colors.iconInk,
        )
        Text(
            text = message,
            style = YuyuType.facts,
            color = colors.ink2,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (pending.wait != ConfigOption.PendingWait.RESTARTING && onCancel != null) {
            Text(
                text = YuyuStrings.t("Cancel"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onCancel)
                    .padding(horizontal = 4.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun ProviderSwitchBanner(
    agentId: String,
    notice: SessionProviderNotice,
    onUndo: () -> Unit,
) {
    val colors = Palette.colors
    val targetLabel = modelWords(notice.targetOrigin, notice.targetModelName)
    val message = if (notice.mode == SessionProviderNotice.Mode.HANDOFF) {
        YuyuStrings.tf("Next message hands off to %@.", targetLabel)
    } else {
        YuyuStrings.tf("Switches to %@ on next turn.", targetLabel)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.card)
            .border(0.5.dp, colors.line, RoundedCornerShape(14.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AgentMark(agentId = agentId, size = 16.dp)
        Text(
            text = message,
            style = YuyuType.facts,
            color = colors.ink2,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = YuyuStrings.t("Undo"),
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = colors.control,
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .clickable(onClick = onUndo)
                .padding(horizontal = 4.dp, vertical = 4.dp),
        )
    }
}

/**
 * Compact speed indicator matching Desktop and iOS badge tones:
 * - Legacy boolean fast toggle: accent blue bolt.
 * - Multi-tier `service-tier`: accent blue badge for Fast, amber/warning badge for Ultrafast.
 *   When [compact] is true on narrow widths, Fast collapses to a blue bolt and Ultrafast collapses
 *   to an amber-tinted bolt pill so both tiers remain distinct without crushing the model name.
 */
@Composable
internal fun SpeedTierIndicator(
    speed: ActiveSpeed,
    compact: Boolean = false,
) {
    val colors = Palette.colors
    val fg = if (speed.isUltrafast) colors.warning else colors.control
    val bg = if (speed.isUltrafast) colors.warning.copy(alpha = 0.14f) else colors.control.copy(alpha = 0.12f)

    if (!speed.isSelect || (compact && !speed.isUltrafast)) {
        YuyuIconView(
            icon = YuyuIcon.Bolt,
            size = 14.dp,
            tint = fg,
            modifier = Modifier.clearAndSetSemantics {},
        )
    } else {
        Row(
            modifier = Modifier
                .height(18.dp)
                .clip(RoundedCornerShape(5.dp))
                .background(bg)
                .clearAndSetSemantics {}
                .padding(horizontal = if (compact) 4.dp else 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.5.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Bolt, size = 11.dp, tint = fg)
            if (!compact) {
                Text(
                    text = speed.label,
                    style = YuyuType.tag.copy(
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        lineHeight = 12.sp,
                    ),
                    color = fg,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

/**
 * Measures [full] first; when it fits within [availableWidth], places [full], otherwise
 * subcomposes and measures [compact] bounded to [availableWidth] so trailing chevrons never clip.
 */
@Composable
internal fun HorizontalFitOrCompact(
    availableWidth: Dp,
    modifier: Modifier = Modifier,
    full: @Composable () -> Unit,
    compact: @Composable () -> Unit,
) {
    SubcomposeLayout(modifier = modifier) { constraints ->
        val limitPx = availableWidth.roundToPx().coerceAtLeast(0)
        val unconstrained = constraints.copy(minWidth = 0, maxWidth = Constraints.Infinity)
        val fullPlaceables = subcompose("full", full).map { it.measure(unconstrained) }
        val fullWidth = fullPlaceables.maxOfOrNull { it.width } ?: 0
        val chosen = if (fullWidth <= limitPx) {
            fullPlaceables
        } else {
            val bounded = constraints.copy(minWidth = 0, maxWidth = limitPx)
            subcompose("compact", compact).map { it.measure(bounded) }
        }
        val width = (chosen.maxOfOrNull { it.width } ?: 0).coerceAtMost(limitPx)
        val height = chosen.maxOfOrNull { it.height } ?: 0
        layout(width.coerceAtLeast(constraints.minWidth), height.coerceAtLeast(constraints.minHeight)) {
            chosen.forEach { it.placeRelative(0, 0) }
        }
    }
}

// ============================================================================
// Composer bottom tray row (`placeRow`: leading host/project, trailing metrics)
// ============================================================================

/** Horizontal slot order of the composer tray row. */
internal enum class ComposerFooterSlot {
    PLACE,
    METRICS,
}

internal val COMPOSER_FOOTER_SLOT_ORDER: List<ComposerFooterSlot> = listOf(
    ComposerFooterSlot.PLACE,
    ComposerFooterSlot.METRICS,
)

/** Compact duration name shown beside the plan-limit ring in the composer tray (e.g. `"5h"`, `"7d"`). */
internal fun planLimitShortName(limit: PlanLimit): String {
    val length = limit.lengthMs
    if (limit.model != null && length != null && length >= 3_600_000.0) {
        if (length == 5.0 * 3_600_000.0) return YuyuStrings.t("5h")
        if (length == 7.0 * 86_400_000.0) return YuyuStrings.t("7d")
        val hours = (length / 3_600_000.0).roundToInt()
        return if (hours % 24 == 0) {
            val days = hours / 24
            if (YuyuStrings.isChinese()) "${days}天" else "${days}d"
        } else {
            if (YuyuStrings.isChinese()) "${hours}小时" else "${hours}h"
        }
    }
    return planLimitBarName(limit)
}

/** Full short window label including optional model scope (e.g. `"Opus 7d"` or `"5h"`). */
internal fun planLimitBarName(limit: PlanLimit): String {
    val lengthName = planLimitLengthName(limit)
    val scope = limit.scope
    return if (!scope.isNullOrBlank()) "$scope $lengthName" else lengthName
}

private fun planLimitLengthName(limit: PlanLimit): String = when (limit.window) {
    "quota" -> YuyuStrings.t("Usage")
    "five_hour", "rolling" -> YuyuStrings.t("5h")
    "seven_day", "weekly" -> YuyuStrings.t("7d")
    "monthly" -> YuyuStrings.t("30d")
    "annual" -> YuyuStrings.t("1y")
    else -> {
        val length = limit.lengthMs
        if (length != null && length >= 60_000.0) {
            val minutes = (length / 60_000.0).toInt()
            when {
                minutes % 1440 == 0 -> {
                    val days = minutes / 1440
                    if (YuyuStrings.isChinese()) "${days}天" else "${days}d"
                }
                minutes % 60 == 0 -> {
                    val hours = minutes / 60
                    if (YuyuStrings.isChinese()) "${hours}小时" else "${hours}h"
                }
                else -> YuyuStrings.tf("%lldm", minutes)
            }
        } else {
            limit.label.substringAfterLast(" \u00B7 ").ifBlank { limit.label }
        }
    }
}

/** Ordered usage indicators displayed on the trailing side of the composer bottom tray row. */
internal sealed interface ComposerFooterMetric {
    data class Limit(
        val usedShare: Float,
        val displayShare: Float,
        val displayPercent: Int,
        val shortName: String,
        val fullName: String,
        val showRemaining: Boolean = false,
    ) : ComposerFooterMetric

    data class Cache(val indicator: PromptCacheFooterIndicator) : ComposerFooterMetric

    data class Context(
        val share: Float,
        val percent: Int,
        val pending: Boolean = false,
    ) : ComposerFooterMetric
}

/** Structured presentation model for the composer bottom tray row. */
internal data class ComposerFooterModel(
    val slots: List<ComposerFooterSlot>,
    val hostName: String,
    val projectSegment: String,
    val metrics: List<ComposerFooterMetric>,
) {
    val placeLabel: String
        get() = when {
            hostName.isNotEmpty() && projectSegment.isNotEmpty() -> "$hostName \u00B7 $projectSegment"
            hostName.isNotEmpty() -> hostName
            else -> projectSegment
        }
}

/** Progressive degradation tiers for trailing tray metrics on constrained widths. */
internal enum class ComposerFooterMetricsTier {
    FULL,
    COMPACT_LIMIT,
}

/** Computed horizontal placement and active degradation tier for the composer tray row. */
internal data class ComposerFooterTierPlan(
    val tier: ComposerFooterMetricsTier,
    val leadingWidthPx: Int,
    val trailingWidthPx: Int,
    val leadingX: Int,
    val trailingX: Int,
)

/**
 * Builds the composer bottom tray row model with host/project on the leading side and up to three
 * trailing items: tightest [CardWindow] gauge (`7d 5%`), alert-only prompt cache notice, and
 * context usage pie (`90%` or `—`). Throughput (`tok/s`) lives only in Session Info / TurnEndRow.
 */
internal fun buildComposerFooterModel(
    hostName: String,
    projectFolder: String,
    projectName: String? = null,
    isScratch: Boolean = false,
    tightestLimit: CardWindow? = null,
    planDisplayMode: PlanLimitDisplayMode = PlanLimitDisplayMode.USED,
    usage: SessionUsage?,
    promptCache: PromptCacheFooterIndicator? = null,
): ComposerFooterModel {
    val trimmedHost = hostName.trim()
    val folderName = projectFolder
        .trimEnd('/', '\\')
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .trim()
    val projectSegment = when {
        isScratch -> YuyuStrings.t("No project")
        !projectName.isNullOrBlank() -> projectName.trim()
        else -> folderName
    }

    val metrics = buildList {
        if (tightestLimit != null) {
            val usedPct = if (tightestLimit.reached) 100 else tightestLimit.percent.coerceIn(0, 100)
            val displayPct = tightestLimit.shownPercent(planDisplayMode)
            add(
                ComposerFooterMetric.Limit(
                    usedShare = usedPct / 100f,
                    displayShare = tightestLimit.shownShare(planDisplayMode).toFloat(),
                    displayPercent = displayPct,
                    shortName = planLimitShortName(tightestLimit.limit),
                    fullName = planLimitBarName(tightestLimit.limit),
                    showRemaining = planDisplayMode.showsRemaining,
                ),
            )
        }
        if (promptCache != null) {
            add(ComposerFooterMetric.Cache(promptCache))
        }
        if (usage != null && (usage.effectiveSize > 0 || usage.pending == true)) {
            val pending = usage.pending == true
            val share = if (!pending && usage.effectiveSize > 0) usage.share.toFloat() else 0f
            add(
                ComposerFooterMetric.Context(
                    share = share,
                    percent = (share * 100f).roundToInt(),
                    pending = pending,
                ),
            )
        }
    }

    return ComposerFooterModel(
        slots = COMPOSER_FOOTER_SLOT_ORDER,
        hostName = trimmedHost,
        projectSegment = projectSegment,
        metrics = metrics,
    )
}

/**
 * Resolves non-overlapping horizontal bounds for the leading host/project items and the trailing
 * metrics across progressive fallback tiers (`FULL` with limit window name -> `COMPACT_LIMIT` with
 * percentage-only limit gauge) while keeping the leading place readable.
 */
internal fun resolveComposerFooterTierPlan(
    totalWidthPx: Int,
    gapPx: Int,
    minLeadingWidthPx: Int,
    tierWidthsPx: List<Pair<ComposerFooterMetricsTier, Int>>,
): ComposerFooterTierPlan {
    val safeTotal = totalWidthPx.coerceAtLeast(0)
    val safeGap = gapPx.coerceAtLeast(0)
    val safeMinLeading = minLeadingWidthPx.coerceAtLeast(0)
    val candidates = tierWidthsPx.ifEmpty { listOf(ComposerFooterMetricsTier.FULL to 0) }
    val chosen = candidates.firstOrNull { (_, width) ->
        width.coerceAtLeast(0) + safeGap + safeMinLeading <= safeTotal
    } ?: candidates.last()
    val trailingWidth = chosen.second.coerceAtLeast(0).coerceAtMost(safeTotal)
    val leadingWidth = (safeTotal - trailingWidth - safeGap).coerceAtLeast(0)
    val trailingX = (safeTotal - trailingWidth).coerceAtLeast(0)
    return ComposerFooterTierPlan(
        tier = chosen.first,
        leadingWidthPx = leadingWidth,
        trailingWidthPx = trailingWidth,
        leadingX = 0,
        trailingX = trailingX,
    )
}

/** Crisp 5dp-7dp connection signal dot (solid for online/active/failed, stroked ring for offline). */
@Composable
internal fun TraySignalDot(
    state: HostLinkVisual,
    size: Dp = 5.dp,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Canvas(modifier = modifier.size(size)) {
        val r = this.size.minDimension / 2f
        val center = Offset(this.size.width / 2f, this.size.height / 2f)
        when (state) {
            HostLinkVisual.Online -> drawCircle(color = colors.online, radius = r, center = center)
            HostLinkVisual.Connecting -> drawCircle(color = colors.ink3, radius = r, center = center)
            HostLinkVisual.Reconnecting -> drawCircle(color = colors.warning, radius = r, center = center)
            HostLinkVisual.Failed -> drawCircle(color = colors.dangerStrong, radius = r, center = center)
            HostLinkVisual.Offline -> {
                val strokePx = 1.2.dp.toPx()
                drawCircle(
                    color = colors.ink3,
                    radius = (r - strokePx / 2f).coerceAtLeast(0.5f),
                    center = center,
                    style = Stroke(width = strokePx),
                )
            }
        }
    }
}

/** Host OS icon (`14dp`) with a `5dp` corner connection signal dot anchored at top-end. */
@Composable
internal fun HostSystemIconWithSignal(
    platform: String?,
    signal: HostLinkVisual,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Box(
        modifier = modifier.padding(end = 3.dp),
        contentAlignment = Alignment.Center,
    ) {
        HostSystemIcon(
            system = platform,
            size = 14.dp,
            tint = colors.iconInk,
        )
        TraySignalDot(
            state = signal,
            size = 5.dp,
            modifier = Modifier
                .align(Alignment.TopEnd)
                .offset(x = 3.dp, y = (-2).dp),
        )
    }
}

/**
 * Offline / reconnecting status pill rendered on the right of the composer tray row, with [words]
 * in place of the state's name.
 */
@Composable
internal fun TrayConnectionBadge(
    signal: HostLinkVisual,
    modifier: Modifier = Modifier,
    words: String? = null,
) {
    val colors = Palette.colors
    val label = words ?: when (signal) {
        HostLinkVisual.Connecting -> YuyuStrings.t("Connecting…")
        HostLinkVisual.Reconnecting -> YuyuStrings.t("Reconnecting…")
        HostLinkVisual.Offline -> YuyuStrings.t("Offline")
        HostLinkVisual.Failed -> YuyuStrings.t("Failed")
        HostLinkVisual.Online -> YuyuStrings.t("Online")
    }
    val fg = when (signal) {
        HostLinkVisual.Connecting -> colors.ink3
        HostLinkVisual.Reconnecting -> colors.warning
        HostLinkVisual.Offline -> colors.ink3
        HostLinkVisual.Failed -> colors.danger
        HostLinkVisual.Online -> colors.online
    }
    val bg = when (signal) {
        HostLinkVisual.Connecting -> colors.subtle
        HostLinkVisual.Reconnecting -> colors.warningTint
        HostLinkVisual.Offline -> colors.selected
        HostLinkVisual.Failed -> colors.dangerTint
        HostLinkVisual.Online -> colors.successTint
    }

    Row(
        modifier = modifier
            .height(22.dp)
            .clip(CircleShape)
            .background(bg)
            .clearAndSetSemantics { contentDescription = label }
            .padding(start = 7.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        TraySignalDot(state = signal, size = 7.dp)
        Text(
            text = label,
            style = YuyuType.tag.copy(
                fontSize = 11.5.sp,
                lineHeight = 14.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = fg,
            maxLines = 1,
            softWrap = false,
        )
    }
}

/** Single tightest plan-limit ring (`15dp`, `2.3dp` stroke) matching iOS `LimitRing`. */
@Composable
internal fun PlanLimitSingleRing(
    usedShare: Float,
    displayShare: Float,
    modifier: Modifier = Modifier,
    size: Dp = 15.dp,
    strokeWidth: Dp = 2.3.dp,
) {
    val colors = Palette.colors
    val used = usedShare.coerceIn(0f, 1f)
    val sweep = displayShare.coerceIn(0f, 1f)
    val arcColor = when {
        used >= 0.90f -> colors.limitBad
        used >= 0.70f -> colors.limitWarn
        else -> colors.limitOk
    }
    Canvas(modifier = modifier.size(size)) {
        val sw = strokeWidth.toPx()
        val inset = sw / 2f
        val diameter = (this.size.minDimension - sw).coerceAtLeast(1f)
        drawArc(
            color = colors.ringTrack,
            startAngle = 0f,
            sweepAngle = 360f,
            useCenter = false,
            topLeft = Offset(inset, inset),
            size = Size(diameter, diameter),
            style = Stroke(width = sw),
        )
        if (sweep > 0f) {
            drawArc(
                color = arcColor,
                startAngle = -90f,
                sweepAngle = 360f * sweep,
                useCenter = false,
                topLeft = Offset(inset, inset),
                size = Size(diameter, diameter),
                style = Stroke(width = sw, cap = StrokeCap.Round),
            )
        }
    }
}

/**
 * Balanced two-item leading layout for the tray row: renders both host and project at their natural
 * widths when they fit, and shares space fairly without starving the longer label when constrained.
 */
@Composable
internal fun TwoPartTrayPlaceLayout(
    gap: Dp = 10.dp,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Layout(modifier = modifier, content = content) { measurables, constraints ->
        if (measurables.isEmpty()) {
            return@Layout layout(0, constraints.minHeight) {}
        }
        val maxW = constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        if (measurables.size == 1 || maxW == Constraints.Infinity) {
            val placeables = measurables.map { it.measure(loose) }
            val gapPx = if (placeables.size > 1) gap.roundToPx() else 0
            val w = placeables.sumOf { it.width } + gapPx * (placeables.size - 1)
            val h = maxOf(placeables.maxOfOrNull { it.height } ?: 0, constraints.minHeight)
            return@Layout layout(w.coerceAtMost(maxW), h) {
                var x = 0
                placeables.forEach { p ->
                    p.placeRelative(x, (h - p.height) / 2)
                    x += p.width + gapPx
                }
            }
        }
        val gapPx = gap.roundToPx()
        val budget = (maxW - gapPx).coerceAtLeast(0)
        val nat0 = measurables[0].maxIntrinsicWidth(constraints.maxHeight)
        val nat1 = measurables[1].maxIntrinsicWidth(constraints.maxHeight)
        val (w0, w1) = if (nat0 + nat1 <= budget) {
            nat0 to nat1
        } else {
            val half = budget / 2
            when {
                nat0 <= half -> nat0 to (budget - nat0).coerceAtLeast(0)
                nat1 <= half -> (budget - nat1).coerceAtLeast(0) to nat1
                else -> half to (budget - half)
            }
        }
        val p0 = measurables[0].measure(loose.copy(maxWidth = w0))
        val p1 = measurables[1].measure(loose.copy(maxWidth = w1))
        val totalW = (p0.width + gapPx + p1.width).coerceAtMost(maxW)
        val h = maxOf(p0.height, p1.height, constraints.minHeight)
        layout(totalW, h) {
            p0.placeRelative(0, (h - p0.height) / 2)
            p1.placeRelative(p0.width + gapPx, (h - p1.height) / 2)
        }
    }
}

@Composable
internal fun ComposerFooterRow(
    model: ComposerFooterModel,
    hostPlatform: String?,
    linkVisual: HostLinkVisual,
    isOnline: Boolean,
    /** The draft is still what the app wrote for the user to send. */
    asWritten: Boolean,
    projectIcon: ProjectIcon?,
    isRepository: Boolean,
    isScratch: Boolean,
    horizontalPadding: Dp,
    onClick: () -> Unit,
) {
    val isConnectingOrReconnecting = linkVisual == HostLinkVisual.Connecting || linkVisual == HostLinkVisual.Reconnecting
    val projectDimmed = !isOnline && !isConnectingOrReconnecting

    SubcomposeLayout(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 34.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = horizontalPadding),
    ) { constraints ->
        val gapPx = 8.dp.roundToPx()
        val minLeadingPx = 110.dp.roundToPx()
        val minRowHeightPx = 34.dp.roundToPx()
        val unconstrained = Constraints(
            minWidth = 0,
            maxWidth = Constraints.Infinity,
            minHeight = 0,
            maxHeight = constraints.maxHeight,
        )

        val hasCacheAlert = model.metrics.any { it is ComposerFooterMetric.Cache }
        val hasLimit = model.metrics.any { it is ComposerFooterMetric.Limit }

        val chosenTrailing: List<androidx.compose.ui.layout.Placeable>
        val plan: ComposerFooterTierPlan
        val totalWidth: Int

        if (!isOnline || asWritten) {
            val badgePlaceables = subcompose("trailing_offline") {
                if (isOnline) WrittenNotSent() else TrayConnectionBadge(signal = linkVisual)
            }.map { it.measure(unconstrained) }
            val badgeWidth = badgePlaceables.maxOfOrNull { it.width } ?: 0
            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                (badgeWidth + gapPx + minLeadingPx).coerceAtLeast(constraints.minWidth)
            }
            plan = resolveComposerFooterTierPlan(
                totalWidthPx = totalWidth,
                gapPx = gapPx,
                minLeadingWidthPx = minLeadingPx,
                tierWidthsPx = listOf(ComposerFooterMetricsTier.FULL to badgeWidth),
            )
            chosenTrailing = badgePlaceables
        } else if (model.metrics.isEmpty()) {
            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                minLeadingPx.coerceAtLeast(constraints.minWidth)
            }
            plan = ComposerFooterTierPlan(
                tier = ComposerFooterMetricsTier.FULL,
                leadingWidthPx = totalWidth,
                trailingWidthPx = 0,
                leadingX = 0,
                trailingX = totalWidth,
            )
            chosenTrailing = emptyList()
        } else {
            val fullShowsLimitName = !hasCacheAlert
            val fullPlaceables = subcompose("trailing_full") {
                ComposerFooterMetricsRow(
                    metrics = model.metrics,
                    showLimitWindowName = fullShowsLimitName,
                )
            }.map { it.measure(unconstrained) }
            val fullWidth = fullPlaceables.maxOfOrNull { it.width } ?: 0

            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                (fullWidth + gapPx + minLeadingPx).coerceAtLeast(constraints.minWidth)
            }

            val measuredByTier = LinkedHashMap<ComposerFooterMetricsTier, List<androidx.compose.ui.layout.Placeable>>()
            val tierWidths = ArrayList<Pair<ComposerFooterMetricsTier, Int>>(2)
            measuredByTier[ComposerFooterMetricsTier.FULL] = fullPlaceables
            tierWidths.add(ComposerFooterMetricsTier.FULL to fullWidth)

            if (hasLimit && fullShowsLimitName && fullWidth + gapPx + minLeadingPx > totalWidth) {
                val compactPlaceables = subcompose("trailing_compact_limit") {
                    ComposerFooterMetricsRow(
                        metrics = model.metrics,
                        showLimitWindowName = false,
                    )
                }.map { it.measure(unconstrained) }
                val compactWidth = compactPlaceables.maxOfOrNull { it.width } ?: 0
                measuredByTier[ComposerFooterMetricsTier.COMPACT_LIMIT] = compactPlaceables
                tierWidths.add(ComposerFooterMetricsTier.COMPACT_LIMIT to compactWidth)
            }

            plan = resolveComposerFooterTierPlan(
                totalWidthPx = totalWidth,
                gapPx = gapPx,
                minLeadingWidthPx = minLeadingPx,
                tierWidthsPx = tierWidths,
            )
            val chosenRaw = measuredByTier[plan.tier] ?: fullPlaceables
            val chosenRawWidth = chosenRaw.maxOfOrNull { it.width } ?: 0
            chosenTrailing = if (chosenRawWidth <= totalWidth) {
                chosenRaw
            } else {
                subcompose("trailing_clamped") {
                    ComposerFooterMetricsRow(
                        metrics = model.metrics,
                        showLimitWindowName = false,
                    )
                }.map { it.measure(constraints.copy(minWidth = 0, maxWidth = plan.trailingWidthPx)) }
            }
        }

        val leadingPlaceables = if (plan.leadingWidthPx > 0) {
            subcompose("leading_place") {
                ComposerFooterPlaceRow(
                    hostPlatform = hostPlatform,
                    linkVisual = linkVisual,
                    hostName = model.hostName,
                    projectSegment = model.projectSegment,
                    projectIcon = projectIcon,
                    isRepository = isRepository,
                    isScratch = isScratch,
                    projectDimmed = projectDimmed,
                )
            }.map {
                it.measure(
                    Constraints(
                        minWidth = 0,
                        maxWidth = plan.leadingWidthPx,
                        minHeight = 0,
                        maxHeight = constraints.maxHeight,
                    ),
                )
            }
        } else {
            emptyList()
        }

        val height = maxOf(
            minRowHeightPx,
            leadingPlaceables.maxOfOrNull { it.height } ?: 0,
            chosenTrailing.maxOfOrNull { it.height } ?: 0,
            constraints.minHeight,
        )

        layout(totalWidth, height) {
            model.slots.forEach { slot ->
                when (slot) {
                    ComposerFooterSlot.PLACE -> {
                        leadingPlaceables.forEach { placeable ->
                            val y = (height - placeable.height) / 2
                            placeable.placeRelative(plan.leadingX, y)
                        }
                    }

                    ComposerFooterSlot.METRICS -> {
                        chosenTrailing.forEach { placeable ->
                            val y = (height - placeable.height) / 2
                            val x = (totalWidth - placeable.width).coerceAtLeast(0)
                            placeable.placeRelative(x, y)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ComposerFooterPlaceRow(
    hostPlatform: String?,
    linkVisual: HostLinkVisual,
    hostName: String,
    projectSegment: String,
    projectIcon: ProjectIcon?,
    isRepository: Boolean,
    isScratch: Boolean,
    projectDimmed: Boolean,
) {
    val colors = Palette.colors
    val trayTextStyle = YuyuType.facts.copy(fontSize = 12.5.sp, lineHeight = 16.sp)

    TwoPartTrayPlaceLayout(gap = 10.dp) {
        if (hostName.isNotEmpty()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                HostSystemIconWithSignal(
                    platform = hostPlatform,
                    signal = linkVisual,
                )
                Text(
                    text = hostName,
                    style = trayTextStyle,
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (projectSegment.isNotEmpty()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (isScratch) {
                    DashedFolderMark(
                        size = 15.dp,
                        color = colors.iconInk,
                        modifier = Modifier.alpha(if (projectDimmed) 0.5f else 1f),
                    )
                } else {
                    ProjectIconMark(
                        icon = projectIcon,
                        size = 15.dp,
                        iconDefaultTint = colors.iconInk,
                        isRepository = isRepository,
                        modifier = Modifier.alpha(if (projectDimmed) 0.5f else 1f),
                    )
                }
                Text(
                    text = projectSegment,
                    style = trayTextStyle,
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
internal fun ComposerFooterMetricsRow(
    metrics: List<ComposerFooterMetric>,
    showLimitWindowName: Boolean = true,
) {
    val colors = Palette.colors
    val metricTextStyle = YuyuType.facts.copy(fontSize = 12.5.sp, lineHeight = 16.sp).tabular

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
    ) {
        metrics.forEach { metric ->
            when (metric) {
                is ComposerFooterMetric.Limit -> {
                    val a11y = if (metric.showRemaining) {
                        YuyuStrings.tf("%@ limit, %lld%% left", metric.fullName, metric.displayPercent)
                    } else {
                        YuyuStrings.tf("%@ limit, %lld%% used", metric.fullName, metric.displayPercent)
                    }
                    Row(
                        modifier = Modifier.clearAndSetSemantics { contentDescription = a11y },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        PlanLimitSingleRing(
                            usedShare = metric.usedShare,
                            displayShare = metric.displayShare,
                            size = 15.dp,
                            strokeWidth = 2.3.dp,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            if (showLimitWindowName && metric.shortName.isNotEmpty()) {
                                Text(
                                    text = metric.shortName,
                                    style = metricTextStyle,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    softWrap = false,
                                )
                            }
                            Text(
                                text = "${metric.displayPercent}%",
                                style = metricTextStyle,
                                color = colors.ink2,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                }

                is ComposerFooterMetric.Cache -> {
                    CacheTrayIndicatorRow(indicator = metric.indicator)
                }

                is ComposerFooterMetric.Context -> {
                    val a11y = if (metric.pending) {
                        YuyuStrings.t("Context · waiting for next reply")
                    } else {
                        YuyuStrings.tf("Context %lld%% used", metric.percent)
                    }
                    Row(
                        modifier = Modifier.clearAndSetSemantics { contentDescription = a11y },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        ContextPie(fraction = metric.share, size = 15.dp)
                        Text(
                            text = if (metric.pending) "\u2014" else "${metric.percent}%",
                            style = metricTextStyle,
                            color = colors.ink2,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
            }
        }
    }
}

/** Borderless amber prompt-cache alert indicator shown only on ending/expired/drop while idle. */
@Composable
internal fun CacheTrayIndicatorRow(
    indicator: PromptCacheFooterIndicator,
) {
    val colors = Palette.colors
    val icon = when (indicator.iconKind) {
        PromptCacheIconKind.TIMER -> YuyuIcon.Timer
        PromptCacheIconKind.DATABASE -> YuyuIcon.Database
    }
    Row(
        modifier = Modifier.clearAndSetSemantics { contentDescription = indicator.contentDescription },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.5.dp),
    ) {
        YuyuIconView(icon = icon, size = 12.dp, tint = colors.warning)
        Text(
            text = indicator.label,
            style = YuyuType.facts.copy(
                fontSize = 12.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
            ).tabular,
            color = colors.warning,
            maxLines = 1,
            softWrap = false,
        )
    }
}

// ============================================================================
// + 附件与命令面板、@ 文件搜索 Sheet、/ 命令列表 Sheet、发送历史 Sheet、粘贴预览弹窗
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ComposerPlusSheet(
    hasCommands: Boolean,
    hasHistory: Boolean,
    hasProjectFolder: Boolean,
    canCapturePhoto: Boolean = false,
    onTakePhoto: (() -> Unit)? = null,
    onPickImage: () -> Unit,
    onPickFile: () -> Unit,
    onMentionProjectFile: () -> Unit,
    onOpenCommands: () -> Unit,
    onOpenHistory: () -> Unit,
    onOpenSideChat: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 14.dp)
                .padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = YuyuStrings.t("Add to message"),
                style = YuyuType.section,
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            )
            if (canCapturePhoto && onTakePhoto != null) {
                PlusSheetActionRow(
                    icon = YuyuIcon.Camera,
                    title = YuyuStrings.t("Take photo"),
                    subtitle = YuyuStrings.t("Take a photo with the camera"),
                    onClick = onTakePhoto,
                )
            }
            PlusSheetActionRow(
                icon = YuyuIcon.Image,
                title = YuyuStrings.t("Photo library"),
                subtitle = YuyuStrings.t("Attach photos from this device"),
                onClick = onPickImage,
            )
            PlusSheetActionRow(
                icon = YuyuIcon.Attach,
                title = YuyuStrings.t("Choose files"),
                subtitle = YuyuStrings.t("Upload files to the host"),
                onClick = onPickFile,
            )
            if (hasProjectFolder) {
                PlusSheetActionRow(
                    icon = YuyuIcon.At,
                    title = YuyuStrings.t("Mention project file"),
                    subtitle = YuyuStrings.t("Fuzzy search files in this workspace"),
                    onClick = onMentionProjectFile,
                )
            }
            if (hasCommands) {
                PlusSheetActionRow(
                    icon = YuyuIcon.Slash,
                    title = YuyuStrings.t("Slash commands"),
                    subtitle = YuyuStrings.t("Browse available session commands"),
                    onClick = onOpenCommands,
                )
            }
            if (hasHistory) {
                PlusSheetActionRow(
                    icon = YuyuIcon.History,
                    title = YuyuStrings.t("Sent history"),
                    subtitle = YuyuStrings.t("Reuse a previous message"),
                    onClick = onOpenHistory,
                )
            }
            HorizontalDivider(
                color = colors.lineSubtle,
                thickness = 0.5.dp,
                modifier = Modifier.padding(vertical = 4.dp),
            )
            PlusSheetActionRow(
                icon = YuyuIcon.SideChat,
                title = YuyuStrings.t("Ask in side chat"),
                subtitle = YuyuStrings.t("Ask a quick /btw question without interrupting"),
                tint = colors.control,
                onClick = onOpenSideChat,
            )
        }
    }
}

@Composable
internal fun PlusSheetActionRow(
    icon: YuyuIcon,
    title: String,
    subtitle: String,
    tint: Color = Palette.colors.iconInk,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = icon, size = 18.dp, tint = tint)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(text = title, style = YuyuType.body.copy(fontWeight = FontWeight.Medium), color = colors.ink)
            Text(text = subtitle, style = YuyuType.facts, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MentionFilePickerSheet(
    paths: List<String>,
    loading: Boolean,
    onPick: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by remember { mutableStateOf("") }
    val filtered = remember(query, paths) {
        if (query.isBlank()) paths.take(40)
        else PathFilter.filter(query, paths, 40).matches.map { it.path }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = YuyuStrings.t("Mention file"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            SheetSearchBar(
                value = query,
                onValueChange = { query = it },
                placeholder = YuyuStrings.t("Search project files…"),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 120.dp, max = 380.dp)
                    .sheetProtectedBody()
                    .verticalScroll(rememberScrollState()),
            ) {
                when {
                    loading && paths.isEmpty() -> {
                        Text(YuyuStrings.t("Loading project files…"), style = YuyuType.facts, color = colors.ink3, modifier = Modifier.padding(12.dp))
                    }
                    filtered.isEmpty() -> {
                        Text(YuyuStrings.t("No matching files"), style = YuyuType.facts, color = colors.ink3, modifier = Modifier.padding(12.dp))
                    }
                    else -> {
                        filtered.forEachIndexed { idx, path ->
                            if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .clickable { onPick(path) }
                                    .padding(horizontal = 10.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.File, size = 16.dp, tint = colors.ink3)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(path.substringAfterLast('/'), style = YuyuType.body.copy(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val dir = path.substringBeforeLast('/', "")
                                    if (dir.isNotEmpty()) {
                                        Text(dir, style = YuyuType.tag, color = colors.faint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SlashCommandsSheet(
    commands: List<SlashCommand>,
    onPick: (SlashCommand) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by remember { mutableStateOf("") }
    val filtered = remember(query, commands) {
        filterSlashCommands(commands, query)
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = YuyuStrings.t("Slash commands"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            SheetSearchBar(
                value = query,
                onValueChange = { query = it },
                placeholder = YuyuStrings.t("Filter commands…"),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 380.dp)
                    .sheetProtectedBody()
                    .verticalScroll(rememberScrollState()),
            ) {
                filtered.forEachIndexed { idx, cmd ->
                    if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onPick(cmd) }
                            .padding(horizontal = 10.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text("/${cmd.name}", style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold), color = colors.control)
                            if (!cmd.inputHint.isNullOrBlank()) {
                                Text(cmd.inputHint!!, style = YuyuType.tag, color = colors.faint)
                            }
                        }
                        if (cmd.description.isNotBlank()) {
                            Text(cmd.description, style = YuyuType.facts, color = colors.ink3, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SentHistorySheet(
    items: List<String>,
    onPick: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = YuyuStrings.t("Sent history"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 380.dp)
                    .sheetProtectedBody()
                    .verticalScroll(rememberScrollState()),
            ) {
                items.forEachIndexed { idx, text ->
                    if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    Text(
                        text = text,
                        style = YuyuType.body.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onPick(text) }
                            .padding(horizontal = 10.dp, vertical = 10.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun PastedBlockPreviewDialog(
    block: PastedText,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = YuyuStrings.tf("Pasted text (%lld chars)", block.text.length),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
        },
        text = {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.codeBlock)
                    .verticalScroll(rememberScrollState())
                    .padding(10.dp),
            ) {
                Text(
                    text = block.text.take(4000) + if (block.text.length > 4000) "\n…" else "",
                    style = YuyuType.code,
                    color = colors.threadInk,
                )
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = { clipboard.setText(AnnotatedString(block.text)) }) {
                    Text(YuyuStrings.t("Copy"), color = colors.control)
                }
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Done"), color = colors.ink)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onRemove) {
                Text(YuyuStrings.t("Remove"), color = colors.dangerStrong)
            }
        },
    )
}

@Composable
private fun SheetSearchBar(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(40.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(0.5.dp, colors.line, shape)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Search, size = 16.dp, tint = colors.faint)
        Box(modifier = Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(placeholder, style = YuyuType.body.copy(fontSize = 15.sp), color = colors.faint)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = YuyuType.body.copy(fontSize = 15.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.control),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (value.isNotEmpty()) {
            YuyuIconView(
                icon = YuyuIcon.XCircle,
                size = 16.dp,
                tint = colors.faint,
                modifier = Modifier.clickable { onValueChange("") },
            )
        }
    }
}

// ============================================================================
// 文本、附件读取与模式名辅助函数
// ============================================================================

/** A mode in a word or two, by the computer's own name for it; others by the name [shown]. */
internal fun compactModeLabel(name: String, shown: String): String {
    val lower = name.lowercase(Locale.ROOT)
    return when {
        "bypass" in lower || "full" in lower || "danger" in lower -> YuyuStrings.t("Bypass")
        "accept" in lower && "edit" in lower -> YuyuStrings.t("Auto-edit")
        "plan" in lower -> YuyuStrings.t("Plan")
        "default" in lower || "ask" in lower -> YuyuStrings.t("Ask (permission)")
        else -> shown
    }
}

/**
 * Floating notice shown above the composer when the session prompt cache has expired and the user
 * has drafted a message, with an optional "Summarize first" switch matching iOS `CacheExpiredPop`.
 */
@Composable
private fun CacheExpiredNoticeCard(
    tokens: Int,
    estimate: Boolean,
    summarizeFirst: Boolean,
    onSummarizeFirstChange: (Boolean) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val tokenLabel = remember(tokens) {
        when {
            tokens >= 1_000_000 -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0)
            tokens >= 1_000 -> "${(tokens / 1000.0).roundToInt()}k"
            else -> tokens.toString()
        }
    }
    val shape = RoundedCornerShape(18.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(bottom = 6.dp)
            .yuyuRaised(
                raise = YuyuRaise.Popover,
                shape = shape,
                fill = colors.raised,
                borderColor = colors.line,
            )
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(
                icon = YuyuIcon.Timer,
                size = 17.dp,
                tint = colors.warning,
                modifier = Modifier.padding(top = 1.dp),
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = if (estimate) {
                        YuyuStrings.t("Prompt cache probably expired")
                    } else {
                        YuyuStrings.t("Prompt cache expired")
                    },
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                Text(
                    text = if (estimate) {
                        YuyuStrings.tf(
                            "If it has expired, the next message reads about %@ tokens again at full price.",
                            tokenLabel,
                        )
                    } else {
                        YuyuStrings.tf(
                            "The next message reads about %@ tokens again at full price.",
                            tokenLabel,
                        )
                    },
                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                    color = colors.ink2,
                )
            }
            Box(
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink3)
            }
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .kettuSwitchRow(
                    checked = summarizeFirst,
                    onCheckedChange = onSummarizeFirstChange,
                )
                .padding(start = 27.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Summarize first"),
                    style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                )
                Text(
                    text = YuyuStrings.t("Compacts the conversation before sending"),
                    style = YuyuType.tag.copy(fontSize = 12.sp),
                    color = colors.ink3,
                )
            }
            YuyuSwitch(
                checked = summarizeFirst,
                onCheckedChange = onSummarizeFirstChange,
                decorative = true,
            )
        }
    }
}

private fun extractTrailingAtQuery(draft: String): String? {
    val idx = draft.lastIndexOfAny(charArrayOf('@', '\uFF20'))
    if (idx < 0) return null
    if (idx > 0 && !draft[idx - 1].isWhitespace()) return null
    val tail = draft.substring(idx + 1)
    if (tail.any { it.isWhitespace() }) return null
    return tail
}

private fun extractInsertedSegment(previous: String, incoming: String): String {
    var prefix = 0
    val minLen = minOf(previous.length, incoming.length)
    while (prefix < minLen && previous[prefix] == incoming[prefix]) prefix++
    var suffix = 0
    while (suffix < minLen - prefix &&
        previous[previous.length - 1 - suffix] == incoming[incoming.length - 1 - suffix]
    ) {
        suffix++
    }
    val end = (incoming.length - suffix).coerceAtLeast(prefix)
    return incoming.substring(prefix, end)
}
