package com.anzhiyu.yuyucode.android.ui.tasks
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.common.ModelMenuText
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.graphics.Paint
import android.graphics.Typeface
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.ownListedModels
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.common.deliverableFileDisplayName
import com.anzhiyu.yuyucode.android.ui.common.openDeliverableFile
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesDropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.SegmentStepState
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeWithImePadding
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberImeVisibleState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.showsComputerPinPlace
import com.anzhiyu.yuyucode.android.ui.composer.ComposerBottomBackdrop
import com.anzhiyu.yuyucode.android.ui.composer.ComposerSendFace
import com.anzhiyu.yuyucode.android.ui.composer.YuyuGlassComposerTray
import com.anzhiyu.yuyucode.android.ui.composer.SendFace
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.session.WorkflowContinueResult
import com.anzhiyu.yuyucode.android.ui.session.WorkflowInterruptedCard
import com.anzhiyu.yuyucode.android.ui.session.executeWorkflowContinue
import com.anzhiyu.yuyucode.android.ui.session.scrollToEnd
import com.anzhiyu.yuyucode.kit.client.addTaskNote
import com.anzhiyu.yuyucode.kit.client.answerStep
import com.anzhiyu.yuyucode.kit.client.artifactComments
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.client.deleteTask
import com.anzhiyu.yuyucode.kit.client.extendCircuitBreaker
import com.anzhiyu.yuyucode.kit.client.isMethodUnavailable
import com.anzhiyu.yuyucode.kit.client.pinStep
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.client.retryStep
import com.anzhiyu.yuyucode.kit.client.reviewRound
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.client.taskSessions
import com.anzhiyu.yuyucode.kit.client.updateTask
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ArtifactTypeName
import com.anzhiyu.yuyucode.kit.model.BlockedReason
import com.anzhiyu.yuyucode.kit.model.CircuitBreakerKind
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.HostEventMessage
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.LocalFileLink
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.RoundState
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.StuckReason
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.TaskKeptWorktree
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowTaskInterruption
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.resolveWorkflowTaskInterruption
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

// ============================================================================
// Workflow 任务编排主屏幕与文档审阅屏幕（1:1 复刻 iOS TaskScreen / TaskDocumentScreen）
// ============================================================================

/**
 * Workflow 任务编排详情页。
 *
 * 支持顶部菜单操作（置顶、未读、重命名、归档、保存/发布 Workflow、取消与删除），
 * 以及 Timeline 竖向步骤时间线与可拖拽缩放 Canvas 流程图双视图切换。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskScreen(
    app: AppModel,
    host: HostModel,
    taskRef: TaskRef,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val hostUi by host.state.collectAsState()

    val restoredUiState = remember(taskRef) { app.taskScreenState.stateFor(taskRef) }
    var taskView by remember(taskRef) { mutableStateOf(restoredUiState?.cachedView) }
    var sessions by remember(taskRef) { mutableStateOf(restoredUiState?.cachedSessions.orEmpty()) }
    var loading by remember(taskRef) { mutableStateOf(restoredUiState?.cachedView == null) }
    var removed by remember(taskRef) { mutableStateOf(false) }
    var taskDeleted by remember(taskRef) { mutableStateOf(false) }
    var loadError by remember(taskRef) { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    var savedViewModeRaw by rememberSaveable(taskRef.hostId, taskRef.taskId) {
        mutableStateOf(app.taskScreenState.resolveInitialViewMode(taskRef).rawValue)
    }
    val viewMode = TaskViewMode.fromRaw(savedViewModeRaw) ?: TaskViewMode.Timeline
    val timelineListState = remember(taskRef) {
        val savedScroll = restoredUiState?.timelineScroll
        LazyListState(
            firstVisibleItemIndex = savedScroll?.firstVisibleItemIndex ?: 0,
            firstVisibleItemScrollOffset = savedScroll?.firstVisibleItemScrollOffset ?: 0,
        )
    }
    var initialTimelineScrollApplied by remember(taskRef) {
        mutableStateOf(
            restoredUiState?.initialTimelineScrollApplied == true ||
                restoredUiState?.timelineScroll != null,
        )
    }
    var dockExpandedOnChart by remember(taskRef) { mutableStateOf(false) }
    // The step and round the dock shows, shared by Timeline and Flowchart (see taskNeedKey).
    var dockNeedKey by rememberSaveable(taskRef.hostId, taskRef.taskId) { mutableStateOf<String?>(null) }
    val showComputerPlace by app.state.collectSliceAsState { it.showsComputerPinPlace() }
    var menuExpanded by remember { mutableStateOf(false) }
    var pinPlacesExpanded by remember { mutableStateOf(false) }
    var showRenameDialog by remember { mutableStateOf(false) }
    var renameDraft by remember { mutableStateOf("") }
    var showCancelConfirm by remember { mutableStateOf(false) }
    var showDeleteConfirm by remember { mutableStateOf(false) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    var pickingStepId by remember { mutableStateOf<String?>(null) }
    var selectedFlowStepId by remember { mutableStateOf<String?>(null) }
    var noteDraft by remember { mutableStateOf("") }

    // 供失败步骤重试、审阅意见或人工步骤回答使用的独立备注状态
    val stepNotes = remember { mutableStateMapOf<String, String>() }

    suspend fun reload(silent: Boolean = false) {
        if (!silent && taskView == null) loading = true
        runCatchingActive {
            val view = host.client.task(taskRef.taskId)
            val list = runCatchingActive { host.client.taskSessions(taskRef.taskId) }.getOrDefault(emptyList())
            taskView = view
            sessions = list
            loadError = null
            removed = false
            if (!taskDeleted) {
                app.taskScreenState.saveSnapshot(taskRef, view, list)
            }
        }.onFailure { err ->
            if (err is HostRpcException && err.code == "not_found") {
                removed = true
                taskView = null
                app.taskScreenState.removeTask(taskRef)
            } else if (taskView == null) {
                loadError = err.message ?: YuyuStrings.t("Couldn't open this task")
            }
        }
        loading = false
    }

    // 首次载入并清未读
    LaunchedEffect(host.id, taskRef.taskId) {
        reload(silent = taskView != null)
        val current = taskView
        if (current != null && current.summary.unread) {
            runCatching {
                val updated = host.client.updateTask(taskRef.taskId, unread = false)
                taskView = updated
                if (!taskDeleted) {
                    app.taskScreenState.saveSnapshot(taskRef, updated, sessions)
                }
                host.refreshAll()
            }
        }
    }

    // 实时监听主机任务变更与删除事件
    LaunchedEffect(host.id, taskRef.taskId) {
        host.channel.events.collect { raw ->
            val msg = HostEventMessage.fromJsonOrNull(raw.payload, raw.name) ?: return@collect
            when (msg) {
                is HostEventMessage.TaskChanged -> {
                    if (msg.task.id == taskRef.taskId) reload(silent = true)
                }
                is HostEventMessage.TaskRemoved -> {
                    if (msg.taskId == taskRef.taskId) {
                        removed = true
                        app.taskScreenState.removeTask(taskRef)
                    }
                }
                else -> Unit
            }
        }
    }

    fun openStepSession(targetHostId: String?, sessionId: String) {
        val target = targetHostId?.takeIf { it.isNotBlank() } ?: host.id
        if (app.hostById(target) == null) {
            app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
            return
        }
        onNavigate(AppRoute.Session(SessionRef(target, sessionId)))
    }

    suspend fun applyTaskAction(
        successToast: String? = null,
        afterSuccess: (() -> Unit)? = null,
        verify: Boolean = false,
        block: suspend () -> TaskView?,
    ) {
        try {
            if (verify && !host.answers.verifyAllow(allows = true)) return
            runCatchingActive {
                val updated = block()
                if (updated != null) taskView = updated
                host.refreshAll()
                val refreshedSessions = runCatchingActive { host.client.taskSessions(taskRef.taskId) }.getOrNull()
                if (refreshedSessions != null) sessions = refreshedSessions
                val snapshotView = taskView
                if (snapshotView != null && !removed && !taskDeleted) {
                    app.taskScreenState.saveSnapshot(taskRef, snapshotView, sessions)
                }
                if (!successToast.isNullOrBlank()) app.showToast(successToast)
                afterSuccess?.invoke()
            }.onFailure { err ->
                actionError = err.message ?: YuyuStrings.t("Something went wrong")
            }
        } finally {
            busy = false
        }
    }

    fun runTaskAction(
        successToast: String? = null,
        afterSuccess: (() -> Unit)? = null,
        verify: Boolean = false,
        block: suspend () -> TaskView?,
    ) {
        if (busy) return
        busy = true
        scope.launch {
            applyTaskAction(successToast = successToast, afterSuccess = afterSuccess, verify = verify, block = block)
        }
    }

    fun submitReviewRound(
        taskId: String,
        roundId: String,
        approve: Boolean,
        note: String,
        onVerified: (() -> Unit)? = null,
    ) {
        if (busy) return
        busy = true
        scope.launch {
            if (approve && !host.answers.verifyAllow(allows = true)) {
                busy = false
                return@launch
            }
            onVerified?.invoke()
            applyTaskAction(
                successToast = if (approve) YuyuStrings.t("Approved") else YuyuStrings.t("Sent back"),
            ) {
                host.client.reviewRound(taskId, roundId, approve, note.trim().ifEmpty { null })
            }
        }
    }

    fun submitAnswerStep(
        taskId: String,
        roundId: String,
        outcome: String,
        note: String,
        onVerified: (() -> Unit)? = null,
    ) {
        if (busy) return
        busy = true
        scope.launch {
            if (!host.answers.verifyAllow(allows = true)) {
                busy = false
                return@launch
            }
            onVerified?.invoke()
            applyTaskAction(successToast = YuyuStrings.t("Submitted")) {
                host.client.answerStep(taskId, roundId, outcome, note.trim().ifEmpty { null })
            }
        }
    }

    val currentView = taskView
    val liveSummary = hostUi.tasks.firstOrNull { it.id == taskRef.taskId } ?: currentView?.summary
    val hasRunningRound = remember(currentView?.rounds) {
        currentView?.rounds?.any { it.startedAt != null && it.startedAt!! > 0.0 && it.endedAt == null } == true
    }
    var phoneNowMs by remember(taskRef) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(hasRunningRound) {
        if (hasRunningRound) {
            phoneNowMs = System.currentTimeMillis()
            while (true) {
                delay(1_000L)
                phoneNowMs = System.currentTimeMillis()
            }
        }
    }
    val canExtendCircuitBreaker = remember(hostUi.effectiveVersion, hostUi.unsupportedTaskMethods) {
        WorkflowHostCapabilities.supportsExtendCircuitBreaker(
            hostVersion = hostUi.effectiveVersion,
            unsupportedMethods = hostUi.unsupportedTaskMethods,
        )
    }
    val onExtendCircuitBreakerAction: (Int?, Int?, Boolean, String) -> Unit = { addRounds, addDurationMinutes, unlimited, note ->
        val view = currentView
        if (view != null && canExtendCircuitBreaker) {
            runTaskAction(successToast = YuyuStrings.t("Continuing workflow"), verify = true) {
                val expected = activeTaskNeeds(view).filterIsInstance<TaskNeed.CircuitBreaker>().singleOrNull()
                val fresh = host.client.task(view.id)
                if (expected == null || fresh.id != view.id || fresh.summary.updatedAt != view.summary.updatedAt ||
                    activeTaskNeeds(fresh).none { it is TaskNeed.CircuitBreaker && it.copy(elapsedMs = expected.elapsedMs) == expected }
                ) {
                    reload(silent = true)
                    error(YuyuStrings.t("Already continued"))
                }
                try {
                    host.client.extendCircuitBreaker(
                        taskId = view.id,
                        addRounds = addRounds,
                        addDurationMinutes = addDurationMinutes,
                        unlimited = if (unlimited) true else null,
                        note = note.trim().ifEmpty { null },
                    )
                } catch (e: HostRpcException) {
                    if (e.isMethodUnavailable) {
                        host.markTaskMethodUnsupported(WorkflowHostCapabilities.METHOD_EXTEND_CIRCUIT_BREAKER)
                        throw IllegalStateException(YuyuStrings.t("Kettu on that computer is too old for this."))
                    }
                    throw e
                }
            }
        }
    }
    val localeKey = remember(langVersion) { if (YuyuStrings.isChinese()) "zh-CN" else "en" }
    var interruptedContinueError by remember(taskRef) { mutableStateOf<String?>(null) }
    val onContinueInterruptedAction: (WorkflowTaskInterruption) -> Unit = { interruption ->
        if (!busy) {
            busy = true
            interruptedContinueError = null
            scope.launch {
                when (
                    val res = executeWorkflowContinue(
                        host = host,
                        interruption = interruption,
                        hostVersion = hostUi.effectiveVersion,
                        localeKey = localeKey,
                        unsupportedMethods = hostUi.unsupportedTaskMethods,
                    )
                ) {
                    WorkflowContinueResult.Cancelled -> Unit
                    is WorkflowContinueResult.Updated -> {
                        taskView = res.view
                        app.stoppedWorkflowBanners.onTaskChanged(host.id, res.view.summary)
                        val refreshedSessions = runCatching { host.client.taskSessions(taskRef.taskId) }.getOrNull()
                        if (refreshedSessions != null) sessions = refreshedSessions
                        if (!removed && !taskDeleted) {
                            app.taskScreenState.saveSnapshot(taskRef, res.view, sessions)
                        }
                        app.showToast(YuyuStrings.t("Continuing workflow"))
                    }
                    is WorkflowContinueResult.AlreadyContinued -> {
                        val fresh = res.view
                        if (fresh != null) {
                            taskView = fresh
                            app.stoppedWorkflowBanners.onTaskChanged(host.id, fresh.summary)
                            val refreshedSessions = runCatching { host.client.taskSessions(taskRef.taskId) }.getOrNull()
                            if (refreshedSessions != null) sessions = refreshedSessions
                            if (!removed && !taskDeleted) {
                                app.taskScreenState.saveSnapshot(taskRef, fresh, sessions)
                            }
                        }
                        interruptedContinueError = null
                        app.showToast(YuyuStrings.t("Already continued"))
                    }
                    is WorkflowContinueResult.Failed -> {
                        interruptedContinueError = res.message
                    }
                }
                busy = false
            }
        }
    }
    val taskPinSpec = remember(
        liveSummary?.pinnedAt,
        liveSummary?.pinScope,
        showComputerPlace,
        hostUi.supportsSidebarPins,
    ) {
        liveSummary?.let { s ->
            buildPinMenuSpec(
                kind = PinTargetKind.TASK,
                isPinned = s.isPinned,
                rawScope = s.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = hostUi.supportsSidebarPins,
            )
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        // Top bar: segmented progress ring + title + subtitle + clean task menu
        TaskTopBar(
            view = currentView,
            hostName = hostUi.name,
            pinSpec = taskPinSpec,
            localeKey = localeKey,
            menuExpanded = menuExpanded,
            onMenuToggle = { menuExpanded = it },
            pinPlacesExpanded = pinPlacesExpanded,
            onPinPlacesToggle = { pinPlacesExpanded = it },
            onBack = onBack,
            onPickPinPlace = { place ->
                val v = currentView ?: return@TaskTopBar
                PinActionRunner.pinTask(
                    app = app,
                    host = host,
                    taskId = v.id,
                    place = place,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
            onUnpin = {
                val v = currentView ?: return@TaskTopBar
                PinActionRunner.pinTask(
                    app = app,
                    host = host,
                    taskId = v.id,
                    place = null,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
            onToggleUnread = {
                val v = currentView ?: return@TaskTopBar
                val nextUnread = !v.summary.unread
                runTaskAction(
                    successToast = if (nextUnread) {
                        YuyuStrings.t("Marked as unread")
                    } else {
                        YuyuStrings.t("Marked as read")
                    },
                ) {
                    host.client.updateTask(v.id, unread = nextUnread)
                }
            },
            onToggleArchive = {
                val v = currentView ?: return@TaskTopBar
                val nextArchive = v.summary.archivedAt == null
                if (nextArchive) {
                    host.archiveTask(v.id, archived = true, showUndoToast = true)
                    taskView = v.copy(
                        summary = v.summary.copy(
                            archivedAt = System.currentTimeMillis().toDouble(),
                            pinnedAt = null,
                            pinScope = null,
                        ),
                    )
                } else {
                    host.unarchiveTask(v.id)
                    app.showToast(YuyuStrings.t("Restored"))
                    taskView = v.copy(summary = v.summary.copy(archivedAt = null))
                }
            },
            onRename = {
                renameDraft = currentView?.title.orEmpty()
                showRenameDialog = true
            },
            onCancelTask = { showCancelConfirm = true },
            onDeleteTask = { showDeleteConfirm = true },
        )

        // 主体状态分发
        when {
            removed -> {
                TaskCenteredState(
                    icon = YuyuIcon.Flowchart,
                    title = YuyuStrings.t("This task is gone"),
                    detail = YuyuStrings.t("It was deleted, or its computer no longer lists it."),
                )
            }
            loading && currentView == null -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 20.dp, color = colors.fox, animated = true)
                }
            }
            currentView == null -> {
                TaskCenteredState(
                    icon = if (host.isOnline) YuyuIcon.Alert else YuyuIcon.WifiOff,
                    title = YuyuStrings.t("Couldn't open this task"),
                    detail = loadError ?: YuyuStrings.t("Its computer isn't connected. It shows again once it is."),
                    actionLabel = YuyuStrings.t("Try again"),
                    onAction = { scope.launch { reload() } },
                )
            }
            else -> {
                // 视图分段切换：Timeline / Flowchart
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.app)
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    YuyuSegmentedControl(
                        options = listOf(
                            TaskViewMode.Timeline to YuyuStrings.t("Timeline"),
                            TaskViewMode.Flowchart to YuyuStrings.t("Flowchart"),
                        ),
                        selected = viewMode,
                        onSelect = { nextMode ->
                            if (viewMode != nextMode) {
                                savedViewModeRaw = nextMode.rawValue
                                if (!removed && !taskDeleted) {
                                    app.taskScreenState.setViewMode(taskRef, nextMode)
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (viewMode == TaskViewMode.Timeline) {
                    val cancelledInterruption = remember(
                        currentView,
                        hostUi.effectiveVersion,
                        localeKey,
                        hostUi.unsupportedTaskMethods,
                    ) {
                        if (currentView.status == TaskStatus.CANCELLED) {
                            resolveWorkflowTaskInterruption(
                                summary = currentView.summary,
                                view = currentView,
                                hostVersion = hostUi.effectiveVersion,
                                localeKey = localeKey,
                                unsupportedMethods = hostUi.unsupportedTaskMethods,
                            )
                        } else {
                            null
                        }
                    }
                    TaskTimelineContent(
                        view = currentView,
                        sessions = sessions,
                        agents = hostUi.agents,
                        host = host,
                        taskRef = taskRef,
                        clockOffsetMs = hostUi.clockOffsetMs,
                        nowMs = phoneNowMs.toDouble(),
                        listState = timelineListState,
                        initialScrollApplied = initialTimelineScrollApplied,
                        onInitialScrollApplied = { index, offset ->
                            initialTimelineScrollApplied = true
                            if (!removed && !taskDeleted) {
                                app.taskScreenState.markInitialTimelineScrollApplied(taskRef)
                                app.taskScreenState.saveTimelineScroll(taskRef, index, offset)
                            }
                        },
                        onScrollPositionChanged = { index, offset ->
                            initialTimelineScrollApplied = true
                            if (!removed && !taskDeleted) {
                                app.taskScreenState.saveTimelineScroll(taskRef, index, offset)
                            }
                        },
                        localeKey = localeKey,
                        busy = busy,
                        dockNeedKey = dockNeedKey,
                        onDockNeedKeyChange = { dockNeedKey = it },
                        stepNotes = stepNotes,
                        noteDraft = noteDraft,
                        onNoteDraftChange = { noteDraft = it },
                        onSendNote = {
                            val text = noteDraft.trim()
                            if (text.isNotEmpty()) {
                                noteDraft = ""
                                runTaskAction(successToast = YuyuStrings.t("Note added")) {
                                    host.client.addTaskNote(currentView.id, text)
                                }
                            }
                        },
                        onPickStep = { pickingStepId = it },
                        onOpenSession = { sid ->
                            onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                        },
                        onOpenDocument = { roundId ->
                            onNavigate(AppRoute.TaskDocument(taskRef, roundId))
                        },
                        onOpenExternalUrl = { url -> pendingExternalUrl = url },
                        onOpenArtifact = { artifactId ->
                            onNavigate(AppRoute.Artifact(host.id, artifactId))
                        },
                        onOpenFile = { rawPath ->
                            openDeliverableFile(
                                hostId = host.id,
                                projectPath = currentView.summary.projectPath,
                                rawPath = rawPath,
                                onNavigate = onNavigate,
                                onError = { app.showToast(it) },
                            )
                        },
                        onRetryStep = { stepId, note ->
                            runTaskAction(successToast = YuyuStrings.t("Retrying step")) {
                                host.client.retryStep(currentView.id, stepId, note.trim().ifEmpty { null })
                            }
                        },
                        canExtendCircuitBreaker = canExtendCircuitBreaker,
                        onExtendCircuitBreaker = onExtendCircuitBreakerAction,
                        cancelledInterruption = cancelledInterruption,
                        cancelledContinueError = interruptedContinueError,
                        canOpenStepSession = { targetHostId ->
                            targetHostId.isNullOrBlank() || app.hostById(targetHostId) != null
                        },
                        onContinueInterrupted = onContinueInterruptedAction,
                        onOpenRemoteSession = { targetHostId, sid ->
                            openStepSession(targetHostId, sid)
                        },
                        onReviewRound = { roundId, approve, note ->
                            submitReviewRound(currentView.id, roundId, approve, note)
                        },
                        onAnswerStep = { roundId, outcome, note ->
                            submitAnswerStep(currentView.id, roundId, outcome, note)
                        },
                        onRemoveWorktree = { kept ->
                            app.worktreeQuestions.askAboutTask(
                                host = host,
                                task = currentView,
                                kept = kept,
                                updated = { updated ->
                                    taskView = updated
                                    if (!removed && !taskDeleted) {
                                        app.taskScreenState.saveSnapshot(taskRef, updated, sessions)
                                    }
                                },
                                done = { said -> said?.let { app.showToast(it) } },
                            )
                        },
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    val chartNeeds = remember(currentView.status, currentView.needs) { activeTaskNeeds(currentView) }
                    val restoredFlowchartViewport = remember(taskRef) {
                        app.taskScreenState.stateFor(taskRef)?.flowchartViewport
                    }
                    LaunchedEffect(chartNeeds.isEmpty()) {
                        if (chartNeeds.isEmpty()) dockExpandedOnChart = false
                    }
                    TaskFlowchartContent(
                        view = currentView,
                        host = host,
                        taskRef = taskRef,
                        initialViewport = restoredFlowchartViewport,
                        onViewportChange = { viewport ->
                            if (!removed && !taskDeleted) {
                                app.taskScreenState.saveFlowchartViewport(taskRef, viewport)
                            }
                        },
                        agents = hostUi.agents,
                        localeKey = localeKey,
                        busy = busy,
                        dockNeedKey = dockNeedKey,
                        onDockNeedKeyChange = { dockNeedKey = it },
                        selectedStepId = selectedFlowStepId,
                        dockExpanded = dockExpandedOnChart && chartNeeds.isNotEmpty(),
                        onSetDockExpanded = { dockExpandedOnChart = it },
                        onSelectStep = { selectedFlowStepId = it },
                        onOpenDocument = { roundId ->
                            onNavigate(AppRoute.TaskDocument(taskRef, roundId))
                        },
                        onOpenSession = { sid ->
                            onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                        },
                        onOpenRemoteSession = { targetHostId, sid ->
                            openStepSession(targetHostId, sid)
                        },
                        onPickStep = { pickingStepId = it },
                        onReviewRound = { roundId, approve, note ->
                            submitReviewRound(currentView.id, roundId, approve, note)
                        },
                        onAnswerStep = { roundId, outcome, note ->
                            submitAnswerStep(currentView.id, roundId, outcome, note)
                        },
                        onRetryStep = { stepId, note ->
                            runTaskAction(successToast = YuyuStrings.t("Retrying step")) {
                                host.client.retryStep(currentView.id, stepId, note.trim().ifEmpty { null })
                            }
                        },
                        canExtendCircuitBreaker = canExtendCircuitBreaker,
                        onExtendCircuitBreaker = onExtendCircuitBreakerAction,
                        onShowKept = {
                            savedViewModeRaw = TaskViewMode.Timeline.rawValue
                            app.taskScreenState.setViewMode(taskRef, TaskViewMode.Timeline)
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }

    // 流程图节点点击弹出的底部步骤详情卡
    val flowStep = selectedFlowStepId?.let { id ->
        currentView?.workflow?.steps?.firstOrNull { it.id == id }
    }
    if (currentView != null && flowStep != null) {
        ModalBottomSheet(
            onDismissRequest = { selectedFlowStepId = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            FlowNodeDetailSheet(
                view = currentView,
                step = flowStep,
                agents = hostUi.agents,
                clockOffsetMs = hostUi.clockOffsetMs,
                nowMs = phoneNowMs.toDouble(),
                localeKey = localeKey,
                busy = busy,
                noteValue = stepNotes[flowStep.id].orEmpty(),
                onNoteChange = { stepNotes[flowStep.id] = it },
                onPickAgent = {
                    selectedFlowStepId = null
                    pickingStepId = flowStep.id
                },
                onOpenSession = { sid ->
                    selectedFlowStepId = null
                    onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
                },
                onOpenRemoteSession = { targetHostId, sid ->
                    selectedFlowStepId = null
                    openStepSession(targetHostId, sid)
                },
                onOpenDocument = { roundId ->
                    selectedFlowStepId = null
                    onNavigate(AppRoute.TaskDocument(taskRef, roundId))
                },
                onRetry = { note ->
                    selectedFlowStepId = null
                    runTaskAction(successToast = YuyuStrings.t("Retrying step")) {
                        host.client.retryStep(currentView.id, flowStep.id, note.trim().ifEmpty { null })
                    }
                },
                onReview = { roundId, approve, note ->
                    submitReviewRound(currentView.id, roundId, approve, note) {
                        selectedFlowStepId = null
                    }
                },
                onAnswer = { roundId, outcome, note ->
                    submitAnswerStep(currentView.id, roundId, outcome, note) {
                        selectedFlowStepId = null
                    }
                },
            )
        }
    }

    // 步骤「Who」指派 Agent / Auto 底部面板
    val pickStep = pickingStepId?.let { id ->
        currentView?.workflow?.steps?.firstOrNull { it.id == id }
    }
    if (currentView != null && pickStep != null) {
        ModalBottomSheet(
            onDismissRequest = { pickingStepId = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            StepPickSheet(
                stepName = currentView.workflow.stepName(pickStep.id, localeKey),
                currentPin = currentView.pins[pickStep.id],
                hostUi = hostUi,
                onSelect = { pick ->
                    pickingStepId = null
                    runTaskAction(
                        successToast = if (pick == null) YuyuStrings.t("Set to Auto") else YuyuStrings.t("Step updated"),
                    ) {
                        host.client.pinStep(currentView.id, pickStep.id, pick)
                    }
                },
            )
        }
    }

    // 重命名任务弹窗
    if (showRenameDialog && currentView != null) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename task"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                YuyuDialogTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    placeholder = YuyuStrings.t("Title"),
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val trimmed = renameDraft.trim().take(120)
                        showRenameDialog = false
                        if (trimmed.isNotEmpty() && trimmed != currentView.title) {
                            runTaskAction(successToast = YuyuStrings.t("Renamed")) {
                                host.client.updateTask(currentView.id, title = trimmed)
                            }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Rename"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { showRenameDialog = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 取消任务确认弹窗
    if (showCancelConfirm && currentView != null) {
        AlertDialog(
            onDismissRequest = { showCancelConfirm = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Cancel “%@”?", currentView.title),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = if (currentView.summary.branch == null) {
                        YuyuStrings.t("The steps at work stop. Their sessions stay, so you can read what was done.")
                    } else {
                        YuyuStrings.t("The steps at work stop. Their sessions, the task's worktree and its branch stay.")
                    },
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showCancelConfirm = false
                        runTaskAction(successToast = YuyuStrings.t("Task cancelled")) {
                            host.client.cancelTask(currentView.id)
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Cancel task"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { showCancelConfirm = false }) {
                    Text(YuyuStrings.t("Keep running"), color = colors.ink2)
                }
            },
        )
    }

    // 删除任务确认弹窗
    if (showDeleteConfirm && currentView != null) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Delete “%@”?", currentView.title),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                val branch = currentView.summary.branch
                Text(
                    text = if (branch != null) {
                        YuyuStrings.tf("The task and its steps' sessions can't be restored. The branch %@ and its worktree stay.", branch)
                    } else {
                        YuyuStrings.t("The task and its steps' sessions can't be restored. Archive keeps them.")
                    },
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        runTaskAction(
                            successToast = YuyuStrings.t("Task deleted"),
                            afterSuccess = onBack,
                        ) {
                            host.client.deleteTask(currentView.id)
                            taskDeleted = true
                            app.taskScreenState.removeTask(taskRef)
                            null
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    // 操作错误弹窗
    if (actionError != null) {
        AlertDialog(
            onDismissRequest = { actionError = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Something went wrong"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(actionError.orEmpty(), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(onClick = { actionError = null }) {
                    Text(YuyuStrings.t("OK"), color = colors.control)
                }
            },
        )
    }

    // 外链确认弹窗（SEC-6）
    if (pendingExternalUrl != null) {
        val url = pendingExternalUrl!!
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

// ============================================================================
// 待审阅任务文档屏幕（TaskDocumentScreen）
// ============================================================================

/**
 * 任务步骤提交的文档审阅页。
 *
 * 使用 `YuyuMarkdown` 渲染该轮次交付的 Markdown 文档与历史批注，
 * 底部支持撰写审阅意见并调用 `reviewRound` 批准（Approve）或退回修改（Request changes）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskDocumentScreen(
    app: AppModel,
    host: HostModel,
    taskRef: TaskRef,
    roundId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val hostUi by host.state.collectAsState()

    var taskView by remember(taskRef, roundId) { mutableStateOf<TaskView?>(null) }
    var markdown by remember(taskRef, roundId) { mutableStateOf<String?>(null) }
    var comments by remember(taskRef, roundId) { mutableStateOf<List<CommentThread>>(emptyList()) }
    var loading by remember(taskRef, roundId) { mutableStateOf(true) }
    var errorText by remember(taskRef, roundId) { mutableStateOf<String?>(null) }
    var reviewNote by remember { mutableStateOf("") }
    var showReviewNote by remember { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    var showCommentsSheet by remember { mutableStateOf(false) }
    var showCompareSheet by remember { mutableStateOf(false) }
    var previousMarkdown by remember(taskRef, roundId) { mutableStateOf<String?>(null) }
    var compareLoading by remember { mutableStateOf(false) }
    var compareError by remember { mutableStateOf<String?>(null) }

    val localeKey = remember(langVersion) { if (YuyuStrings.isChinese()) "zh-CN" else "en" }

    suspend fun loadVersionMarkdown(artifactId: String, version: Int): String {
        val artifactContent = host.client.readArtifact(artifactId, version)
        return if (artifactContent.type?.name == ArtifactTypeName.DOCUMENT.rawValue ||
            artifactContent.has(ArtifactTypeName.DOCUMENT.entry)
        ) {
            host.client.artifactFile(artifactId, version, ArtifactTypeName.DOCUMENT.entry)
                .toString(Charsets.UTF_8)
        } else {
            artifactContent.html.ifBlank {
                runCatching {
                    host.client.artifactFile(artifactId, version, ArtifactTypeName.DOCUMENT.entry)
                        .toString(Charsets.UTF_8)
                }.getOrDefault("")
            }
        }
    }

    suspend fun loadDocument() {
        loading = true
        errorText = null
        runCatchingActive {
            val view = host.client.task(taskRef.taskId)
            taskView = view
            val round = view.rounds.firstOrNull { it.id == roundId }
            val doc = round?.document
            if (doc != null) {
                markdown = loadVersionMarkdown(doc.artifactId, doc.version)
                comments = runCatchingActive { host.client.artifactComments(doc.artifactId) }.getOrDefault(emptyList())
            } else {
                errorText = YuyuStrings.t("No document")
            }
        }.onFailure { err ->
            errorText = err.message ?: YuyuStrings.t("Couldn't open this document")
        }
        loading = false
    }

    LaunchedEffect(host.id, taskRef.taskId, roundId) {
        loadDocument()
    }

    val currentView = taskView
    val currentRound = currentView?.rounds?.firstOrNull { it.id == roundId }
    val currentDoc = currentRound?.document
    val isReviewing = currentView?.needs?.any { it is TaskNeed.Review && it.roundId == roundId } == true
    val openThreads = remember(comments) { comments.filter { !it.isResolved } }
    val stepTitle = currentView?.let { v ->
        currentRound?.let { r -> v.workflow.stepName(r.stepId, localeKey) }
    } ?: YuyuStrings.t("Document")

    val subtitle = currentDoc?.let { d ->
        if (isReviewing) {
            YuyuStrings.tf("Version %lld · waiting for your review", d.version)
        } else {
            YuyuStrings.tf("Version %lld", d.version)
        }
    }

    // Load previous version markdown on demand when Compare sheet opens
    LaunchedEffect(showCompareSheet, currentDoc?.artifactId, currentDoc?.version) {
        val doc = currentDoc
        if (showCompareSheet && doc != null && doc.version > 1 && previousMarkdown == null) {
            compareLoading = true
            compareError = null
            runCatching { loadVersionMarkdown(doc.artifactId, doc.version - 1) }
                .onSuccess { previousMarkdown = it }
                .onFailure { compareError = it.message ?: YuyuStrings.t("Couldn't compare the versions") }
            compareLoading = false
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .bottomSafeWithImePadding(minBottomWhenNoNavBar = 14.dp),
    ) {
        SecondaryTopBar(
            title = stepTitle,
            subtitle = subtitle,
            onBack = onBack,
            trailing = {
                if (currentDoc != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (currentDoc.version > 1) {
                            YuyuGlassIconButton(
                                icon = YuyuIcon.History,
                                contentDescription = YuyuStrings.tf(
                                    "Compare with version %lld",
                                    currentDoc.version - 1,
                                ),
                                onClick = { showCompareSheet = true },
                                iconSize = 16.dp,
                                hazeState = null,
                            )
                        }
                        Box {
                            YuyuGlassIconButton(
                                icon = YuyuIcon.Message,
                                contentDescription = YuyuStrings.t("Comments"),
                                onClick = { showCommentsSheet = true },
                                iconSize = 16.dp,
                                hazeState = null,
                            )
                            if (openThreads.isNotEmpty()) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(top = 4.dp, end = 4.dp)
                                        .size(16.dp)
                                        .clip(CircleShape)
                                        .background(colors.control),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = openThreads.size.coerceAtMost(99).toString(),
                                        style = YuyuType.tag.copy(fontSize = 9.5.sp, fontWeight = FontWeight.Bold),
                                        color = colors.onFill,
                                    )
                                }
                            }
                        }
                        YuyuGlassIconButton(
                            icon = YuyuIcon.External,
                            contentDescription = YuyuStrings.t("Open"),
                            onClick = { onNavigate(AppRoute.Artifact(host.id, currentDoc.artifactId)) },
                            iconSize = 16.dp,
                            hazeState = null,
                        )
                    }
                }
            },
        )

        when {
            loading -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 20.dp, color = colors.fox, animated = true)
                }
            }
            errorText != null || currentDoc == null -> {
                TaskCenteredState(
                    icon = YuyuIcon.Doc,
                    title = YuyuStrings.t("Couldn't open this document"),
                    detail = errorText ?: YuyuStrings.t("No document"),
                    actionLabel = YuyuStrings.t("Try again"),
                    onAction = { scope.launch { loadDocument() } },
                )
            }
            else -> {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    // Document paper card
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.planPaper,
                        borderColor = colors.line,
                        padding = PaddingValues(16.dp),
                    ) {
                        Text(
                            text = currentDoc.title.ifBlank { stepTitle },
                            style = YuyuType.navTitle.copy(fontWeight = FontWeight.Bold),
                            color = colors.threadInk,
                        )
                        Spacer(Modifier.height(4.dp))
                        val agentLabel = currentRound?.by?.agentId?.let { id ->
                            hostUi.agents.firstOrNull { it.id == id }?.name ?: id
                        }
                        val byline = listOfNotNull(
                            currentView?.title,
                            YuyuStrings.tf("Version %lld", currentDoc.version),
                            agentLabel,
                        ).joinToString(" · ")
                        Text(
                            text = byline,
                            style = YuyuType.facts,
                            color = colors.threadMuted,
                        )
                        Spacer(Modifier.height(12.dp))
                        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                        Spacer(Modifier.height(12.dp))

                        val md = markdown.orEmpty()
                        if (md.isBlank()) {
                            Text(
                                text = YuyuStrings.t("This document is empty."),
                                style = YuyuType.body,
                                color = colors.ink3,
                            )
                        } else {
                            YuyuMarkdown(
                                markdown = md,
                                onLinkClick = { url ->
                                    val trimmed = url.trim()
                                    when {
                                        YuyuLink.isYuyuUri(trimmed) ->
                                            app.handleIncomingUri(Uri.parse(trimmed), preferredHostId = host.id)
                                        LocalFileLink.isExternalLink(trimmed) ->
                                            pendingExternalUrl = trimmed
                                        trimmed.isEmpty() || trimmed.startsWith("#") -> Unit
                                        else -> app.showToast(YuyuStrings.t("Cannot open link"))
                                    }
                                },
                            )
                        }
                    }

                    // Inline open comment cards summary (tapping opens full TaskCommentsModalSheet)
                    if (openThreads.isNotEmpty()) {
                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showCommentsSheet = true },
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Message, size = 16.dp, tint = colors.ink2)
                                Text(
                                    text = YuyuStrings.t("Comments"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuTag(
                                    text = YuyuStrings.tf("%lld open", openThreads.size),
                                    color = colors.control,
                                    background = colors.controlTint,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                            }
                        }
                    }

                    Spacer(Modifier.height(12.dp))
                }

                // Bottom review bar (`TaskReviewBar` in iOS `TaskDocumentScreen.swift`)
                if (isReviewing) {
                    val reviewPause = remember(taskRef, roundId) { AnswerPause() }
                    reviewPause.show(
                        item = AnswerableItem(id = roundId, group = taskRef.taskId, mayFollowAnswer = false),
                        waiting = listOf(roundId),
                    )
                    val reviewPauseView = reviewPause.view()
                    val agentName = taskAgentName(currentRound, hostUi.agents)
                    val nextStepName = taskNextStepAfter(currentView, currentRound, localeKey)
                    val approveLabel = if (nextStepName != null) {
                        YuyuStrings.tf("Approve, go to %@", nextStepName)
                    } else {
                        YuyuStrings.t("Approve")
                    }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.card)
                            .border(0.5.dp, colors.line)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (openThreads.isNotEmpty()) {
                                YuyuIconView(icon = YuyuIcon.Message, size = 14.dp, tint = colors.ink3)
                                Text(
                                    text = if (openThreads.size == 1) {
                                        YuyuStrings.tf("Your comment goes back to %@ with a send back", agentName)
                                    } else {
                                        YuyuStrings.tf(
                                            "%lld comments go back to %@ with a send back",
                                            openThreads.size,
                                            agentName,
                                        )
                                    },
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                            } else {
                                Spacer(Modifier.weight(1f))
                            }
                            if (!showReviewNote) {
                                Text(
                                    text = YuyuStrings.t("Add a note"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable { showReviewNote = true }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            }
                        }

                        if (showReviewNote) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.subtle)
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                            ) {
                                if (reviewNote.isEmpty()) {
                                    Text(
                                        text = YuyuStrings.tf("A note for %@ (optional)", agentName),
                                        style = YuyuType.body,
                                        color = colors.faint,
                                    )
                                }
                                BasicTextField(
                                    value = reviewNote,
                                    onValueChange = { reviewNote = it },
                                    textStyle = YuyuType.body.copy(color = colors.ink),
                                    cursorBrush = SolidColor(colors.control),
                                    minLines = 1,
                                    maxLines = 4,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }

                        AnswerPauseScope(reviewPauseView) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .dropsPausedTaps(reviewPause),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuButton(
                                text = YuyuStrings.t("Send back"),
                                icon = YuyuIcon.Reply,
                                style = YuyuButtonStyle.Subtle,
                                enabled = !submitting,
                                onClick = {
                                    submitting = true
                                    scope.launch {
                                        runCatching {
                                            host.client.reviewRound(
                                                taskId = taskRef.taskId,
                                                roundId = roundId,
                                                approve = false,
                                                note = reviewNote.trim().ifEmpty { null },
                                            )
                                            host.refreshAll()
                                            app.showToast(YuyuStrings.t("Sent back"))
                                            onBack()
                                        }.onFailure { err ->
                                            app.showToast(err.message ?: YuyuStrings.t("Something went wrong"))
                                        }
                                        submitting = false
                                    }
                                },
                            )
                            YuyuButton(
                                text = approveLabel,
                                icon = YuyuIcon.Check,
                                style = YuyuButtonStyle.Primary,
                                enabled = !submitting,
                                maxLines = 1,
                                onClick = {
                                    submitting = true
                                    scope.launch {
                                        if (!host.answers.verifyAllow(allows = true)) {
                                            submitting = false
                                            return@launch
                                        }
                                        runCatching {
                                            host.client.reviewRound(
                                                taskId = taskRef.taskId,
                                                roundId = roundId,
                                                approve = true,
                                                note = reviewNote.trim().ifEmpty { null },
                                            )
                                            host.refreshAll()
                                            app.showToast(YuyuStrings.t("Approved"))
                                            onBack()
                                        }.onFailure { err ->
                                            app.showToast(err.message ?: YuyuStrings.t("Something went wrong"))
                                        }
                                        submitting = false
                                    }
                                },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        }
                    }
                }
            }
        }
    }

    // Comments modal sheet (`hideSendFooter = isReviewing` hides "Send to" while under review)
    if (showCommentsSheet && currentDoc != null) {
        val targetSessions = remember(hostUi.sessions, currentRound?.sessionId, currentView?.summary?.projectPath) {
            val preferredId = currentRound?.sessionId
            val proj = currentView?.summary?.projectPath
            val list = hostUi.sessions.filter { it.archivedAt == null && (proj == null || it.projectPath == proj) }
            if (preferredId != null) {
                list.sortedByDescending { it.id == preferredId }
            } else {
                list
            }
        }
        ModalBottomSheet(
            onDismissRequest = { showCommentsSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            TaskCommentsModalSheet(
                host = host,
                document = currentDoc,
                threads = comments,
                hideSendFooter = isReviewing,
                targetSessions = targetSessions,
                agents = hostUi.agents,
                onThreadsChanged = { comments = it },
                onToast = { app.showToast(it) },
                onClose = { showCommentsSheet = false },
            )
        }
    }

    // Compare with version N-1 modal sheet
    if (showCompareSheet && currentDoc != null && currentDoc.version > 1) {
        ModalBottomSheet(
            onDismissRequest = { showCompareSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            TaskDocumentCompareSheet(
                document = currentDoc,
                previousMarkdown = previousMarkdown,
                currentMarkdown = markdown,
                loading = compareLoading,
                error = compareError,
                onClose = { showCompareSheet = false },
            )
        }
    }

    if (pendingExternalUrl != null) {
        val url = pendingExternalUrl!!
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

// ============================================================================
// Top bar & clean Task menu (`g7-flow/menu.html` & iOS `TaskScreen.swift`)
// ============================================================================

@Composable
private fun TaskTopBar(
    view: TaskView?,
    hostName: String,
    pinSpec: PinMenuSpec?,
    localeKey: String,
    menuExpanded: Boolean,
    onMenuToggle: (Boolean) -> Unit,
    pinPlacesExpanded: Boolean,
    onPinPlacesToggle: (Boolean) -> Unit,
    onBack: () -> Unit,
    onPickPinPlace: (PinPlace) -> Unit,
    onUnpin: () -> Unit,
    onToggleUnread: () -> Unit,
    onToggleArchive: () -> Unit,
    onRename: () -> Unit,
    onCancelTask: () -> Unit,
    onDeleteTask: () -> Unit,
) {
    val colors = Palette.colors
    val summary = view?.summary
    val ringSegments = remember(summary?.steps) {
        summary?.steps?.map { it.state.toSegmentState() } ?: emptyList()
    }
    val workflowTitle = view?.workflow?.text(localeKey)?.first ?: summary?.workflowName.orEmpty()
    val subtitle = buildList {
        if (workflowTitle.isNotBlank()) add(workflowTitle)
        if (summary != null && summary.steps.isNotEmpty()) {
            val done = summary.steps.count { it.state == StepState.DONE }
            add("$done/${summary.steps.size}")
        }
        summary?.branch?.takeIf { it.isNotBlank() }?.let { add(it) }
    }.joinToString(" · ")

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            YuyuGlassIconButton(
                icon = YuyuIcon.Back,
                contentDescription = YuyuStrings.t("Back"),
                onClick = onBack,
                hazeState = null,
            )

            Row(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (ringSegments.isNotEmpty()) {
                    WorkflowSegmentedRing(steps = ringSegments, size = 24.dp, strokeWidth = 2.8.dp)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = view?.title ?: YuyuStrings.t("Task"),
                        style = YuyuType.navTitle,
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
            }

            Box {
                YuyuGlassIconButton(
                    icon = YuyuIcon.More,
                    contentDescription = YuyuStrings.t("More"),
                    onClick = { onMenuToggle(true) },
                    hazeState = null,
                )

                DropdownMenu(
                    expanded = menuExpanded,
                    onDismissRequest = { onMenuToggle(false) },
                    modifier = Modifier.background(colors.card),
                ) {
                    if (summary != null) {
                        if (pinSpec != null) {
                            PinMenuDropdownEntry(
                                spec = pinSpec,
                                enabled = true,
                                onDismissParent = { onMenuToggle(false) },
                                onOpenPlaces = { onPinPlacesToggle(true) },
                                onPickPlace = onPickPinPlace,
                                onUnpin = onUnpin,
                            )
                        }
                        DropdownMenuItem(
                            text = {
                                Text(
                                    if (summary.unread) {
                                        YuyuStrings.t("Mark as read")
                                    } else {
                                        YuyuStrings.t("Mark as unread")
                                    },
                                    style = YuyuType.body,
                                    color = colors.ink,
                                )
                            },
                            leadingIcon = {
                                YuyuIconView(
                                    icon = if (summary.unread) YuyuIcon.Circle else YuyuIcon.MailOpen,
                                    size = 18.dp,
                                    tint = colors.ink,
                                )
                            },
                            onClick = {
                                onMenuToggle(false)
                                onToggleUnread()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Rename…"), style = YuyuType.body, color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 18.dp, tint = colors.ink) },
                            onClick = {
                                onMenuToggle(false)
                                onRename()
                            },
                        )
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        DropdownMenuItem(
                            text = {
                                Text(
                                    if (summary.archivedAt == null) YuyuStrings.t("Archive") else YuyuStrings.t("Unarchive"),
                                    style = YuyuType.body,
                                    color = colors.ink,
                                )
                            },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 18.dp, tint = colors.ink) },
                            onClick = {
                                onMenuToggle(false)
                                onToggleArchive()
                            },
                        )
                        if (summary.status == TaskStatus.RUNNING) {
                            DropdownMenuItem(
                                text = {
                                    Text(YuyuStrings.t("Cancel task…"), style = YuyuType.body, color = colors.dangerStrong)
                                },
                                leadingIcon = {
                                    YuyuIconView(icon = YuyuIcon.StopCircle, size = 18.dp, tint = colors.dangerStrong)
                                },
                                onClick = {
                                    onMenuToggle(false)
                                    onCancelTask()
                                },
                            )
                        } else {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Delete…"), style = YuyuType.body, color = colors.dangerStrong) },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 18.dp, tint = colors.dangerStrong) },
                                onClick = {
                                    onMenuToggle(false)
                                    onDeleteTask()
                                },
                            )
                        }
                    }
                }
                if (pinPlacesExpanded && pinSpec is PinMenuSpec.Places) {
                    PinPlacesDropdownMenu(
                        expanded = pinPlacesExpanded,
                        spec = pinSpec,
                        hostName = hostName,
                        onDismiss = { onPinPlacesToggle(false) },
                        onPickPlace = onPickPinPlace,
                        onUnpin = onUnpin,
                    )
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

// ============================================================================
// Timeline 竖向步骤时间线视图
// ============================================================================

@Composable
private fun TaskTimelineContent(
    view: TaskView,
    sessions: List<SessionSummary>,
    agents: List<AgentStatus>,
    host: HostModel,
    taskRef: TaskRef,
    clockOffsetMs: Long,
    nowMs: Double,
    listState: LazyListState,
    initialScrollApplied: Boolean,
    onInitialScrollApplied: (index: Int, offset: Int) -> Unit,
    onScrollPositionChanged: (index: Int, offset: Int) -> Unit,
    localeKey: String,
    busy: Boolean,
    dockNeedKey: String?,
    onDockNeedKeyChange: (String) -> Unit,
    stepNotes: MutableMap<String, String>,
    noteDraft: String,
    onNoteDraftChange: (String) -> Unit,
    onSendNote: () -> Unit,
    onPickStep: (String) -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenExternalUrl: (String) -> Unit,
    onOpenArtifact: (String) -> Unit,
    onOpenFile: (String) -> Unit,
    onRetryStep: (stepId: String, note: String) -> Unit,
    canExtendCircuitBreaker: Boolean,
    onExtendCircuitBreaker: (addRounds: Int?, addDurationMinutes: Int?, unlimited: Boolean, note: String) -> Unit,
    cancelledInterruption: WorkflowTaskInterruption?,
    cancelledContinueError: String?,
    canOpenStepSession: (hostId: String?) -> Boolean,
    onContinueInterrupted: (WorkflowTaskInterruption) -> Unit,
    onOpenRemoteSession: (hostId: String?, sessionId: String) -> Unit,
    onReviewRound: (roundId: String, approve: Boolean, note: String) -> Unit,
    onAnswerStep: (roundId: String, outcome: String, note: String) -> Unit,
    onRemoveWorktree: (TaskKeptWorktree) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val density = LocalDensity.current
    val hazeState = rememberYuyuHazeState()
    var bottomTrayHeightPx by remember { mutableIntStateOf(0) }
    val listBottomPadding = with(density) { bottomTrayHeightPx.toDp() } + 10.dp
    val summaryByStep = remember(view.summary.steps) { view.summary.steps.associateBy { it.id } }
    val roundsByStep = remember(view.rounds) { view.rounds.groupBy { it.stepId } }
    val needsByStep = remember(view.needs) { view.needs.groupBy { it.stepIdOrNull } }
    val sessionsById = remember(sessions) { sessions.associateBy { it.id } }

    var programmaticScrollActive by remember(taskRef) { mutableStateOf(false) }
    val currentViewForInit by rememberUpdatedState(view)
    val currentInitialScrollApplied by rememberUpdatedState(initialScrollApplied)
    val currentOnInitialScrollApplied by rememberUpdatedState(onInitialScrollApplied)
    val currentOnScrollPositionChanged by rememberUpdatedState(onScrollPositionChanged)

    // First-entry auto-scroll: runs at most once per task when no scroll position was remembered,
    // and never overrides manual scrolling or background TaskChanged refreshes.
    LaunchedEffect(taskRef, listState) {
        if (currentInitialScrollApplied) return@LaunchedEffect
        val target = resolveInitialTimelineScrollTarget(currentViewForInit)
        when (target) {
            TimelineInitialScrollTarget.Top -> Unit
            is TimelineInitialScrollTarget.Item -> {
                programmaticScrollActive = true
                try {
                    listState.scrollToItem(target.index)
                } finally {
                    programmaticScrollActive = false
                }
                var userScrolled = false
                withTimeoutOrNull(250L) {
                    snapshotFlow {
                        if (listState.isScrollInProgress && !programmaticScrollActive) {
                            userScrolled = true
                            true
                        } else {
                            bottomTrayHeightPx > 0 &&
                                listState.layoutInfo.visibleItemsInfo.any { it.index == target.index }
                        }
                    }.first { it }
                }
                if (!userScrolled && !listState.isScrollInProgress) {
                    val info = listState.layoutInfo
                    val measured = info.visibleItemsInfo.firstOrNull { it.index == target.index }
                    if (measured != null) {
                        val visibleBottomPx = (info.viewportEndOffset - info.afterContentPadding).coerceAtLeast(0)
                        val revealDelta = computeTimelineTargetRevealDeltaPx(
                            itemOffsetPx = measured.offset,
                            itemSizePx = measured.size,
                            visibleBottomPx = visibleBottomPx,
                        )
                        if (revealDelta > 0) {
                            programmaticScrollActive = true
                            try {
                                listState.scrollBy(revealDelta.toFloat())
                            } finally {
                                programmaticScrollActive = false
                            }
                        }
                    }
                }
            }
            TimelineInitialScrollTarget.Bottom -> {
                var userScrolled = false
                withTimeoutOrNull(250L) {
                    snapshotFlow {
                        if (listState.isScrollInProgress && !programmaticScrollActive) {
                            userScrolled = true
                            true
                        } else {
                            listState.layoutInfo.totalItemsCount > 0 && bottomTrayHeightPx > 0
                        }
                    }.first { it }
                }
                if (!userScrolled && !listState.isScrollInProgress) {
                    programmaticScrollActive = true
                    try {
                        listState.scrollToEnd(animated = false)
                    } finally {
                        programmaticScrollActive = false
                    }
                }
            }
        }
        currentOnInitialScrollApplied(
            listState.firstVisibleItemIndex,
            listState.firstVisibleItemScrollOffset,
        )
    }

    // Persist scroll anchor on manual scroll and after initial positioning completes.
    LaunchedEffect(taskRef, listState) {
        snapshotFlow {
            Triple(
                listState.firstVisibleItemIndex,
                listState.firstVisibleItemScrollOffset,
                listState.isScrollInProgress,
            )
        }.collect { (index, offset, scrolling) ->
            if (currentInitialScrollApplied || (scrolling && !programmaticScrollActive)) {
                currentOnScrollPositionChanged(index, offset)
            }
        }
    }

    DisposableEffect(taskRef, listState) {
        onDispose {
            if (currentInitialScrollApplied) {
                currentOnScrollPositionChanged(
                    listState.firstVisibleItemIndex,
                    listState.firstVisibleItemScrollOffset,
                )
            }
        }
    }

    val stepKeys = remember(view.workflow.steps) { TaskTimelineKeys.stepKeys(view.workflow.steps) }

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
    Box(modifier = modifier.fillMaxWidth()) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .imePadding()
                .yuyuHazeSource(hazeState),
            contentPadding = PaddingValues(
                start = 16.dp,
                end = 16.dp,
                top = 10.dp,
                bottom = listBottomPadding,
            ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Task brief and metadata summary card
            item(key = TaskTimelineKeys.BRIEF) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        TaskStatusTag(status = view.status, end = view.summary.end)
                        YuyuTag(
                            text = paceLabel(view.pace),
                            color = colors.info,
                            background = colors.infoTint,
                        )
                        if (view.summary.branch != null) {
                            YuyuTag(
                                text = view.summary.branch!!,
                                color = colors.ink2,
                                background = colors.subtle,
                            )
                        }
                    }
                    if (view.text.isNotBlank()) {
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = view.text,
                            style = YuyuType.body,
                            color = colors.ink,
                        )
                    }
                    if (!view.paceReason.isNullOrBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = view.paceReason!!,
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }

            // Worktrees of parallel branches the ended task left on disk
            val kept = view.keptWorktrees.orEmpty()
            if (kept.isNotEmpty()) {
                item(key = TaskTimelineKeys.KEPT_WORKTREES) {
                    TaskKeptWorktrees(kept = kept, connected = host.isOnline, onRemove = onRemoveWorktree)
                }
            }

            // Deliverables card (when present)
            val deliverables = view.deliverables.orEmpty()
            if (deliverables.isNotEmpty()) {
                item(key = TaskTimelineKeys.DELIVERABLES) {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("Deliverables"),
                            style = YuyuType.section,
                            color = colors.ink3,
                        )
                        Spacer(Modifier.height(8.dp))
                        deliverables.forEachIndexed { idx, item ->
                            if (idx > 0) {
                                HorizontalDivider(
                                    modifier = Modifier.padding(vertical = 8.dp),
                                    thickness = 0.5.dp,
                                    color = colors.lineSubtle,
                                )
                            }
                            DeliverableRow(
                                item = item,
                                onOpenExternalUrl = onOpenExternalUrl,
                                onOpenArtifact = onOpenArtifact,
                                onOpenFile = onOpenFile,
                            )
                        }
                    }
                }
            }

            // Step timeline section header
            item(key = TaskTimelineKeys.STEPS_HEAD) {
                YuyuSectionHeader(
                    title = YuyuStrings.t("Steps"),
                    count = view.workflow.steps.size,
                    modifier = Modifier.padding(horizontal = 0.dp),
                )
            }

            // Workflow step cards (scoped under `step:` so step IDs like "brief" never collide)
            itemsIndexed(
                items = view.workflow.steps,
                key = { idx, _ -> stepKeys[idx] },
            ) { idx, step ->
                val stepSummary = summaryByStep[step.id]
                val stepRounds = roundsByStep[step.id].orEmpty()
                val stepNeeds = needsByStep[step.id].orEmpty()
                val stepPin = view.pins[step.id]
                val state = stepSummary?.state ?: StepState.NOT_REACHED
                val isLast = idx == view.workflow.steps.lastIndex

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    // 左侧竖向时间线轨道与状态点
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.width(24.dp),
                    ) {
                        Spacer(Modifier.height(14.dp))
                        StepStateGlyph(state = state)
                        if (!isLast) {
                            Spacer(Modifier.height(6.dp))
                            Box(
                                modifier = Modifier
                                    .width(2.dp)
                                    .height(48.dp)
                                    .background(colors.line, RoundedCornerShape(1.dp)),
                            )
                        }
                    }

                    // Step card (active needs are answered in the bottom TaskReviewDock, matching iOS)
                    TaskStepCard(
                        view = view,
                        step = step,
                        stepName = view.workflow.stepName(step.id, localeKey),
                        localeKey = localeKey,
                        state = state,
                        pin = stepPin,
                        rounds = stepRounds,
                        clockOffsetMs = clockOffsetMs,
                        nowMs = nowMs,
                        needs = if (activeTaskNeeds(view).isNotEmpty()) emptyList() else stepNeeds,
                        sessionsById = sessionsById,
                        agents = agents,
                        busy = busy,
                        noteValue = stepNotes[step.id].orEmpty(),
                        onNoteChange = { stepNotes[step.id] = it },
                        onPickWho = { onPickStep(step.id) },
                        onOpenSession = onOpenSession,
                        onOpenRemoteSession = onOpenRemoteSession,
                        onOpenDocument = onOpenDocument,
                        onRetry = { onRetryStep(step.id, stepNotes[step.id].orEmpty()) },
                        onReview = { roundId, approve ->
                            onReviewRound(roundId, approve, stepNotes[step.id].orEmpty())
                        },
                        onAnswer = { roundId, outcome ->
                            onAnswerStep(roundId, outcome, stepNotes[step.id].orEmpty())
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Task note history
            if (view.notes.isNotEmpty()) {
                item(key = TaskTimelineKeys.NOTES_HEAD) {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Task notes"),
                        count = view.notes.size,
                        modifier = Modifier.padding(horizontal = 0.dp),
                    )
                }
                items(view.notes.size, key = { idx -> TaskTimelineKeys.noteKey(idx) }) { idx ->
                    val n = view.notes[idx]
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(text = n.text, style = YuyuType.body, color = colors.ink)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = formatShortTime(n.at),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                }
            }

            item(key = TaskTimelineKeys.BOTTOM_SPACER) { Spacer(Modifier.height(12.dp)) }
        }

        // Bottom dock overlay: iOS-style TaskReviewDock when needs await, note composer while running,
        // or TaskEndedBar once the task has finished.
        val timelineNeeds = remember(view.status, view.needs) { activeTaskNeeds(view) }
        val timelineDockPause = remember(view.id) { AnswerPause() }
        if (timelineNeeds.isEmpty()) {
            timelineDockPause.composer(draft = noteDraft)
        }
        ComposerBottomBackdrop(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .imePadding()
                .onSizeChanged { bottomTrayHeightPx = it.height },
            fadeHeight = 16.dp,
            surfaceColor = colors.app,
            applyBottomInsets = true,
        ) {
            when {
                timelineNeeds.isNotEmpty() -> {
                    TaskReviewDock(
                        view = view,
                        host = host,
                        agents = agents,
                        localeKey = localeKey,
                        busy = busy,
                        shownKey = dockNeedKey,
                        onShownKeyChange = onDockNeedKeyChange,
                        pause = timelineDockPause,
                        onFold = null,
                        onOpenDocument = onOpenDocument,
                        onOpenSession = onOpenSession,
                        onOpenRemoteSession = onOpenRemoteSession,
                        onPickStep = onPickStep,
                        onReviewRound = onReviewRound,
                        onAnswerStep = onAnswerStep,
                        onRetryStep = onRetryStep,
                        canExtendCircuitBreaker = canExtendCircuitBreaker,
                        onExtendCircuitBreaker = onExtendCircuitBreaker,
                    )
                }
                view.status == TaskStatus.RUNNING -> {
                    val canSendNote = noteDraft.isNotBlank() && !busy
                    val sendInteraction = remember { MutableInteractionSource() }
                    val sendLabel = YuyuStrings.t("Send")
                    YuyuGlassComposerTray(
                        modifier = Modifier.padding(top = 4.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(vertical = 6.dp),
                            ) {
                                if (noteDraft.isEmpty()) {
                                    Text(
                                        text = YuyuStrings.t("Add a note to this task…"),
                                        style = YuyuType.body,
                                        color = colors.faint,
                                    )
                                }
                                BasicTextField(
                                    value = noteDraft,
                                    onValueChange = onNoteDraftChange,
                                    textStyle = YuyuType.body.copy(color = colors.ink),
                                    cursorBrush = SolidColor(colors.control),
                                    maxLines = 4,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .semantics {
                                        contentDescription = sendLabel
                                        role = Role.Button
                                    }
                                    .clip(CircleShape)
                                    .clickable(
                                        interactionSource = sendInteraction,
                                        indication = null,
                                        enabled = canSendNote,
                                        onClick = onSendNote,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                ComposerSendFace(
                                    face = if (canSendNote) SendFace.Send else SendFace.Idle,
                                    modifier = Modifier.yuyuPressScale(
                                        pressedScale = 0.90f,
                                        enabled = canSendNote,
                                        interactionSource = sendInteraction,
                                    ),
                                )
                            }
                        }
                    }
                }
                cancelledInterruption != null -> {
                    WorkflowInterruptedCard(
                        interruption = cancelledInterruption,
                        currentSessionId = null,
                        isOnline = host.isOnline,
                        busy = busy,
                        error = cancelledContinueError,
                        canOpenStepSession = !cancelledInterruption.stepSessionId.isNullOrBlank() &&
                            canOpenStepSession(cancelledInterruption.stepHostId),
                        showTaskLink = false,
                        onContinue = { onContinueInterrupted(cancelledInterruption) },
                        onOpenStepSession = {
                            val sid = cancelledInterruption.stepSessionId ?: return@WorkflowInterruptedCard
                            onOpenRemoteSession(cancelledInterruption.stepHostId, sid)
                        },
                    )
                }
                else -> {
                    TaskEndedBar(view = view)
                }
            }
        }
    }
    }
}

@Composable
private fun TaskStepCard(
    view: TaskView,
    step: WorkflowStep,
    stepName: String,
    localeKey: String,
    state: StepState,
    pin: StepPick?,
    rounds: List<RoundView>,
    clockOffsetMs: Long,
    nowMs: Double,
    needs: List<TaskNeed>,
    sessionsById: Map<String, SessionSummary>,
    agents: List<AgentStatus>,
    busy: Boolean,
    noteValue: String,
    onNoteChange: (String) -> Unit,
    onPickWho: () -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenRemoteSession: (hostId: String?, sessionId: String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onRetry: () -> Unit,
    onReview: (roundId: String, approve: Boolean) -> Unit,
    onAnswer: (roundId: String, outcome: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val latestRound = rounds.lastOrNull()
    val effectiveAgentId = pin?.agentId ?: latestRound?.by?.agentId
    val effectiveAgentName = effectiveAgentId?.let { id ->
        agents.firstOrNull { it.id == id }?.name ?: id
    }
    var showRetryInput by remember(step.id, state) { mutableStateOf(false) }

    val borderColor = when (state) {
        StepState.NEEDS_YOU -> colors.att.copy(alpha = 0.45f)
        StepState.ERROR -> colors.dangerBorder
        StepState.RUNNING -> colors.fox.copy(alpha = 0.40f)
        else -> colors.line
    }

    YuyuCard(
        modifier = modifier,
        borderColor = borderColor,
        padding = PaddingValues(13.dp),
    ) {
        // 第一行：步骤名 + 「Who」执行者按钮
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stepName,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = stepStateLabel(state, rounds.size),
                    style = YuyuType.facts,
                    color = stepStateColor(state, colors),
                )
            }

            if (step.by == StepBy.YOU) {
                YuyuTag(
                    text = YuyuStrings.t("You"),
                    color = colors.paneYouInk,
                    background = colors.controlTint,
                )
            } else {
                // Who 指派胶囊（点击弹出 StepPickSheet）
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (pin == null && effectiveAgentId == null) colors.violetTint else colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                        .clickable(enabled = !busy, onClick = onPickWho)
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (effectiveAgentId != null) {
                        AgentMark(agentId = effectiveAgentId, size = 14.dp)
                        Text(
                            text = effectiveAgentName ?: effectiveAgentId,
                            style = YuyuType.tag,
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    } else {
                        YuyuIconView(icon = YuyuIcon.Auto, size = 13.dp, tint = colors.violet)
                        Text(
                            text = YuyuStrings.t("Auto"),
                            style = YuyuType.tag,
                            color = colors.violet,
                        )
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 12.dp, tint = colors.ink3)
                }
            }
        }

        // 轮次执行记录
        if (rounds.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                rounds.forEach { round ->
                    val sessionSummary = round.sessionId?.let { sessionsById[it] }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = YuyuStrings.tf("Round %lld", round.n),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                            if (!round.outcome.isNullOrBlank()) {
                                YuyuTag(
                                    text = view.workflow.outcomeName(round.stepId, round.outcome!!, localeKey),
                                    color = colors.success,
                                    background = colors.successTint,
                                )
                            }
                            Spacer(Modifier.weight(1f))
                            val dur = formatRoundDuration(round.startedAt, round.endedAt, clockOffsetMs, nowMs)
                            if (dur.isNotEmpty()) {
                                Text(text = dur, style = YuyuType.tag, color = colors.ink3)
                            }
                        }

                        val reason = round.shownReason
                        if (!reason.isNullOrBlank()) {
                            Text(
                                text = YuyuStrings.tf("Why: “%@”", reason.trim()),
                                style = YuyuType.facts,
                                color = colors.ink2,
                                maxLines = 4,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }

                        val reviewedBack = view.rounds
                            .firstOrNull { it.sentBack?.by == "person" && it.sentBack?.roundId == round.id }
                            ?.sentBack

                        if (reviewedBack == null && !round.note.isNullOrBlank()) {
                            Text(
                                text = round.note!!,
                                style = YuyuType.facts,
                                color = colors.ink,
                            )
                        }

                        if (reviewedBack != null) {
                            // Neutral quote item without any colored left vertical bar (`g7-flow` & iOS TaskTimeline.swift)
                            Text(
                                text = YuyuStrings.tf(
                                    "You: “%@”",
                                    reviewedBack.note?.takeIf { it.isNotBlank() }
                                        ?: YuyuStrings.t("Sent back without a note"),
                                ),
                                style = YuyuType.facts,
                                color = colors.ink2,
                                maxLines = 4,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }

                        if (round.stuck != null) {
                            SelectionContainer {
                                Text(
                                    text = stuckReasonText(round.stuck!!.reason, round.stuck!!.detail),
                                    style = YuyuType.facts,
                                    color = colors.dangerStrong,
                                )
                            }
                        }

                        // 关联会话与交付文档跳转按钮
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (!round.sessionId.isNullOrBlank()) {
                                YuyuButton(
                                    text = sessionSummary?.title?.takeIf { it.isNotBlank() }
                                        ?: YuyuStrings.t("Open session"),
                                    icon = YuyuIcon.Chat,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { onOpenSession(round.sessionId!!) },
                                )
                            }
                            if (round.document != null) {
                                YuyuButton(
                                    text = round.document!!.title.ifBlank { YuyuStrings.t("Review document") },
                                    icon = YuyuIcon.Doc,
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    onClick = { onOpenDocument(round.id) },
                                )
                            }
                        }
                    }
                }
            }
        }

        // 需要用户处理的事项（审阅 / 人工步骤选择结果 / 会话等待 / 卡住或受阻）
        if (needs.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            needs.forEach { need ->
                TaskNeedActionBox(
                    need = need,
                    step = step,
                    stepName = stepName,
                    rounds = rounds,
                    workflow = view.workflow,
                    localeKey = localeKey,
                    busy = busy,
                    noteValue = noteValue,
                    onNoteChange = onNoteChange,
                    onOpenDocument = onOpenDocument,
                    onOpenSession = { sid -> onOpenRemoteSession(null, sid) },
                    onOpenRemoteSession = onOpenRemoteSession,
                    onReview = onReview,
                    onAnswer = onAnswer,
                    onRetry = onRetry,
                    onPickWho = onPickWho,
                )
                Spacer(Modifier.height(6.dp))
            }
        }

        // 失败步骤（即使无显式 TaskNeed）也允许带备注一键 Retry
        val hasFailedOrStuck = state == StepState.ERROR || latestRound?.state == RoundState.STUCK
        if (hasFailedOrStuck && needs.none { it is TaskNeed.Stuck }) {
            Spacer(Modifier.height(8.dp))
            AnimatedVisibility(visible = showRetryInput) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(10.dp),
                    ) {
                        if (noteValue.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("Note for retry (optional)…"),
                                style = YuyuType.facts,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = noteValue,
                            onValueChange = onNoteChange,
                            textStyle = YuyuType.facts.copy(color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        YuyuButton(
                            text = YuyuStrings.t("Retry step"),
                            icon = YuyuIcon.Refresh,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = !busy,
                            onClick = {
                                showRetryInput = false
                                onRetry()
                            },
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Cancel"),
                            style = YuyuButtonStyle.Ghost,
                            compact = true,
                            onClick = { showRetryInput = false },
                        )
                    }
                }
            }
            if (!showRetryInput) {
                YuyuButton(
                    text = YuyuStrings.t("Retry step"),
                    icon = YuyuIcon.Refresh,
                    style = YuyuButtonStyle.Danger,
                    compact = true,
                    enabled = !busy,
                    onClick = { showRetryInput = true },
                )
            }
        }
    }
}

@Composable
private fun TaskNeedActionBox(
    need: TaskNeed,
    step: WorkflowStep,
    stepName: String,
    rounds: List<RoundView>,
    workflow: Workflow,
    localeKey: String,
    busy: Boolean,
    noteValue: String,
    onNoteChange: (String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenRemoteSession: (hostId: String?, sessionId: String) -> Unit = { _, sid -> onOpenSession(sid) },
    onReview: (roundId: String, approve: Boolean) -> Unit,
    onAnswer: (roundId: String, outcome: String) -> Unit,
    onRetry: () -> Unit,
    onPickWho: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.attTint)
            .border(0.5.dp, colors.att.copy(alpha = 0.25f), RoundedCornerShape(12.dp))
            .padding(11.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when (need) {
            is TaskNeed.Review -> {
                Text(
                    text = YuyuStrings.t("Waiting for your review"),
                    style = YuyuType.buttonSmall,
                    color = colors.att,
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                ) {
                    if (noteValue.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Review note (optional)…"),
                            style = YuyuType.facts,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = noteValue,
                        onValueChange = onNoteChange,
                        textStyle = YuyuType.facts.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuButton(
                        text = YuyuStrings.t("Approve"),
                        icon = YuyuIcon.Check,
                        style = YuyuButtonStyle.Primary,
                        maxLines = Int.MAX_VALUE,
                        enabled = !busy,
                        onClick = { onReview(need.roundId, true) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp),
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Send back"),
                        icon = YuyuIcon.Reply,
                        style = YuyuButtonStyle.Subtle,
                        maxLines = Int.MAX_VALUE,
                        enabled = !busy,
                        onClick = { onReview(need.roundId, false) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp),
                    )
                    if (taskReviewHasDocument(need, rounds)) {
                        YuyuButton(
                            text = YuyuStrings.t("Document"),
                            icon = YuyuIcon.Doc,
                            style = YuyuButtonStyle.Ghost,
                            maxLines = Int.MAX_VALUE,
                            onClick = { onOpenDocument(need.roundId) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp),
                        )
                    }
                }
            }
            is TaskNeed.Person -> {
                Text(
                    text = step.hint?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Your turn to complete this step"),
                    style = YuyuType.buttonSmall,
                    color = colors.att,
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                ) {
                    if (noteValue.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Add a note…"),
                            style = YuyuType.facts,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = noteValue,
                        onValueChange = onNoteChange,
                        textStyle = YuyuType.facts.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                val choices = step.outcomes.ifEmpty {
                    listOf(com.anzhiyu.yuyucode.kit.model.WorkflowOutcome(name = "done"))
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    choices.forEachIndexed { idx, outcome ->
                        YuyuButton(
                            text = workflow.outcomeName(step.id, outcome.name, localeKey),
                            style = if (idx == 0) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
                            maxLines = Int.MAX_VALUE,
                            enabled = !busy,
                            onClick = { onAnswer(need.roundId, outcome.name) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp),
                        )
                    }
                }
            }
            is TaskNeed.Asking -> {
                val question = need.question?.takeIf { it.isNotBlank() }
                if (question != null) {
                    Text(
                        text = YuyuStrings.tf("Waiting for you · %@ (step)", stepName),
                        style = YuyuType.buttonSmall,
                        color = colors.att,
                    )
                    YuyuMarkdown(
                        markdown = question,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Open session to reply"),
                        icon = YuyuIcon.Chat,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        maxLines = Int.MAX_VALUE,
                        onClick = { onOpenRemoteSession(need.hostId, need.sessionId) },
                    )
                } else {
                    Text(
                        text = YuyuStrings.t("This step's session is waiting for your answer."),
                        style = YuyuType.facts,
                        color = colors.att,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Open session"),
                        icon = YuyuIcon.External,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        onClick = { onOpenRemoteSession(need.hostId, need.sessionId) },
                    )
                }
            }
            is TaskNeed.Stuck -> {
                SelectionContainer {
                    Text(
                        text = stuckReasonText(need.reason, need.detail),
                        style = YuyuType.facts,
                        color = colors.dangerStrong,
                    )
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                ) {
                    if (noteValue.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Note for retry (optional)…"),
                            style = YuyuType.facts,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = noteValue,
                        onValueChange = onNoteChange,
                        textStyle = YuyuType.facts.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("Retry step"),
                    icon = YuyuIcon.Refresh,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = !busy,
                    onClick = onRetry,
                )
            }
            is TaskNeed.Blocked -> {
                SelectionContainer {
                    Text(
                        text = blockedReasonText(need.reason),
                        style = YuyuType.facts,
                        color = colors.att,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    YuyuButton(
                        text = YuyuStrings.t("Choose agent"),
                        icon = YuyuIcon.User,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        onClick = onPickWho,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        icon = YuyuIcon.Refresh,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !busy,
                        onClick = onRetry,
                    )
                }
            }
            is TaskNeed.EndMerge -> {
                val msg = need.shownError ?: if (need.conflicts.isNotEmpty()) {
                    YuyuStrings.tf("Merge conflicts in %lld files", need.conflicts.size)
                } else {
                    YuyuStrings.t("Final merge needs attention.")
                }
                SelectionContainer {
                    Text(text = msg, style = YuyuType.facts, color = colors.dangerStrong)
                }
            }
            is TaskNeed.CircuitBreaker -> {
                val msg = when (need.reason) {
                    CircuitBreakerKind.MAX_ROUNDS -> YuyuStrings.t("Paused by global round limit")
                    CircuitBreakerKind.MAX_DURATION -> YuyuStrings.t("Paused by global duration limit")
                    CircuitBreakerKind.UNKNOWN -> YuyuStrings.t("Task paused by circuit breaker")
                }
                Text(text = msg, style = YuyuType.facts, color = colors.warning)
            }
            TaskNeed.Unknown -> Unit
        }
    }
}

@Composable
private fun DeliverableRow(
    item: TaskDeliveryEntry.Deliverable,
    onOpenExternalUrl: (String) -> Unit,
    onOpenArtifact: (String) -> Unit,
    onOpenFile: (String) -> Unit,
) {
    val colors = Palette.colors
    val (icon, title, detail, onClick) = when (item) {
        is TaskDeliveryEntry.Deliverable.PullRequest -> Quad(
            YuyuIcon.Pr,
            YuyuStrings.t("Pull request"),
            item.url,
            { onOpenExternalUrl(item.url) },
        )
        is TaskDeliveryEntry.Deliverable.Document -> Quad(
            YuyuIcon.Doc,
            item.title.ifBlank { YuyuStrings.t("Document") },
            YuyuStrings.tf("Version %lld", item.version),
            { onOpenArtifact(item.artifactId) },
        )
        is TaskDeliveryEntry.Deliverable.File -> Quad(
            YuyuIcon.File,
            item.title.ifBlank { deliverableFileDisplayName(item.path) },
            item.detail ?: item.path,
            { onOpenFile(item.path) },
        )
        is TaskDeliveryEntry.Deliverable.Link -> Quad(
            YuyuIcon.Link,
            item.title.ifBlank { item.url },
            item.detail ?: item.url,
            { onOpenExternalUrl(item.url) },
        )
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = colors.control)
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(text = detail, style = YuyuType.facts, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

// ============================================================================
// Flowchart 可拖动平移与双指缩放 Canvas 流程图（1:1 复刻 TaskFlowLayout.swift）
// ============================================================================

internal const val FLOW_BACK_LABEL_WIDTH: Float = 140f
internal const val FLOW_BACK_LABEL_HEIGHT: Float = 18f
internal const val FLOW_BACK_LABEL_SPACING: Float = 4f
internal const val FLOW_BACK_LABEL_BASELINE_OFFSET: Float = 4f

internal data class FlowLabelRect(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float,
) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top

    fun intersects(other: FlowLabelRect): Boolean =
        left < other.right && right > other.left && top < other.bottom && bottom > other.top
}

internal data class FlowLayoutNode(
    val stepId: String,
    val title: String,
    val state: StepState,
    val rounds: Int,
    val by: StepBy,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
    val row: Int,
) {
    fun rect(): FlowLabelRect = FlowLabelRect(x, y, x + width, y + height)
}

internal data class FlowLayoutEnd(
    val end: TaskEnd,
    val cx: Float,
    val cy: Float,
    val radius: Float,
)

internal data class FlowLayoutEdge(
    val points: List<Offset>,
    val label: String,
    val labelPos: Offset,
    val back: Boolean,
    val taken: Int,
    val join: Boolean = false,
    val labelCompact: Boolean = false,
    val compactLabel: String = label,
) {
    fun labelRect(): FlowLabelRect {
        if (!back) {
            return FlowLabelRect(
                left = labelPos.x - FLOW_BACK_LABEL_WIDTH / 2f,
                top = labelPos.y - FLOW_BACK_LABEL_HEIGHT / 2f,
                right = labelPos.x + FLOW_BACK_LABEL_WIDTH / 2f,
                bottom = labelPos.y + FLOW_BACK_LABEL_HEIGHT / 2f,
            )
        }
        val centerY = labelPos.y - FLOW_BACK_LABEL_BASELINE_OFFSET
        return FlowLabelRect(
            left = labelPos.x,
            top = centerY - FLOW_BACK_LABEL_HEIGHT / 2f,
            right = labelPos.x + FLOW_BACK_LABEL_WIDTH,
            bottom = centerY + FLOW_BACK_LABEL_HEIGHT / 2f,
        )
    }
}

internal data class FlowGraphLayout(
    val width: Float,
    val height: Float,
    val nodes: List<FlowLayoutNode>,
    val ends: List<FlowLayoutEnd>,
    val edges: List<FlowLayoutEdge>,
)

private data class BackLabelSpan(
    val edgeIndex: Int,
    val minY: Float,
    val maxY: Float,
    val idealY: Float,
    val xMin: Float,
    val xMax: Float,
)

private data class YInterval(
    val lo: Float,
    var hi: Float,
)

private fun findNonOverlappingCenter(
    minY: Float,
    maxY: Float,
    idealY: Float,
    height: Float,
    xMin: Float,
    xMax: Float,
    placed: List<FlowLabelRect>,
    spacing: Float,
): Float? {
    val halfH = height / 2f
    val lo = minY + halfH
    val hi = maxY - halfH

    val forbidden = ArrayList<YInterval>()
    for (r in placed) {
        if (xMin < r.right && xMax > r.left) {
            forbidden.add(YInterval(r.top - spacing - halfH, r.bottom + spacing + halfH))
        }
    }
    forbidden.sortBy { it.lo }

    val merged = ArrayList<YInterval>()
    for (iv in forbidden) {
        if (merged.isNotEmpty() && iv.lo < merged.last().hi) {
            if (iv.hi > merged.last().hi) merged.last().hi = iv.hi
        } else {
            merged.add(iv)
        }
    }

    if (lo > hi) {
        for (iv in merged) {
            if (iv.lo < idealY && idealY < iv.hi) return null
        }
        return idealY
    }

    val clamped = idealY.coerceIn(lo, hi)
    for (iv in merged) {
        if (iv.lo < clamped && clamped < iv.hi) {
            if (iv.hi <= hi) return iv.hi
            if (iv.lo >= lo) return iv.lo
            return null
        }
    }
    return clamped
}

private fun overlapAmountY(
    centerY: Float,
    height: Float,
    xMin: Float,
    xMax: Float,
    placed: List<FlowLabelRect>,
): Float {
    val top = centerY - height / 2f
    val bottom = centerY + height / 2f
    var total = 0f
    for (r in placed) {
        if (xMin < r.right && xMax > r.left) {
            val ov = min(bottom, r.bottom) - max(top, r.top)
            if (ov > 0f) total += ov
        }
    }
    return total
}

private fun separateBackLabels(edges: MutableList<FlowLayoutEdge>) {
    val spans = ArrayList<BackLabelSpan>()
    for (i in edges.indices) {
        val e = edges[i]
        if (!e.back || e.label.isBlank() || e.points.size < 2) continue
        val minY = e.points.minOf { it.y }
        val maxY = e.points.maxOf { it.y }
        spans.add(
            BackLabelSpan(
                edgeIndex = i,
                minY = minY,
                maxY = maxY,
                idealY = (minY + maxY) / 2f,
                xMin = e.labelPos.x,
                xMax = e.labelPos.x + FLOW_BACK_LABEL_WIDTH,
            ),
        )
    }
    if (spans.size <= 1) return

    spans.sortWith(compareBy<BackLabelSpan> { it.maxY - it.minY }.thenBy { it.edgeIndex })
    val placed = ArrayList<FlowLabelRect>()
    for (sp in spans) {
        val edge = edges[sp.edgeIndex]
        val chosen = findNonOverlappingCenter(
            minY = sp.minY,
            maxY = sp.maxY,
            idealY = sp.idealY,
            height = FLOW_BACK_LABEL_HEIGHT,
            xMin = sp.xMin,
            xMax = sp.xMax,
            placed = placed,
            spacing = FLOW_BACK_LABEL_SPACING,
        )
        val updated = if (chosen != null) {
            edge.copy(
                labelPos = Offset(edge.labelPos.x, chosen + FLOW_BACK_LABEL_BASELINE_OFFSET),
                labelCompact = false,
            )
        } else {
            val halfH = FLOW_BACK_LABEL_HEIGHT / 2f
            val lo = sp.minY + halfH
            val hi = sp.maxY - halfH
            val bestY = if (lo <= hi) {
                val candidates = listOf(sp.idealY.coerceIn(lo, hi), lo, hi)
                candidates.minBy { overlapAmountY(it, FLOW_BACK_LABEL_HEIGHT, sp.xMin, sp.xMax, placed) }
            } else {
                sp.idealY
            }
            edge.copy(
                label = edge.compactLabel,
                labelPos = Offset(edge.labelPos.x, bestY + FLOW_BACK_LABEL_BASELINE_OFFSET),
                labelCompact = true,
            )
        }
        edges[sp.edgeIndex] = updated
        placed.add(updated.labelRect())
    }
}

/**
 * Computes Canvas coordinates for workflow steps using the same topological row layout as iOS
 * `TaskFlowLayout.swift`: single steps use `232dp`, parallel steps sit side-by-side at `180dp`,
 * straight rows use a tight `22dp` gap while branching/merging rows open a `44dp` bus gap,
 * multi-incoming targets display a join dot, and send-back loops run in dedicated right-side lanes.
 */
internal fun computeFlowGraphLayout(view: TaskView, localeKey: String): FlowGraphLayout {
    val workflow = view.workflow
    val stepSummaries = view.summary.steps.associateBy { it.id }
    val arrowMap = view.arrows.associateBy { "${it.from}\u0000${it.outcome}" }

    // 1. Assign topological rows (parallel steps share a row)
    val rowOf = LinkedHashMap<String, Int>()
    workflow.steps.forEachIndexed { index, step ->
        val incomingRows = workflow.steps.take(index).mapNotNull { prev ->
            val hasForward = prev.outcomes.any { !workflow.isBack(prev.id, it) && step.id in it.to }
            if (hasForward) rowOf[prev.id] else null
        }
        val prevRow = if (index == 0) -1 else (rowOf[workflow.steps[index - 1].id] ?: 0)
        rowOf[step.id] = if (incomingRows.isEmpty()) prevRow + 1 else (incomingRows.maxOrNull() ?: 0) + 1
    }

    val rowCount = (rowOf.values.maxOrNull() ?: 0) + 1
    val byRow = Array(rowCount) { mutableListOf<WorkflowStep>() }
    workflow.steps.forEach { step -> byRow[rowOf[step.id] ?: 0].add(step) }

    val wideW = 232f
    val narrowW = 180f
    val nodeH = 72f
    val colGap = 16f
    val rowGap = 22f
    val busGap = 44f
    val padX = 28f
    val padTop = 14f
    val laneStart = 18f
    val laneGap = 14f

    val usedEnds = listOf(TaskEnd.DONE, TaskEnd.DROPPED).filter { end ->
        workflow.steps.any { s -> s.outcomes.any { it.end == end } }
    }

    fun waysOf(step: WorkflowStep): Int = step.outcomes
        .filter { !workflow.isBack(step.id, it) }
        .map { o -> o.end?.let { listOf("end:${it.rawValue}") } ?: o.to }
        .toSet()
        .size

    fun gapAfterRow(r: Int): Float {
        val here = byRow[r]
        val nextCount = if (r + 1 < rowCount) byRow[r + 1].size else max(1, usedEnds.size)
        val straight = here.size == 1 && nextCount == 1 && waysOf(here[0]) <= 1
        return if (straight) rowGap else busGap
    }

    fun widthForRow(count: Int) = if (count > 1) narrowW else wideW
    fun rowTotalWidth(count: Int, w: Float) = count * w + max(0, count - 1) * colGap
    val maxRowW = byRow.maxOfOrNull { rowTotalWidth(it.size, widthForRow(it.size)) } ?: wideW

    val rowTops = FloatArray(rowCount + 1)
    rowTops[0] = padTop
    for (r in 0 until rowCount) {
        rowTops[r + 1] = rowTops[r] + nodeH + gapAfterRow(r)
    }

    val nodes = mutableListOf<FlowLayoutNode>()
    val nodeById = LinkedHashMap<String, FlowLayoutNode>()

    for (r in 0 until rowCount) {
        val list = byRow[r]
        val w = widthForRow(list.size)
        val startX = padX + (maxRowW - rowTotalWidth(list.size, w)) / 2f
        val y = rowTops[r]
        list.forEachIndexed { c, step ->
            val sum = stepSummaries[step.id]
            val node = FlowLayoutNode(
                stepId = step.id,
                title = workflow.stepName(step.id, localeKey),
                state = sum?.state ?: StepState.NOT_REACHED,
                rounds = sum?.rounds ?: 0,
                by = step.by,
                x = startX + c * (w + colGap),
                y = y,
                width = w,
                height = nodeH,
                row = r,
            )
            nodes.add(node)
            nodeById[step.id] = node
        }
    }

    // 2. End circles (Done / Dropped)
    val endRadius = 14f
    val endY = rowTops[rowCount] + endRadius
    val ends = usedEnds.mapIndexed { idx, end ->
        val spacing = 120f
        val totalEndW = (usedEnds.size - 1) * spacing
        val cx = padX + maxRowW / 2f - totalEndW / 2f + idx * spacing
        FlowLayoutEnd(end = end, cx = cx, cy = endY, radius = endRadius)
    }
    val endByType = ends.associateBy { it.end }

    // 3. Forward and send-back edges + incoming counts for join dots
    val rawEdges = mutableListOf<Pair<String?, FlowLayoutEdge>>()
    val incomingCount = HashMap<String, Int>()
    var backLaneIdx = 0
    val rightBaseX = padX + maxRowW

    for (step in workflow.steps) {
        val fromNode = nodeById[step.id] ?: continue
        val forwardOutcomes = step.outcomes.filter { !workflow.isBack(step.id, it) }
        val backOutcomes = step.outcomes.filter { workflow.isBack(step.id, it) }
        val belowGap = gapAfterRow(fromNode.row)

        forwardOutcomes.forEachIndexed { idx, outcome ->
            val taken = arrowMap["${step.id}\u0000${outcome.name}"]?.taken ?: 0
            val exitX = fromNode.x + fromNode.width * (idx + 1f) / (forwardOutcomes.size + 1f)
            val startY = fromNode.y + fromNode.height
            val busY = startY + belowGap / 2f + (idx - (forwardOutcomes.size - 1) / 2f) * 5f

            val outcomeEnd = outcome.end
            if (outcomeEnd != null) {
                val endNode = endByType[outcomeEnd]
                if (endNode != null) {
                    val targetKey = "end:${outcomeEnd.rawValue}"
                    val ty = endNode.cy - endNode.radius
                    val pts = if (abs(exitX - endNode.cx) < 1.5f) {
                        listOf(Offset(exitX, startY), Offset(endNode.cx, ty))
                    } else {
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(endNode.cx, busY),
                            Offset(endNode.cx, ty),
                        )
                    }
                    incomingCount[targetKey] = (incomingCount[targetKey] ?: 0) + 1
                    rawEdges.add(
                        targetKey to FlowLayoutEdge(
                            points = pts,
                            label = if (forwardOutcomes.size > 1) workflow.outcomeName(step.id, outcome.name, localeKey) else "",
                            labelPos = Offset((exitX + endNode.cx) / 2f, busY - 6f),
                            back = false,
                            taken = taken,
                        ),
                    )
                }
            } else {
                outcome.to.forEach { targetId ->
                    val target = nodeById[targetId] ?: return@forEach
                    val tx = target.x + target.width / 2f
                    val ty = target.y
                    val pts = if (target.row > fromNode.row + 1) {
                        val bypassX = padX - 14f - idx * 6f
                        val beforeY = ty - gapAfterRow(target.row - 1) / 2f
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(bypassX, busY),
                            Offset(bypassX, beforeY),
                            Offset(tx, beforeY),
                            Offset(tx, ty),
                        )
                    } else if (abs(exitX - tx) < 1.5f) {
                        listOf(Offset(exitX, startY), Offset(tx, ty))
                    } else {
                        listOf(
                            Offset(exitX, startY),
                            Offset(exitX, busY),
                            Offset(tx, busY),
                            Offset(tx, ty),
                        )
                    }
                    incomingCount[targetId] = (incomingCount[targetId] ?: 0) + 1
                    rawEdges.add(
                        targetId to FlowLayoutEdge(
                            points = pts,
                            label = if (forwardOutcomes.size > 1) workflow.outcomeName(step.id, outcome.name, localeKey) else "",
                            labelPos = Offset(tx, ty - 10f),
                            back = false,
                            taken = taken,
                        ),
                    )
                }
            }
        }

        // Send-back loops on dedicated right-side lanes
        backOutcomes.forEach { outcome ->
            val taken = arrowMap["${step.id}\u0000${outcome.name}"]?.taken ?: 0
            outcome.to.forEach { targetId ->
                val target = nodeById[targetId] ?: return@forEach
                val laneX = rightBaseX + laneStart + backLaneIdx * laneGap
                backLaneIdx++
                val startPt = Offset(fromNode.x + fromNode.width, fromNode.y + fromNode.height * 0.62f)
                val endPt = Offset(target.x + target.width, target.y + target.height * 0.38f)
                val pts = listOf(
                    startPt,
                    Offset(laneX, startPt.y),
                    Offset(laneX, endPt.y),
                    endPt,
                )
                val limitText = outcome.limit ?: workflow.sendBackLimit
                val shownOutcome = workflow.outcomeName(step.id, outcome.name, localeKey)
                val label = if (taken > 0) "$shownOutcome ($taken/$limitText)" else shownOutcome
                val centerY = (startPt.y + endPt.y) / 2f
                rawEdges.add(
                    null to FlowLayoutEdge(
                        points = pts,
                        label = label,
                        labelPos = Offset(laneX + 6f, centerY + FLOW_BACK_LABEL_BASELINE_OFFSET),
                        back = true,
                        taken = taken,
                        compactLabel = shownOutcome,
                    ),
                )
            }
        }
    }

    val edges = rawEdges.mapTo(ArrayList(rawEdges.size)) { (targetKey, edge) ->
        val isJoin = targetKey != null && !edge.back && (incomingCount[targetKey] ?: 0) > 1
        edge.copy(join = isJoin)
    }
    separateBackLabels(edges)

    val maxBackLabelRight = edges.filter { it.back }.maxOfOrNull { it.labelRect().right } ?: rightBaseX
    val baseW = rightBaseX + padX + if (backLaneIdx > 0) laneStart + backLaneIdx * laneGap + 92f else 0f
    val totalW = max(baseW, maxBackLabelRight + padX)
    val totalH = if (ends.isNotEmpty()) endY + endRadius + 36f else rowTops[rowCount] + 24f
    return FlowGraphLayout(width = totalW, height = totalH, nodes = nodes, ends = ends, edges = edges)
}

/** Splits a step title into up to 2 lines fitting [maxWidthPx] cleanly on narrow parallel nodes. */
private fun wrapCanvasNodeTitle(text: String, paint: Paint, maxWidthPx: Float): List<String> {
    if (text.isEmpty() || maxWidthPx <= 0f) return listOf(text)
    if (paint.measureText(text) <= maxWidthPx) return listOf(text)

    val firstCount = paint.breakText(text, true, maxWidthPx, null).coerceAtLeast(1)
    val breakAt = if (firstCount < text.length) {
        val lastSpace = text.lastIndexOf(' ', firstCount - 1)
        if (lastSpace >= firstCount / 2) lastSpace else firstCount
    } else {
        firstCount
    }
    val line1 = text.substring(0, breakAt).trimEnd()
    val rest = text.substring(breakAt).trimStart()
    if (rest.isEmpty()) return listOf(line1)

    if (paint.measureText(rest) <= maxWidthPx) return listOf(line1, rest)
    val ellipsis = "…"
    val avail = (maxWidthPx - paint.measureText(ellipsis)).coerceAtLeast(1f)
    val secondCount = paint.breakText(rest, true, avail, null).coerceAtLeast(1)
    val line2 = rest.substring(0, secondCount).trimEnd() + ellipsis
    return listOf(line1, line2)
}

@Composable
private fun TaskFlowchartContent(
    view: TaskView,
    host: HostModel,
    taskRef: TaskRef,
    initialViewport: FlowchartViewportState?,
    onViewportChange: (FlowchartViewportState) -> Unit,
    agents: List<AgentStatus>,
    localeKey: String,
    busy: Boolean,
    dockNeedKey: String?,
    onDockNeedKeyChange: (String) -> Unit,
    selectedStepId: String?,
    dockExpanded: Boolean,
    onSetDockExpanded: (Boolean) -> Unit,
    onSelectStep: (String) -> Unit,
    onOpenDocument: (roundId: String) -> Unit,
    onOpenSession: (sessionId: String) -> Unit,
    onOpenRemoteSession: (hostId: String?, sessionId: String) -> Unit,
    onPickStep: (stepId: String) -> Unit,
    onReviewRound: (roundId: String, approve: Boolean, note: String) -> Unit,
    onAnswerStep: (roundId: String, outcome: String, note: String) -> Unit,
    onRetryStep: (stepId: String, note: String) -> Unit,
    canExtendCircuitBreaker: Boolean,
    onExtendCircuitBreaker: (addRounds: Int?, addDurationMinutes: Int?, unlimited: Boolean, note: String) -> Unit,
    onShowKept: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val density = LocalDensity.current
    val layout = remember(view, localeKey) { computeFlowGraphLayout(view, localeKey) }
    val activeNeeds = remember(view.status, view.needs) { activeTaskNeeds(view) }
    val firstNeed = activeNeeds.firstOrNull()

    var scale by remember(taskRef) { mutableFloatStateOf(initialViewport?.scale ?: 1f) }
    var panOffset by remember(taskRef) {
        mutableStateOf(
            if (initialViewport != null) Offset(initialViewport.panX, initialViewport.panY) else Offset.Zero,
        )
    }
    var viewportInitialized by remember(taskRef) { mutableStateOf(initialViewport != null) }
    var viewportSize by remember { mutableStateOf(Size.Zero) }
    val currentOnViewportChange by rememberUpdatedState(onViewportChange)

    // Fit width on initial measure when no saved viewport exists for this task
    LaunchedEffect(taskRef, viewportSize, layout.width) {
        if (!viewportInitialized && viewportSize.width > 0f && layout.width > 0f) {
            val contentPxW = with(density) { layout.width.dp.toPx() }
            val fitScale = min(1.0f, (viewportSize.width * 0.94f) / contentPxW).coerceIn(0.45f, 1.15f)
            val fitOffset = Offset(
                x = (viewportSize.width - contentPxW * fitScale) / 2f,
                y = with(density) { 12.dp.toPx() },
            )
            scale = fitScale
            panOffset = fitOffset
            viewportInitialized = true
            currentOnViewportChange(FlowchartViewportState(fitScale, fitOffset.x, fitOffset.y))
        }
    }

    LaunchedEffect(taskRef, viewportInitialized, scale, panOffset) {
        if (viewportInitialized) {
            currentOnViewportChange(FlowchartViewportState(scale, panOffset.x, panOffset.y))
        }
    }

    DisposableEffect(taskRef) {
        onDispose {
            if (viewportInitialized) {
                currentOnViewportChange(FlowchartViewportState(scale, panOffset.x, panOffset.y))
            }
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(colors.desk),
    ) {
        val densityFactor = density.density
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(layout) {
                    detectTransformGestures { centroid, pan, zoom, _ ->
                        val oldScale = scale
                        val nextScale = (oldScale * zoom).coerceIn(0.35f, 2.2f)
                        val zoomFactor = nextScale / oldScale
                        panOffset = centroid - (centroid - panOffset) * zoomFactor + pan
                        scale = nextScale
                        viewportInitialized = true
                    }
                }
                .pointerInput(layout, scale, panOffset) {
                    detectTapGestures { tap ->
                        val lx = (tap.x - panOffset.x) / (scale * densityFactor)
                        val ly = (tap.y - panOffset.y) / (scale * densityFactor)
                        val hit = layout.nodes.firstOrNull { n ->
                            lx in n.x..(n.x + n.width) && ly in n.y..(n.y + n.height)
                        }
                        if (hit != null) onSelectStep(hit.stepId)
                    }
                },
        ) {
            viewportSize = size
            val s = scale * densityFactor
            fun toScreen(p: Offset): Offset = Offset(panOffset.x + p.x * s, panOffset.y + p.y * s)

            // Subtle dotted canvas background
            val gridStep = 18f * s
            if (gridStep >= 9f) {
                val startX = ((panOffset.x % gridStep) + gridStep) % gridStep
                val startY = ((panOffset.y % gridStep) + gridStep) % gridStep
                val dotColor = colors.lineStrong.copy(alpha = 0.55f)
                var gx = startX
                while (gx < size.width) {
                    var gy = startY
                    while (gy < size.height) {
                        drawCircle(color = dotColor, radius = 1.0f, center = Offset(gx, gy))
                        gy += gridStep
                    }
                    gx += gridStep
                }
            }

            // Draw quiet edges first so taken edges paint on top (matching iOS TaskFlowArrows)
            val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = 10.5f * s
                color = colors.ink3.toArgb()
                typeface = Typeface.DEFAULT
            }

            val orderedEdges = layout.edges.sortedBy { if (it.taken > 0) 1 else 0 }
            for (edge in orderedEdges) {
                if (edge.points.size < 2) continue
                val strokeColor = when {
                    edge.taken > 0 && edge.back -> colors.warning
                    edge.taken > 0 -> colors.control
                    edge.back -> colors.ink3.copy(alpha = 0.55f)
                    else -> colors.lineStrong
                }
                val path = Path()
                val first = toScreen(edge.points.first())
                path.moveTo(first.x, first.y)
                for (i in 1 until edge.points.size) {
                    val pt = toScreen(edge.points[i])
                    path.lineTo(pt.x, pt.y)
                }
                drawPath(
                    path = path,
                    color = strokeColor,
                    style = Stroke(
                        width = (if (edge.taken > 0 && !edge.back) 1.8f else 1.3f) * s,
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round,
                        pathEffect = if (edge.back) {
                            PathEffect.dashPathEffect(floatArrayOf(4.5f * s, 3.5f * s))
                        } else {
                            null
                        },
                    ),
                )

                // Join dot where multiple forward arrows converge into a node
                if (edge.join && !edge.back && edge.points.size > 2) {
                    val busPt = toScreen(edge.points[edge.points.size - 2])
                    val tipPt = toScreen(edge.points.last())
                    val dotY = busPt.y + (tipPt.y - busPt.y) * 0.35f
                    drawCircle(
                        color = strokeColor,
                        radius = 3.5f * s,
                        center = Offset(tipPt.x, dotY),
                    )
                }

                // Chevron arrowhead at tip
                val prevPt = toScreen(edge.points[edge.points.size - 2])
                val endPt = toScreen(edge.points.last())
                val angle = atan2((endPt.y - prevPt.y).toDouble(), (endPt.x - prevPt.x).toDouble())
                val headLen = 5.5f * s
                val spread = Math.toRadians(36.0)
                val arrowPath = Path().apply {
                    moveTo(
                        (endPt.x - headLen * cos(angle - spread)).toFloat(),
                        (endPt.y - headLen * sin(angle - spread)).toFloat(),
                    )
                    lineTo(endPt.x, endPt.y)
                    lineTo(
                        (endPt.x - headLen * cos(angle + spread)).toFloat(),
                        (endPt.y - headLen * sin(angle + spread)).toFloat(),
                    )
                }
                drawPath(
                    path = arrowPath,
                    color = strokeColor,
                    style = Stroke(width = 1.6f * s, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )

                if (edge.label.isNotBlank()) {
                    val lp = toScreen(edge.labelPos)
                    drawIntoCanvas { canvas ->
                        labelPaint.color = strokeColor.toArgb()
                        val maxLabelW = FLOW_BACK_LABEL_WIDTH * s
                        val shownLabel = if (edge.back && labelPaint.measureText(edge.label) > maxLabelW) {
                            val avail = (maxLabelW - labelPaint.measureText("…")).coerceAtLeast(1f)
                            val count = labelPaint.breakText(edge.label, true, avail, null).coerceAtLeast(1)
                            edge.label.take(count) + "…"
                        } else {
                            edge.label
                        }
                        canvas.nativeCanvas.drawText(shownLabel, lp.x, lp.y, labelPaint)
                    }
                }
            }

            // Step cards with clean 2-line wrapping on narrow 180dp parallel nodes
            val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = 13f * s
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val metaPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = 11f * s
                typeface = Typeface.DEFAULT
            }

            for (node in layout.nodes) {
                val topLeft = toScreen(Offset(node.x, node.y))
                val cardSize = Size(node.width * s, node.height * s)
                val radius = CornerRadius(14f * s, 14f * s)
                val accent = stepStateColor(node.state, colors)
                val isSelected = node.stepId == selectedStepId

                val bgColor = when (node.state) {
                    StepState.NEEDS_YOU -> colors.attTint
                    StepState.ERROR -> colors.dangerTint
                    else -> colors.card
                }
                drawRoundRect(color = bgColor, topLeft = topLeft, size = cardSize, cornerRadius = radius)
                drawRoundRect(
                    color = if (isSelected) {
                        colors.control
                    } else if (node.state == StepState.RUNNING) {
                        colors.control.copy(alpha = 0.75f)
                    } else if (node.state == StepState.NEEDS_YOU) {
                        colors.att.copy(alpha = 0.75f)
                    } else if (node.state == StepState.ERROR) {
                        colors.dangerStrong.copy(alpha = 0.75f)
                    } else {
                        colors.lineStrong
                    },
                    topLeft = topLeft,
                    size = cardSize,
                    cornerRadius = radius,
                    style = Stroke(width = (if (isSelected || node.state == StepState.RUNNING) 1.8f else 0.9f) * s),
                )

                // Leading status dot
                drawCircle(
                    color = accent,
                    radius = 4.5f * s,
                    center = Offset(topLeft.x + 15f * s, topLeft.y + 22f * s),
                )

                drawIntoCanvas { canvas ->
                    titlePaint.color = colors.ink.toArgb()
                    metaPaint.color = if (node.state == StepState.NOT_REACHED || node.state == StepState.WAITING) {
                        colors.ink3.toArgb()
                    } else {
                        accent.toArgb()
                    }
                    val textMaxW = (node.width - 38f) * s
                    val titleLines = wrapCanvasNodeTitle(node.title, titlePaint, textMaxW)
                    val titleX = topLeft.x + 26f * s
                    if (titleLines.size == 1) {
                        canvas.nativeCanvas.drawText(titleLines[0], titleX, topLeft.y + 26f * s, titlePaint)
                    } else {
                        canvas.nativeCanvas.drawText(titleLines[0], titleX, topLeft.y + 22f * s, titlePaint)
                        canvas.nativeCanvas.drawText(titleLines[1], titleX, topLeft.y + 37f * s, titlePaint)
                    }

                    val meta = buildString {
                        append(stepStateLabel(node.state, node.rounds))
                        if (node.by == StepBy.YOU) append(" · ${YuyuStrings.t("You")}")
                    }
                    val metaY = if (titleLines.size > 1) topLeft.y + 56f * s else topLeft.y + 47f * s
                    val metaShown = if (metaPaint.measureText(meta) <= textMaxW) {
                        meta
                    } else {
                        val c = metaPaint.breakText(meta, true, (textMaxW - metaPaint.measureText("…")).coerceAtLeast(1f), null)
                        meta.take(c.coerceAtLeast(1)) + "…"
                    }
                    canvas.nativeCanvas.drawText(metaShown, titleX, metaY, metaPaint)
                }
            }

            // End circles (Done / Dropped)
            for (end in layout.ends) {
                val center = toScreen(Offset(end.cx, end.cy))
                val r = end.radius * s
                val reached = view.summary.end == end.end
                val endColor = when {
                    end.end == TaskEnd.DONE && reached -> colors.ok
                    end.end == TaskEnd.DONE -> colors.ok.copy(alpha = 0.4f)
                    reached -> colors.ink2
                    else -> colors.faint
                }
                drawCircle(color = colors.card, radius = r, center = center)
                drawCircle(color = endColor, radius = r, center = center, style = Stroke(width = 1.8f * s))
                drawIntoCanvas { canvas ->
                    metaPaint.color = endColor.toArgb()
                    val txt = if (end.end == TaskEnd.DONE) YuyuStrings.t("Done") else YuyuStrings.t("Dropped")
                    val tw = metaPaint.measureText(txt)
                    canvas.nativeCanvas.drawText(txt, center.x - tw / 2f, center.y + r + 14f * s, metaPaint)
                }
            }
        }

        // Bottom controls (hidden while Review Dock is expanded over the Flowchart)
        if (!dockExpanded) {
            Row(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // Bottom-left zoom capsule (Out, In, Fit — matching iOS TaskFlowchart.swift)
                Row(
                    modifier = Modifier
                        .height(38.dp)
                        .clip(CircleShape)
                        .background(colors.card.copy(alpha = 0.94f))
                        .border(0.5.dp, colors.line, CircleShape)
                        .padding(horizontal = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .clickable {
                                scale = (scale * 0.8f).coerceIn(0.35f, 2.2f)
                                viewportInitialized = true
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.ZoomOut, size = 16.dp, tint = colors.ink2)
                    }
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .clickable {
                                scale = (scale * 1.25f).coerceIn(0.35f, 2.2f)
                                viewportInitialized = true
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.ZoomIn, size = 16.dp, tint = colors.ink2)
                    }
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .clickable {
                                val contentPxW = with(density) { layout.width.dp.toPx() }
                                val fitScale = if (viewportSize.width > 0f && contentPxW > 0f) {
                                    min(1.0f, (viewportSize.width * 0.94f) / contentPxW).coerceIn(0.45f, 1.15f)
                                } else {
                                    1f
                                }
                                scale = fitScale
                                panOffset = Offset(
                                    x = (viewportSize.width - contentPxW * fitScale) / 2f,
                                    y = with(density) { 12.dp.toPx() },
                                )
                                viewportInitialized = true
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Fit, size = 16.dp, tint = colors.ink2)
                    }
                }

                // Bottom-right Wait Pill opens the Review Dock over the Flowchart; for a stopped
                // task, show the "Workflow stopped" pill alongside TaskKeptPill so kept worktrees
                // remain reachable. Use a single weighted Box instead of Spacer + weighted child so
                // right-aligned pills can use the full remaining width without premature truncation.
                Box(
                    modifier = Modifier.weight(1f),
                    contentAlignment = Alignment.BottomEnd,
                ) {
                    if (firstNeed != null) {
                        TaskWaitPill(
                            title = taskNeedTitle(firstNeed, view, agents, localeKey),
                            onOpen = {
                                onDockNeedKeyChange(taskNeedKey(firstNeed))
                                onSetDockExpanded(true)
                            },
                        )
                    } else if (view.status == TaskStatus.CANCELLED || !view.keptWorktrees.isNullOrEmpty()) {
                        Column(
                            horizontalAlignment = Alignment.End,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (!view.keptWorktrees.isNullOrEmpty()) {
                                TaskKeptPill(
                                    count = view.keptWorktrees!!.size,
                                    onOpen = onShowKept,
                                )
                            }
                            if (view.status == TaskStatus.CANCELLED) {
                                TaskWaitPill(
                                    title = YuyuStrings.t("Workflow stopped"),
                                    dotColor = colors.warning,
                                    onOpen = onShowKept,
                                )
                            }
                        }
                    }
                }
            }
        }

        // Expanded Review Dock overlay on Flowchart (tapping header folds back into Wait Pill)
        val chartDockPause = remember(view.id) { AnswerPause() }
        if (!dockExpanded || activeNeeds.isEmpty()) {
            chartDockPause.show(null, emptyList())
        }
        if (dockExpanded && activeNeeds.isNotEmpty()) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .imePadding()
                    .navigationBarsPadding()
                    .padding(bottom = 8.dp),
            ) {
                TaskReviewDock(
                    view = view,
                    host = host,
                    agents = agents,
                    localeKey = localeKey,
                    busy = busy,
                    shownKey = dockNeedKey,
                    onShownKeyChange = onDockNeedKeyChange,
                    pause = chartDockPause,
                    onFold = { onSetDockExpanded(false) },
                    onOpenDocument = onOpenDocument,
                    onOpenSession = onOpenSession,
                    onOpenRemoteSession = onOpenRemoteSession,
                    onPickStep = onPickStep,
                    onReviewRound = onReviewRound,
                    onAnswerStep = onAnswerStep,
                    onRetryStep = onRetryStep,
                    canExtendCircuitBreaker = canExtendCircuitBreaker,
                    onExtendCircuitBreaker = onExtendCircuitBreaker,
                )
            }
        }
    }
}

// ============================================================================
// 流程图节点底部详情卡 & 步骤指派 StepPickSheet
// ============================================================================

@Composable
private fun FlowNodeDetailSheet(
    view: TaskView,
    step: WorkflowStep,
    agents: List<AgentStatus>,
    clockOffsetMs: Long,
    nowMs: Double,
    localeKey: String,
    busy: Boolean,
    noteValue: String,
    onNoteChange: (String) -> Unit,
    onPickAgent: () -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenRemoteSession: (hostId: String?, sessionId: String) -> Unit,
    onOpenDocument: (String) -> Unit,
    onRetry: (String) -> Unit,
    onReview: (roundId: String, approve: Boolean, note: String) -> Unit,
    onAnswer: (roundId: String, outcome: String, note: String) -> Unit,
) {
    val colors = Palette.colors
    val stepSummary = view.summary.steps.firstOrNull { it.id == step.id }
    val state = stepSummary?.state ?: StepState.NOT_REACHED
    val rounds = view.rounds.filter { it.stepId == step.id }
    val needs = view.needs.filter { it.stepIdOrNull == step.id }
    val pin = view.pins[step.id]

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 8.dp)
            .navigationBarsPadding(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StepStateGlyph(state = state)
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = view.workflow.stepName(step.id, localeKey),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                Text(
                    text = stepStateLabel(state, rounds.size),
                    style = YuyuType.facts,
                    color = stepStateColor(state, colors),
                )
            }
            if (step.by != StepBy.YOU) {
                YuyuButton(
                    text = pin?.agentId?.let { id -> agents.firstOrNull { it.id == id }?.name ?: id }
                        ?: YuyuStrings.t("Auto"),
                    icon = if (pin == null) YuyuIcon.Auto else YuyuIcon.User,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onPickAgent,
                )
            }
        }

        if (step.prompt.isNotBlank()) {
            Text(
                text = step.prompt,
                style = YuyuType.facts,
                color = colors.ink2,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
            )
        }

        val sheetPause = remember(view.id, step.id) { AnswerPause() }
        val needKeys = needs.map(::taskNeedKey)
        sheetPause.show(
            item = needKeys.firstOrNull()?.let { AnswerableItem(id = it, group = view.id, mayFollowAnswer = false) },
            waiting = needKeys,
        )
        val sheetPauseView = sheetPause.view()
        AnswerPauseScope(sheetPauseView) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .dropsPausedTaps(sheetPause),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                needs.forEach { need ->
                    TaskNeedActionBox(
                        need = need,
                        step = step,
                        stepName = view.workflow.stepName(step.id, localeKey),
                        rounds = rounds,
                        workflow = view.workflow,
                        localeKey = localeKey,
                        busy = busy,
                        noteValue = noteValue,
                        onNoteChange = onNoteChange,
                        onOpenDocument = onOpenDocument,
                        onOpenSession = onOpenSession,
                        onOpenRemoteSession = onOpenRemoteSession,
                        onReview = { roundId, approve -> onReview(roundId, approve, noteValue) },
                        onAnswer = { roundId, outcome -> onAnswer(roundId, outcome, noteValue) },
                        onRetry = { onRetry(noteValue) },
                        onPickWho = onPickAgent,
                    )
                }
            }
        }

        if (rounds.isNotEmpty()) {
            Text(text = YuyuStrings.t("Rounds"), style = YuyuType.section, color = colors.ink3)
            rounds.forEach { r ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .padding(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = YuyuStrings.tf("Round %lld", r.n),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        val meta = listOfNotNull(
                            r.outcome?.let { view.workflow.outcomeName(r.stepId, it, localeKey) },
                            formatRoundDuration(r.startedAt, r.endedAt, clockOffsetMs, nowMs).takeIf { it.isNotEmpty() },
                        ).joinToString(" · ")
                        if (meta.isNotEmpty()) {
                            Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                    if (r.document != null) {
                        YuyuButton(
                            text = YuyuStrings.t("Document"),
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            onClick = { onOpenDocument(r.id) },
                        )
                    }
                    if (!r.sessionId.isNullOrBlank()) {
                        YuyuButton(
                            text = YuyuStrings.t("Session"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            onClick = { onOpenSession(r.sessionId!!) },
                        )
                    }
                }
            }
        }

        if (state == StepState.ERROR && needs.none { it is TaskNeed.Stuck }) {
            YuyuButton(
                text = YuyuStrings.t("Retry step"),
                icon = YuyuIcon.Refresh,
                style = YuyuButtonStyle.Primary,
                enabled = !busy,
                onClick = { onRetry(noteValue) },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        Spacer(Modifier.height(12.dp))
    }
}

/** 步骤指派底部面板：选择 Auto 或指派特定 Agent（含可选模型）。 */
@Composable
private fun StepPickSheet(
    stepName: String,
    currentPin: StepPick?,
    hostUi: HostUiState,
    onSelect: (StepPick?) -> Unit,
) {
    val colors = Palette.colors
    var expandedAgentId by remember { mutableStateOf(currentPin?.agentId) }
    val agents = remember(hostUi.agents) { hostUi.agents.menuAgents() }
    val modelsByAgent = remember(hostUi.agents, hostUi.agentOptions) {
        agents.associate { it.id to hostUi.ownListedModels(it.id) }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 520.dp)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 8.dp)
            .navigationBarsPadding(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = YuyuStrings.t("Pin for this task"),
            style = YuyuType.navTitle,
            color = colors.ink,
        )
        Text(
            text = stepName,
            style = YuyuType.facts,
            color = colors.ink3,
        )

        Spacer(Modifier.height(4.dp))

        // Auto 选项
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(if (currentPin == null) colors.violetTint else colors.subtle)
                .clickable { onSelect(null) }
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Auto, size = 18.dp, tint = colors.violet)
            Column(modifier = Modifier.weight(1f)) {
                Text(text = YuyuStrings.t("Auto"), style = YuyuType.rowTitle, color = colors.ink)
                Text(
                    text = YuyuStrings.t("Let Kettu pick the best agent for this step"),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            if (currentPin == null) {
                YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
            }
        }

        // 各可用 Agent 选项
        agents.forEach { agent ->
            val isPickedAgent = currentPin?.agentId == agent.id
            val modelChoices = modelsByAgent[agent.id].orEmpty()

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (isPickedAgent) colors.controlTint else colors.subtle),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            if (modelChoices.isEmpty()) {
                                onSelect(StepPick(agentId = agent.id))
                            } else {
                                expandedAgentId = if (expandedAgentId == agent.id) null else agent.id
                            }
                        }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    AgentMark(agentId = agent.id, size = 20.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = agent.name, style = YuyuType.rowTitle, color = colors.ink)
                        val detail = currentPin?.takeIf { isPickedAgent }?.let { hostUi.formatModelChoiceLabel(agent.id, it.model) }
                            ?: agent.account?.label
                            ?: agent.version
                        if (!detail.isNullOrBlank()) {
                            Text(text = detail, style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                    if (isPickedAgent) {
                        YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = colors.control)
                    } else if (modelChoices.isNotEmpty()) {
                        YuyuIconView(
                            icon = if (expandedAgentId == agent.id) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 16.dp,
                            tint = colors.ink3,
                        )
                    }
                }

                // 展开选择具体模型或使用该 Agent 默认模型
                if (expandedAgentId == agent.id && modelChoices.isNotEmpty()) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(StepPick(agentId = agent.id, model = null, effort = null)) }
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = YuyuStrings.t("Default model"),
                            style = YuyuType.facts,
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        if (isPickedAgent && currentPin?.model == null) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                        }
                    }
                    modelChoices.take(12).forEach { choice ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onSelect(StepPick(agentId = agent.id, model = choice.value, effort = null)) }
                                .padding(horizontal = 16.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ModelMenuText(choice, Modifier.weight(1f))
                            if (isPickedAgent && currentPin?.model == choice.value) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                            }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(12.dp))
    }
}

// ============================================================================
// 辅助渲染组件与格式化工具
// ============================================================================

@Composable
private fun StepStateGlyph(state: StepState) {
    val colors = Palette.colors
    when (state) {
        StepState.DONE -> YuyuIconView(icon = YuyuIcon.CheckCircle, size = 18.dp, tint = colors.ok)
        StepState.RUNNING -> DotMatrix(size = 16.dp, color = colors.fox)
        StepState.NEEDS_YOU -> Box(
            modifier = Modifier
                .size(16.dp)
                .clip(CircleShape)
                .background(colors.attRing),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(colors.attDot),
            )
        }
        StepState.ERROR -> YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.dangerStrong)
        StepState.WAITING -> YuyuIconView(icon = YuyuIcon.Clock, size = 17.dp, tint = colors.ink3)
        StepState.NOT_REACHED, StepState.UNKNOWN -> YuyuIconView(icon = YuyuIcon.Circle, size = 16.dp, tint = colors.faint)
    }
}

@Composable
private fun TaskStatusTag(status: TaskStatus, end: TaskEnd?) {
    val colors = Palette.colors
    val (label, fg, bg) = when (status) {
        TaskStatus.RUNNING -> Triple(YuyuStrings.t("Running"), colors.fox, colors.attTint)
        TaskStatus.DONE -> Triple(
            if (end == TaskEnd.DROPPED) YuyuStrings.t("Dropped") else YuyuStrings.t("Done"),
            colors.success,
            colors.successTint,
        )
        TaskStatus.DROPPED -> Triple(YuyuStrings.t("Dropped"), colors.ink2, colors.subtle)
        TaskStatus.CANCELLED -> Triple(YuyuStrings.t("Cancelled"), colors.ink2, colors.subtle)
        TaskStatus.UNKNOWN -> Triple(YuyuStrings.t("Task"), colors.info, colors.infoTint)
    }
    YuyuTag(text = label, color = fg, background = bg)
}

@Composable
private fun TaskCenteredState(
    icon: YuyuIcon,
    title: String,
    detail: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(28.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = icon, size = 34.dp, tint = colors.faint)
            SelectionContainer {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(text = title, style = YuyuType.navTitle, color = colors.ink)
                    Text(text = detail, style = YuyuType.facts, color = colors.ink3)
                }
            }
            if (actionLabel != null && onAction != null) {
                Spacer(Modifier.height(6.dp))
                YuyuButton(text = actionLabel, onClick = onAction, compact = true)
            }
        }
    }
}

private fun StepState.toSegmentState(): SegmentStepState = when (this) {
    StepState.DONE -> SegmentStepState.Done
    StepState.RUNNING -> SegmentStepState.Running
    StepState.NEEDS_YOU -> SegmentStepState.Waiting
    StepState.ERROR -> SegmentStepState.Failed
    StepState.WAITING, StepState.NOT_REACHED, StepState.UNKNOWN -> SegmentStepState.Pending
}

private fun stepStateColor(state: StepState, colors: YuyuColors): Color = when (state) {
    StepState.DONE -> colors.ok
    StepState.RUNNING -> colors.fox
    StepState.NEEDS_YOU -> colors.att
    StepState.ERROR -> colors.dangerStrong
    StepState.WAITING -> colors.ink2
    StepState.NOT_REACHED, StepState.UNKNOWN -> colors.faint
}

private fun stepStateLabel(state: StepState, rounds: Int): String {
    val base = when (state) {
        StepState.DONE -> YuyuStrings.t("Done")
        StepState.RUNNING -> YuyuStrings.t("Running")
        StepState.NEEDS_YOU -> YuyuStrings.t("Needs you")
        StepState.ERROR -> YuyuStrings.t("Failed")
        StepState.WAITING -> YuyuStrings.t("Waiting")
        StepState.NOT_REACHED, StepState.UNKNOWN -> YuyuStrings.t("Not reached")
    }
    return if (rounds > 1) "$base · ${YuyuStrings.tf("Round %lld", rounds)}" else base
}

private fun paceLabel(pace: Pace): String = when (pace) {
    Pace.QUICK -> YuyuStrings.t("Quick")
    Pace.BALANCED -> YuyuStrings.t("Balanced")
    Pace.THOROUGH -> YuyuStrings.t("Thorough")
}

private fun stuckReasonText(reason: StuckReason, detail: String?): String {
    val head = when (reason) {
        StuckReason.SEND_BACK_LIMIT -> YuyuStrings.t("Send-back limit reached")
        StuckReason.NO_REPORT -> YuyuStrings.t("The agent finished without reporting an outcome")
        StuckReason.NO_PICK -> YuyuStrings.t("No agent could be chosen for the next step")
        StuckReason.PICKS_REFUSED -> YuyuStrings.t("The chosen agent could not start")
        StuckReason.SESSION_GONE -> YuyuStrings.t("The step's session is gone")
        StuckReason.START_FAILED -> YuyuStrings.t("Could not start the step")
        StuckReason.MERGE_FAILED -> YuyuStrings.t("Could not merge step branches")
        StuckReason.PATHS_OUTSIDE -> YuyuStrings.t("The step changed files outside its allowed paths.")
        StuckReason.UNKNOWN -> YuyuStrings.t("This step is stuck")
    }
    return if (detail.isNullOrBlank()) head else "$head: $detail"
}

private fun blockedReasonText(reason: BlockedReason): String = when (reason) {
    is BlockedReason.Limit -> YuyuStrings.tf("%@ hit its plan limit", reason.agentId)
    is BlockedReason.Unusable -> "${reason.agentId}: ${reason.why}"
    BlockedReason.NoAgent -> YuyuStrings.t("No available agent on this computer")
    BlockedReason.NoPicker -> YuyuStrings.t("No agent available to choose who runs next")
    is BlockedReason.Picking -> YuyuStrings.t("Waiting for agent selection")
    BlockedReason.Unknown -> YuyuStrings.t("This step is blocked")
}

internal fun formatRoundDuration(
    startedAt: Double?,
    endedAt: Double?,
    clockOffsetMs: Long = 0L,
    nowMs: Double = System.currentTimeMillis().toDouble(),
): String {
    if (startedAt == null || startedAt <= 0.0) return ""
    val end = endedAt ?: (nowMs - clockOffsetMs)
    val sec = ((end - startedAt) / 1000.0).toLong().coerceAtLeast(0L)
    val isZh = YuyuStrings.isChinese()
    return when {
        sec < 60L -> if (isZh) "${sec} 秒" else "${sec}s"
        sec < 3600L -> if (isZh) "${sec / 60L} 分 ${sec % 60L} 秒" else "${sec / 60L}m ${sec % 60L}s"
        else -> if (isZh) "${sec / 3600L} 小时 ${(sec % 3600L) / 60L} 分钟" else "${sec / 3600L}h ${(sec % 3600L) / 60L}m"
    }
}

private fun formatShortTime(epochMs: Double): String {
    if (epochMs <= 0.0) return ""
    val locale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
    val fmt = SimpleDateFormat("MM-dd HH:mm", locale)
    return fmt.format(Date(epochMs.toLong()))
}
