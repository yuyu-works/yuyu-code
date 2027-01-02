package com.anzhiyu.yuyucode.android.ui.overview

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.resolveStepSessionRoute
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.workflow.CheckWorkflowNote
import com.anzhiyu.yuyucode.android.ui.workflow.NoteBar
import com.anzhiyu.yuyucode.android.ui.workflow.StepFacts
import com.anzhiyu.yuyucode.android.ui.workflow.stepRows
import com.anzhiyu.yuyucode.kit.client.WorkflowNote
import com.anzhiyu.yuyucode.kit.client.addTaskNote
import com.anzhiyu.yuyucode.kit.client.artifactFile
import com.anzhiyu.yuyucode.kit.client.readArtifact
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.ArtifactTypeName
import com.anzhiyu.yuyucode.kit.model.HandedDocument
import com.anzhiyu.yuyucode.kit.model.OverviewDocumentExcerpt
import com.anzhiyu.yuyucode.kit.model.PlanItem
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.UserContent
import kotlinx.coroutines.CancellationException

internal fun String?.workflowDetailLine(title: String, stepName: String? = null): String? =
    this?.takeUnless {
        val text = it.trim()
        text.isEmpty() || text == title.trim() || text == stepName?.trim()
    }

internal fun TaskSummary.overviewFooter(title: String): String? =
    listOfNotNull(shownWorkflowName, branch?.takeIf { it.isNotBlank() }).joinToString(" · ").workflowDetailLine(title)

@Composable
internal fun OverviewDetailPage(
    app: AppModel,
    item: OverviewWorkItem,
    requestedStep: String?,
    busy: Boolean,
    onSelectStep: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
    onApply: (OverviewAction) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val host = item.host
    val online = host.isOnline
    key(item.id) {
        Column(
            modifier.verticalScroll(rememberScrollState()).padding(horizontal = 14.dp).padding(bottom = 110.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                YuyuGlassIconButton(YuyuIcon.Back, YuyuStrings.t("Back"), onBack)
                Text(item.title, Modifier.weight(1f), color = colors.ink, style = YuyuType.navTitle)
                OverviewStatus(item)
            }
            Text(
                listOfNotNull(
                    item.projectName, item.state.name, YuyuStrings.t("Offline").takeUnless { online },
                ).joinToString(" · "),
                style = YuyuType.facts, color = colors.ink2,
            )
            val selected = item.task?.let { task ->
                task.steps.firstOrNull { it.id == requestedStep } ?: task.overviewFocus()
            }
            val activity = if (item.task != null) {
                item.activity.workflowDetailLine(item.title, selected?.shownName)
            } else item.activity.takeIf { it.isNotBlank() }
            if (activity != null) Text(activity, style = YuyuType.body, color = colors.ink)
            item.waiting?.let { route ->
                TextButton(onClick = { onNavigate(route) }) {
                    Text(YuyuStrings.t("Needs you (Inbox)"), color = colors.att)
                }
            }
            when {
                item.task != null -> WorkflowBody(app, item, selected?.id, onSelectStep, onNavigate)
                item.session != null -> SessionBody(app, item, onNavigate)
                item.routine != null -> {
                    val routine = item.routine
                    Text(routine.prompt, style = YuyuType.body, color = colors.ink)
                    routine.lastRun?.output?.takeIf { it.isNotBlank() }?.let {
                        Text(it.visibleReplyMarkdown(), color = colors.ink2, style = YuyuType.facts)
                    }
                    (routine.activeRun ?: routine.lastRun)?.sessionId?.let { id ->
                        TextButton(onClick = { onNavigate(AppRoute.Session(SessionRef(host.id, id))) }) {
                            Text(YuyuStrings.t("Open session"), color = colors.primaryInk)
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                item.destination(app)?.let { route ->
                    TextButton(onClick = { onNavigate(route) }) {
                        Text(
                            when {
                                item.task != null -> YuyuStrings.t("Open task")
                                item.routine != null -> YuyuStrings.t("Open routine")
                                route is AppRoute.BotChat -> YuyuStrings.t("Open Bot")
                                else -> YuyuStrings.t("Open session")
                            },
                            color = colors.primaryInk,
                        )
                    }
                }
                if (online) {
                    if (item.canResume) TextButton(enabled = !busy, onClick = { onApply(OverviewAction.RESUME) }) {
                        Text(YuyuStrings.t("Resume"), color = colors.primaryInk)
                    }
                    if (item.canStop) TextButton(enabled = !busy, onClick = { onApply(OverviewAction.STOP) }) {
                        Text(YuyuStrings.t("Stop"), color = colors.danger)
                    }
                    if (item.canArchive) TextButton(enabled = !busy, onClick = { onApply(OverviewAction.ARCHIVE) }) {
                        Text(YuyuStrings.t("Archive"), color = colors.ink)
                    }
                    if (item.task != null || item.session != null) {
                        TextButton(onClick = {
                            item.session?.let { host.markSessionUnread(it.id, !item.unread) }
                            item.task?.let { host.markTaskUnread(it.id, !item.unread) }
                        }) {
                            Text(
                                if (item.unread) YuyuStrings.t("Mark as read") else YuyuStrings.t("Mark as unread"),
                                color = colors.ink,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkflowBody(
    app: AppModel,
    item: OverviewWorkItem,
    selected: String?,
    onSelectStep: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val task = item.task ?: return
    val host = item.host
    val colors = Palette.colors
    val online = host.isOnline
    val note = remember(host, task.id) { host.workflowNote(task.id) }
    CheckWorkflowNote(app, host, note)
    val requests by app.requests.state.collectAsState()
    var loaded by remember(item.id, item.state.accountId) { mutableStateOf<TaskView?>(null) }
    LaunchedEffect(host, task.updatedAt, online, item.state.connectionEpoch) {
        if (!online) return@LaunchedEffect
        loaded = try {
            host.client.task(task.id)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
    }
    val view = loaded?.takeIf { it.summary.updatedAt == task.updatedAt }
        ?: requests.taskViewFor(host.id, task.id)?.takeIf { it.summary.updatedAt == task.updatedAt }
    OverviewMiniFlowchart(task, item.state, expanded = true, selected = selected, onStep = onSelectStep)
    if (view != null) {
        if (view.text.isNotBlank()) Text(view.text, style = YuyuType.body, color = colors.ink)
        val row = task.stepRows(view, item.state, away = !online, changed = false).firstOrNull { it.id == selected }
        if (row != null) key(row.id) {
            Column(
                Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(14.dp)).padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(row.name, style = YuyuType.rowTitle, color = colors.ink)
                val under = listOfNotNull(row.under.takeIf { it.isNotBlank() }, row.standing(item.state.hostNow()))
                if (under.isNotEmpty()) Text(under.joinToString(" · "), color = colors.ink2, style = YuyuType.facts)
                row.line.workflowDetailLine(item.title, row.name)?.let {
                    Text(it, style = YuyuType.body, color = colors.ink2)
                }
                StepFacts(
                    row, view, host, hostById = app::hostById,
                    openSession = { onHost, sessionId ->
                        val route = resolveStepSessionRoute(host.id, onHost, sessionId) { app.hostById(it) != null }
                        if (route != null) onNavigate(route)
                        else app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
                    },
                )
                val round = view.rounds.lastOrNull { it.stepId == row.id }
                if (round != null) {
                    round.note?.takeIf { it.isNotBlank() }?.let { Text(it, color = colors.ink, style = YuyuType.body) }
                    round.document?.let { document ->
                        DocumentPreview(host, document, online) {
                            onNavigate(AppRoute.TaskDocument(TaskRef(host.id, task.id), round.id))
                        }
                    }
                    val need = view.needs.firstOrNull {
                        when (it) {
                            is TaskNeed.Review -> it.stepId == row.id && it.roundId == round.id
                            is TaskNeed.Person -> it.stepId == row.id && it.roundId == round.id
                            else -> false
                        }
                    }
                    if (need != null && task.isActiveWorkflowTask && online) {
                        WorkflowAnswer(app, host, view, need, row.id, round.id, item.waiting?.parentId?.removePrefix("blocking:"))
                    }
                }
            }
        }
        if (task.isActiveWorkflowTask && view.needs.isEmpty() && online) WorkflowNoteField(app, host, view, note)
    }
    task.overviewFooter(item.title)?.let { Text(it, color = colors.ink2, style = YuyuType.facts) }
}

@Composable
private fun DocumentPreview(host: HostModel, document: HandedDocument, online: Boolean, open: () -> Unit) {
    val colors = Palette.colors
    var excerpt by remember(document) { mutableStateOf("") }
    LaunchedEffect(host, document, online) {
        if (!online) return@LaunchedEffect
        excerpt = try {
            val content = host.client.readArtifact(document.artifactId, version = document.version)
            if (content.version != document.version || content.type?.name != ArtifactTypeName.DOCUMENT.rawValue) {
                return@LaunchedEffect
            }
            val bytes = host.client.artifactFile(document.artifactId, document.version, ArtifactTypeName.DOCUMENT.entry)
            OverviewDocumentExcerpt.extract(bytes.decodeToString(endIndex = minOf(16_384, bytes.size)), document.title)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            ""
        }
    }
    TextButton(onClick = open) { Text(document.title, color = colors.primaryInk) }
    if (excerpt.isNotBlank()) Text(excerpt, color = colors.ink2, style = YuyuType.facts)
}

@Composable
private fun WorkflowAnswer(
    app: AppModel,
    host: HostModel,
    view: TaskView,
    need: TaskNeed,
    stepId: String,
    roundId: String,
    entryId: String?,
) {
    val colors = Palette.colors
    val key = "${host.id}/${view.id}/$roundId"
    val step = view.workflow.steps.firstOrNull { it.id == stepId }
    val pause = remember(host) { AnswerPause() }
    pause.show(
        AnswerableItem(key, group = view.id, mayFollowAnswer = false), listOf(key),
        subject = Triple(need, step, view.rounds.firstOrNull { it.id == roundId }),
    )
    val ready = !pause.view().paused
    val phase = overviewAnswerPhase(key)
    if (phase != null) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val label = if (phase == OverviewAnswerPhase.WAITING) YuyuStrings.t("Sending in 5 seconds")
                else YuyuStrings.t("Sending…")
            Text(label, Modifier.weight(1f), color = colors.ink, style = YuyuType.facts)
            if (phase == OverviewAnswerPhase.WAITING) TextButton(onClick = { app.overviewWorkflowAnswers.undo(key) }) {
                Text(YuyuStrings.t("Undo"), color = colors.att)
            }
        }
        return
    }
    var reasonRequired by remember(key) { mutableStateOf(false) }
    val draftId = "overview-workflow/${view.id}/$roundId"
    val draft = app.agentInbox.draft(host.id, draftId, blocking = true)
    OutlinedTextField(
        value = draft.text,
        onValueChange = { value -> app.agentInbox.editDraft(host.id, draftId, true) { it.copy(text = value) } },
        modifier = Modifier.fillMaxWidth(),
        isError = reasonRequired && draft.text.isBlank(),
        label = { Text(if (need is TaskNeed.Review) YuyuStrings.t("What should change?") else YuyuStrings.t("Your note")) },
    )
    fun submit(approve: Boolean? = null, outcome: String? = null) {
        scheduleOverviewAnswer(
            app, host, view, need, entryId ?: draftId,
            approve = approve, outcome = outcome, note = draft.text.trim().takeIf { approve != true && it.isNotEmpty() },
            onSuccess = { if (approve != true) app.agentInbox.consumeBlockingNote(host.id, draftId, draft) },
        )
    }
    if (need is TaskNeed.Review) {
        Row(Modifier.dropsPausedTaps(pause).horizontalScroll(rememberScrollState())) {
            TextButton(enabled = ready, onClick = {
                if (view.canSendBack(need, draft.text)) submit(approve = false) else reasonRequired = true
            }) { Text(YuyuStrings.t("Send back"), color = if (ready) colors.ink else colors.ink3) }
            TextButton(enabled = ready, onClick = { submit(approve = true) }) {
                Text(YuyuStrings.t("Approve"), color = if (ready) colors.primaryInk else colors.ink3)
            }
        }
    } else if (need is TaskNeed.Person) {
        for (option in step?.outcomes.orEmpty()) {
            TextButton(
                enabled = ready, modifier = Modifier.dropsPausedTaps(pause), onClick = { submit(outcome = option.name) },
            ) { Text(option.name, color = if (ready) colors.primaryInk else colors.ink3) }
        }
    }
}

@Composable
private fun WorkflowNoteField(app: AppModel, host: HostModel, view: TaskView, note: WorkflowNote) {
    val typed by note.state.collectAsState()
    val label = YuyuStrings.t("Your note")
    NoteBar(
        text = typed.text, onText = note::write, placeholder = label, spoken = label,
        ready = typed.ready, sending = typed.sending, returnToSend = false,
        send = {
            if (note.state.value.ready) app.launchPersistentAction {
                try {
                    // Notes from Overview belong to the workflow. A remote step can share a local session ID.
                    val account = app.account
                    val login = account.sessionGeneration
                    val owner = host.state.value.accountId
                    fun connected() = host.isOnline && app.hostById(host.id) === host && app.account === account &&
                        account.sessionGeneration == login && host.state.value.accountId == owner
                    note.send(
                        clientFor = { id ->
                            if (id == null || id == host.id) host.client else app.hostById(id)?.client
                        },
                        find = {
                            val current = host.client.task(view.id)
                            check(connected() && current.summary.isActiveWorkflowTask && current.id == view.id &&
                                current.workflowHash == view.workflowHash && current.summary.createdAt == view.summary.createdAt
                            ) { YuyuStrings.t("That step is over, so this was not sent.") }
                            WorkflowNote.Target(view.id)
                        },
                    ) { client, text, id ->
                        check(connected()) { YuyuStrings.t("Computer is offline") }
                        client.addTaskNote(view.id, text, id)
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    app.showToast(error.message ?: YuyuStrings.t("Failed to send"))
                }
            }
        },
    )
}

// A send continues on the app scope while this detail page can be closed and reopened.
private val sendingReplies = mutableStateMapOf<Pair<HostModel, String>, Boolean>()

@Composable
private fun SessionBody(app: AppModel, item: OverviewWorkItem, onNavigate: (AppRoute) -> Unit) {
    val host = item.host
    val session = item.session ?: return
    val colors = Palette.colors
    val online = host.isOnline
    val outputs by host.sessionOutputs.collectAsState()
    LaunchedEffect(host, session.id, session.updatedAt, online) {
        if (online) host.fetchSessionOutputsIfNeeded(session.id, session.updatedAt, maxAgeMs = 15_000L)
    }
    val result = outputs[session.id]
    result?.reply?.visibleReplyMarkdown()?.takeIf { it.isNotBlank() }?.let { text ->
        Text(YuyuStrings.t("Latest reply"), style = YuyuType.rowTitle, color = colors.ink)
        Text(text, style = YuyuType.body, color = colors.ink)
    }
    for (step in result?.plan.orEmpty()) {
        Text(
            step.content, style = YuyuType.facts,
            color = when (step.status) {
                PlanItem.Status.COMPLETED -> colors.success
                PlanItem.Status.IN_PROGRESS -> colors.att
                else -> colors.ink2
            },
        )
    }
    for (artifact in result?.artifacts.orEmpty()) {
        TextButton(onClick = { onNavigate(AppRoute.Artifact(host.id, artifact.id, sourceSessionId = session.id)) }) {
            Text(artifact.title, color = colors.primaryInk)
        }
    }
    if (online && !session.isBotWork && !session.isBotMain && item.waiting == null) {
        val id = "overview-reply/${session.id}"
        val draft = app.agentInbox.draft(host.id, id, blocking = true)
        val key = host to id
        val sending = sendingReplies[key] == true
        var lastSent by remember(key) { mutableLongStateOf(-600L) }
        val label = YuyuStrings.t("Reply")
        NoteBar(
            text = draft.text,
            onText = { text -> app.agentInbox.editDraft(host.id, id, true) { it.copy(text = text) } },
            placeholder = label, spoken = label, ready = !sending && draft.text.isNotBlank(),
            sending = sending, returnToSend = false,
            send = {
                val now = SystemClock.elapsedRealtime()
                if (key !in sendingReplies && draft.text.isNotBlank() && now - lastSent >= 600L &&
                    app.agentInbox.draft(host.id, id, blocking = true) === draft
                ) {
                    lastSent = now
                    sendingReplies[key] = true
                    val text = draft.text.trim()
                    val account = app.account
                    val login = account.sessionGeneration
                    fun sameOwner() = account === app.account && account.sessionGeneration == login &&
                        app.hostById(host.id) === host && host.state.value.accountId == item.state.accountId
                    app.launchPersistentAction {
                        fun arrived() {
                            if (sameOwner()) app.agentInbox.consumeBlockingNote(host.id, id, draft)
                        }
                        try {
                            host.sendOnce.send(place = id, to = session.id, sent = listOf(text), arrived = { arrived() }) { request ->
                                val state = host.state.value
                                val live = state.session(session.id)
                                check(sameOwner() && host.isOnline && live != null && live.createdAt == session.createdAt &&
                                    !live.isBotMain && !live.isBotWork && !state.isSessionArchived(session.id)
                                ) {
                                    YuyuStrings.t("Computer is offline")
                                }
                                host.client.queue(session.id, listOf(UserContent.Text(text)), requestId = request)
                            }
                            arrived()
                        } catch (error: CancellationException) {
                            throw error
                        } catch (error: Exception) {
                            if (sameOwner()) app.showToast(error.message ?: YuyuStrings.t("Failed to send"))
                        } finally {
                            sendingReplies.remove(key)
                        }
                    }
                }
            },
        )
    }
}
