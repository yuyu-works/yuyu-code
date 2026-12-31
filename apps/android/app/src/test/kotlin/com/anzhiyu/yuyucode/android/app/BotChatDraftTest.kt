package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotSendMainResult
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File

/** What a Bot chat holds before its first message, over leaving it and starting the app again. */
class BotChatDraftTest {
    private val bot = BotView(
        id = "bot-ops",
        name = "Ops",
        handle = "ops",
        agentId = "claude-code",
        chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = null)),
    )

    private var sendGate = CompletableDeferred(Unit)
    private var held = listOf("att-1", "att-2")

    private fun channel(): FixtureChannel {
        var uploads = 0
        return FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("attachments.add") {
                uploads += 1
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-$uploads", type = "file", name = "file-$uploads.txt", mimeType = "text/plain", size = 4),
                )
            }
            .handle("attachments.held") { JsonArray(held.map { JsonPrimitive(it) }) }
            .respondOk("attachments.remove")
            .handle("bots.sendChat") {
                sendGate.await()
                throw HostRpcException("internal", "Temporary error")
            }
            .handle("agents.options") { buildJsonArray {} }
    }

    /** One run of the app: a host with its drafts on disk. */
    private fun run(
        folder: File,
        channel: FixtureChannel = channel(),
        drafts: DraftStore = DraftStore(folder = folder, delayMillis = 0L),
        body: suspend (HostModel) -> Unit,
    ) = runBlocking {
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
            drafts = drafts,
        )
        try {
            host.refreshBots()
            body(host)
        } finally {
            host.stop()
            drafts.flushNow()
        }
    }

    private fun BotComposerController.attach() =
        attachBatch(listOf({ Triple("a".toByteArray(), "text/plain", "a.txt") }))

    @Test
    fun starterLeavesTextAndFilesAloneBeforeAndAfterSessionCreation(@TempDir folder: File) {
        val channel = channel()
        run(folder, channel) { host ->
            val composer = host.botComposer(bot.id, "main")
            val tap = { composer.sendStarter("Recap", null, bot, "main", emptyList()) }
            composer.updateDraft("Half a thought")
            tap()
            assertEquals("Half a thought", composer.state.value.draft)
            composer.attach()
            val before = composer.state.value
            assertEquals(listOf("att-1"), before.attachments.map { it.id })
            tap()
            assertEquals(before, composer.state.value)
            assertTrue(channel.recorded.none { it.method == "bots.sendChat" })

            val session = host.sessionModel("thread")
            composer.migrateDraftTo(session)
            composer.sendStarter("Recap", session, bot, "main", emptyList())
            assertEquals("Half a thought", session.state.value.draft)
            assertEquals(before.attachments, session.state.value.attachments)
            assertTrue(channel.recorded.none { it.method == "sessions.prompt" })
        }
    }

    @Test
    fun starterOnlySendsItsTextFromAnEmptyComposer(@TempDir folder: File) {
        val channel = channel()
        run(folder, channel) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.updateDraft("  ")
            composer.sendStarter("Recap", null, bot, "main", emptyList())
            val sent = channel.recorded.single { it.method == "bots.sendChat" }.params
            assertEquals("Recap", sent.str("text"))
            assertEquals(YuyuJson.parseToJsonElement("""[{"type":"text","text":"Recap"}]"""), sent["content"])
        }
    }

    @Test
    fun starterRechecksUploadsAndCompletedAttachmentsAtTapTime(@TempDir folder: File) {
        val channel = channel()
        run(folder, channel) { host ->
            val composer = host.botComposer(bot.id, "main")
            val gate = CompletableDeferred<Unit>()
            val tap = { composer.sendStarter("Recap", null, bot, "main", emptyList()) }
            composer.attachBatch(listOf({
                gate.await()
                Triple("a".toByteArray(), "text/plain", "a.txt")
            }))
            assertEquals(1, composer.state.value.uploading)
            tap()
            assertEquals("", composer.state.value.draft)
            gate.complete(Unit)
            assertEquals(0, composer.state.value.uploading)
            tap()
            assertEquals("", composer.state.value.draft)
            assertEquals(listOf("att-1"), composer.state.value.attachments.map { it.id })
            assertTrue(channel.recorded.none { it.method == "bots.sendChat" })
        }
    }

    @Test
    fun `text, attachments and picks are there on the next visit and after a restart`(@TempDir folder: File) {
        val provider = SessionProviderView(providerId = "prov-1", model = "m-1")
        val channel = channel()
        run(folder, channel) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.selectPreSessionAgent("codex", bot, emptyList())
            composer.pickPreSessionOption("reasoning_effort", ConfigValue.Text("low"), "codex", emptyList())
            composer.updateDraft("Half a thought")
            composer.attach()
            assertEquals("Half a thought", host.botComposer(bot.id, "main").state.value.draft)
            assertEquals("", host.botComposer(bot.id, "other").state.value.draft)
        }
        // Leaving keeps the attachment on the computer, which the draft still names.
        assertTrue(channel.recorded.none { it.method == "attachments.remove" })

        run(folder) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.checkRestoredAttachments()
            val state = composer.state.value
            assertEquals("Half a thought", state.draft)
            assertEquals(listOf("att-1"), state.attachments.map { it.id })
            assertEquals("codex", state.agentId)
            assertEquals(mapOf("reasoning_effort" to ConfigValue.Text("low")), state.preSessionPicks)
            assertEquals("", host.botComposer(bot.id, "other").state.value.draft)
        }

        // A provider's model and the official account are told apart.
        for (picked in listOf(SessionProviderArg.Provider(provider), SessionProviderArg.Official)) {
            val state = BotPreSessionState(provider = picked)
            assertEquals(picked, BotPreSessionState.of(state.toDraft()).provider)
        }
        assertTrue(BotPreSessionState().toDraft().isEmpty)
    }

    @Test
    fun `an attachment the computer no longer has is dropped`(@TempDir folder: File) {
        run(folder) { host ->
            host.botComposer(bot.id, "main").apply {
                attach()
                attach()
            }
        }
        held = listOf("att-2")
        run(folder) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.checkRestoredAttachments()
            assertEquals(listOf("att-2"), composer.state.value.attachments.map { it.id })
        }
    }

    @Test
    fun `a first message that was not taken can be sent again after a restart, as it was`(@TempDir folder: File) {
        run(folder) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.selectPreSessionAgent("codex", bot, emptyList())
            composer.updateDraft("First message")
            sendGate = CompletableDeferred()
            composer.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
            composer.updateDraft("Next thought")
            sendGate.complete(Unit)
            assertEquals(1, composer.state.value.unsent.size)
            composer.selectPreSessionAgent("claude-code", bot, emptyList())
        }

        val channel = channel()
        run(folder, channel) { host ->
            val composer = host.botComposer(bot.id, "main")
            assertEquals("Next thought", composer.state.value.draft)
            assertNull(composer.state.value.agentId)
            composer.retryNextUnsent()
            val sent = channel.recorded.single { it.method == "bots.sendChat" }.params
            assertEquals("main", sent.str("chatId"))
            assertEquals("codex", sent.obj("start")?.str("agentId"))
        }
    }

    @Test
    fun `speech after a first send survives a restart and only the send clears on success`(@TempDir folder: File) {
        val gate = CompletableDeferred<Unit>()
        val sent = bot.copy(chats = listOf(bot.allChats.single().copy(sessionId = "thread")))
        val channel = channel().handle("bots.sendChat") {
            gate.await()
            YuyuJson.encodeToJsonElement(BotSendMainResult("thread", sent))
        }
        val store = DraftStore(folder = folder, delayMillis = 0L)
        run(folder, channel, store) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.updateDraft("First")
            composer.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
            val key = "bot-chat:${bot.id}:main"
            val request = requireNotNull(host.readDraft(key)?.pending).requestId
            composer.updateDraft("half a sentence")
            store.flushNow()
            val cold = requireNotNull(DraftStore(folder = folder).read(host.id, key))
            assertEquals("half a sentence", cold.text)
            assertEquals("First", cold.unsent.single().text)
            assertEquals(request, cold.unsent.single().send?.requestId)
            assertTrue(cold.unsent.single().send?.unsure == true)
            assertEquals("main", cold.botStart?.unsent?.get(cold.unsent.single().id)?.chatId)

            gate.complete(Unit)
            store.flushNow()
            val reopened = DraftStore(folder = folder)
            assertNull(reopened.read(host.id, key))
            assertEquals("half a sentence", reopened.read(host.id, "thread")?.text)
            assertTrue(host.sessionModel("thread").state.value.unsent.isEmpty())
        }
    }

    @Test
    fun `a first message on its way is still there if the app ends before the answer`(@TempDir folder: File) {
        run(folder) { host ->
            val composer = host.botComposer(bot.id, "main")
            composer.updateDraft("First message")
            sendGate = CompletableDeferred()
            composer.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
            assertEquals("", composer.state.value.draft)
        }
        run(folder) { host ->
            assertEquals("First message", host.botComposer(bot.id, "main").state.value.draft)
        }
    }

    @Test
    fun `closing an empty main retires its composer but archiving a real chat keeps its draft`(@TempDir folder: File) {
        val side = BotChat(id = "side", sessionId = "thread")
        val both = bot.copy(chats = bot.allChats + side)
        val remaining = bot.copy(chats = listOf(side))
        val archived = bot.copy(chats = listOf(side.copy(archived = true)))
        val channel = channel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(both))) }
            .handle("bots.archiveChat") { params ->
                YuyuJson.encodeToJsonElement(if (params.str("chatId") == "main") remaining else archived)
            }
            .handle("bots.restoreChat") { YuyuJson.encodeToJsonElement(remaining) }
        run(folder, channel) { host ->
            val old = host.botComposer(bot.id, "main")
            old.updateDraft("before closing")
            host.archiveBotChat(bot.id, "main").getOrThrow()
            old.updateDraft("late speech")
            assertEquals("", old.state.value.draft)

            host.sessionModel("thread").updateDraft("keep this")
            val updated = host.archiveBotChat(bot.id, "side").getOrThrow()
            assertEquals("main", updated.allChats.first().id)
            val reused = host.botComposer(bot.id, "main")
            assertFalse(old === reused)
            assertEquals("", reused.state.value.draft)
            host.restoreBotChat(bot.id, "side").getOrThrow()
            assertEquals("keep this", host.sessionModel("thread").state.value.draft)
        }
        run(folder) { host ->
            assertEquals("", host.botComposer(bot.id, "main").state.value.draft)
            assertEquals("keep this", host.sessionModel("thread").state.value.draft)
        }
    }

    @Test
    fun `an unchanged answer for the last empty chat keeps the current draft`(@TempDir folder: File) {
        run(folder, channel().handle("bots.archiveChat") { YuyuJson.encodeToJsonElement(bot) }) { host ->
            val current = host.botComposer(bot.id, "main")
            current.updateDraft("still open")
            host.archiveBotChat(bot.id, "main").getOrThrow()
            assertEquals("still open", host.botComposer(bot.id, "main").state.value.draft)
        }
    }

    @Test
    fun `a draft that was emptied, or whose chat was deleted, does not come back`(@TempDir folder: File) {
        run(folder) { host ->
            host.botComposer(bot.id, "main").apply {
                updateDraft("Never mind")
                updateDraft("")
            }
            host.botComposer(bot.id, "gone").apply {
                updateDraft("Of a deleted chat")
                dispose()
            }
        }
        run(folder) { host ->
            assertFalse(host.botComposer(bot.id, "main").state.value.hasPayload)
            assertFalse(host.botComposer(bot.id, "gone").state.value.hasPayload)
        }
    }
}
