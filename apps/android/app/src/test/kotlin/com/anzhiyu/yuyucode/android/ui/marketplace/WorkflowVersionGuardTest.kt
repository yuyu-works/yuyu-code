package com.anzhiyu.yuyucode.android.ui.marketplace

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class WorkflowVersionGuardTest {

    @Test
    fun `workflow detail screen enforces comparison sheet, pause, auth, and conflict reload`() {
        val detail = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/WorkflowDetailScreen.kt")
            .readText()
        val sheet = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/WorkflowVersionSheet.kt")
            .readText()

        assertTrue("WorkflowVersionReviewPolicy.evaluate(" in detail)
        assertTrue("WorkflowVersionReviewPolicy.verifyBeforeApprovePending(" in detail)
        assertTrue("WorkflowVersionReviewPolicy.currentApprovalHash(" in detail)
        assertTrue("ANSWER_PAUSE_OPEN_MS" in detail)
        assertTrue("host.client.keepMyWorkflow(" in detail)
        assertTrue("host.client.undoWorkflowApprove(" in detail)
        assertTrue("triggerConflictReload()" in detail)
        assertTrue("WorkflowVersionReviewBody(" in detail)
        assertTrue("WorkflowVersionActionBar(" in detail)
        assertTrue("YuyuBrand.workflowServerName(" in sheet)
        assertTrue("YuyuBrand.workflowSkillName(" in sheet)

        // Pending banner on the detail screen only opens the comparison sheet and never approves directly.
        val bannerBlock = detail.substringAfter("""item(key = "workflow_pending_version")""")
            .substringBefore("// 1. ")
        assertTrue("Compare new version" in bannerBlock)
        assertTrue("WorkflowFileSheetTarget.PendingVersion" in bannerBlock)
        assertFalse("approveWorkflow(" in bannerBlock)
    }
}
