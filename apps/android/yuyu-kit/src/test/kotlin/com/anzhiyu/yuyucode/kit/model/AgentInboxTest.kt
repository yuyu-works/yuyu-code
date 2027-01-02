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
        assertEquals("m", item.id)
        assertEquals("s", item.sessionId)
        assertEquals("t", item.taskId)
        assertEquals(AgentInboxKind.DEFAULT_CHOSEN, item.kind)
        assertEquals(AgentInboxTone.INFO, agentInboxToneOf(item.kind))
        assertEquals(AgentInboxRenderKind.PICK, item.renderKind)
        assertEquals(AgentInboxStatus.OPEN, item.status)
        assertTrue(item.unread)
        assertEquals("b", item.recommendedOption?.id)
        assertTrue(item.hasVisualPreviews)
        val options = requireNotNull(item.options)
        assertEquals(listOf("image", "artifact", "html"), options.map { it.preview?.kind })
        assertEquals("source", options[0].preview?.preferredImageBlob)
        assertEquals("art", options[1].preview?.artifactId)
        assertEquals(2, options[1].preview?.artifactVersion)
        assertEquals("b", options[1].preview?.frame)
        assertEquals(listOf("Higher contrast"), options[1].pros)
        assertEquals(listOf("Heavier"), options[1].cons)
        assertEquals("preview", options[2].preview?.preferredImageBlob)
        assertEquals(true, item.facts?.single()?.mono)
        assertEquals("Store", item.link?.label)
        assertEquals(listOf("OK", "Later"), item.suggestions)
        assertEquals(2, item.artifacts?.first()?.version)
        assertEquals(item, ModelJson.decodeFromString<AgentInboxItem>(ModelJson.encodeToString(item)))
    }

    @Test
    fun olderPreviewsKeepBlobReferencesAndPreferRenderedPng() {
        val preview = ModelJson.decodeFromString<AgentInboxOptionPreview>(
            """{"blobId":"image","mime":"image/jpeg","version":2,"pngBlob":"png","html":"<p>Hello</p>"}""",
        )
        assertEquals("png", preview.preferredImageBlob)
        assertEquals("image", preview.copy(pngBlob = "").preferredImageBlob)
        assertEquals("image/jpeg", preview.mimeType)
        assertEquals(2, preview.artifactVersion)
        assertEquals("<p>Hello</p>", preview.html)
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
        assertEquals(refused, AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, ""))
        assertEquals(refused, AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, " \n"))
        val approved = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, " ")
        assertEquals(AgentInboxAnswer.Approve, approved.answer)
        assertEquals("Approved", approved.label)
        assertFalse(approved.consumesNote)
        assertEquals(approved, AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, ""))
        val reply = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, " Send me ")
        assertEquals(AgentInboxAnswer.Response(text = "Send me"), reply.answer)
        assertTrue(reply.consumesNote)
        assertNull(reply.label)
    }

    @Test
    fun approvalRPCSubmitsExactWirePayloadForDeclineWithNoteVsApproveAndSend() = runTest {
        val channel = FixtureChannel().respondJson(
            "agentInbox.answer",
            """{"item":{"id":"m","sessionId":"s","kind":"report","renderKind":"approval","title":"Review",
                "status":"done","done":{"answer":"decline","at":200,"label":"Declined"}}}""",
        )
        val client = HostClient(channel)
        val decline = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.DECLINE, " Review ")
        val declined = client.agentInboxAnswer("m", decline.answer, decline.label)
        assertEquals(AgentInboxAnswer.Decline, declined.done?.answer)
        assertEquals("Declined", declined.done?.label)
        assertEquals(ModelJson.parseToJsonElement("""{"id":"m","answer":"decline","label":"Declined"}"""), channel.recorded.first().params)
        channel.respondJson("agentInbox.answer", """{"item":$details}""")
        val approve = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, "")
        client.agentInboxAnswer("m", approve.answer, approve.label)
        assertEquals(ModelJson.parseToJsonElement("""{"id":"m","answer":"approve","label":"Approved"}"""), channel.lastRequest!!.params)
        val reply = AgentInboxApprovalSubmission.resolve(AgentInboxApprovalAction.PRIMARY, " Review ")
        client.agentInboxAnswer("m", reply.answer, reply.label)
        assertEquals(ModelJson.parseToJsonElement("""{"id":"m","answer":{"text":"Review"}}"""), channel.lastRequest!!.params)
    }

    @Test
    fun groupsBySenderAcrossComputersNewestFirstWithEarlierHistory() {
        val first = applyAgentInboxList(AgentInboxStoreState(), "a", listOf(
            notice("old", 10.0).copy(routineId = "night"),
            notice("latest", 20.0).copy(routineId = "night", kind = AgentInboxKind.FAILED),
            notice("task", 15.0, waiting = true).copy(taskId = "check"),
            notice("session", 5.0),
        ), emptyList())
        val second = applyAgentInboxList(first, "b", listOf(notice("old", 30.0).copy(routineId = "night")), emptyList())
        val threads = second.senderThreads()
        assertEquals(listOf("b", "a", "a", "a"), threads.map { it.hostId })
        assertEquals(listOf("old", "latest", "task", "session"), threads.map { it.latest.id })
        assertEquals("old", threads[1].earlier.single().id)
        assertTrue(threads[1].isUnreadFailure)
        assertTrue(threads[2].hasWaitingHandOff)
        assertFalse(threads[2].hasUnread)
        assertTrue(threads.all { it.supportsSenderActions })
        assertEquals(4, threads.map { it.id }.distinct().size)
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
        val done = requireNotNull(archived.done)
        val byOutcome = archived.copy(id = "outcome", done = done.copy(label = null, outcome = " Archived "))
        for (reason in listOf("Handled in session", "Superseded", "Resolved", "Retried", "Cancelled")) {
            val keep = archived.copy(id = "keep", done = done.copy(label = reason))
            assertFalse(keep.isArchivedInInbox)
            val mixed = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(archived, byOutcome, keep))
            assertEquals("keep", mixed.senderThreads().single().allItems.single().id)
            assertEquals(InboxTabDot.UNREAD, mixed.tabDot())
        }
        val state = applyAgentInboxList(AgentInboxStoreState(), "h", listOf(
            archived, byOutcome, notice("in-task").copy(taskId = "t"), notice("via-step").copy(sessionId = "step"),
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
        val read = next.copy(latest = next.latest.copy(unread = false))
        assertFalse(tracker.shouldAutoMarkSenderRead(read, true, true))
        assertTrue(tracker.shouldAutoMarkSenderRead(next, true, true))
        tracker.didMarkUnread(next.scopedSender, next.latest.id)
        assertTrue(tracker.shouldAutoMarkSenderRead(next.copy(hostId = "other"), true, true))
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
        val plain = item.copy(id = "plain", options = null)
        assertNull(choice.activeOption(plain))
        assertEquals(AgentInboxHandOffSubmission(AgentInboxAnswer.Approve, "Done"), AgentInboxHandOffSubmission.resolve(plain, a))
        val c = AgentInboxOption("c", "Third", recommended = true)
        assertEquals(c, choice.activeOption(item.copy(id = "another", options = listOf(a, c))))
        assertNull(choice.activeOption(item.copy(status = AgentInboxStatus.DONE)))
        choice.sync("another")
        assertEquals("another", choice.itemId)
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
        val link = rows.filterIsInstance<ResolvedInboxAttachmentItem.Link>().single()
        assertEquals("Preview", link.title)
        assertEquals("preview.example.com", link.subtitle)
        assertEquals("https://preview.example.com/login", link.url)
        val facts = rows.filterIsInstance<ResolvedInboxAttachmentItem.Fact>()
        assertEquals(listOf("Changed 3 files", "Build ready"), facts.map { it.label })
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

    @Test
    fun multiHostReducerAppliesListsEventsMarkAllReadAndDeferredOrdering() {
        val first = notice("m1", 100.0)
        val deferred = notice("m2", 300.0).copy(laterAt = 900.0)
        val other = notice("m3", 200.0).copy(unread = false)
        val closed = notice("m4", 50.0).copy(status = AgentInboxStatus.DONE, unread = false)
        var state = applyAgentInboxList(AgentInboxStoreState(), "h1", listOf(first, deferred, closed))
        state = applyAgentInboxList(state, "h2", listOf(other))
        assertEquals(2, countUnreadOpenAgentInboxMessages(state))
        fun open(now: Long) = selectOpenAgentInboxItems(state, now).map { it.item.id }
        assertEquals(listOf("m3", "m1", "m2"), open(500))
        assertEquals(listOf("m2", "m3", "m1"), open(1_000))
        state = applyAgentInboxEvent(state, "h1", AgentInboxChangedPayload(allRead = true))
        assertEquals(0, countUnreadOpenAgentInboxMessages(state))
        state = applyAgentInboxEvent(state, "h2", AgentInboxChangedPayload(removedId = "m3"))
        assertEquals(listOf("m1", "m2"), open(500))
        assertTrue(removeAgentInboxHost(state, "h1").byKey.isEmpty())
    }

    @Test
    fun ordersBlockingItemsWithDeferredAtEndAndSortsRunningNow() {
        val items = listOf("old" to 100L, "newest" to 300L, "mid" to 200L)
        val sorted = orderBlockingDecisionItems(
            items, mapOf("newest" to 500L, "old" to 400L), keyOf = { it.first }, askedAtOf = { it.second },
        )
        assertEquals(listOf("mid", "old", "newest"), sorted.map { it.first })
        val runs = listOf("r1" to 500L, "w1" to 100L, "r2" to 800L, "w2" to 300L)
        val ordered = InboxOrdering.sortRunningNow(runs, { it.first.startsWith('w') }, { it.second }, { it.first })
        assertEquals(listOf("w2", "w1", "r2", "r1"), ordered.map { it.first })
    }

    @Test
    fun bucketsDoneItemsByCalendarDay() {
        val day = 86_400_000L
        val list = listOf(
            "older" to day, "t2" to day * 4 + 10L, "y1" to day * 3, "t1" to day * 4 + 20L,
            "oldest" to 0L, "t3" to day * 4 + 10L,
        )
        val sections = InboxOrdering.groupDoneByDay(list, { it.second }, { it.first }, day * 4 + 30L, java.time.ZoneOffset.UTC)
        assertEquals(
            listOf(
                InboxDoneDayBucket.Today,
                InboxDoneDayBucket.Yesterday,
                InboxDoneDayBucket.Day(java.time.LocalDate.ofEpochDay(1)),
                InboxDoneDayBucket.Day(java.time.LocalDate.ofEpochDay(0)),
            ),
            sections.map { it.bucket },
        )
        assertEquals(listOf("t1", "t3", "t2", "y1", "older", "oldest"), sections.flatMap { it.items }.map { it.first })
    }

    private class CountingStepsList(
        private val delegate: List<TaskStepSummary>,
    ) : List<TaskStepSummary> by delegate {
        var iterations = 0
            private set

        override fun iterator(): Iterator<TaskStepSummary> {
            iterations += 1
            return delegate.iterator()
        }
    }

    @Test
    fun taskArchiveIndexMatchesLinearScanOnLargeDatasetAndIteratesEachTaskStepsOnce() {
        val hosts = listOf("host-a", "host-b", "host-c")
        val counters = mutableListOf<CountingStepsList>()
        val indexedTasksByHost = linkedMapOf<String, List<TaskSummary>>()
        val oracleTasksByHost = linkedMapOf<String, List<TaskSummary>>()

        for ((hostIdx, hostId) in hosts.withIndex()) {
            val remoteHost = hosts[(hostIdx + 1) % hosts.size]
            val altRemoteHost = hosts[(hostIdx + 2) % hosts.size]
            val countedList = mutableListOf<TaskSummary>()
            val plainList = mutableListOf<TaskSummary>()
            for (t in 0 until 200) {
                val archived = t % 3 == 0
                val steps = (0 until 8).map { s ->
                    val targetHost = if (s % 2 == 0) remoteHost else altRemoteHost
                    val rounds = (1..3).map { r ->
                        StepRoundSessionRef(
                            roundId = "r$r",
                            n = r,
                            sessionId = "s-$hostIdx-$t-$s-r$r",
                            hostId = if (r == 1) null else targetHost,
                        )
                    }
                    TaskStepSummary(
                        id = "step-$s",
                        name = "Step $s",
                        state = StepState.DONE,
                        hostId = targetHost,
                        sessionId = "s-$hostIdx-$t-$s-r3",
                        roundSessions = rounds,
                    )
                }
                val withShared = if (hostIdx == 0 && t == 0) {
                    // Archived task on host-a shares session "shared-collision" with an unarchived task on host-c.
                    steps + TaskStepSummary(
                        id = "shared",
                        name = "Shared",
                        state = StepState.DONE,
                        hostId = "host-b",
                        sessionId = "shared-collision",
                    )
                } else if (hostIdx == 2 && t == 1) {
                    steps + TaskStepSummary(
                        id = "shared",
                        name = "Shared",
                        state = StepState.DONE,
                        hostId = "host-b",
                        sessionId = "shared-collision",
                    )
                } else {
                    steps
                }
                val counted = CountingStepsList(withShared)
                counters.add(counted)
                val baseTask = TaskSummary(
                    id = "task-$hostIdx-$t",
                    projectPath = "/work/p",
                    title = "Task $t",
                    workflowId = "wf",
                    workflowName = "Ship",
                    status = TaskStatus.DONE,
                    steps = counted,
                    archivedAt = if (archived) 1_000.0 + t else null,
                )
                countedList.add(baseTask)
                plainList.add(baseTask.copy(steps = withShared))
            }
            indexedTasksByHost[hostId] = countedList
            oracleTasksByHost[hostId] = plainList
        }

        val index = InboxTaskArchiveIndex.build(indexedTasksByHost)

        // Exercise 1,000 queries spanning direct steps, earlier rounds, collisions, explicit IDs, and unrelated sessions.
        for (i in 0 until 1_000) {
            val queryHost = hosts[i % hosts.size]
            val (sessionId, explicitTaskId) = when (i % 10) {
                0 -> "s-${(i + 1) % 3}-${(i / 3) % 200}-${i % 8}-r3" to null
                1 -> "s-${(i + 2) % 3}-${(i / 5) % 200}-${i % 8}-r1" to null
                2 -> "s-${(i + 1) % 3}-${(i / 7) % 200}-${i % 8}-r2" to "task-${(i + 1) % 3}-${(i / 7) % 200}"
                3 -> "s-${(i + 1) % 3}-${(i / 7) % 200}-${i % 8}-r2" to "task-other-999"
                4 -> "local-s-$i" to "task-${i % 3}-${(i / 3) % 200}"
                5 -> "shared-collision" to null
                6 -> "shared-collision" to "task-0-0"
                7 -> "shared-collision" to "task-2-1"
                8 -> "shared-collision" to "task-missing"
                else -> "unrelated-$i" to null
            }
            val expectedRef = InboxArchiveState.resolveTaskRef(oracleTasksByHost, queryHost, sessionId, explicitTaskId)
            val actualRef = index.resolveTaskRef(queryHost, sessionId, explicitTaskId)
            assertEquals(expectedRef, actualRef, "Mismatch at query $i ($queryHost, $sessionId, $explicitTaskId)")
            if (expectedRef != null) {
                val expectedArchived = oracleTasksByHost[expectedRef.hostId]?.any {
                    it.id == expectedRef.taskId && it.archivedAt != null
                } == true
                assertEquals(expectedArchived, index.isTaskArchived(expectedRef.hostId, expectedRef.taskId))
            }
        }

        // Unarchived collision task wins when explicitTaskId is absent, while explicit archived task ID resolves to it.
        assertEquals(InboxTaskRef("host-c", "task-2-1"), index.resolveTaskRef("host-b", "shared-collision", null))
        assertEquals(InboxTaskRef("host-a", "task-0-0"), index.resolveTaskRef("host-b", "shared-collision", "task-0-0"))
        assertTrue(index.isTaskArchived("host-a", "task-0-0"))
        assertFalse(index.isTaskArchived("host-c", "task-2-1"))

        assertEquals(600, counters.size)
        for ((idx, counter) in counters.withIndex()) {
            assertEquals(1, counter.iterations, "Task #$idx steps should be iterated exactly once")
        }
    }
}
