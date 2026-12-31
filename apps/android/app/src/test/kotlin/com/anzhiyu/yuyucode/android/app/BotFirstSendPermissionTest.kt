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
import com.anzhiyu.yuyucode.kit.model.BotModePick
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

    private fun pick(mode: String) =
        composer.pickPreSessionOption("mode", ConfigValue.Text(mode), "codex", options)

    private suspend fun timeoutThenChangeMode(): String {
        channel.handle("bots.sendChat") {
            sent.add(it)
            throw HostRpcException("timeout", "No answer")
        }
        pick("workspace-write")
        send()
        val original = requireNotNull(composer.state.value.pendingSend).requestId
        assertEquals(original, sent.single().str("requestId"))
        live = groupBot.copy(channels = mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.READ)))
        host.refreshBots().getOrThrow()
        pick("read-only")
        checks.clear()
        return original
    }

    @Test
    fun sessionAppearingDuringProcessingDoesNotStartASecondSend() = withDraft {
        val original = timeoutThenChangeMode()
        channel.respondJson("sessions.checkSend", """{"sent":false,"pending":true}""")
        channel.respondOk("sessions.queue")
        val session = host.sessionModel("new-session")
        composer.migrateDraftTo(session)
        session.send()
        assertFalse(channel.recorded.any { it.method == "sessions.queue" })
        assertEquals(original, session.state.value.pendingSend?.requestId)
        assertEquals("Original", session.state.value.draft)
        assertEquals(listOf(file), session.state.value.attachments)
        assertNull(session.openingRetry.value)
        channel.respondJson("sessions.checkSend", """{"sent":false}""")
        session.send()
        val prompt = requireNotNull(session.openingRetry.value)
        assertFalse(channel.recorded.any { it.method == "sessions.queue" })
        repeat(3) { session.answerOpeningRetry(prompt, true) }
        val queued = channel.recorded.single { it.method == "sessions.queue" }.params
        assertTrue(original != queued.str("requestId"))
        assertEquals(sent.single()["content"], queued["content"])
    }

    @Test
    fun missingReceiptRequiresConfirmationBeforeResending() = withDraft {
        val original = timeoutThenChangeMode()
        send()
        assertEquals(listOf(original), checks)
        assertEquals(1, sent.size)
        assertEquals(original, composer.state.value.pendingSend?.requestId)
        assertEquals(listOf(file), composer.state.value.attachments)
        val prompt = requireNotNull(composer.resend.value)
        composer.confirmResend(prompt)
        assertEquals(listOf(original, original), checks.take(2))
        assertEquals(2, sent.size)
        assertTrue(sent.last().str("requestId") != original)
        assertEquals("read-only", sent.last().obj("start").str("mode"))
        assertEquals(sent.first()["content"], sent.last()["content"])
        assertEquals("Original", sent.last().str("text"))
    }

    @Test
    fun lateSuccessClearsTheOriginalWithoutResending() = withDraft {
        val original = timeoutThenChangeMode()
        channel.handle("sessions.checkSend") {
            checks.add(it.str("requestId"))
            buildJsonObject { put("sent", true) }
        }
        send()
        assertNull(composer.state.value.pendingSend)
        assertEquals(listOf(original), checks)
        assertFalse(composer.state.value.hasPayload)
        assertEquals(1, sent.size)
    }

    @Test
    fun retryTapsShareOneReceiptCheckAndOneSend() = withDraft {
        val original = timeoutThenChangeMode()
        val checking = CompletableDeferred<Unit>()
        channel.handle("sessions.checkSend") {
            checks.add(it.str("requestId"))
            checking.await()
            buildJsonObject { put("sent", false) }
        }
        repeat(3) { send() }
        assertEquals(listOf(original), checks)
        checking.complete(Unit)
        assertEquals(1, sent.size)
        val prompt = requireNotNull(composer.resend.value)
        repeat(3) { composer.confirmResend(prompt) }
        assertEquals(2, sent.size)
        assertTrue(sent.last().str("requestId") != original)
    }

    @Test
    fun processingReceiptDoesNotAllowAnotherSend() = withDraft {
        val original = timeoutThenChangeMode()
        channel.handle("sessions.checkSend") {
            checks.add(it.str("requestId"))
            buildJsonObject { put("sent", false); put("pending", true) }
        }
        send()
        assertEquals(listOf(original), checks)
        assertEquals(1, sent.size)
        assertEquals(original, composer.state.value.pendingSend?.requestId)
        assertNull(composer.resend.value)
    }

    @Test
    fun successWhileConfirmingWinsOverTheRetry() = withDraft {
        timeoutThenChangeMode()
        send()
        val prompt = requireNotNull(composer.resend.value)
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        composer.confirmResend(prompt)
        assertFalse(composer.state.value.hasPayload)
        assertNull(composer.state.value.pendingSend)
        assertEquals(1, sent.size)
    }

    @Test
    fun unsupportedReceiptsRequireConfirmationAndRecheckDraft() = withDraft {
        val original = timeoutThenChangeMode()
        channel.fail("sessions.checkSend", "unknown_method")
        composer.checkPendingSends()
        send()
        val prompt = requireNotNull(composer.resend.value)
        composer.dismissResend(prompt)
        assertEquals(original, composer.state.value.pendingSend?.requestId)
        send()
        val next = requireNotNull(composer.resend.value)
        composer.updateDraft("Changed")
        composer.confirmResend(next)
        assertEquals(1, sent.size)
        assertEquals("Changed", composer.state.value.draft)
        composer.updateDraft("Original")
        send()
        composer.confirmResend(requireNotNull(composer.resend.value))
        assertEquals(2, sent.size)
        assertTrue(sent.last().str("requestId") != original)
    }

    private fun modeOptions(agent: String, key: String, mode: String) = listOf(
        AgentOptions(
            agentId = agent,
            config = listOf(
                ConfigOption(
                    id = key, name = "Permission", type = "select", category = ConfigOption.Category.MODE,
                    value = ConfigValue.Text(mode), choices = listOf(ConfigOption.Choice(mode, mode)),
                ),
            ),
        ),
    )

    @Test
    fun draftRoundTripRetainsTheAgentAndModeKey() = withDraft {
        val entry = modeOptions("droid", "autonomy_level", "spec")
        composer.selectPreSessionAgent("droid", groupBot, entry)
        composer.pickPreSessionOption("autonomy_level", ConfigValue.Text("spec"), "droid", entry)
        val saved = composer.state.value.toDraft()
        val restored = BotPreSessionState.of(YuyuJson.decodeFromString(
            SessionDraft.serializer(),
            YuyuJson.encodeToJsonElement(saved).toString(),
        ))
        assertEquals(BotModePick("droid", "autonomy_level"), restored.modePick)
        assertEquals(composer.state.value, restored)
    }

    private fun legacyDraft(agent: String, key: String, mode: String) = BotPreSessionState(
        draft = "Original", attachments = listOf(file), agentId = agent,
        preSessionPicks = mapOf(key to ConfigValue.Text(mode)),
    )

    @Test
    fun removedDroidOptionIsNeverAppliedAfterCreation() =
        withDraft(legacyDraft("droid", "autonomy_level", "spec")) {
            options = listOf(AgentOptions(agentId = "droid", config = emptyList()))
            host.refreshAgentOptions().getOrThrow()
            val before = composer.state.value
            send()
            assertTrue(sent.isEmpty())
            assertEquals(before, composer.state.value)
            assertTrue(buildBotChatStart(live, "droid", before.preSessionPicks, options).extraPostPicks.isEmpty())
        }

    @Test
    fun legacyQoderPickNeedsReselectionWhenTheKeyChanges() =
        withDraft(legacyDraft("qoder", "__mode", "default")) {
            options = modeOptions("qoder", "permission", "default")
            host.refreshAgentOptions().getOrThrow()
            val before = composer.state.value
            send()
            assertTrue(sent.isEmpty())
            assertEquals(before, composer.state.value)
            composer.pickPreSessionOption("permission", ConfigValue.Text("default"), "qoder", options)
            assertEquals(setOf("permission"), composer.state.value.preSessionPicks.keys)
            send()
            assertEquals("default", sent.single().obj("start").str("mode"))
        }

    @Test
    fun rememberedModeDoesNotFollowADifferentDefaultAgent() = withDraft(
        BotPreSessionState(
            draft = "Original", attachments = listOf(file),
            preSessionPicks = mapOf("__mode" to ConfigValue.Text("default")),
            modePick = BotModePick("qoder", "__mode"),
        ),
    ) {
        options = modeOptions("qoder-cn", "__mode", "default")
        live = groupBot.copy(agentId = "qoder-cn")
        host.refreshBots().getOrThrow()
        host.refreshAgentOptions().getOrThrow()
        send()
        assertTrue(sent.isEmpty())
        assertEquals(BotModePick("qoder", "__mode"), composer.state.value.modePick)
    }

    private suspend fun revokeMode() {
        options = modeOptions("codex", "mode", "read-only")
        host.refreshAgentOptions().getOrThrow()
    }

    private fun suggest() {
        composer.sendFirstChatMessage(groupBot, group.id, options, suggestion = "Suggestion")
    }

    @Test
    fun invalidSuggestionKeepsTextAndAttachment() = withDraft {
        pick("workspace-write")
        revokeMode()
        val before = composer.state.value
        suggest()
        assertTrue(sent.isEmpty())
        assertEquals(before, composer.state.value)
    }

    @Test
    fun suggestionHasNoEditorAttachmentAndMigratesTheDraft() = withDraft {
        suggest()
        val request = sent.single()
        assertEquals("Suggestion", request.str("text"))
        assertEquals(1, (request["content"] as kotlinx.serialization.json.JsonArray).size)
        val migrated = host.sessionModel("s").state.value
        assertEquals("Original", migrated.draft)
        assertEquals(listOf(file), migrated.attachments)
    }

    private suspend fun failFirstSend() {
        val sending = CompletableDeferred<Unit>()
        channel.handle("bots.sendChat") {
            sent.add(it)
            sending.await()
            throw HostRpcException("internal", "Refused")
        }
        pick("workspace-write")
        send()
        composer.updateDraft("Next")
        sending.complete(Unit)
        assertEquals(1, composer.state.value.unsent.size)
    }

    @Test
    fun retryPreservesTheFailedItemUntilItHasItsOwnValidMode() = withDraft {
        failFirstSend()
        revokeMode()
        val before = composer.state.value
        val id = before.unsent.single().id
        composer.retryUnsent(id)
        assertEquals(1, sent.size)
        assertEquals(before, composer.state.value)
        assertEquals(id, composer.retryModeId.value)
        composer.pickRetryMode(id, "codex", "mode", "read-only")
        val updated = composer.state.value
        assertEquals(before.preSessionPicks, updated.preSessionPicks)
        assertEquals(before.unsent, updated.unsent)
        assertEquals("Next", updated.draft)
        composer.retryUnsent(id)
        assertEquals(2, sent.size)
        assertEquals("read-only", sent.last().obj("start").str("mode"))
        assertEquals(sent.first()["content"], sent.last()["content"])
    }

    @Test
    fun sendNowRechecksTheGroupLimit() = withDraft {
        failFirstSend()
        live = groupBot.copy(channels = mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.READ)))
        host.refreshBots().getOrThrow()
        val before = composer.state.value
        composer.retryNextUnsent()
        assertEquals(1, sent.size)
        assertEquals(before, composer.state.value)
    }

    @Test
    fun retryChecksTheOriginalGroupEvenWhenAnotherUsesItsId() = withDraft {
        failFirstSend()
        live = groupBot.copy(chats = listOf(group.copy(channel = BotChatChannel("plugin:tg:bot", chatId = "other"))))
        host.refreshBots().getOrThrow()
        val before = composer.state.value
        composer.retryNextUnsent()
        assertEquals(1, sent.size)
        assertEquals(before, composer.state.value)
    }

    @Test
    fun uncertainFailedItemChecksReceiptBeforeReselecting() = withDraft {
        val gate = CompletableDeferred<Unit>()
        channel.handle("bots.sendChat") {
            sent.add(it)
            gate.await()
            throw HostRpcException("timeout", "No answer")
        }
        pick("workspace-write")
        send()
        composer.updateDraft("Next")
        gate.complete(Unit)
        revokeMode()
        val before = composer.state.value
        val id = before.unsent.single().id
        checks.clear()
        composer.retryNextUnsent()
        assertEquals(listOf(sent.single().str("requestId")), checks)
        assertEquals(before, composer.state.value)
        assertEquals(id, composer.retryModeId.value)
        assertNull(composer.resend.value)
        composer.pickRetryMode(id, "codex", "mode", "read-only")
        composer.retryUnsent(id)
        val prompt = requireNotNull(composer.resend.value)
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        composer.confirmResend(prompt)
        assertTrue(composer.state.value.unsent.isEmpty())
        assertEquals("Next", composer.state.value.draft)
        assertEquals(1, sent.size)
    }

    @Test
    fun repeatingAnUncertainSuggestionDoesNotBypassItsReceipt() = withDraft {
        channel.handle("bots.sendChat") {
            sent.add(it)
            throw HostRpcException("timeout", "No answer")
        }
        channel.respondJson("sessions.checkSend", """{"sent":false,"pending":true}""")
        suggest()
        suggest()
        assertEquals(1, sent.size)
        assertEquals(sent.single().str("requestId"), composer.state.value.unsent.single().send?.requestId)
        assertEquals("Original", composer.state.value.draft)
    }
}
