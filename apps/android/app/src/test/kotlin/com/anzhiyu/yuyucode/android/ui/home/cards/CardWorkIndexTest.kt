package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSource
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkVisibility
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.OpenRequests
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StillRunning
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CardWorkIndexTest {
    private val host = HostModel(
        knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 1 }),
        channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
    )
    private val bot = BotView(id = "owner", name = "Owner")
    private val project = Project(path = "/p", name = "Project")

    @AfterEach fun tearDown() {
        host.stop()
    }

    private fun hostById(id: String): HostModel? = host.takeIf { it.id == id }

    private fun work(id: String) = SessionSummary(
        id = id, agentId = "a", projectPath = project.path, status = SessionStatus.RUNNING,
        origin = SessionOrigin.BOT_WORK, bot = BotSessionRef(bot.id, visibility = BotWorkVisibility.PROJECT),
    )

    private fun snapshot(
        sessions: List<SessionSummary>,
        bots: List<BotView> = listOf(bot),
        requests: List<BotRequest> = emptyList(),
    ): HomeProjectsSnapshot {
        val state = host.state.value.copy(
            projects = listOf(project), bots = bots, sessions = sessions, botRequests = requests,
        )
        return HomeProjectsSnapshot.build(
            listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
            showEmpty = true, flatOrder = emptyList(),
        )
    }

    @Test fun repliedSessionFollowsBackgroundWorkUntilItEnds() {
        val reply = work("reply").copy(
            origin = SessionOrigin.USER, bot = null, status = SessionStatus.READY,
            updatedAt = 1000.0, lastTurn = LastTurn(LastTurn.Reason.END_TURN, 1000.0),
        )
        fun row(still: StillRunning): CardHomeRow =
            cardHomeRows(snapshot(listOf(reply.copy(stillRunning = still))), emptyList(), emptyList())
                .projects.single().rows.single()

        val active = row(StillRunning(commands = 1, subagents = 1))
        assertTrue(active.node.waitsOnBackground)
        assertEquals(0, active.running)
        assertEquals(BackgroundWords.replied(2), active.subtitle(1000L))
        assertEquals(BackgroundWords.replied(1), row(StillRunning(commands = 1)).subtitle(1000L))
        val done = row(StillRunning())
        assertEquals(active.key, done.key)
        assertFalse(done.node.waitsOnBackground)
        assertTrue(done.subtitle(1000L).startsWith(YuyuStrings.t("Done")))
    }

    @Test fun waitingDispatchIsNotCountedAsRunningOnEitherPage() {
        val waiting = work("waiting").copy(permissionCount = 1)
        val snapshot = snapshot(listOf(waiting, work("running")))
        val project = snapshot.allFlatEditableItems.single()
        val state = project.hostState
        val bots = listOf(HomeBotItem(host, state, bot))
        val need = NeedItem(host, state, null, NeedItem.Kind.Session(waiting), null, 0.0)
        val entries = listOf(WaitingRequestEntry("ask", need, askedAt = 0.0))
        val home = cardHomeRows(snapshot, bots, entries).projects.single().rows.single()
        val questions = Questions(entries)
        val index = CardWorkIndex(
            CardHomeDispatch(snapshot, bots, questions), questions, mapOf(host.id to state), mapOf(project.id to project),
        )
        val batch = index.projectRows(project).single()
        val pending = batch.batch.single { it.node.parentId == waiting.id }
        assertTrue(pending.node.running)
        assertEquals(0, pending.running)
        assertFalse(RowFilter.Running.matches(pending.node, questions))
        assertTrue(RowFilter.Waiting.matches(pending.node, questions))
        val running = batch.batch.filter { RowFilter.Running.matches(it.node, questions) }
        assertEquals(listOf("running"), running.map { it.node.parentId })
        assertEquals(1, batch.waiting)
        assertEquals(1, batch.running)
        assertEquals(home.subtitle(0L), batch.subtitle(0L))
    }

    @Test fun hiddenProjectBatchKeepsItsRequestAndRunningTotals() = runBlocking {
        val waiting = work("first").copy(status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1)
        val visible = waiting.copy(id = "visible", origin = SessionOrigin.USER, bot = null)
        val idle = visible.copy(id = "idle", status = SessionStatus.READY, permissionCount = 0)
        val snapshot = snapshot(listOf(visible, idle, waiting, waiting.copy(id = "second"), work("running")))
        val state = snapshot.allFlatEditableItems.single().hostState
        val entries = RequestStore(this, hostById = ::hostById)
            .collectEntries(listOf(host), mapOf(host.id to state), emptyMap())
        val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, bot)), entries).projects.single()
        val first = section.rows.single { it.node.parentId == visible.id }
        val previous = mapOf(first.key to 0)
        val plan = section.plan(HomeListLimits(max = 5, short = 1), previous).plan
        val stack = checkNotNull(plan.shortStack)
        assertEquals(listOf(first.key), plan.short)
        assertEquals(5, section.count)
        assertEquals(3, section.waiting)
        assertEquals(2, stack.waiting)
        assertEquals(section.waiting, first.waiting + stack.waiting)
        assertEquals(1, stack.running)
        val limited = section.plan(HomeListLimits(max = 1, short = 1), previous).plan
        assertEquals(stack, limited.fullStack)

        val active = checkNotNull(section.activeOnly())
        assertEquals(2, active.rows.size)
        assertEquals(section.count, active.count)
        assertEquals(section.waiting, active.waiting)
    }

    @Test fun dispatchStacksCountDistinctRequestsAndLeaveForwardedApprovalsInChat() = runBlocking {
        val owner = bot.copy(
            mainSessionId = "main",
            chats = listOf(
                BotChat("main", sessionId = "main"), BotChat("other", sessionId = "other"), BotChat("idle"),
            ),
        )
        val pending = work("private").copy(
            bot = BotSessionRef(bot.id, visibility = BotWorkVisibility.BOT_PRIVATE),
            status = SessionStatus.AWAITING_PERMISSION, permissionCount = 2,
        )
        val forwarded = pending.copy(id = "forwarded", permissionCount = 1)
        val chat = forwarded.copy(
            id = "main", origin = SessionOrigin.BOT_MAIN, bot = BotSessionRef(bot.id, BotSessionRef.Role.MAIN),
        )
        val handoff = BotRequest(
            id = "job", botId = bot.id, sessionId = forwarded.id,
            source = BotRequestSource(kind = BotRequestSourceKind.Handoff), status = BotRequestStatus.WaitingUser,
            escalatedSessionId = chat.id, escalatedEntryId = "card",
        )
        val snapshot = snapshot(
            listOf(pending, forwarded, chat, chat.copy(id = "other")), listOf(owner), listOf(handoff),
        )
        val state = snapshot.allFlatEditableItems.single().hostState
        val asks = OpenRequests(listOf("one", "one", "two").map { id ->
            buildJsonObject {
                put("kind", "project_mcp")
                put("id", id)
            }
        })
        val entries = RequestStore(this, hostById = ::hostById).collectEntries(
            listOf(host), mapOf(host.id to state), emptyMap(),
            RequestStore.Snapshot(asksByKey = mapOf("${host.id}/${pending.id}" to asks)),
        )
        assertEquals(listOf("main", "other", "private", "private"), entries.mapNotNull { it.sessionId }.sorted())
        val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, owner)), entries).bots.single()
        assertEquals(0, section.dispatched.single { it.node.parentId == forwarded.id }.waiting)
        assertEquals(entries.size, section.waiting)
        val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
        val dispatchedWaiting = section.dispatched.sumOf { it.waiting }
        val dispatchedRunning = section.dispatched.sumOf { it.running }
        val shortStack = checkNotNull(list.plan.shortStack)
        assertEquals(null, list.plan.fullStack)
        assertEquals(2, dispatchedWaiting)
        assertEquals(0, dispatchedRunning)
        assertEquals(1, shortStack.waiting)
        assertEquals(3, shortStack.waiting + dispatchedWaiting)
        assertEquals(0, shortStack.running + dispatchedRunning)
    }

    @Test fun approvalInAssistantChatDoesNotMakeDispatchedWorkRun() = runBlocking {
        val assistant = BotView(id = "assistant", name = "Assistant", mainSessionId = "chat", needsYouCount = 1)
        val waiting = work("work").copy(
            status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
        )
        val chat = waiting.copy(
            id = "chat", origin = SessionOrigin.BOT_MAIN, bot = BotSessionRef(assistant.id, BotSessionRef.Role.MAIN),
        )
        val request = BotRequest(
            id = "job", botId = bot.id, sessionId = waiting.id,
            source = BotRequestSource(kind = BotRequestSourceKind.Handoff), status = BotRequestStatus.WaitingUser,
            escalatedSessionId = chat.id, escalatedEntryId = "card",
        )
        val agent = work("agent").copy(origin = SessionOrigin.SUBAGENT, bot = null, parentId = waiting.id)
        val store = RequestStore(this, hostById = ::hostById)
        for (child in listOf(null, agent)) {
            val snapshot = snapshot(listOfNotNull(chat, waiting, child), listOf(assistant, bot), listOf(request))
            val project = snapshot.allFlatEditableItems.single()
            val state = project.hostState
            val states = mapOf(host.id to state)
            val entries = store.collectEntries(listOf(host), states, emptyMap())
            assertEquals(listOf(chat.id), entries.map { it.sessionId })
            val bots = state.bots.map { HomeBotItem(host, state, it) }
            val home = cardHomeRows(snapshot, bots, entries)
            val questions = Questions(entries)
            val index = CardWorkIndex(
                CardHomeDispatch(snapshot, bots, questions), questions, states, mapOf(project.id to project),
            )
            val row = index.byProject.getValue(project.id).single()
            val running = if (child == null) 0 else 1
            assertEquals(1, home.bots.sumOf { it.waiting })
            assertEquals(0, home.bots.sumOf { it.running })
            assertEquals(0, home.projects.single().waiting)
            assertEquals(running, home.projects.single().running)
            assertEquals(bot.id, row.bot?.bot?.id)
            assertFalse(RowFilter.Waiting.matches(row.node, questions))
            assertEquals(running, row.running)
            assertEquals(child != null, RowFilter.Running.matches(row.node, questions))
        }
    }

    @Test fun projectWorkOwnsItsOrdinaryChildAfterTheParentFinishes() = runBlocking {
        val parent = work("parent").copy(status = SessionStatus.READY)
        val child = work("child").copy(origin = SessionOrigin.USER, bot = null, parentId = parent.id)
        val nonBlockingDecision = child.copy(permissionCount = 1, attention = SessionAttention.PERMISSION)
        val blocked = nonBlockingDecision.copy(status = SessionStatus.AWAITING_PERMISSION)
        val done = child.copy(status = SessionStatus.READY)
        val store = RequestStore(this, hostById = ::hostById)
        for (session in listOf(child, nonBlockingDecision, blocked, done)) {
            val waiting = session.permissionCount
            val running = if (session.status == SessionStatus.RUNNING) 1 else 0
            val snapshot = snapshot(listOf(parent, session))
            val project = snapshot.allFlatEditableItems.single()
            val state = project.hostState
            val states = mapOf(host.id to state)
            val entries = store.collectEntries(listOf(host), states, emptyMap())
            assertEquals(waiting, entries.size)
            val bots = listOf(HomeBotItem(host, state, bot))
            val section = cardHomeRows(snapshot, bots, entries).projects.single()
            val row = section.rows.single()
            assertEquals(parent.id, row.node.parentId)
            assertEquals(child.id, row.node.children.single().sessionId)
            assertEquals(1, section.count)
            assertEquals(waiting, section.waiting)
            assertEquals(running, section.running)
            val questions = Questions(entries)
            val index = CardWorkIndex(
                CardHomeDispatch(snapshot, bots, questions), questions, states, mapOf(project.id to project), project.id,
            )
            assertEquals(1, index.homeSessionCount(project))
            val work = index.projectRows(project).single()
            assertEquals(waiting, work.waiting)
            assertEquals(running, work.running)
            assertEquals(entries, questions.forNode(work.node))
            assertEquals(waiting > 0, RowFilter.Waiting.matches(work.node, questions))
            assertEquals(running > 0, RowFilter.Running.matches(work.node, questions))
            assertEquals(row.subtitle(0L), work.subtitle(0L))
            if (waiting > 0) assertEquals(YuyuStrings.t("1 sub-session needs you"), row.subtitle(0L))
        }
    }

    @Test fun workCombinesParentAndChildRequestsWithoutHidingARunningSibling() = runBlocking {
        val parent = work("parent").copy(permissionCount = 1)
        val child = work("child").copy(origin = SessionOrigin.USER, bot = null, parentId = parent.id)
        val asking = child.copy(id = "asking", status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1)
        val snapshot = snapshot(listOf(parent, child, asking))
        val state = snapshot.allFlatEditableItems.single().hostState
        val entries = RequestStore(this, hostById = ::hostById)
            .collectEntries(listOf(host), mapOf(host.id to state), emptyMap())
        val bots = listOf(HomeBotItem(host, state, bot))
        val section = cardHomeRows(snapshot, bots, entries).projects.single()
        val node = section.rows.single().node
        val questions = Questions(entries)
        assertEquals(setOf(parent.id, asking.id), questions.forNode(node).map { it.sessionId }.toSet())
        assertEquals(2, section.waiting)
        assertEquals(1, section.running)
        assertTrue(RowFilter.Waiting.matches(node, questions))
        assertTrue(RowFilter.Running.matches(node, questions))
    }

    @Test fun onlyIndependentlyRunningChildrenContributeWhenAnApprovalIsHidden() {
        val parent = work("parent").copy(status = SessionStatus.READY)
        val blocked = work("blocked").copy(
            origin = SessionOrigin.USER, bot = null, parentId = parent.id,
            status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1,
        )
        val active = blocked.copy(id = "active", status = SessionStatus.RUNNING, permissionCount = 0)
        for (sibling in listOf(null, active)) {
            val snapshot = snapshot(listOfNotNull(parent, blocked, sibling))
            val state = snapshot.allFlatEditableItems.single().hostState
            val bots = listOf(HomeBotItem(host, state, bot))
            val section = cardHomeRows(snapshot, bots, emptyList()).projects.single()
            val row = section.rows.single()
            assertEquals(0, section.waiting)
            assertEquals(if (sibling == null) 0 else 1, section.running)
            assertEquals(sibling != null, RowFilter.Running.matches(row.node, Questions(emptyList())))
            if (sibling != null) {
                assertEquals(YuyuStrings.tf("^[%lld sub-session](inflect: true) running", 1), row.subtitle(0L))
            }
        }
    }

    @Test fun dispatchCountsOnlyAnIndependentlyRunningAgent() {
        val parent = work("parent").copy(permissionCount = 1)
        val agent = work("agent").copy(origin = SessionOrigin.SUBAGENT, bot = null, parentId = parent.id)
        for (asking in listOf(true, false)) {
            val snapshot = snapshot(listOf(parent, agent.copy(permissionCount = if (asking) 1 else 0)))
            val state = snapshot.allFlatEditableItems.single().hostState
            val need = NeedItem(host, state, null, NeedItem.Kind.Session(parent), null, 0.0)
            val entries = listOf(WaitingRequestEntry("ask", need, askedAt = 0.0))
            val bots = listOf(HomeBotItem(host, state, bot))
            val home = cardHomeRows(snapshot, bots, entries).projects.single()
            assertEquals(1, home.waiting)
            assertEquals(if (asking) 0 else 1, home.running)
            assertEquals(!asking, RowFilter.Running.matches(home.rows.single().node, Questions(entries)))
        }
    }

    @Test fun runningChildStillMatchesWhileItsParentNeedsApproval() {
        val parent = work("parent").copy(
            origin = SessionOrigin.USER, bot = null, status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1,
        )
        val child = parent.copy(id = "child", parentId = parent.id, status = SessionStatus.RUNNING, permissionCount = 0)
        val snapshot = snapshot(listOf(parent, child))
        val project = snapshot.allFlatEditableItems.single()
        val node = project.nodes.single()
        val need = NeedItem(host, project.hostState, node, NeedItem.Kind.Session(parent), null, 0.0)
        val entries = listOf(WaitingRequestEntry("ask", need, askedAt = 0.0))
        val home = cardHomeRows(snapshot, emptyList(), entries).projects.single()
        assertTrue(RowFilter.Running.matches(node, Questions(entries)))
        assertEquals(1, home.waiting)
        assertEquals(1, home.running)
    }

    @Test fun searchKeepsTheHomeTotalWhenPrivateWorkIsActiveInTheProject() {
        val regular = work("regular").copy(origin = SessionOrigin.USER, bot = null)
        val extra = work("private").copy(bot = BotSessionRef(bot.id, visibility = BotWorkVisibility.BOT_PRIVATE))
        val parent = extra.copy(id = "finished", status = SessionStatus.READY)
        val child = regular.copy(id = "child", parentId = parent.id)
        val snapshot = snapshot(listOf(regular, work("first"), work("second"), extra, parent, child))
        val project = snapshot.allFlatEditableItems.single()
        val state = project.hostState
        val bots = listOf(HomeBotItem(host, state, bot))
        val rows = cardHomeRows(snapshot, bots, emptyList())
        val home = rows.projects.single()
        val questions = Questions(emptyList())
        val index = CardWorkIndex(
            CardHomeDispatch(snapshot, bots, questions), questions, mapOf(host.id to state), mapOf(project.id to project),
            activeProjectId = project.id,
        )
        assertTrue(index.byProject.getValue(project.id).any { it.node.parentId == extra.id })
        assertTrue(index.byProject.getValue(project.id).any { it.node.parentId == parent.id && it.running == 1 })
        assertEquals(2, rows.bots.single().running)
        assertEquals(3, home.count)
        assertEquals(home.count, index.homeSessionCount(project))
    }
}
