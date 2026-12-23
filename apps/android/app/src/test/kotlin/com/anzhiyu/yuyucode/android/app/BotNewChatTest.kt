package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotNewChatResult
import com.anzhiyu.yuyucode.kit.model.BotSendMainResult
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** A new Bot chat and what is sent in it while older states of the Bot come late (#1152). */
@OptIn(ExperimentalCoroutinesApi::class)
class BotNewChatTest {

    private val main = chat("main", 1_000.0).copy(kind = BotChatKind.MAIN)
    private val side = chat("side", 2_000.0)
    private val blank = chat("blank", 5_000.0).copy(sessionId = null, title = "")

    private fun chat(id: String, at: Double) =
        BotChat(id = id, sessionId = "sess-$id", title = "Chat $id", createdAt = at, updatedAt = at)

    /** The Bot as its own computer had it at [at]. */
    private fun botAt(at: Double, vararg chats: BotChat, activeCount: Int = 0) = BotView(
        id = BOT,
        name = "Busy",
        mainSessionId = main.sessionId,
        defaultChatId = main.id,
        chats = chats.toList(),
        updatedAt = at,
        activeCount = activeCount,
    )

    /** What a chat screen does on a computer over a slow connection. */
    private inner class Screen(private val scope: TestScope) {
        /** The Bot as the computer has it now. */
        var state = botAt(3_000.0, main, side)
        /** Set to hold back the next lists of Bots, which say what the Bot was when they were asked for. */
        var listGate: CompletableDeferred<Unit>? = null
        var onSend: () -> BotSendMainResult = {
            val sent = blank.copy(sessionId = "sess-blank", title = "Hello", updatedAt = 6_000.0)
            BotSendMainResult("sess-blank", botAt(6_000.0, main, side, sent))
        }

        private val channel = FixtureChannel()
            .handle("bots.list") {
                val read = state
                listGate?.await()
                YuyuJson.encodeToJsonElement(BotList(bots = listOf(read)))
            }
            .handle("bots.newChat") {
                state = botAt(5_000.0, main, side, blank)
                YuyuJson.encodeToJsonElement(BotNewChatResult(blank.id, state))
            }
            .handle("bots.sendChat") { YuyuJson.encodeToJsonElement(onSend()) }

        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = StandardTestDispatcher(scope.testScheduler),
        )
        val composer = BotComposerController(botId = BOT, host = host)
        private var selected = main.id

        val bot get() = host.state.value.bot(BOT)!!
        /** The chat in view, as `BotChatScreen` picks it. */
        val shown get() = bot.shownChat(selected)!!.id
        val sentTo get() = channel.recorded.filter { it.method == "bots.sendChat" }.map { it.params.str("chatId") }
        val listsAsked get() = channel.recorded.count { it.method == "bots.list" }

        suspend fun newChat() {
            selected = host.newBotChat(BOT).getOrThrow().chatId
            scope.runCurrent()
        }

        /** A new connection, for which the app asks for the lists on its own. */
        fun reconnect() {
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            scope.runCurrent()
        }

        /** Hands over the host's own `bot.changed`, to be taken once the queued work runs. */
        fun push(bot: BotView) {
            val event = buildJsonObject {
                put("type", "bot.changed")
                put("bot", YuyuJson.encodeToJsonElement(bot))
            }
            assertTrue(channel.tryEmitEvent("bot.changed", event))
        }

        /** Taps Send, which takes the chat in view. */
        fun send() = composer.sendFirstChatMessage(bot = bot, chatId = shown, agentOptions = emptyList())
    }

    private fun onScreen(block: suspend TestScope.(Screen) -> Unit) = runTest {
        val screen = Screen(this)
        try {
            runCurrent()
            assertEquals("main", screen.shown)
            block(screen)
        } finally {
            screen.composer.dispose()
            screen.host.stop()
        }
    }

    @Test
    fun `a new chat stays in view and gets what is sent through a hundred older states`() = onScreen { screen ->
        screen.newChat()
        screen.composer.updateDraft("Hello")
        for (i in 1..100) {
            screen.push(botAt(minOf(3_000.0 + i * 25, 5_000.0), main, side, activeCount = i))
            runCurrent()
            assertEquals("blank", screen.shown)
            assertEquals(i, screen.bot.activeCount)
        }
        screen.send()
        runCurrent()
        assertEquals(listOf("blank"), screen.sentTo)
        assertEquals("blank", screen.shown)
        assertEquals("sess-blank", screen.bot.chat("blank")?.sessionId)
    }

    @Test
    fun `a new chat stays in view and gets what is sent when lists asked for before it come`() = onScreen { screen ->
        val gate = CompletableDeferred<Unit>()
        screen.listGate = gate
        screen.state = botAt(3_000.0, main, side, activeCount = 7)
        val asked = async { screen.host.refreshBots() }
        screen.reconnect()
        screen.newChat()
        gate.complete(Unit)
        runCurrent()
        assertTrue(asked.await().isSuccess)
        assertEquals(7, screen.bot.activeCount)
        assertEquals("blank", screen.shown)
        screen.composer.updateDraft("Hello")
        screen.send()
        runCurrent()
        assertEquals(listOf("blank"), screen.sentTo)
    }

    @Test
    fun `a new chat stays in view when the app asks for the lists again between older states`() = onScreen { screen ->
        val gate = CompletableDeferred<Unit>()
        screen.listGate = gate
        screen.reconnect()
        screen.newChat()
        // A state that comes while a list is on its way makes the app ask for another.
        screen.push(botAt(3_100.0, main, side))
        runCurrent()
        val asked = screen.listsAsked
        screen.listGate = null
        gate.complete(Unit)
        runCurrent()
        assertEquals(asked + 1, screen.listsAsked)
        for (at in listOf(3_200.0, 4_000.0, 5_000.0)) {
            screen.push(botAt(at, main, side))
            runCurrent()
            assertEquals("blank", screen.shown)
        }
        screen.composer.updateDraft("Hello")
        screen.send()
        runCurrent()
        assertEquals(listOf("blank"), screen.sentTo)
    }

    @Test
    fun `a computer that restarted with its clock set back is followed`() = onScreen { screen ->
        screen.newChat()
        screen.state = botAt(2_500.0, main, side, blank)
        screen.reconnect()
        screen.push(botAt(2_600.0, main, blank))
        runCurrent()
        assertEquals(listOf("main", "blank"), screen.bot.allChats.map { it.id })
        screen.push(botAt(2_700.0, main))
        runCurrent()
        assertEquals("main", screen.shown)
    }

    @Test
    fun `a message goes to the chat in view when it was sent whatever comes after`() = onScreen { screen ->
        screen.newChat()
        screen.onSend = { throw HostRpcException("not_found", "This chat is gone") }
        screen.composer.updateDraft("Hello")
        // Deleted on another device: here already, but taken only after the tap.
        screen.push(botAt(7_000.0, main, side))
        assertEquals("blank", screen.shown)
        screen.send()
        runCurrent()
        assertEquals("main", screen.shown)
        assertEquals(listOf("blank"), screen.sentTo)
        assertEquals("Hello", screen.composer.state.value.draft)
    }

    private companion object {
        const val BOT = "bot-busy"
    }
}
