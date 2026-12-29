package com.anzhiyu.yuyucode.android.ui.swarm

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_OPEN_MS
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTask
import com.anzhiyu.yuyucode.kit.model.SwarmLaneTaskStatus
import com.anzhiyu.yuyucode.kit.model.SwarmPendingApproval
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry

/** The dialog of a swarm's waiting block holds its answers when another request takes the place of the one shown. */
class SwarmAnswerPauseTest {

    private var time = 1_000L
    private val pause = AnswerPause { time }

    private fun approval(requestId: String): SwarmPendingApproval {
        val pending = PendingPermission(
            requestId = requestId,
            options = listOf(PendingPermission.Option(id = "allow", name = "Allow", kind = PermissionKind.ALLOW_ONCE)),
        )
        val request = ThreadRequest.Permission(ToolEntry(id = "tool", title = "Run", permission = pending), pending)
        return permissionApproval(request, "entry", "atlas", "s", 0L)
    }

    private fun show(approval: SwarmPendingApproval) {
        val block = SwarmLaneTask(
            id = "ask-${approval.sessionId}-${approval.entryId}",
            agentId = approval.memberName,
            title = approval.title,
            status = SwarmLaneTaskStatus.WAITING,
            start = 0L,
            approval = approval,
        )
        val item = swarmAnswerable(block, approval)
        pause.show(item, listOf(item.id))
    }

    @Test
    fun `approval opens the requested member and entry`() {
        val current = approval("one")
        val request = SwarmApprovalOpenRequest("swarm", current.sessionId, current.entryId, 1L)
        fun task(approval: SwarmPendingApproval) = SwarmLaneTask(
            id = "ask-${approval.sessionId}-${approval.entryId}",
            agentId = approval.memberName,
            title = approval.title,
            status = SwarmLaneTaskStatus.WAITING,
            start = 0L,
            approval = approval,
        )
        val other = task(current.copy(sessionId = "other"))
        val next = task(current.copy(entryId = "next"))
        val placeholder = task(current.copy(entryId = "pending"))
        assertEquals(null, request.target(listOf(other)))
        assertEquals(null, request.target(listOf(other, next)))
        assertEquals(null, request.target(listOf(placeholder)))
        assertEquals(task(current), request.target(listOf(other, next, task(current))))
        assertEquals(next, request.copy(entryId = "pending").target(listOf(other, next)))
    }

    @Test
    fun `opening the dialog and replacing its request both hold answers for a moment`() {
        show(approval("first"))
        assertTrue(pause.active)
        assertEquals(ANSWER_PAUSE_OPEN_MS, pause.remainingMs)
        time += ANSWER_PAUSE_OPEN_MS
        assertFalse(pause.active)

        show(approval("second"))
        assertTrue(pause.press().dropped)
        assertEquals(ANSWER_PAUSE_MS, pause.remainingMs)
        time += ANSWER_PAUSE_MS
        assertFalse(pause.press().dropped)
    }

    @Test
    fun `the same request drawn again after opening holds nothing more`() {
        show(approval("first"))
        time += ANSWER_PAUSE_OPEN_MS
        val openCount = pause.count
        repeat(3) { show(approval("first")) }
        assertFalse(pause.active)
        assertEquals(openCount, pause.count)
    }
}
