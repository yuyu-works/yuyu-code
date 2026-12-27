package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.kit.model.MemoryWriteEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Every approval surface that folds part of what it approves must register folds with [RequestFolds]
 * and gate allow actions behind unfolding first.
 */
class RequestFoldsTest {

    /** Read-only history/diff screens that reuse CompactDiffPreview without approving anything. */
    private val readOnlyFoldUsers = setOf(
        "ui/session/ChangesCard.kt",
        "ui/session/SessionTimelineItems.kt",
    )

    @Test
    fun manualMemoryExpansionUsesTheApprovalPause() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui")
        val proposal = File(root, "bots/BotMemoryView.kt").readText().substringAfter("fun BotMemoryProposalCard(")
        val preview = File(root, "requests/RequestDockAndCards.kt").readText()
            .substringAfter("internal fun ExpandableRequestText(").substringBefore("internal fun RequestReasonQuote(")
        assertTrue(proposal.contains("onExpand = folds::openAll"))
        assertTrue(preview.contains("if (!expanded && onExpand != null) onExpand()"))
    }

    private val foldControlCallRegex = Regex(
        """\b(ExpandableRequestText|RequestCodePreviewBox|RequestKeyValueList|CompactDiffPreview|AskedAccessRows|SshTargetChipList|PermissionRequestDetails)\s*\(""",
    )

    private val foldControlDefinitions = listOf(
        "ui/requests/RequestDockAndCards.kt" to "internal fun ExpandableRequestText(",
        "ui/requests/RequestDockAndCards.kt" to "private fun RequestKeyValueList(",
        "ui/requests/RequestDockAndCards.kt" to "internal fun CompactDiffPreview(",
        "ui/requests/RequestDockAndCards.kt" to "private fun BotChangeRequestBody(",
        "ui/requests/AskedAccessRows.kt" to "internal fun AskedAccessRows(",
        "ui/requests/BotChannelReplyFiles.kt" to "internal fun BotChannelReplyFilesSection(",
        "ui/session/SshSessionCards.kt" to "private fun SshTargetChipList(",
        "ui/routines/RoutineChangeCards.kt" to "private fun RoutineChangeCompactSummary(",
        "ui/routines/RoutineChangeCards.kt" to "private fun RoutineChangeDetailedBody(",
    )

    @Test
    fun `allowing while folded opens every section once, and rejecting is never blocked`() {
        var now = 1_000L
        val folds = RequestFolds(clockMs = { now })
        assertFalse(folds.any)
        assertFalse(folds.interceptAllow(allows = true))

        var openedCmd = false
        var openedServers = false
        folds.update("cmd", folded = true) { openedCmd = true }
        folds.update("servers", folded = true) { openedServers = true }
        assertTrue(folds.any)

        // Rejecting never unfolds and never blocks.
        assertFalse(folds.interceptAllow(allows = false))
        assertFalse(openedCmd)
        assertFalse(openedServers)
        assertTrue(folds.any)

        // First allow opens every folded section and blocks sending.
        assertTrue(folds.interceptAllow(allows = true))
        assertTrue(openedCmd)
        assertTrue(openedServers)
        assertFalse(folds.any)
        assertEquals(1, folds.openedCount)

        // Immediately after unfolding, an accidental follow-up allow is still held back.
        now += ANSWER_PAUSE_MS - 1
        assertTrue(folds.interceptAllow(allows = true))
        assertFalse(folds.interceptAllow(allows = false))

        // After the brief pause, allow proceeds.
        now += 1
        assertFalse(folds.interceptAllow(allows = true))

        // Re-folding any section re-arms the gate.
        folds.update("cmd", folded = true) { openedCmd = true }
        assertTrue(folds.any)
        folds.remove("cmd")
        assertFalse(folds.any)
    }

    @Test
    fun `RegisterRequestFold tracks composable fold state, opens all, and cleans up on dispose`() = runTest {
        val folds = RequestFolds()
        var cmdExpanded by mutableStateOf(false)
        var accessExpanded by mutableStateOf(false)
        var showAccess by mutableStateOf(true)

        withComposition(
            content = {
                RequestFoldsScope(folds) {
                    RegisterRequestFold(folded = !cmdExpanded) { cmdExpanded = true }
                    if (showAccess) {
                        RegisterRequestFold(folded = !accessExpanded) { accessExpanded = true }
                    }
                }
            },
        ) { pumpFrame ->
            assertTrue(folds.any)
            assertFalse(folds.interceptAllow(allows = false))
            assertFalse(cmdExpanded)
            assertFalse(accessExpanded)

            assertTrue(folds.interceptAllow(allows = true))
            pumpFrame()
            assertTrue(cmdExpanded)
            assertTrue(accessExpanded)
            assertFalse(folds.any)

            // Collapsing one section re-arms; disposing it clears its registration.
            accessExpanded = false
            pumpFrame()
            assertTrue(folds.any)
            showAccess = false
            pumpFrame()
            assertFalse(folds.any)
        }
    }

    @Test
    fun `every approval file using a folding control wires RequestFolds`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")

        val missingFolds = mutableListOf<String>()
        root.walkTopDown()
            .filter { it.extension == "kt" }
            .forEach { file ->
                val rel = file.relativeTo(root).invariantSeparatorsPath
                if (rel == "ui/requests/RequestFolds.kt") return@forEach
                val text = file.readText()
                if (!foldControlCallRegex.containsMatchIn(text)) return@forEach
                if (rel in readOnlyFoldUsers) return@forEach
                // Pure helper control files only need RegisterRequestFold; approval-capable files need RequestFoldsScope + interceptAllow.
                val hasScopeAndGate = "RequestFoldsScope(" in text && "interceptAllow(" in text
                val isHelperOnly = rel in setOf("ui/requests/AskedAccessRows.kt", "ui/requests/BotChannelReplyFiles.kt")
                val ok = if (isHelperOnly) "RegisterRequestFold(" in text else hasScopeAndGate
                if (!ok) missingFolds += rel
            }
        assertEquals(emptyList<String>(), missingFolds.sorted(), "Approval files using folding controls without RequestFolds")
    }

    @Test
    fun `every folding control registers its folded state with RegisterRequestFold`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        val missing = mutableListOf<String>()
        for ((rel, signature) in foldControlDefinitions) {
            val text = File(root, rel).readText()
            val start = text.indexOf(signature)
            assertTrue(start >= 0, "Missing $signature in $rel")
            val nextFun = text.indexOf("\n@Composable", start + signature.length)
            val body = if (nextFun > start) text.substring(start, nextFun) else text.substring(start)
            if ("RegisterRequestFold(" !in body) missing += "$rel:$signature"
        }
        assertEquals(emptyList<String>(), missing, "Folding controls missing RegisterRequestFold")
    }

    @Test
    fun `memory proposal body uses raw ExpandableRequestText and gates remember behind folds`() {
        val req = ThreadRequest.MemoryProposal(
            MemoryWriteEntry(
                id = "mem-1",
                action = MemoryWriteEntry.Action.REMEMBER,
                layer = MemoryWriteEntry.Layer.GLOBAL,
                title = "Rule",
                status = MemoryWriteEntry.Status.PROPOSED,
                draft = MemoryWriteEntry.Draft(title = "Rule", description = "Desc", body = "Line\n".repeat(20)),
            ),
        )
        assertTrue(requestFoldBlocksDecision(req, "remember"), "Remember must be gated by RequestFolds")
        assertFalse(requestFoldBlocksDecision(req, "skip"), "Skip must never be blocked by RequestFolds")

        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val memFn = dockSrc
            .substringAfter("private fun MemoryProposalRequestBody(")
            .substringBefore("private fun ControlStepRequestBody(")
        assertTrue("ExpandableRequestText(" in memFn, "MemoryProposalRequestBody must use ExpandableRequestText")
        assertFalse("YuyuMarkdown(" in memFn, "MemoryProposalRequestBody must show raw text, not rendered markdown")
        assertFalse("verticalScroll(" in memFn, "MemoryProposalRequestBody must not trap text in a fixed-height scroll box")
    }

    @Test
    fun `channel reply body uses ExpandableRequestText without height-clamped scroll box`() {
        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val replyFn = dockSrc
            .substringAfter("private fun BotChannelReplyRequestBody(")
            .substringBefore("private fun BotWorkRequestBody(")
        assertTrue("ExpandableRequestText(" in replyFn, "BotChannelReplyRequestBody must use ExpandableRequestText")
        assertFalse("verticalScroll(" in replyFn, "BotChannelReplyRequestBody must not hide overflow inside verticalScroll")

        val threadSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotThreadCardsV2.kt").readText()
        val cardFn = threadSrc
            .substringAfter("fun BotChannelReplyCard(")
            .substringBefore("private fun BotChannelReplyLine(")
        assertTrue("ExpandableRequestText(" in cardFn, "BotChannelReplyCard must use ExpandableRequestText")
    }

    @Test
    fun `tapping Show all via openAll holds back immediate allows for ANSWER_PAUSE_MS without blocking decline`() {
        var now = 5_000L
        val folds = RequestFolds(clockMs = { now })
        var opened = false
        folds.update("body", folded = true) { opened = true }

        folds.openAll()
        assertTrue(opened)
        assertFalse(folds.any)

        // Immediate allow at the same spot is dropped during ANSWER_PAUSE_MS.
        assertTrue(folds.interceptAllow(allows = true))
        now += ANSWER_PAUSE_MS - 1
        assertTrue(folds.interceptAllow(allows = true))
        // Declining is never blocked even during the pause.
        assertFalse(folds.interceptAllow(allows = false))

        // Once ANSWER_PAUSE_MS has elapsed, allow proceeds.
        now += 1
        assertFalse(folds.interceptAllow(allows = true))
    }

    @Test
    fun `clipped MCP switch title and scope, SSH server names, and workflow proposal task register as folds`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")

        val mcpSrc = File(root, "ui/session/McpChangeCards.kt").readText()
        val mcpFacts = mcpSrc.substringAfter("private fun McpChangeFactsContent(")
            .substringBefore("internal fun visibleMcpFactLabel(")
        assertTrue("RegisterRequestFold(" in mcpFacts, "McpChangeFactsContent must register clipped switch rows")
        assertTrue("hasVisualOverflow" in mcpFacts, "McpChangeFactsContent must detect clipped switch title/scope")

        val sshSrc = File(root, "ui/session/SshSessionCards.kt").readText()
        val sshChips = sshSrc.substringAfter("private fun SshTargetChipList(")
        assertTrue("hasVisualOverflow" in sshChips, "SshTargetChipList must detect clipped server names")
        assertTrue("textCut" in sshChips, "SshTargetChipList must include clipped names in RegisterRequestFold")

        val dockSrc = File(root, "ui/requests/RequestDockAndCards.kt").readText()
        val wfFn = dockSrc.substringAfter("private fun WorkflowProposalRequestBody(")
            .substringBefore("fun ThreadRequestHistoryCard(")
        assertTrue("ExpandableRequestText(" in wfFn, "WorkflowProposalRequestBody must fold task text via ExpandableRequestText")
        assertTrue("RegisterRequestFold(" in wfFn, "WorkflowProposalRequestBody must register clipped title")

        val wfReq = ThreadRequest.WorkflowProposal(
            WorkflowSuggestion(
                id = "wf-1",
                sessionId = "s1",
                workflow = Workflow(name = "Deploy"),
                task = "Long task description",
            ),
        )
        assertTrue(requestFoldBlocksDecision(wfReq, WorkflowSuggestion.Reply.START.rawValue))
        assertTrue(requestFoldBlocksDecision(wfReq, WorkflowSuggestion.Reply.SAVE.rawValue))
        assertFalse(requestFoldBlocksDecision(wfReq, WorkflowSuggestion.Reply.DECLINE.rawValue))
        assertFalse(requestFoldBlocksDecision(wfReq, WorkflowSuggestion.Reply.NOT_SAVE.rawValue))
        assertFalse(requestFoldBlocksDecision(wfReq, WorkflowSuggestion.Reply.ANOTHER.rawValue))
    }
    @Test
    fun `compiled RequestDockAndCards has no unused InlinePendingRequestCard bypass`() {
        val dockClass = Class.forName("com.anzhiyu.yuyucode.android.ui.requests.RequestDockAndCardsKt")
        val methodNames = dockClass.declaredMethods.map { it.name }.toSet()
        assertFalse(
            "InlinePendingRequestCard" in methodNames,
            "Unused InlinePendingRequestCard bypasses RequestDock AnswerPause/fold gates and must stay removed",
        )
        assertFalse(
            "answersOnCard" in methodNames,
            "Dead helper answersOnCard must be removed together with InlinePendingRequestCard",
        )
    }
}
