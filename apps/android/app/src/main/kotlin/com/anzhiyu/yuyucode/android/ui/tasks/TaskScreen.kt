package com.anzhiyu.yuyucode.android.ui.tasks

import android.net.Uri
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.ui.overview.isCurrentWorkflowAnswer
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.ownListedModels
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ModelMenuText
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesDropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeWithImePadding
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.showsComputerPinPlace
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.composer.ComposerBottomBackdrop
import com.anzhiyu.yuyucode.android.ui.home.cards.listClock
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.session.WorkflowContinueResult
import com.anzhiyu.yuyucode.android.ui.session.executeWorkflowContinue
import com.anzhiyu.yuyucode.android.ui.workbench.rememberChangedFilesCount
import com.anzhiyu.yuyucode.android.ui.workflow.LostSource
import com.anzhiyu.yuyucode.android.ui.workflow.CheckWorkflowNote
import com.anzhiyu.yuyucode.android.ui.workflow.NoteBar
import com.anzhiyu.yuyucode.android.ui.workflow.OutputOpener
import com.anzhiyu.yuyucode.android.ui.workflow.SourceLack
import com.anzhiyu.yuyucode.android.ui.workflow.SourceState
import com.anzhiyu.yuyucode.android.ui.workflow.StepCard
import com.anzhiyu.yuyucode.android.ui.workflow.StepFacts
import com.anzhiyu.yuyucode.android.ui.workflow.StepOpens
import com.anzhiyu.yuyucode.android.ui.workflow.StepOutput
import com.anzhiyu.yuyucode.android.ui.workflow.StepSessionTarget
import com.anzhiyu.yuyucode.android.ui.workflow.StepTap
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowChart
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowHalf
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowLeftovers
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowPage
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowPageAct
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowPageBar
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowPageMenu
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowPageTitle
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowStopDialog
import com.anzhiyu.yuyucode.android.ui.workflow.WorkflowSwitch
import com.anzhiyu.yuyucode.android.ui.workflow.carriedOn
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
import com.anzhiyu.yuyucode.android.ui.workflow.isLost
import com.anzhiyu.yuyucode.android.ui.workflow.lack
import com.anzhiyu.yuyucode.android.ui.workflow.rememberOnline
import com.anzhiyu.yuyucode.android.ui.workflow.rememberReach
import com.anzhiyu.yuyucode.android.ui.workflow.rememberSource
import com.anzhiyu.yuyucode.android.ui.workflow.resumesAt
import com.anzhiyu.yuyucode.android.ui.workflow.session
import com.anzhiyu.yuyucode.android.ui.workflow.shownName
import com.anzhiyu.yuyucode.android.ui.workflow.stepRows
import com.anzhiyu.yuyucode.android.ui.workflow.tellsSession
import com.anzhiyu.yuyucode.android.ui.workflow.workflowLocale
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.client.WorkflowNote
import com.anzhiyu.yuyucode.kit.client.addTaskNote
import com.anzhiyu.yuyucode.kit.client.answerStep
import com.anzhiyu.yuyucode.kit.client.artifactComments
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.deleteTask
import com.anzhiyu.yuyucode.kit.client.extendCircuitBreaker
import com.anzhiyu.yuyucode.kit.client.isMethodUnavailable
import com.anzhiyu.yuyucode.kit.client.pinStep
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.client.allowSendBack
import com.anzhiyu.yuyucode.kit.client.retryStep
import com.anzhiyu.yuyucode.kit.client.reviewRound
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.client.updateTask
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.ArtifactTypeName
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.HostEventMessage
import com.anzhiyu.yuyucode.kit.model.LocalFileLink
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.SendBackCheck
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepLook
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowTaskInterruption
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec
import com.anzhiyu.yuyucode.kit.model.checkSendBack
import com.anzhiyu.yuyucode.kit.model.latestRound
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.phoneStepPick
import com.anzhiyu.yuyucode.kit.model.workflowStep
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** What was answered no longer waits as it was shown, so nothing was sent. */
internal class StaleTaskAnswer(words: String) : IllegalStateException(words)

/**
 * Whether an answer to [need] failed because its step has moved on, found before it was sent or told
 * by the computer turning it down. [reread] brings the page up to date and gives what it shows then.
 */
internal suspend fun taskStepMoved(error: Throwable, need: TaskNeed?, reread: suspend () -> TaskView?): Boolean {
    if (error is StaleTaskAnswer) {
        reread()
        return true
    }
    if (need == null || error !is HostRpcException) return false
    val now = reread() ?: return false
    return activeTaskNeeds(now).none { taskNeedKey(it) == taskNeedKey(need) }
}

// Capture the displayed request before confirmation. A reconnect can reuse both task and round IDs.
internal suspend fun checkTaskAnswer(
    app: AppModel,
    host: HostModel,
    epoch: Long?,
    shown: TaskView?,
    need: TaskNeed?,
) {
    fun current() = epoch != null && host.state.value.onlineEpoch == epoch &&
        app.hostById(host.id) === host && host.isOnline && !app.lock.locked.value
    val stale = YuyuStrings.t("This request is no longer waiting, so your answer wasn't used.")
    check(current()) { stale }
    if (shown == null || !shown.summary.isActiveWorkflowTask || need == null || need !in activeTaskNeeds(shown)) {
        throw StaleTaskAnswer(stale)
    }
    val live = host.client.task(shown.id)
    check(current() && live.id == shown.id) { stale }
    if (!live.summary.isActiveWorkflowTask || need !in activeTaskNeeds(live)) throw StaleTaskAnswer(stale)
    val unchanged = when (need) {
        is TaskNeed.Review, is TaskNeed.Person -> isCurrentWorkflowAnswer(shown, live, need)
        else -> live.workflowHash == shown.workflowHash && live.summary.createdAt == shown.summary.createdAt &&
            live.summary.steps.firstOrNull { it.id == need.stepIdOrNull } ==
            shown.summary.steps.firstOrNull { it.id == need.stepIdOrNull }
    }
    if (!unchanged) throw StaleTaskAnswer(stale)
}

/** The step a note was written for is over. */
private class StepOver : Exception()

/**
 * Sends a step or workflow note from [TaskScreen]. Turns a delivery error into `unsureWords` only
 * once [WorkflowNote.send] recorded an `unsure` send, so a timeout while looking up the step before
 * sending surfaces as an ordinary failure.
 */
internal suspend fun sendTaskScreenNote(
    note: WorkflowNote,
    taskId: String,
    host: HostModel,
    target: StepSessionTarget?,
    hostById: (String) -> HostModel?,
    onSentToExpected: () -> Unit,
    onStepOver: () -> Unit,
    onUnsureError: (String) -> Unit,
): TaskView? {
    var fresh: TaskView? = null
    val targetHostId = target?.hostId?.takeIf { it != host.id }
    val sentMessage = PendingSend.message(listOf(UserContent.Text(note.state.value.text.trim())))
    try {
        val went = note.send(
            clientFor = { id ->
                if (id == null || id == host.id) host.client else hostById(id)?.client
            },
            find = {
                // The step may have ended since the page was drawn; what was written for it goes to no other unasked.
                if (target != null) {
                    fresh = host.client.task(taskId)
                    if (fresh?.let(::tellsSession) != target) throw StepOver()
                    if (targetHostId != null && hostById(targetHostId) == null) {
                        throw IllegalStateException(YuyuStrings.t("Target computer is not paired on this device."))
                    }
                    WorkflowNote.Target(target.sessionId, targetHostId)
                } else {
                    WorkflowNote.Target(taskId)
                }
            },
        ) { client, words, requestId ->
            if (target == null) {
                fresh = client.addTaskNote(taskId, words, requestId)
            } else {
                client.queue(target.sessionId, listOf(UserContent.Text(words)), requestId = requestId)
            }
        }
        val expected = if (target != null) {
            WorkflowNote.Target(target.sessionId, targetHostId)
        } else {
            WorkflowNote.Target(taskId)
        }
        // In the cards, where the step shows what it was told.
        if (went == expected) onSentToExpected()
    } catch (_: StepOver) {
        onStepOver()
    } catch (error: Exception) {
        if (error is CancellationException || !PendingSend.mayHaveArrived(error)) throw error
        val unsure = note.state.value.unsure?.takeIf { it.message == sentMessage } ?: throw error
        onUnsureError((unsure.hostId?.let(hostById) ?: host).unsureWords)
    }
    return fresh
}

/**
 * A workflow's page. Its bar holds the two halves that lead to the conversation it came from and
 * back, and the menu of what it works on and what can be done with it. Under that are its steps, as
 * cards or as a chart. What waits for the user is answered in the dock at the foot, which over the
 * chart folds into a pill; else a line there tells the step at work something, and nothing is there
 * once it ended.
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
    val colors = Palette.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val store = app.taskScreenState
    val state by host.state.collectAsState()
    val settings by app.state.collectAsState()
    val online = rememberOnline(host)
    val reach = rememberReach(host)
    val now = listClock()
    val hostNow = (now - state.clockOffsetMs).toDouble()

    val left = remember(taskRef) { store.stateFor(taskRef) }
    var view by remember(taskRef) { mutableStateOf(left?.cachedView) }
    var gone by remember(taskRef) { mutableStateOf(false) }
    // Deleted from here, so the page closes without first saying that the workflow is gone.
    var deleted by remember(taskRef) { mutableStateOf(false) }
    var failure by remember(taskRef) { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var mode by rememberSaveable(taskRef) { mutableStateOf(store.resolveInitialViewMode(taskRef)) }
    var unfolded by rememberSaveable(taskRef) { mutableStateOf(left?.unfolded) }
    // The left half is open on a conversation that is gone.
    var lost by rememberSaveable(taskRef) { mutableStateOf(false) }
    var restoring by remember { mutableStateOf(false) }
    // The dock is open over the chart, rather than folded into its pill.
    var docked by rememberSaveable(taskRef) { mutableStateOf(false) }
    var met by rememberSaveable(taskRef) { mutableStateOf(false) }
    // The step and round the dock shows, whichever way the steps are shown (see taskNeedKey).
    var dockNeedKey by rememberSaveable(taskRef) { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<String?>(null) }
    var stopping by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var pendingUrl by remember { mutableStateOf<String?>(null) }
    val stopped by host.stoppingWorkflows.collectAsState()
    // One for the whole workflow, so that what is half typed stays when the step moves on.
    val note = remember(host, taskRef) { host.workflowNote(taskRef.taskId) }
    val typed by note.state.collectAsState()
    // The field takes what is typed at once. The note itself changes it only when that has gone.
    var draft by remember(note) { mutableStateOf(note.state.value.text) }
    val scroll = remember(taskRef) { ScrollState(left?.scroll ?: 0) }

    fun show(next: TaskView) {
        if (gone || deleted) return
        view = next
        failure = null
        store.saveView(taskRef, next)
    }

    fun vanish() {
        if (deleted) return
        gone = true
        view = null
        store.removeTask(taskRef)
    }

    suspend fun read() {
        runCatchingActive { host.client.task(taskRef.taskId) }.onSuccess { show(it) }.onFailure { error ->
            when {
                (error as? HostRpcException)?.code == "not_found" -> vanish()
                view == null -> failure = error.message ?: YuyuStrings.t("Something went wrong")
            }
        }
    }

    LaunchedEffect(host.id, taskRef.taskId, online) {
        if (!online) return@LaunchedEffect
        read()
        // Shown, it counts as read.
        if (view?.summary?.unread == true) {
            runCatchingActive {
                show(host.client.updateTask(taskRef.taskId, unread = false))
                host.refreshAll()
            }
        }
    }
    LaunchedEffect(host.id, taskRef.taskId) {
        host.channel.events.collect { raw ->
            when (val message = HostEventMessage.fromJsonOrNull(raw.payload, raw.name)) {
                is HostEventMessage.TaskChanged -> if (message.task.id == taskRef.taskId) read()
                is HostEventMessage.TaskRemoved -> if (message.taskId == taskRef.taskId) vanish()
                else -> Unit
            }
        }
    }
    LaunchedEffect(note, typed.text) { draft = note.state.value.text }
    CheckWorkflowNote(app, host, note)
    val leaving by rememberUpdatedState({ if (!gone && !deleted) store.savePlace(taskRef, scroll.value, unfolded) })
    DisposableEffect(taskRef) { onDispose { leaving() } }
    val dragged by scroll.interactionSource.collectIsDraggedAsState()
    LaunchedEffect(dragged) { if (dragged) focus.clearFocus() }

    suspend fun finish(toast: String?, after: (() -> Unit)?, need: TaskNeed?, request: suspend () -> TaskView?) {
        try {
            runCatchingActive {
                request()?.let { show(it) }
                host.refreshAll()
                if (!toast.isNullOrBlank()) app.showToast(toast)
                after?.invoke()
            }.onFailure { error ->
                if (taskStepMoved(error, need) { read(); view }) app.showToast(YuyuStrings.t("This step has changed"))
                else if (!gone) actionError = error.message ?: YuyuStrings.t("Something went wrong")
            }
        } finally {
            busy = false
        }
    }

    fun perform(
        toast: String? = null, after: (() -> Unit)? = null, need: TaskNeed? = null, request: suspend () -> TaskView?,
    ) {
        if (busy || !host.isOnline) return
        busy = true
        scope.launch { finish(toast, after, need, request) }
    }

    // An answer that lets the workflow go on, which the lock may ask to confirm.
    fun allow(toast: String, need: TaskNeed?, request: suspend () -> TaskView?) {
        if (busy || !host.isOnline) return
        busy = true
        scope.launch {
            val may = try {
                host.answers.verifyAllow(allows = true)
            } catch (error: Throwable) {
                busy = false
                throw error
            }
            if (may) finish(toast, null, need, request) else busy = false
        }
    }

    val displayed = view
    val answerEpoch = state.onlineEpoch

    fun review(round: String, approve: Boolean, note: String, sent: () -> Unit) {
        val need = displayed?.let(::activeTaskNeeds)?.singleOrNull { it is TaskNeed.Review && it.roundId == round }
        val request = suspend {
            checkTaskAnswer(app, host, answerEpoch, displayed, need)
            host.client.reviewRound(taskRef.taskId, round, approve, note.trim().ifEmpty { null }).also { sent() }
        }
        if (approve) allow(YuyuStrings.t("Approved"), need, request)
        else perform(YuyuStrings.t("Sent back"), need = need, request = request)
    }

    fun answer(round: String, outcome: String, note: String, sent: () -> Unit) {
        val need = displayed?.let(::activeTaskNeeds)?.singleOrNull { it is TaskNeed.Person && it.roundId == round }
        allow(YuyuStrings.t("Submitted"), need) {
            checkTaskAnswer(app, host, answerEpoch, displayed, need)
            host.client.answerStep(taskRef.taskId, round, outcome, note.trim().ifEmpty { null }).also { sent() }
        }
    }

    val listed = state.tasks.firstOrNull { it.id == taskRef.taskId }
    val task = view?.summary?.takeUnless { listed != null && listed.updatedAt > it.updatedAt } ?: listed
    val lookup = rememberSource(host, task, view, reach.away)
    if (task == null || gone) {
        Box(Modifier.fillMaxSize().background(colors.desk)) {
            ThemeBackgroundLayer(region = YuyuThemeBackgroundRegion.WINDOW)
            Column(Modifier.fillMaxSize()) {
                WorkflowPageBar(onBack, open = false, onOpen = {}, menu = null, middle = {})
                when {
                    gone -> TaskCenteredState(
                        YuyuIcon.Flowchart, YuyuStrings.t("This workflow is gone"),
                        YuyuStrings.t("It was deleted, or its computer no longer lists it."),
                    )
                    online && failure == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { DotMatrix(size = 20.dp, color = Palette.colors.ink3) }
                    else -> TaskCenteredState(
                        if (online) YuyuIcon.Alert else YuyuIcon.WifiOff, YuyuStrings.t("Couldn’t open this workflow"),
                        failure ?: YuyuStrings.t("Its computer isn't connected. It shows again once it is."),
                        YuyuStrings.t("Try again"),
                    ) { scope.launch { read() } }
                }
            }
        }
        return
    }

    // A workflow of its own has no conversation to go to, on or off line.
    val paired = task.from != null || view?.from != null || view?.hasSourceRecord == false
    val source = if (paired) lookup.state else SourceState.None
    val lack = lookup.state.lack(task, view, state)

    fun openSource(at: SessionSummary) = app.goBetween(app.conversationRoute(host, at), onBack, onNavigate)
    fun openSession(id: String) {
        val origin = source.session?.takeIf { it.id == id }
        if (origin != null) openSource(origin) else onNavigate(AppRoute.Session(SessionRef(host.id, id)))
    }
    fun openStepSession(targetHostId: String?, sessionId: String) {
        val target = targetHostId?.takeIf { it.isNotBlank() } ?: host.id
        if (app.hostById(target) == null) {
            app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
            return
        }
        onNavigate(AppRoute.Session(SessionRef(target, sessionId)))
    }

    fun openRound(id: String) = onNavigate(AppRoute.TaskDocument(taskRef, id))
    fun panel(kind: SessionPanelKind) =
        onNavigate(AppRoute.ProjectPanel(host.id, task.worktreePath ?: task.projectPath, kind))

    fun mend(remedy: SourceLack.Remedy) {
        when (remedy) {
            SourceLack.Remedy.Restore -> source.session?.takeIf { !busy }?.let { at ->
                perform(after = { openSource(at) }) {
                    restoring = true
                    try {
                        host.client.unarchive(state.archivedRoot(at.id))
                    } finally {
                        restoring = false
                    }
                    null
                }
            }
            SourceLack.Remedy.Reconnect -> reach.retry()
            SourceLack.Remedy.Carry, SourceLack.Remedy.Start -> {
                val made = view?.takeIf { remedy == SourceLack.Remedy.Carry }
                onNavigate(
                    AppRoute.NewSession(made?.let { carriedOn(host, it) } ?: NewSessionTarget(host.id, task.projectPath)),
                )
            }
            SourceLack.Remedy.Retry -> lookup.again()
        }
    }

    fun act(what: WorkflowPageAct) {
        menu = false
        when (what) {
            WorkflowPageAct.Files -> panel(SessionPanelKind.Files)
            WorkflowPageAct.Changes -> panel(SessionPanelKind.Changes)
            WorkflowPageAct.Unread ->
                perform(YuyuStrings.t(if (task.unread) "Marked as read" else "Marked as unread")) {
                    host.client.updateTask(task.id, unread = !task.unread)
                }
            WorkflowPageAct.Rename -> renaming = task.title
            WorkflowPageAct.Archive -> {
                if ((listed ?: task).archivedAt == null) {
                    host.archiveTask(task.id, showUndoToast = true)
                } else {
                    host.unarchiveTask(task.id)
                    app.showToast(YuyuStrings.t("Restored"))
                }
            }
            WorkflowPageAct.Stop -> stopping = true
            WorkflowPageAct.Delete -> deleting = true
        }
    }

    val shown = view
    val showComputerPlace = settings.showsComputerPinPlace()
    val pinSpec = buildPinMenuSpec(
        kind = PinTargetKind.TASK, isPinned = (listed ?: task).isPinned, rawScope = (listed ?: task).pinScope,
        showComputerPlace = showComputerPlace, hostSupportsSidebarPins = state.supportsSidebarPins,
    )
    var placesOpen by remember(taskRef) { mutableStateOf(false) }
    fun pin(place: PinPlace?) {
        if (busy || !host.isOnline) return
        PinActionRunner.pinTask(app, host, task.id, place, showComputerPlace, alwaysShowToast = true)
    }

    val canExtendSendBack = WorkflowHostCapabilities.supportsSendBackExtension(
        state.effectiveVersion, state.unsupportedTaskMethods,
    )
    fun extendSendBack(expected: TaskNeed.Stuck, note: String, sent: () -> Unit) {
        if (shown == null || !canExtendSendBack) return
        allow(YuyuStrings.t("Continuing workflow"), expected) {
            fun current() = host.isOnline && app.hostById(taskRef.hostId) === host && !app.lock.locked.value
            val changed = YuyuStrings.t("This step changed. Review it before allowing another round.")
            check(current() && shown.id == taskRef.taskId) { changed }
            val fresh = host.client.task(taskRef.taskId)
            check(current() && fresh.id == taskRef.taskId) { changed }
            val result = shown.checkSendBack(expected, fresh)
            if (result != SendBackCheck.READY) {
                show(fresh)
                error(if (result == SendBackCheck.MOVED) YuyuStrings.t("This round is no longer waiting for a send-back.") else changed)
            }
            try {
                host.client.allowSendBack(shown.id, expected.stepId, note).also { sent() }
            } catch (e: HostRpcException) {
                if (note.isBlank() && e.isMethodUnavailable) {
                    host.markTaskMethodUnsupported(WorkflowHostCapabilities.METHOD_EXTEND_SEND_BACK)
                    throw IllegalStateException(YuyuStrings.t("Kettu on that computer is too old for this."))
                }
                throw e
            }
        }
    }

    val canExtendCircuitBreaker = remember(state.effectiveVersion, state.unsupportedTaskMethods) {
        WorkflowHostCapabilities.supportsExtendCircuitBreaker(
            hostVersion = state.effectiveVersion,
            unsupportedMethods = state.unsupportedTaskMethods,
        )
    }
    val onExtendCircuitBreakerAction: (Int?, Int?, Boolean, String, () -> Unit) -> Unit = { addRounds, addDurationMinutes, unlimited, note, sent ->
        if (shown != null && canExtendCircuitBreaker) {
            val expected = activeTaskNeeds(shown).filterIsInstance<TaskNeed.CircuitBreaker>().singleOrNull()
            allow(YuyuStrings.t("Continuing workflow"), expected) {
                val fresh = host.client.task(shown.id)
                if (app.lock.locked.value || app.hostById(host.id) !== host || !host.isOnline ||
                    answerEpoch == null || host.state.value.onlineEpoch != answerEpoch
                ) error(YuyuStrings.t("This request is no longer waiting, so your answer wasn't used."))
                if (expected == null || fresh.id != shown.id || fresh.summary.updatedAt != shown.summary.updatedAt ||
                    activeTaskNeeds(fresh).none { it is TaskNeed.CircuitBreaker && it.copy(elapsedMs = expected.elapsedMs) == expected }
                ) {
                    show(fresh)
                    error(YuyuStrings.t("Already continued"))
                }
                try {
                    host.client.extendCircuitBreaker(
                        taskId = shown.id,
                        addRounds = addRounds,
                        addDurationMinutes = addDurationMinutes,
                        unlimited = if (unlimited) true else null,
                        note = note.trim().ifEmpty { null },
                    ).also { sent() }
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

    val cut = task.resumesAt(shown, state)
    var resuming by remember(taskRef) { mutableStateOf(false) }
    var continueError by remember(taskRef, task.status) { mutableStateOf<String?>(null) }
    fun resumeRun(interruption: WorkflowTaskInterruption) {
        if (busy || !host.isOnline) return
        busy = true
        resuming = true
        continueError = null
        scope.launch {
            try {
                val result = executeWorkflowContinue(
                    host, interruption, state.effectiveVersion, workflowLocale, state.unsupportedTaskMethods,
                )
                val updated = when (result) {
                    WorkflowContinueResult.Cancelled -> return@launch
                    is WorkflowContinueResult.Failed -> {
                        continueError = result.message
                        return@launch
                    }
                    is WorkflowContinueResult.Updated -> result.view
                    is WorkflowContinueResult.AlreadyContinued -> result.view
                }
                if (updated != null) {
                    show(updated)
                    app.stoppedWorkflowBanners.onTaskChanged(host.id, updated.summary)
                } else read()
                app.showToast(YuyuStrings.t(if (result is WorkflowContinueResult.Updated) "Continuing workflow" else "Already continued"))
            } finally {
                busy = false
                resuming = false
            }
        }
    }
    val chart = mode == TaskViewMode.Flowchart
    val needs = remember(shown, reach.away) { if (shown == null || reach.away) emptyList() else activeTaskNeeds(shown) }
    LaunchedEffect(shown != null, needs.isEmpty()) {
        if (shown == null) return@LaunchedEffect
        // What waits is in front from the start; once put away it stays a pill until tapped.
        if (!met) docked = needs.isNotEmpty() else if (needs.isEmpty()) docked = false
        met = true
    }
    val changed = task.worktreePath?.let { (rememberChangedFilesCount(host, it) ?: 0) > 0 } ?: false
    val rows = task.stepRows(shown, state, reach.away, changed)
    val step = task.workflowStep
    val target = shown?.let(::tellsSession)
    val talks = task.status == TaskStatus.RUNNING && shown != null && online && needs.isEmpty()

    fun write(text: String) {
        draft = text
        note.write(text)
    }

    fun tell() = perform {
        sendTaskScreenNote(
            note = note,
            taskId = task.id,
            host = host,
            target = target,
            hostById = app::hostById,
            onSentToExpected = {
                mode = TaskViewMode.Timeline
                unfolded = step?.id
            },
            onStepOver = { app.showToast(YuyuStrings.t("That step is over, so this was not sent.")) },
            onUnsureError = { actionError = it },
        )
    }

    val haze = rememberYuyuHazeState()
    var foot by remember { mutableIntStateOf(0) }
    val footHeight = with(density) { foot.toDp() }
    // What became of the conversation stands where the conversation would, on its ground.
    val atSource = lost && source.isLost && lack != null
    Box(Modifier.fillMaxSize().background(if (atSource) colors.app else colors.desk)) {
        ThemeBackgroundLayer(
            region = if (atSource) YuyuThemeBackgroundRegion.THREAD else YuyuThemeBackgroundRegion.WINDOW,
            fallbackRegion = YuyuThemeBackgroundRegion.WINDOW,
        )
        Column(Modifier.fillMaxSize()) {
            val away = reach.away
            WorkflowPageBar(
                onBack, open = menu, onOpen = { menu = it },
                menu = {
                    WorkflowPageMenu(
                        listed ?: task, online && !busy, stopping = task.id in stopped, pinSpec = pinSpec,
                        dismiss = { menu = false }, places = { placesOpen = true }, pin = ::pin, act = ::act,
                    )
                },
                places = {
                    if (placesOpen && pinSpec is PinMenuSpec.Places) {
                        PinPlacesDropdownMenu(
                            true, pinSpec, state.name, onDismiss = { placesOpen = false },
                            onPickPlace = ::pin, onUnpin = { pin(null) },
                        )
                    }
                },
            ) {
                if (paired) {
                    WorkflowSwitch(
                        task, source, at = if (lost && source.isLost) WorkflowHalf.Source else WorkflowHalf.Workflow,
                        go = {
                            val at = source.session
                            when {
                                at != null -> openSource(at)
                                source.isLost -> lost = !lost
                                source == SourceState.Unknown -> lookup.again()
                            }
                        },
                        menu = { if (!lost) menu = true },
                        modifier = Modifier.fillMaxWidth(), away = away, leaves = source.session != null,
                    )
                } else {
                    WorkflowPageTitle(task, shown, away) { menu = true }
                }
            }
            if (atSource) {
                LostSource(lack, ::mend, Modifier.weight(1f))
                return@Column
            }
            CompositionLocalProvider(LocalYuyuHazeState provides haze) {
                Box(Modifier.weight(1f).fillMaxWidth().imePadding()) {
                    Column(
                        Modifier.fillMaxSize().yuyuHazeSource(haze).verticalScroll(scroll).padding(top = 10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        WorkflowPage(
                            task, shown, state, source, away, now, lack,
                            mending = when (lack?.remedy) {
                                SourceLack.Remedy.Restore -> restoring
                                SourceLack.Remedy.Reconnect -> reach.trying
                                SourceLack.Remedy.Retry -> lookup.asking
                                else -> false
                            },
                            mend = ::mend,
                            stop = if (task.status == TaskStatus.RUNNING && online) ({ stopping = true }) else null,
                            stopping = task.id in stopped,
                            resume = cut?.takeIf { online }?.let { at -> { resumeRun(at) } },
                            resuming = resuming, resumeFailure = continueError,
                            chart = chart,
                            onChart = if (shown == null && !online) null else {
                                {
                                    mode = if (it) TaskViewMode.Flowchart else TaskViewMode.Timeline
                                    store.setViewMode(taskRef, mode)
                                }
                            },
                        ) {
                            if (chart && shown != null) {
                                WorkflowChart(
                                    shown, rows, source, hostNow,
                                    opens = { row ->
                                        val round = shown.latestRound(row.id)
                                        val review = needs.firstOrNull { it is TaskNeed.Review && it.roundId == round?.id }
                                        val session = round?.sessionId
                                        when {
                                            row.look == StepLook.UNSEEN -> null
                                            // It handed in no document to open, so its review is answered in the dock.
                                            review != null && round?.document == null -> StepOpens(YuyuStrings.t("Opens the answer")) {
                                                dockNeedKey = taskNeedKey(review)
                                                docked = true
                                            }
                                            session != null -> StepOpens(YuyuStrings.t("Opens the step's session")) { openSession(session) }
                                            row.tap == StepTap.Pick -> StepOpens(YuyuStrings.t("Chooses who does it")) { picking = row.id }
                                            else -> null
                                        }
                                    },
                                    openSource = source.session?.let { at -> { openSource(at) } },
                                    modifier = Modifier.padding(horizontal = 12.dp),
                                    answering = if (docked) shownTaskNeed(needs, dockNeedKey)?.stepIdOrNull else null,
                                    covered = footHeight,
                                )
                            } else if (chart && online) {
                                Box(Modifier.fillMaxWidth().heightIn(min = 220.dp), contentAlignment = Alignment.Center) { DotMatrix(size = 20.dp, color = Palette.colors.ink3) }
                            } else {
                                Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    for (row in rows) key(row.id) {
                                        StepCard(
                                            row, unfolded = unfolded == row.id && row.tap == StepTap.Unfold, nowMs = hostNow,
                                            tap = {
                                                if (row.tap == StepTap.Pick) picking = row.id
                                                else unfolded = if (unfolded == row.id) null else row.id
                                            },
                                            open = {
                                                when (it) {
                                                    is StepOutput.Document -> openRound(it.roundId)
                                                    StepOutput.Changes -> panel(SessionPanelKind.Changes)
                                                }
                                            },
                                        ) { if (shown != null) StepFacts(row, shown, host, app::hostById, ::openStepSession) }
                                    }
                                }
                            }
                            if (shown != null) {
                                val opener = OutputOpener(
                                    host, task.projectPath, listOfNotNull(task.worktreePath, task.projectPath), onNavigate,
                                    openUrl = { pendingUrl = it }, toast = { app.showToast(it) },
                                )
                                WorkflowLeftovers(shown, opener) { kept ->
                                    app.worktreeQuestions.askAboutTask(
                                        host = host, task = shown, kept = kept,
                                        updated = { next -> if (next == null) vanish() else show(next) },
                                        done = { said -> said?.let { app.showToast(it) } },
                                    )
                                }
                            }
                        }
                        if (foot > 0) Spacer(Modifier.height(footHeight + 10.dp))
                        else Spacer(Modifier.padding(top = 24.dp).bottomSafeInsetPadding())
                    }
                    if (needs.isNotEmpty() || talks) {
                        DisposableEffect(Unit) { onDispose { foot = 0 } }
                        ComposerBottomBackdrop(
                            Modifier.align(Alignment.BottomCenter).onSizeChanged { foot = it.height },
                            surfaceColor = colors.desk, applyBottomInsets = true,
                        ) {
                            if (shown != null && needs.isNotEmpty() && (docked || !chart)) {
                                TaskReviewDock(
                                    view = shown, host = host, drafts = store, agents = state.agents, localeKey = workflowLocale,
                                    busy = busy || !online, shownKey = dockNeedKey, onShownKeyChange = { dockNeedKey = it },
                                    onFold = if (chart) ({ docked = false }) else null,
                                    onOpenDocument = ::openRound, onOpenSession = ::openSession, onPickStep = { picking = it },
                                    onOpenRemoteSession = ::openStepSession,
                                    canExtendCircuitBreaker = canExtendCircuitBreaker,
                                    onExtendCircuitBreaker = onExtendCircuitBreakerAction,
                                    onReviewRound = ::review, onAnswerStep = ::answer,
                                    onAllowSendBack = if (canExtendSendBack) ::extendSendBack else null,
                                    onRetryStep = { id, note, sent ->
                                        val need = needs.singleOrNull { it.stepIdOrNull == id }
                                        perform(YuyuStrings.t("Retrying step"), need = need) {
                                            checkTaskAnswer(app, host, answerEpoch, shown, need)
                                            host.client.retryStep(task.id, id, note.trim().ifEmpty { null }).also { sent() }
                                        }
                                    },
                                    onStepMoved = { app.showToast(YuyuStrings.t("This step has changed")) },
                                )
                            } else if (shown != null && needs.isNotEmpty()) {
                                TaskWaitPill(
                                    needs.first(),
                                    title = taskNeedTitle(needs.first(), shown, state.agents, workflowLocale),
                                    onOpen = {
                                        dockNeedKey = null
                                        docked = true
                                    },
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                                )
                            } else if (shown != null) {
                                val name = step?.shownName(shown).orEmpty()
                                NoteBar(
                                    text = draft, onText = ::write,
                                    placeholder = if (target == null) YuyuStrings.t("Add to this step and the ones after…")
                                    else YuyuStrings.tf("Add to “%@”…", name),
                                    spoken = if (target == null) YuyuStrings.t("Adding doesn't advance the flow")
                                    else YuyuStrings.tf("Only sent to “%@”, never to the original conversation", name),
                                    ready = !busy && typed.ready, sending = busy || typed.sending,
                                    returnToSend = settings.returnToSend, send = ::tell,
                                    modifier = Modifier.widthIn(max = 720.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    val pickedStep = picking?.let { id -> shown?.workflow?.steps?.firstOrNull { it.id == id } }
    if (shown != null && pickedStep != null) {
        ModalBottomSheet(
            onDismissRequest = { picking = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            StepPickSheet(
                stepName = shown.workflow.stepName(pickedStep.id, workflowLocale),
                currentPin = shown.pins[pickedStep.id],
                hostUi = state,
                onSelect = { pick ->
                    picking = null
                    val workflowPin = host.marketplaceState.state.value.workflowList
                        .firstOrNull { it.id == shown.summary.workflowId }
                        ?.pins
                        ?.get(pickedStep.id)
                    val sent = phoneStepPick(pick, own = shown.pins[pickedStep.id], workflow = workflowPin)
                    perform(YuyuStrings.t(if (sent == null) "Set to Auto" else "Step updated")) {
                        host.client.pinStep(task.id, pickedStep.id, sent)
                    }
                },
            )
        }
    }

    renaming?.let { title ->
        AlertDialog(
            onDismissRequest = { renaming = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                YuyuDialogTextField(
                    value = title, onValueChange = { renaming = it }, placeholder = YuyuStrings.t("Title"), singleLine = true,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val trimmed = title.trim().take(120)
                        renaming = null
                        if (trimmed.isNotEmpty() && trimmed != task.title) {
                            perform(YuyuStrings.t("Renamed")) { host.client.updateTask(task.id, title = trimmed) }
                        }
                    },
                ) { Text(YuyuStrings.t("Rename"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { renaming = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (stopping && online && task.status == TaskStatus.RUNNING && task.id !in stopped) {
        val origin = source.session
        WorkflowStopDialog(
            task, shown,
            onStop = {
                stopping = false
                busy = true
                // Not held up by another request of this page.
                scope.launch { finish(null, origin?.let { { openSource(it) } }, null) { host.stopWorkflow(task.id) } }
            },
            onDismiss = { stopping = false },
            back = origin?.let {
                {
                    stopping = false
                    openSource(it)
                }
            },
        )
    }

    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Delete “%@”?", task.title), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                val branch = task.branch
                Text(
                    if (branch != null) {
                        YuyuStrings.tf("The task and its steps' sessions can't be restored. The branch %@ and its worktree stay.", branch)
                    } else {
                        YuyuStrings.t("The task and its steps' sessions can't be restored. Archive keeps them.")
                    },
                    style = YuyuType.body, color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        deleting = false
                        perform(YuyuStrings.t("Task deleted"), after = onBack) {
                            deleted = true
                            try {
                                host.client.deleteTask(task.id)
                            } catch (error: Throwable) {
                                deleted = false
                                throw error
                            }
                            store.removeTask(taskRef)
                            null
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { deleting = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    actionError?.let { error ->
        AlertDialog(
            onDismissRequest = { actionError = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Something went wrong"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(error, style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(onClick = { actionError = null }) { Text(YuyuStrings.t("OK"), color = colors.control) }
            },
        )
    }

    pendingUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { pendingUrl = null },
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
    val answerEpoch = hostUi.onlineEpoch
    val reviewNeed = currentView?.let(::activeTaskNeeds)?.firstOrNull { it is TaskNeed.Review && it.roundId == roundId }
    val isReviewing = reviewNeed != null

    suspend fun answerFailed(error: Throwable) {
        val moved = taskStepMoved(error, reviewNeed) {
            runCatchingActive { host.client.task(taskRef.taskId) }.fold(
                onSuccess = { now ->
                    loadDocument()
                    now
                },
                onFailure = { failure ->
                    if ((failure as? HostRpcException)?.code == "not_found") {
                        taskView = null
                        errorText = failure.message ?: error.message ?: YuyuStrings.t("Couldn't open this document")
                        null
                    } else {
                        currentView
                    }
                },
            )
        }
        app.showToast(
            if (moved) YuyuStrings.t("This step has changed") else error.message ?: YuyuStrings.t("Something went wrong"),
        )
    }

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
                    DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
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
                                YuyuTag(text = YuyuStrings.tf("%lld open", openThreads.size))
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                            }
                        }
                    }

                    Spacer(Modifier.height(12.dp))
                }

                // Bottom review bar (`TaskReviewBar` in iOS `TaskDocumentScreen.swift`)
                if (reviewNeed != null) {
                    val reviewNeedKey = remember(reviewNeed) { taskNeedKey(reviewNeed) }
                    val reviewDraft = app.taskScreenState.stepDraft(taskRef, reviewNeedKey)
                    val reviewNote = reviewDraft.text
                    val noteVisible = showReviewNote || reviewNote.isNotEmpty()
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
                            if (!noteVisible) {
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

                        if (noteVisible) {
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
                                    onValueChange = {
                                        showReviewNote = true
                                        app.taskScreenState.writeStepDraft(
                                            taskRef,
                                            reviewNeedKey,
                                            app.taskScreenState.stepDraft(taskRef, reviewNeedKey).copy(text = it),
                                        )
                                    },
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
                                    val sending = app.taskScreenState.stepDraft(taskRef, reviewNeedKey)
                                    submitting = true
                                    scope.launch {
                                        runCatching {
                                            checkTaskAnswer(app, host, answerEpoch, currentView, reviewNeed)
                                            host.client.reviewRound(
                                                taskId = taskRef.taskId,
                                                roundId = roundId,
                                                approve = false,
                                                note = sending.text.trim().ifEmpty { null },
                                            )
                                            if (app.lock.locked.value || app.hostById(host.id) !== host ||
                                                host.state.value.onlineEpoch != answerEpoch) return@runCatching
                                            app.taskScreenState.stepDraftSent(taskRef, reviewNeedKey, sending)
                                            host.refreshAll()
                                            app.showToast(YuyuStrings.t("Sent back"))
                                            onBack()
                                        }.onFailure { err -> answerFailed(err) }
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
                                    val sending = app.taskScreenState.stepDraft(taskRef, reviewNeedKey)
                                    submitting = true
                                    scope.launch {
                                        if (!host.answers.verifyAllow(allows = true)) {
                                            submitting = false
                                            return@launch
                                        }
                                        runCatching {
                                            checkTaskAnswer(app, host, answerEpoch, currentView, reviewNeed)
                                            host.client.reviewRound(
                                                taskId = taskRef.taskId,
                                                roundId = roundId,
                                                approve = true,
                                                note = sending.text.trim().ifEmpty { null },
                                            )
                                            if (app.lock.locked.value || app.hostById(host.id) !== host ||
                                                host.state.value.onlineEpoch != answerEpoch) return@runCatching
                                            app.taskScreenState.stepDraftSent(taskRef, reviewNeedKey, sending)
                                            host.refreshAll()
                                            app.showToast(YuyuStrings.t("Approved"))
                                            onBack()
                                        }.onFailure { err -> answerFailed(err) }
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
        val commentTarget = targetSessions.firstOrNull()?.let { first ->
            remember(host, currentDoc.artifactId) {
                app.taskScreenState.commentTarget(host.id, currentDoc.artifactId, first.id)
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
                commentTarget = commentTarget,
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

/**
 * Keeps the current effort when picking another model of the same agent and the target model
 * still offers that effort choice; clears it otherwise or when switching agents.
 */
internal fun keptEffortForStepPick(
    currentPin: StepPick?,
    agentId: String,
    model: String?,
    agentOptions: List<AgentOptions>,
): String? {
    if (currentPin == null || currentPin.agentId != agentId) return null
    val effort = currentPin.effort ?: return null
    val entry = agentOptions.firstOrNull { it.agentId == agentId } ?: return null
    val targetModel = model ?: entry.config
        .firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
        ?.stringValue
    val option = entry.effortOption(targetModel) ?: return null
    return effort.takeIf { option.takes(ConfigValue.Text(it)) }
}

internal fun buildTaskStepPick(
    agentId: String,
    model: String?,
    currentPin: StepPick?,
    agentOptions: List<AgentOptions>,
): StepPick = StepPick(
    agentId = agentId,
    model = model,
    effort = keptEffortForStepPick(currentPin, agentId, model, agentOptions),
)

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
                                onSelect(buildTaskStepPick(agent.id, null, currentPin, hostUi.agentOptions))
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
                            .clickable { onSelect(buildTaskStepPick(agent.id, null, currentPin, hostUi.agentOptions)) }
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
                                .clickable { onSelect(buildTaskStepPick(agent.id, choice.value, currentPin, hostUi.agentOptions)) }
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
