package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException

enum class SendBackCheck { READY, MOVED, CHANGED }

// The RPC addresses a step, not a round. Notes elsewhere in the task can change updatedAt.
fun TaskView.checkSendBack(expected: TaskNeed.Stuck, fresh: TaskView): SendBackCheck {
    fun TaskView.matches() = needs.filterIsInstance<TaskNeed.Stuck>().filter { it.stepId == expected.stepId }
    if (id != fresh.id || summary.workflowId != fresh.summary.workflowId ||
        workflowHash != fresh.workflowHash || workflow != fresh.workflow ||
        expected.reason != StuckReason.SEND_BACK_LIMIT || matches().singleOrNull() != expected
    ) return SendBackCheck.CHANGED
    val waiting = fresh.matches()
    if (fresh.status != TaskStatus.RUNNING || waiting.isEmpty()) return SendBackCheck.MOVED
    val current = waiting.singleOrNull() ?: return SendBackCheck.CHANGED
    if (current.roundId != expected.roundId) return SendBackCheck.MOVED
    if (current != expected || fresh.rounds.singleOrNull { it.id == expected.roundId }?.stepId != expected.stepId) {
        return SendBackCheck.CHANGED
    }
    return SendBackCheck.READY
}

/**
 * A sidebar step row under a workflow task, preserving distinct historical round sessions after
 * retries or send-backs (mirrors Desktop `src/shared/workflow-step-rows.ts`).
 */
data class WorkflowStepRow(
    /** Stable key: the round's session ID, or `"${taskId}/${stepId}"` for a sessionless step. */
    val id: String,
    val step: TaskStepSummary,
    val sessionId: String?,
    val agentId: String?,
    val hostId: String? = null,
    val hostName: String? = null,
    val projectPath: String? = null,
    /** 1-based round number shown only when a step has multiple distinct round sessions. */
    val roundNumber: Int? = null,
    /** True for the step's active/latest row; false for preserved historical round rows. */
    val isLatestRound: Boolean = true,
)

/**
 * Builds the sidebar rows for a task's started steps in chronological order.
 * - Single-session steps emit one row matching the latest session.
 * - Multi-round steps with distinct historical sessions emit one row per distinct session so
 *   retries and send-backs never hide an earlier conversation the user worked in.
 */
fun buildWorkflowStepRows(task: TaskSummary): List<WorkflowStepRow> {
    val started = task.steps
        .filter { step ->
            step.rounds > 0 && (
                step.startedAt != null ||
                    !step.sessionId.isNullOrBlank() ||
                    step.roundSessions?.any { it.sessionId.isNotBlank() } == true
                )
        }
        .sortedWith(compareBy<TaskStepSummary> { it.startedAt ?: Double.MAX_VALUE }.thenBy { it.id })

    val rows = mutableListOf<WorkflowStepRow>()
    for (step in started) {
        val history = step.roundSessions?.filter { it.sessionId.isNotBlank() }.orEmpty()
        if (history.size <= 1) {
            val only = history.firstOrNull()
            val sessionId = step.sessionId?.takeIf { it.isNotBlank() }
                ?: only?.sessionId?.takeIf { it.isNotBlank() }
            rows.add(
                WorkflowStepRow(
                    id = sessionId ?: "${task.id}/${step.id}",
                    step = step,
                    sessionId = sessionId,
                    agentId = step.agentId ?: only?.agentId,
                    hostId = step.hostId ?: only?.hostId,
                    hostName = step.hostName ?: only?.hostName,
                    projectPath = step.projectPath ?: only?.projectPath,
                    roundNumber = null,
                    isLatestRound = true,
                ),
            )
            continue
        }
        history.forEachIndexed { index, ref ->
            val isLatest = index == history.lastIndex
            rows.add(
                WorkflowStepRow(
                    id = ref.sessionId,
                    step = step,
                    sessionId = ref.sessionId,
                    agentId = ref.agentId ?: if (isLatest) step.agentId else null,
                    hostId = ref.hostId,
                    hostName = ref.hostName,
                    projectPath = ref.projectPath,
                    roundNumber = ref.n,
                    isLatestRound = isLatest,
                ),
            )
        }
    }
    return rows
}

/** Collects every unique non-blank session ID referenced by a task's steps (including prior rounds). */
fun allTaskStepSessionIds(task: TaskSummary): List<String> {
    val ids = LinkedHashSet<String>()
    for (step in task.steps) {
        step.roundSessions?.forEach { ref ->
            if (ref.sessionId.isNotBlank()) ids.add(ref.sessionId)
        }
        step.sessionId?.takeIf { it.isNotBlank() }?.let { ids.add(it) }
    }
    return ids.toList()
}

/**
 * Host RPC capability gates matching the Kettu desktop host releases that introduced each workflow
 * recovery method, plus runtime fallback when a host rejects a method as unavailable.
 */
object WorkflowHostCapabilities {
    // Desktop release numbers are Yuyu Code versions, independent of the upstream tags.
    const val SINCE_KETTU_0_1_109 = "0.2.18"
    private const val SINCE_KETTU_0_1_107 = "0.2.14"

    const val METHOD_EXTEND_SEND_BACK = "tasks.extendSendBackLimit"
    const val METHOD_RETRY = "tasks.retry"
    const val METHOD_REOPEN_ROUND = "tasks.reopenRound"
    const val METHOD_EXTEND_CIRCUIT_BREAKER = "tasks.extendCircuitBreaker"
    const val METHOD_RETRIGGER_STEP = "tasks.retriggerStep"
    const val METHOD_RESUME_INTERRUPTED = "sessions.resumeInterrupted"
    const val METHOD_DISMISS_INTERRUPTED = "sessions.dismissInterrupted"

    /** Earliest desktop host version implementing `tasks.reopenRound`. */
    const val MIN_REOPEN_ROUND_VERSION = "0.1.0"

    /** Earliest desktop host version implementing `tasks.extendCircuitBreaker`. */
    const val MIN_EXTEND_CIRCUIT_BREAKER_VERSION = "0.1.0"

    /** Earliest desktop host version implementing `tasks.retriggerStep`. */
    const val MIN_RETRIGGER_STEP_VERSION = "0.1.0"

    /** Earliest desktop host version accepting `requestId` idempotency on `tasks.retriggerStep`. */
    const val MIN_RETRIGGER_REQUEST_ID_VERSION = SINCE_KETTU_0_1_107

    /** Default extension increments matching desktop `DEFAULT_EXTEND_ROUNDS` / `DEFAULT_EXTEND_DURATION_MINUTES`. */
    const val DEFAULT_EXTEND_ROUNDS = 10
    const val DEFAULT_EXTEND_DURATION_MINUTES = 30

    private val releaseVersion = Regex("""[0-9]+[.][0-9]+[.][0-9]+""")

    private fun versionAtLeast(hostVersion: String?, minVersion: String): Boolean {
        val version = hostVersion?.takeIf { releaseVersion.matches(it) } ?: return false
        return FleetUpdateCoordinator.compareVersions(version, minVersion) >= 0
    }

    fun supportsRetry(unsupportedMethods: Set<String> = emptySet()): Boolean =
        METHOD_RETRY !in unsupportedMethods

    fun supportsSendBackExtension(
        hostVersion: String?,
        unsupportedMethods: Set<String> = emptySet(),
    ): Boolean = METHOD_EXTEND_SEND_BACK !in unsupportedMethods && versionAtLeast(hostVersion, "0.2.14")

    fun supportsReopenRound(
        hostVersion: String?,
        unsupportedMethods: Set<String> = emptySet(),
    ): Boolean = METHOD_REOPEN_ROUND !in unsupportedMethods &&
        versionAtLeast(hostVersion, MIN_REOPEN_ROUND_VERSION)

    fun supportsExtendCircuitBreaker(
        hostVersion: String?,
        unsupportedMethods: Set<String> = emptySet(),
    ): Boolean = METHOD_EXTEND_CIRCUIT_BREAKER !in unsupportedMethods &&
        versionAtLeast(hostVersion, MIN_EXTEND_CIRCUIT_BREAKER_VERSION)

    fun supportsRetriggerStep(
        hostVersion: String?,
        unsupportedMethods: Set<String> = emptySet(),
    ): Boolean = METHOD_RETRIGGER_STEP !in unsupportedMethods &&
        versionAtLeast(hostVersion, MIN_RETRIGGER_STEP_VERSION)

    fun supportsRetriggerRequestId(hostVersion: String?): Boolean =
        versionAtLeast(hostVersion, MIN_RETRIGGER_REQUEST_ID_VERSION)
}

/** Which host RPC continues an interrupted workflow task. */
enum class WorkflowContinueAction(val rpcMethod: String) {
    /** Calls `tasks.retry(taskId, stepId)` while the task is still running. */
    RETRY_STEP(WorkflowHostCapabilities.METHOD_RETRY),

    /** Calls `tasks.reopenRound(taskId, roundId)` on a running task whose round stopped without a live round. */
    REOPEN_ROUND(WorkflowHostCapabilities.METHOD_REOPEN_ROUND),

    /** Only the task detail page offers a manual restart. */
    RETRIGGER_STEP(WorkflowHostCapabilities.METHOD_RETRIGGER_STEP),

    /** Calls `tasks.extendCircuitBreaker(taskId, ...)` when paused by the global circuit breaker. */
    EXTEND_CIRCUIT_BREAKER(WorkflowHostCapabilities.METHOD_EXTEND_CIRCUIT_BREAKER),
}

enum class WorkflowInterruptionKind {
    STUCK,
    BLOCKED,
    END_MERGE,
    CIRCUIT_BREAKER,
    CANCELLED,
    STOPPED_ROUND,
}

/** State shown in the quiet one-row strip above the composer inside a workflow step session. */
enum class WorkflowStepTrayKind {
    /** The user stopped this step; asks whether to stop the whole workflow too. */
    HELD_STOPPED,

    /** The user spoke into this step; waits for them to let it go on. */
    HELD_TALKING,

    /** The workflow has stopped; this step session remains an ordinary chat. */
    WORKFLOW_STOPPED,
}

sealed interface WorkflowStepPrompt

/** Resolved state for the one-row workflow strip above a step session's composer. */
data class WorkflowStepTrayState(
    val taskId: String,
    val taskTitle: String,
    val stepId: String,
    val stepName: String,
    val kind: WorkflowStepTrayKind,
    val originSessionId: String?,
)

/**
 * Resolved interruption state for a workflow task: names the exact step where it stopped, its step
 * session (when one exists), and the host-supported action to continue (or null when the host
 * version is too old or the state cannot be auto-continued).
 */
data class WorkflowTaskInterruption(
    val taskId: String,
    val taskTitle: String,
    val kind: WorkflowInterruptionKind,
    val stepId: String,
    val stepName: String,
    val roundId: String?,
    val stepSessionId: String?,
    val stepHostId: String? = null,
    val stuckReason: StuckReason? = null,
    val blockedReason: BlockedReason? = null,
    val circuitBreakerNeed: TaskNeed.CircuitBreaker? = null,
    val detail: String? = null,
    /** Null when the computer does not support continuing this state or manual config is required. */
    val continueAction: WorkflowContinueAction?,
    val retryNeed: TaskNeed? = null,
    val waitingSince: Double? = null,
) : WorkflowStepPrompt

/**
 * Finds the owning workflow task for a session opened in `SessionScreen`:
 * - for a step session (`sessionTaskRef != null`), returns that task;
 * - otherwise returns the latest non-archived task started from this session (`from.sessionId`),
 *   mirroring desktop `taskFrom()`.
 */
fun findOwningWorkflowTask(
    tasks: List<TaskSummary>,
    sessionId: String,
    sessionTaskRef: SessionTaskRef?,
): TaskSummary? {
    if (sessionTaskRef != null && sessionTaskRef.taskId.isNotBlank()) {
        val matched = tasks.firstOrNull { it.id == sessionTaskRef.taskId }
        if (matched != null && matched.archivedAt == null) return matched
    }
    // Step session fallback when `view.task` hasn't loaded yet or isn't set on older hosts.
    val byStepSession = tasks.firstOrNull { task ->
        task.archivedAt == null && sessionId in allTaskStepSessionIds(task)
    }
    if (byStepSession != null) return byStepSession
    var latest: TaskSummary? = null
    for (task in tasks) {
        if (task.archivedAt != null) continue
        if (task.from?.sessionId != sessionId) continue
        if (latest == null || task.createdAt > latest.createdAt) latest = task
    }
    return latest
}

/** Only step conversations show a recovery prompt above the composer. */
fun workflowForStepSession(tasks: List<TaskSummary>, sessionId: String, ref: SessionTaskRef?): TaskSummary? =
    findOwningWorkflowTask(tasks, sessionId, ref)?.takeUnless { it.from?.sessionId == sessionId }

/**
 * Resolves the quiet one-row strip above a step session's composer when the user holds the step
 * (`stopped` or `talking`) or after the workflow has stopped (`CANCELLED`).
 * - Returns null for non-step sessions (such as the originating conversation), archived tasks, and
 *   normal running/finished steps.
 * - While a turn is actively running in the step session ([isTurnRunning] == true), hides
 *   `HELD_STOPPED` and `HELD_TALKING` so the user doesn't see a stale "waiting for you" bar or tap
 *   "Keep going" into a live turn; `WORKFLOW_STOPPED` remains visible even while chatting.
 */
fun resolveWorkflowStepTrayState(
    summary: TaskSummary,
    sessionId: String,
    sessionTaskRef: SessionTaskRef?,
    view: TaskView? = null,
    localeKey: String = "en",
    isTurnRunning: Boolean = false,
): WorkflowStepTrayState? {
    if (summary.archivedAt != null) return null
    val matchingView = view?.takeIf { it.id == summary.id }
    val effectiveStatus = matchingView?.status ?: summary.status
    if (effectiveStatus == TaskStatus.DONE || effectiveStatus == TaskStatus.DROPPED) return null

    val isStepSession = (sessionTaskRef?.taskId == summary.id) || (sessionId in allTaskStepSessionIds(summary))
    if (!isStepSession) return null

    val stepSummary = sessionTaskRef?.stepId?.takeIf { it.isNotBlank() }?.let { sid ->
        summary.steps.firstOrNull { it.id == sid }
    } ?: summary.steps.firstOrNull { step ->
        step.sessionId == sessionId || step.roundSessions?.any { it.sessionId == sessionId } == true
    }
    val stepId = sessionTaskRef?.stepId?.takeIf { it.isNotBlank() } ?: stepSummary?.id ?: ""
    val stepName = if (stepId.isNotBlank()) {
        matchingView?.workflow?.stepName(stepId, localeKey)
            ?: stepSummary?.shownName?.takeIf { it.isNotBlank() }
            ?: stepId
    } else {
        ""
    }
    val taskTitle = summary.title.ifBlank { summary.workflowName }
    val originSessionId = (matchingView?.from ?: summary.from)?.sessionId
        ?.takeIf { it.isNotBlank() && it != sessionId }

    if (effectiveStatus == TaskStatus.CANCELLED) {
        return WorkflowStepTrayState(
            taskId = summary.id,
            taskTitle = taskTitle,
            stepId = stepId,
            stepName = stepName,
            kind = WorkflowStepTrayKind.WORKFLOW_STOPPED,
            originSessionId = originSessionId,
        )
    }

    if (effectiveStatus != TaskStatus.RUNNING || stepId.isBlank() || isTurnRunning) return null

    val isActiveStepSession = when {
        stepSummary == null -> sessionTaskRef?.stepId == stepId
        !stepSummary.sessionId.isNullOrBlank() -> stepSummary.sessionId == sessionId
        !stepSummary.roundSessions.isNullOrEmpty() -> stepSummary.roundSessions.last().sessionId == sessionId
        else -> sessionTaskRef?.stepId == stepId
    }

    val matchedRound = matchingView?.let { v ->
        sessionTaskRef?.roundId?.takeIf { it.isNotBlank() }?.let { rid ->
            v.rounds.firstOrNull { it.id == rid }
        } ?: v.rounds.lastOrNull { it.sessionId == sessionId }
    }

    val held: HeldByUser? = if (matchedRound != null) {
        val viewRounds = matchingView!!.rounds
        val isLatestForStep = isLatestRoundForStep(viewRounds, matchedRound)
        val isHoldableRoundState = matchedRound.state == RoundState.WORKING || matchedRound.state == RoundState.PICKING
        when {
            isLatestForStep && isHoldableRoundState && matchedRound.heldByUser != null -> matchedRound.heldByUser
            isActiveStepSession && matchingView.summary.updatedAt < summary.updatedAt -> stepSummary?.heldByUser
            else -> null
        }
    } else if (isActiveStepSession) {
        stepSummary?.heldByUser
    } else {
        null
    }

    if (held == null) return null

    return WorkflowStepTrayState(
        taskId = summary.id,
        taskTitle = taskTitle,
        stepId = stepId,
        stepName = stepName,
        kind = when (held) {
            HeldByUser.STOPPED -> WorkflowStepTrayKind.HELD_STOPPED
            HeldByUser.TALKING -> WorkflowStepTrayKind.HELD_TALKING
        },
        originSessionId = originSessionId,
    )
}

/**
 * Resolves the name of the currently active/held/stuck step of a running workflow for confirmation
 * copy, or null if no step is currently active.
 */
fun resolveActiveWorkflowStepName(
    summary: TaskSummary,
    view: TaskView? = null,
    localeKey: String = "en",
): String? {
    val matchingView = view?.takeIf { it.id == summary.id }
    val stepsById = summary.steps.associateBy { it.id }

    fun nameOf(stepId: String): String =
        matchingView?.workflow?.stepName(stepId, localeKey)
            ?: stepsById[stepId]?.shownName?.takeIf { it.isNotBlank() }
            ?: stepId

    val activeStep = summary.steps.firstOrNull { it.heldByUser != null }
        ?: summary.steps.firstOrNull { it.state == StepState.RUNNING }
        ?: summary.steps.firstOrNull { it.state == StepState.NEEDS_YOU }
        ?: summary.steps.firstOrNull { it.state == StepState.ERROR }
        ?: matchingView?.rounds?.lastOrNull { isLiveRoundState(it.state) }?.stepId?.let { id ->
            return nameOf(id)
        }
        ?: summary.at?.let { at -> summary.steps.getOrNull((at - 1).coerceIn(0, (summary.steps.size - 1).coerceAtLeast(0))) }
        ?: summary.steps.firstOrNull { it.state != StepState.DONE && it.state != StepState.NOT_REACHED }
    return activeStep?.let { nameOf(it.id) }
}

private fun isLiveRoundState(state: RoundState): Boolean =
    state == RoundState.QUEUED ||
        state == RoundState.STARTING ||
        state == RoundState.WORKING ||
        state == RoundState.PICKING ||
        state == RoundState.REVIEWING ||
        state == RoundState.PERSON

private fun isLatestRoundForStep(rounds: List<RoundView>, candidate: RoundView): Boolean {
    var latest: RoundView? = null
    for (round in rounds) {
        if (round.stepId != candidate.stepId) continue
        if (latest == null || round.n >= latest.n) {
            latest = round
        }
    }
    return latest?.id == candidate.id
}

private fun heldStepIdsFor(summary: TaskSummary, rounds: List<RoundView>): Set<String> = buildSet {
    for (step in summary.steps) {
        if (step.heldByUser != null) add(step.id)
    }
    for (round in rounds) {
        if (round.heldByUser != null &&
            (round.state == RoundState.WORKING || round.state == RoundState.PICKING) &&
            isLatestRoundForStep(rounds, round)
        ) {
            add(round.stepId)
        }
    }
}

/**
 * Returns the actionable [TaskNeed]s of a running workflow task:
 * - Returns empty when the task is no longer running.
 * - Drops unknown needs and any need belonging to a step currently held by the user.
 * - Drops stale [TaskNeed.Stuck] entries when a newer live round is already active on that step.
 */
fun activeWorkflowNeeds(view: TaskView): List<TaskNeed> {
    if (view.status != TaskStatus.RUNNING) return emptyList()
    val heldStepIds = heldStepIdsFor(view.summary, view.rounds)
    return view.needs.filter { need ->
        if (need is TaskNeed.Unknown) return@filter false
        val stepId = need.stepIdOrNull
        if (stepId != null && stepId in heldStepIds) return@filter false
        if (need is TaskNeed.Stuck) {
            val matched = view.rounds.firstOrNull { it.id == need.roundId }
            if (matched?.heldByUser != null) return@filter false
            val newerLive = view.rounds.any { r ->
                r.stepId == need.stepId &&
                    r.id != need.roundId &&
                    (matched == null || r.n >= matched.n) &&
                    isLiveRoundState(r.state)
            }
            if (newerLive) return@filter false
        }
        true
    }
}

/**
 * Resolves whether a running workflow task is interrupted mid-way (stuck, blocked, merge conflict,
 * circuit breaker, or stopped round), which step it stopped at, which step session corresponds to
 * that step, and whether the host supports continuing it.
 *
 * Stopped (`CANCELLED`), finished (`DONE`/`DROPPED`), archived, and user-held steps never produce
 * an interruption card.
 */
fun resolveWorkflowTaskInterruption(
    summary: TaskSummary,
    view: TaskView? = null,
    hostVersion: String? = null,
    localeKey: String = "en",
    unsupportedMethods: Set<String> = emptySet(),
    allowStopped: Boolean = false,
): WorkflowTaskInterruption? {
    if (summary.archivedAt != null || view?.summary?.archivedAt != null) return null
    if (view != null && (view.id != summary.id || view.status != summary.status)) return null
    if (allowStopped) {
        if (summary.status != TaskStatus.CANCELLED || view == null) return null
    } else if (summary.status != TaskStatus.RUNNING) return null

    val taskTitle = summary.title.ifBlank { summary.workflowName }
    val stepsById = summary.steps.associateBy { it.id }

    fun stepNameOf(stepId: String): String =
        view?.workflow?.stepName(stepId, localeKey)
            ?: stepsById[stepId]?.shownName?.takeIf { it.isNotBlank() }
            ?: stepId

    fun roundFor(stepId: String, roundId: String? = null): RoundView? {
        val rounds = view?.rounds.orEmpty()
        if (roundId != null) rounds.firstOrNull { it.id == roundId }?.let { return it }
        return rounds.lastOrNull { it.stepId == stepId }
    }

    fun sessionIdFor(stepId: String, round: RoundView?): String? =
        round?.sessionId?.takeIf { it.isNotBlank() }
            ?: stepsById[stepId]?.sessionId?.takeIf { it.isNotBlank() }
            ?: stepsById[stepId]?.roundSessions?.lastOrNull { it.sessionId.isNotBlank() }?.sessionId

    fun hostIdFor(stepId: String, round: RoundView?): String? =
        round?.hostId?.takeIf { it.isNotBlank() }
            ?: stepsById[stepId]?.hostId?.takeIf { it.isNotBlank() }

    // Cancelled / stopped workflow task: identify where it stopped and allow continuing via
    // `tasks.retriggerStep` only when the computer runs a version that implements it.
    if (allowStopped && view != null) {
        val stoppedRound = view.rounds.lastOrNull {
            it.state == RoundState.STOPPED || it.state == RoundState.STUCK
        } ?: view.rounds.lastOrNull { it.startedAt != null }
            ?: view.rounds.lastOrNull()

        val fallbackStep = summary.steps.lastOrNull { it.state == StepState.ERROR }
            ?: summary.steps
                .filter { it.rounds > 0 && it.state != StepState.DONE }
                .maxByOrNull { it.startedAt ?: 0.0 }
            ?: summary.steps
                .filter { it.rounds > 0 }
                .maxByOrNull { it.startedAt ?: 0.0 }
            ?: summary.steps.firstOrNull()

        val stepId = stoppedRound?.stepId
            ?: fallbackStep?.id
            ?: view.workflow.steps.firstOrNull()?.id
            ?: return null

        val action = if (WorkflowHostCapabilities.supportsRetriggerStep(hostVersion, unsupportedMethods)) {
            WorkflowContinueAction.RETRIGGER_STEP
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.CANCELLED,
            stepId = stepId,
            stepName = stepNameOf(stepId),
            roundId = stoppedRound?.id,
            stepSessionId = sessionIdFor(stepId, stoppedRound),
            stepHostId = hostIdFor(stepId, stoppedRound),
            continueAction = action,
        )
    }

    val heldStepIds = heldStepIdsFor(summary, view?.rounds.orEmpty())
    val needs = view?.let(::activeWorkflowNeeds).orEmpty()

    // 1. Circuit breaker pause blocks retry until extended.
    val breaker = needs.firstOrNull { it is TaskNeed.CircuitBreaker } as? TaskNeed.CircuitBreaker
    if (breaker != null) {
        val stepId = breaker.stepId.ifBlank {
            view?.rounds?.lastOrNull { it.pausedByCircuitBreaker }?.stepId
                ?: view?.rounds?.lastOrNull()?.stepId
                ?: summary.steps.firstOrNull()?.id
                ?: ""
        }
        if (stepId.isEmpty() || stepId in heldStepIds) return null
        val round = roundFor(stepId)
        val action = if (WorkflowHostCapabilities.supportsExtendCircuitBreaker(hostVersion, unsupportedMethods)) {
            WorkflowContinueAction.EXTEND_CIRCUIT_BREAKER
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.CIRCUIT_BREAKER,
            stepId = stepId,
            stepName = stepNameOf(stepId),
            roundId = round?.id,
            stepSessionId = sessionIdFor(stepId, round),
            stepHostId = hostIdFor(stepId, round),
            circuitBreakerNeed = breaker,
            continueAction = action,
        )
    }

    // 2. Stuck step: desktop StuckCard retries with `tasks.retry`.
    val stuck = needs.firstOrNull { it is TaskNeed.Stuck } as? TaskNeed.Stuck
    if (stuck != null) {
        val round = roundFor(stuck.stepId, stuck.roundId)
        val action = if (WorkflowHostCapabilities.supportsRetry(unsupportedMethods)) {
            WorkflowContinueAction.RETRY_STEP
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.STUCK,
            stepId = stuck.stepId,
            stepName = stepNameOf(stuck.stepId),
            roundId = stuck.roundId,
            stepSessionId = sessionIdFor(stuck.stepId, round),
            stepHostId = hostIdFor(stuck.stepId, round),
            retryNeed = stuck,
            waitingSince = view?.waiting?.firstOrNull { it.stepId == stuck.stepId }?.since,
            stuckReason = stuck.reason,
            detail = stuck.detail,
            continueAction = action,
        )
    }

    // 3. End-merge conflict: desktop MergeCard retries with `tasks.retry`.
    val merge = needs.firstOrNull { it is TaskNeed.EndMerge } as? TaskNeed.EndMerge
    if (merge != null) {
        val round = roundFor(merge.stepId)
        val action = if (WorkflowHostCapabilities.supportsRetry(unsupportedMethods)) {
            WorkflowContinueAction.RETRY_STEP
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.END_MERGE,
            stepId = merge.stepId,
            stepName = stepNameOf(merge.stepId),
            roundId = round?.id,
            stepSessionId = sessionIdFor(merge.stepId, round),
            stepHostId = hostIdFor(merge.stepId, round),
            retryNeed = merge,
            waitingSince = view?.waiting?.firstOrNull { it.stepId == merge.stepId }?.since,
            detail = merge.error,
            continueAction = action,
        )
    }

    // 4. Blocked step: desktop BlockedCard offers `tasks.retry` except for picking/no_picker.
    val blocked = needs.firstOrNull { it is TaskNeed.Blocked } as? TaskNeed.Blocked
    if (blocked != null) {
        val round = roundFor(blocked.stepId)
        val retryable = blocked.reason !is BlockedReason.Picking &&
            blocked.reason !is BlockedReason.NoPicker
        val action = if (retryable && WorkflowHostCapabilities.supportsRetry(unsupportedMethods)) {
            WorkflowContinueAction.RETRY_STEP
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.BLOCKED,
            stepId = blocked.stepId,
            stepName = stepNameOf(blocked.stepId),
            roundId = round?.id,
            stepSessionId = sessionIdFor(blocked.stepId, round),
            stepHostId = hostIdFor(blocked.stepId, round),
            retryNeed = blocked,
            waitingSince = view?.waiting?.firstOrNull { it.stepId == blocked.stepId }?.since,
            blockedReason = blocked.reason,
            continueAction = action,
        )
    }

    // 5. Fallback when view is loaded without explicit needs, e.g. stuck or stopped round left idle.
    // Guarded against live rounds and superseded historical rounds so an old STUCK round never
    // raises an interruption card while a newer round is running.
    if (view != null) {
        val hasLiveRound = view.rounds.any { isLiveRoundState(it.state) }
        if (!hasLiveRound) {
            val stuckRound = view.rounds.lastOrNull { round ->
                round.state == RoundState.STUCK &&
                    round.heldByUser == null &&
                    round.stepId !in heldStepIds &&
                    isLatestRoundForStep(view.rounds, round)
            }
            if (stuckRound != null) {
                val action = if (WorkflowHostCapabilities.supportsRetry(unsupportedMethods)) {
                    WorkflowContinueAction.RETRY_STEP
                } else {
                    null
                }
                return WorkflowTaskInterruption(
                    taskId = summary.id,
                    taskTitle = taskTitle,
                    kind = WorkflowInterruptionKind.STUCK,
                    stepId = stuckRound.stepId,
                    stepName = stepNameOf(stuckRound.stepId),
                    roundId = stuckRound.id,
                    stepSessionId = sessionIdFor(stuckRound.stepId, stuckRound),
                    stepHostId = hostIdFor(stuckRound.stepId, stuckRound),
                    stuckReason = stuckRound.stuck?.reason,
                    detail = stuckRound.stuck?.detail,
                    continueAction = action,
                )
            }
            if (view.waiting.isEmpty()) {
                val stoppedRound = view.rounds.lastOrNull { round ->
                    round.state == RoundState.STOPPED &&
                        round.heldByUser == null &&
                        round.stepId !in heldStepIds &&
                        isLatestRoundForStep(view.rounds, round)
                }
                if (stoppedRound != null) {
                    val action = if (WorkflowHostCapabilities.supportsReopenRound(hostVersion, unsupportedMethods)) {
                        WorkflowContinueAction.REOPEN_ROUND
                    } else {
                        null
                    }
                    return WorkflowTaskInterruption(
                        taskId = summary.id,
                        taskTitle = taskTitle,
                        kind = WorkflowInterruptionKind.STOPPED_ROUND,
                        stepId = stoppedRound.stepId,
                        stepName = stepNameOf(stoppedRound.stepId),
                        roundId = stoppedRound.id,
                        stepSessionId = sessionIdFor(stoppedRound.stepId, stoppedRound),
                        stepHostId = hostIdFor(stoppedRound.stepId, stoppedRound),
                        continueAction = action,
                    )
                }
            }
        }
        return null
    }

    // 6. Summary-only fallback while TaskView is still loading.
    if (summary.error) {
        val unheldSteps = summary.steps.filter { it.heldByUser == null }
        val failedStep = unheldSteps.lastOrNull { it.state == StepState.ERROR }
            ?: unheldSteps.filter { it.rounds > 0 && it.state != StepState.DONE }
                .maxByOrNull { it.startedAt ?: 0.0 }
            ?: return null
        val action = if (WorkflowHostCapabilities.supportsRetry(unsupportedMethods)) {
            WorkflowContinueAction.RETRY_STEP
        } else {
            null
        }
        return WorkflowTaskInterruption(
            taskId = summary.id,
            taskTitle = taskTitle,
            kind = WorkflowInterruptionKind.STUCK,
            stepId = failedStep.id,
            stepName = failedStep.shownName.ifBlank { failedStep.id },
            roundId = null,
            stepSessionId = sessionIdFor(failedStep.id, null),
            stepHostId = failedStep.hostId,
            continueAction = action,
        )
    }

    return null
}

/** A step session reads a stopped task only while its recovery card has not been dismissed. */
fun shouldFetchOwningWorkflowTaskView(
    task: TaskSummary?,
    isOnline: Boolean,
    isArchived: Boolean,
    stoppedDismissed: Boolean = false,
): Boolean = task != null && isOnline && !isArchived && task.archivedAt == null &&
    when (task.status) {
        TaskStatus.RUNNING -> task.error || task.needsYou
        TaskStatus.CANCELLED -> !stoppedDismissed
        else -> false
    }

/**
 * Tracks the cached [TaskView] for an owning workflow task opened inside a session:
 * - Clears any stale cached view immediately whenever [shouldFetchOwningWorkflowTaskView] turns
 *   false (e.g. a stuck task was resumed elsewhere), so a later failed read can never redraw an
 *   outdated card.
 * - Performs zero `tasks.get` reads while a workflow runs without needing the user.
 */
class OwningWorkflowTaskViewTracker(
    private val fetchTask: suspend (taskId: String) -> TaskView,
) {
    var view: TaskView? = null
        private set

    suspend fun sync(
        task: TaskSummary?,
        isOnline: Boolean,
        isArchived: Boolean,
        stoppedDismissed: Boolean = false,
    ): TaskView? {
        if (!shouldFetchOwningWorkflowTaskView(task, isOnline, isArchived, stoppedDismissed)) {
            view = null
            return null
        }
        val targetId = task!!.id
        val cached = view?.summary
        if (task.status == TaskStatus.CANCELLED && cached?.id == targetId && cached.status == task.status &&
            cached.createdAt == task.createdAt && cached.endedAt == task.endedAt && cached.steps == task.steps
        ) return view
        if (cached?.id != targetId || cached.status != task.status || task.status == TaskStatus.CANCELLED) view = null
        val fetched = try {
            fetchTask(targetId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }
        if (fetched != null && fetched.id == targetId) {
            view = fetched
        }
        return view
    }

    fun applyFreshView(fresh: TaskView?) {
        view = fresh
    }

    fun clear() {
        view = null
    }
}

/**
 * Whether a standalone session's interrupted-by-restart banner should show (and offer Continue),
 * mirroring Desktop `session-view.tsx` and `src/agent-host/sessions/resume.ts` (`isRecoverable`):
 * workflow step sessions (`origin == TASK`), sub-agents, routines, and bot work sessions are never
 * resumed via `sessions.resumeInterrupted`.
 */
data class SessionInterruptedBannerState(
    val interrupted: SessionInterrupted,
    val canResume: Boolean,
)

fun resolveSessionInterruptedBanner(
    origin: SessionOrigin?,
    interrupted: SessionInterrupted?,
    status: SessionStatus?,
    worktreeState: String?,
    isArchived: Boolean,
    isOnline: Boolean,
    isRunning: Boolean,
    unsupportedMethods: Set<String> = emptySet(),
): SessionInterruptedBannerState? {
    if (interrupted == null || isArchived || !isOnline || isRunning) return null
    if (status == SessionStatus.STARTING || status == SessionStatus.FAILED || status == SessionStatus.AUTH_REQUIRED) {
        return null
    }
    if (origin != SessionOrigin.USER && origin != SessionOrigin.BOT_MAIN) return null
    val canResume = worktreeState != "gone" &&
        worktreeState != "removed" &&
        WorkflowHostCapabilities.METHOD_RESUME_INTERRUPTED !in unsupportedMethods
    return SessionInterruptedBannerState(
        interrupted = interrupted,
        canResume = canResume,
    )
}
