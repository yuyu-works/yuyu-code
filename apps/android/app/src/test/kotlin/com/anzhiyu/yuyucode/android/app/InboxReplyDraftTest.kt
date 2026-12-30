package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.AgentInboxApprovalAction
import com.anzhiyu.yuyucode.kit.model.AgentInboxApprovalSubmission
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class InboxReplyDraftTest {
    @Test
    fun approvalConsumesNoteAndDraftReconciliationPreservesUserText() {
        assertFalse(AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, "Hold off").consumesNote)
        assertFalse(AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, "   ").consumesNote)
        assertTrue(AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, "Wait for CI").consumesNote)
        assertEquals("Message 1", InboxReplyDraft.reconcileAfterFailedSend("", "Message 1", true))
        assertEquals("Message 1", InboxReplyDraft.reconcileAfterFailedSend("   \n", "Message 1", true))
        assertEquals("Message 2", InboxReplyDraft.reconcileAfterFailedSend("Message 2", "Message 1", true))
        assertEquals("", InboxReplyDraft.reconcileAfterFailedSend("", "Message 1", false))
    }

    @Test
    fun onlyReadStateAndItsTimestampMayChangeAfterReview() {
        val item = AgentInboxItem(
            id = "m", sessionId = "s", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, title = "Question", unread = true,
        )
        assertTrue(item.matchesInboxReview(item.copy(unread = false, updatedAt = 3.0)))
        assertFalse(item.matchesInboxReview(item.copy(context = "A different action")))
        assertFalse(item.matchesInboxReview(item.copy(title = "A different question")))
        assertFalse(item.matchesInboxReview(item.copy(status = AgentInboxStatus.DONE)))
        assertFalse(item.matchesInboxReview(item.copy(sessionId = "another")))
    }
}
