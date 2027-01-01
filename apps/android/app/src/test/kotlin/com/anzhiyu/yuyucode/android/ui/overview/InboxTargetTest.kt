package com.anzhiyu.yuyucode.android.ui.overview

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.DecisionOption
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxList
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class InboxTargetTest {
    private val one = InboxTarget(
        "first", "home", "s1", "work", "bot", setOf("permit", "tool"), entryId = "wait", parentId = "legacy",
    )
    private val two = one.copy(key = "second", hostId = "other")
    private val otherSession = one.copy(key = "third", sessionId = "s2")
    private val message = InboxTarget("inbox:home/message", "home", "s1", null, null, messageId = "message")
    private val targets = listOf(one, two, otherSession, message)

    @Test
    fun globalWaitingLinksDoNotInheritTheCurrentComputerFilter() {
        assertNull(inboxHostScope("", "", "home"))
        assertEquals("home", inboxHostScope(null, null, "home"))
        assertEquals("other", inboxHostScope("other", "", "home"))
        assertEquals("other", inboxHostScope("other", "request:permit", "home"))
        assertNull(inboxHostScope(null, "request:permit", "home"))
    }

    @Test
    fun theLastProjectFilterCanBeClearedToRevealRequestsWithoutAProject() {
        assertEquals(listOf(null, "/a", "/b"), inboxProjectChoices(listOf("/a", "/b"), null))
        assertEquals(listOf(null, "/a"), inboxProjectChoices(listOf("/a"), "/a"))
        assertTrue(inboxProjectChoices(listOf("/a"), null).isEmpty())
        assertTrue(inboxProjectChoices(emptyList(), null).isEmpty())
    }

    @Test
    fun matchingRequiresTheSpecificHostAndSession() {
        assertEquals("first", resolveInboxTarget(targets, "home", "request:permit", "s1"))
        assertEquals("third", resolveInboxTarget(targets, "home", "request:tool", "s2"))
        assertEquals("second", resolveInboxTarget(targets, "other", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "request:permit", null))
        assertNull(resolveInboxTarget(targets, "", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "missing", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "request:expired", "s1"))
        assertNull(resolveInboxTarget(targets.drop(1), "home", "request:permit", "s1"))
    }

    @Test
    fun aNotificationCanOpenItsWaitingSessionUntilTheExactApprovalLoads() {
        val pending = InboxTarget(
            "blocking:home/s1::pending", "home", "s1", null, null,
            entryId = "home/s1::pending", placeholderId = "home/s1::pending",
        )
        val cold = listOf(two, otherSession, message, pending)
        // The placeholder has Open session, but no actions that could answer another request.
        assertEquals(pending.key, resolveInboxTarget(cold, "home", "request:permit", "s1"))
        assertNull(resolveInboxTarget(listOf(pending), "other", "request:permit", "s1"))
        assertNull(resolveInboxTarget(listOf(pending), "home", "request:permit", "s2"))
        assertNull(resolveInboxTarget(listOf(pending), "home", "request:permit", null))
        assertNull(resolveInboxTarget(listOf(pending), "", "request:permit", "s1"))

        val another = one.copy(key = "another", requestIds = setOf("second"), placeholderId = pending.entryId)
        val loaded = one.copy(placeholderId = pending.entryId)
        assertEquals(loaded.key, resolveInboxTarget(listOf(another, loaded), "home", "request:permit", "s1"))
        assertNull(resolveInboxTarget(listOf(another), "home", "request:permit", "s1"))
    }

    @Test
    fun aTaskLinkPrefersTheWorkflowReviewOverANewerStepRequest() {
        val step = one.copy(key = "step", sessionId = "step-session")
        val review = one.copy(key = "review", sessionId = null)
        assertEquals("review", resolveInboxTarget(listOf(step, review), "home", "task:work", null))
        assertEquals("step", resolveInboxTarget(listOf(step), "home", "task:work", null))
        assertEquals("step", resolveInboxTarget(listOf(step, review), "home", "task:work", "step-session"))
        assertNull(resolveInboxTarget(listOf(step, review), "home", "task:work", "other-session"))
    }

    @Test
    fun linksFindTheExactMessageEvenWhenTheSenderHasNewerMessages() {
        val latest = message.copy(key = "inbox:home/latest", messageId = "latest")
        assertEquals(message.key, resolveInboxTarget(listOf(latest) + targets, "home", "inbox:message", null))
        assertEquals(message.key, resolveInboxTarget(targets, "home", "message", null))
        assertEquals("first", resolveInboxTarget(targets, "home", "legacy", null))
        assertEquals("first", resolveInboxTarget(targets, "home", "blocking:wait", "s1"))
        val hydrated = one.copy(placeholderId = "home/s1::pending")
        assertEquals(one.key, resolveInboxTarget(listOf(hydrated), "home", "blocking:home/s1::pending", "s1"))
        assertNull(resolveInboxTarget(listOf(hydrated), "home", "blocking:home/s2::pending", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "inbox:expired", null))
        assertNull(resolveInboxTarget(targets, "home", "", null))
    }

    @Test
    fun botQuestionsStayInTheInboxEvenWhenAReportBecomesTheLatestMessage() {
        val question = AgentInboxItem(
            id = "q", sessionId = "s", botId = "bot", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, title = "Choose the plan",
        )
        val report = question.copy(id = "r", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT)
        val thread = InboxSenderThread("home", report.effectiveSender, report, listOf(question), false, true)
        assertFalse(thread.opensBotChat())
        assertFalse(thread.copy(isMuted = true).opensBotChat())
        assertFalse(thread.copy(latest = question.copy(laterAt = 100.0), earlier = emptyList()).opensBotChat())
        assertTrue(thread.copy(earlier = listOf(question.copy(status = AgentInboxStatus.DONE))).opensBotChat())
        assertTrue(thread.copy(earlier = emptyList()).opensBotChat())
    }

    @Test
    fun aWaitingHandOffSurvivesANewerReportFromItsSender() {
        val question = AgentInboxItem(
            id = "q", sessionId = "s", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, title = "Choose the plan",
        )
        val report = question.copy(id = "r", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT)
        val thread = InboxSenderThread("home", report.effectiveSender, report, listOf(question), false, false)
        assertEquals(question, thread.waitingMessage(10L))
        assertNull(thread.copy(isMuted = true).waitingMessage(10L))
        val deferred = thread.copy(earlier = listOf(question.copy(laterAt = 100.0)))
        val fastPhone = HostUiState("home", "Home", clockOffsetMs = 60_000)
        assertNull(deferred.waitingMessage(60_090L, fastPhone))
        assertEquals(question.id, deferred.waitingMessage(60_100L, fastPhone)?.id)
        assertEquals(question.id, deferred.waitingMessage(90L, fastPhone.copy(clockOffsetMs = -60_000))?.id)
        assertNull(deferred.waitingMessage(90L))
        assertEquals(question.id, deferred.waitingMessage(100L)?.id)
    }

    @Test
    fun aMessagePutOffComesBackInTheListAndTheBadgeAtOnceByItsComputersClock() {
        val question = AgentInboxItem(
            id = "q", sessionId = "s", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, title = "Choose the plan", laterAt = 40_000.5,
        )
        val inbox = applyAgentInboxList(AgentInboxStoreState(), "home", listOf(question))
        val states = mapOf("home" to HostUiState("home", "Home", clockOffsetMs = 1_000))
        val offsets = mapOf("home" to 1_000L)
        assertEquals(30_000L, inbox.clockStepMs(1_000L, offsets))
        // The step ends right when it is due, so neither waits for its next half minute.
        val last = 31_000L
        assertEquals(0 to 0, inbox.senderThreads().inboxCounts(last, states))
        val due = last + inbox.clockStepMs(last, offsets)
        assertEquals(41_001L, due)
        assertEquals(question.id, inbox.senderThreads().single().waitingMessage(due, states["home"])?.id)
        assertEquals(1 to 0, inbox.senderThreads().inboxCounts(due, states))
        assertEquals(30_000L, inbox.clockStepMs(due, offsets))
    }

    @Test
    fun theBadgeCountsASenderOnceForANewMessageBesideOnePutOff() {
        val question = AgentInboxItem(
            id = "q", sessionId = "s", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, title = "Choose the plan", laterAt = 100.0,
        )
        val report = question.copy(
            id = "r", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT, laterAt = null, unread = true,
        )
        val thread = InboxSenderThread("home", report.effectiveSender, report, listOf(question), false, true)
        assertEquals(0 to 1, listOf(thread).inboxCounts(90L, emptyMap()))
        assertEquals(1 to 0, listOf(thread).inboxCounts(100L, emptyMap()))
        assertEquals(0 to 0, listOf(thread.copy(isMuted = true)).inboxCounts(100L, emptyMap()))
        assertEquals(0 to 0, listOf(thread.copy(latest = report.copy(unread = false))).inboxCounts(90L, emptyMap()))
    }

    @Test
    fun inboxRequestRowsIncludeVisualDecisionsAsNonBatchable() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 42 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined, nowMs = { 130_000L },
        )
        try {
            val session = SessionSummary(
                id = "s", agentId = "codex", projectPath = "/work", title = "Layout",
                status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
                createdAt = 10.0, updatedAt = 120_000.0, origin = SessionOrigin.USER,
            )
            val state = HostUiState(
                id = host.id, name = host.knownHost.name, linkVisual = HostLinkVisual.Online,
                sessions = listOf(session), loaded = true,
            )
            fun row(request: ThreadRequest): OverviewReviewRowPresentation {
                val entry = WaitingRequestEntry(
                    id = request.id,
                    needItem = NeedItem(
                        host = host, hostState = state, node = null, kind = NeedItem.Kind.Session(session),
                        parentTitle = null, askedAt = session.updatedAt,
                    ),
                    request = request,
                    askedAt = session.updatedAt,
                )
                val item = OverviewReviewItem.Blocking(request.id, entry, host, state, 120_000L, deferred = false)
                return buildReviewRowPresentation(item, emptyMap(), RequestStore.Snapshot(), emptyMap(), showHost = false)
            }
            val decision = row(ThreadRequest.Decision(DecisionEntry(
                id = "dec-1", at = 120_000.0, title = "Pick header layout",
                options = listOf(DecisionOption(id = "a", label = "A", summary = "Compact")),
            )))
            assertEquals("Pick header layout", decision.title)
            assertFalse(decision.batchEligible)
            fun permission(command: String, risk: PermissionRisk) = row(ThreadRequest.Permission(
                tool = ToolEntry(
                    id = "tool", title = "Run command", toolKind = ToolEntry.Kind.EXECUTE,
                    rawInput = command, status = ToolEntry.Status.PENDING,
                ),
                permission = PendingPermission(
                    requestId = "approval", risk = risk,
                    options = listOf(PendingPermission.Option("once", "Allow once", PermissionKind.ALLOW_ONCE)),
                ),
            ))
            assertTrue(permission("swift test", PermissionRisk.SAFE).batchEligible)
            val destructive = permission("git worktree remove --force ../old", PermissionRisk.DESTRUCTIVE)
            assertFalse(destructive.batchEligible)
            assertEquals(InboxKindTone.Destructive, destructive.kindTone)
        } finally {
            host.stop()
        }
    }

    @Test
    fun changedRemovedAndAmbiguousRequestsCannotUseAnEarlierApproval() {
        val question = ThreadRequest.Decision(DecisionEntry(id = "decision", title = "Original"))
        val replacement = ThreadRequest.Decision(question.entry.copy(title = "Replacement"))
        assertTrue(matchesInboxRequest(question, listOf(question)))
        assertFalse(matchesInboxRequest(question, listOf(replacement)))
        assertFalse(matchesInboxRequest(question, listOf(question, replacement)))
        assertFalse(matchesInboxRequest(question, emptyList()))

        val read = ThreadRequest.Permission(
            ToolEntry(id = "read", title = "Read changelog", toolKind = ToolEntry.Kind.READ),
            PendingPermission(requestId = "permit", risk = PermissionRisk.SAFE),
        )
        assertFalse(matchesInboxRequest(read, listOf(read.copy(permission = read.permission.copy(mustAsk = true)))))
        assertFalse(matchesInboxRequest(read, listOf(read.copy(tool = read.tool.copy(title = "Read another file")))))
    }

    @Test
    fun workNotificationsFindTheExactForwardedPermissionOnTheChatComputer() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 42 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined, nowMs = { 130_000L },
        )
        try {
            val chat = SessionSummary(
                id = "chat", agentId = "codex", projectPath = "/work", title = "Chat",
                status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
                createdAt = 10.0, updatedAt = 120_000.0, origin = SessionOrigin.BOT_MAIN,
            )
            val state = HostUiState(id = host.id, name = "Studio", sessions = listOf(chat), loaded = true)
            fun target(key: String, workHost: String?, permission: String): InboxTarget {
                val entry = WaitingRequestEntry(
                    id = key,
                    needItem = NeedItem(host, state, null, NeedItem.Kind.Session(chat), null, chat.updatedAt),
                    request = ThreadRequest.BotWorkRequest(BotWorkRequestEntry(
                        id = "entry-$key", workHostId = workHost, workSessionId = "work-session",
                        permission = PendingPermission(requestId = permission),
                    )),
                    askedAt = chat.updatedAt,
                )
                return OverviewReviewItem.Blocking(key, entry, host, state, 120_000L, false).target()
            }
            val source = """["work","work-session","work-ask"]"""
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(source.toByteArray())
            val forwarded = "remote-" + digest.joinToString("") { "%02x".format(it) }
            val rows = listOf(target("local", null, "work-ask"), target("remote", "work", forwarded))
            assertEquals("remote", resolveInboxTarget(rows, "work", "request:work-ask", "work-session"))
            assertEquals("local", resolveInboxTarget(rows, host.id, "request:work-ask", "work-session"))
            assertEquals("remote", resolveInboxTarget(rows, host.id, "request:$forwarded", chat.id))
            assertEquals("remote", resolveInboxTarget(rows, "work", "session:work-session", null))
            val multiple = rows + target("duplicate", "work", forwarded)
            assertNull(resolveInboxTarget(multiple, "work", "session:work-session", null))
            assertNull(resolveInboxTarget(multiple, "work", "request:work-ask", "work-session"))
            assertNull(resolveInboxTarget(rows, "work", "request:changed", "work-session"))
            assertNull(resolveInboxTarget(rows, "other", "request:work-ask", "work-session"))
            assertNull(resolveInboxTarget(rows, "work", "request:work-ask", "other"))
            assertNull(resolveInboxTarget(rows, "work", "request:work-ask", null))
        } finally {
            host.stop()
        }
    }

    @Test
    fun chatAndWorkLinksResolveTheSameDeliveryWithoutOpeningAnOldReport() {
        val work = one.copy(key = "delivery", sessionId = "work", requestIds = setOf("delivery-id"))
        val chat = work.copy(sessionId = "chat", entryId = "entry", requestIds = setOf("delivery-id", "chat-id"))
        val rows = listOf(message.copy(waiting = false), work, chat)
        assertNull(resolveInboxTarget(rows, "home", "session:s1", null))
        assertEquals(message.key, resolveInboxTarget(rows, "home", "inbox:message", null))
        assertEquals(work.key, resolveInboxTarget(rows, "home", "request:delivery-id", null))
        assertEquals(work.key, resolveInboxTarget(rows, "home", "request:chat-id", "chat"))
        assertEquals(work.key, resolveInboxTarget(rows, "home", "blocking:entry", "chat"))
        assertNull(resolveInboxTarget(rows, "home", "request:chat-id", "work"))
    }
}
