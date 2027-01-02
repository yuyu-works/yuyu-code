package com.anzhiyu.yuyucode.android.ui.overview

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.answerDeclines
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.approvalSubject
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.botWorkReplyRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.canOpenBotOnHost
import com.anzhiyu.yuyucode.android.app.isUnpairedTaskQuestionReply
import com.anzhiyu.yuyucode.android.app.permissionOptionId
import com.anzhiyu.yuyucode.android.app.work
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotDiscardDialog
import com.anzhiyu.yuyucode.android.ui.bots.BotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.findBotWorkRequest
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkMainAnswerSession
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.LocalThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.ProvideThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.artifactIconContent
import com.anzhiyu.yuyucode.android.ui.common.LocalAnswerPause
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.entersByItself
import com.anzhiyu.yuyucode.android.ui.common.rememberImeVisibleState
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.android.ui.requests.AskedAccessRows
import com.anzhiyu.yuyucode.android.ui.requests.ReloadableRequestInteractiveBody
import com.anzhiyu.yuyucode.android.ui.requests.LocalRequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.PermissionDiffsSection
import com.anzhiyu.yuyucode.android.ui.requests.PermissionRequestDetails
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.cardContent
import com.anzhiyu.yuyucode.android.ui.requests.cardVersion
import com.anzhiyu.yuyucode.android.ui.requests.formatCompactRelativeMs
import com.anzhiyu.yuyucode.android.ui.requests.localizedPermissionOptionLabel
import com.anzhiyu.yuyucode.android.ui.requests.rememberCardScrollState
import com.anzhiyu.yuyucode.android.ui.session.rememberLinkedText
import com.anzhiyu.yuyucode.android.ui.tasks.checkTaskAnswer
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
import com.anzhiyu.yuyucode.kit.client.retryStep
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxApprovalAction
import com.anzhiyu.yuyucode.kit.model.AgentInboxApprovalSubmission
import com.anzhiyu.yuyucode.kit.model.AgentInboxHandOffSubmission
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.AgentInboxArtifact
import com.anzhiyu.yuyucode.kit.model.AgentInboxFact
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxOption
import com.anzhiyu.yuyucode.kit.model.AgentInboxPrimaryAction
import com.anzhiyu.yuyucode.kit.model.AgentInboxPrimaryNudge
import com.anzhiyu.yuyucode.kit.model.AgentInboxSentFeedback
import com.anzhiyu.yuyucode.kit.model.AgentInboxViewMode
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.DecisionOption
import com.anzhiyu.yuyucode.kit.model.DecisionOptionPreview
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.parseThreadRefLink
import com.anzhiyu.yuyucode.kit.model.agentInboxViewModeOf
import com.anzhiyu.yuyucode.kit.model.isSafeAgentInboxUrl
import com.anzhiyu.yuyucode.kit.model.resolveAgentInboxPrimary
import com.anzhiyu.yuyucode.kit.model.resolveAgentInboxSentFeedback
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import com.anzhiyu.yuyucode.android.ui.requests.DecisionPreviewView
import com.anzhiyu.yuyucode.android.ui.requests.AllowStep
import com.anzhiyu.yuyucode.android.ui.requests.allowStep

internal fun selectPlanPermissionOption(
    options: List<PendingPermission.Option>,
    allows: Boolean,
): PendingPermission.Option? {
    return if (allows) {
        options.firstOrNull { it.kind.allows && it.preferred == true }
            ?: options.firstOrNull { it.kind.allows }
    } else {
        options.firstOrNull { !it.kind.allows && it.note == true }
            ?: options.firstOrNull { !it.kind.allows }
    }
}

internal fun overviewPermissionAnswerPayload(
    payload: Map<String, Any?>,
    option: PendingPermission.Option?,
    note: String?,
): Map<String, Any?> = buildMap {
    putAll(payload - "note")
    if (option?.note == true) {
        note?.trim()?.takeIf { it.isNotEmpty() }?.let { put("note", it) }
    }
}

internal fun planPermissionAnswerPayload(
    option: PendingPermission.Option?,
    note: String?,
): Map<String, Any?> = overviewPermissionAnswerPayload(
    payload = option?.let { mapOf("optionId" to it.id) } ?: emptyMap(),
    option = option,
    note = note,
)

internal typealias OverviewStageToast = (String, String?, (suspend () -> Unit)?) -> Unit

/** Check the original approval and its evidence independently of streaming progress. */
internal fun matchesInboxRequest(reviewed: ThreadRequest, current: List<ThreadRequest>): Boolean {
    val live = current.singleOrNull { it.answerKey == reviewed.answerKey } ?: return false
    return (reviewed.approvalSubject() ?: reviewed) == (live.approvalSubject() ?: live)
}

private suspend fun OverviewReviewItem.Blocking.awaitCurrent(app: AppModel): Boolean {
    val sid = entry.sessionId ?: return false
    val epoch = hostState.connectionEpoch
    if (app.requests.waitUntilCurrent(host, sid, epoch)) return true
    if (!app.lock.locked.value && app.hostById(host.id) === host && host.state.value.onlineEpoch == epoch) {
        app.requests.rereadSession(host, sid)
    }
    return false
}

private fun OverviewReviewItem.Blocking.stillWaiting(app: AppModel, viaOfflineWork: Boolean = false): Boolean {
    val sid = entry.sessionId ?: return false
    val request = entry.request ?: return false
    val current = host.state.value
    if (app.lock.locked.value || app.state.value.hosts.none { it === host } ||
        current.connectionEpoch != hostState.connectionEpoch ||
        ((!viaOfflineWork || host.isOnline) && !app.requests.isCurrent(host, sid, hostState.connectionEpoch))
    ) return false
    // A legacy fallback runs after the original optimistic hide. Consult the raw requests.
    return matchesInboxRequest(
        request,
        app.requests.state.value.waitingRequestsFor(host.id, sid, botRequests = current.botRequests),
    )
}

/** The inbox detail shares one set of answer and undo controls on phones and in split view. */
@Composable
internal fun OverviewDecisionStage(
    app: AppModel,
    item: OverviewReviewItem,
    currentIndex: Int,
    totalCount: Int,
    embeddedInSplit: Boolean,
    allHostStates: Map<String, HostUiState>,
    outputsByHost: Map<String, Map<String, SessionOutputs>>,
    answersByHost: Map<String, Map<String, SessionAnswers>>,
    requestSnapshot: RequestStore.Snapshot,
    nowMs: Long,
    onBack: () -> Unit,
    onStep: (delta: Int) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onShowToast: OverviewStageToast,
    thread: InboxSenderThread?,
    onSelectMessage: (String) -> Unit,
    tracker: InboxDetailReadTracker,
    onShowNoteFailure: OverviewStageToast? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val itemActive = remember(item.key) { AtomicBoolean(true) }
    DisposableEffect(item.key) {
        itemActive.set(true)
        onDispose { itemActive.set(false) }
    }

    if (!embeddedInSplit) {
        BackHandler(onBack = onBack)
    }

    // The visible sender page owns read state, including explicit Mark unread.
    val itemOnline = (item as? OverviewReviewItem.Blocking)
        ?.let { allHostStates[it.host.id]?.linkVisual == HostLinkVisual.Online }
    LaunchedEffect(item.key, itemOnline) {
        if (item is OverviewReviewItem.Blocking && item.entry.request is ThreadRequest.Permission) {
            val sid = item.entry.sessionId
            if (sid != null) {
                app.requests.ensureLastAgentText(item.host, sid, item.entry.askedAt)
            }
        }
    }

    var contextSheetTab by remember(item.key) { mutableStateOf<OverviewContextTab?>(null) }
    var contextSheetArtifactId by remember(item.key) { mutableStateOf<String?>(null) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val message = (item as? OverviewReviewItem.InboxMessage)?.item
    val draft = app.agentInbox.draft(item.host.id, message?.id ?: item.key, blocking = message == null)
    fun updateBlockingNote(text: String) {
        app.agentInbox.editDraft(item.host.id, item.key, blocking = true) { it.copy(text = text) }
    }
    fun consumeBlockingNote() {
        app.agentInbox.consumeBlockingNote(item.host.id, item.key, draft)
    }
    val selectedOptionId = draft.selectedOptionId?.takeIf { id -> message?.options?.any { it.id == id } == true }
        ?: message?.takeIf { it.kind == AgentInboxKind.DEFAULT_CHOSEN }?.options?.firstOrNull { it.recommended == true }?.id
    var busy by remember(item.key) { mutableStateOf(false) }
    var inlineError by remember(item.key) { mutableStateOf<String?>(null) }

    val botHomeSnapshots = rememberBotHomeHostSnapshots(allHostStates)
    val row = remember(item, allHostStates, requestSnapshot, answersByHost, botHomeSnapshots) {
        buildReviewRowPresentation(
            item = item,
            allHostStates = allHostStates,
            snapshot = requestSnapshot,
            answersByHost = answersByHost,
            showHost = allHostStates.size > 1,
            botHomeSnapshots = botHomeSnapshots,
        )
    }

    // Resolve session/task/outputs/artifacts context for Context Chips & ModalBottomSheet.
    val sessionId: String? = when (item) {
        is OverviewReviewItem.Blocking -> item.entry.sessionId
        is OverviewReviewItem.BotWorktreeDelivery -> item.request.sessionId
        is OverviewReviewItem.InboxMessage -> item.item.sessionId.takeIf { it.isNotBlank() }
    }
    val taskId: String? = when (item) {
        is OverviewReviewItem.Blocking -> (item.entry.needItem.kind as? NeedItem.Kind.Task)?.task?.id
            ?: (item.entry.needItem.kind as? NeedItem.Kind.Session)?.summary?.task?.taskId
        is OverviewReviewItem.BotWorktreeDelivery -> null
        is OverviewReviewItem.InboxMessage -> item.item.taskId
    }
    val projectPath: String = when (item) {
        is OverviewReviewItem.Blocking -> item.entry.needItem.folder.orEmpty()
        is OverviewReviewItem.BotWorktreeDelivery -> item.request.projectPath
        is OverviewReviewItem.InboxMessage -> item.item.projectPath.orEmpty()
    }
    val deliveryHost = if (item is OverviewReviewItem.BotWorktreeDelivery) {
        resolveDeliverySessionHost(item, allHostStates, app::hostById)
    } else {
        null
    }
    val contextHost: HostModel? = if (deliveryHost != null) deliveryHost.host else item.host
    val contextHostState: HostUiState? = if (deliveryHost != null) deliveryHost.hostState else item.hostState
    val extraContextOutputs = if (contextHost != null && contextHost.id !in outputsByHost) {
        contextHost.sessionOutputs.collectAsState().value
    } else {
        null
    }
    val sessionOutputs: SessionOutputs? = sessionId?.let { sid ->
        contextHost?.let { target -> (outputsByHost[target.id] ?: extraContextOutputs)?.get(sid) }
    }
    val cachedTaskView: TaskView? = taskId?.let { requestSnapshot.taskViewFor(item.host.id, it) }

    val contextArtifacts: List<AgentInboxArtifact> = remember(item, sessionOutputs, cachedTaskView) {
        val map = LinkedHashMap<String, AgentInboxArtifact>()
        if (item is OverviewReviewItem.InboxMessage) {
            item.item.artifacts?.forEach { map[it.id] = it }
        }
        cachedTaskView?.rounds?.forEach { round ->
            round.document?.let { doc ->
                map.putIfAbsent(doc.artifactId, AgentInboxArtifact(id = doc.artifactId, title = doc.title))
            }
        }
        sessionOutputs?.artifacts?.forEach { art ->
            map.putIfAbsent(art.id, AgentInboxArtifact(id = art.id, title = art.title))
        }
        map.values.toList()
    }
    val deliveryInfo = (item as? OverviewReviewItem.BotWorktreeDelivery)?.request?.delivery
    val blockingDiffs = ((item as? OverviewReviewItem.Blocking)?.entry?.request as? ThreadRequest.Permission)
        ?.tool?.content?.filterIsInstance<ToolContent.Diff>().orEmpty()
    val diffFileCount = when {
        blockingDiffs.isNotEmpty() -> blockingDiffs.size
        deliveryInfo != null && (deliveryInfo.files ?: 0) > 0 -> deliveryInfo.files ?: 0
        else -> 0
    }
    val diffAdded = when {
        blockingDiffs.isNotEmpty() -> blockingDiffs.sumOf { it.computeLineDiff(context = 2).insertions }
        deliveryInfo != null -> deliveryInfo.added ?: 0
        else -> 0
    }
    val diffRemoved = when {
        blockingDiffs.isNotEmpty() -> blockingDiffs.sumOf { it.computeLineDiff(context = 2).deletions }
        deliveryInfo != null -> deliveryInfo.removed ?: 0
        else -> 0
    }
    val hasThread = sessionId != null || taskId != null

    val contextSubject: OverviewContextSubject? = remember(
        item, contextHost, contextHostState, sessionId, taskId, projectPath, contextArtifacts, deliveryInfo,
    ) {
        val targetHost = contextHost ?: return@remember null
        val targetState = contextHostState ?: return@remember null
        OverviewContextSubject(
            host = targetHost,
            hostState = targetState,
            sessionId = sessionId,
            taskId = taskId,
            projectPath = projectPath,
            extraArtifacts = contextArtifacts,
            delivery = deliveryInfo,
            focusEntryId = (item as? OverviewReviewItem.Blocking)?.entry?.request?.id,
        )
    }

    val langVersion = LocalLanguageVersion.current
    val openSourceLabelAndAction: Pair<String, () -> Unit>? = remember(
        item, allHostStates, requestSnapshot, langVersion, deliveryHost,
    ) {
        when (item) {
            is OverviewReviewItem.Blocking -> {
                val taskKind = item.entry.needItem.kind as? NeedItem.Kind.Task
                val taskView = taskKind?.let { requestSnapshot.taskViewFor(item.host.id, it.task.id) }
                if (item.entry.needItem.isUnpairedTaskQuestionReply(allHostStates, taskView)) {
                    YuyuStrings.t("Open session to reply") to {
                        app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
                    }
                } else {
                    val route = item.entry.needItem.openRoute(allHostStates, taskView)
                    val label = when (item.entry.needItem.kind) {
                        is NeedItem.Kind.Task -> {
                            val isQuestionReply = route is AppRoute.Session
                            if (isQuestionReply) YuyuStrings.t("Open session to reply") else YuyuStrings.t("Open task")
                        }
                        is NeedItem.Kind.BotMain -> YuyuStrings.t("Open Bot")
                        else -> if (item.entry.needItem.bot(allHostStates)?.let { allHostStates[it.hostId].canOpenBotOnHost(it.botId) } == true) {
                            YuyuStrings.t("Open Bot")
                        } else {
                            YuyuStrings.t("Open session")
                        }
                    }
                    label to { onNavigate(route) }
                }
            }
            is OverviewReviewItem.BotWorktreeDelivery -> {
                val (label, action) = resolveDeliverySourceAction(item, allHostStates, app::hostById)
                label to {
                    when (action) {
                        is OverviewSourceAction.Navigate -> onNavigate(action.route)
                        OverviewSourceAction.UnpairedTarget ->
                            app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
                        OverviewSourceAction.None -> Unit
                    }
                }
            }
            is OverviewReviewItem.InboxMessage -> {
                resolveInboxMessageSourceAction(item) { host, session ->
                    app.conversationRoute(host, session)
                }?.let { (label, action) ->
                    label to {
                        when (action) {
                            is OverviewSourceAction.Navigate -> onNavigate(action.route)
                            OverviewSourceAction.UnpairedTarget ->
                                app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
                            OverviewSourceAction.None -> Unit
                        }
                    }
                }
            }
        }
    }

    fun showFailedDecisionNote(
        client: HostClient,
        sid: String,
        note: String,
        allows: Boolean,
        initial: OverviewDecisionNoteDeliveryResult,
        failureMessage: String,
        successMessage: String,
        undoLabel: String?,
        onUndo: (suspend () -> Unit)?,
    ) {
        val showFailure = onShowNoteFailure ?: onShowToast
        var pendingItemId = initial.pendingItemId
        var pendingRequestId = initial.pendingRequestId
        lateinit var retry: suspend () -> Unit
        retry = {
            val result = deliverOverviewDecisionNote(
                client = client,
                sessionId = sid,
                note = note,
                allows = allows,
                pendingItemId = pendingItemId,
                pendingRequestId = pendingRequestId,
            )
            pendingItemId = result.pendingItemId
            pendingRequestId = result.pendingRequestId
            if (result.delivered) {
                consumeBlockingNote()
                onShowToast(successMessage, undoLabel, onUndo)
            } else {
                showFailure(failureMessage, YuyuStrings.t("Send note"), retry)
            }
        }
        showFailure(failureMessage, YuyuStrings.t("Send note"), retry)
    }

    val connected = item.hostState.linkVisual == HostLinkVisual.Online

    fun openLink(url: String) {
        contextSheetTab = null
        app.openOverviewLink(url, contextHost?.id ?: item.host.id) { pendingExternalUrl = it }
    }

    val writing by rememberImeVisibleState()
    val scroll = rememberCardScrollState(
        version = when (item) {
            is OverviewReviewItem.Blocking -> item.entry.cardVersion(requestSnapshot)
            is OverviewReviewItem.BotWorktreeDelivery -> item.request.delivery?.cardContent()
            is OverviewReviewItem.InboxMessage -> item.item.cardContent()
        },
        writing = writing,
    )

    val folds = remember(item.key) { RequestFolds() }
    ProvideThreadRefs(app = app, host = item.host, onNavigate = onNavigate) {
    RequestFoldsScope(folds) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.app)
            .imePadding(),
    ) {
        // Stage top bar with progress counter, ↑/↓ continuous step buttons, and Open session link
        StageTopBar(
            embeddedInSplit = embeddedInSplit,
            currentIndex = currentIndex,
            totalCount = totalCount,
            openSourceLabel = openSourceLabelAndAction?.first,
            onBack = onBack,
            onPrev = { onStep(-1) },
            onNext = { onStep(1) },
            onOpenSource = openSourceLabelAndAction?.second,
        )

        // Single flat scrollable reading surface
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .dropsPausedTaps()
                .verticalScroll(scroll)
                .padding(horizontal = 18.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Unified Header
            StageItemHeader(
                item = item,
                row = row,
                onOpenLink = ::openLink,
                allHostStates = allHostStates,
                botHomeSnapshots = botHomeSnapshots,
                nowMs = nowMs,
            )

            // Type-specific single-layer content
            when (item) {
                is OverviewReviewItem.Blocking -> BlockingStageBody(
                    app = app,
                    item = item,
                    allHostStates = allHostStates,
                    answersByHost = answersByHost,
                    requestSnapshot = requestSnapshot,
                    connected = connected,
                    itemActive = itemActive,
                    isBusy = { busy },
                    onBusyChange = { busy = it },
                    onError = { inlineError = it },
                    onOpenSource = openSourceLabelAndAction?.second ?: {},
                    onOpenLink = ::openLink,
                    onNavigate = onNavigate,
                    onResolved = { label, undoSid ->
                        val targetHost = item.host
                        val targetActive = itemActive
                        val shouldAutoBack = !embeddedInSplit && totalCount <= 1
                        if (shouldAutoBack && targetActive.get()) onBack()
                        val onUndo: (suspend () -> Unit)? = undoSid?.let { sid ->
                            {
                                sendOverviewUndoHoldOff(
                                    host = targetHost,
                                    sessionId = sid,
                                    onShowFeedback = { msg -> onShowToast(msg, null, null) },
                                )
                            }
                        }
                        onShowToast(
                            label,
                            if (onUndo != null) YuyuStrings.t("Undo") else null,
                            onUndo,
                        )
                    },
                )
                is OverviewReviewItem.BotWorktreeDelivery -> BotWorktreeDeliveryStageBody(
                    item = item,
                )
                is OverviewReviewItem.InboxMessage -> AgentInboxStageBody(
                    host = item.host,
                    item = item.item.copy(
                        facts = null,
                        link = item.item.link?.takeUnless { isSafeAgentInboxUrl(it.url) },
                        suggestions = item.item.suggestions.takeIf { item.item.status == AgentInboxStatus.OPEN },
                    ),
                    selectedOptionId = selectedOptionId,
                    onPickOption = { id ->
                        app.agentInbox.editDraft(item.host.id, item.item.id) { it.copy(selectedOptionId = id) }
                    },
                    onPickSuggestion = { text ->
                        app.agentInbox.editDraft(item.host.id, item.item.id) {
                            it.copy(suggestion = if (it.suggestion == text) null else text)
                        }
                    },
                    onOpenLink = ::openLink,
                )
            }

            if (item is OverviewReviewItem.InboxMessage && thread != null) {
                InboxDetailPage(
                    app, item, thread, tracker, onSelectMessage, ::openLink,
                    openSourceLabelAndAction?.second, onShowToast, nowMs,
                )
            }

            if (!inlineError.isNullOrBlank()) {
                HostBanner(text = inlineError!!)
            }

            // Context chips row (Changes diff / Artifacts / Recent thread)
            if (contextSubject != null) {
                ReviewContextChipsRow(
                    diffFileCount = diffFileCount,
                    diffAdded = diffAdded,
                    diffRemoved = diffRemoved,
                    artifacts = contextArtifacts,
                    hasThread = hasThread,
                    onOpenDiff = { contextSheetTab = OverviewContextTab.Diff },
                    onOpenArtifact = { artId ->
                        contextSheetArtifactId = artId
                        contextSheetTab = OverviewContextTab.Artifact
                    },
                    onOpenThread = { contextSheetTab = OverviewContextTab.Thread },
                )
            }

            Spacer(Modifier.height(8.dp))
        }

        // Sticky unified bottom action dock
        when (item) {
            is OverviewReviewItem.Blocking -> {
                val req = item.entry.request
                when (req) {
                    is ThreadRequest.Permission -> PermissionStickyDock(
                        request = req,
                        onOpenSession = openSourceLabelAndAction?.second ?: {},
                        connected = connected,
                        busy = busy,
                        note = draft.text,
                        onNoteChange = ::updateBlockingNote,
                        onLater = {
                            app.agentInbox.deferBlocking(item.key)
                            onShowToast(YuyuStrings.t("Moved to the end of the list"), null, null)
                            if (totalCount > 1) onStep(1) else if (!embeddedInSplit) onBack()
                        },
                        onAnswerPermission = { decision, payload, answerLabel, declined ->
                            if (folds.interceptAllow(!declined)) return@PermissionStickyDock
                            val sid = item.entry.sessionId ?: return@PermissionStickyDock
                            val targetHost = item.host
                            val targetActive = itemActive
                            val noteText = draft.text.trim().takeIf { it.isNotEmpty() }
                            val shouldAutoBack = !embeddedInSplit && totalCount <= 1
                            val optionId = permissionOptionId(req.permission.options, decision, payload)
                            val selectedOption = req.permission.options.firstOrNull { it.id == optionId }
                            val noteInAnswer = noteText != null && selectedOption?.note == true
                            val fullPayload = overviewPermissionAnswerPayload(payload, selectedOption, noteText)
                            val declining = answerDeclines(req, decision, fullPayload)
                            targetHost.answers.answer(
                                sessionId = sid,
                                request = req,
                                awaitCurrent = if (declining) null else ({ item.awaitCurrent(app) }),
                                beforeSend = if (declining) null else ({ item.stillWaiting(app) }),
                                decision = decision,
                                payload = fullPayload,
                                onAnsweredSuspend = {
                                    app.requests.invalidateSession(targetHost.id, sid)
                                    targetHost.scheduleRefresh()
                                    val onUndo: (suspend () -> Unit)? = if (!declined) {
                                        {
                                            sendOverviewUndoHoldOff(
                                                host = targetHost,
                                                sessionId = sid,
                                                onShowFeedback = { msg -> onShowToast(msg, null, null) },
                                            )
                                        }
                                    } else {
                                        null
                                    }
                                    val noteResult = if (!noteInAnswer) noteText?.let { note ->
                                        deliverOverviewDecisionNote(
                                            client = targetHost.client,
                                            sessionId = sid,
                                            note = note,
                                            allows = selectedOption?.kind?.allows ?: !declined,
                                        )
                                    } else {
                                        null
                                    }
                                    if (noteResult != null && !noteResult.delivered) {
                                        val failureMessage = YuyuStrings.t(
                                            if (declined) "Denied, but the note wasn't sent"
                                            else "Allowed, but the note wasn't sent",
                                        )
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        showFailedDecisionNote(
                                            client = targetHost.client,
                                            sid = sid,
                                            note = noteText.orEmpty(),
                                            allows = selectedOption?.kind?.allows ?: !declined,
                                            initial = noteResult,
                                            failureMessage = failureMessage,
                                            successMessage = answerLabel,
                                            undoLabel = if (onUndo != null) YuyuStrings.t("Undo") else null,
                                            onUndo = onUndo,
                                        )
                                    } else {
                                        consumeBlockingNote()
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        onShowToast(
                                            answerLabel,
                                            if (onUndo != null) YuyuStrings.t("Undo") else null,
                                            onUndo,
                                        )
                                    }
                                },
                            )
                        },
                    )
                    is ThreadRequest.PlanApproval -> PlanApprovalStickyDock(
                        connected = connected,
                        busy = busy,
                        note = draft.text,
                        onNoteChange = ::updateBlockingNote,
                        onLater = {
                            app.agentInbox.deferBlocking(item.key)
                            onShowToast(YuyuStrings.t("Moved to the end of the list"), null, null)
                            if (totalCount > 1) onStep(1) else if (!embeddedInSplit) onBack()
                        },
                        onApprove = {
                            val sid = item.entry.sessionId ?: return@PlanApprovalStickyDock
                            val targetHost = item.host
                            val targetActive = itemActive
                            val shouldAutoBack = !embeddedInSplit && totalCount <= 1
                            val noteText = draft.text.trim().takeIf { it.isNotEmpty() }
                            val selectedOption = selectPlanPermissionOption(req.permission.options, allows = true)
                            val decision = selectedOption?.kind?.rawValue ?: "allow_once"
                            val payload = planPermissionAnswerPayload(selectedOption, noteText)
                            val noteInAnswer = noteText != null && selectedOption?.note == true
                            targetHost.answers.answer(
                                sessionId = sid,
                                request = req,
                                awaitCurrent = { item.awaitCurrent(app) },
                                beforeSend = { item.stillWaiting(app) },
                                decision = decision,
                                payload = payload,
                                onAnsweredSuspend = {
                                    app.requests.invalidateSession(targetHost.id, sid)
                                    targetHost.scheduleRefresh()
                                    val label = YuyuStrings.t("Approve plan")
                                    val onUndo: suspend () -> Unit = {
                                        sendOverviewUndoHoldOff(
                                            host = targetHost,
                                            sessionId = sid,
                                            onShowFeedback = { msg -> onShowToast(msg, null, null) },
                                        )
                                    }
                                    val noteResult = if (!noteInAnswer) noteText?.let { note ->
                                        deliverOverviewDecisionNote(
                                            client = targetHost.client,
                                            sessionId = sid,
                                            note = note,
                                            allows = selectedOption?.kind?.allows ?: true,
                                        )
                                    } else {
                                        null
                                    }
                                    if (noteResult != null && !noteResult.delivered) {
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        showFailedDecisionNote(
                                            client = targetHost.client,
                                            sid = sid,
                                            note = noteText.orEmpty(),
                                            allows = selectedOption?.kind?.allows ?: true,
                                            initial = noteResult,
                                            failureMessage = YuyuStrings.t("Plan approved, but the note wasn't sent"),
                                            successMessage = label,
                                            undoLabel = YuyuStrings.t("Undo"),
                                            onUndo = onUndo,
                                        )
                                    } else {
                                        consumeBlockingNote()
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        onShowToast(label, YuyuStrings.t("Undo"), onUndo)
                                    }
                                },
                            )
                        },
                        onRequestChanges = {
                            val sid = item.entry.sessionId ?: return@PlanApprovalStickyDock
                            val targetHost = item.host
                            val targetActive = itemActive
                            val shouldAutoBack = !embeddedInSplit && totalCount <= 1
                            val noteText = draft.text.trim().takeIf { it.isNotEmpty() }
                            val selectedOption = selectPlanPermissionOption(req.permission.options, allows = false)
                            val decision = selectedOption?.kind?.rawValue ?: "reject_once"
                            val payload = planPermissionAnswerPayload(selectedOption, noteText)
                            val noteInAnswer = noteText != null && selectedOption?.note == true
                            val declining = answerDeclines(req, decision, payload)
                            targetHost.answers.answer(
                                sessionId = sid,
                                request = req,
                                awaitCurrent = if (declining) null else ({ item.awaitCurrent(app) }),
                                beforeSend = if (declining) null else ({ item.stillWaiting(app) }),
                                decision = decision,
                                payload = payload,
                                onAnsweredSuspend = {
                                    app.requests.invalidateSession(targetHost.id, sid)
                                    targetHost.scheduleRefresh()
                                    val label = YuyuStrings.t("Request changes")
                                    val noteResult = if (!noteInAnswer) noteText?.let { note ->
                                        deliverOverviewDecisionNote(
                                            client = targetHost.client,
                                            sessionId = sid,
                                            note = note,
                                            allows = false,
                                        )
                                    } else {
                                        null
                                    }
                                    if (noteResult != null && !noteResult.delivered) {
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        showFailedDecisionNote(
                                            client = targetHost.client,
                                            sid = sid,
                                            note = noteText.orEmpty(),
                                            allows = false,
                                            initial = noteResult,
                                            failureMessage = YuyuStrings.t("Changes requested, but the note wasn't sent"),
                                            successMessage = label,
                                            undoLabel = null,
                                            onUndo = null,
                                        )
                                    } else {
                                        consumeBlockingNote()
                                        if (targetActive.get() && shouldAutoBack) onBack()
                                        onShowToast(label, null, null)
                                    }
                                },
                            )
                        },
                    )
                    else -> {
                        // Other blocking types render their own inline controls inside BlockingStageBody;
                        // provide a clean slim footer with Later + Open session.
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(colors.card)
                                .dropsPausedTaps()
                                .navigationBarsPadding(),
                        ) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                            AnswerRow(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Later (overview)"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = {
                                        app.agentInbox.deferBlocking(item.key)
                                        onShowToast(YuyuStrings.t("Moved to the end of the list"), null, null)
                                        if (totalCount > 1) onStep(1) else if (!embeddedInSplit) onBack()
                                    },
                                )
                                if (openSourceLabelAndAction != null) {
                                    YuyuButton(
                                        text = openSourceLabelAndAction.first,
                                        icon = YuyuIcon.External,
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = openSourceLabelAndAction.second,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            is OverviewReviewItem.BotWorktreeDelivery -> BotWorktreeDeliveryStickyDock(
                item = item,
                connected = connected,
                busy = busy,
                onAction = { action, _ ->
                    if (busy || !connected) return@BotWorktreeDeliveryStickyDock
                    if (item.host.state.value.botRequests.singleOrNull { it.id == item.request.id } != item.request) {
                        inlineError = YuyuStrings.t("This request changed. Review it and confirm again.")
                        return@BotWorktreeDeliveryStickyDock
                    }
                    busy = true
                    inlineError = null
                    scope.launch {
                        val targetActive = itemActive
                        val answered = {
                            onShowToast(YuyuStrings.t("Delivery action submitted"), null, null)
                            if (targetActive.get() && !embeddedInSplit && totalCount <= 1) onBack()
                        }
                        val res = app.worktreeQuestions.answerDelivery(item.request.work(item.host), action, done = answered)
                        busy = false
                        // Null while it asks about what a discard loses.
                        res.onSuccess { if (it != null) answered() }.onFailure { err ->
                            inlineError = err.message ?: YuyuStrings.t("Delivery failed")
                        }
                    }
                },
            )
            is OverviewReviewItem.InboxMessage -> if (item.item.status == AgentInboxStatus.DONE) {
                InboxReplyFooter(app, item, draft, connected, busy, onShowToast)
            } else AgentInboxStickyDock(
                item = item.item,
                selectedOptionId = selectedOptionId,
                draftText = draft.reply,
                onDraftTextChange = { text ->
                    app.agentInbox.editDraft(item.host.id, item.item.id) { it.copy(text = text, suggestion = null) }
                },
                connected = connected,
                busy = busy,
                onLater = {
                    if (busy || !connected) return@AgentInboxStickyDock
                    busy = true
                    inlineError = null
                    scope.launch {
                        val res = item.host.answers.givenHere(item.key) { app.agentInbox.later(item.host, item.item.id, reviewed = item.item) }
                        busy = false
                        res.onSuccess {
                            onShowToast(YuyuStrings.t("Moved to the end of the list"), null, null)
                            if (totalCount > 1) onStep(1) else if (!embeddedInSplit) onBack()
                        }.onFailure { err ->
                            inlineError = err.message
                        }
                    }
                },
                onArchive = {
                    if (busy || !connected) return@AgentInboxStickyDock
                    busy = true
                    inlineError = null
                    val targetHost = item.host
                    val targetItemId = item.item.id
                    val targetKey = item.key
                    val targetActive = itemActive
                    launchOverviewInboxDecision(
                        launchAction = app::launchPersistentAction,
                        perform = { targetHost.answers.givenHere(targetKey) { app.agentInbox.archive(targetHost, targetItemId, item.item) } },
                        reopen = { app.agentInbox.reopen(targetHost, targetItemId, it) },
                        successMessage = YuyuStrings.t("Archived"),
                        shouldAutoBack = !embeddedInSplit && totalCount <= 1,
                        isStageStillActive = { targetActive.get() },
                        onSettled = { busy = false },
                        onAutoBack = onBack,
                        onInlineError = { inlineError = it },
                        onShowToast = onShowToast,
                    )
                },
                onDecline = {
                    if (busy || !connected) return@AgentInboxStickyDock
                    busy = true
                    inlineError = null
                    val targetHost = item.host
                    val targetItemId = item.item.id
                    val targetKey = item.key
                    val targetActive = itemActive
                    launchOverviewInboxDecision(
                        launchAction = app::launchPersistentAction,
                        perform = {
                            targetHost.answers.givenHere(targetKey) {
                                val submission = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, draft.text)
                                app.agentInbox.answer(
                                    targetHost, targetItemId, submission.answer, submission.label, reviewed = item.item, snapshot = draft,
                                )
                            }
                        },
                        reopen = { app.agentInbox.reopen(targetHost, targetItemId, it) },
                        successMessage = YuyuStrings.t("Declined"),
                        shouldAutoBack = !embeddedInSplit && totalCount <= 1,
                        isStageStillActive = { targetActive.get() },
                        onSettled = { busy = false },
                        onAutoBack = onBack,
                        onInlineError = { inlineError = it },
                        onShowToast = onShowToast,
                    )
                },
                onPrimary = {
                    val resolution = resolveAgentInboxPrimary(item.item, selectedOptionId, draft.reply)
                    val approval = if (agentInboxViewModeOf(item.item) == AgentInboxViewMode.APPROVAL) {
                        AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, draft.reply)
                    } else null
                    val handOff = if (item.item.kind == AgentInboxKind.HAND_OFF && draft.reply.isBlank()) {
                        AgentInboxHandOffSubmission.resolve(item.item, item.item.options?.firstOrNull { it.id == selectedOptionId })
                    } else null
                    val answer = approval?.answer ?: handOff?.answer ?: resolution.answer
                    if (answer == null) {
                        val nudgeMsg = when (resolution.nudge) {
                            AgentInboxPrimaryNudge.WRITE_ANSWER -> YuyuStrings.t("Write an answer first")
                            AgentInboxPrimaryNudge.PICK_OPTION, null -> YuyuStrings.t("Pick an option first")
                        }
                        onShowToast(nudgeMsg, null, null)
                        return@AgentInboxStickyDock
                    }
                    if (busy || !connected) return@AgentInboxStickyDock
                    busy = true
                    inlineError = null
                    val targetHost = item.host
                    val targetItem = item.item
                    val targetKey = item.key
                    val targetActive = itemActive
                    val feedback = resolveAgentInboxSentFeedback(targetItem, answer)
                    val toastText = when (feedback) {
                        AgentInboxSentFeedback.SENT -> YuyuStrings.t("Sent — it'll take it from here")
                        AgentInboxSentFeedback.ARCHIVED -> YuyuStrings.t("Archived")
                        AgentInboxSentFeedback.KEPT_DEFAULT -> YuyuStrings.t("Kept the default")
                        AgentInboxSentFeedback.DECLINED -> YuyuStrings.t("Declined")
                    }
                    launchOverviewInboxDecision(
                        launchAction = app::launchPersistentAction,
                        perform = {
                            targetHost.answers.givenHere(targetKey) {
                                if (answer is AgentInboxAnswer.Archive) {
                                    app.agentInbox.archive(targetHost, targetItem.id, targetItem)
                                } else {
                                    app.agentInbox.answer(
                                        targetHost, targetItem.id, answer, approval?.label ?: handOff?.label,
                                        reviewed = targetItem, snapshot = draft,
                                    )
                                }
                            }
                        },
                        reopen = { app.agentInbox.reopen(targetHost, targetItem.id, it) },
                        successMessage = toastText,
                        shouldAutoBack = !embeddedInSplit && totalCount <= 1,
                        isStageStillActive = { targetActive.get() },
                        onSettled = { busy = false },
                        onAutoBack = onBack,
                        onInlineError = { inlineError = it },
                        onShowToast = onShowToast,
                    )
                },
            )
        }
    }
    }
    }

    // Half-screen native ModalBottomSheet context preview
    val activeSheetTab = contextSheetTab
    val activeContextSubject = contextSubject
    if (activeSheetTab != null && activeContextSubject != null) {
        ProvideThreadRefs(
            app = app,
            host = activeContextSubject.host,
            onNavigate = onNavigate,
            beforeOpen = { contextSheetTab = null },
        ) {
            OverviewContextBottomSheet(
                subject = activeContextSubject,
                initialTab = activeSheetTab,
                initialArtifactId = contextSheetArtifactId,
                sessionOutputs = sessionOutputs,
                cachedTaskView = cachedTaskView,
                onOpenLink = ::openLink,
                onDismiss = { contextSheetTab = null },
                onNavigate = onNavigate,
            )
        }
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url, inAppTab = true)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

@Composable
private fun StageTopBar(
    embeddedInSplit: Boolean,
    currentIndex: Int,
    totalCount: Int,
    openSourceLabel: String?,
    onBack: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onOpenSource: (() -> Unit)?,
) {
    val colors = Palette.colors
    val canStep = totalCount > 1
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 50.dp)
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (!embeddedInSplit) {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Back,
                    contentDescription = YuyuStrings.t("Back"),
                    onClick = onBack,
                    hazeState = null,
                )
            }
            if (totalCount > 0) {
                Text(
                    text = "${currentIndex + 1} / $totalCount",
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold).tabular,
                    color = colors.ink2,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
            if (canStep) {
                StepIconChip(
                    icon = YuyuIcon.ArrowUp,
                    enabled = currentIndex > 0,
                    onClick = onPrev,
                )
                StepIconChip(
                    icon = YuyuIcon.ArrowDown,
                    enabled = currentIndex < totalCount - 1,
                    onClick = onNext,
                )
            }
            Spacer(Modifier.weight(1f))
            if (openSourceLabel != null && onOpenSource != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
                        .clickable(onClick = onOpenSource)
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = openSourceLabel,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    YuyuIconView(icon = YuyuIcon.External, size = 12.dp, tint = colors.ink2)
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

@Composable
private fun StepIconChip(
    icon: YuyuIcon,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(30.dp)
            .alpha(if (enabled) 1f else 0.35f)
            .clip(RoundedCornerShape(8.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 14.dp, tint = colors.ink)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StageItemHeader(
    item: OverviewReviewItem,
    row: OverviewReviewRowPresentation,
    onOpenLink: (String) -> Unit,
    allHostStates: Map<String, HostUiState>,
    botHomeSnapshots: List<BotHomeHostSnapshot>,
    nowMs: Long,
) {
    val colors = Palette.colors
    val (tagFg, tagBg) = when (row.kindTone) {
        InboxKindTone.Destructive -> colors.danger to colors.dangerTint
        InboxKindTone.Risky -> colors.warning to colors.warningTint
        InboxKindTone.Info -> colors.info to colors.infoTint
        InboxKindTone.Normal -> colors.ink2 to colors.subtle
    }

    LocalAnswerPause.current?.let { AnnounceItemByItself(it, row.title) }
    Column(
        modifier = Modifier.entersByItself(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // The computer goes on to a row of its own where large text leaves it no room.
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.align(Alignment.CenterVertically),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ReviewItemLeadMark(item = item, allHostStates = allHostStates, botHomeSnapshots = botHomeSnapshots)
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(tagBg)
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                ) {
                    Text(
                        text = row.kindLabel,
                        style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold),
                        color = tagFg,
                    )
                }
                Text(
                    text = formatCompactRelativeMs(row.timestampMs, nowMs),
                    style = YuyuType.tag.tabular,
                    color = colors.ink3,
                )
            }
            if (row.showHost) {
                Row(
                    modifier = Modifier.align(Alignment.CenterVertically),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    HostSystemIcon(system = row.hostPlatform, size = 11.dp, tint = colors.faint)
                    Text(
                        row.hostName,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        Text(
            text = if (item is OverviewReviewItem.InboxMessage) {
                overviewMessageText(row.title, onOpenLink)
            } else AnnotatedString(row.title),
            inlineContent = artifactIconContent(colors.control),
            style = if (row.isTitleMono) {
                YuyuType.mono.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            } else {
                YuyuType.navTitle.copy(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold)
            },
            color = colors.ink,
        )

        val meta = buildList {
            if (row.sourceLabel.isNotBlank()) add(row.sourceLabel)
            if (!row.projectLabel.isNullOrBlank()) add(row.projectLabel)
        }.joinToString(" · ")
        if (meta.isNotEmpty()) {
            Text(
                text = meta,
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
    }
}

internal fun AppModel.openOverviewLink(url: String, hostId: String, confirmWebLink: (String) -> Unit) {
    when {
        YuyuLink.parse(url) is YuyuLink.Artifact -> handleIncomingUri(Uri.parse(url.trim()), preferredHostId = hostId)
        isSafeAgentInboxUrl(url) -> confirmWebLink(url)
    }
}

@Composable
internal fun overviewMessageText(text: String, onOpenLink: (String) -> Unit): AnnotatedString {
    if ("://" !in text) return AnnotatedString(text)
    val colors = Palette.colors
    val refs = LocalThreadRefs.current
    val open: (String) -> Unit = remember(refs, onOpenLink) {
        { url ->
            val target = parseThreadRefLink(url.trim())
            if (target != null && refs != null) {
                refs.open(target)
            } else {
                onOpenLink(url)
            }
        }
    }
    return rememberLinkedText(text, "", colors.searchMark, colors.control, open)
}

@Composable
private fun BlockingStageBody(
    app: AppModel,
    item: OverviewReviewItem.Blocking,
    allHostStates: Map<String, HostUiState>,
    answersByHost: Map<String, Map<String, SessionAnswers>>,
    requestSnapshot: RequestStore.Snapshot,
    connected: Boolean,
    itemActive: AtomicBoolean,
    isBusy: () -> Boolean,
    onBusyChange: (Boolean) -> Unit,
    onError: (String?) -> Unit,
    onOpenSource: () -> Unit,
    onOpenLink: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onResolved: (label: String, undoSessionId: String?) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val entry = item.entry
    val req = entry.request
    val needItem = entry.needItem
    val bot = needItem.bot(allHostStates)
    val sessionAnswers = entry.sessionId?.let { answersByHost[item.host.id]?.get(it) } ?: SessionAnswers()

    when (req) {
        is ThreadRequest.Permission -> {
            val risk = remember(req.permission, req.tool.toolKind) {
                resolvePermissionRisk(req.permission, req.tool.toolKind)
            }
            val presentation = remember(req) { buildPermissionRequestPresentation(req) }
            val lastReply = entry.sessionId?.let { sid ->
                item.host.cachedLastAgentMessage(sid) ?: requestSnapshot.lastAgentTextFor(item.host.id, sid)
            }
            val lastAgentText = remember(lastReply) { lastReply?.visibleReplyMarkdown() }

            if (risk == PermissionRisk.DESTRUCTIVE) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.dangerTint)
                        .border(1.dp, colors.dangerBorder, RoundedCornerShape(10.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Alert, size = 15.dp, tint = colors.danger)
                        Text(
                            text = YuyuStrings.t("Destructive action"),
                            style = YuyuType.rowTitle.copy(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.danger,
                        )
                    }
                    Text(
                        text = YuyuStrings.t("This action cannot be undone and cannot be batch-allowed. Review the command and target carefully before approving."),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            }

            val diffs = remember(req.tool) { req.tool.content.filterIsInstance<ToolContent.Diff>() }
            val diffPaths = remember(diffs) { diffs.map { it.path }.toSet() }
            PermissionDiffsSection(diffs = diffs, maxLines = 12)
            PermissionRequestDetails(presentation = presentation, maxLines = 12, diffPaths = diffPaths)
            AskedAccessRows(req.tool)

            val facts = buildList {
                needItem.folder?.takeIf { it.isNotBlank() }?.let { dir ->
                    add(AgentInboxFact(label = YuyuStrings.t("Directory"), value = dir, mono = true))
                }
                add(AgentInboxFact(label = YuyuStrings.t("Computer"), value = item.hostState.name))
            }
            StageFactsTable(facts = facts)

            if (!lastAgentText.isNullOrBlank()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(10.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("What it just said"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink3,
                    )
                    Text(
                        text = overviewMessageText(lastAgentText.take(500), onOpenLink),
                        inlineContent = artifactIconContent(colors.control),
                        style = YuyuType.body.copy(fontSize = 13.5.sp),
                        color = colors.ink2,
                    )
                }
            }

            sessionAnswers.failure(req)?.let { err ->
                HostBanner(text = err)
            }
        }
        is ThreadRequest.PlanApproval -> {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.planPaper)
                    .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                    .padding(14.dp),
            ) {
                YuyuMarkdown(markdown = req.plan.markdown, onLinkClick = onOpenLink)
            }
            sessionAnswers.failure(req)?.let { err ->
                HostBanner(text = err)
            }
        }
        else -> {
            val sid = entry.sessionId
            when {
                req != null && sid != null -> {
                    val sessionSummary = (needItem.kind as? NeedItem.Kind.Session)?.summary
                    val isBotWorkSession = sessionSummary?.isBotWork == true
                    val botMainTarget = resolveBotWorkMainAnswerSession(
                        isBotWorkSession = isBotWorkSession,
                        request = req,
                        needBot = bot,
                    )
                    val botHomeHost = (bot?.hostId ?: botMainTarget?.first)?.let { app.pairedBotHomeHostById(it) }
                    val botHomeState = botHomeHost?.state?.collectAsState()?.value
                    val matchingWorkReq = if (isBotWorkSession) {
                        findBotWorkRequest(
                            requests = botHomeState?.botRequests.orEmpty(),
                            workSessionId = sid,
                            explicitRequestId = sessionSummary?.bot?.requestId,
                            workHostId = item.host.id,
                            botId = sessionSummary?.bot?.botId,
                        )
                    } else {
                        null
                    }
                    var directRestricted by remember(item.key) { mutableStateOf(false) }
                    val route = resolveBotWorkApprovalRoute(
                        isBotWorkSession = isBotWorkSession,
                        request = req,
                        workHostId = item.host.id,
                        workSessionId = sid,
                        workRequest = matchingWorkReq,
                        botHomeHostId = bot?.hostId ?: botMainTarget?.first,
                        botHomeHostOnline = botHomeHost?.isOnline == true,
                        botMainSessionId = botMainTarget?.second ?: bot?.bot?.mainSessionId,
                        directRestrictedByHost = directRestricted,
                    )
                    if (route is BotWorkApprovalRoute.FallbackBanner) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = YuyuStrings.t("Respond to this request in the Bot's chat."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open Bot chat"),
                                icon = YuyuIcon.Chat,
                                style = YuyuButtonStyle.Primary,
                                onClick = onOpenSource,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        sessionAnswers.failure(req)?.let { HostBanner(text = it) }
                    } else {
                        val directRoute = route as BotWorkApprovalRoute.Direct
                        val targetHost = if (botHomeHost != null && directRoute.targetHostId == botHomeHost.id) {
                            botHomeHost
                        } else {
                            item.host
                        }
                        val fallbackHost = directRoute.fallbackHostId?.let { fhid ->
                            if (fhid == botHomeHost?.id) botHomeHost else app.pairedBotHomeHostById(fhid)
                        }
                        val targetConnected = if (targetHost.id != item.host.id) targetHost.isOnline else connected
                        val reloadStatus = sessionAnswers.conflictReloadStatus(req)
                        ReloadableRequestInteractiveBody(
                            request = req,
                            host = item.host,
                            hostState = item.hostState,
                            sessionId = sid,
                            connected = targetConnected,
                            failure = sessionAnswers.failure(req),
                            reloadStatus = reloadStatus,
                            onReload = {
                                scope.launch {
                                    item.host.answers.reloadAfterConflict(
                                        sessionId = sid,
                                        request = req,
                                    ) {
                                        app.requests.rereadSessionForConflict(item.host, sid)
                                    }
                                }
                            },
                            onOpenSession = onOpenSource,
                            onOpenRoutine = { rid -> onNavigate(AppRoute.RoutineDetail(item.host.id, rid)) },
                            onAnswer = { decision, payload ->
                                if (!targetConnected) return@ReloadableRequestInteractiveBody
                                val workRoute = botWorkReplyRoute(
                                    item.host, sid, botHomeHost, req,
                                    sessionSummary?.bot, matchingWorkReq, directRoute,
                                )
                                // The online Bot chat re-reads and matches its forwarded card before sending.
                                val viaOfflineWork = workRoute != null && targetHost !== item.host && !item.host.isOnline
                                val declining = answerDeclines(req, decision, payload)
                                item.host.answers.answerWithFallback(
                                    trackingSessionId = sid,
                                    targetSessionId = directRoute.targetSessionId,
                                    awaitCurrent = if (declining) null else ({ viaOfflineWork || item.awaitCurrent(app) }),
                                    beforeSend = if (declining) null else ({ item.stillWaiting(app, viaOfflineWork) }),
                                    targetClient = targetHost.client,
                                    request = req,
                                    decision = decision,
                                    payload = payload,
                                    fallbackClient = fallbackHost?.client,
                                    fallbackSessionId = directRoute.fallbackSessionId,
                                    botWork = workRoute,
                                    onRestrictedFailure = { directRestricted = true },
                                    onAnswered = {
                                        app.requests.invalidateSession(item.host.id, sid)
                                        item.host.scheduleRefresh()
                                        val isDeclined = decision.contains("deny", true) ||
                                            decision.contains("reject", true) ||
                                            decision.contains("decline", true) ||
                                            decision == "discard"
                                        onResolved(
                                            if (isDeclined) YuyuStrings.t("Declined") else YuyuStrings.t("Answered"),
                                            if (!isDeclined) sid else null,
                                        )
                                    },
                                )
                            },
                        )
                    }
                }
                needItem.kind is NeedItem.Kind.Task -> {
                    val kind = needItem.kind
                    val view = requestSnapshot.taskViewFor(item.host.id, kind.task.id)
                    val need = needItem.taskNeed(view)

                    val taskEpoch = needItem.hostState.onlineEpoch
                    fun sameOwner() = itemActive.get() && !app.lock.locked.value && taskEpoch != null &&
                        item.host.state.value.onlineEpoch == taskEpoch && item.host.isOnline &&
                        app.state.value.hosts.any { it === item.host }

                    fun checkCurrentNeed() {
                        val host = item.host
                        val current = app.requests.state.value.taskViewFor(host.id, kind.task.id)
                        check(
                            sameOwner() && view?.id == kind.task.id &&
                                host.state.value.tasks.any { it == kind.task } &&
                                needItem.taskNeed(current) == need,
                        ) { YuyuStrings.t("This request is no longer waiting, so your answer wasn't used.") }
                    }
                    val askingQuestion = (need as? TaskNeed.Asking)?.question?.takeIf { it.isNotBlank() }
                        ?: if (need == null) kind.task.askingQuestionStep?.question?.takeIf { it.isNotBlank() } else null
                    val askingStepName = when {
                        need is TaskNeed.Asking -> {
                            val localeKey = if (YuyuStrings.isChinese()) "zh-CN" else "en"
                            view?.workflow?.stepName(need.stepId, localeKey)
                                ?: kind.task.steps.firstOrNull { it.id == need.stepId }?.name
                                ?: need.stepId
                        }
                        askingQuestion != null -> kind.task.askingQuestionStep?.name.orEmpty()
                        else -> ""
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (askingQuestion != null) {
                            Text(
                                text = if (askingStepName.isNotBlank()) {
                                    YuyuStrings.tf("Waiting for you · %@ (step)", askingStepName)
                                } else {
                                    YuyuStrings.t("Waiting for you (step)")
                                },
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                            )
                            YuyuMarkdown(
                                markdown = askingQuestion,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open session to reply"),
                                icon = YuyuIcon.Chat,
                                style = YuyuButtonStyle.Primary,
                                maxLines = Int.MAX_VALUE,
                                onClick = onOpenSource,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        } else {
                            Text(
                                text = view?.text?.takeIf { it.isNotBlank() } ?: kind.task.title,
                                style = YuyuType.body,
                                color = colors.ink2,
                            )
                            when (need) {
                                is TaskNeed.Review -> {
                                    AnswerRow {
                                        YuyuButton(
                                            text = YuyuStrings.t("Approve"),
                                            style = YuyuButtonStyle.Primary,
                                            enabled = connected && !isBusy(),
                                            onClick = {
                                                if (view != null) {
                                                    if (runCatching { checkCurrentNeed() }.isSuccess) {
                                                        scheduleOverviewAnswer(app, item.host, view, need, entry.id, approve = true)
                                                    } else {
                                                        onError(YuyuStrings.t("This request is no longer waiting, so your answer wasn't used."))
                                                    }
                                                }
                                            },
                                            modifier = Modifier.mainAnswer().weight(1f),
                                        )
                                        YuyuButton(
                                            text = YuyuStrings.t("Open task"),
                                            style = YuyuButtonStyle.Subtle,
                                            onClick = onOpenSource,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                                is TaskNeed.Stuck -> {
                                    YuyuButton(
                                        text = YuyuStrings.t("Retry step"),
                                        style = YuyuButtonStyle.Primary,
                                        enabled = connected && !isBusy(),
                                        onClick = {
                                            if (isBusy() || !sameOwner()) return@YuyuButton
                                            onBusyChange(true)
                                            onError(null)
                                            scope.launch {
                                                item.host.answers.givenHere(entry.id) {
                                                    runCatching {
                                                        // The retry RPC only carries the step ID. Another phone may have advanced it.
                                                        checkTaskAnswer(app, item.host, taskEpoch, view, need)
                                                        checkCurrentNeed()
                                                        item.host.client.retryStep(kind.task.id, need.stepId, note = null)
                                                    }
                                                }.onSuccess {
                                                    if (!sameOwner()) return@onSuccess
                                                    item.host.scheduleRefresh()
                                                    onResolved(YuyuStrings.t("Retry step"), null)
                                                }.onFailure {
                                                    if (sameOwner()) onError(it.message)
                                                }
                                                onBusyChange(false)
                                            }
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                                else -> {
                                    YuyuButton(
                                        text = YuyuStrings.t("Open task"),
                                        icon = YuyuIcon.External,
                                        style = YuyuButtonStyle.Primary,
                                        onClick = onOpenSource,
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                            }
                        }
                    }
                }
                else -> {
                    YuyuButton(
                        text = openSourceLabel(needItem, allHostStates),
                        icon = YuyuIcon.External,
                        style = YuyuButtonStyle.Primary,
                        onClick = onOpenSource,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

private fun openSourceLabel(needItem: NeedItem, allHostStates: Map<String, HostUiState>): String = when (needItem.kind) {
    is NeedItem.Kind.Task -> YuyuStrings.t("Open task")
    is NeedItem.Kind.BotMain -> YuyuStrings.t("Open Bot")
    else -> if (needItem.bot(allHostStates)?.let { allHostStates[it.hostId].canOpenBotOnHost(it.botId) } == true) YuyuStrings.t("Open Bot") else YuyuStrings.t("Open session")
}

@Composable
private fun BotWorktreeDeliveryStageBody(
    item: OverviewReviewItem.BotWorktreeDelivery,
) {
    val colors = Palette.colors
    val req = item.request
    val delivery = req.delivery
    val isHeld = delivery?.held == true
    val stuck = delivery?.stuck

    val explanation = when {
        isHeld -> YuyuStrings.t("Held before merging. Continue to merge or pick another delivery option.")
        stuck != null -> YuyuStrings.tf("%@ delivery stopped short", req.projectName.ifBlank { item.hostState.projectName(req.projectPath) })
        else -> YuyuStrings.t("No automatic delivery rule is configured for this project. Choose how to deliver the worktree changes.")
    }

    Text(
        text = explanation,
        style = YuyuType.body,
        color = colors.ink2,
    )

    if (!delivery?.checks.isNullOrEmpty()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            delivery!!.checks.forEach { chk ->
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (chk.ok) colors.successTint else colors.dangerTint)
                        .border(0.5.dp, if (chk.ok) colors.successEdge else colors.dangerBorder, RoundedCornerShape(8.dp))
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(
                        icon = if (chk.ok) YuyuIcon.Check else YuyuIcon.Close,
                        size = 11.dp,
                        tint = if (chk.ok) colors.success else colors.danger,
                    )
                    Text(
                        text = if (chk.count != null) "${chk.name} (${chk.count})" else chk.name,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium).tabular,
                        color = if (chk.ok) colors.success else colors.danger,
                    )
                }
            }
        }
    }

    val facts = buildList {
        delivery?.base?.takeIf { it.isNotBlank() }?.let { base ->
            add(AgentInboxFact(label = YuyuStrings.t("Base branch"), value = base, mono = true))
        }
        val files = delivery?.files
        val added = delivery?.added
        val removed = delivery?.removed
        if (files != null || added != null || removed != null) {
            val scale = buildList {
                if (added != null || removed != null) add("+${added ?: 0} −${removed ?: 0}")
                if (files != null) add(YuyuStrings.tf("%lld files (overview)", files.toLong()))
            }.joinToString(" · ")
            add(AgentInboxFact(label = YuyuStrings.t("Changes scale"), value = scale, mono = true))
        }
        req.branch?.takeIf { it.isNotBlank() }?.let { branch ->
            add(AgentInboxFact(label = YuyuStrings.t("Branch"), value = branch, mono = true))
        }
    }
    StageFactsTable(facts = facts)
}

@Composable
private fun AgentInboxStageBody(
    host: HostModel,
    item: AgentInboxItem,
    selectedOptionId: String?,
    onPickOption: (String) -> Unit,
    onPickSuggestion: (String) -> Unit,
    onOpenLink: (String) -> Unit,
) {
    val colors = Palette.colors

    val itemContext = item.context
    if (!itemContext.isNullOrBlank()) {
        YuyuMarkdown(markdown = itemContext, onLinkClick = onOpenLink)
    }

    if (item.kind == AgentInboxKind.DEFAULT_CHOSEN && item.status == AgentInboxStatus.OPEN) {
        Text(
            text = YuyuStrings.t("The agent already continued with the recommended default. Leave it as is, or pick another option to redirect it."),
            style = YuyuType.facts,
            color = colors.ink2,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle)
                .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(10.dp))
                .padding(10.dp),
        )
    }

    item.link?.takeIf { isSafeAgentInboxUrl(it.url) || YuyuLink.parse(it.url) is YuyuLink.Artifact }?.let { link ->
        val hostLabel = remember(link.url) {
            runCatching { URI(link.url).host ?: link.url }.getOrDefault(link.url)
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle)
                .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                .clickable { onOpenLink(link.url) }
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Link, size = 15.dp, tint = colors.ink2)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = link.label,
                    style = YuyuType.rowTitle.copy(fontSize = 13.5.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = link.subtitle?.takeIf { it.isNotBlank() } ?: hostLabel,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            YuyuIconView(icon = YuyuIcon.External, size = 13.dp, tint = colors.ink3)
        }
    }

    val itemOptions = item.options
    if (!itemOptions.isNullOrEmpty()) {
        val enabled = item.status == AgentInboxStatus.OPEN
        val selectedId = if (enabled) selectedOptionId else (item.done?.answer as? AgentInboxAnswer.Response)?.option
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            itemOptions.forEachIndexed { idx, opt ->
                InboxOptionCard(
                    host = host,
                    sessionId = item.sessionId,
                    index = idx,
                    option = opt,
                    enabled = enabled,
                    selected = selectedId == opt.id,
                    onClick = { onPickOption(opt.id) },
                )
            }
        }
    }

    val itemFacts = item.facts
    if (!itemFacts.isNullOrEmpty()) {
        StageFactsTable(facts = itemFacts)
    }

    val itemSuggestions = item.suggestions
    if (!itemSuggestions.isNullOrEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = YuyuStrings.t("Suggestions"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink3,
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                itemSuggestions.forEach { sug ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                            .clickable { onPickSuggestion(sug) }
                            .padding(horizontal = 11.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = sug,
                            style = YuyuType.facts.copy(fontSize = 12.5.sp),
                            color = colors.ink,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InboxOptionCard(
    host: HostModel,
    sessionId: String,
    index: Int,
    option: AgentInboxOption,
    enabled: Boolean,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(10.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(if (selected) colors.selected else colors.card)
            .border(if (selected) 1.dp else 0.5.dp, if (selected) colors.ink else colors.line, shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (selected) colors.inkFill else colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = "${index + 1}",
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
                color = if (selected) colors.onFill else colors.ink2,
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = option.title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (option.recommended == true) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.primaryBg)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Recommended"),
                            style = YuyuType.tag.copy(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.primaryInk,
                        )
                    }
                }
            }
            option.preview?.let { preview ->
                val rendered = preview.preferredImageBlob?.takeIf { it.isNotBlank() }
                    ?.let { DecisionOptionPreview.Image(it) }
                    ?: preview.artifactId?.takeIf { it.isNotBlank() }
                        ?.let { DecisionOptionPreview.Artifact(it, preview.artifactVersion, preview.frame) }
                    ?: preview.htmlBlob?.takeIf { it.isNotBlank() }?.let { DecisionOptionPreview.Html(htmlBlob = it) }
                if (rendered != null) {
                    DecisionPreviewView(
                        option = DecisionOption(id = option.id, label = option.title, preview = rendered),
                        letter = null,
                        sessionId = sessionId,
                        host = host,
                        modifier = Modifier.fillMaxWidth().height(160.dp).clip(shape),
                    )
                }
            }
            val optSummary = option.summary
            if (!optSummary.isNullOrBlank()) {
                Text(
                    text = optSummary,
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
            option.pros?.take(3)?.forEach { pro ->
                Text(
                    text = "+ $pro",
                    style = YuyuType.facts.copy(fontSize = 12.sp),
                    color = colors.success,
                )
            }
            option.cons?.take(3)?.forEach { con ->
                Text(
                    text = "– $con",
                    style = YuyuType.facts.copy(fontSize = 12.sp),
                    color = colors.danger,
                )
            }
        }
    }
}

@Composable
private fun StageFactsTable(facts: List<AgentInboxFact>) {
    if (facts.isEmpty()) return
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(10.dp)),
    ) {
        facts.forEachIndexed { idx, fact ->
            if (idx > 0) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = fact.label,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    modifier = Modifier.width(84.dp),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = fact.value,
                    style = if (fact.mono == true) YuyuType.code else YuyuType.facts,
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

// ============================================================================
// Sticky Unified Bottom Action Docks
// ============================================================================

@Composable
internal fun StageNoteInput(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(9.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(9.dp))
            .padding(horizontal = 11.dp, vertical = 9.dp),
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = YuyuType.body.copy(fontSize = 13.5.sp),
                color = colors.faint,
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            textStyle = YuyuType.body.copy(fontSize = 13.5.sp, color = colors.ink),
            cursorBrush = SolidColor(colors.ink),
            maxLines = 3,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

internal data class OverviewPermissionActions(
    val step: AllowStep,
    val primary: PendingPermission.Option?,
    val always: PendingPermission.Option?,
)

internal fun overviewPermissionActions(
    request: ThreadRequest.Permission,
    folded: Boolean,
): OverviewPermissionActions {
    val options = request.permission.options
    val isDestructive = resolvePermissionRisk(request.permission, request.tool.toolKind) == PermissionRisk.DESTRUCTIVE
    val once = options.firstOrNull { it.kind == PermissionKind.ALLOW_ONCE }
    val always = options.firstOrNull { it.kind == PermissionKind.ALLOW_ALWAYS }
    if (isDestructive && once == null && always != null) {
        return OverviewPermissionActions(AllowStep.OPEN, null, null)
    }
    val step = allowStep(buildPermissionRequestPresentation(request), inOwnSession = false, folded = folded)
    val lasting = always.takeIf { step == AllowStep.ANSWER && !isDestructive }
    return OverviewPermissionActions(step, once ?: lasting, lasting.takeIf { once != null })
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PermissionStickyDock(
    request: ThreadRequest.Permission,
    onOpenSession: () -> Unit,
    connected: Boolean,
    busy: Boolean,
    note: String,
    onNoteChange: (String) -> Unit,
    onLater: () -> Unit,
    onAnswerPermission: (decision: String, payload: Map<String, Any?>, label: String, declined: Boolean) -> Unit,
) {
    val colors = Palette.colors
    val options = request.permission.options
    val folds = LocalRequestFolds.current
    val folded = folds?.any == true
    val (step, allowOnceOpt, allowAlwaysOpt) = remember(request, folded) { overviewPermissionActions(request, folded) }
    val opens = step == AllowStep.OPEN
    val showingAll = step == AllowStep.SHOW
    val denyOpt = options.firstOrNull { it.kind == PermissionKind.REJECT_ONCE } ?: options.firstOrNull { !it.kind.allows }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.card)
            .dropsPausedTaps()
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StageNoteInput(
                value = note,
                onValueChange = onNoteChange,
                placeholder = YuyuStrings.t("Optional note or revision feedback…"),
            )
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Later (overview)"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onLater,
                )
                YuyuButton(
                    text = denyOpt?.let(::localizedPermissionOptionLabel) ?: YuyuStrings.t("Deny"),
                    style = YuyuButtonStyle.Danger,
                    compact = true,
                    maxLines = Int.MAX_VALUE,
                    enabled = connected && !busy,
                    onClick = {
                        val decision = denyOpt?.kind?.rawValue ?: "reject_once"
                        val payload = if (denyOpt != null) mapOf<String, Any?>("optionId" to denyOpt.id) else emptyMap()
                        onAnswerPermission(decision, payload, YuyuStrings.t("Denied"), true)
                    },
                )
                if (allowAlwaysOpt != null) {
                    val label = localizedPermissionOptionLabel(allowAlwaysOpt)
                    YuyuButton(
                        text = label,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        maxLines = Int.MAX_VALUE,
                        enabled = connected && !busy,
                        onClick = {
                            if (folds?.interceptAllow(true) == true) return@YuyuButton
                            onAnswerPermission(
                                allowAlwaysOpt.kind.rawValue,
                                mapOf("optionId" to allowAlwaysOpt.id),
                                label,
                                false,
                            )
                        },
                    )
                }
                // Resolving allow_once without an option id can fall back to a lasting grant.
                if (allowOnceOpt == null && !opens && !showingAll) return@AnswerRow
                val allowLabel = allowOnceOpt?.let(::localizedPermissionOptionLabel) ?: YuyuStrings.t("Allow once")
                YuyuButton(
                    text = when {
                        opens -> YuyuStrings.t("Open session")
                        showingAll -> YuyuStrings.t("Show all")
                        else -> allowLabel
                    },
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    maxLines = Int.MAX_VALUE,
                    enabled = opens || showingAll || (connected && !busy),
                    onClick = {
                        if (opens) {
                            onOpenSession()
                            return@YuyuButton
                        }
                        if (folds?.interceptAllow(true) == true) return@YuyuButton
                        val option = allowOnceOpt ?: return@YuyuButton
                        onAnswerPermission(option.kind.rawValue, mapOf("optionId" to option.id), allowLabel, false)
                    },
                )
            }
        }
    }
}

@Composable
private fun PlanApprovalStickyDock(
    connected: Boolean,
    busy: Boolean,
    note: String,
    onNoteChange: (String) -> Unit,
    onLater: () -> Unit,
    onApprove: () -> Unit,
    onRequestChanges: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.card)
            .dropsPausedTaps()
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StageNoteInput(
                value = note,
                onValueChange = onNoteChange,
                placeholder = YuyuStrings.t("Optional note or revision feedback…"),
            )
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Later (overview)"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onLater,
                )
                YuyuButton(
                    text = YuyuStrings.t("Request changes"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = connected && !busy,
                    onClick = onRequestChanges,
                )
                YuyuButton(
                    text = YuyuStrings.t("Approve plan"),
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = connected && !busy,
                    onClick = onApprove,
                )
            }
        }
    }
}

@Composable
private fun BotWorktreeDeliveryStickyDock(
    item: OverviewReviewItem.BotWorktreeDelivery,
    connected: Boolean,
    busy: Boolean,
    onAction: (BotDeliveryAction, String) -> Unit,
) {
    val colors = Palette.colors
    val delivery = item.request.delivery ?: return
    if (!delivery.isPendingDecision) return
    var confirmDiscard by remember(item.key, delivery) { mutableStateOf(false) }
    val mergeLabel = delivery.base?.takeIf { it.isNotBlank() }?.let {
        YuyuStrings.tf("Merge into %@", it)
    } ?: YuyuStrings.t("Direct merge")

    if (confirmDiscard) {
        BotDiscardDialog(
            onDismiss = { confirmDiscard = false },
            onDiscard = { onAction(BotDeliveryAction.DISCARD, YuyuStrings.t("Discard worktree")) },
        )
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.card)
            .dropsPausedTaps()
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        AnswerRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Discard worktree"),
                style = YuyuButtonStyle.Danger,
                compact = true,
                enabled = connected && !busy,
                onClick = { confirmDiscard = true },
            )
            if (delivery.canPushPr) {
                YuyuButton(
                    text = YuyuStrings.t("Push & open PR"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = connected && !busy,
                    onClick = { onAction(BotDeliveryAction.PUSH_PR, YuyuStrings.t("Push & open PR")) },
                )
            }
            if (delivery.isHeld) {
                YuyuButton(
                    text = YuyuStrings.t("Continue merge"),
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = connected && !busy,
                    loading = busy,
                    onClick = { onAction(BotDeliveryAction.CONTINUE, YuyuStrings.t("Continue merge")) },
                )
            } else {
                YuyuButton(
                    text = mergeLabel,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = connected && !busy,
                    loading = busy,
                    onClick = { onAction(BotDeliveryAction.MERGE, mergeLabel) },
                )
            }
        }
    }
}

@Composable
private fun AgentInboxStickyDock(
    item: AgentInboxItem,
    selectedOptionId: String?,
    draftText: String,
    onDraftTextChange: (String) -> Unit,
    connected: Boolean,
    busy: Boolean,
    onLater: () -> Unit,
    onArchive: () -> Unit,
    onDecline: () -> Unit,
    onPrimary: () -> Unit,
) {
    val colors = Palette.colors
    val mode = remember(item) { agentInboxViewModeOf(item) }
    val primary = remember(item, selectedOptionId, draftText) {
        resolveAgentInboxPrimary(item, selectedOptionId, draftText)
    }
    val primaryLabel = when (primary.action) {
        AgentInboxPrimaryAction.ARCHIVE -> YuyuStrings.t("Archive")
        AgentInboxPrimaryAction.APPROVE -> YuyuStrings.t("Approve")
        AgentInboxPrimaryAction.KEEP_DEFAULT -> YuyuStrings.t("Keep default")
        AgentInboxPrimaryAction.SEND -> if (item.kind == AgentInboxKind.HAND_OFF && draftText.isBlank() && selectedOptionId == null) {
            YuyuStrings.t("Done")
        } else YuyuStrings.t("Send")
    }
    val placeholder = if (mode == AgentInboxViewMode.QUESTION) {
        YuyuStrings.t("Write your answer…")
    } else {
        YuyuStrings.t("Optional note or revision feedback…")
    }
    val showDecline = mode == AgentInboxViewMode.APPROVAL || item.kind == AgentInboxKind.DEFAULT_CHOSEN

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.card)
            .dropsPausedTaps()
            .navigationBarsPadding(),
    ) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StageNoteInput(
                value = draftText,
                onValueChange = onDraftTextChange,
                placeholder = placeholder,
            )
            AnswerRow {
                YuyuButton(
                    text = YuyuStrings.t("Later (overview)"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = connected && !busy,
                    onClick = onLater,
                )
                if (showDecline) {
                    YuyuButton(
                        text = YuyuStrings.t("Decline"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        enabled = connected && !busy,
                        onClick = onDecline,
                    )
                } else if (primary.action != AgentInboxPrimaryAction.ARCHIVE) {
                    YuyuButton(
                        text = YuyuStrings.t("Archive"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = connected && !busy,
                        onClick = onArchive,
                    )
                }
                YuyuButton(
                    text = primaryLabel,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = connected && !busy,
                    loading = busy,
                    onClick = onPrimary,
                )
            }
        }
    }
}
