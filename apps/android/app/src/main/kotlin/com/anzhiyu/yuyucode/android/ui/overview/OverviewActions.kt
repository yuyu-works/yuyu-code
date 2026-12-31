package com.anzhiyu.yuyucode.android.ui.overview

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.answerStep
import com.anzhiyu.yuyucode.kit.client.cancelRun
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.client.resumeInterruptedIfSupported
import com.anzhiyu.yuyucode.kit.client.reviewRound
import com.anzhiyu.yuyucode.android.ui.tasks.checkTaskAnswer
import com.anzhiyu.yuyucode.kit.client.updateTask
import com.anzhiyu.yuyucode.android.ui.home.hasOpenTurn
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

private fun staleRequest() = YuyuStrings.t("This request is no longer waiting, so your answer wasn't used.")

/** Re-read the actual review, including its document version and available outcomes, before sending. */
internal fun isCurrentWorkflowAnswer(seen: TaskView, live: TaskView, need: TaskNeed): Boolean {
    val (step, round) = when (need) {
        is TaskNeed.Review -> need.stepId to need.roundId
        is TaskNeed.Person -> need.stepId to need.roundId
        else -> return false
    }
    if (!live.summary.isActiveWorkflowTask || seen.id != live.id || seen.workflowHash != live.workflowHash ||
        seen.summary.createdAt != live.summary.createdAt || seen.summary.projectPath != live.summary.projectPath ||
        seen.summary.branch != live.summary.branch || seen.text != live.text || seen.notes != live.notes ||
        need !in seen.needs || need !in live.needs
    ) return false
    // Another branch can make progress without invalidating the decision for this step.
    val prior = seen.rounds.singleOrNull { it.id == round && it.stepId == step } ?: return false
    return live.rounds.singleOrNull { it.id == round } == prior && seen.workflow == live.workflow &&
        seen.summary.steps.firstOrNull { it.id == step } == live.summary.steps.firstOrNull { it.id == step }
}

/** The host checks open document comments when the reviewer sends back without a note. */
internal fun TaskView.canSendBack(need: TaskNeed.Review, note: String?): Boolean =
    !note.isNullOrBlank() || rounds.singleOrNull { it.id == need.roundId && it.stepId == need.stepId }?.document != null

internal enum class OverviewAnswerPhase { WAITING, SENDING }

private val answerPhases = mutableStateMapOf<String, OverviewAnswerPhase>()

internal fun overviewAnswerPhase(key: String): OverviewAnswerPhase? = answerPhases[key]

// The same round can be opened in two views. Reserve it before opening the verification UI.
private val verifying = mutableSetOf<String>()
private var lastAnswerKey: String? = null
private var lastAnswerAt = 0L

internal fun scheduleOverviewAnswer(
    app: AppModel,
    host: HostModel,
    view: TaskView,
    need: TaskNeed,
    entryId: String,
    approve: Boolean? = null,
    outcome: String? = null,
    note: String? = null,
    onSuccess: () -> Unit = {},
) {
    val roundId = when (need) {
        is TaskNeed.Review -> {
            if (approve == null || (!approve && !view.canSendBack(need, note))) return
            need.roundId
        }
        is TaskNeed.Person -> {
            val step = view.workflow.steps.firstOrNull { it.id == need.stepId } ?: return
            if (approve != null || step.outcomes.none { it.name == outcome }) return
            need.roundId
        }
        else -> return
    }
    val key = "${host.id}/${view.id}/$roundId"
    val coordinator = app.overviewWorkflowAnswers
    val now = SystemClock.elapsedRealtime()
    if (lastAnswerKey == key && now - lastAnswerAt < 600L) return
    if (coordinator.isPending(key) || !verifying.add(key)) return
    lastAnswerAt = now
    lastAnswerKey = key
    val account = app.account
    val login = account.sessionGeneration
    val owner = host.state.value.accountId
    val epoch = host.state.value.onlineEpoch
    fun sameOwner() = app.account === account && login == account.sessionGeneration &&
        app.hostById(host.id) === host && host.state.value.accountId == owner
    app.launchPersistentAction {
        try {
            if (!sameOwner() || !host.isOnline) {
                app.showToast(YuyuStrings.t("Computer is offline"))
                return@launchPersistentAction
            }
            if (!host.answers.verifyAllow(allows = approve != false)) return@launchPersistentAction
            if (!sameOwner()) return@launchPersistentAction
            var toastId: Long? = null
            fun clearUndo() {
                if (toastId != null && app.state.value.toast?.id == toastId) app.dismissToast()
            }
            val scheduled = coordinator.schedule(
                key = key,
                send = {
                    answerPhases[key] = OverviewAnswerPhase.SENDING
                    clearUndo()
                    check(sameOwner() && host.isOnline) { staleRequest() }
                    checkTaskAnswer(app, host, epoch, view, need)
                    check(sameOwner()) { staleRequest() }
                    host.answers.givenHere(entryId) {
                        runCatching {
                            if (approve != null) host.client.reviewRound(view.id, roundId, approve, note)
                            else host.client.answerStep(view.id, roundId, requireNotNull(outcome), note)
                        }
                    }.getOrThrow()
                },
                onSuccess = {
                    answerPhases.remove(key)
                    if (sameOwner()) {
                        host.scheduleRefresh()
                        onSuccess()
                    }
                },
                onUndo = {
                    answerPhases.remove(key)
                    clearUndo()
                },
                onFailure = { error ->
                    if (sameOwner()) {
                        host.scheduleRefresh()
                        app.showToast(error.message?.takeIf(String::isNotBlank) ?: YuyuStrings.t("Could not approve step"))
                    }
                },
            )
            if (scheduled && coordinator.isPending(key) && key !in answerPhases) {
                answerPhases[key] = OverviewAnswerPhase.WAITING
                toastId = app.showOverviewUndo(YuyuStrings.t("Sending in 5 seconds")) { coordinator.undo(key) }
            }
        } finally {
            verifying.remove(key)
        }
    }
}

internal enum class OverviewAction { STOP, ARCHIVE, RESUME }

internal class OverviewActionGuard {
    private var lastAction: OverviewAction? = null
    private var lastIds = emptySet<String>()
    private var startedAt = 0L

    fun start(action: OverviewAction, ids: Set<String>, now: Long): Boolean {
        if (action == lastAction && ids == lastIds && now - startedAt < 600L) return false
        lastAction = action
        lastIds = ids
        startedAt = now
        return true
    }
}

/** The failure dialog can cover the toast. Both surfaces share a single undo for confirmed archives. */
internal class OverviewFailure(val messages: List<String>, val undo: (() -> Unit)?, val archived: Int)

internal class OverviewBatchResult(
    action: OverviewAction,
    results: List<Pair<OverviewWorkItem, String?>>,
    restore: (OverviewWorkItem) -> Unit,
) {
    val done = results.mapNotNull { (item, error) -> item.takeIf { error == null } }
    private var undone = false
    val undo: (() -> Unit)? = if (action == OverviewAction.ARCHIVE && done.isNotEmpty()) {
        {
            if (!undone) {
                undone = true
                done.forEach(restore)
            }
        }
    } else null
    val failure = results.mapNotNull { (item, error) -> error?.let { "${item.title} — $it" } }
        .takeIf { it.isNotEmpty() }?.let { OverviewFailure(it, undo, if (undo == null) 0 else done.size) }
}

/** Keep a running action across tab or detail changes. */
internal object OverviewActions {
    var busy by mutableStateOf(false)
        private set
    private val guard = OverviewActionGuard()

    fun apply(
        app: AppModel,
        action: OverviewAction,
        selected: List<OverviewWorkItem>,
        onFailure: (OverviewFailure) -> Unit,
    ) {
        if (busy || selected.isEmpty()) return
        if (!guard.start(action, selected.mapTo(mutableSetOf()) { it.id }, SystemClock.elapsedRealtime())) return
        busy = true
        val account = app.account
        val login = account.sessionGeneration
        fun connected(item: OverviewWorkItem) =
            account === app.account && account.sessionGeneration == login &&
                app.hostById(item.host.id) === item.host && item.host.isOnline &&
                item.host.state.value.accountId == item.state.accountId
        app.launchPersistentAction {
            try {
                val throttle = Semaphore(4)
                val results = coroutineScope {
                    selected.distinctBy { it.id }.map { item ->
                        async {
                            throttle.withPermit {
                                val error = try {
                                    check(connected(item)) { YuyuStrings.t("Computer is offline") }
                                    perform(app, item, action)
                                    null
                                } catch (cancel: CancellationException) {
                                    throw cancel
                                } catch (error: Throwable) {
                                    error.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Could not update item")
                                }
                                item to error
                            }
                        }
                    }.awaitAll()
                }
                if (account !== app.account || account.sessionGeneration != login) return@launchPersistentAction
                val batch = OverviewBatchResult(action, results) { item ->
                    if (!connected(item)) {
                        app.showToast(YuyuStrings.t("Computer is offline"))
                    } else {
                        item.task?.let { item.host.unarchiveTask(it.id, it.effectivePinScope) }
                        item.session?.let { item.host.unarchiveSession(it.id, it.effectivePinScope, it.scratch) }
                    }
                }
                val done = batch.done
                done.map { it.host }.distinct().forEach { it.scheduleRefresh() }
                if (batch.undo != null) {
                    app.showToast(
                        YuyuStrings.tf("Archived · %lld", done.size),
                        actionLabel = YuyuStrings.t("Undo"),
                        onAction = batch.undo,
                    )
                } else if (done.isNotEmpty()) {
                    app.showToast(
                        if (action == OverviewAction.STOP) YuyuStrings.tf("Stopped · %lld", done.size)
                        else YuyuStrings.t("Resumed"),
                    )
                }
                batch.failure?.let(onFailure)
            } finally {
                busy = false
            }
        }
    }

    private suspend fun perform(app: AppModel, item: OverviewWorkItem, action: OverviewAction) {
        val host = item.host
        val state = host.state.value
        val task = item.task
        val routine = item.routine
        val session = item.session
        when {
            task != null -> {
                val live = state.tasks.firstOrNull { it.id == task.id }
                check(live != null && live.createdAt == task.createdAt && live.archivedAt == null) { staleRequest() }
                when {
                    action == OverviewAction.STOP && item.canStop && live.isActiveWorkflowTask ->
                        host.client.cancelTask(task.id)
                    action == OverviewAction.ARCHIVE && item.canArchive && live.status == task.status ->
                        host.client.updateTask(task.id, archived = true)
                    else -> error(staleRequest())
                }
            }
            routine != null -> {
                val fresh = app.requests.state.value.routinesByHost[host.id]?.firstOrNull { it.id == routine.id }
                val run = fresh?.activeRun
                check(run != null && item.canStop && run.id == routine.activeRun?.id &&
                    run.status.isActive && action == OverviewAction.STOP
                ) { staleRequest() }
                host.client.cancelRun(run.id)
            }
            else -> {
                val id = session?.id ?: item.job?.sessionId ?: error(staleRequest())
                val live = state.sessions.firstOrNull { it.id == id } ?: error(staleRequest())
                check(!state.isSessionArchived(id) && (session == null || session.createdAt == live.createdAt)) {
                    staleRequest()
                }
                when {
                    action == OverviewAction.STOP && item.canStop && live.hasOpenTurn &&
                        (session == null || live.turnStartedAt == session.turnStartedAt) -> host.client.cancel(id)
                    action == OverviewAction.ARCHIVE && item.canArchiveSession(live, state) -> {
                        host.client.archive(id, subSessions = true)
                        app.notifications.cancelForSession(host.id, id)
                    }
                    action == OverviewAction.RESUME && item.canResume && session != null &&
                        !live.hasOpenTurn && live.interrupted == session.interrupted && live.lastTurn == session.lastTurn -> {
                        // A negative receipt is authoritative. Only an unsupported method may fall back to queue.
                        val resumed = if (live.isInterrupted) host.client.resumeInterruptedIfSupported(id) else null
                        if (resumed == null) {
                            val text = YuyuStrings.t("Continue")
                            val place = "overview-resume/$id/${live.lastTurn?.endedAt}"
                            host.sendOnce.send(place, id, listOf(text), arrived = { host.scheduleRefresh() }) { request ->
                                val current = host.state.value
                                check(app.hostById(host.id) === host && host.isOnline &&
                                    current.accountId == state.accountId && !current.isSessionArchived(id) &&
                                    current.session(id) == live
                                ) { staleRequest() }
                                host.client.queue(id, listOf(UserContent.Text(text)), requestId = request)
                            }
                        } else check(resumed) { YuyuStrings.t("Open session to resume") }
                    }
                    else -> error(staleRequest())
                }
            }
        }
    }
}
