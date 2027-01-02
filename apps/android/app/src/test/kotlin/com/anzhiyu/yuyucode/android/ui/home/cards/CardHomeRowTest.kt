package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkVisibility
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.botWorkGroupKey
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate
import java.time.ZoneId

class CardHomeRowTest {
    @Test fun pendingWorkCountsOnlyOnceAlongsideRunningSiblings() {
        val host = HostModel(
            knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 1 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val state = host.state.value
            val session = SessionSummary(
                id = "s", agentId = "a", projectPath = "/p",
                status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1,
            )
            val task = TaskSummary(
                id = "t", projectPath = "/p", title = "Task", workflowId = "flow", workflowName = "Flow",
                status = TaskStatus.RUNNING, needsYou = true, running = true, createdAt = 0.0, updatedAt = 0.0,
            )
            fun row(node: HomeNode, waiting: Int) =
                CardHomeRow(node.stableListKey, "", "a", AppRoute.Bots, node, waiting = waiting)

            val pending = row(HomeNode(host, state, session = session), 1)
            val workflow = row(HomeNode(host, state, task = task), 1)
            val active = row(HomeNode(host, state, session = session.copy(
                id = "running", status = SessionStatus.RUNNING, permissionCount = 0,
            )), 0)
            assertTrue(pending.node.running && workflow.node.running)
            assertEquals(0, pending.running)
            assertEquals(0, workflow.running)
            val section = CardHomeSection("group", host, listOf(workflow), dispatched = listOf(pending, active))
            assertEquals(1, section.running)
            assertEquals(2, section.waiting)
        } finally {
            host.stop()
        }
    }

    @Test fun onlyElapsedDurationsGetAnAgoSuffix() {
        val locale = YuyuStrings.currentLocale
        val now = LocalDate.of(2026, 1, 15).atTime(14, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        fun ago(minutes: Int) = formatCardTime(now - minutes * 60_000.0, now)
        try {
            YuyuStrings.currentLocale = "zh"
            assertEquals("刚刚", ago(0))
            assertEquals("12 分钟前", ago(12))
            assertEquals("3 小时前", ago(180))
            assertEquals("昨天", ago(25 * 60))
            assertTrue(!ago(48 * 60).endsWith("前"))
            YuyuStrings.currentLocale = "en"
            assertEquals("12 min ago", ago(12))
            assertEquals("Yesterday", ago(25 * 60))
        } finally {
            YuyuStrings.currentLocale = locale
        }
    }

    @Test fun tailStatusPicksOnlyTheMostPressingHiddenState() {
        val locale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh"
            assertEquals(HomeTailStatus("2 个等你", urgent = true), homeTailStatus(waiting = 2, running = 5, fresh = 3))
            assertEquals(HomeTailStatus("5 个运行中", urgent = false), homeTailStatus(waiting = 0, running = 5, fresh = 3))
            assertEquals(HomeTailStatus("3 个有新结果", urgent = false), homeTailStatus(waiting = 0, running = 0, fresh = 3))
            assertNull(homeTailStatus(waiting = 0, running = 0, fresh = 0))
            YuyuStrings.currentLocale = "en"
            assertEquals(HomeTailStatus("1 needs you", urgent = true), homeTailStatus(waiting = 1, running = 4, fresh = 1))
            assertEquals(HomeTailStatus("4 running", urgent = false), homeTailStatus(waiting = 0, running = 4, fresh = 1))
            assertEquals(HomeTailStatus("1 new", urgent = false), homeTailStatus(waiting = 0, running = 0, fresh = 1))
            assertNull(homeTailStatus(waiting = 0, running = 0, fresh = 0))
        } finally {
            YuyuStrings.currentLocale = locale
        }
    }

    @Test fun botSectionUsesOpenChatTotalWithoutChangingHomeLimit() {
        val host = HostModel(
            knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 2 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val chats = (42..91).map { i ->
                BotChat(id = "o$i", sessionId = "s$i", title = "Chat $i", updatedAt = i.toDouble())
            }
            val paged = BotView(
                id = "b",
                name = "Paged",
                defaultChatId = "o91",
                chats = chats,
                chatPage = BotChatPage(
                    open = BotChatPage.Mark(total = 91, before = BotChatPage.Cursor(at = 42.0, id = "o42")),
                    archived = BotChatPage.Mark(total = 25, before = BotChatPage.Cursor(at = 6.0, id = "a6")),
                    removed = emptyList(),
                ),
            )
            val state = host.state.value.copy(bots = listOf(paged))
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, paged)), emptyList()).bots.single()
            assertEquals(91, section.count)
            assertEquals(50, section.rows.size)
            val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            assertEquals(5, list.plan.full.size)
            assertEquals(86, list.plan.fullStack?.more)
            assertEquals(91, list.totalRows)

            val legacy = paged.copy(chatPage = null)
            val legacyState = host.state.value.copy(bots = listOf(legacy))
            val legacySnapshot = HomeProjectsSnapshot.build(
                listOf(host to legacyState), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val legacySection = cardHomeRows(legacySnapshot, listOf(HomeBotItem(host, legacyState, legacy)), emptyList()).bots.single()
            assertEquals(50, legacySection.count)
        } finally {
            host.stop()
        }
    }

    @Test fun botWorkBatchUsesDesktopGroupKeyInCustomSessionOrder() {
        val host = HostModel(
            knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 3 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(id = "b1", name = "Worker")
            val groupKey = botWorkGroupKey(bot.id, "/p")
            val project = Project(
                path = "/p",
                name = "Project",
                sessionSort = SessionSort.CUSTOM,
                sessionOrder = listOf("s1", groupKey, "s2"),
            )
            val sessions = listOf(
                SessionSummary(id = "s1", agentId = "a", projectPath = "/p", status = SessionStatus.READY, updatedAt = 10.0),
                SessionSummary(id = "s2", agentId = "a", projectPath = "/p", status = SessionStatus.READY, updatedAt = 20.0),
                SessionSummary(
                    id = "w1", agentId = "a", projectPath = "/p", status = SessionStatus.READY, updatedAt = 30.0,
                    origin = SessionOrigin.BOT_WORK,
                    bot = BotSessionRef(bot.id, visibility = BotWorkVisibility.PROJECT),
                ),
                SessionSummary(
                    id = "w2", agentId = "a", projectPath = "/p", status = SessionStatus.READY, updatedAt = 40.0,
                    origin = SessionOrigin.BOT_WORK,
                    bot = BotSessionRef(bot.id, visibility = BotWorkVisibility.PROJECT),
                ),
            )
            val state = host.state.value.copy(projects = listOf(project), bots = listOf(bot), sessions = sessions)
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, bot)), emptyList()).projects.single()
            assertEquals(listOf("s1", groupKey, "s2"), section.rows.map { it.itemId })
            val planned = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())
            assertEquals(
                listOf("s1", groupKey, "s2"),
                planned.ordered.map { planned.byKey.getValue(it.id).itemId },
            )
            // A project counts one row per Bot work batch in its inline plan, not every session inside the batch.
            assertEquals(3, planned.totalRows)
            assertNull(planned.plan.fullStack)
            assertFalse(section.filtered)
        } finally {
            host.stop()
        }
    }
}
