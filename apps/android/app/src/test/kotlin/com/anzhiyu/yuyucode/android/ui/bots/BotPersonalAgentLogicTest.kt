package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.kit.model.BotTargetMode
import com.anzhiyu.yuyucode.kit.model.BotAuthorizedHost
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactExportFormat
import com.anzhiyu.yuyucode.android.ui.artifacts.forwardFormatsForKind
import com.anzhiyu.yuyucode.android.ui.artifacts.stripMarkdownToPlainText
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.BotCollab
import com.anzhiyu.yuyucode.kit.model.BotDeliverable
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.BotExampleSpec
import com.anzhiyu.yuyucode.kit.model.BotHandoffEntry
import com.anzhiyu.yuyucode.kit.model.BotHandoffStatus
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotLimits
import com.anzhiyu.yuyucode.kit.model.BotPermissionCapInfo
import com.anzhiyu.yuyucode.kit.model.BotReassignRef
import com.anzhiyu.yuyucode.kit.model.BotReassignResult
import com.anzhiyu.yuyucode.kit.model.BotReceiptEntry
import com.anzhiyu.yuyucode.kit.model.BotReceiptJob
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSource
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.FromHandoff
import com.anzhiyu.yuyucode.kit.model.FromSession
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.UserEntry
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.ZoneOffset

class BotPersonalAgentLogicTest {

    private fun bot(
        id: String,
        name: String,
        paused: Boolean = false,
        collab: BotCollab = BotCollab.STANDARD,
        handoffs: List<BotHandoffView>? = null,
    ): BotView = BotView(
        id = id,
        name = name,
        handle = id,
        paused = paused,
        collab = collab,
        handoffs = handoffs,
    )

    @Test
    fun reviewDispatch_keepsNoEditInThePromptAcrossBothCreationPaths() {
        val shortcut = BotStarterTemplates.presets().single { it.id == "pr-reviewer" }
        val example = BotExampleSpec.ALL.single { it.id == "pr-reviewer" }
        val roles = listOf(shortcut.roleMarkdown, BotV2Labels.exampleRoleMarkdown(example))

        for (role in roles) {
            assertTrue(role.contains("without editing files"))
            assertTrue(role.contains("review prompts"))
            assertTrue(role.contains("omit mode unless the user specifies one"))
            assertFalse(role.contains("read-only", ignoreCase = true))
        }
    }

    @Test
    fun resolveReassignCandidates_excludesPersonalBotPrivateAndNonAcceptingBots() {
        val assistant = bot("b-assistant", "Assistant")
        val finance = bot("b-finance", "Finance")
        val ops = bot("b-ops", "Ops", paused = true)
        val dev = bot("b-dev", "Dev")
        val privateHidden = bot(
            "b-secret",
            "Secret",
            collab = BotCollab(isPrivate = true, exceptions = emptyList()),
        )
        val privateAllowed = bot(
            "b-priv-ok",
            "Private Allowed",
            collab = BotCollab(isPrivate = true, exceptions = listOf(assistant.id)),
        )
        val noHandoffs = bot(
            "b-closed",
            "Closed",
            collab = BotCollab(acceptHandoffs = false),
        )

        val result = resolveReassignCandidates(
            bots = listOf(assistant, ops, dev, finance, privateHidden, privateAllowed, noHandoffs),
            personalBotId = assistant.id,
            currentTargetBotId = finance.id,
            originBotId = assistant.id,
        )

        assertEquals(listOf("b-finance", "b-dev", "b-priv-ok", "b-ops"), result.map { it.bot.id })
        assertTrue(result[0].isCurrent)
        assertFalse(result[1].isCurrent)

        // Paused candidates cannot be tapped to reassign (host rejects paused targets with conflict).
        assertFalse(canTapReassignCandidate(result[0], hostOnline = true, busy = false))
        assertTrue(canTapReassignCandidate(result[1], hostOnline = true, busy = false))
        assertFalse(canTapReassignCandidate(result[3], hostOnline = true, busy = false))

        // In a non-Personal-Agent Bot chat, originBotId (not personalBotId) is excluded and used as Self.
        val nonPersonalResult = resolveReassignCandidates(
            bots = listOf(assistant, dev, finance),
            personalBotId = assistant.id,
            currentTargetBotId = finance.id,
            originBotId = dev.id,
        )
        assertEquals(listOf("b-finance", "b-assistant"), nonPersonalResult.map { it.bot.id })
        val selfBot = resolveReassignSelfBot(listOf(assistant, dev, finance), originBotId = dev.id, personalBot = assistant)
        assertEquals("b-dev", selfBot?.id)
        assertTrue(isReassignCurrentlySelf(currentTargetBotId = "b-dev", selfBotId = selfBot?.id))
        assertFalse(isReassignCurrentlySelf(currentTargetBotId = "b-assistant", selfBotId = selfBot?.id))

        // A response that names no new work must never be treated as succeeded.
        assertEquals(
            ReassignSubmissionState.NEEDS_PROMPT,
            classifyReassignResult(BotReassignResult(previousHandoffId = "ho-1", originalPromptUnavailable = true)),
        )
        assertEquals(
            ReassignSubmissionState.NO_OP_FAILED,
            classifyReassignResult(BotReassignResult(previousHandoffId = "ho-1")),
        )
        assertEquals(
            ReassignSubmissionState.SUCCEEDED,
            classifyReassignResult(
                BotReassignResult(
                    previousHandoffId = "ho-1",
                    handoff = BotHandoffView(id = "ho-2", toBotId = "b-dev"),
                ),
            ),
        )
    }

    @Test
    fun handoffIdMatching_ownerBotResolution_andQualifiedPathNormalization() {
        val hoOldReassigned = BotHandoffView(
            id = "ho-1",
            fromBotId = "b-assistant",
            toBotId = "b-finance",
            title = "Weekly Report",
            status = BotHandoffStatus.COMPLETED,
            deliverables = emptyList(),
            reassignedTo = BotReassignRef(kind = "bot", botId = "b-dev", botName = "Dev", handoffId = "ho-2"),
        )
        val hoUndoDone = BotHandoffView(
            id = "ho-3",
            fromBotId = "b-assistant",
            toBotId = "b-finance",
            title = "Weekly Report",
            status = BotHandoffStatus.COMPLETED,
            deliverables = listOf(
                BotDeliverable.Artifact(artifactId = "art-new", version = 1, title = "Weekly Report"),
            ),
        )
        val originBot = bot("b-assistant", "Assistant", handoffs = listOf(hoUndoDone, hoOldReassigned))

        // Strict handoffId match prevents superseded ho-1 from binding to newer same-title ho-3.
        assertEquals("ho-1", resolveLiveHandoff(originBot, "ho-1")?.id)
        assertNotNull(resolveLiveHandoff(originBot, "ho-1")?.reassignedTo)
        assertEquals(emptyList<BotDeliverable>(), resolveLiveHandoff(originBot, "ho-1")?.deliverables)
        assertEquals("art-new", (resolveLiveHandoff(originBot, "ho-3")?.deliverables?.firstOrNull() as? BotDeliverable.Artifact)?.artifactId)
        assertNull(resolveLiveHandoff(originBot, null))
        assertNull(resolveLiveHandoff(originBot, "ho-missing"))

        // Specialist Bot owns its delivered workspace file even when shown in Personal Assistant chat.
        assertEquals("b-finance", resolveDeliverableOwnerBotId("b-finance", "b-assistant", "b-assistant"))
        assertEquals("b-assistant", resolveDeliverableOwnerBotId(null, "b-assistant", "b-assistant"))

        // Qualified remote paths strip `kettu-host:<id>:` and Self targets compare both hostId and path.
        assertEquals("/work/quotes", stripQualifiedHostPath("kettu-host:host-office:/work/quotes"))
        assertEquals("/work/quotes", stripQualifiedHostPath("/work/quotes"))
        assertFalse(
            isSameReassignSelfTarget(
                currentHostId = "host-a",
                currentProjectPath = "kettu-host:host-a:/work/app",
                targetHostId = "host-b",
                targetProjectPath = "/work/app",
            ),
        )
        assertTrue(
            isSameReassignSelfTarget(
                currentHostId = "host-a",
                currentProjectPath = "kettu-host:host-a:/work/app",
                targetHostId = "host-a",
                targetProjectPath = "/work/app",
            ),
        )
    }

    @Test
    fun canReassignJob_honorsCapabilityFlagStatusAndReassignedState() {
        assertFalse(canReassignJob(BotRequestStatus.Running, null, supportsPersonalAgent = false))
        assertTrue(canReassignJob(BotRequestStatus.Running, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.Queued, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.WaitingHost, null, supportsPersonalAgent = true))
        assertTrue(canReassignJob(BotRequestStatus.Failed, null, supportsPersonalAgent = true))

        assertFalse(canReassignJob(BotRequestStatus.Delivered, null, supportsPersonalAgent = true))
        assertFalse(canReassignJob(BotRequestStatus.Cancelled, null, supportsPersonalAgent = true))
        // Expired jobs can be reassigned (must-fix #7).
        assertTrue(canReassignJob(BotRequestStatus.Expired, null, supportsPersonalAgent = true))
        assertFalse(
            canReassignJob(
                BotRequestStatus.Running,
                BotReassignRef(kind = "bot", botId = "b2", botName = "Dev"),
                supportsPersonalAgent = true,
            ),
        )

        // Try again is only allowed on self-done jobs that failed or expired, never while one still waits, nor on
        // handed-off jobs.
        assertTrue(canRetryPersonalJob(BotRequestStatus.Failed, null, isSelfRun = true))
        assertTrue(canRetryPersonalJob(BotRequestStatus.Expired, null, isSelfRun = true))
        assertFalse(canRetryPersonalJob(BotRequestStatus.ApprovalTimeout, null, isSelfRun = true))
        assertFalse(canRetryPersonalJob(BotRequestStatus.Failed, null, isSelfRun = false))
        assertFalse(canRetryPersonalJob(BotRequestStatus.Expired, null, isSelfRun = false))
        assertFalse(canRetryPersonalJob(BotRequestStatus.WaitingHost, null, isSelfRun = true))
    }

    private fun handedOffRequest(status: BotRequestStatus, id: String = "req-1", updatedAt: Double = 1.0) = BotRequest(
        id = id,
        botId = "b-finance",
        source = BotRequestSource(kind = BotRequestSourceKind.Handoff, handoffId = "ho-1"),
        status = status,
        updatedAt = updatedAt,
    )

    @Test
    fun reassignedJob_countsAsDoneWhenItsOriginalRequestIsLost() {
        val toBot = BotReassignResult(
            previousHandoffId = "ho-1",
            handoff = BotHandoffView(id = "ho-2", toBotId = "b-dev"),
            originalPromptUnavailable = true,
        )
        assertEquals(ReassignSubmissionState.SUCCEEDED, classifyReassignResult(toBot))
        val toItself = BotReassignResult(
            previousHandoffId = "ho-1",
            request = handedOffRequest(BotRequestStatus.Queued, id = "req-2"),
            originalPromptUnavailable = true,
        )
        assertEquals(ReassignSubmissionState.SUCCEEDED, classifyReassignResult(toItself))
    }

    @Test
    fun reassigning_asksForTheJobAgainOnlyWhenNothingOfItIsLeft() {
        val kept = BotHandoffView(id = "ho-1")
        val lost = kept.copy(originalPromptUnavailable = true)
        val request = handedOffRequest(BotRequestStatus.Failed)
        assertFalse(reassignNeedsPrompt(null, emptyList()))
        assertFalse(reassignNeedsPrompt(kept, emptyList()))
        assertTrue(reassignNeedsPrompt(lost, emptyList()))
        assertTrue(reassignNeedsPrompt(lost, listOf(request)))
        // The computer reassigns with what the job's own request says, not another job's.
        assertFalse(reassignNeedsPrompt(lost, listOf(request.copy(prompt = "Check the May books."))))
        assertTrue(reassignNeedsPrompt(lost.copy(id = "ho-2"), listOf(request.copy(prompt = "Check the May books."))))
    }

    @Test
    fun failedHandoff_tellsCancelledAndExpiredFromTheComputersSentences() {
        assertEquals(BotRequestStatus.Cancelled, resolveFailedHandoffStatus("Task \"对一遍五月流水\" was cancelled."))
        assertEquals(BotRequestStatus.Expired, resolveFailedHandoffStatus("Task \"Check the \"May\" books\" expired."))
        // A Bot's own words are a failure, whatever they mention.
        assertEquals(BotRequestStatus.Failed, resolveFailedHandoffStatus("The task \"May books\" was cancelled. Its price list expired."))
        assertEquals(BotRequestStatus.Failed, resolveFailedHandoffStatus("共享盘里没有五月的账单。"))
        // Its request stands in until the text arrives, and never overrules it.
        assertEquals(BotRequestStatus.Cancelled, resolveFailedHandoffStatus(null, linkedStatus = BotRequestStatus.Cancelled))
        assertEquals(BotRequestStatus.Failed, resolveFailedHandoffStatus("No access.", linkedStatus = BotRequestStatus.Cancelled))
    }

    @Test
    fun partCancelledWithItsParentJob_readsCancelled() {
        val sentence = "Parent task was cancelled."
        for (request in listOf(null, handedOffRequest(BotRequestStatus.Cancelled))) {
            assertEquals(
                BotRequestStatus.Cancelled,
                resolveEffectiveHandoffStatus(BotHandoffEntry.Status.FAILED, null, request, sentence),
            )
        }
        // A Bot's own words are a failure, also when they begin with that sentence.
        assertEquals(BotRequestStatus.Failed, resolveFailedHandoffStatus("$sentence I had not started yet."))
    }

    @Test
    fun endedHandoff_keepsItsOutcomeWhateverItsRequestTurnsInto() {
        val running = handedOffRequest(BotRequestStatus.Running)
        val completed = BotHandoffView(id = "ho-1", status = BotHandoffStatus.COMPLETED)
        assertEquals(
            BotRequestStatus.Delivered,
            resolveEffectiveHandoffStatus(BotHandoffEntry.Status.SENT, completed, running),
        )
        assertEquals(
            BotRequestStatus.Failed,
            resolveEffectiveHandoffStatus(BotHandoffEntry.Status.FAILED, null, running, "No access."),
        )
        assertEquals(
            BotRequestStatus.Running,
            resolveEffectiveHandoffStatus(BotHandoffEntry.Status.SENT, null, running),
        )
    }

    @Test
    fun handedOffJobs_areListedByHowTheyReallyStand() {
        val now = 1_800_000_000_000.0
        val requests = listOf(
            "ask" to BotRequestStatus.WaitingUser,
            "timed-out" to BotRequestStatus.ApprovalTimeout,
            "run" to BotRequestStatus.Running,
            "queue" to BotRequestStatus.Queued,
            "away" to BotRequestStatus.WaitingHost,
        ).map { (id, status) ->
            handedOffRequest(status, id = "req-$id")
                .copy(source = BotRequestSource(kind = BotRequestSourceKind.Handoff, handoffId = id))
        }
        val handoffs = requests.map { BotHandoffView(id = it.source.handoffId!!, toBotId = "b-finance") } + listOf(
            BotHandoffView(id = "no-request-yet", toBotId = "b-finance"),
            BotHandoffView(id = "done", toBotId = "b-finance", status = BotHandoffStatus.COMPLETED, endedAt = now - 60_000),
            BotHandoffView(id = "done-before", toBotId = "b-finance", status = BotHandoffStatus.COMPLETED, endedAt = now - 2 * 86_400_000.0),
            BotHandoffView(id = "failed", toBotId = "b-finance", status = BotHandoffStatus.FAILED, endedAt = now - 60_000),
            // Its own work, and a job listed where it went.
            BotHandoffView(id = "to-itself", toBotId = "b-assistant"),
            BotHandoffView(id = "passed", toBotId = "b-ops", reassignedTo = BotReassignRef(kind = "bot", botId = "b-finance", botName = "Finance")),
        )
        val jobs = handedOffJobs(bot("b-assistant", "Assistant", handoffs = handoffs), requests, now, ZoneOffset.UTC)
        assertEquals(listOf("ask", "timed-out"), jobs.needsYou.map { it.id })
        assertEquals(listOf("run", "no-request-yet"), jobs.running.map { it.id })
        assertEquals(listOf("queue"), jobs.queued.map { it.id })
        assertEquals(listOf("away"), jobs.waitingHost.map { it.id })
        assertEquals(listOf("done"), jobs.todayDone.map { it.id })
    }

    @Test
    fun timedOutQuestion_stillWaitsForTheUser() {
        val timedOut = handedOffRequest(BotRequestStatus.ApprovalTimeout, id = "req-ask", updatedAt = 1.0)
        val running = handedOffRequest(BotRequestStatus.Running, id = "req-run", updatedAt = 2.0)
        assertEquals("req-ask", resolveLinkedHandoffRequest(listOf(running, timedOut), "ho-1")?.id)
        assertTrue(timedOut.status.waitsForUser)
        assertFalse(BotRequestStatus.Failed.waitsForUser)
    }

    @Test
    fun interruptedWork_isResumedInsteadOfAnswered() {
        val interrupted = handedOffRequest(BotRequestStatus.WaitingUser)
        val asking = interrupted.copy(waitingTitle = "Run pnpm test")
        assertEquals(YuyuStrings.t("Interrupted"), BotV2Labels.requestStatusLabel(interrupted.status, interrupted))
        assertEquals(YuyuStrings.t("Needs you"), BotV2Labels.requestStatusLabel(asking.status, asking))
        // A receipt still written as waiting follows its request once that runs again.
        assertEquals(
            YuyuStrings.t("Needs you"),
            BotV2Labels.requestStatusLabel(BotRequestStatus.WaitingUser, interrupted.copy(status = BotRequestStatus.Running)),
        )

        fun dockMode(isOnline: Boolean, interruptedRequestId: String?) = resolveBotWorkDockMode(
            isOnline = isOnline,
            isViewingBotMainChat = true,
            bot = bot("b-finance", "Finance"),
            ask = null,
            isLoading = true,
            fetchError = null,
            interruptedRequestId = interruptedRequestId,
        )
        assertEquals(BotWorkDockMode.Interrupted("req-1"), dockMode(isOnline = true, interruptedRequestId = "req-1"))
        assertEquals(BotWorkDockMode.Offline, dockMode(isOnline = false, interruptedRequestId = "req-1"))
        assertEquals(BotWorkDockMode.Loading, dockMode(isOnline = true, interruptedRequestId = null))
    }

    @Test
    fun jobWaitingForItsComputer_canBeCancelled() {
        assertTrue(canCancelPersonalJob(BotRequestStatus.WaitingHost, null))
        assertTrue(canCancelPersonalJob(BotRequestStatus.Running, null))
        assertTrue(canCancelPersonalJob(BotRequestStatus.ApprovalTimeout, null))
        assertFalse(canCancelPersonalJob(BotRequestStatus.WaitingHost, BotReassignRef(kind = "bot", botId = "b-dev")))
        assertFalse(canCancelPersonalJob(BotRequestStatus.Expired, null))
        assertFalse(canCancelPersonalJob(BotRequestStatus.Delivered, null))
    }

    @Test
    fun endedJob_isHandedOnFromItsReturnCardOnly() {
        for (ended in listOf(BotRequestStatus.Failed, BotRequestStatus.Expired)) {
            assertFalse(canReassignJob(ended, null, supportsPersonalAgent = true, hasReturnCard = true))
            assertTrue(canReassignJob(ended, null, supportsPersonalAgent = true, hasReturnCard = false))
        }
    }

    @Test
    fun expiredJobReason_saysWhyInTheAppsOwnWords() {
        val expired = handedOffRequest(BotRequestStatus.Expired).copy(targetHostName = "Office Mac mini")
        assertEquals(
            YuyuStrings.tf("%@ stayed offline", "Office Mac mini"),
            expiredJobReason(expired.copy(errorCode = "bot_offline", error = "Office Mac mini did not come back online within 24 hours.")),
        )
        assertEquals(
            YuyuStrings.t("No one answered within 24 hours"),
            expiredJobReason(expired.copy(errorCode = "bot_no_answer", error = "No one answered within 24 hours.")),
        )
        // The computer already wrote this one in the user's language.
        assertEquals("排了 24 小时还没轮到", expiredJobReason(expired.copy(errorCode = "bot.work.queueExpiredError", error = "排了 24 小时还没轮到")))
        assertNull(expiredJobReason(null))
    }

    @Test
    fun failureLine_namesTheComputerThatStayedAwayOnOneLine() {
        val expired = handedOffRequest(BotRequestStatus.Expired).copy(targetHostName = "Office Mac mini")
        assertEquals(
            YuyuStrings.tf("%@ stayed offline", "Office Mac mini"),
            expired.copy(errorCode = "bot_offline", error = "The computer did not come back online within 24 hours.").failureLine,
        )
        val failed = handedOffRequest(BotRequestStatus.Failed)
        val long = failed.copy(errorCode = null, error = "Build failed:\n  2 errors\n")
        assertEquals("Build failed:\n  2 errors", long.failureText)
        assertEquals("Build failed: 2 errors", long.failureLine)
        assertNull(failed.copy(errorCode = null, error = " \n").failureLine)
    }

    @Test
    fun capabilityGate_hidesPersonalCardsWhenFeatureMissing() {
        val delivery = BotDeliveryEntry(
            id = "e-del-1",
            botId = "b-assistant",
            requestId = "req-1",
            title = "Quote sheet",
            fromBotId = "b-finance",
            deliverables = listOf(
                BotDeliverable.Artifact(
                    artifactId = "art-1",
                    version = 1,
                    title = "Q2 Quote",
                    artifactType = "sheet",
                ),
            ),
        )
        assertFalse(shouldRenderPersonalDeliverablesCard(delivery, null, supportsPersonalAgent = false))
        assertTrue(shouldRenderPersonalDeliverablesCard(delivery, null, supportsPersonalAgent = true))

        val legacyCodeDelivery = BotDeliveryEntry(
            id = "e-del-2",
            botId = "b-dev",
            requestId = "req-2",
            title = "PR fix",
            delivery = BotDelivery(summary = "Ready"),
        )
        assertFalse(shouldRenderPersonalDeliverablesCard(legacyCodeDelivery, null, supportsPersonalAgent = true))

        val receipt = BotReceiptEntry(
            id = "e-rec-1",
            botId = "b-assistant",
            jobs = listOf(
                BotReceiptJob(
                    requestId = "req-1",
                    title = "Quote sheet",
                    targetBotId = "b-finance",
                    routingReason = "Finance handles quotes",
                ),
            ),
        )
        val unsupportedHost = HostUiState(id = "h1", name = "Mac", supportsPersonalAgent = false)
        val supportedHost = HostUiState(id = "h1", name = "Mac", supportsPersonalAgent = true)
        assertFalse(shouldRenderPersonalReceiptCard(receipt, unsupportedHost, isPersonalAgentChat = true))
        assertTrue(shouldRenderPersonalReceiptCard(receipt, supportedHost, isPersonalAgentChat = false))
    }

    @Test
    fun findDeliveryTimelineTarget_prefersDeliveryOverHandoffAndReceipt() {
        val receiptItem = SessionTimelineItem.Entry(
            ThreadEntry.BotReceipt(
                BotReceiptEntry(
                    id = "e-receipt",
                    botId = "b-assistant",
                    jobs = listOf(BotReceiptJob(requestId = "req-42", title = "Make quote")),
                ),
            ),
        )
        val handoffItem = SessionTimelineItem.Entry(
            ThreadEntry.BotHandoff(
                BotHandoffEntry(
                    id = "e-handoff",
                    botId = "b-finance",
                    handoffId = "req-42",
                ),
            ),
        )
        val deliveryItem = SessionTimelineItem.Entry(
            ThreadEntry.BotDelivery(
                BotDeliveryEntry(
                    id = "e-delivery",
                    botId = "b-assistant",
                    requestId = "req-42",
                    title = "Quote ready",
                ),
            ),
        )

        val preferred = findDeliveryTimelineTarget(
            items = listOf(receiptItem, handoffItem, deliveryItem),
            requestId = "req-42",
            headerCount = 1,
        )
        assertEquals(DeliveryTimelineTarget(lazyListIndex = 3, entryId = "e-delivery"), preferred)

        val fallbackReceipt = findDeliveryTimelineTarget(
            items = listOf(receiptItem),
            requestId = "req-42",
            headerCount = 0,
        )
        assertEquals(DeliveryTimelineTarget(lazyListIndex = 0, entryId = "e-receipt"), fallbackReceipt)

        assertNull(findDeliveryTimelineTarget(listOf(receiptItem), "req-missing", headerCount = 0))

        // Resolves a notification's requestId -> source.handoffId -> User(from.handoff) return card!
        val handoffReturnItem = SessionTimelineItem.Entry(
            ThreadEntry.User(
                UserEntry(
                    id = "u-ret-1",
                    content = emptyList(),
                    from = FromSession(
                        sessionId = "s-work",
                        handoff = FromHandoff(
                            id = "ho-99",
                            botId = "b-finance",
                            name = "Finance",
                            title = "Q2 Quote",
                            result = "Total **¥356,000**.",
                        ),
                    ),
                ),
            ),
        )
        val linkedReq = BotRequest(
            id = "req-push-99",
            botId = "b-finance",
            status = BotRequestStatus.WaitingUser,
            source = BotRequestSource(kind = BotRequestSourceKind.Handoff, handoffId = "ho-99"),
        )
        val viaPushReq = findDeliveryTimelineTarget(
            items = listOf(receiptItem, handoffReturnItem),
            requestId = "req-push-99",
            headerCount = 1,
            botRequests = listOf(linkedReq),
        )
        assertEquals(DeliveryTimelineTarget(lazyListIndex = 2, entryId = "u-ret-1"), viaPushReq)

        // Linked handoff request drives live status (Needs you / Waiting for computer / Expired).
        assertEquals(
            BotRequestStatus.WaitingUser,
            resolveEffectiveHandoffStatus(
                entryStatus = BotHandoffEntry.Status.SENT,
                liveHandoff = null,
                linkedRequest = resolveLinkedHandoffRequest(listOf(linkedReq), "ho-99"),
            ),
        )

        // Markdown stripping & Chinese error localization (never leaks raw English host diagnostics).
        assertEquals(
            "200 units, total ¥356,000. See Quote",
            stripMarkdownToPlainText("## 200 units, total **¥356,000**. See [Quote](https://example.com)"),
        )
        val pausedErr = HostRpcException(code = "conflict", message = "Bot is paused.", reason = "bot_paused")
        assertFalse(localizePersonalAgentError(pausedErr, "操作失败", chinese = true).contains("Bot is paused"))
        val rawEnErr = RuntimeException("Something broke in English")
        assertEquals("操作失败", localizePersonalAgentError(rawEnErr, "操作失败", chinese = true))
    }

    @Test
    fun formatHelpers_andDeliverableFormats_returnHumanReadableValues() {
        assertEquals("<1 min", formatWorkedDurationText(25_000.0, chinese = false))
        assertEquals("<1 分钟", formatWorkedDurationText(25_000.0, chinese = true))
        assertEquals("12 min", formatWorkedDurationText(12 * 60_000.0, chinese = false))
        assertEquals("12 分钟", formatWorkedDurationText(12 * 60_000.0, chinese = true))
        assertEquals("1h 15m", formatWorkedDurationText(75 * 60_000.0, chinese = false))
        assertEquals("1 小时 15 分钟", formatWorkedDurationText(75 * 60_000.0, chinese = true))
        assertNull(formatWorkedDurationText(null, chinese = false))
        assertNull(formatWorkedDurationText(0.0, chinese = false))

        assertEquals("34 KB", formatDeliverableFileSize(34 * 1024L))
        assertEquals("1.5 MB", formatDeliverableFileSize((1.5 * 1024 * 1024).toLong()))
        assertNull(formatDeliverableFileSize(0L))

        assertEquals(ArtifactKind.SHEET, deliverableArtifactKind("sheet"))
        assertEquals(ArtifactKind.DOCUMENT, deliverableArtifactKind("document"))
        assertEquals(ArtifactKind.SLIDES, deliverableArtifactKind("slides"))
        assertEquals(ArtifactKind.CANVAS, deliverableArtifactKind("canvas"))
        assertEquals(ArtifactKind.WEB, deliverableArtifactKind("page"))

        assertEquals(ArtifactExportFormat.EXCEL, deliverablePrimaryExportFormat("sheet"))
        assertEquals(ArtifactExportFormat.WORD, deliverablePrimaryExportFormat("document"))
        assertEquals(ArtifactExportFormat.POWERPOINT, deliverablePrimaryExportFormat("slides"))
        assertEquals(ArtifactExportFormat.PDF, deliverablePrimaryExportFormat("page"))
        assertEquals(ArtifactKind.DIAGRAM, deliverableArtifactKind("diagram"))
        assertEquals(ArtifactKind.UNKNOWN, deliverableArtifactKind("future"))
        assertNull(deliverablePrimaryExportFormat("diagram"))
        assertNull(deliverablePrimaryExportFormat("future"))

        assertTrue(ArtifactExportFormat.PDF in forwardFormatsForKind(ArtifactKind.DOCUMENT))
        assertTrue(ArtifactExportFormat.PDF in forwardFormatsForKind(ArtifactKind.SLIDES))
        assertTrue(ArtifactExportFormat.EXCEL in forwardFormatsForKind(ArtifactKind.SHEET))
        assertEquals(listOf(ArtifactExportFormat.PDF), forwardFormatsForKind(ArtifactKind.WEB))
    }

    @Test
    fun interruptedWork_isNamedOnTheBotsPage() {
        val interrupted = handedOffRequest(BotRequestStatus.WaitingUser).copy(projectName = "api", targetHostName = "Studio")
        val asking = interrupted.copy(waitingTitle = "Run pnpm test")
        val label = YuyuStrings.t("Interrupted")
        assertEquals("$label · api · Studio", waitingJobSubtitle(interrupted))
        assertEquals("api · Studio", waitingJobSubtitle(asking))
        assertEquals(label, waitingJobSubtitle(handedOffRequest(BotRequestStatus.WaitingUser)))
        assertEquals("$label · Handoff", waitingHandoffSubtitle("Handoff", interrupted))
        assertEquals("Handoff", waitingHandoffSubtitle("Handoff", asking))
        assertEquals("Handoff", waitingHandoffSubtitle("Handoff", null))
    }

    @Test
    fun botsPage_saysInterruptedOnlyWhenNothingAsks() {
        val finance = bot("b-finance", "Finance")
        val interrupted = handedOffRequest(BotRequestStatus.WaitingUser)
        val asking = interrupted.copy(id = "req-2", waitingTitle = "Run pnpm test")
        val handoff = BotHandoffView(id = "ho-1", toBotId = "b-finance")
        val label = YuyuStrings.t("Interrupted")
        val waiting = YuyuStrings.t("Waiting for you (board)")
        assertEquals(label, botWaitingLabel(finance, listOf(interrupted), emptyList(), emptyList()))
        assertEquals(label, botWaitingLabel(finance, emptyList(), listOf(handoff), listOf(interrupted)))
        assertEquals(waiting, botWaitingLabel(finance, listOf(interrupted, asking), emptyList(), emptyList()))
        assertEquals(waiting, botWaitingLabel(finance, listOf(interrupted), listOf(handoff), listOf(asking)))
        assertEquals(waiting, botWaitingLabel(finance, emptyList(), listOf(handoff), emptyList()))
    }

    @Test
    fun todayOnTheTasksPage_countsTheJobsHandedOnToo() {
        val now = System.currentTimeMillis().toDouble()
        val assistant = bot(
            "b-me",
            "Assistant",
            handoffs = (1..5).map {
                BotHandoffView(id = "ho-$it", toBotId = "b-dev", status = BotHandoffStatus.COMPLETED, createdAt = now, endedAt = now)
            },
        )
        val own = (1..4).map {
            handedOffRequest(BotRequestStatus.Delivered, id = "req-$it", updatedAt = now)
                .copy(botId = "b-me", createdAt = now, endedAt = now)
        }
        val handedOff = handedOffJobs(assistant, emptyList(), nowMs = now)
        assertEquals(9, jobsToday(assistant.copy(todayCount = 4), own, handedOff, nowMs = now))
        // Cancelled work raises host todayCount for the daily limit, not the human-facing Today count.
        val withCancelled = own + handedOffRequest(BotRequestStatus.Cancelled, id = "req-cancel", updatedAt = now)
            .copy(botId = "b-me", createdAt = now, endedAt = now)
        assertEquals(9, jobsToday(assistant.copy(todayCount = 5), withCancelled, handedOff, nowMs = now))
        // Live jobs started today count alongside delivered work, as the Tasks list shows them.
        val withRunning = own + (1..2).map {
            handedOffRequest(BotRequestStatus.Running, id = "req-run-$it", updatedAt = now)
                .copy(botId = "b-me", createdAt = now, startedAt = now)
        }
        assertEquals(11, jobsToday(assistant.copy(todayCount = 6), withRunning, handedOff, nowMs = now))
        assertEquals(9, jobsToday(assistant, own, handedOff, nowMs = now))
    }

    @Test
    fun botWithNoProject_worksInItsOwnWorkspace() {
        val own = YuyuStrings.tf("%@’s workspace", "Finance")
        val finance = bot("b-finance", "Finance")
        assertEquals(own, botProjectsChipText(finance.copy(authorizedHosts = emptyList())))
        assertEquals(own, botProjectsChipText(finance.copy(authorizedHosts = listOf(BotAuthorizedHost(hostId = "h1")))))
        assertEquals(own, botProjectsChipText(finance.copy(targetMode = BotTargetMode.Selected)))
        assertEquals(YuyuStrings.t("This computer"), botProjectsChipText(finance.copy(targetMode = BotTargetMode.Local)))
    }

    @Test
    fun quickDispatchCapSummary_hidesTodayWhenNoDailyLimitAndKeepsHostCountWhenLimited() {
        val unlimited = bot("b-unlim", "Helper").copy(
            todayCount = 7,
            limits = BotLimits(maxDaily = null, timeLimitMinutes = 15),
        )
        val unlimitedCap = BotPermissionCapInfo(unlimited)
        val unlimitedText = formatQuickDispatchCapSummary(unlimitedCap)
        assertEquals(
            "${YuyuStrings.t(unlimitedCap.canonicalLevelTitle)} · ${YuyuStrings.tf("%lldm limit", 15L)}",
            unlimitedText,
        )

        val limited = unlimited.copy(limits = BotLimits(maxDaily = 20, timeLimitMinutes = null))
        val limitedCap = BotPermissionCapInfo(limited)
        assertEquals(
            "${YuyuStrings.t(limitedCap.canonicalLevelTitle)} · ${YuyuStrings.tf("%lld/%lld today", 7L, 20L)}",
            formatQuickDispatchCapSummary(limitedCap),
        )
    }
}
