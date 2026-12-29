package com.anzhiyu.yuyucode.android.ui.overview

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.permissionOptionId
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.ToolEntry

class OverviewPlanPermissionOptionTest {

    @Test
    fun elevatedAndTruncatedRequestsNeedAnIndividualSessionReview() {
        val request = PendingPermission("approval", risk = PermissionRisk.SAFE)
        assertFalse(requiresSessionReview(request, ToolEntry.Kind.READ))
        assertTrue(requiresSessionReview(request.copy(mustAsk = true), ToolEntry.Kind.READ))
        assertTrue(requiresSessionReview(request.copy(clippedDetails = listOf("rawInput")), ToolEntry.Kind.READ))
        assertTrue(requiresSessionReview(request.copy(risk = PermissionRisk.RISKY), ToolEntry.Kind.READ))
        assertTrue(requiresSessionReview(request.copy(risk = PermissionRisk.DESTRUCTIVE), ToolEntry.Kind.READ))
        assertTrue(requiresSessionReview(request.copy(risk = null, risky = true), ToolEntry.Kind.READ))
    }

    private fun planOptions(preferredId: String?) = listOf(
        PendingPermission.Option(
            id = "exit-plan-auto",
            name = "Auto",
            kind = PermissionKind.ALLOW_ALWAYS,
        ),
        PendingPermission.Option(
            id = "exit-plan-accept-edits",
            name = "Accept edits",
            kind = PermissionKind.ALLOW_ALWAYS,
            preferred = if (preferredId == "exit-plan-accept-edits") true else null,
        ),
        PendingPermission.Option(
            id = "exit-plan-default",
            name = "Ask before edits",
            kind = PermissionKind.ALLOW_ONCE,
            preferred = if (preferredId == "exit-plan-default") true else null,
        ),
        PendingPermission.Option(
            id = "reject",
            name = "Keep planning",
            kind = PermissionKind.REJECT_ONCE,
            note = true,
        ),
    )

    @Test
    fun `approval selects the preferred allowed plan option and sends its option id`() {
        val cases = listOf(
            "exit-plan-default" to "exit-plan-default",
            "exit-plan-accept-edits" to "exit-plan-accept-edits",
            null to "exit-plan-auto",
        )

        for ((preferredId, expectedId) in cases) {
            val options = planOptions(preferredId)
            val selected = selectPlanPermissionOption(options, allows = true)
            assertEquals(expectedId, selected?.id, "preferred=$preferredId")
            assertTrue(selected?.kind?.allows == true, "preferred=$preferredId")

            val payload = planPermissionAnswerPayload(selected, "Proceed with this plan.")
            assertEquals(expectedId, permissionOptionId(options, "approve", payload), "preferred=$preferredId")
        }
    }

    @Test
    fun `request changes selects the note-taking reject option before other rejects`() {
        val options = listOf(
            PendingPermission.Option(
                id = "other-reject",
                name = "Decline",
                kind = PermissionKind.REJECT_ALWAYS,
                note = false,
            ),
        ) + planOptions(null)

        val selected = selectPlanPermissionOption(options, allows = false)

        assertEquals("reject", selected?.id)
        assertEquals("reject", permissionOptionId(options, "reject_once", planPermissionAnswerPayload(selected, "Revise it.")))
    }

    @Test
    fun `overview permission payload includes notes only when the selected option accepts them`() {
        val noteFree = PendingPermission.Option(
            id = "allow-once",
            name = "Allow once",
            kind = PermissionKind.ALLOW_ONCE,
            note = false,
        )
        val noteTaking = noteFree.copy(id = "continue-plan", note = true)

        val permissionPayload = overviewPermissionAnswerPayload(
            mapOf("optionId" to noteFree.id, "note" to "stale note"),
            noteFree,
            " Keep it short. ",
        )
        val planPayload = planPermissionAnswerPayload(noteFree, "Keep it short.")

        assertEquals(mapOf("optionId" to "allow-once"), permissionPayload)
        assertEquals(mapOf("optionId" to "allow-once"), planPayload)
        assertEquals(
            mapOf("optionId" to "continue-plan", "note" to "Keep it short."),
            planPermissionAnswerPayload(noteTaking, " Keep it short. "),
        )
    }
}
