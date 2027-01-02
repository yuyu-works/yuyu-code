package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotChatsResult
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.HomeListItem
import com.anzhiyu.yuyucode.kit.model.HomeListKind
import com.anzhiyu.yuyucode.kit.model.HomeListState
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.chatCursor
import com.anzhiyu.yuyucode.kit.model.homeListPlan
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CardHomeMoreTest {
    @Test fun tailFitDropsStatusThenAllWordThenWrapsWithoutTruncatingPrimary() {
        // Plenty of room (52+110+90+8+36+24+44 = 364 <= 380) -> show status and All word on one row.
        assertEquals(
            HomeMoreTailFit(showStatus = true, showAllWord = true, wrapSecondRow = false),
            resolveHomeMoreTailFit(
                availablePx = 380, leftLeadPx = 52, primaryPx = 110, statusPx = 90,
                allWordPx = 36, allChevronPx = 24, shortenPx = 44, gapPx = 8,
            ),
        )
        // Slightly narrower -> drop status first, keep All word.
        assertEquals(
            HomeMoreTailFit(showStatus = false, showAllWord = true, wrapSecondRow = false),
            resolveHomeMoreTailFit(
                availablePx = 290, leftLeadPx = 52, primaryPx = 110, statusPx = 90,
                allWordPx = 36, allChevronPx = 24, shortenPx = 44, gapPx = 8,
            ),
        )
        // Tighter -> drop All word, keep chevron and shorten button.
        assertEquals(
            HomeMoreTailFit(showStatus = false, showAllWord = false, wrapSecondRow = false),
            resolveHomeMoreTailFit(
                availablePx = 245, leftLeadPx = 52, primaryPx = 110, statusPx = 90,
                allWordPx = 36, allChevronPx = 24, shortenPx = 44, gapPx = 8,
            ),
        )
        // Extreme max font scale -> wrap trailing actions to a second row so primary never truncates.
        assertEquals(
            HomeMoreTailFit(showStatus = false, showAllWord = true, wrapSecondRow = true),
            resolveHomeMoreTailFit(
                availablePx = 220, leftLeadPx = 52, primaryPx = 180, statusPx = 90,
                allWordPx = 60, allChevronPx = 24, shortenPx = 44, gapPx = 8,
            ),
        )
    }

    @Test fun visibleRowKeysCoversNormalShortenedAndShowAllStates() {
        val host = HostModel(
            knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 7 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val chats = (1..12).map { i ->
                BotChat(id = "c$i", sessionId = "s$i", title = "Chat $i", updatedAt = (20 - i).toDouble())
            }
            val bot = BotView(id = "b1", name = "Helper", defaultChatId = "c1", chats = chats)
            val state = host.state.value.copy(bots = listOf(bot))
            val snapshot = HomeProjectsSnapshot.build(
                listOf(host to state), false, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
                showEmpty = true, flatOrder = emptyList(),
            )
            val section = cardHomeRows(snapshot, listOf(HomeBotItem(host, state, bot)), emptyList()).bots.single()
            val list = section.plan(HomeListLimits(max = 5, short = 1), emptyMap())

            // Normal: first 5 rows.
            assertEquals(5, list.visibleRowKeys(section.key, emptyMap(), emptyMap()).size)
            assertEquals(7, list.plan.fullStack?.more)

            // Shortened: first 1 row.
            val shortFolds = mapOf("card-short:${section.key}" to true)
            assertEquals(1, list.visibleRowKeys(section.key, shortFolds, emptyMap()).size)
            assertEquals(11, list.plan.shortStack?.more)

            // Show all directly from shortened overrides short without mutating folds.
            val expandedAll = mapOf(section.key to true)
            assertEquals(12, list.visibleRowKeys(section.key, shortFolds, expandedAll).size)

            // Collapsing back to normal (clearing showAll and short) returns to 5 rows.
            assertEquals(5, list.visibleRowKeys(section.key, emptyMap(), emptyMap()).size)
        } finally {
            host.stop()
        }
    }

    @Test fun botPagingControllerHandlesOnlineFailureDisconnectOfflineAndCancel() = runTest {
        val locale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 8 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        val bot = BotView(
            id = "b1", name = "Paged", defaultChatId = "c1",
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 80, before = BotChatPage.Cursor(at = 10.0, id = "c10")),
                archived = BotChatPage.Mark(total = 0, before = null),
                removed = emptyList(),
            ),
        )
        try {
            val toasts = mutableListOf<String>()
            var online = false
            val gate = CompletableDeferred<Unit>()
            var mode = "ok"
            var calls = 0
            val controller = HomeBotPagingController(
                scope = CoroutineScope(coroutineContext),
                loadPages = { _, _, _, _ ->
                    calls++
                    when (mode) {
                        "ok" -> gate.await()
                        "fail" -> throw IllegalStateException("Host busy")
                        "drop" -> throw CancellationException("Disconnected mid-load")
                    }
                },
                isHostOnline = { online },
                onToast = { toasts.add(it) },
            )

            // Offline host immediately shows offline notice without starting a load.
            controller.loadRemaining("card-bot:h/b1", host, bot, 0L)
            runCurrent()
            assertEquals(0, calls)
            assertFalse(controller.isLoading("card-bot:h/b1"))
            assertEquals(listOf(YuyuStrings.t("This computer is offline.")), toasts)

            // Online host tracks loading while in flight and deduplicates repeated taps.
            toasts.clear()
            online = true
            controller.loadRemaining("card-bot:h/b1", host, bot, 1L)
            controller.loadRemaining("card-bot:h/b1", host, bot, 1L)
            runCurrent()
            assertEquals(1, calls)
            assertTrue(controller.isLoading("card-bot:h/b1"))
            gate.complete(Unit)
            runCurrent()
            assertFalse(controller.isLoading("card-bot:h/b1"))
            assertTrue(toasts.isEmpty())

            // Mid-load failure surfaces the failure reason and clears loading so the user can retry.
            mode = "fail"
            controller.loadRemaining("card-bot:h/b1", host, bot, 1L)
            runCurrent()
            assertFalse(controller.isLoading("card-bot:h/b1"))
            assertEquals(listOf("Host busy"), toasts)

            // Mid-load disconnect surfaces offline notice and clears loading.
            toasts.clear()
            mode = "drop"
            controller.loadRemaining("card-bot:h/b1", host, bot, 1L)
            runCurrent()
            assertFalse(controller.isLoading("card-bot:h/b1"))
            assertEquals(listOf(YuyuStrings.t("This computer is offline.")), toasts)
        } finally {
            YuyuStrings.currentLocale = locale
            host.stop()
        }
    }

    @Test fun botPagingLoadsRemainingPagesAndKeepsLoadedRowsOnFailure() = runTest {
        fun chat(i: Int) = BotChat(
            id = "o$i", kind = BotChatKind.USER, sessionId = "s$i", title = "Chat $i",
            createdAt = i.toDouble(), updatedAt = i.toDouble(),
        )
        val initial = BotView(
            id = "b1", name = "Pager", defaultChatId = "o10", mainSessionId = "s10",
            chats = (6..10).map(::chat),
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 10, before = BotChatPage.Cursor(at = 6.0, id = "o6")),
                archived = BotChatPage.Mark(total = 0, before = null),
                removed = emptyList(),
            ),
            createdAt = 1.0, updatedAt = 10.0,
        )
        var pageCall = 0
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initial))) }
            .handle("bots.chats") {
                pageCall++
                if (pageCall == 1) {
                    YuyuJson.encodeToJsonElement(
                        BotChatsResult(
                            chats = listOf(chat(5), chat(4), chat(3)),
                            before = BotChatPage.Cursor(at = 3.0, id = "o3"),
                        ),
                    )
                } else if (pageCall == 2) {
                    throw IllegalStateException("Network timeout")
                } else {
                    YuyuJson.encodeToJsonElement(
                        BotChatsResult(chats = listOf(chat(2), chat(1)), before = null),
                    )
                }
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 10 }),
            channel = channel, deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        val toasts = mutableListOf<String>()
        val controller = HomeBotPagingController(
            scope = CoroutineScope(coroutineContext),
            onToast = { toasts.add(it) },
        )
        try {
            runCurrent()
            val liveBot = requireNotNull(host.state.value.bot("b1"))
            val epoch = host.state.value.connectionEpoch

            // First attempt loads page 1 (3 chats) and fails on page 2: loaded chats stay, error toasted.
            controller.loadRemaining("card-bot:${host.id}/b1", host, liveBot, epoch)
            runCurrent()
            val afterPartial = requireNotNull(host.state.value.bot("b1"))
            assertEquals(8, afterPartial.allChats.size)
            assertEquals("o3", afterPartial.chatCursor(archived = false)?.id)
            assertEquals(listOf("Network timeout"), toasts)
            assertFalse(controller.isLoading("card-bot:${host.id}/b1"))

            // Retrying resumes from o3 and finishes loading all 10 chats.
            toasts.clear()
            controller.loadRemaining("card-bot:${host.id}/b1", host, afterPartial, epoch)
            runCurrent()
            val afterComplete = requireNotNull(host.state.value.bot("b1"))
            assertEquals(10, afterComplete.allChats.size)
            assertNull(afterComplete.chatCursor(archived = false))
            assertTrue(toasts.isEmpty())
        } finally {
            controller.cancelAll()
            host.stop()
        }
    }

    @Test fun batchRowsPutWaitingThenRunningFirstAndSliceInitialFiveWithShowAllToggle() {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 11 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val state = host.state.value
            fun row(id: String, updatedAt: Double, running: Int = 0, waiting: Int = 0): CardHomeRow {
                val status = if (running > 0) SessionStatus.RUNNING else SessionStatus.READY
                val session = SessionSummary(id = id, agentId = "claude", projectPath = "/p", status = status, updatedAt = updatedAt)
                val node = HomeNode(host, state, session = session)
                return CardHomeRow(
                    key = node.stableListKey, title = id, agent = "claude", route = AppRoute.Bots,
                    node = node, waiting = waiting, running = running,
                )
            }
            val rows = buildList {
                add(row("quiet-new", updatedAt = 500.0))
                add(row("run-old", updatedAt = 100.0, running = 1))
                add(row("wait-mid", updatedAt = 200.0, waiting = 1))
                add(row("run-new", updatedAt = 300.0, running = 1))
                for (i in 1..6) add(row("run-extra-$i", updatedAt = (10 + i).toDouble(), running = 1))
                for (i in 1..15) add(row("q$i", updatedAt = i.toDouble()))
            }
            val ordered = orderBatchRows(rows)
            // Waiting session always leads (even when 6+ sessions are running), then running, then quiet.
            assertEquals(listOf("wait-mid", "run-new", "run-old"), ordered.take(3).map { it.title })

            val (initial, hidden) = visibleBatchRows(ordered, showAll = false)
            assertEquals(5, initial.size)
            assertEquals("wait-mid", initial.first().title)
            assertEquals(20, hidden)

            val (expanded, expandedHidden) = visibleBatchRows(ordered, showAll = true)
            assertEquals(25, expanded.size)
            assertEquals(0, expandedHidden)

            val (small, smallHidden) = visibleBatchRows(ordered.take(4), showAll = false)
            assertEquals(4, small.size)
            assertEquals(0, smallHidden)
        } finally {
            host.stop()
        }
    }

    @Test fun homeMoreCopyMatchesLocalizedWordingInZhAndEn() {
        val locale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh"
            assertEquals("再显示 41 个", YuyuStrings.tf("Show %lld more (Home)", 41))
            assertEquals("收起", YuyuStrings.t("Show less"))
            assertEquals("全部", YuyuStrings.t("All"))
            assertEquals("收短", YuyuStrings.t("Show fewer (Home)"))
            assertEquals("展开", YuyuStrings.t("Show more (Home)"))
            assertEquals("已改成手动排序", YuyuStrings.t("Switched to manual order"))
            assertEquals("撤销", YuyuStrings.t("Undo"))
            assertEquals("上移", YuyuStrings.t("Move up"))
            assertEquals("下移", YuyuStrings.t("Move down"))
            assertEquals(
                "一个 Bot、一个项目在首页列几个，其余的点「再显示」在原地列出来。等你处理的没列进来时，会多列一个。",
                YuyuStrings.t("How many each Bot or project lists on Home. Tap Show more for the rest. If none of the listed ones needs you, one that does is added."),
            )

            YuyuStrings.currentLocale = "en"
            assertEquals("Show 41 more", YuyuStrings.tf("Show %lld more (Home)", 41))
            assertEquals("Show less", YuyuStrings.t("Show less"))
            assertEquals("All", YuyuStrings.t("All"))
            assertEquals("Show fewer", YuyuStrings.t("Show fewer (Home)"))
            assertEquals("Show more", YuyuStrings.t("Show more (Home)"))
            assertEquals("Switched to manual order", YuyuStrings.t("Switched to manual order"))
            assertEquals("Undo", YuyuStrings.t("Undo"))
            assertEquals("Move up", YuyuStrings.t("Move up"))
            assertEquals("Move down", YuyuStrings.t("Move down"))
        } finally {
            YuyuStrings.currentLocale = locale
        }
    }

    @Test fun homeListPlanPreservesOriginalOrderWhenPullingInWaitingAndSelected() {
        val items = listOf(
            HomeListItem("1", HomeListState.READ),
            HomeListItem("2", HomeListState.READ),
            HomeListItem("3", HomeListState.READ),
            HomeListItem("4", HomeListState.READ),
            HomeListItem("5", HomeListState.READ),
            HomeListItem("6", HomeListState.WAIT),
            HomeListItem("7", HomeListState.READ),
        )
        // Selected row sits BEFORE the pulled-in waiting row: must preserve [1, 2, 4, 6], never [1, 2, 6, 4].
        val planBefore = homeListPlan(
            kind = HomeListKind.PROJECT,
            items = items,
            max = 2,
            short = 1,
            selectedId = "4",
        )
        assertEquals(listOf("1", "2", "4", "6"), planBefore.full)
        assertEquals(listOf("1", "4", "6"), planBefore.short)

        // Selected row sits AFTER the pulled-in waiting row: must preserve [1, 2, 6, 7].
        val planAfter = homeListPlan(
            kind = HomeListKind.PROJECT,
            items = items,
            max = 2,
            short = 1,
            selectedId = "7",
        )
        assertEquals(listOf("1", "2", "6", "7"), planAfter.full)
        assertEquals(listOf("1", "6", "7"), planAfter.short)
    }
}
