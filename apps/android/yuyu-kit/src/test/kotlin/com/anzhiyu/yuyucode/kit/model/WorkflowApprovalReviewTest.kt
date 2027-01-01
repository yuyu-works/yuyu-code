package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class WorkflowApprovalReviewTest {
    private val entry = ModelJson.decodeFromString<WorkflowEntry>(
        """{
            "id":"w","name":"Build","approval":"pending","workflow":{
              "name":"Build","sendBackLimit":5,
              "locales":{"zh-CN":{"steps":{"review":"Review translation","draft":"Draft translation"},
                "outcomes":{"review":{"Fix":"Rework"}}}},
              "steps":[
                {"id":"draft","name":"Draft","prompt":"  \n Write it. \r\nSecond line.","hint":"Not the prompt.",
                 "outcomes":[{"name":"Ready","to":["review"]}]},
                {"id":"review","name":"Review","by":"you","prompt":"  ","hint":"Choose",
                 "outcomes":[{"name":"Pass","end":"done"},{"name":"Decline","end":"dropped"},
                   {"name":"","end":"new-kind"},{"name":"Fix","to":["draft","review"],"limit":2},
                   {"name":"Again","to":["review"]}]}
              ]
            }
        }""",
    )

    @Test
    fun pendingAndChangedEntriesUseTheirOwnStepsAndKeepForwardEdgesInTheGraph() {
        for (approval in listOf(WorkflowApproval.PENDING, WorkflowApproval.CHANGED)) {
            val current = entry.copy(approval = approval)
            val first = requireNotNull(current.approvalReview(0, "en"))
            assertEquals("Write it.", first.prompt)
            assertEquals(emptyList<WorkflowReviewOutcome>(), first.outcomes)
            assertNull(current.approvalReview(8, "en"))
        }
        for (approval in listOf(WorkflowApproval.APPROVED, WorkflowApproval.OFFICIAL, WorkflowApproval.UNKNOWN)) {
            assertNull(entry.copy(approval = approval).approvalReview(0, "en"))
        }
        assertNull(entry.copy(workflow = null).approvalReview(0, "en"))
    }

    @Test
    fun outcomesPreserveOrderUnknownEndsAndMultiTargetReturnsWithTheirOwnLimits() {
        val review = requireNotNull(entry.approvalReview(1, "zh-CN"))
        assertNull(review.prompt)
        assertEquals(
            listOf(
                WorkflowReviewOutcome.End("Pass", TaskEnd.DONE),
                WorkflowReviewOutcome.End("Decline", TaskEnd.DROPPED),
                WorkflowReviewOutcome.End("", TaskEnd.UNKNOWN),
                WorkflowReviewOutcome.SendBack("Rework", "Review translation", listOf("Draft translation", "Review translation"), 2),
                WorkflowReviewOutcome.SendBack("Again", "Review translation", listOf("Review translation"), 5),
            ),
            review.outcomes,
        )
        assertEquals("Fix", entry.workflow!!.steps[1].outcomes[3].name)
    }
}
