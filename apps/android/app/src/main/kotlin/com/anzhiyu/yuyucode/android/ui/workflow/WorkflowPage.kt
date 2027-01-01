package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.YuyuRaise
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.yuyuRaised
import com.anzhiyu.yuyucode.android.ui.tasks.TaskKeptWorktrees
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry.Deliverable
import com.anzhiyu.yuyucode.kit.model.TaskKeptWorktree
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.WorkflowTaskInterruption
import com.anzhiyu.yuyucode.kit.model.latestRound
import com.anzhiyu.yuyucode.kit.model.resolveWorkflowTaskInterruption

/** The width past which a page's cards are too long to read. */
private val WIDEST = 720.dp

/**
 * A workflow's page: its name and where it came from, what is missing of that conversation, how it
 * stands, then [steps] as cards or a chart and what belongs to none of them. The summary every list
 * holds is enough to draw it, so it shows at once and also while its computer is away.
 */
@Composable
internal fun WorkflowPage(
    task: TaskSummary,
    view: TaskView?,
    lists: HostUiState,
    source: SourceState,
    away: Boolean,
    nowMs: Long,
    lack: SourceLack?,
    /** What helps with that is under way. */
    mending: Boolean,
    mend: (SourceLack.Remedy) -> Unit,
    /** Null once it ended and while it cannot be reached. */
    stop: (() -> Unit)?,
    /** It was asked to stop and has not answered. */
    stopping: Boolean,
    /** Goes on where it was stopped. Null while it cannot. */
    resume: (() -> Unit)?,
    /** It was asked to go on and has not answered. */
    resuming: Boolean,
    /** Why it did not go on. */
    resumeFailure: String?,
    chart: Boolean,
    /** Null while its arrows are not known, so that there is no chart to go to. */
    onChart: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    steps: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.widthIn(max = WIDEST).fillMaxWidth()) {
        PageHead(task, source.origin(task, view, lists, nowMs), away)
        // No conversation holds what was asked of it.
        if (source == SourceState.None && view != null) Asked(view)
        if (lack != null) SourceNotice(lack, mending, mend, Modifier.padding(start = 12.dp, end = 12.dp, bottom = 10.dp))
        StandCard(stand(task, view, source, lists, away, nowMs), resumeFailure) {
            if (stop != null) StandPill(YuyuStrings.t("Stop"), stop, stopping, spoken = YuyuStrings.t("Stop workflow"))
            else if (resume != null) StandPill(YuyuStrings.t("Continue"), resume, resuming)
        }
        if (onChart != null) PageSegment(chart, onChart, Modifier.padding(start = 12.dp, end = 12.dp, top = 18.dp))
        Column(Modifier.fillMaxWidth().padding(top = 16.dp), content = steps)
    }
}

/** Where a workflow came from and when it started, under its name. */
private fun SourceState.origin(task: TaskSummary, view: TaskView?, lists: HostUiState, nowMs: Long): String {
    val from = when {
        session != null -> YuyuStrings.tf("From %@ (workflow)", name)
        this == SourceState.Missing -> YuyuStrings.t("No source recorded")
        this == SourceState.Deleted -> YuyuStrings.t("Original conversation deleted")
        else -> view?.workflow?.text(workflowLocale)?.first ?: task.workflowName
    }
    return listOf(from, startedText(lists.phoneTime(task.createdAt), nowMs)).filter { it.isNotBlank() }.joinToString(" · ")
}

@Composable
private fun PageHead(task: TaskSummary, origin: String, away: Boolean) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        WorkflowTile(56.dp, raised = true) { WorkflowRing(task, 30.dp, away = away, stroke = 1.6f) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                task.title, Modifier.semantics { heading() }, style = cardText(22.0, 29.0, FontWeight.Bold),
                color = colors.ink, maxLines = 4, overflow = TextOverflow.Ellipsis,
            )
            Text(
                origin, style = cardText(14.5, 20.0).tabular, color = colors.ink2, maxLines = if (largeText()) 4 else 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** What was asked, for a workflow that came from no conversation: folded until it is read. */
@Composable
private fun Asked(view: TaskView) {
    val colors = Palette.colors
    val shape = workflowCardShape(20.dp)
    var whole by rememberSaveable(view.id) { mutableStateOf(false) }
    var folded by remember(view.id) { mutableStateOf(false) }
    Column(
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 10.dp).fillMaxWidth().background(colors.card, shape)
            .border(0.5.dp, colors.line, shape).padding(start = 16.dp, end = 16.dp, top = 13.dp, bottom = 14.dp),
    ) {
        SelectionContainer {
            Text(
                view.text.trim(), style = cardText(15.0, 22.0), color = colors.ink,
                maxLines = if (whole) Int.MAX_VALUE else 6, overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!whole) folded = it.hasVisualOverflow },
            )
        }
        if (folded && !whole) WorkflowTextButton(YuyuStrings.t("Show more"), { whole = true })
        view.pace?.let { pace ->
            YuyuTag(
                paceName(pace), color = colors.ink2, background = colors.subtle,
                modifier = Modifier.padding(top = if (folded && !whole) 0.dp else 8.dp),
            )
        }
    }
}

/**
 * How a workflow stands: what it does, large enough to read at a glance, between a word before it
 * and a line under it.
 */
private class Stand(val small: String, val big: String, val line: String, val tone: Tone = Tone.Plain) {
    enum class Tone { Plain, Waits, Stuck }
}

private fun stand(
    task: TaskSummary,
    view: TaskView?,
    source: SourceState,
    lists: HostUiState,
    away: Boolean,
    nowMs: Long,
): Stand {
    val ended = task.endedAt ?: view?.rounds?.mapNotNull { it.endedAt }?.maxOrNull()
    val endedWords = ended?.let { endedText(lists.phoneTime(it), nowMs) }
    val step = task.currentStep(view) ?: task.title
    fun line(note: String?, done: Boolean = false) = listOfNotNull(
        if (done) YuyuStrings.tf("%lld steps", task.steps.size)
        else YuyuStrings.tf("Step %lld of %lld", task.stepNumber, task.steps.size),
        note,
    ).joinToString(" · ")
    return when (task.status) {
        TaskStatus.CANCELLED, TaskStatus.DROPPED -> {
            val made = view?.deliverables?.isNotEmpty() == true || task.steps.any { it.state == StepState.DONE }
            val stopped = task.status == TaskStatus.CANCELLED
            Stand(
                YuyuStrings.t(if (stopped) "Stopped at" else "Ended early at"), step,
                line(if (stopped && made) YuyuStrings.t("everything made is kept") else endedWords),
            )
        }
        TaskStatus.DONE -> Stand(
            YuyuStrings.t(if (ended != null) "Done, took" else "Workflow"),
            if (ended != null) tookText(ended - task.createdAt) else YuyuStrings.t("All done"),
            line(
                when (source) {
                    is SourceState.Here -> YuyuStrings.t("back in the original conversation")
                    is SourceState.Archived, SourceState.Deleted, SourceState.Missing ->
                        YuyuStrings.t("the result stays here for now")
                    else -> endedWords
                },
                done = true,
            ),
        )
        else -> if (away) {
            Stand(YuyuStrings.t("Working before it went offline"), step, line(YuyuStrings.t("Progress unknown for now")))
        } else {
            Stand(
                YuyuStrings.t(if (task.error) "Stuck" else if (task.needsYou) "Needs you" else "Working on"), step,
                line(sinceText(lists.phoneTime(task.createdAt), nowMs.toDouble())),
                if (task.error) Stand.Tone.Stuck else if (task.needsYou) Stand.Tone.Waits else Stand.Tone.Plain,
            )
        }
    }
}

/** Where a stopped workflow can go on, when its computer knows how. */
internal fun TaskSummary.resumesAt(view: TaskView?, lists: HostUiState): WorkflowTaskInterruption? {
    if (status != TaskStatus.CANCELLED || view?.status != TaskStatus.CANCELLED) return null
    return resolveWorkflowTaskInterruption(
        this, view, lists.effectiveVersion, workflowLocale, lists.unsupportedTaskMethods, allowStopped = true,
    )?.takeIf { it.continueAction != null }
}

@Composable
private fun StandCard(stand: Stand, failure: String?, pill: @Composable () -> Unit) {
    val colors = Palette.colors
    val shape = workflowCardShape(24.dp)
    val card = Modifier.padding(horizontal = 12.dp).fillMaxWidth().background(colors.card, shape)
        .border(0.5.dp, colors.line, shape).padding(start = 18.dp, end = 16.dp, top = 14.dp, bottom = 15.dp)
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier.semantics(mergeDescendants = true) {}) {
            Text(
                stand.small, style = cardText(13.0, 18.0),
                color = when (stand.tone) {
                    Stand.Tone.Plain -> colors.ink3
                    Stand.Tone.Waits -> colors.att
                    Stand.Tone.Stuck -> colors.danger
                },
            )
            Text(
                stand.big, style = cardText(30.0, 38.0, FontWeight.SemiBold).tabular, color = colors.ink, maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(stand.line, style = cardText(14.5, 20.0).tabular, color = colors.ink2)
            if (failure != null) {
                Text(failure, Modifier.padding(top = 4.dp), style = cardText(13.0, 18.0), color = colors.danger)
            }
        }
    }
    if (largeText()) {
        Column(card, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            words(Modifier.fillMaxWidth())
            pill()
        }
    } else {
        Row(card, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            words(Modifier.weight(1f))
            pill()
        }
    }
}

@Composable
private fun StandPill(text: String, act: () -> Unit, busy: Boolean, spoken: String = text) {
    WorkflowButton(
        text, act, Modifier.widthIn(min = 69.dp).semantics { contentDescription = spoken },
        look = WorkflowButtonLook.Quiet, radius = 19.dp, busy = busy,
    )
}

/** What belongs to no step: what the workflow made besides its steps' documents, and what it left on the computer. */
@Composable
internal fun WorkflowLeftovers(view: TaskView, opener: OutputOpener, remove: (TaskKeptWorktree) -> Unit) {
    val shown = view.workflow.steps.mapNotNull { view.latestRound(it.id)?.document?.artifactId }
    val made = view.deliverables.orEmpty().filter { (it as? Deliverable.Document)?.artifactId !in shown }
    val branch = view.summary.branch?.takeIf { view.status != TaskStatus.RUNNING && it.isNotBlank() }
    if (made.isNotEmpty() || branch != null) {
        YuyuSectionHeader(YuyuStrings.t("What it made"))
        WorkflowOutputs(made, branch, opener, Modifier.padding(horizontal = 12.dp), raised = true)
    }
    val kept = view.keptWorktrees.orEmpty()
    if (kept.isNotEmpty()) {
        Box(Modifier.padding(start = 12.dp, end = 12.dp, top = 14.dp)) {
            TaskKeptWorktrees(kept, rememberOnline(opener.host), remove)
        }
    }
}

/** The page's two views of its steps. */
@Composable
private fun PageSegment(chart: Boolean, onChart: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val haptics = rememberYuyuHaptics()
    val slide by animateFloatAsState(
        if (chart) 1f else 0f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow), label = "pageSegment",
    )
    val half: @Composable (Boolean) -> Unit = { which ->
        val on = which == chart
        Box(
            Modifier.selectable(on, remember { MutableInteractionSource() }, indication = null, role = Role.Tab) {
                if (!on) {
                    haptics.segmentTick()
                    onChart(which)
                }
            }.padding(horizontal = 8.dp, vertical = 5.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                YuyuStrings.t(if (which) "Flowchart" else "Timeline"), textAlign = TextAlign.Center,
                style = cardText(15.0, 20.0, if (on) FontWeight.SemiBold else FontWeight.Medium),
                color = if (on) Palette.colors.ink else Palette.colors.ink2,
            )
        }
    }
    Layout(
        content = {
            Box(Modifier.yuyuRaised(YuyuRaise.Card, CircleShape, fill = Palette.colors.raised, borderColor = Color.Transparent))
            half(false)
            half(true)
        },
        modifier = modifier.fillMaxWidth().selectableGroup().background(Palette.colors.selected, CircleShape).padding(3.dp),
    ) { (thumb, one, two), constraints ->
        val width = constraints.maxWidth / 2
        val height = maxOf(one.minIntrinsicHeight(width), two.minIntrinsicHeight(width), 34.dp.roundToPx())
        val cell = Constraints.fixed(width, height)
        val placed = listOf(thumb, one, two).map { it.measure(cell) }
        layout(width * 2, height) {
            placed[0].placeRelative((width * slide).toInt(), 0)
            placed[1].placeRelative(0, 0)
            placed[2].placeRelative(width, 0)
        }
    }
}
