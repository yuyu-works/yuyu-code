package com.anzhiyu.yuyucode.android.ui.overview

import kotlinx.coroutines.CancellationException

/** Action rendered at the trailing edge of an Overview Live Work row. */
internal enum class OverviewLiveJobRowAction {
    Resume,
    CancelWorkflow,
    Stop,
    None,
}

/** Resolves the trailing action for an Overview Live Work row. */
internal fun resolveOverviewLiveJobRowAction(
    kind: OverviewLiveJobKind,
    canResume: Boolean,
    canStop: Boolean,
): OverviewLiveJobRowAction = when {
    canResume -> OverviewLiveJobRowAction.Resume
    canStop && kind == OverviewLiveJobKind.Workflow -> OverviewLiveJobRowAction.CancelWorkflow
    canStop -> OverviewLiveJobRowAction.Stop
    else -> OverviewLiveJobRowAction.None
}

/**
 * Pure snapshot of an Overview live job row used by [OverviewWorkflowCancelState] and
 * [OverviewWorkflowCancelCoordinator] so confirmation and reconciliation logic is unit-testable
 * without Android UI dependencies.
 */
internal data class OverviewWorkflowCancelCandidate(
    val jobId: String,
    val hostId: String,
    val taskId: String,
    val title: String,
    val kind: OverviewLiveJobKind,
    val state: OverviewLiveJobState,
    val canStop: Boolean,
    val hasBranch: Boolean = false,
    val activeStepName: String? = null,
) {
    /** True only for a running workflow task that can currently be cancelled from Overview. */
    val isCancellableWorkflow: Boolean
        get() = state == OverviewLiveJobState.Running && taskId.isNotBlank() &&
            resolveOverviewLiveJobRowAction(kind, canResume = false, canStop = canStop) ==
            OverviewLiveJobRowAction.CancelWorkflow
}

internal fun OverviewLiveJob.toWorkflowCancelCandidate(): OverviewWorkflowCancelCandidate =
    OverviewWorkflowCancelCandidate(
        jobId = id,
        hostId = host.id,
        taskId = taskId ?: targetId,
        title = title,
        kind = kind,
        state = state,
        canStop = canStop,
        hasBranch = !taskBranch.isNullOrBlank(),
        activeStepName = activeStepName,
    )

/** Running workflow task awaiting explicit confirmation before `tasks.cancel` is invoked. */
internal data class PendingWorkflowCancel(
    val jobId: String,
    val hostId: String,
    val taskId: String,
    val title: String,
    val hasBranch: Boolean = false,
    val activeStepName: String? = null,
) {
    fun matches(candidate: OverviewWorkflowCancelCandidate): Boolean =
        candidate.jobId == jobId &&
            candidate.hostId == hostId &&
            candidate.taskId == taskId
}

internal sealed interface OverviewWorkflowCancelConfirmResult {
    /** Confirmation is valid; caller must invoke `tasks.cancel` once for [target]. */
    data class Proceed(
        val target: PendingWorkflowCancel,
        val nextState: OverviewWorkflowCancelState,
    ) : OverviewWorkflowCancelConfirmResult

    /** Confirmation was ignored (no dialog open, another cancel in flight, or task already ended). */
    data class Ignored(
        val nextState: OverviewWorkflowCancelState,
    ) : OverviewWorkflowCancelConfirmResult
}

/**
 * Immutable state machine governing Overview's destructive workflow cancellation confirmation flow.
 *
 * Guarantees:
 * - Tapping Cancel opens confirmation without invoking `tasks.cancel`.
 * - Dismissing keeps the workflow task running.
 * - Reconciling against updated live jobs auto-clears pending confirmation if the workflow finishes,
 *   disappears, or leaves the cancellable running state, and refreshes mutable metadata otherwise.
 * - Confirming atomically validates against the latest live jobs and locks [inFlightJobId] so
 *   `tasks.cancel` is invoked at most once for the exact matching `(hostId, taskId)`.
 */
internal data class OverviewWorkflowCancelState(
    val pending: PendingWorkflowCancel? = null,
    val inFlightJobId: String? = null,
) {
    /** Opens confirmation for a running workflow task without invoking `tasks.cancel`. */
    fun requestCancel(candidate: OverviewWorkflowCancelCandidate): OverviewWorkflowCancelState {
        if (inFlightJobId != null || !candidate.isCancellableWorkflow) return this
        return copy(
            pending = PendingWorkflowCancel(
                jobId = candidate.jobId,
                hostId = candidate.hostId,
                taskId = candidate.taskId,
                title = candidate.title,
                hasBranch = candidate.hasBranch,
                activeStepName = candidate.activeStepName,
            ),
        )
    }

    /** Dismisses any pending confirmation dialog while leaving the workflow running. */
    fun dismiss(): OverviewWorkflowCancelState =
        if (pending == null) this else copy(pending = null)

    /**
     * Reconciles [pending] against the latest [liveJobs] snapshot.
     * Clears [pending] if the task finished, disappeared, or stopped being a cancellable running
     * workflow; refreshes [PendingWorkflowCancel.title], [PendingWorkflowCancel.hasBranch], and
     * [PendingWorkflowCancel.activeStepName] if it is still running.
     */
    fun reconcile(liveJobs: List<OverviewWorkflowCancelCandidate>): OverviewWorkflowCancelState {
        val current = pending ?: return this
        val matched = liveJobs.firstOrNull { current.matches(it) && it.isCancellableWorkflow }
            ?: return copy(pending = null)
        val refreshed = current.copy(
            title = matched.title,
            hasBranch = matched.hasBranch,
            activeStepName = matched.activeStepName,
        )
        return if (refreshed == current) this else copy(pending = refreshed)
    }

    /**
     * Validates [pending] against the latest [liveJobs] snapshot, dismisses the confirmation dialog,
     * and marks [inFlightJobId] so the matching workflow task can be cancelled at most once.
     */
    fun confirm(liveJobs: List<OverviewWorkflowCancelCandidate>): OverviewWorkflowCancelConfirmResult {
        if (inFlightJobId != null) {
            return OverviewWorkflowCancelConfirmResult.Ignored(copy(pending = null))
        }
        val reconciled = reconcile(liveJobs)
        val target = reconciled.pending
            ?: return OverviewWorkflowCancelConfirmResult.Ignored(reconciled)
        return OverviewWorkflowCancelConfirmResult.Proceed(
            target = target,
            nextState = reconciled.copy(
                pending = null,
                inFlightJobId = target.jobId,
            ),
        )
    }

    /** Releases [inFlightJobId] when the cancel RPC settles. */
    fun finishInFlight(jobId: String): OverviewWorkflowCancelState =
        if (inFlightJobId == jobId) copy(inFlightJobId = null) else this
}

/**
 * Coordinates Overview workflow cancel confirmation state transitions with the asynchronous
 * `tasks.cancel` RPC, preserving [CancellationException] and guaranteeing in-flight cleanup.
 */
internal class OverviewWorkflowCancelCoordinator(
    private val cancelTask: suspend (hostId: String, taskId: String) -> Unit,
    private val onCancelled: (PendingWorkflowCancel) -> Unit = {},
    private val onError: (Throwable) -> Unit = {},
    private val isBusyExternally: () -> Boolean = { false },
    private val onStateChanged: (OverviewWorkflowCancelState) -> Unit = {},
) {
    var state: OverviewWorkflowCancelState = OverviewWorkflowCancelState()
        private set

    private fun update(next: OverviewWorkflowCancelState) {
        if (next != state) {
            state = next
            onStateChanged(next)
        }
    }

    /** Opens confirmation for [candidate] without invoking [cancelTask]. */
    fun requestCancel(candidate: OverviewWorkflowCancelCandidate): Boolean {
        if (isBusyExternally()) return false
        val next = state.requestCancel(candidate)
        update(next)
        return next.pending != null && next.pending.matches(candidate)
    }

    /** Dismisses the confirmation dialog without cancelling the workflow task. */
    fun dismiss() {
        update(state.dismiss())
    }

    /** Auto-clears or refreshes pending confirmation when [liveJobs] changes. */
    fun reconcile(liveJobs: List<OverviewWorkflowCancelCandidate>) {
        update(state.reconcile(liveJobs))
    }

    /**
     * Confirms cancellation against the latest [liveJobs] snapshot and invokes [cancelTask] at most
     * once for the matching `(hostId, taskId)`.
     */
    suspend fun confirm(liveJobs: List<OverviewWorkflowCancelCandidate>): Boolean {
        if (isBusyExternally()) {
            update(state.reconcile(liveJobs))
            return false
        }
        return when (val result = state.confirm(liveJobs)) {
            is OverviewWorkflowCancelConfirmResult.Ignored -> {
                update(result.nextState)
                false
            }
            is OverviewWorkflowCancelConfirmResult.Proceed -> {
                update(result.nextState)
                val target = result.target
                try {
                    cancelTask(target.hostId, target.taskId)
                    onCancelled(target)
                    true
                } catch (ce: CancellationException) {
                    throw ce
                } catch (err: Throwable) {
                    onError(err)
                    false
                } finally {
                    update(state.finishInFlight(target.jobId))
                }
            }
        }
    }
}
