package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.requests.toolKindIcon
import com.anzhiyu.yuyucode.android.ui.session.buildWorkGroupSummary
import com.anzhiyu.yuyucode.android.ui.session.collectTurnFileChanges
import com.anzhiyu.yuyucode.kit.client.WorkflowNote
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.latestRound
import com.anzhiyu.yuyucode.kit.model.workflowStep
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** A step's own session. The conversation the workflow came from does a step of some; that one is no step's own. */
internal fun TaskView.stepSession(stepId: String): String? =
    (latestRound(stepId)?.sessionId ?: summary.steps.firstOrNull { it.id == stepId }?.sessionId)
        ?.takeIf { it != from?.sessionId }

/** The active step session a workflow note goes to, and the computer running it when different. */
internal data class StepSessionTarget(
    val sessionId: String,
    val hostId: String? = null,
)

/**
 * The session a note for the step at work goes to: with none at work or waiting for an answer
 * there, or no conversation behind the workflow, the workflow keeps it for the steps to come as well.
 */
internal fun tellsSession(view: TaskView): StepSessionTarget? {
    if (view.from == null || !view.summary.isActiveWorkflowTask) return null
    val step = view.summary.workflowStep?.takeIf { it.state == StepState.RUNNING || it.state == StepState.NEEDS_YOU }
        ?: return null
    val hostId = step.hostId?.takeIf { it.isNotBlank() }
    val sessionId = step.sessionId?.takeIf { it.isNotBlank() && (hostId != null || it != view.from?.sessionId) }
        ?: return null
    return StepSessionTarget(sessionId = sessionId, hostId = hostId)
}

/**
 * Asks the computer a pending workflow note went to whether it arrived, once that computer is
 * online: [host] when `unsure.hostId` is null, or the paired computer named by `unsure.hostId`.
 */
@Composable
internal fun CheckWorkflowNote(app: AppModel, host: HostModel, note: WorkflowNote) {
    val typed = key(note) { note.state.collectAsState().value }
    val unsure = typed.unsure
    val remoteHostId = unsure?.hostId?.takeIf { it.isNotBlank() && it != host.id }
    val hosts by app.state.collectSliceAsState { it.hosts }
    val targetHost = if (remoteHostId != null) {
        hosts.firstOrNull { it.id == remoteHostId }
    } else {
        host
    }
    val online = targetHost != null && key(targetHost) { rememberOnline(targetHost) }
    LaunchedEffect(note, targetHost, online, unsure?.requestId, typed.sending) {
        if (targetHost != null && online) note.check(targetHost.client)
    }
}

/** What a step did with one kind of tool. */
private class StepWork(val icon: YuyuIcon, val text: String, val added: Int, val removed: Int)

private val COUNTED = setOf(
    ToolEntry.Kind.READ, ToolEntry.Kind.SEARCH, ToolEntry.Kind.FETCH, ToolEntry.Kind.EDIT, ToolEntry.Kind.EXECUTE,
)

/** Files moved and deleted count as changed. */
private val ToolEntry.countedAs: ToolEntry.Kind
    get() = if (toolKind == ToolEntry.Kind.DELETE || toolKind == ToolEntry.Kind.MOVE) ToolEntry.Kind.EDIT else toolKind

private val ToolEntry.file: String
    get() = locations.firstOrNull()?.path ?: content.firstNotNullOfOrNull { (it as? ToolContent.Diff)?.path } ?: id

private fun workOf(entries: List<ThreadEntry>): List<StepWork> {
    val done = entries.filterIsInstance<ThreadEntry.Tool>().filter {
        it.entry.status == ToolEntry.Status.COMPLETED || it.entry.status == ToolEntry.Status.CANCELLED
    }
    return done.filter { it.entry.countedAs in COUNTED }.groupBy { it.entry.countedAs }.map { (kind, tools) ->
        // A file read or changed twice is one file.
        val counted = if (kind == ToolEntry.Kind.READ || kind == ToolEntry.Kind.EDIT) tools.distinctBy { it.entry.file } else tools
        val lines = if (kind == ToolEntry.Kind.EDIT) collectTurnFileChanges(tools.map { it.entry }) else emptyList()
        StepWork(toolKindIcon(kind), buildWorkGroupSummary(counted).primaryText, lines.sumOf { it.added }, lines.sumOf { it.removed })
    }
}

/** What the user told the step in its session, without what Yuyu Code or another session sent there. */
private fun saidIn(entries: List<ThreadEntry>): List<String> = entries.mapNotNull { entry ->
    val message = (entry as? ThreadEntry.User)?.entry ?: return@mapNotNull null
    if (message.kettu == true || message.kettuEvent != null || message.approval == true || message.from != null) return@mapNotNull null
    message.content.mapNotNull { (it as? UserContent.Text)?.text }.joinToString("\n").trim().takeIf { it.isNotEmpty() }
}

/**
 * The unfolded part of a step's card: what it did, its earlier rounds, what the user told it, and
 * the way into its session. What the session did is counted while the card is open and once all of
 * it is here, for a count of a part would be wrong.
 */
@Composable
internal fun StepFacts(
    row: StepRow,
    view: TaskView,
    host: HostModel,
    hostById: (String) -> HostModel?,
    openSession: (String?, String) -> Unit,
) {
    val sessionId = view.stepSession(row.id)
    val target = if (row.hostId.isNullOrBlank()) host else hostById(row.hostId)
    val online = target != null && rememberOnline(target)
    val session = remember(target, sessionId) { if (target != null) sessionId?.let(target::sessionModel) else null }
    if (session != null && online) DisposableEffect(session) { onDispose(session.retainScreen()) }
    val state = session?.state?.collectAsState()?.value
    val entries = state?.takeIf { it.isThreadLive }?.entries.orEmpty()
    val whole = state != null && !state.hasOlder
    val work by produceState(emptyList<StepWork>(), entries, whole) {
        value = if (whole) withContext(Dispatchers.Default) { workOf(entries) } else emptyList()
    }
    val rounds = remember(view.rounds, row.id) { view.rounds.filter { it.stepId == row.id } }
    val said = remember(entries, rounds, view.notes) {
        // What was said between two steps goes with the one that began after it.
        val start = rounds.firstOrNull()?.startedAt ?: Double.MAX_VALUE
        val from = view.rounds.mapNotNull { it.endedAt }.filter { it <= start }.maxOrNull() ?: 0.0
        val to = rounds.lastOrNull()?.endedAt ?: Double.MAX_VALUE
        rounds.mapNotNull { round -> round.sentBack?.takeIf { it.by == "person" }?.note?.trim()?.takeIf { it.isNotEmpty() } } +
            view.notes.filter { it.at in from..to }.map { it.text } + saidIn(entries)
    }
    val earlier = rounds.dropLast(1)
    Column(Modifier.fillMaxWidth()) {
        if (work.isNotEmpty() || earlier.isNotEmpty()) {
            Column(Modifier.padding(top = 9.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (one in work) WorkRow(one)
                for (round in earlier) RoundRow(round, view, openSession)
            }
        }
        for (words in said) Said(words)
        if (sessionId != null) {
            // The words are lower than the space a finger needs, part of which is the card's own padding.
            WorkflowTextButton(
                YuyuStrings.t("See this step’s conversation"), { openSession(row.hostId, sessionId) },
                Modifier.padding(top = 2.dp).layout { button, constraints ->
                    val placed = button.measure(constraints)
                    layout(placed.width, placed.height - 8.dp.roundToPx()) { placed.placeRelative(0, 0) }
                },
                goes = true,
            )
        }
    }
}

@Composable
private fun WorkRow(work: StepWork) {
    val colors = Palette.colors
    val lines = cardText(14.0, 20.0).tabular
    Row(
        Modifier.heightIn(min = 28.dp).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(work.icon, size = 16.dp, tint = colors.ink3)
        Text(work.text, Modifier.weight(1f, fill = false), style = cardText(14.5, 20.0).tabular, color = colors.ink2)
        if (work.added + work.removed > 0) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("+${work.added}", style = lines, color = colors.added)
                Text("\u2212${work.removed}", style = lines, color = colors.removed)
            }
        }
    }
}

/** A round before the last one: how it ended and how long it took. */
@Composable
private fun RoundRow(round: RoundView, view: TaskView, openSession: (String?, String) -> Unit) {
    val colors = Palette.colors
    val session = round.sessionId?.takeIf { it != view.from?.sessionId }
    val sentBack = view.rounds.any { it.sentBack?.roundId == round.id }
    val started = round.startedAt
    val ended = round.endedAt
    Row(
        Modifier.heightIn(min = 28.dp).then(
            if (session != null) Modifier.clickable(role = Role.Button) { openSession(round.hostId, session) }
            else Modifier.semantics(mergeDescendants = true) {},
        ),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(YuyuIcon.History, size = 16.dp, tint = colors.ink3)
        Text(
            listOfNotNull(
                YuyuStrings.tf("Round %lld", round.n),
                if (sentBack) YuyuStrings.t("Sent back (workflow)")
                else round.outcome?.takeIf { it.isNotBlank() }?.let { view.workflow.outcomeName(round.stepId, it, workflowLocale) },
                if (started != null && ended != null) tookText(ended - started) else null,
            ).joinToString(" · "),
            Modifier.weight(1f, fill = false), style = cardText(14.5, 20.0).tabular, color = colors.ink2,
            maxLines = if (largeText()) 3 else 1, overflow = TextOverflow.Ellipsis,
        )
        if (session != null) YuyuIconView(YuyuIcon.ChevronRight, size = 12.dp, tint = colors.faint)
    }
}

/** Something the user told the step, at the right as in a conversation. */
@Composable
private fun Said(words: String) {
    val colors = Palette.colors
    Box(Modifier.fillMaxWidth().padding(start = 40.dp, top = 9.dp), contentAlignment = Alignment.CenterEnd) {
        SelectionContainer {
            Text(
                words, Modifier.background(colors.subtle, RoundedCornerShape(16.dp)).padding(horizontal = 13.dp, vertical = 7.dp),
                style = cardText(15.0, 22.0), color = colors.ink,
            )
        }
    }
}
