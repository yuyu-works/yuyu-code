package com.anzhiyu.yuyucode.kit.model

// What one step of a workflow says about itself in a line, on its card and on its page.

/** How a step stands to someone reading, which an ended or unseen workflow changes. */
enum class StepLook { DONE, NOW, WAIT, STUCK, UNSEEN, CUT, AHEAD }

private val MARKDOWN_OPENER = Regex("""^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)""")

/** The first line with words in it, without the Markdown that would open one. */
fun firstLine(text: String?): String? =
    text?.lineSequence()?.firstOrNull { it.isNotBlank() }?.replace(MARKDOWN_OPENER, "")?.trim()?.takeIf { it.isNotEmpty() }

/** [away] is a computer out of reach, whose last word on a step at work may be old. */
fun TaskSummary.look(step: TaskStepSummary, away: Boolean = false): StepLook = when {
    step.state == StepState.DONE -> StepLook.DONE
    status == TaskStatus.DONE -> StepLook.AHEAD
    status == TaskStatus.CANCELLED || status == TaskStatus.DROPPED ->
        if (step.wasCut) StepLook.CUT else StepLook.AHEAD
    step.state == StepState.WAITING || step.state == StepState.NOT_REACHED -> StepLook.AHEAD
    away || step.state == StepState.UNKNOWN -> StepLook.UNSEEN
    step.state == StepState.NEEDS_YOU -> StepLook.WAIT
    step.state == StepState.ERROR -> StepLook.STUCK
    else -> StepLook.NOW
}

fun TaskView.latestRound(stepId: String): RoundView? = rounds.lastOrNull { it.stepId == stepId }

/**
 * The row of each step in its flowchart, from the first: a step comes after the last one that leads
 * to it, else after the one before it, so steps that run at the same time share a row.
 */
fun Workflow.stepRows(): Map<String, Int> {
    val rows = LinkedHashMap<String, Int>()
    steps.forEachIndexed { index, step ->
        val before = steps.take(index)
        val leading = before.filter { from -> from.outcomes.any { step.id in it.to && !isBack(from.id, it) } }
        val above = leading.mapNotNull { rows[it.id] }.maxOrNull() ?: before.lastOrNull()?.let { rows[it.id] }
        rows[step.id] = (above ?: -1) + 1
    }
    return rows
}

/** Who does a step, as far as it is settled: whoever did it last, or whom the user chose for it. */
fun TaskView.agentOf(step: TaskStepSummary): String? =
    latestRound(step.id)?.by?.agentId ?: step.agentId ?: pins[step.id]?.agentId ?: lockedPick?.agentId

/** What came out of the whole of it, as the last step that said something put it. */
val TaskView.conclusion: String? get() = firstLine(rounds.lastOrNull { !it.note.isNullOrBlank() }?.note)
