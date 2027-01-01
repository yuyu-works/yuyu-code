package com.anzhiyu.yuyucode.android.app

import android.app.Application
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotChatsResult
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotNewChatResult
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class BotRenameHostEventsTest {

    private fun chat(i: Int, at: Double = i.toDouble(), sessionId: String? = "s-o$i"): BotChat = BotChat(
        id = "o$i",
        kind = BotChatKind.USER,
        sessionId = sessionId,
        title = "Chat o$i",
        archived = false,
        createdAt = at,
        updatedAt = at,
    )

    private fun paginatedBot(
        openChats: List<BotChat>,
        openTotal: Int,
        openBefore: BotChatPage.Cursor?,
        removed: List<String> = emptyList(),
        updatedAt: Double = 100.0,
    ): BotView {
        val newest = openChats.maxBy { it.updatedAt }
        return BotView(
            id = BOT_ID,
            name = "Pager",
            defaultChatId = newest.id,
            mainSessionId = newest.sessionId,
            chats = openChats,
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = openTotal, before = openBefore),
                archived = BotChatPage.Mark(total = 0, before = null),
                removed = removed,
            ),
            createdAt = 1.0,
            updatedAt = updatedAt,
        )
    }

    private fun emitBotChanged(channel: FixtureChannel, bot: BotView) {
        val event = buildJsonObject {
            put("type", "bot.changed")
            put("bot", YuyuJson.encodeToJsonElement(bot))
        }
        assertTrue(channel.tryEmitEvent("bot.changed", event))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun mergedBotChangedKeepsPagedAndNewChatRenamesAndClearsRemoved() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        var model: AppModel? = null
        var host: HostModel? = null
        try {
            val app = AppModel(RuntimeEnvironment.getApplication())
            model = app
            app.setRelayEnabled(false)
            dispatcher.scheduler.runCurrent()

            val initial = paginatedBot(
                openChats = (2..51).map { chat(it) },
                openTotal = 51,
                openBefore = BotChatPage.Cursor(at = 2.0, id = "o2"),
            )
            val newChat = chat(53, at = 300.0, sessionId = null).copy(title = "")
            val withNewChat = paginatedBot(
                openChats = (4..52).map { chat(it) } + newChat,
                openTotal = 52,
                openBefore = BotChatPage.Cursor(at = 4.0, id = "o4"),
                updatedAt = 300.0,
            )
            val channel = FixtureChannel()
                .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initial))) }
                .handle("bots.chats") {
                    YuyuJson.encodeToJsonElement(BotChatsResult(chats = listOf(chat(1)), before = null))
                }
                .handle("bots.newChat") {
                    YuyuJson.encodeToJsonElement(BotNewChatResult(chatId = newChat.id, bot = withNewChat))
                }

            val liveHost = HostModel(
                knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 11 }),
                channel = channel,
                deviceCache = null,
                app = app,
                dispatcher = dispatcher,
            )
            host = liveHost
            dispatcher.scheduler.runCurrent()

            @Suppress("UNCHECKED_CAST")
            val registered = AppModel::class.java.getDeclaredField("hostModels")
                .apply { isAccessible = true }
                .get(app) as MutableMap<String, HostModel>
            registered[liveHost.id] = liveHost

            val epoch = liveHost.state.value.connectionEpoch
            runBlocking {
                liveHost.loadBotChats(BOT_ID, createdAt = 1.0, connectionEpoch = epoch, archived = false)
            }
            dispatcher.scheduler.runCurrent()
            assertNotNull(liveHost.state.value.bot(BOT_ID)?.chat("o1"))

            // 1. Page-2 chat rename survives a page-1-only bot.changed push.
            val pageTwoRename = app.botRename.open(liveHost, BOT_ID, "o1", "Chat o1")
            pageTwoRename.text = "Renamed page 2"
            val pageOneOnly = paginatedBot(
                openChats = (3..52).map { chat(it) },
                openTotal = 52,
                openBefore = BotChatPage.Cursor(at = 3.0, id = "o3"),
                updatedAt = 200.0,
            )
            emitBotChanged(channel, pageOneOnly)
            dispatcher.scheduler.runCurrent()
            assertSame(pageTwoRename, app.botRename.current(liveHost, BOT_ID, "o1"))
            assertEquals("Renamed page 2", pageTwoRename.text)

            // 2. A bot.changed listing the chat in chatPage.removed clears the rename.
            val removingO1 = paginatedBot(
                openChats = (3..52).map { chat(it) },
                openTotal = 51,
                openBefore = BotChatPage.Cursor(at = 3.0, id = "o3"),
                removed = listOf("o1"),
                updatedAt = 250.0,
            )
            emitBotChanged(channel, removingO1)
            dispatcher.scheduler.runCurrent()
            assertNull(liveHost.state.value.bot(BOT_ID)?.chat("o1"))
            assertNull(app.botRename.current(liveHost, BOT_ID, "o1"))

            // 3. A newly created chat rename survives a late older bot.changed push.
            val created = runBlocking { liveHost.newBotChat(BOT_ID).getOrThrow() }
            assertEquals(newChat.id, created.chatId)
            assertNotNull(liveHost.state.value.bot(BOT_ID)?.chat(newChat.id))
            val newChatRename = app.botRename.open(liveHost, BOT_ID, newChat.id, "")
            newChatRename.text = "Fresh chat title"
            val lateStalePush = paginatedBot(
                openChats = (3..52).map { chat(it) },
                openTotal = 51,
                openBefore = BotChatPage.Cursor(at = 3.0, id = "o3"),
                updatedAt = 260.0,
            )
            emitBotChanged(channel, lateStalePush)
            dispatcher.scheduler.runCurrent()
            assertNotNull(liveHost.state.value.bot(BOT_ID)?.chat(newChat.id))
            assertSame(newChatRename, app.botRename.current(liveHost, BOT_ID, newChat.id))
            assertEquals("Fresh chat title", newChatRename.text)
        } finally {
            host?.stop()
            model?.let { app ->
                app.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(app) as CoroutineScope).cancel()
                }
            }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun accountChangeClearsActiveBotRename() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        var model: AppModel? = null
        try {
            val app = AppModel(RuntimeEnvironment.getApplication())
            model = app
            app.setRelayEnabled(false)
            app.loadDemoHostIfEmpty(bench = true)
            dispatcher.scheduler.runCurrent()

            val host = app.state.value.hosts.single()

            @Suppress("UNCHECKED_CAST")
            val statusFlow = YuyuAccount::class.java
                .getDeclaredField("_status")
                .apply { isAccessible = true }
                .get(app.account) as MutableStateFlow<AccountStatus>

            val accountA = AccountStatus.SignedIn(
                SignedInAccount(
                    profile = AccountProfile(id = "acct-a", email = "a@example.com"),
                    subscription = "none",
                ),
            )
            val accountB = AccountStatus.SignedIn(
                SignedInAccount(
                    profile = AccountProfile(id = "acct-b", email = "b@example.com"),
                    subscription = "none",
                ),
            )

            app.botRename.open(host, BOT_ID, "o1", "Before sign-in")
            statusFlow.value = accountA
            dispatcher.scheduler.runCurrent()
            assertNull(app.botRename.current(host, BOT_ID, "o1"))

            app.botRename.open(host, BOT_ID, "o1", "Before switch")
            statusFlow.value = accountB
            dispatcher.scheduler.runCurrent()
            assertNull(app.botRename.current(host, BOT_ID, "o1"))

            app.botRename.open(host, BOT_ID, "o1", "Before sign-out")
            statusFlow.value = AccountStatus.PlainSignedOut
            dispatcher.scheduler.runCurrent()
            assertNull(app.botRename.current(host, BOT_ID, "o1"))
        } finally {
            model?.let { app ->
                app.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(app) as CoroutineScope).cancel()
                }
            }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }

    private companion object {
        const val BOT_ID = "bot-paged"
    }
}
