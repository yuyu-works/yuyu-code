package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.agentInboxAnswer
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.client.agentInboxMute
import com.anzhiyu.yuyucode.kit.client.agentInboxRemoveSender
import com.anzhiyu.yuyucode.kit.client.agentInboxRestoreSender
import com.anzhiyu.yuyucode.kit.client.resumeInterrupted
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AgentInboxTest {
    private val details = """
        {"id":"m","sessionId":"s","routineId":"night","sender":{"kind":"routine","id":"night"},
        "kind":"report","renderKind":"question","title":"Passed","taskTitle":"Nightly",
        "finished":{"steps":41,"durationMs":2280000,"pullRequests":[
        {"url":"https://github.com/example/repo/pull/208","repo":"example/repo","number":208}]}}
    """.trimIndent()

    @Test
    fun decodesAndEncodesFullAgentInboxItemWithAllPreviewKinds() {
        val item = ModelJson.decodeFromString<AgentInboxItem>(
            """{"id":"m","sessionId":"s","taskId":"t","kind":"default_chosen","renderKind":"pick","title":"Choose",
                "unread":true,"options":[
                  {"id":"a","title":"A","preview":{"kind":"image","blob":"source"}},
                  {"id":"b","title":"B","recommended":true,"pros":["Higher contrast"],"cons":["Heavier"],
                   "preview":{"kind":"artifact","artifactId":"art","artifactVersion":2,"frame":"b"}},
                  {"id":"c","title":"C","preview":{"kind":"html","htmlBlob":"page","pngBlob":"preview"}}
                ],"facts":[{"label":"Key","value":"value","mono":true}],
                "link":{"label":"Store","url":"https://example.com"},"suggestions":["OK","Later"],
                "artifacts":[{"id":"art","title":"Notes","version":2}]}""",
        )
        assertEquals(AgentInboxKind.DEFAULT_CHOSEN, item.kind)
        assertEquals("b", item.recommendedOption?.id)
        assertTrue(item.hasVisualPreviews)
        val options = requireNotNull(item.options)
        assertEquals("source", options[0].preview?.preferredImageBlob)
        assertEquals(2, options[1].preview?.artifactVersion)
        assertEquals(listOf("Higher contrast"), options[1].pros)
        assertEquals("preview", options[2].preview?.preferredImageBlob)
        assertEquals(2, item.artifacts?.first()?.version)
        assertEquals(item, ModelJson.decodeFromString<AgentInboxItem>(ModelJson.encodeToString(item)))
    }

    @Test
    fun decodesAgentInboxDoneFromDesktopStringOrArrayShapes() {
        fun done(answer: String, outcome: String, artifacts: String) = ModelJson.decodeFromString<AgentInboxItem>(
            """{"id":"x","sessionId":"s","kind":"report","renderKind":"approval","title":"Done","status":"done",
                "done":{"answer":$answer,"at":200,"outcome":$outcome,"artifacts":$artifacts}}""",
        ).done!!
        val single = done("\"approve\"", "\"Sent\"", """[{"id":"a","title":"Notes"}]""")
        assertEquals(AgentInboxAnswer.Approve, single.answer)
        assertEquals("Sent", single.outcomeText)
        assertEquals("Notes", single.artifacts?.single()?.title)
        val multi = done("""{"option":"retry","text":"Use port"}""", """["Restarted","Passed"]""", """["log"]""")
        assertEquals(AgentInboxAnswer.Response("retry", "Use port"), multi.answer)
        assertEquals("Restarted\nPassed", multi.outcomeText)
        assertEquals("log", multi.artifacts?.single()?.id)
    }

    @Test
    fun passesFinishedTrueAndCallsSenderMuteRemoveRestoreRPCs() = runTest {
        val sender = AgentInboxSender(AgentInboxSenderKind.ROUTINE, "night")
        val channel = FixtureChannel()
            .respondJson("agentInbox.list", """{"items":[$details],"muted":[]}""")
            .respondJson("agentInbox.mute", """{"muted":[{"kind":"routine","id":"night"}]}""")
            .respondJson("agentInbox.removeSender", """{"removedIds":["m"],"undoUntil":200000}""")
            .respondJson("agentInbox.restoreSender", """{"items":[$details]}""")
        val client = HostClient(channel)
        val response = client.agentInboxListResponse()
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["finished"])
        assertEquals(emptyList<AgentInboxSender>(), response.muted)
        val item = response.items.single()
        assertEquals(sender, item.resolvedSender)
        assertEquals(41, item.finished?.steps)
        assertEquals(2280000.0, item.finished?.durationMs)
        assertEquals(208, item.finished?.pullRequests?.first()?.number)
        assertEquals(listOf(sender), client.agentInboxMute(sender, true))
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["muted"])
        assertEquals(AgentInboxRemoveSenderResult(listOf("m"), 200000L), client.agentInboxRemoveSender(sender))
        assertEquals(listOf(item), client.agentInboxRestoreSender(sender))
        for (request in channel.recorded.drop(1)) {
            assertEquals(ModelJson.parseToJsonElement("""{"kind":"routine","id":"night"}"""), request.params["sender"])
        }
    }

    @Test
    fun decodesMutedInAgentInboxChangedEvent() {
        val event = HostEventMessage.fromJson(
            ModelJson.parseToJsonElement("""{"type":"agentInbox.changed","muted":[{"kind":"bot","id":"agent"}]}"""),
        ) as HostEventMessage.AgentInboxChanged
        assertEquals(listOf(AgentInboxSender(AgentInboxSenderKind.BOT, "agent")), event.payload.muted)
    }

    @Test
    fun olderHostsOmitSenderCapabilitiesAndOptionalQueueFlags() = runTest {
        val channel = FixtureChannel().handle("agentInbox.list") { params ->
            if (params.containsKey("finished")) throw HostRpcException("invalid_params", "finished")
            ModelJson.parseToJsonElement("""{"items":[$details]}""")
        }.respondJson("sessions.queue", """{"itemId":"q"}""")
            .respondJson("sessions.resumeInterrupted", """{"resumed":false}""")
        val client = HostClient(channel)
        val response = client.agentInboxListResponse()
        assertEquals(1, response.items.size)
        assertNull(response.muted)
        assertFalse("finished" in channel.lastRequest!!.params)
        assertFalse(client.resumeInterrupted("s"))
        client.queue("s", listOf(UserContent.Text("Go")))
        assertFalse("unarchive" in channel.lastRequest!!.params)
        client.queue("s", listOf(UserContent.Text("Resume")), requestId = "r", unarchive = true)
        assertEquals(JsonPrimitive(true), channel.lastRequest!!.params["unarchive"])
        assertEquals(JsonPrimitive("r"), channel.lastRequest!!.params["requestId"])
    }

    private fun notice(id: String, at: Double = 0.0, waiting: Boolean = false) = AgentInboxItem(
        id = id, sessionId = "s", title = "Report",
        kind = if (waiting) AgentInboxKind.HAND_OFF else AgentInboxKind.REPORT,
        renderKind = AgentInboxRenderKind.REPORT,
        createdAt = at, updatedAt = at, unread = true,
    )

    @Test
    fun approvalSubmissionPreservesDeclineSemanticsEvenWhenNoteEntered() {
        val refused = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, " Keep draft ")
        assertEquals(AgentInboxAnswer.Decline, refused.answer)
        assertEquals("Declined", refused.label)
        assertFalse(refused.consumesNote)
        val approved = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, " ")
        assertEquals(AgentInboxAnswer.Approve, approved.answer)
        assertEquals("Approved", approved.label)
        assertFalse(approved.consumesNote)
        val reply = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, " Send me ")
        assertEquals(AgentInboxAnswer.Response(text = "Send me"), reply.answer)
        assertTrue(reply.consumesNote)
        assertNull(reply.label)
    }

    @Test
    fun approvalRPCSubmitsExactWirePayloadForDeclineWithNoteVsApproveAndSend() = runTest {
        val channel = FixtureChannel().respondJson("agentInbox.answer", """{"item":$details}""")
        val client = HostClient(channel)
        for (action in listOf(AgentInboxApprovalAction.DECLINE, AgentInboxApprovalAction.PRIMARY)) {
            val submission = AgentInboxApprovalSubmission.resolve(action, " Review ")
            client.agentInboxAnswer("m", submission.answer, submission.label)
        }
        assertEquals(ModelJson.parseToJsonElement("""{"id":"m","answer":"decline","label":"Declined"}"""), channel.recorded.first().params)
        assertEquals(ModelJson.parseToJsonElement("""{"id":"m","answer":{"text":"Review"}}"""), channel.lastRequest!!.params)
    }

    @Test
    fun groupsBySenderAcrossComputersNewestFirstWithEarlierHistory() {
        val first = applyAgentInboxList(AgentInboxStoreState(), "a", listOf(notice("old", 10.0), notice("latest", 20.0)), emptyList())
        val second = applyAgentInboxList(first, "b", listOf(notice("old", 30.0)), emptyList())
        val threads = second.senderThreads()
        assertEquals(listOf("b", "a"), threads.map { it.hostId })
        assertEquals("latest", threads.last().latest.id)
        assertEquals("old", threads.last().earlier.single().id)
        assertTrue(threads.all { it.supportsSenderActions })
        assertEquals(2, threads.map { it.id }.distinct().size)
        assertFalse("a" in removeAgentInboxHost(second, "a").mutedByHost)
    }

    @Test
    fun tabDotPrioritizesWaitingHandOffOverUnreadAndIgnoresMutedSenders() {
        val handOff = notice("wait", waiting = true).copy(botId = "b")
        val report = notice("unread")
        val state = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(handOff, report), emptyList())
        assertEquals(InboxTabDot.WAITING, state.tabDot())
        val muted = applyAgentInboxEvent(state, "h", AgentInboxChangedPayload(muted = listOf(handOff.resolvedSender)))
        assertEquals(InboxTabDot.UNREAD, muted.tabDot())
        val read = applyAgentInboxEvent(muted, "h", AgentInboxChangedPayload(allRead = true))
        assertEquals(InboxTabDot.NONE, read.tabDot())
    }

    @Test
    fun olderHostFallbackGroupsByBotRoutineTaskSessionAndHidesSenderActions() {
        val items = listOf(
            notice("b", 4.0).copy(botId = "id"), notice("b2", 3.5).copy(botId = "id"),
            notice("r", 3.0).copy(routineId = "id"), notice("t", 2.0).copy(taskId = "id"), notice("s", 1.0),
        )
        val threads = applyAgentInboxList(AgentInboxStoreState(), "h", items).senderThreads()
        assertEquals(listOf("bot", "routine", "task", "session"), threads.map { it.sender.kind.rawValue })
        assertTrue(threads.none { it.supportsSenderActions })
        assertEquals(1, threads.first().earlier.size)
    }

    @Test
    fun archivedMessagesSessionsAndTasksAreHiddenConsistentlyAcrossThreadsAndTabDot() {
        val archived = notice("archive").copy(
            status = AgentInboxStatus.DONE, done = AgentInboxDone(AgentInboxAnswer.Archive, 1.0, label = "Archived"),
        )
        val keep = archived.copy(done = archived.done!!.copy(label = "Handled in session"))
        assertFalse(keep.isArchivedInInbox)
        val state = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(
            archived, notice("in-task").copy(taskId = "t"), notice("via-step").copy(sessionId = "step"),
            notice("in-session").copy(sessionId = "closed"), notice("in-thread").copy(
                sender = AgentInboxSender(AgentInboxSenderKind.SESSION, "closed"),
            ),
        ))
        val visible: (HostedAgentInboxItem) -> Boolean = {
            InboxArchiveState.isVisibleInInbox(
                it, { _, id -> id == "closed" }, { _, id -> id == "t" }, { _, id -> if (id == "step") "t" else null },
            )
        }
        assertTrue(state.senderThreads(visible).isEmpty())
        assertEquals(InboxTabDot.NONE, state.tabDot(visible))
    }

    @Test
    fun detailReadTrackerHandlesForegroundBackgroundNewMessagesAndMarkAsUnread() {
        val initial = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(notice("initial"))).senderThreads().single()
        val next = initial.copy(latest = notice("next", 1000.0))
        val tracker = InboxDetailReadTracker()
        assertFalse(tracker.shouldAutoMarkSenderRead(initial, true, false))
        assertFalse(tracker.shouldAutoMarkSenderRead(initial, false, true))
        assertTrue(tracker.shouldAutoMarkSenderRead(initial, true, true))
        assertFalse(tracker.shouldAutoMarkSenderRead(initial, true, true))
        tracker.didMarkUnread(initial.scopedSender, initial.latest.id)
        assertFalse(tracker.shouldAutoMarkSenderRead(initial, true, true))
        assertFalse(tracker.shouldAutoMarkSenderRead(next, true, false))
        assertTrue(tracker.shouldAutoMarkSenderRead(next, true, true))
        assertFalse(tracker.shouldAutoMarkSenderRead(next, true, true))
        tracker.reset()
        assertTrue(tracker.shouldAutoMarkSenderRead(next, true, true))
    }

    @Test
    fun optionSelectionScopesPerMessageAndHandOffPreservesChosenOption() {
        val a = AgentInboxOption("a", "First")
        val b = AgentInboxOption("b", "Second", recommended = true)
        val item = notice("m", waiting = true).copy(options = listOf(a, b))
        val choice = AgentInboxOptionSelection()
        assertEquals(b, choice.activeOption(item))
        choice.select("a", "m")
        assertEquals(a, choice.activeOption(item))
        assertEquals(AgentInboxAnswer.Response(option = "a"), AgentInboxHandOffSubmission.resolve(item, choice.activeOption(item)).answer)
        assertNull(choice.activeOption(item.copy(status = AgentInboxStatus.DONE)))
        choice.sync("another")
        assertNull(choice.optionId)
        assertEquals(b, choice.activeOption(item))
        assertEquals(AgentInboxAnswer.Approve, AgentInboxHandOffSubmission.resolve(item, null).answer)
    }

    @Test
    fun autoArchiveSummaryVisibility() {
        val auto = notice("auto").copy(autoArchiveSummary = true, sessionArchived = true, notDone = "Follow up")
        val state = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(auto, notice("hide")))
        val remaining = state.senderThreads { InboxArchiveState.isVisibleInInbox(it, { _, _ -> true }) }.single()
        assertEquals("auto", remaining.latest.id)
        assertEquals("Follow up", remaining.latest.notDone)
    }

    @Test
    fun inboxAttachmentResolverPRDedupAndFactLinks() {
        val url = "https://github.com/acme/shop/pull/"
        val item = notice("report").copy(
            autoArchiveSummary = true, sessionArchived = true,
            finished = AgentInboxFinished(18, 540000.0, listOf(
                AgentInboxPullRequest("${url}218", "acme/shop", 218, "open"),
                AgentInboxPullRequest("${url}219", "acme/shop", 219, "merged"),
            )),
            link = AgentInboxLink("PR #218", "${url}218"),
            facts = listOf(
                AgentInboxFact("Pull request #218", "acme/shop"),
                AgentInboxFact("PR #219", "", url = "${url}219"),
                AgentInboxFact("Preview", "", url = "https://preview.example.com/login"),
                AgentInboxFact("Changed 3 files", "+24 -9"), AgentInboxFact("Build ready", ""),
            ),
        )
        val summary = SessionSummary(
            id = "s", agentId = "codex", projectPath = "/repo", status = SessionStatus.READY, archivedAt = 100.0,
            prs = listOf(SessionPullRequest("${url}218", "acme", "shop", 218, "merged")),
        )
        val rows = InboxAttachmentResolver.resolve(item, summary, true)
        val prs = rows.filterIsInstance<ResolvedInboxAttachmentItem.PullRequest>()
        assertEquals(listOf(218, 219), prs.map { it.pr.number })
        assertTrue(prs.all { it.pr.isMerged })
        assertEquals("preview.example.com", rows.filterIsInstance<ResolvedInboxAttachmentItem.Link>().single().subtitle)
        val facts = rows.filterIsInstance<ResolvedInboxAttachmentItem.Fact>()
        assertEquals(listOf("+24 -9", ""), facts.map { it.value })
        assertTrue(facts.all { it.opensSession })
        assertTrue(InboxArchiveState.isSessionArchived(summary, item))
        assertFalse(InboxArchiveState.isSessionArchived(summary.copy(archivedAt = null), item))
        assertTrue(InboxArchiveState.isSessionArchived(null, item))
    }

    @Test
    fun legacyUnarchiveFallbackBoundaries() {
        fun fallback(code: String, reason: String) = LegacyUnarchiveFallback.shouldFallback(HostRpcException(code, reason))
        assertTrue(fallback("restricted", "This session is archived"))
        assertTrue(fallback("invalid_params", "Unknown param: unarchive"))
        assertFalse(fallback("restricted", "This session's project is archived"))
        assertFalse(fallback("restricted", "此会话所属的项目已归档。"))
        assertFalse(fallback("offline", "Computer is offline"))
    }
}
