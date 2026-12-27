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
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StillRunning
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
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
        val store = RequestStore(this)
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
        val snapshot = snapshot(listOf(regular, work("first"), work("second"), extra))
        val project = snapshot.allFlatEditableItems.single()
        val state = project.hostState
        val bots = listOf(HomeBotItem(host, state, bot))
        val home = cardHomeRows(snapshot, bots, emptyList()).projects.single()
        val questions = Questions(emptyList())
        val index = CardWorkIndex(
            CardHomeDispatch(snapshot, bots, questions), questions, mapOf(host.id to state), mapOf(project.id to project),
            activeProjectId = project.id,
        )
        assertTrue(index.byProject.getValue(project.id).any { it.node.parentId == extra.id })
        assertEquals(3, home.count)
        assertEquals(home.count, index.homeSessionCount(project))
    }
}
