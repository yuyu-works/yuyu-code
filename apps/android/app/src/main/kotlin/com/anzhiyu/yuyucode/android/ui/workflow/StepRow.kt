package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.runtime.Immutable
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.cards.currentWorkText
import com.anzhiyu.yuyucode.kit.model.HandIn
import com.anzhiyu.yuyucode.kit.model.RoundState
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.StepLook
import com.anzhiyu.yuyucode.kit.model.StuckReason
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.agentOf
import com.anzhiyu.yuyucode.kit.model.firstLine
import com.anzhiyu.yuyucode.kit.model.latestRound
import com.anzhiyu.yuyucode.kit.model.look

/** What a step made, on its card. */
internal sealed interface StepOutput {
    /** The document a round handed in. */
    data class Document(val roundId: String, val title: String) : StepOutput

    /** What stands in the workflow's own worktree. */
    data object Changes : StepOutput
}

internal enum class StepTap { Unfold, Pick }

/** What a workflow's page says of one of its steps, as a card and as a node of its chart. */
@Immutable
internal data class StepRow(
    val id: String,
    val number: Int,
    val name: String,
    val look: StepLook,
    val person: Boolean,
    val agentId: String?,
    /** Who does it, in words; null while the workflow was not read, so nobody is named by guess. */
    val who: String?,
    val round: Int,
    val line: String?,
    val startedAt: Double?,
    val endedAt: Double?,
    val output: StepOutput?,
    val tap: StepTap?,
    val hostId: String? = null,
) {
    /** Who does it, and which time this is when it was sent back. */
    val under: String get() = listOfNotNull(who, if (round > 1) YuyuStrings.tf("Round %lld", round) else null).joinToString(" · ")

    /** How it stands in words, with [nowMs] on the computer's clock. */
    fun standing(nowMs: Double): String? = when (look) {
        StepLook.DONE -> if (startedAt != null && endedAt != null) tookText(endedAt - startedAt) else null
        StepLook.NOW -> sinceText(startedAt, nowMs)
        StepLook.WAIT -> YuyuStrings.t("Needs you")
        StepLook.STUCK -> YuyuStrings.t("Stuck")
        StepLook.UNSEEN -> YuyuStrings.t("Progress unknown")
        StepLook.CUT -> YuyuStrings.t("Stopped here")
        StepLook.AHEAD -> YuyuStrings.t("Not started yet")
    }
}

/** How long something has been at it, which says little in its first minute. */
internal fun sinceText(startedAt: Double?, nowMs: Double): String {
    val ms = if (startedAt != null) nowMs - startedAt else 0.0
    return if (ms < 60_000) YuyuStrings.t("Just started") else tookText(ms)
}

/** [changed] says the workflow's own worktree holds changes, which are of the last step that writes them. */
internal fun TaskSummary.stepRows(view: TaskView?, state: HostUiState, away: Boolean, changed: Boolean): List<StepRow> {
    val writer = if (changed) view?.lastWriter else null
    return steps.mapIndexed { index, step ->
        val made = view?.workflow?.steps?.firstOrNull { it.id == step.id }
        val last = view?.latestRound(step.id)
        val look = look(step, away)
        val person = made?.by == StepBy.YOU
        val agent = if (person) null else view?.agentOf(step) ?: step.agentId
        val document = last?.document
        val hostId = last?.hostId ?: step.hostId ?: step.roundSessions?.lastOrNull()?.hostId
        StepRow(
            hostId = hostId,
            id = step.id, number = index + 1, name = step.shownName(view), look = look, person = person, agentId = agent,
            who = when {
                person -> YuyuStrings.t("Yours (workflow)")
                agent != null -> state.agents.firstOrNull { it.id == agent }?.name ?: agent
                view != null -> YuyuStrings.t("Agent picked for it")
                else -> null
            },
            round = step.rounds,
            line = if (look == StepLook.NOW && last?.state == RoundState.PICKING) YuyuStrings.t("Picking who's next")
            else step.line(look, view, step.sessionId?.takeIf { hostId.isNullOrBlank() || hostId == state.id }?.let(state::session)),
            startedAt = step.startedAt, endedAt = step.endedAt,
            output = when {
                document != null -> StepOutput.Document(last.id, document.title)
                writer == step.id -> StepOutput.Changes
                else -> null
            },
            tap = when {
                look != StepLook.AHEAD -> if (view != null) StepTap.Unfold else null
                status == TaskStatus.RUNNING && !away && made?.by == StepBy.AGENT -> StepTap.Pick
                else -> null
            },
        )
    }
}

/** The last step that came to work whose hand-in is its changes to the files. */
private val TaskView.lastWriter: String?
    get() = workflow.steps.lastOrNull {
        it.by == StepBy.AGENT && it.handIn != HandIn.DOCUMENT && it.reviewOf.isEmpty() && latestRound(it.id) != null
    }?.id

/** The one line a step has for someone reading. */
private fun TaskStepSummary.line(look: StepLook, view: TaskView?, session: SessionSummary?): String? {
    val purpose = firstLine(view?.workflow?.steps?.firstOrNull { it.id == id }?.prompt)
    return when (look) {
        StepLook.DONE -> firstLine(view?.latestRound(id)?.note) ?: firstLine(generatedTitle) ?: purpose
        StepLook.NOW -> doing(session) ?: purpose
        StepLook.UNSEEN -> doing(session)?.let { YuyuStrings.tf("Before it went offline: %@", it) } ?: purpose
        StepLook.WAIT -> firstLine(question) ?: purpose
        StepLook.STUCK -> view?.latestRound(id)?.stuck?.let { it.reason.words() } ?: purpose
        StepLook.CUT -> firstLine(generatedTitle) ?: YuyuStrings.t("Stopped before it was done")
        StepLook.AHEAD -> null
    }
}

/** What a step at work does now: its plan's step, the name its agent gave it, or its last call. */
private fun TaskStepSummary.doing(session: SessionSummary?): String? =
    firstLine(session?.plan?.current?.text) ?: firstLine(generatedTitle) ?: firstLine(session?.currentWorkText())

private fun StuckReason.words(): String = YuyuStrings.t(
    when (this) {
        StuckReason.SEND_BACK_LIMIT -> "Send-back limit reached"
        StuckReason.NO_REPORT -> "The agent finished without reporting an outcome"
        StuckReason.NO_PICK -> "No agent could be chosen for the next step"
        StuckReason.PICKS_REFUSED -> "The chosen agent could not start"
        StuckReason.SESSION_GONE -> "The step's session is gone"
        StuckReason.START_FAILED -> "Could not start the step"
        StuckReason.MERGE_FAILED -> "Could not merge step branches"
        StuckReason.PATHS_OUTSIDE -> "The step changed files outside its allowed paths."
        StuckReason.UNKNOWN -> "This step is stuck"
    },
)
