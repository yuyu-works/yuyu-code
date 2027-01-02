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
import com.anzhiyu.yuyucode.kit.model.WorkflowVersionReviewPolicy
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class WorkflowVersionGuardTest {

    @Test
    fun workflowRemovalMenuAndPromptUseTheConfirmedFile() {
        val detail = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/WorkflowDetailScreen.kt").readText()
        val eligibility = detail.substringAfter("val removalAvailability =").substringBefore("Column(")
        assertTrue(eligibility.contains("WorkflowRemoval.availability(entry, supportsBrokenRemoval)"))
        assertTrue(eligibility.contains("val canDelete = removalAvailability == WorkflowRemoval.Availability.AVAILABLE"))
        assertTrue(detail.substringAfter("if (canDelete)").substringBefore("LazyColumn(").contains("confirmRemove = WorkflowRemoval(host.id, entry)"))
        val hint = detail.substringBefore("text = YuyuStrings.t(\"Remove this workflow file on that computer.\")")
        assertTrue(hint != detail)
        assertEquals(
            "(removalAvailability == WorkflowRemoval.Availability.ON_COMPUTER) {",
            hint.substringAfterLast("if ").lineSequence().first().trim(),
        )
        val prompt = detail.substringAfter("if (removal.entry.workflow == null)").substringBefore("AlertDialog(")
        assertTrue(prompt.contains("Only this damaged workflow file will be removed."))
        assertTrue(prompt.contains("This workflow will be deleted from this computer."))
    }

    @Test
    fun unreadableWorkflowUsesOneFallbackAfterLoading() {
        val detail = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/WorkflowDetailScreen.kt").readText()
        val issues = detail.substringAfter("// 3. 校验错误列表", "").substringBefore("// 4.", "")
        assertTrue(issues.contains("if (entry.problems.isNotEmpty())"))
        assertTrue(issues.contains("else if (workflow == null && !loading && error.isNullOrBlank() && !snapshot.awaitingMatchingRead)"))
        assertTrue(issues.contains("YuyuStrings.t(\"Couldn't read the file\")"))
        assertTrue(detail.contains("enabled = entry.usable && entry.enabled"))
    }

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

        // Both disabled offline retry buttons must display a clear reconnect hint, and all read sites check readGeneration.
        assertTrue(detail.split("workflowOfflineRetryHint(").size - 1 >= 3)
        assertTrue("snapshot.isCurrentRead(readToken)" in detail)
        assertTrue("val readToken = currentReadGeneration()" in detail)
        assertTrue("current.entry.hash == targetHash" in detail)

        // Version review sheet keys LaunchedEffect on live entry.pending?.hash without resetting remember state.
        val sheetBlock = detail.substringAfter("private fun WorkflowFileSheet(")
            .substringBefore("internal data class WorkflowUseRowState(")
        assertTrue("val livePendingHash = if (isVersionReview) entry.pending?.hash else null" in sheetBlock)
        assertTrue("sheetReadState.effectAction(" in sheetBlock)
        assertTrue("sheetReadState.onReadStarted(" in sheetBlock)
        assertTrue("sheetReadState.onReadFinished(" in sheetBlock)
        assertTrue("sheetReadState.onDismissing()" in sheetBlock)
        val launchedEffectBlock = sheetBlock.substringAfter("val currentIsBusy by rememberUpdatedState(isBusy)")
            .substringBefore("val latestEntryState = rememberUpdatedState(entry)")
        assertTrue("livePendingHash," in launchedEffectBlock)
        val rememberBlock = sheetBlock.substringAfter("val livePendingHash =")
            .substringBefore("LaunchedEffect(pauseGeneration, isVersionReview)")
        assertFalse("remember(entry.id, livePendingHash" in rememberBlock)
        assertFalse("livePendingHash)" in rememberBlock)
    }

    @Test
    fun `late stale reads cannot overwrite newer state after approve and undo`() {
        val entryA = WorkflowEntry(
            id = "ship",
            name = "Ship",
            workflow = sampleWorkflow("Ship A"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-a",
            file = "/workflows/ship.yaml",
            pending = WorkflowEntry.PendingVersion(hash = "hash-b", version = "2.0.0", edited = true, keepable = true),
        )
        val fileA = WorkflowFile(entry = entryA, text = "name: Ship A\n")
        val initial = WorkflowDetailSnapshot().onReadSucceeded(fileA)

        // 1. Slow read for A starts at generation 0.
        val slowReadAToken = initial.readGeneration

        // 2. Approve B arrives (advancing generation to 1), and a follow-up read for B starts at generation 1.
        val entryB = entryA.copy(
            workflow = sampleWorkflow("Ship B"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-b",
            pending = null,
            replacedCopy = "copy-42",
        )
        val afterApproveB = initial.onApprovedPending(
            approved = entryB,
            shownHash = "hash-b",
            reviewedText = "name: Ship B\n",
        )
        assertTrue(afterApproveB.readGeneration > slowReadAToken)
        val lateReadBToken = afterApproveB.readGeneration

        // 3. Undo restores changed A (advancing generation to 2) and waits for a matching read.
        val restoredChangedA = entryA.copy(
            approval = WorkflowApproval.CHANGED,
            hash = "hash-a",
            pending = null,
        )
        val afterUndo = afterApproveB.onUndoneApprove(restoredChangedA)
        assertTrue(afterUndo.readGeneration > lateReadBToken)
        assertTrue(afterUndo.awaitingMatchingRead)
        assertNull(afterUndo.file?.text)

        // 4. Late read for B arrives after undo -> dropped wholesale (page must NOT show B again or clear awaitingMatchingRead).
        val fileB = WorkflowFile(entry = entryB.copy(replacedCopy = null), text = "name: Ship B\n")
        val afterLateB = afterUndo.onReadSucceeded(fileB, lateReadBToken)
        assertEquals("hash-a", afterLateB.file?.entry?.hash)
        assertNull(afterLateB.file?.text)
        assertTrue(afterLateB.awaitingMatchingRead)
        assertNull(afterLateB.currentApprovalHash(isOnline = true))

        // 5. Even older slow read for A arrives -> also dropped, awaitingMatchingRead stays true.
        val afterSlowA = afterLateB.onReadSucceeded(fileA, slowReadAToken)
        assertEquals("hash-a", afterSlowA.file?.entry?.hash)
        assertNull(afterSlowA.file?.text)
        assertTrue(afterSlowA.awaitingMatchingRead)

        // 6. Fresh read started after undo succeeds and clears awaitingMatchingRead.
        val freshReadToken = afterSlowA.readGeneration
        val reloadedA = WorkflowFile(entry = restoredChangedA, text = "name: Ship A\n")
        val afterFreshA = afterSlowA.onReadSucceeded(reloadedA, freshReadToken)
        assertFalse(afterFreshA.awaitingMatchingRead)
        assertEquals("name: Ship A\n", afterFreshA.file?.text)
        assertEquals("hash-a", afterFreshA.currentApprovalHash(isOnline = true))

        // 7. Keep-mine and entry updates also advance readGeneration so older reads are dropped.
        val beforeKeepToken = afterFreshA.readGeneration
        val afterKeep = afterFreshA.onKeptMine(entryA.copy(pending = null))
        assertTrue(afterKeep.readGeneration > beforeKeepToken)
        assertEquals(afterKeep, afterKeep.onReadSucceeded(fileB, beforeKeepToken))

        val beforeUpdateToken = afterKeep.readGeneration
        val afterUpdate = afterKeep.onEntryUpdated(entryB)
        assertTrue(afterUpdate.readGeneration > beforeUpdateToken)
        assertEquals(afterUpdate, afterUpdate.onReadSucceeded(fileA, beforeUpdateToken))
    }

    @Test
    fun `approving current A does not pair cached B text when snapshot switched to B mid-flight`() {
        val entryB = WorkflowEntry(
            id = "ship",
            name = "Ship",
            workflow = sampleWorkflow("Ship B"),
            approval = WorkflowApproval.CHANGED,
            hash = "hash-b",
            file = "/workflows/ship.yaml",
        )
        val snapshotB = WorkflowDetailSnapshot().onReadSucceeded(
            WorkflowFile(entry = entryB, text = "name: Ship B\n"),
        )
        val approvedEntryA = entryB.copy(
            workflow = sampleWorkflow("Ship A"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-a",
        )

        val result = snapshotB.onApprovedCurrent(approved = approvedEntryA, targetHash = "hash-a")
        assertEquals("hash-a", result.file?.entry?.hash)
        assertNull(result.file?.text)
        assertNull(result.file?.approved)
        assertNull(result.file?.pending)
        assertTrue(result.awaitingMatchingRead)
        assertFalse(result.canReuseForCurrentSheet(approvedEntryA))
        assertTrue(result.readGeneration > snapshotB.readGeneration)

        // When cached entry hash matches targetHash, onApprovedCurrent still preserves its matching text.
        val entryA = entryB.copy(workflow = sampleWorkflow("Ship A"), hash = "hash-a")
        val snapshotA = WorkflowDetailSnapshot().onReadSucceeded(
            WorkflowFile(entry = entryA, text = "name: Ship A\n"),
        )
        val matched = snapshotA.onApprovedCurrent(approved = approvedEntryA, targetHash = "hash-a")
        assertEquals("name: Ship A\n", matched.file?.text)
        assertFalse(matched.awaitingMatchingRead)
        assertTrue(matched.canReuseForCurrentSheet(approvedEntryA))
    }

    @Test
    fun `offline retry hint names the host or falls back to generic computer copy`() {
        val named = workflowOfflineRetryHint("Mac Studio")
        assertTrue(named.contains("Mac Studio"))
        val generic = workflowOfflineRetryHint("   ")
        assertTrue(generic.isNotBlank())
        assertFalse(generic.contains("%@"))
    }

    private fun pendingFileFixture(
        pendingHash: String?,
        pendingName: String = "Ship Next",
        pendingVersion: String = "2.0.0",
    ): WorkflowFile {
        val pendingMeta = pendingHash?.let {
            WorkflowEntry.PendingVersion(hash = it, version = pendingVersion, edited = true, keepable = true)
        }
        val entry = WorkflowEntry(
            id = "ship",
            name = "Ship",
            workflow = sampleWorkflow("Ship A"),
            approval = WorkflowApproval.APPROVED,
            hash = "hash-a",
            file = "/workflows/ship.yaml",
            pending = pendingMeta,
        )
        val pendingRead = pendingHash?.let {
            PendingWorkflowRead(
                hash = it,
                version = pendingVersion,
                edited = true,
                keepable = true,
                text = "name: $pendingName\n",
                workflow = sampleWorkflow(pendingName),
            )
        }
        return WorkflowFile(
            entry = entry,
            text = "name: Ship A\n",
            approved = null,
            pending = pendingRead,
        )
    }

    @Test
    fun `sheet drops late read for B after pending switches to C and retries once for C`() {
        val fileAB = pendingFileFixture(pendingHash = "hash-b", pendingName = "Ship B", pendingVersion = "2.0.0")
        val fileAC = pendingFileFixture(pendingHash = "hash-c", pendingName = "Ship C", pendingVersion = "3.0.0")

        val initial = WorkflowFileSheetState.initial(
            isVersionReview = true,
            reusableInitialFile = null,
            reviewPendingHash = "hash-b",
        )
        assertEquals(
            WorkflowSheetReadAction.READ,
            initial.effectAction(livePendingHash = "hash-b", attempt = 0, currentReadGeneration = 0L, isBusy = false),
        )
        val startedB = initial.onReadStarted(attempt = 0, livePendingHash = "hash-b")
        assertTrue(startedB.loading)
        assertNull(startedB.loaded)

        // While B's read is in flight, pending switches from B to C (current A unchanged) and generation bumps.
        val staleB = startedB.onReadFinished(
            result = Result.success(fileAB),
            readToken = 0L,
            currentReadGeneration = 1L,
            startedPendingHash = "hash-b",
            currentLivePendingHash = "hash-c",
            isBusy = false,
        )
        assertNull(staleB.state.loaded)
        assertTrue(staleB.state.loading)
        assertEquals("hash-b", staleB.state.activeExpectedHash)
        assertNull(staleB.state.reviewNotice)
        assertNull(staleB.state.failure)
        assertNull(staleB.notifyParent)
        assertTrue(staleB.shouldRetry)
        assertFalse(staleB.shouldDismiss)

        // Even if parent learned C via a read without advancing readGeneration, a late B is still dropped.
        val staleSameGen = startedB.onReadFinished(
            result = Result.success(fileAB),
            readToken = 0L,
            currentReadGeneration = 0L,
            startedPendingHash = "hash-b",
            currentLivePendingHash = "hash-c",
            isBusy = false,
        )
        assertNull(staleSameGen.state.loaded)
        assertTrue(staleSameGen.state.loading)
        assertTrue(staleSameGen.shouldRetry)

        // Single retry reads C, clears loading, switches expected hash to C, restarts pause, and shows changed notice.
        val retryC = staleB.state.onReadStarted(attempt = 0, livePendingHash = "hash-c")
        val freshC = retryC.onReadFinished(
            result = Result.success(fileAC),
            readToken = 1L,
            currentReadGeneration = 1L,
            startedPendingHash = "hash-c",
            currentLivePendingHash = "hash-c",
            isBusy = false,
        )
        assertEquals(fileAC, freshC.state.loaded)
        assertFalse(freshC.state.loading)
        assertEquals("hash-c", freshC.state.activeExpectedHash)
        assertTrue(!freshC.state.reviewNotice.isNullOrBlank())
        assertTrue(freshC.state.pauseGeneration > retryC.pauseGeneration)
        assertEquals(fileAC, freshC.notifyParent)
        assertFalse(freshC.shouldRetry)
        assertFalse(freshC.shouldDismiss)
        assertEquals(
            WorkflowSheetReadAction.NONE,
            freshC.state.effectAction(livePendingHash = "hash-c", attempt = 0, currentReadGeneration = 1L, isBusy = false),
        )
    }

    @Test
    fun `sheet ignores late failure for superseded read without surfacing stale error`() {
        val initial = WorkflowFileSheetState.initial(
            isVersionReview = true,
            reusableInitialFile = null,
            reviewPendingHash = "hash-b",
        )
        val startedB = initial.onReadStarted(attempt = 0, livePendingHash = "hash-b")

        val staleFailure = startedB.onReadFinished(
            result = Result.failure(RuntimeException("stale network timeout")),
            readToken = 0L,
            currentReadGeneration = 1L,
            startedPendingHash = "hash-b",
            currentLivePendingHash = "hash-c",
            isBusy = false,
        )
        assertNull(staleFailure.state.failure)
        assertNull(staleFailure.state.loaded)
        assertTrue(staleFailure.state.loading)
        assertEquals("hash-b", staleFailure.state.activeExpectedHash)
        assertNull(staleFailure.state.reviewNotice)
        assertTrue(staleFailure.shouldRetry)
        assertFalse(staleFailure.shouldDismiss)
    }

    @Test
    fun `sheet reloads without exposing stale B when C arrives after B is already shown`() {
        val fileAB = pendingFileFixture(pendingHash = "hash-b", pendingName = "Ship B", pendingVersion = "2.0.0")
        val fileAC = pendingFileFixture(pendingHash = "hash-c", pendingName = "Ship C", pendingVersion = "3.0.0")

        val initial = WorkflowFileSheetState.initial(
            isVersionReview = true,
            reusableInitialFile = null,
            reviewPendingHash = "hash-b",
        )
        val shownB = initial
            .onReadStarted(attempt = 0, livePendingHash = "hash-b")
            .onReadFinished(
                result = Result.success(fileAB),
                readToken = 0L,
                currentReadGeneration = 0L,
                startedPendingHash = "hash-b",
                currentLivePendingHash = "hash-b",
                isBusy = false,
            )
            .state
        assertEquals(fileAB, shownB.loaded)
        assertFalse(shownB.loading)
        assertNull(shownB.reviewNotice)

        // While busy (approval/keep in flight), incoming C does not trigger a reload yet.
        assertEquals(
            WorkflowSheetReadAction.NONE,
            shownB.effectAction(livePendingHash = "hash-c", attempt = 0, currentReadGeneration = 1L, isBusy = true),
        )

        // When idle, C triggers a reload that clears B immediately and disables approve/keep while loading.
        assertEquals(
            WorkflowSheetReadAction.READ,
            shownB.effectAction(livePendingHash = "hash-c", attempt = 0, currentReadGeneration = 1L, isBusy = false),
        )
        val reloadingC = shownB.onReadStarted(attempt = 0, livePendingHash = "hash-c")
        assertTrue(reloadingC.loading)
        assertNull(reloadingC.loaded)
        assertTrue(reloadingC.pauseGeneration > shownB.pauseGeneration)
        val decisionWhileLoading = WorkflowVersionReviewPolicy.evaluate(
            expectedHash = reloadingC.activeExpectedHash,
            file = if (reloadingC.loading) null else reloadingC.loaded,
            isOnline = true,
            isBusy = false,
            isPaused = true,
            readError = reloadingC.failure,
        )
        assertFalse(decisionWhileLoading.canApprove)
        assertFalse(decisionWhileLoading.canKeepMine)

        val shownC = reloadingC.onReadFinished(
            result = Result.success(fileAC),
            readToken = 1L,
            currentReadGeneration = 1L,
            startedPendingHash = "hash-c",
            currentLivePendingHash = "hash-c",
            isBusy = false,
        ).state
        assertEquals(fileAC, shownC.loaded)
        assertFalse(shownC.loading)
        assertEquals("hash-c", shownC.activeExpectedHash)
        assertTrue(!shownC.reviewNotice.isNullOrBlank())
        assertTrue(shownC.pauseGeneration > reloadingC.pauseGeneration)
    }

    @Test
    fun `sheet does not reload or flash changed notice when user approves or keeps own version`() {
        val fileAB = pendingFileFixture(pendingHash = "hash-b", pendingName = "Ship B", pendingVersion = "2.0.0")
        val shownB = WorkflowFileSheetState.initial(
            isVersionReview = true,
            reusableInitialFile = null,
            reviewPendingHash = "hash-b",
        )
            .onReadStarted(attempt = 0, livePendingHash = "hash-b")
            .onReadFinished(
                result = Result.success(fileAB),
                readToken = 0L,
                currentReadGeneration = 0L,
                startedPendingHash = "hash-b",
                currentLivePendingHash = "hash-b",
                isBusy = false,
            )
            .state

        val acting = shownB.onActionStarted()
        val closing = acting.onDismissing()
        assertTrue(closing.dismissing)
        assertNull(closing.loaded)
        assertNull(closing.reviewNotice)
        assertEquals(
            WorkflowSheetReadAction.NONE,
            closing.effectAction(livePendingHash = null, attempt = 0, currentReadGeneration = 1L, isBusy = true),
        )
        assertEquals(
            WorkflowSheetReadAction.NONE,
            closing.effectAction(livePendingHash = null, attempt = 0, currentReadGeneration = 1L, isBusy = false),
        )
        val lateAfterApprove = closing.onReadFinished(
            result = Result.success(pendingFileFixture(pendingHash = null)),
            readToken = 0L,
            currentReadGeneration = 1L,
            startedPendingHash = "hash-b",
            currentLivePendingHash = null,
            isBusy = false,
        )
        assertFalse(lateAfterApprove.shouldRetry)
        assertFalse(lateAfterApprove.shouldDismiss)
        assertNull(lateAfterApprove.notifyParent)
        assertNull(lateAfterApprove.state.reviewNotice)
    }

    @Test
    fun `normal open reads once, external pending removal dismisses, and current file sheet keeps reuse behavior`() {
        val fileAB = pendingFileFixture(pendingHash = "hash-b", pendingName = "Ship B", pendingVersion = "2.0.0")
        val initial = WorkflowFileSheetState.initial(
            isVersionReview = true,
            reusableInitialFile = null,
            reviewPendingHash = "hash-b",
        )
        assertEquals(
            WorkflowSheetReadAction.READ,
            initial.effectAction(livePendingHash = "hash-b", attempt = 0, currentReadGeneration = 0L, isBusy = false),
        )
        val step = initial
            .onReadStarted(attempt = 0, livePendingHash = "hash-b")
            .onReadFinished(
                result = Result.success(fileAB),
                readToken = 0L,
                currentReadGeneration = 0L,
                startedPendingHash = "hash-b",
                currentLivePendingHash = "hash-b",
                isBusy = false,
            )
        assertFalse(step.shouldRetry)
        assertFalse(step.shouldDismiss)
        assertNull(step.state.reviewNotice)
        assertEquals(fileAB, step.state.loaded)
        assertEquals(
            WorkflowSheetReadAction.NONE,
            step.state.effectAction(livePendingHash = "hash-b", attempt = 0, currentReadGeneration = 0L, isBusy = false),
        )

        // If pending disappears elsewhere (e.g. approved on computer), sheet dismisses instead of showing stale B.
        assertEquals(
            WorkflowSheetReadAction.DISMISS,
            step.state.effectAction(livePendingHash = null, attempt = 0, currentReadGeneration = 1L, isBusy = false),
        )
        val emptyFetched = pendingFileFixture(pendingHash = null)
        val dismissedByRead = initial
            .onReadStarted(attempt = 0, livePendingHash = "hash-b")
            .onReadFinished(
                result = Result.success(emptyFetched),
                readToken = 0L,
                currentReadGeneration = 0L,
                startedPendingHash = "hash-b",
                currentLivePendingHash = "hash-b",
                isBusy = false,
            )
        assertTrue(dismissedByRead.shouldDismiss)
        assertNull(dismissedByRead.state.loaded)
        assertEquals(emptyFetched, dismissedByRead.notifyParent)

        // Non-review sheet with reusable cached file stays idle and does not re-read.
        val currentReusable = WorkflowFileSheetState.initial(
            isVersionReview = false,
            reusableInitialFile = emptyFetched,
            reviewPendingHash = null,
        )
        assertEquals(
            WorkflowSheetReadAction.NONE,
            currentReusable.effectAction(livePendingHash = null, attempt = 0, currentReadGeneration = 0L, isBusy = false),
        )
    }
}
