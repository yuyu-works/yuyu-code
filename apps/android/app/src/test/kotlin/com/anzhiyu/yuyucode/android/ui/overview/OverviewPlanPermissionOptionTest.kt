package com.anzhiyu.yuyucode.android.ui.overview

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.permissionOptionId
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind

class OverviewPlanPermissionOptionTest {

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
}
