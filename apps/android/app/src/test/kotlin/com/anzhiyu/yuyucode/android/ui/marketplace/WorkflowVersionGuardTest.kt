package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.model.ApprovedWorkflow
import com.anzhiyu.yuyucode.kit.model.PendingWorkflowRead
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowFile
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionDiff
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class WorkflowVersionGuardTest {

    private fun sampleWorkflow(name: String): Workflow = Workflow(
        format = 2,
        name = name,
        steps = listOf(WorkflowStep(id = "plan", name = "Plan", prompt = "Do work.", by = StepBy.AGENT)),
    )

    @Test
    fun `app module can call public WorkflowVersionDiff normalizedHost across module boundary`() {
        assertEquals("build-box", WorkflowVersionDiff.normalizedHost(" build-box "))
        assertNull(WorkflowVersionDiff.normalizedHost("local"))
        assertNull(WorkflowVersionDiff.normalizedHost("self"))
        assertNull(WorkflowVersionDiff.normalizedHost("this"))
        assertNull(WorkflowVersionDiff.normalizedHost("  "))
    }

    @Test
    fun `approve replaces cached text and clears baseline while undo invalidates text and blocks approval until reload`() {
        val entryA = WorkflowEntry(
            id = "ship",
            name = "Ship",
            workflow = sampleWorkflow("Ship A"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-a",
            file = "/workflows/ship.yaml",
            pending = WorkflowEntry.PendingVersion(hash = "hash-b", version = "2.0.0", edited = true, keepable = true),
        )
        val pendingB = PendingWorkflowRead(
            hash = "hash-b",
            version = "2.0.0",
            edited = true,
            keepable = true,
            text = "name: Ship B\n",
            workflow = sampleWorkflow("Ship B"),
        )
        val baselineOld = ApprovedWorkflow(hash = "hash-old", text = "name: Old\n")
        val initial = WorkflowDetailSnapshot().onReadSucceeded(
            WorkflowFile(
                entry = entryA,
                text = "name: Ship A\n",
                approved = baselineOld,
                pending = pendingB,
            ),
        )

        // 1. Approving B replaces A's text with B's reviewed text and clears stale approved/pending even if follow-up read fails.
        val approvedEntryB = entryA.copy(
            workflow = sampleWorkflow("Ship B"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-b",
            pending = null,
            replacedCopy = "copy-42",
        )
        val afterApprove = initial.onApprovedPending(
            approved = approvedEntryB,
            shownHash = "hash-b",
            reviewedText = "name: Ship B\n",
        )
        assertEquals("hash-b", afterApprove.file?.entry?.hash)
        assertEquals("name: Ship B\n", afterApprove.file?.text)
        assertNull(afterApprove.file?.approved)
        assertNull(afterApprove.file?.pending)
        assertNull(afterApprove.file?.entry?.replacedCopy)
        assertFalse(afterApprove.awaitingMatchingRead)
        assertTrue(afterApprove.canReuseForCurrentSheet(afterApprove.file!!.entry))

        // 2. Undoing back to changed/unapproved A when the follow-up read fails invalidates B's text and disables A approval.
        val restoredChangedA = entryA.copy(
            approval = WorkflowApproval.CHANGED,
            hash = "hash-a",
            pending = null,
        )
        val afterUndo = afterApprove.onUndoneApprove(restoredChangedA)
        assertEquals("hash-a", afterUndo.file?.entry?.hash)
        assertNull(afterUndo.file?.text)
        assertNull(afterUndo.file?.approved)
        assertNull(afterUndo.file?.pending)
        assertTrue(afterUndo.awaitingMatchingRead)
        assertFalse(afterUndo.canReuseForCurrentSheet(restoredChangedA))
        assertNull(afterUndo.currentApprovalHash(isOnline = true))

        // 3. Only after a matching read succeeds for A do cached text and approval become available again.
        val reloadedA = WorkflowFile(
            entry = restoredChangedA,
            text = "name: Ship A\n",
            approved = baselineOld,
            pending = null,
        )
        val afterReload = afterUndo.onReadSucceeded(reloadedA)
        assertFalse(afterReload.awaitingMatchingRead)
        assertEquals("name: Ship A\n", afterReload.file?.text)
        assertEquals(baselineOld, afterReload.file?.approved)
        assertTrue(afterReload.canReuseForCurrentSheet(restoredChangedA))
        assertEquals("hash-a", afterReload.currentApprovalHash(isOnline = true))
        assertNull(afterReload.currentApprovalHash(isOnline = false))
    }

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
