package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import java.nio.file.Files
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotChannelBinding
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatChannel
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class BotFirstSendPermissionTest {
    private fun codexOptions(): AgentOptions = AgentOptions(
        agentId = "codex",
        config = listOf(
            ConfigOption(
                id = "mode",
                name = "Permission mode",
                category = ConfigOption.Category.MODE,
                type = "select",
                value = ConfigValue.Text("read-only"),
                choices = listOf(
                    ConfigOption.Choice("read-only", "Read-only"),
                    ConfigOption.Choice("workspace-write", "Auto-edit"),
                    ConfigOption.Choice("agent-full-access", "Full access"),
                ),
            ),
        ),
    )

    private fun sampleHost(
        channel: FixtureChannel,
        drafts: DraftStore? = null,
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = "Studio",
            publicKey = ByteArray(32) { 7 },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        drafts = drafts,
    )

    private val group = BotChat(
        id = "g", kind = BotChatKind.CHANNEL, channel = BotChatChannel("plugin:tg:bot", chatId = "g"),
    )
    private val groupBot = BotView(
        id = "b", name = "Dev", agentId = "codex", chats = listOf(group),
        channels = mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.FULL)),
    )
    private val file = Attachment(id = "file", type = "file", name = "file.txt", mimeType = "text/plain", size = 4)
    private val draftKey = "bot-chat/b/g"
    private var live = groupBot
    private var options = listOf(codexOptions())
    private val sent = mutableListOf<JsonObject>()
    private val checks = mutableListOf<String?>()
    private val channel = FixtureChannel()
        .handle("agents.options") { YuyuJson.encodeToJsonElement(options) }
        .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(live))) }
        .handle("bots.sendChat") {
            sent.add(it)
            YuyuJson.parseToJsonElement("""{"sessionId":"s","bot":{"id":"b","name":"Dev"}}""")
        }
        .handle("sessions.checkSend") {
            checks.add(it.str("requestId"))
            buildJsonObject { put("sent", false) }
        }
    private lateinit var host: HostModel
    private lateinit var composer: BotComposerController

    private fun withDraft(
        draft: BotPreSessionState = BotPreSessionState(draft = "Original", attachments = listOf(file)),
        test: suspend () -> Unit,
    ) = runBlocking {
        val folder = Files.createTempDirectory("bot-permissions").toFile()
        host = sampleHost(channel, DraftStore(folder = folder, delayMillis = 0L))
        try {
            host.refreshBots().getOrThrow()
            host.refreshAgentOptions().getOrThrow()
            host.saveDraft(draftKey, draft.toDraft())
            composer = BotComposerController(groupBot.id, host, draftKey = draftKey)
            try {
                test()
            } finally {
                composer.dispose()
            }
        } finally {
            host.stop()
            folder.deleteRecursively()
        }
    }

    private fun send() = composer.sendFirstChatMessage(groupBot, group.id, options)

    @Test
    fun groupWaitsForThisConnectionsBotList() = withDraft {
        val blocked = CompletableDeferred<Unit>()
        channel.handle("bots.list") {
            blocked.await()
            throw HostRpcException("timeout", "Unavailable")
        }
        val before = composer.state.value
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        assertTrue(host.isOnline)
        assertFalse(host.state.value.hasSyncedBots)
        send()
        assertTrue(sent.isEmpty())
        assertEquals(before, composer.state.value)
        blocked.complete(Unit)
        host.refreshBots()
        assertTrue(host.state.value.botListReadFailed)
        send()
        assertTrue(sent.isEmpty())
        assertEquals(before, composer.state.value)
        channel.respond("bots.list", YuyuJson.encodeToJsonElement(BotList(bots = listOf(live))))
        host.refreshBots().getOrThrow()
        assertFalse(host.state.value.botListReadFailed)
        send()
        assertEquals(1, sent.size)
    }

    @Test
    fun resumedGroupRejectsPreDisconnectList() = withDraft {
        val old = CompletableDeferred<Unit>()
        val fresh = CompletableDeferred<Unit>()
        var first = true
        channel.handle("bots.list") {
            if (first) {
                first = false
                old.await()
            } else {
                fresh.await()
            }
            YuyuJson.encodeToJsonElement(BotList(bots = listOf(live)))
        }
        kotlinx.coroutines.coroutineScope {
            val load = launch(Dispatchers.Unconfined) { host.refreshBots() }
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            host.handleChannelMessage(ChannelMessage.Resumed)
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            old.complete(Unit)
            load.join()
        }
        assertFalse(host.state.value.hasSyncedBots)
        send()
        assertTrue(sent.isEmpty())
        fresh.complete(Unit)
        assertTrue(host.state.value.hasSyncedBots)
    }

    @Test
    fun existingGroupKeepsDraftWhileSyncing() = withDraft {
        live = groupBot.copy(chats = listOf(group.copy(sessionId = "existing")))
        host.refreshBots().getOrThrow()
        val session = host.sessionModel("existing")
        channel.respondOk("sessions.prompt").respondOk("sessions.queue")
        session.updateDraft("Wait")
        val blocked = CompletableDeferred<Unit>()
        channel.handle("bots.list") {
            blocked.await()
            YuyuJson.encodeToJsonElement(BotList(bots = listOf(live)))
        }
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        session.sendBotDraft(live.chats!!.single(), false)
        assertFalse(channel.recorded.any { it.method == "sessions.prompt" || it.method == "sessions.queue" })
        assertEquals("Wait", session.state.value.draft)
        blocked.complete(Unit)
    }
}
