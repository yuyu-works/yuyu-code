package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.BotScreens
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotChatsResult
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.archivedChatCount
import com.anzhiyu.yuyucode.kit.model.chatCursor
import com.anzhiyu.yuyucode.kit.model.openChatCount
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** HostModel bot chat paging retries, 10-page cap, legacy hosts, and reconnect ordering (#2493). */
@OptIn(ExperimentalCoroutinesApi::class)
class BotChatPagesLoadTest {

    private fun chat(prefix: String, i: Int, title: String = "Chat $prefix$i"): BotChat = BotChat(
        id = "$prefix$i",
        kind = BotChatKind.USER,
        sessionId = "s-$prefix$i",
        title = title,
        archived = prefix == "a",
        createdAt = i.toDouble(),
        updatedAt = i.toDouble(),
    )

    private fun paginatedBot(
        openIds: List<Int>,
        openTotal: Int,
        openBefore: BotChatPage.Cursor?,
        archivedIds: List<Int> = emptyList(),
        archivedTotal: Int = archivedIds.size,
        archivedBefore: BotChatPage.Cursor? = null,
        removed: List<String> = emptyList(),
        updatedAt: Double = 100.0,
    ): BotView = BotView(
        id = BOT_ID,
        name = "Pager",
        defaultChatId = "o${openIds.max()}",
        mainSessionId = "s-o${openIds.max()}",
        chats = openIds.map { chat("o", it) } + archivedIds.map { chat("a", it) },
        chatPage = BotChatPage(
            open = BotChatPage.Mark(total = openTotal, before = openBefore),
            archived = BotChatPage.Mark(total = archivedTotal, before = archivedBefore),
            removed = removed,
        ),
        createdAt = 1.0,
        updatedAt = updatedAt,
    )

    private fun emitBotChanged(channel: FixtureChannel, bot: BotView) {
        val event = buildJsonObject {
            put("type", "bot.changed")
            put("bot", YuyuJson.encodeToJsonElement(bot))
        }
        assertTrue(channel.tryEmitEvent("bot.changed", event))
    }

    @Test
    fun `retries when bot changes mid page and caps at 10 requests`() = runTest {
        val initial = paginatedBot(
            openIds = (2..51).toList(),
            openTotal = 51,
            openBefore = BotChatPage.Cursor(at = 2.0, id = "o2"),
        )
        val firstPageGate = CompletableDeferred<Unit>()
        var pageCalls = 0
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initial))) }
            .handle("bots.chats") { params ->
                pageCalls += 1
                if (pageCalls == 1) {
                    firstPageGate.await()
                    // Stale page for the cursor before bot.changed arrived.
                    YuyuJson.encodeToJsonElement(BotChatsResult(chats = listOf(chat("o", 1)), before = null))
                } else {
                    // The rows already loaded reach o2, so the new window keeps it and asks from there.
                    assertEquals("o2", params.obj("before")?.str("id"))
                    YuyuJson.encodeToJsonElement(BotChatsResult(chats = listOf(chat("o", 1)), before = null))
                }
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val epoch = host.state.value.connectionEpoch
            val load = async {
                host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = false)
            }
            runCurrent()
            assertEquals(1, pageCalls)

            // Host pushes a newer Bot state while page 1 is in flight (o52 added, window shifts to 3..52).
            val shifted = paginatedBot(
                openIds = (3..52).toList(),
                openTotal = 52,
                openBefore = BotChatPage.Cursor(at = 3.0, id = "o3"),
                updatedAt = 200.0,
            )
            emitBotChanged(channel, shifted)
            runCurrent()
            firstPageGate.complete(Unit)
            runCurrent()
            load.await()

            assertEquals(2, pageCalls)
            val bot = requireNotNull(host.state.value.bot(BOT_ID))
            assertEquals(52, bot.openChatCount)
            assertNull(bot.chatCursor(archived = false))
            assertNotNull(bot.chat("o1"))
            assertNotNull(bot.chat("o2"))
            assertNotNull(bot.chat("o52"))
        } finally {
            host.stop()
        }
    }

    @Test
    fun `stops at 10 requests when bot keeps changing and throws when rejected without change`() = runTest {
        val initial = paginatedBot(
            openIds = (2..51).toList(),
            openTotal = 51,
            openBefore = BotChatPage.Cursor(at = 2.0, id = "o2"),
        )
        var movingCalls = 0
        val gates = List(BOT_CHAT_PAGE_MAX_STEPS) { CompletableDeferred<Unit>() }
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initial))) }
            .handle("bots.chats") {
                val idx = movingCalls
                movingCalls += 1
                gates[idx].await()
                YuyuJson.encodeToJsonElement(BotChatsResult(chats = listOf(chat("o", 1)), before = null))
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 4 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val epoch = host.state.value.connectionEpoch
            val load = async {
                host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = false)
            }
            for (i in 0 until BOT_CHAT_PAGE_MAX_STEPS) {
                runCurrent()
                assertEquals(i + 1, movingCalls)
                // Every request races with a bot.changed event so botChatsTaken advances before append.
                emitBotChanged(channel, initial.copy(updatedAt = 100.0 + i + 1))
                runCurrent()
                gates[i].complete(Unit)
            }
            runCurrent()
            load.await()
            assertEquals(BOT_CHAT_PAGE_MAX_STEPS, movingCalls)

            // Now stop pushing changes and return an invalid empty page -> must throw immediately.
            var badCalls = 0
            channel.handle("bots.chats") {
                badCalls += 1
                YuyuJson.encodeToJsonElement(BotChatsResult(chats = emptyList(), before = null))
            }
            val failed = runCatching {
                host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = false)
            }
            assertTrue(failed.exceptionOrNull() is BotChatPageRejectedException)
            assertEquals(1, badCalls)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `legacy host without chatPage sends no bots chats request`() = runTest {
        val legacy = BotView(
            id = BOT_ID,
            name = "Legacy",
            defaultChatId = "o50",
            mainSessionId = "s-o50",
            chats = (1..50).map { chat("o", it) },
            chatPage = null,
            createdAt = 1.0,
            updatedAt = 50.0,
        )
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(legacy))) }
            .handle("bots.chats") { error("Legacy host should never receive bots.chats") }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 5 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        try {
            runCurrent()
            val epoch = host.state.value.connectionEpoch
            host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = false)
            host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = true)
            assertEquals(0, channel.recorded.count { it.method == "bots.chats" })
            val bot = requireNotNull(host.state.value.bot(BOT_ID))
            assertEquals(50, bot.openChatCount)
            assertEquals(0, bot.archivedChatCount)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `reconnect sends bots show before bots list and keeps the 60th chat in view`() = runTest {
        val allChats = (1..60).map { chat("o", it) }
        var hostShownSessionId: String? = null
        var showGate: CompletableDeferred<Unit>? = null
        val callOrder = mutableListOf<String>()

        fun hostWindow(): BotView {
            val newest50 = allChats.filter { it.updatedAt >= 11.0 }
            val pinned = hostShownSessionId?.let { sid ->
                allChats.firstOrNull { it.sessionId == sid && newest50.none { n -> n.id == it.id } }
            }
            val included = if (pinned != null) listOf(pinned) + newest50 else newest50
            return BotView(
                id = BOT_ID,
                name = "Deep",
                defaultChatId = "o60",
                mainSessionId = "s-o60",
                chats = included,
                chatPage = BotChatPage(
                    open = BotChatPage.Mark(total = 60, before = BotChatPage.Cursor(at = 11.0, id = "o11")),
                    archived = BotChatPage.Mark(total = 0, before = null),
                    removed = emptyList(),
                ),
                createdAt = 1.0,
                updatedAt = 60.0,
            )
        }

        val channel = FixtureChannel()
            .handle("bots.show") { params ->
                callOrder.add("bots.show")
                showGate?.await()
                hostShownSessionId = params.str("chatSessionId")
                JsonNull
            }
            .handle("bots.list") {
                callOrder.add("bots.list")
                YuyuJson.encodeToJsonElement(BotList(bots = listOf(hostWindow())))
            }
            .handle("bots.chats") { params ->
                assertEquals(false, params.bool("archived"))
                assertEquals(11.0, params.obj("before")?.double("at"))
                assertEquals("o11", params.obj("before")?.str("id"))
                val older = allChats.filter { it.updatedAt < 11.0 }.sortedByDescending { it.updatedAt }
                YuyuJson.encodeToJsonElement(BotChatsResult(chats = older, before = null))
            }

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 6 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        val screenId = UUID.randomUUID()
        try {
            runCurrent()
            // 1. Load older pages so the 60th chat (o1, oldest) is available and opened on screen.
            val epoch1 = host.state.value.connectionEpoch
            host.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch1, archived = false)
            runCurrent()
            val opened = requireNotNull(host.state.value.bot(BOT_ID)?.chat("o1"))
            assertEquals("s-o1", opened.sessionId)
            host.botAppear(screenId, BOT_ID, opened.sessionId)
            runCurrent()
            assertEquals("s-o1", hostShownSessionId)

            // 2. Simulate disconnect (host forgets shownBots on a new connection) and gated bots.show.
            callOrder.clear()
            hostShownSessionId = null
            val gate = CompletableDeferred<Unit>()
            showGate = gate
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            runCurrent()

            // While bots.show is still in flight, bots.list must NOT have been sent yet.
            assertEquals(listOf("bots.show"), callOrder)

            // Release bots.show -> host records s-o1 -> bots.list runs after and includes o1.
            showGate = null
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf("bots.show", "bots.list"), callOrder)
            val reconnectedBot = requireNotNull(host.state.value.bot(BOT_ID))
            assertEquals("o1", reconnectedBot.shownChat("o1")?.id)
            assertEquals(60, reconnectedBot.openChatCount)
            // Previously loaded non-shown older chats were cleared on reconnect.
            assertNull(reconnectedBot.chat("o2"))
        } finally {
            host.botDisappear(screenId)
            host.stop()
        }
    }

    @Test
    fun `reconnect still writes bots, sessions, and projects when bots show never replies`() = runTest {
        val bot = paginatedBot(
            openIds = (1..3).toList(),
            openTotal = 3,
            openBefore = null,
        )
        val project = Project(path = "/work/app", name = "App")
        val session = SessionSummary(
            id = "sess-1",
            agentId = "claude-code",
            projectPath = project.path,
            status = SessionStatus.READY,
            title = "Work",
        )
        var hangShow = false
        val channel = FixtureChannel()
            .handle("bots.show") {
                if (hangShow) CompletableDeferred<Unit>().await()
                JsonNull
            }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(listOf(session)) }
            .handle("projects.list") { YuyuJson.encodeToJsonElement(listOf(project)) }

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        val screenId = UUID.randomUUID()
        try {
            runCurrent()
            host.botAppear(screenId, BOT_ID, "s-o3")
            runCurrent()

            val botsListsBefore = channel.recorded.count { it.method == "bots.list" }
            hangShow = true
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            runCurrent()

            // Before the settle limit expires, bots.list is still waiting for bots.show.
            assertEquals(botsListsBefore, channel.recorded.count { it.method == "bots.list" })

            // Once the settle limit elapses, bots.list proceeds and sessions/projects/bots all land in state.
            advanceTimeBy(BotScreens.DEFAULT_SETTLE_LIMIT_MS)
            runCurrent()

            assertEquals(botsListsBefore + 1, channel.recorded.count { it.method == "bots.list" })
            assertEquals(BOT_ID, host.state.value.bot(BOT_ID)?.id)
            assertEquals(listOf("sess-1"), host.state.value.sessions.map { it.id })
            assertEquals(listOf("/work/app"), host.state.value.projects.map { it.path })
        } finally {
            host.botDisappear(screenId)
            host.stop()
        }
    }

    private companion object {
        const val BOT_ID = "bot-paged"
    }
}
