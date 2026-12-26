package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkVisibility
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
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

    private fun snapshot(sessions: List<SessionSummary>): HomeProjectsSnapshot {
        val state = host.state.value.copy(projects = listOf(project), bots = listOf(bot), sessions = sessions)
        return HomeProjectsSnapshot.build(
            listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
            showEmpty = true, flatOrder = emptyList(),
        )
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
        assertEquals(1, batch.waiting)
        assertEquals(1, batch.running)
        assertEquals(home.subtitle(0L), batch.subtitle(0L))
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
