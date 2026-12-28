package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.SegmentStepState
import com.anzhiyu.yuyucode.android.ui.home.cards.listClock
import com.anzhiyu.yuyucode.android.ui.home.toSegmentStates
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry.Deliverable
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.canStopImmediately
import com.anzhiyu.yuyucode.kit.model.conclusion
import com.anzhiyu.yuyucode.kit.model.firstLine
import com.anzhiyu.yuyucode.kit.model.waitsToReturn
import kotlinx.coroutines.launch

/**
 * What a conversation knows of a workflow it handed work to: from the lists and the workflow
 * itself or, once that is gone, from the entry its result left in the conversation.
 */
@Immutable
internal class WorkflowReturn(
    val standing: Standing,
    val title: String,
    val ring: List<SegmentStepState>,
    /** The step it is at or stopped at, by number and name. */
    val at: Int,
    val total: Int,
    /** How far it ever got, which may be past the step it stopped at. */
    val reached: Int = at,
    val step: String? = null,
    val waits: Boolean = false,
    val stuck: Boolean = false,
    val endedAt: Double? = null,
    val took: Double? = null,
    val conclusion: String? = null,
    /** What it made; null while that is not known. */
    val outputs: List<Deliverable>? = null,
    val branch: String? = null,
    /** Nothing goes on by itself with the result. */
    val held: Boolean = false,
    /** It ended, but its result has not come back here. */
    val waitsToReturn: Boolean = false,
) {
    enum class Standing { Running, Stopped, Dropped, Done }

    /**
     * False when it was stopped before anything came of it: a first step at work for longer, or nobody knows how long,
     * may have done something.
     */
    val left: Boolean
        get() = !(standing == Standing.Stopped && reached <= 1 && outputs?.isEmpty() == true && took != null && took < 120_000)
}

/** [archivedAt] is when this conversation was archived, if it is; [phoneTime] is its computer's clock on this phone's. */
internal fun workflowReturn(
    task: TaskSummary,
    view: TaskView?,
    delivery: TaskDeliveryEntry?,
    away: Boolean,
    archivedAt: Double?,
    phoneTime: (Double) -> Double,
): WorkflowReturn {
    val outputs = delivery?.deliverables ?: view?.deliverables
    return WorkflowReturn(
        standing = when (task.status) {
            TaskStatus.RUNNING, TaskStatus.UNKNOWN -> WorkflowReturn.Standing.Running
            TaskStatus.CANCELLED -> WorkflowReturn.Standing.Stopped
            TaskStatus.DROPPED -> WorkflowReturn.Standing.Dropped
            TaskStatus.DONE -> WorkflowReturn.Standing.Done
        },
        title = task.title.ifBlank { task.workflowName },
        ring = task.toSegmentStates(away),
        at = task.stepNumber,
        total = task.steps.size,
        reached = task.at ?: 1,
        step = task.currentStep(view),
        waits = task.needsYou,
        stuck = task.error,
        endedAt = phoneTime(task.endedAt ?: task.updatedAt),
        took = delivery?.durationMs?.takeIf { it > 0 } ?: task.endedAt?.let { it - task.createdAt },
        conclusion = firstLine(delivery?.conclusion) ?: view?.conclusion,
        outputs = outputs,
        branch = task.branch?.takeIf { outputs?.isNotEmpty() == true },
        held = delivery?.heldForUser == true,
        waitsToReturn = delivery == null && task.waitsToReturn(archivedAt),
    )
}

/** The workflow itself is gone, or in no list here. */
internal fun workflowReturn(delivery: TaskDeliveryEntry): WorkflowReturn {
    val standing = when (delivery.status) {
        TaskDeliveryEntry.Status.DONE -> WorkflowReturn.Standing.Done
        TaskDeliveryEntry.Status.DROPPED -> WorkflowReturn.Standing.Dropped
        TaskDeliveryEntry.Status.CANCELLED -> WorkflowReturn.Standing.Stopped
    }
    val done = standing == WorkflowReturn.Standing.Done
    return WorkflowReturn(
        standing = standing,
        title = delivery.title,
        ring = List(delivery.steps.coerceAtLeast(1)) { if (done) SegmentStepState.Done else SegmentStepState.Pending },
        at = delivery.steps,
        total = delivery.steps,
        took = delivery.durationMs.takeIf { it > 0 },
        conclusion = firstLine(delivery.conclusion),
        outputs = delivery.deliverables,
        held = delivery.heldForUser == true,
    )
}

/** What the buttons of that card do; one that is null is not there. */
@Immutable
internal class WorkflowReturnActs(
    val open: () -> Unit,
    val result: () -> Unit,
    val stop: (() -> Unit)? = null,
    val restart: (() -> Unit)? = null,
    val chat: (() -> Unit)? = null,
    /** Whether the computer can take them now; what only opens a page always works. */
    val taken: Boolean = true,
    /** One of them is on its way. */
    val busy: Boolean = false,
)

/**
 * The card a conversation keeps of the workflow it handed work to: at work, stopped with what it
 * made, or back with its result. It starts no turn, and the conversation goes on beside it.
 */
@Composable
internal fun WorkflowReturnFace(
    run: WorkflowReturn,
    acts: WorkflowReturnActs,
    opener: OutputOpener,
    modifier: Modifier = Modifier,
    away: Boolean = false,
    /** Nothing was made yet, so it stops without a question. */
    quick: Boolean = false,
    extra: @Composable ColumnScope.() -> Unit = {},
) {
    val mark: @Composable () -> Unit = { WorkflowRing(run.ring, 19.dp) }
    when (run.standing) {
        WorkflowReturn.Standing.Running -> WorkflowCard(
            YuyuStrings.t("Handed to a workflow"), run.title, modifier, mark = mark,
            end = { short -> Progress(run, away, short) },
        ) {
            if (!away) CardFooter {
                Box(Modifier.weight(1f)) {
                    if (acts.stop != null) {
                        WorkflowTextButton(
                            YuyuStrings.t(if (quick) "Started by mistake? Stop" else "Stop…"), acts.stop,
                            quiet = true, enabled = acts.taken, busy = acts.busy,
                        )
                    }
                }
                WorkflowTextButton(YuyuStrings.t("Open"), acts.open, goes = true)
            }
        }
        WorkflowReturn.Standing.Stopped, WorkflowReturn.Standing.Dropped -> Ended(run, acts, opener, modifier, mark)
        WorkflowReturn.Standing.Done ->
            if (run.waitsToReturn) {
                WorkflowCard(
                    YuyuStrings.t("Workflow done"), YuyuStrings.t("Restore this conversation to get the result"),
                    modifier, mark = mark,
                )
            } else {
                Returned(run, acts, opener, modifier, mark, extra)
            }
    }
}

@Composable
private fun Progress(run: WorkflowReturn, away: Boolean, short: Boolean) {
    val colors = Palette.colors
    val count = "${run.at}/${run.total}"
    when {
        away -> WorkflowPill(YuyuStrings.tf("Was at %lld/%lld", run.at, run.total))
        run.stuck -> WorkflowPill(YuyuStrings.t("Stuck") + " " + count, colors.danger)
        run.waits -> WorkflowPill(YuyuStrings.t("Needs you") + " " + count, colors.att)
        else -> WorkflowPill(if (short || run.step == null) count else run.step + " " + count, running = true)
    }
}

/** "Stopped at step 2, “Implement” · Just now" */
@Composable
private fun stoppedAt(run: WorkflowReturn): String {
    val now = listClock()
    return listOfNotNull(
        if (run.step == null) YuyuStrings.tf("Stopped at step %lld", run.at)
        else YuyuStrings.tf("Stopped at step %lld, “%@”", run.at, run.step),
        run.endedAt?.let { endedText(it, now) },
    ).joinToString(" · ")
}

@Composable
private fun Ended(
    run: WorkflowReturn,
    acts: WorkflowReturnActs,
    opener: OutputOpener,
    modifier: Modifier,
    mark: @Composable () -> Unit,
) {
    val early = run.standing == WorkflowReturn.Standing.Dropped
    WorkflowCard(
        YuyuStrings.t(if (early) "Workflow ended early" else "Workflow stopped"),
        if (run.left) stoppedAt(run) else YuyuStrings.t("Stopped right away. Nothing was made."),
        modifier, mark = mark,
    ) {
        if (run.left) {
            CardSentence(
                run.conclusion?.takeIf { early }
                    ?: YuyuStrings.t("Everything made is kept, and you can keep chatting here."),
                Modifier.padding(top = 11.dp),
            )
            Outputs(run, opener)
            AnswerRow(Modifier.fillMaxWidth().padding(top = 14.dp), spacing = 10.dp) {
                WorkflowButton(YuyuStrings.t("Open record"), acts.open, Modifier.weight(1f))
                if (acts.restart != null) {
                    WorkflowButton(
                        YuyuStrings.t("Start again"), acts.restart, Modifier.weight(1f),
                        enabled = acts.taken, busy = acts.busy,
                    )
                }
            }
        } else if (acts.restart != null) {
            CardFooter {
                WorkflowTextButton(YuyuStrings.t("Start again"), acts.restart, enabled = acts.taken, busy = acts.busy)
            }
        }
    }
}

@Composable
private fun Returned(
    run: WorkflowReturn,
    acts: WorkflowReturnActs,
    opener: OutputOpener,
    modifier: Modifier,
    mark: @Composable () -> Unit,
    extra: @Composable ColumnScope.() -> Unit,
) {
    WorkflowCard(
        YuyuStrings.t("Workflow returned"), run.took?.let { YuyuStrings.tf("Took %@", tookText(it)) }, modifier, mark = mark,
    ) {
        Text(
            run.title, Modifier.padding(top = 12.dp), style = cardText(16.0, 22.0, FontWeight.SemiBold),
            color = Palette.colors.ink,
        )
        CardSentence(
            run.conclusion ?: YuyuStrings.tf("All %lld steps are done", run.total), Modifier.padding(top = 3.dp),
        )
        Outputs(run, opener)
        AnswerRow(Modifier.fillMaxWidth().padding(top = 14.dp), spacing = 10.dp) {
            if (acts.chat != null) {
                WorkflowButton(YuyuStrings.t("Continue chatting"), acts.chat, Modifier.weight(1f), enabled = acts.taken)
            }
            WorkflowButton(
                YuyuStrings.t("View result"), acts.result, Modifier.weight(1f).mainAnswer(), look = WorkflowButtonLook.Main,
            )
        }
        if (run.held) CardFinePrint(YuyuStrings.t("Nothing else starts until you say so"))
        extra()
    }
}

@Composable
private fun Outputs(run: WorkflowReturn, opener: OutputOpener) {
    if (!run.outputs.isNullOrEmpty()) {
        WorkflowOutputs(run.outputs, run.branch, opener, Modifier.padding(top = 12.dp))
    }
}

/**
 * The card of one workflow in its conversation, kept current with its computer. [entry] is what its
 * result left there, [restart] goes back to the suggestion it started from, and [chat] goes on with
 * the result; a conversation that takes neither has no button for it.
 */
@Composable
internal fun WorkflowReturnCard(
    app: AppModel,
    opener: OutputOpener,
    taskId: String,
    entry: TaskDeliveryEntry?,
    archivedAt: Double?,
    modifier: Modifier = Modifier,
    restart: (suspend () -> Unit)? = null,
    chat: (() -> Unit)? = null,
) {
    val host = opener.host
    val state by host.state.collectAsState()
    val ref = TaskRef(host.id, taskId)
    val task = state.tasks.firstOrNull { it.id == taskId }
    val away = rememberReach(host).away
    val online = rememberOnline(host)
    var view by remember(ref) { mutableStateOf(app.taskScreenState.stateFor(ref)?.cachedView) }
    var asks by remember(ref) { mutableStateOf(false) }
    var busy by remember(ref) { mutableStateOf(false) }
    val stopping by host.stoppingWorkflows.collectAsState()
    val scope = rememberCoroutineScope()
    val written = entry?.written
    LaunchedEffect(ref, task?.updatedAt, online, entry == null) {
        if (!online || task == null || entry != null) return@LaunchedEffect
        runCatchingActive { host.client.task(taskId) }.onSuccess {
            view = it
            app.taskScreenState.saveView(ref, it)
        }
    }

    fun act(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            runCatchingActive { block() }
                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Something went wrong")) }
            busy = false
        }
    }

    val run = when {
        task != null -> workflowReturn(task, view, entry, away, archivedAt, state::phoneTime)
        entry != null -> workflowReturn(entry)
        else -> return
    }
    val quick = online && task != null && view?.summary?.updatedAt == task.updatedAt && view?.canStopImmediately == true
    val open = { opener.navigate(AppRoute.Task(ref)) }
    WorkflowReturnFace(
        run,
        WorkflowReturnActs(
            open = open,
            result = {
                val document = run.outputs?.firstNotNullOfOrNull { it as? Deliverable.Document }
                if (document != null) opener.open(document) else open()
            },
            stop = if (archivedAt != null) null else {
                {
                    if (!quick) asks = true else act {
                        // The first step may have made something since the card was drawn.
                        val now = host.client.task(taskId)
                        view = now
                        if (now.canStopImmediately) host.stopWorkflow(taskId)
                        else if (now.status == TaskStatus.RUNNING) asks = true
                    }
                }
            },
            restart = restart?.let { { act(it) } },
            chat = chat,
            taken = online && archivedAt == null,
            busy = busy || taskId in stopping,
        ),
        opener, modifier, away = away, quick = quick,
    ) {
        if (written != null) WrittenWorkflow(entry, written, opener, Modifier.padding(top = 14.dp))
    }
    if (asks && online && task?.isActiveWorkflowTask == true) {
        val dismiss = { asks = false }
        WorkflowStopDialog(
            task, view, onDismiss = dismiss, back = dismiss,
            onStop = {
                asks = false
                act { host.stopWorkflow(taskId) }
            },
        )
    }
}
