package com.anzhiyu.yuyucode.kit.model

/** Read only the current file's instructions. A staged replacement has its own version review. */
fun WorkflowEntry.approvalReview(index: Int, locale: String): WorkflowApprovalReview? {
    if (approval != WorkflowApproval.PENDING && approval != WorkflowApproval.CHANGED) return null
    val flow = workflow ?: return null
    val step = flow.steps.getOrNull(index) ?: return null
    val outcomes = step.outcomes.mapNotNull { outcome ->
        val label = flow.outcomeName(step.id, outcome.name, locale)
        val end = outcome.end
        when {
            end != null -> WorkflowReviewOutcome.End(label, end)
            flow.isBack(step.id, outcome) -> WorkflowReviewOutcome.SendBack(
                label, flow.stepName(step.id, locale), outcome.to.map { flow.stepName(it, locale) },
                outcome.limit ?: flow.sendBackLimit,
            )
            else -> null
        }
    }
    return WorkflowApprovalReview(step.promptPreview, outcomes)
}

data class WorkflowApprovalReview(val prompt: String?, val outcomes: List<WorkflowReviewOutcome>)

sealed interface WorkflowReviewOutcome {
    val label: String

    data class End(override val label: String, val result: TaskEnd) : WorkflowReviewOutcome
    data class SendBack(
        override val label: String,
        val from: String,
        val to: List<String>,
        val limit: Int,
    ) : WorkflowReviewOutcome
}
