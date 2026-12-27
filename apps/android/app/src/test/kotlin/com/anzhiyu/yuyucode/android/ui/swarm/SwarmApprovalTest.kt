package com.anzhiyu.yuyucode.android.ui.swarm

import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/** What the team panel shows of a member's request before it is approved there. */
class SwarmApprovalTest {
    @Test
    fun `shows the whole command beside its reasons`() {
        val session = SessionSummary("s:1", "claude-code", "/work", status = SessionStatus.AWAITING_PERMISSION)
        val worker = SwarmMemberSessionBinding("atlas", session.id, session)
        val script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"
        val permission = PendingPermission("r:1", reason = "Auto mode asks before a script")
        val own = ToolEntry(
            id = "e:1",
            title = "Print three lines",
            toolKind = ToolEntry.Kind.EXECUTE,
            rawInput = script,
            description = "Counts to three",
            permission = permission,
        )
        val passedOn = BotWorkRequestEntry(
            id = "e:2",
            toolTitle = "Print three lines",
            toolKind = ToolEntry.Kind.EXECUTE,
            rawInput = script,
            permission = permission,
            reason = "Counts to three",
        )
        for (request in listOf(ThreadRequest.Permission(own, permission), ThreadRequest.BotWorkRequest(passedOn))) {
            val approval = extractSwarmApproval(request, worker, askedAtMs = 1, fallbackTitle = "Permission")
            assertEquals("Print three lines", approval.heading)
            assertEquals(script, approval.command)
            assertNull(approval.ask)
            assertNotNull(approval.permission)
            assertEquals(request, approval.workRequest ?: approval.permission)
            val presentation = buildPermissionRequestPresentation(approval.permission!!)
            assertEquals(script, presentation.targetText)
            assertEquals(listOf("Counts to three", "Auto mode asks before a script"), presentation.agentWords)
        }
    }
    @Test
    fun `without an Allow once option Swarm offers Open session instead of silently sending Always allow`() {
        val perm = PendingPermission(
            requestId = "r:always",
            options = listOf(
                PendingPermission.Option("always-1", "Always allow", PermissionKind.ALLOW_ALWAYS),
                PendingPermission.Option("deny-1", "Deny", PermissionKind.REJECT_ONCE),
            ),
        )
        val req = ThreadRequest.Permission(
            tool = ToolEntry(id = "e:always", title = "Run", toolKind = ToolEntry.Kind.EXECUTE, rawInput = "pnpm test"),
            permission = perm,
        )
        val approval = permissionApproval(req, "e:always", "atlas", "s:1", 1L)
        assertNull(approval.approveOptionId)
        assertEquals("deny-1", approval.rejectOptionId)
    }
}
