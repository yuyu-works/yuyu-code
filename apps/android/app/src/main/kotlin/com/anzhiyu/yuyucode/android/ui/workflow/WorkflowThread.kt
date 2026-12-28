package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.latestWorkflow

/**
 * The workflows one conversation handed work to. Each has one place in its thread: the suggestion it
 * started from, or, for one that was suggested nowhere in it, what its result left.
 */
@Stable
internal class WorkflowThread(
    private val app: AppModel,
    private val opener: OutputOpener,
    private val model: SessionModel,
    private val state: SessionUiState,
    private val runs: Map<String, TaskSummary>,
    /** The workflow the bar leads to, while it runs or its result still has to come back. */
    val latest: TaskSummary?,
    /** When the conversation was archived, if it is. */
    private val archivedAt: Double?,
) {
    private val suggested: Set<String> =
        state.suggestions.mapNotNullTo(hashSetOf()) { it.started?.taskId?.takeIf(runs::containsKey) }

    private val WorkflowSuggestion.started: WorkflowSuggestion.Answer.Started?
        get() = answer as? WorkflowSuggestion.Answer.Started

    /** A suggestion to answer, or in its place the workflow it started. [writes] is whether the page has a composer. */
    @Composable
    fun Suggested(suggestion: WorkflowSuggestion, writes: Boolean) {
        val task = suggestion.started?.taskId
        if (task != null && task in suggested) {
            Returned(task, delivered(task), writes) { model.reconsiderWorkflow(suggestion.id) }
        } else {
            SuggestionCard(
                suggestion, opener.host, model,
                failure = state.answers.failure(ThreadRequest.WorkflowProposal(suggestion)),
                archived = archivedAt != null, navigate = opener.navigate, modifier = Place,
                change = if (writes) model::focusComposer else null,
            )
        }
    }

    /** What the result of a workflow left in the thread, unless its suggestion shows that already. */
    @Composable
    fun Delivered(entry: TaskDeliveryEntry, writes: Boolean) {
        if (entry.taskId !in suggested) Returned(entry.taskId, entry, writes)
    }

    @Composable
    private fun Returned(
        task: String,
        entry: TaskDeliveryEntry?,
        writes: Boolean,
        restart: (suspend () -> Unit)? = null,
    ) = WorkflowReturnCard(
        app, opener, task, entry, archivedAt, Place, restart = restart,
        chat = if (writes) ({ model.offerDraft(YuyuStrings.t("What should I check next?")) }) else null,
    )

    private fun delivered(task: String): TaskDeliveryEntry? =
        state.entries.asReversed().asSequence().filterIsInstance<ThreadEntry.TaskDelivery>()
            .map { it.entry }.firstOrNull { it.taskId == task }

    private companion object {
        val Place = Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
    }
}

@Composable
internal fun rememberWorkflowThread(
    app: AppModel,
    opener: OutputOpener,
    model: SessionModel,
    state: SessionUiState,
    lists: HostUiState,
): WorkflowThread {
    val id = state.ref.sessionId
    val runs = remember(lists.tasks, id) { lists.tasks.filter { it.from?.sessionId == id }.associateBy { it.id } }
    val archivedAt = lists.sessionArchivedAt(id) ?: state.summary?.archivedAt
    val latest = remember(runs, archivedAt) { latestWorkflow(runs.values, id, archivedAt) }
    return WorkflowThread(app, opener, model, state, runs, latest, archivedAt)
}
