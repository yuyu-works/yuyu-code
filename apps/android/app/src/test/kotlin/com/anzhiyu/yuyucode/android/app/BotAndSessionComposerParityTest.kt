package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import java.nio.file.Files
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkExecutionLevel
import com.anzhiyu.yuyucode.android.ui.composer.formatPendingSwitchConfigSummary
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotChannelBinding
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatChannel
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import com.anzhiyu.yuyucode.kit.model.PromptSuggestion
import com.anzhiyu.yuyucode.kit.model.ProviderEndpoints
import com.anzhiyu.yuyucode.kit.model.ProviderModel
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.SideChatEntry
import com.anzhiyu.yuyucode.kit.model.SideChatRoute
import com.anzhiyu.yuyucode.kit.model.SideChatView
import com.anzhiyu.yuyucode.kit.model.SlashCommand
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class BotAndSessionComposerParityTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    private fun claudeOptions(): AgentOptions = AgentOptions(
        agentId = "claude-code",
        config = listOf(
            ConfigOption(
                id = "model",
                name = "Model",
                category = ConfigOption.Category.MODEL,
                type = "select",
                value = ConfigValue.Text("claude-sonnet-4-6"),
                choices = listOf(
                    ConfigOption.Choice("claude-sonnet-4-6", "Sonnet 4.6"),
                    ConfigOption.Choice("claude-opus-4-6", "Opus 4.6"),
                ),
            ),
            ConfigOption(
                id = "thought_level",
                name = "Thinking",
                category = ConfigOption.Category.THOUGHT_LEVEL,
                type = "select",
                value = ConfigValue.Text("medium"),
                choices = listOf(
                    ConfigOption.Choice("low", "Low"),
                    ConfigOption.Choice("medium", "Medium"),
                    ConfigOption.Choice("high", "High"),
                ),
            ),
            ConfigOption(
                id = "mode",
                name = "Permission mode",
                category = ConfigOption.Category.MODE,
                type = "select",
                value = ConfigValue.Text("default"),
                choices = listOf(
                    ConfigOption.Choice("default", "Ask"),
                    ConfigOption.Choice("acceptEdits", "Auto-edit"),
                    ConfigOption.Choice("bypassPermissions", "Full access"),
                ),
            ),
        ),
    )

    private fun codexOptions(): AgentOptions = AgentOptions(
        agentId = "codex",
        config = listOf(
            ConfigOption(
                id = "model",
                name = "Model",
                category = ConfigOption.Category.MODEL,
                type = "select",
                value = ConfigValue.Text("gpt-5.4"),
                choices = listOf(
                    ConfigOption.Choice("gpt-5.4", "GPT-5.4"),
                    ConfigOption.Choice("gpt-5.3-codex", "GPT-5.3 Codex"),
                    ConfigOption.Choice("o3-mini", "o3-mini"),
                ),
            ),
            ConfigOption(
                id = "reasoning_effort",
                name = "Reasoning",
                category = ConfigOption.Category.THOUGHT_LEVEL,
                type = "select",
                value = ConfigValue.Text("medium"),
                choices = listOf(
                    ConfigOption.Choice("low", "Low"),
                    ConfigOption.Choice("medium", "Medium"),
                    ConfigOption.Choice("high", "High"),
                ),
            ),
            ConfigOption(
                id = "mode",
                name = "Permission mode",
                category = ConfigOption.Category.MODE,
                type = "select",
                value = ConfigValue.Text("agent"),
                choices = listOf(
                    ConfigOption.Choice("read-only", "Read-only"),
                    ConfigOption.Choice("workspace-write", "Auto-edit"),
                    ConfigOption.Choice("agent-full-access", "Full access"),
                ),
            ),
        ),
        noLevels = listOf("o3-mini"),
        remembered = mapOf(
            "model" to ConfigValue.Text("gpt-5.4"),
            "reasoning_effort" to ConfigValue.Text("high"),
        ),
    )

    @Test
    fun `Kimi preserves the reported mode and sends only an explicit pick`() {
        val bot = BotView(id = "b", name = "Bot", agentId = "kimi~work", chatLevel = BotGrantLevel.COMMANDS)
        val mode = ConfigOption(
            id = "mode",
            name = "Mode",
            category = ConfigOption.Category.MODE,
            type = "select",
            value = ConfigValue.Text("yolo"),
            choices = listOf(ConfigOption.Choice("yolo", "YOLO"), ConfigOption.Choice("auto", "Auto")),
        )
        val options = listOf(AgentOptions(agentId = bot.agentId, config = listOf(mode)))
        assertEquals(mode, resolveBotModeOption(bot, null, emptyList(), options))
        assertNull(buildBotChatStart(bot, bot.agentId, emptyMap(), options).start)
        for (value in listOf("auto", "yolo")) {
            val live = mode.copy(value = ConfigValue.Text(value))
            assertEquals(BotGrantLevel.FULL, resolveBotWorkExecutionLevel(bot.agentId, null, listOf(live)))
            val request = BotRequest(id = "r", botId = bot.id, agentId = bot.agentId, level = BotGrantLevel.FULL)
            assertEquals(BotGrantLevel.FULL, resolveBotWorkExecutionLevel(bot.agentId, request, listOf(live)))
            assertEquals(
                BotGrantLevel.WRITE,
                resolveBotWorkExecutionLevel(bot.agentId, request.copy(level = BotGrantLevel.WRITE), listOf(live)),
            )
            assertEquals(live, resolveBotModeOption(bot, null, listOf(live), options))
            val picks = mapOf(mode.id to live.value)
            assertEquals(value, buildBotChatStart(bot, bot.agentId, picks, options).start?.mode)
        }
    }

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

    private fun sessionSnapshotJson(
        sessionId: String,
        agentId: String,
        origin: SessionOrigin = SessionOrigin.USER,
        bot: BotSessionRef? = null,
        suggestion: String? = null,
        config: List<ConfigOption> = emptyList(),
        sideChat: SideChatView? = null,
        commands: List<SlashCommand> = emptyList(),
        status: SessionStatus = SessionStatus.READY,
    ): JsonObject {
        val view = SessionView(
            id = sessionId,
            agentId = agentId,
            projectPath = "/work/demo",
            status = status,
            title = "Demo Session",
            config = config,
            origin = origin,
            bot = bot,
            suggestion = suggestion,
            sideChat = sideChat,
            commands = commands,
        )
        return buildJsonObject {
            put("session", YuyuJson.encodeToJsonElement(view))
            put("entries", buildJsonArray {})
            put("seq", 1)
        }
    }

    @Test
    fun `first send requires the picked agents current mode option and choice`() = runBlocking {
        val bot = BotView(id = "b", name = "Dev", agentId = "codex", chatLevel = BotGrantLevel.READ)
        var live = bot
        val pick = ConfigValue.Text("danger-full-access-ask")
        val codex = codexOptions()
        val full = codex.copy(config = codex.config.map {
            if (it.id == "mode") it.copy(choices = it.choices.orEmpty() + ConfigOption.Choice(pick.value, "Ask")) else it
        })
        val other = full.copy(agentId = "codex~other")
        val original = listOf(full, other)
        var options = original
        val sent = mutableListOf<JsonObject>()
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(live))) }
            .handle("agents.options") { YuyuJson.encodeToJsonElement(options) }
            .handle("bots.sendMain") {
                sent.add(it)
                YuyuJson.parseToJsonElement("""{"sessionId":"s","bot":{"id":"b","name":"Dev"}}""")
            }
        val host = sampleHost(channel)
        val controller = BotComposerController(botId = bot.id, host = host)
        try {
            host.refreshBots()
            host.refreshAgentOptions()
            controller.updateDraft("Review")
            controller.pickPreSessionOption("mode", pick, bot.agentId, original)
            val before = controller.state.value
            for (entries in listOf(
                listOf(codex, other),
                listOf(full.copy(config = full.config.filterNot { it.id == "mode" }), other),
                listOf(other),
                original,
            )) {
                options = entries
                if (entries == original) live = bot.copy(agentId = other.agentId)
                host.refreshAgentOptions()
                host.refreshBots()
                var error: String? = null
                controller.sendFirstMessage(bot, original, onFailure = { error = it })
                assertTrue(error.orEmpty().contains("permission mode"))
                assertTrue(sent.isEmpty())
                assertEquals(before, controller.state.value)
            }
            controller.selectPreSessionAgent("codex", live, original)
            controller.pickPreSessionOption("mode", pick, "codex", original)
            controller.sendFirstMessage(live, original)
            val start = sent.single().obj("start")
            assertEquals("codex", start.str("agentId"))
            assertEquals(pick.value, start.str("mode"))
        } finally {
            controller.dispose()
            host.stop()
        }
    }

    @Test
    fun `first send rechecks Droid after the version arrives and preserves the restored draft`() = runBlocking {
        val key = "plugin:tg:bot"
        val group = BotChat(id = "g", kind = BotChatKind.CHANNEL, channel = BotChatChannel(key, chatId = "g"))
        val bot = BotView(
            id = "b", name = "Dev", chats = listOf(group),
            channels = mapOf(key to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.READ)),
        )
        val droid = codexOptions().copy(
            agentId = "droid",
            config = codexOptions().config.map { option ->
                if (option.id != "mode") option else option.copy(
                    value = ConfigValue.Text("normal"),
                    choices = listOf("normal", "spec").map { ConfigOption.Choice(it, it) },
                )
            },
        )
        val options = listOf(droid, codexOptions())
        val sent = mutableListOf<JsonObject>()
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(options) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .fail("host.info", "unavailable")
            .handle("bots.sendChat") {
                sent.add(it)
                YuyuJson.parseToJsonElement("""{"sessionId":"s","bot":{"id":"b","name":"Dev"}}""")
            }
        val folder = Files.createTempDirectory("bot-mode").toFile()
        val host = sampleHost(channel, drafts = DraftStore(folder = folder, delayMillis = 0L))
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            assertNull(host.state.value.effectiveVersion)
            val draftKey = "bot-chat/b/g"
            val file = Attachment(id = "file", type = "file", name = "file.txt", mimeType = "text/plain", size = 4)
            val saved = BotPreSessionState(
                draft = "Review the spec", attachments = listOf(file), agentId = "droid",
                preSessionPicks = mapOf(
                    "model" to ConfigValue.Text("gpt-5.4"),
                    "reasoning_effort" to ConfigValue.Text("high"),
                    "mode" to ConfigValue.Text("spec"),
                ),
            )
            host.saveDraft(draftKey, saved.toDraft())
            val controller = BotComposerController(botId = bot.id, host = host, draftKey = draftKey)
            try {
                controller.pickPreSessionOption("mode", ConfigValue.Text("spec"), "droid", options)
                val before = controller.state.value
                assertEquals(saved.copy(modePick = BotPreSessionState.ModePick("droid", "mode")), before)
                assertEquals(ConfigValue.Text("spec"), resolveBotModeOption(
                    bot, group, emptyList(), options, before.preSessionPicks, before.agentId,
                )?.value)
                channel.respondJson("host.info", """{"name":"Studio","version":"0.2.18","system":"macOS","updates":false}""")
                host.refreshUpdateStatus()
                assertEquals("0.2.18", host.state.value.effectiveVersion)
                var error: String? = null
                controller.sendFirstChatMessage(bot, "g", options, onFailure = { error = it })
                assertTrue(sent.isEmpty())
                assertTrue(error.orEmpty().contains("permission mode"))
                assertEquals(before, controller.state.value)
                assertEquals(saved.toDraft(), host.readDraft(draftKey))
                controller.selectPreSessionAgent("codex", bot, options)
                controller.pickPreSessionOption("mode", ConfigValue.Text("read-only"), "codex", options)
                controller.sendFirstChatMessage(bot, "g", options)
                val start = sent.single().obj("start")
                assertEquals("read-only", start.str("mode"))
                assertEquals("codex", start.str("agentId"))
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
            folder.deleteRecursively()
        }
    }

    @Test
    fun `first send checks the effective level only for outside groups`() = runBlocking {
        val key = "plugin:tg:bot"
        val link = BotChatChannel(key, chatId = "g")
        val group = BotChat(id = "g", kind = BotChatKind.CHANNEL, channel = link, level = BotGrantLevel.READ)
        val open = group.copy(level = BotGrantLevel.FULL)
        val bot = BotView(
            id = "b", name = "Dev", agentId = "codex", chatLevel = BotGrantLevel.READ, chats = listOf(open),
            channels = mapOf(key to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.FULL)),
        )
        val options = listOf(codexOptions())
        val sent = mutableListOf<JsonObject>()
        var live = bot
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(live))) }
            .handle("agents.options") { YuyuJson.encodeToJsonElement(options) }
            .handle("bots.sendChat") {
                sent.add(it)
                YuyuJson.parseToJsonElement("""{"sessionId":"s","bot":{"id":"b","name":"Dev"}}""")
            }
        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            val direct = group.copy(channel = link.copy(direct = true))
            val personal = BotChat(id = "g", kind = BotChatKind.USER, level = BotGrantLevel.READ)
            for (chat in listOf(group, direct, personal, open)) {
                val controller = BotComposerController(botId = bot.id, host = host)
                try {
                    sent.clear()
                    live = bot
                    host.refreshBots()
                    controller.updateDraft("Review")
                    controller.pickPreSessionOption("mode", ConfigValue.Text("workspace-write"), "codex", options)
                    live = bot.copy(chats = listOf(chat))
                    host.refreshBots()
                    assertEquals(BotGrantLevel.FULL, live.chatCeiling(chat))
                    var error: String? = null
                    controller.sendFirstChatMessage(bot, "g", options, onFailure = { error = it })
                    if (chat == group) {
                        assertTrue(sent.isEmpty())
                        assertTrue(error.orEmpty().contains("permission mode"))
                        assertEquals("Review", controller.state.value.draft)
                    } else {
                        assertEquals("workspace-write", sent.single().obj("start").str("mode"))
                    }
                } finally {
                    controller.dispose()
                }
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a changed entry limit and an unanswered first message keep their original drafts`() = runBlocking {
        val key = "plugin:tg:bot"
        val group = BotChat(id = "g", kind = BotChatKind.CHANNEL, channel = BotChatChannel(key, chatId = "g"))
        val open = BotView(
            id = "b", name = "Dev", chats = listOf(group),
            channels = mapOf(key to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.FULL)),
        )
        var live = open
        var options = listOf(codexOptions())
        val requests = mutableListOf<JsonObject>()
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(options) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(live))) }
            .handle("bots.sendChat") {
                requests.add(it)
                throw HostRpcException("timeout", "No answer")
            }
        val host = sampleHost(channel)
        val controller = BotComposerController(botId = open.id, host = host)
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            controller.updateDraft("Keep me")
            controller.selectPreSessionAgent("codex", open, options)
            controller.pickPreSessionOption("mode", ConfigValue.Text("workspace-write"), "codex", options)
            live = open.copy(channels = mapOf(key to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.READ)))
            host.refreshBots()
            controller.sendFirstChatMessage(open, "g", options)
            assertTrue(requests.isEmpty())
            assertEquals("Keep me", controller.state.value.draft)
            live = open
            host.refreshBots()
            controller.sendFirstChatMessage(open, "g", options)
            val pending = requireNotNull(controller.state.value.pendingSend)
            assertTrue(pending.unsure)
            controller.sendFirstChatMessage(open, "g", options)
            assertEquals(2, requests.size)
            assertEquals(pending.requestId, requests.last().str("requestId"))
            options = options.map { entry ->
                entry.copy(config = entry.config.map { option ->
                    if (option.category != ConfigOption.Category.MODE) option else option.copy(
                        choices = option.choices.orEmpty().filterNot { it.value == "workspace-write" },
                    )
                })
            }
            host.refreshAgentOptions().getOrThrow()
            controller.sendFirstChatMessage(open, "g", options)
            assertEquals(2, requests.size)
            assertEquals(pending, controller.state.value.pendingSend)
            controller.pickPreSessionOption("mode", ConfigValue.Text("read-only"), "codex", options)
            controller.sendFirstChatMessage(open, "g", options)
            assertEquals(3, requests.size)
            val retry = requests.last()
            assertEquals("read-only", retry.obj("start").str("mode"))
            assertEquals("Keep me", retry.str("text"))
            assertTrue(!retry.str("requestId").isNullOrBlank() && retry.str("requestId") != pending.requestId)
        } finally {
            controller.dispose()
            host.stop()
        }
    }

    @Test
    fun `a Bot suggestion sends only its text and carries the draft and file into the session`() = runBlocking {
        val bot = BotView(id = "b", name = "Dev")
        val file = Attachment(id = "file", type = "file", name = "file.txt", mimeType = "text/plain", size = 4)
        val requests = mutableListOf<JsonObject>()
        val channel = FixtureChannel()
            .handle("attachments.add") { YuyuJson.encodeToJsonElement(file) }
            .handle("bots.sendChat") {
                requests.add(it)
                YuyuJson.parseToJsonElement("""{"sessionId":"s","bot":{"id":"b","name":"Dev"}}""")
            }
        val host = sampleHost(channel)
        val controller = BotComposerController(botId = bot.id, host = host)
        try {
            controller.updateDraft("Original")
            controller.attachNow { Triple("file".toByteArray(), "text/plain", "file.txt") }
            assertEquals(listOf(file), controller.state.value.attachments)
            controller.sendFirstChatMessage(bot, "main", emptyList(), suggestion = "Suggestion")
            val request = requests.single()
            assertEquals("Suggestion", request.str("text"))
            assertEquals(1, (request["content"] as kotlinx.serialization.json.JsonArray).size)
            val migrated = host.sessionModel("s").state.value
            assertEquals("Original", migrated.draft)
            assertEquals(listOf(file), migrated.attachments)
        } finally {
            controller.dispose()
            host.stop()
        }
    }

    @Test
    fun `Bot pre-session agent override resets stale picks and sends BotChatStart on both sendMain and sendChat`() = runBlocking {
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            model = "claude-opus-4-6",
            effort = "high",
            chatLevel = BotGrantLevel.WRITE,
            chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = null)),
        )
        val allAgentOptions = listOf(claudeOptions(), codexOptions())
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .respondJson(
                "bots.sendMain",
                """{"sessionId":"sess-main-1","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-main-1"}}""",
            )
            .respondJson(
                "bots.sendChat",
                """{"sessionId":"sess-chat-1","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code"}}""",
            )
        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            host.refreshBots()

            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                // Stage Claude-specific picks first
                controller.pickPreSessionOption("model", ConfigValue.Text("claude-sonnet-4-6"), "claude-code", allAgentOptions)
                controller.pickPreSessionOption("thought_level", ConfigValue.Text("low"), "claude-code", allAgentOptions)
                assertEquals(2, controller.state.value.preSessionPicks.size)

                // Switch pre-session agent to Codex: clears incompatible Claude picks
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                assertEquals("codex", controller.state.value.agentId)
                assertTrue(controller.state.value.preSessionPicks.isEmpty())

                // Options & label follow Codex (never leaking bot's Claude model/effort)
                val resolved = resolveBotComposerOptions(
                    bot = bot,
                    sessionOptions = emptyList(),
                    agentOptions = allAgentOptions,
                    preSessionPicks = controller.state.value.preSessionPicks,
                    preSessionAgentId = controller.state.value.agentId,
                )
                assertEquals(
                    "GPT-5.4",
                    resolveBotActiveModelLabel(bot, resolved, agentDisplayName = "Codex", effectiveAgentId = "codex"),
                )
                val resolvedMode = resolveBotModeOption(
                    bot = bot,
                    chat = bot.chats!!.first(),
                    sessionOptions = emptyList(),
                    agentOptions = allAgentOptions,
                    preSessionPicks = controller.state.value.preSessionPicks,
                    preSessionAgentId = controller.state.value.agentId,
                )
                assertEquals(ConfigValue.Text("workspace-write"), resolvedMode?.value)

                // Customize Codex model & effort, then send via bots.sendMain
                controller.pickPreSessionOption("model", ConfigValue.Text("gpt-5.3-codex"), "codex", allAgentOptions)
                controller.pickPreSessionOption("reasoning_effort", ConfigValue.Text("low"), "codex", allAgentOptions)
                controller.updateDraft("Deploy staging")

                var sentMainSessionId: String? = null
                controller.sendFirstMessage(
                    bot = bot,
                    agentOptions = allAgentOptions,
                    onSuccess = { sentMainSessionId = it },
                )
                assertEquals("sess-main-1", sentMainSessionId)
                assertEquals("bots.sendMain", channel.lastRequest?.method)
                val mainStart = channel.lastRequest?.params?.obj("start")
                assertNotNull(mainStart)
                assertEquals("codex", mainStart!!.str("agentId"))
                assertEquals("gpt-5.3-codex", mainStart.str("model"))
                assertEquals("low", mainStart.str("effort"))
                assertNull(controller.state.value.agentId)
                assertTrue(controller.state.value.preSessionPicks.isEmpty())

                // Agent-only override (no explicit model pick) still forwards start.agentId on bots.sendChat
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.updateDraft("Check logs")
                var sentChatSessionId: String? = null
                controller.sendFirstChatMessage(
                    bot = bot,
                    chatId = "main",
                    agentOptions = allAgentOptions,
                    onSuccess = { sentChatSessionId = it },
                )
                assertEquals("sess-chat-1", sentChatSessionId)
                assertEquals("bots.sendChat", channel.lastRequest?.method)
                val chatStart = channel.lastRequest?.params?.obj("start")
                assertNotNull(chatStart)
                assertEquals("codex", chatStart!!.str("agentId"))
                assertNull(chatStart.str("model"))
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `SessionModel stages target agent model and effort, prunes incompatible effort, and sends options in switchAgent`() = runBlocking {
        val allAgentOptions = listOf(claudeOptions(), codexOptions())
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") {
                sessionSnapshotJson(
                    sessionId = "s-switch",
                    agentId = "claude-code",
                    config = claudeOptions().config,
                )
            }
            .respondOk("sessions.switchAgent")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            val model = host.sessionModel("s-switch")
            model.open()

            // Staging Codex seeds its remembered model + effort without mutating live Claude config
            model.stageAgentSwitch("codex")
            assertEquals("codex", model.state.value.pendingSwitchAgentId)
            assertEquals(ConfigValue.Text("gpt-5.4"), model.state.value.pendingSwitchOptions["model"])
            assertEquals(ConfigValue.Text("high"), model.state.value.pendingSwitchOptions["reasoning_effort"])
            assertEquals(
                ConfigValue.Text("claude-sonnet-4-6"),
                model.state.value.configOptions.first { it.id == "model" }.value,
            )
            val resolvedInitial = resolvePendingSwitchOptions(
                "codex",
                model.state.value.pendingSwitchOptions,
                host.state.value.agentOptions,
            )
            assertEquals("GPT-5.4 · High", formatPendingSwitchConfigSummary(resolvedInitial))

            // Picking a model in noLevels prunes incompatible reasoning_effort
            model.setPendingSwitchOption("model", ConfigValue.Text("o3-mini"))
            assertEquals(ConfigValue.Text("o3-mini"), model.state.value.pendingSwitchOptions["model"])
            assertFalse("reasoning_effort" in model.state.value.pendingSwitchOptions)

            // Picking GPT-5.3 Codex + low effort updates pendingSwitchOptions cleanly
            model.setPendingSwitchOption("model", ConfigValue.Text("gpt-5.3-codex"))
            model.setPendingSwitchOption("reasoning_effort", ConfigValue.Text("low"))
            val resolvedUpdated = resolvePendingSwitchOptions(
                "codex",
                model.state.value.pendingSwitchOptions,
                host.state.value.agentOptions,
            )
            assertEquals("GPT-5.3 Codex · Low", formatPendingSwitchConfigSummary(resolvedUpdated))

            // Sending passes pendingSwitchOptions to sessions.switchAgent and clears pending switch state
            model.updateDraft("Continue refactor with Codex")
            model.send()

            val switchReq = channel.recorded.last { it.method == "sessions.switchAgent" }
            assertEquals("codex", switchReq.params.str("agentId"))
            val wireOptions = switchReq.params.obj("options")
            assertNotNull(wireOptions)
            assertEquals("gpt-5.3-codex", wireOptions!!.str("model"))
            assertEquals("low", wireOptions.str("reasoning_effort"))
            assertNull(model.state.value.pendingSwitchAgentId)
            assertTrue(model.state.value.pendingSwitchOptions.isEmpty())

            // Re-staging then picking original session agent cancels pending switch & options
            model.stageAgentSwitch("codex")
            assertNotNull(model.state.value.pendingSwitchAgentId)
            model.stageAgentSwitch("claude-code")
            assertNull(model.state.value.pendingSwitchAgentId)
            assertTrue(model.state.value.pendingSwitchOptions.isEmpty())
            model.close()
        } finally {
            host.stop()
        }
    }

    @Test
    fun `Bot drafts route btw to the active side chat without queueing or steering`() = runBlocking {
        fun snapshot(sid: String, answer: Boolean = false): JsonObject {
            val reply = SideChatEntry(
                id = "answer",
                question = "first\nsecond",
                agentId = "codex",
                route = SideChatRoute.CODEX,
                status = SideChatEntry.Status.ANSWERED,
                answer = "Side reply",
            )
            return sessionSnapshotJson(
                sessionId = sid,
                agentId = "codex",
                origin = if (sid == "work") SessionOrigin.BOT_WORK else SessionOrigin.BOT_MAIN,
                status = if (sid.startsWith("session-")) SessionStatus.RUNNING else SessionStatus.READY,
                sideChat = if (sid == "legacy") null else SideChatView(
                    SideChatRoute.CODEX,
                    entries = if (answer) listOf(reply) else emptyList(),
                ),
                commands = when (sid) {
                    "agent" -> listOf(SlashCommand("btw", "Agent command"))
                    "prefixed" -> listOf(SlashCommand("/btw", "Agent command"))
                    else -> emptyList()
                },
            )
        }
        val channel = FixtureChannel()
            .respondOk("sessions.watch")
            .respondOk("sessions.unwatch")
            .handle("sessions.open") { snapshot(it.str("sessionId")!!) }
            .handle("sessions.snapshot") { snapshot(it.str("sessionId")!!, answer = true) }
            .respondOk("sessions.queue")
            .respondOk("sessions.steer")
            .handle("sessions.sideAsk") { params ->
                if (params.str("question") == "refuse") throw HostRpcException("internal", "Busy")
                JsonNull
            }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }
        val host = sampleHost(channel)
        try {
            for (kind in listOf(BotChatKind.MAIN, BotChatKind.USER)) {
                val chat = BotChat("chat", kind, sessionId = "session-${kind.name}")
                val model = host.sessionModel(chat.sessionId!!)
                model.open()
                model.updateDraft(" /btw  first\nsecond ")
                assertEquals(BotDraftRoute.SIDE, model.sendBotDraft(chat, steerNow = true))
                val ask = channel.recorded.last { it.method == "sessions.sideAsk" }
                assertEquals(chat.sessionId, ask.params.str("sessionId"))
                assertEquals("first\nsecond", ask.params.str("question"))
                assertEquals("", model.state.value.draft)

                assertEquals("Side reply", model.state.value.sideChat?.entries?.single()?.answer)
                assertTrue(model.state.value.entries.isEmpty())

                model.updateDraft("/btw ")
                assertEquals(BotDraftRoute.SIDE, model.sendBotDraft(chat, steerNow = false))
                assertEquals("", model.state.value.draft)
                assertEquals(1, channel.recorded.count {
                    it.method == "sessions.sideAsk" && it.params.str("sessionId") == chat.sessionId
                })
                model.updateDraft("/btw refuse")
                assertEquals(BotDraftRoute.SIDE, model.sendBotDraft(chat, steerNow = false))
                assertEquals("/btw refuse", model.state.value.draft)
                model.close()
            }
            assertTrue(channel.recorded.none { it.method == "sessions.queue" || it.method == "sessions.steer" })

            for (sid in listOf("legacy", "agent", "prefixed", "channel", "work", "prefix")) {
                val kind = if (sid == "channel") BotChatKind.CHANNEL else BotChatKind.USER
                val model = host.sessionModel(sid)
                model.open()
                if (sid == "prefixed") assertEquals("btw", model.state.value.agentBtw?.name)
                model.updateDraft(if (sid == "prefix") "/btwx question" else "/btw question")
                val chat = BotChat("chat", kind, sessionId = sid)
                assertEquals(BotDraftRoute.MAIN, model.sendBotDraft(chat, steerNow = false))
                assertEquals(sid, channel.recorded.last { it.method == "sessions.queue" }.params.str("sessionId"))
                model.close()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `SessionModel routes leading @handle in regular session to bots handoff and ignores bot_main`() = runBlocking {
        val opsBot = BotView(id = "bot-ops", name = "Ops", handle = "ops")
        var failNextHandoff = false
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(opsBot))) }
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") { params ->
                val sid = params.str("sessionId")!!
                if (sid == "s-bot-main") {
                    sessionSnapshotJson(
                        sessionId = sid,
                        agentId = "claude-code",
                        origin = SessionOrigin.BOT_MAIN,
                        bot = BotSessionRef(botId = "bot-ops", botName = "Ops", role = BotSessionRef.Role.MAIN),
                    )
                } else {
                    sessionSnapshotJson(sessionId = sid, agentId = "claude-code")
                }
            }
            .handle("bots.handoff") {
                if (failNextHandoff) throw HostRpcException("internal", "Bot busy")
                buildJsonObject {
                    put("botSessionId", "s-bot-main")
                    put("entryId", "ent-h1")
                }
            }
            .respondOk("sessions.queue")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            host.refreshBots()

            // 1. Regular session: leading @ops strips prefix, sends bots.handoff, clears draft
            val userSession = host.sessionModel("s-user")
            userSession.open()
            userSession.updateDraft("@ops run nightly checks")
            userSession.send()

            val handoffReq = channel.recorded.last { it.method == "bots.handoff" }
            assertEquals("bot-ops", handoffReq.params.str("botId"))
            assertEquals("s-user", handoffReq.params.str("sessionId"))
            assertEquals("run nightly checks", handoffReq.params.str("text"))
            assertEquals("Demo Session", handoffReq.params.str("contextSummary"))
            assertEquals("", userSession.state.value.draft)
            assertTrue(channel.recorded.none { it.method == "sessions.queue" })

            // 2. Empty body after @ops does NOT fall through to sessions.queue
            userSession.updateDraft("@ops   ")
            userSession.send()
            assertTrue(channel.recorded.none { it.method == "sessions.queue" })

            // 3. Failed handoff restores the original draft
            failNextHandoff = true
            userSession.updateDraft("@ops retry deployment")
            userSession.send()
            assertEquals("@ops retry deployment", userSession.state.value.draft)
            userSession.close()

            // 4. Bot main session does NOT hijack @ops into bots.handoff
            failNextHandoff = false
            val botMainSession = host.sessionModel("s-bot-main")
            botMainSession.open()
            botMainSession.updateDraft("@ops echo hello")
            botMainSession.send()
            val promptReq = channel.recorded.last { it.method == "sessions.queue" }
            assertEquals("s-bot-main", promptReq.params.str("sessionId"))
            botMainSession.close()
        } finally {
            host.stop()
        }
    }

    @Test
    fun `active Bot chat SessionModel surfaces suggestion, hides on dismiss and send, and gates visibility`() = runBlocking {
        val channel = FixtureChannel()
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") {
                sessionSnapshotJson(
                    sessionId = "s-bot-sug",
                    agentId = "claude-code",
                    origin = SessionOrigin.BOT_MAIN,
                    bot = BotSessionRef(botId = "bot-ops", botName = "Ops", role = BotSessionRef.Role.MAIN),
                    suggestion = "Check the latest CI failures on dev",
                )
            }
            .respondOk("sessions.queue")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            val botSession = host.sessionModel("s-bot-sug")
            botSession.open()

            // Suggestion surfaces when idle with empty draft
            assertEquals("Check the latest CI failures on dev", botSession.state.value.activeSuggestion)
            assertTrue(
                PromptSuggestion.canDisplay(
                    PromptSuggestion.VisibilityInput(
                        suggestion = botSession.state.value.activeSuggestion,
                        draftText = botSession.state.value.draft,
                        hasAttachments = false,
                        isRunning = false,
                        isDisabled = false,
                        hasPendingRequests = false,
                        isHeldOut = false,
                        isSwitchingAgent = false,
                    ),
                ),
            )

            // Typing or staging an agent switch suppresses visibility
            assertFalse(
                PromptSuggestion.canDisplay(
                    PromptSuggestion.VisibilityInput(
                        suggestion = botSession.state.value.activeSuggestion,
                        draftText = "",
                        hasAttachments = false,
                        isRunning = false,
                        isDisabled = false,
                        hasPendingRequests = false,
                        isHeldOut = false,
                        isSwitchingAgent = true,
                    ),
                ),
            )

            // Dismissing hides the current suggestion
            botSession.dismissSuggestion()
            assertNull(botSession.state.value.activeSuggestion)

            // Accepting + sending a fresh suggestion hides it after send completes
            val freshChannel = FixtureChannel()
                .handle("sessions.watch") { JsonNull }
                .handle("sessions.open") {
                    sessionSnapshotJson(
                        sessionId = "s-bot-sug-2",
                        agentId = "claude-code",
                        origin = SessionOrigin.BOT_MAIN,
                        suggestion = "Summarize open PRs",
                    )
                }
                .respondOk("sessions.queue")
                .handle("sessions.context") { JsonNull }
                .handle("workflows.suggestions") { buildJsonArray {} }
                .handle("browser.tabs") { buildJsonArray {} }
            val host2 = sampleHost(freshChannel)
            try {
                val botSession2 = host2.sessionModel("s-bot-sug-2")
                botSession2.open()
                assertEquals("Summarize open PRs", botSession2.state.value.activeSuggestion)
                botSession2.sendSuggestion("Summarize open PRs")
                assertNull(botSession2.state.value.activeSuggestion)
                assertEquals("sessions.queue", freshChannel.recorded.last { it.method == "sessions.queue" }.method)
                botSession2.close()
            } finally {
                host2.stop()
            }
            botSession.close()
        } finally {
            host.stop()
        }
    }

    @Test
    fun `BotComposerController migrates pre-session draft, attachments, and in-flight uploads on first send success`() = runBlocking {
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = null)),
        )
        val sendChatGate = CompletableDeferred<Unit>()
        val secondUploadGate = CompletableDeferred<Unit>()
        var uploadCounter = 0
        val tempDir = Files.createTempDirectory("kettu-bot-draft-migrate").toFile()
        val draftStore = DraftStore(folder = tempDir, delayMillis = 0L)
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("bots.sendChat") {
                sendChatGate.await()
                YuyuJson.parseToJsonElement(
                    """{"sessionId":"sess-chat-new","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-chat-new","chats":[{"id":"main","kind":"main","sessionId":"sess-chat-new"}]}}""",
                )
            }
            .handle("attachments.add") { params ->
                uploadCounter += 1
                val name = params.obj("source")?.str("name") ?: "file-$uploadCounter.txt"
                if (uploadCounter == 2) {
                    secondUploadGate.await()
                }
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-$uploadCounter",
                        type = "file",
                        name = name,
                        mimeType = "text/plain",
                        size = 4,
                    ),
                )
            }
            .respondOk("attachments.remove")

        val host = sampleHost(channel, drafts = draftStore)
        try {
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                controller.updateDraft("First message")
                var createdSessionId: String? = null
                controller.sendFirstChatMessage(
                    bot = bot,
                    chatId = "main",
                    agentOptions = emptyList(),
                    onSuccess = { createdSessionId = it },
                )
                assertTrue(controller.state.value.sending)
                assertEquals("", controller.state.value.draft)

                // User types a follow-up draft and attaches two files while first send is in flight:
                // att-1 finishes before sendChat returns; att-2 finishes after sendChat returns.
                controller.updateDraft("Follow-up typed while sending")
                controller.attachBatch(
                    listOf(
                        { Triple("one".toByteArray(), "text/plain", "notes.txt") },
                        { Triple("two".toByteArray(), "text/plain", "trace.log") },
                    ),
                )
                assertEquals(listOf("att-1"), controller.state.value.attachments.map { it.id })
                assertEquals(1, controller.state.value.uploading)

                // Complete first message send: draft + already uploaded att-1 migrate immediately.
                sendChatGate.complete(Unit)
                assertEquals("sess-chat-new", createdSessionId)
                assertFalse(controller.state.value.sending)
                assertEquals("", controller.state.value.draft)
                assertTrue(controller.state.value.attachments.isEmpty())

                val sessionModel = host.sessionModel("sess-chat-new")
                assertEquals("Follow-up typed while sending", sessionModel.state.value.draft)
                assertEquals(listOf("att-1"), sessionModel.state.value.attachments.map { it.id })

                // Complete in-flight second upload: att-2 lands directly on the new SessionModel.
                secondUploadGate.complete(Unit)
                assertEquals(0, controller.state.value.uploading)
                assertTrue(controller.state.value.attachments.isEmpty())
                assertEquals(listOf("att-1", "att-2"), sessionModel.state.value.attachments.map { it.id })

                // Migrated draft & attachments are persisted to DraftStore.
                draftStore.flushNow()
                val persisted = draftStore.read(host.id, "sess-chat-new")
                assertNotNull(persisted)
                assertEquals("Follow-up typed while sending", persisted!!.text)
                assertEquals(listOf("att-1", "att-2"), persisted.attachments.map { it.id })
            } finally {
                controller.dispose()
            }

            // Disposing the pre-session controller must NOT delete migrated attachments on the host.
            assertTrue(channel.recorded.none { it.method == "attachments.remove" })
        } finally {
            host.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `attachNow says whether the computer has the file, before and after a chat has a session`(): Unit = runBlocking {
        var full = true
        val channel = FixtureChannel()
            .handle("attachments.add") {
                if (full) throw HostRpcException("internal", "Disk full")
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-1", type = "file", name = "quote.pdf", mimeType = "application/pdf", size = 5),
                )
            }
            .respondOk("attachments.remove")
        val host = sampleHost(channel)
        val composer = BotComposerController(botId = "bot-ops", host = host)
        try {
            val session = host.sessionModel("s-1")
            val load = suspend { Triple("quote".toByteArray(), "application/pdf", "quote.pdf") }
            assertEquals("Disk full", composer.attachNow(load))
            assertEquals("Disk full", session.attachNow(load))
            assertTrue(composer.state.value.attachments.isEmpty() && session.state.value.attachments.isEmpty())

            full = false
            assertNull(composer.attachNow(load))
            assertNull(session.attachNow(load))
            assertEquals(listOf("att-1"), composer.state.value.attachments.map { it.id })
            assertEquals(listOf("att-1"), session.state.value.attachments.map { it.id })
            assertEquals(0 to 0, composer.state.value.uploading to session.state.value.uploading)
        } finally {
            composer.dispose()
            host.stop()
        }
    }

    @Test
    fun `BotComposerController migrates draft on sendFirstMessage and preserves existing session draft`() = runBlocking {
        val bot = BotView(id = "bot-ops", name = "Ops", handle = "ops", agentId = "claude-code")
        val sendMainGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("bots.sendMain") {
                sendMainGate.await()
                YuyuJson.parseToJsonElement(
                    """{"sessionId":"sess-main-merge","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-main-merge"}}""",
                )
            }
        val host = sampleHost(channel)
        try {
            val existingSession = host.sessionModel("sess-main-merge")
            existingSession.updateDraft("Already in session")

            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                controller.updateDraft("Opening question")
                controller.sendFirstMessage(bot = bot, agentOptions = emptyList())
                assertTrue(controller.state.value.sending)

                controller.updateDraft("Typed during sendMain")
                sendMainGate.complete(Unit)

                assertEquals("", controller.state.value.draft)
                assertEquals("Typed during sendMain\nAlready in session", existingSession.state.value.draft)
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `SessionModel preserves failed @Bot handoff as retryable unsent item when composer has a new draft`() = runBlocking {
        val opsBot = BotView(id = "bot-ops", name = "Ops", handle = "ops")
        val firstAttemptGate = CompletableDeferred<Unit>()
        var failHandoff = true
        var handoffAttempts = 0
        val tempDir = Files.createTempDirectory("kettu-handoff-unsent").toFile()
        val draftStore = DraftStore(folder = tempDir, delayMillis = 0L)
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(opsBot))) }
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") {
                sessionSnapshotJson(sessionId = "s-handoff", agentId = "claude-code")
            }
            .handle("attachments.add") {
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-h1",
                        type = "file",
                        name = "crash.log",
                        mimeType = "text/plain",
                        size = 12,
                    ),
                )
            }
            .handle("bots.handoff") {
                handoffAttempts += 1
                if (handoffAttempts == 1) {
                    firstAttemptGate.await()
                }
                if (failHandoff) throw HostRpcException("internal", "Bot busy")
                buildJsonObject {
                    put("botSessionId", "s-bot-main")
                    put("entryId", "ent-h2")
                }
            }
            .respondOk("sessions.prompt")
            .respondOk("sessions.queue")
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel, drafts = draftStore)
        try {
            host.refreshBots()
            val session = host.sessionModel("s-handoff")
            session.open()

            val pluginRef = PluginMentionRef(
                pluginId = "linear",
                source = "issues",
                item = "ENG-42",
                word = "@linear:ENG-42",
                name = "Fix crash",
            )
            val pageRef = ContentRef.Page(tabId = "tab-7", name = "Build log")
            session.updateDraft("@ops inspect crash")
            session.addPaste("NullPointerException at Main.kt:12")
            session.attach({ Triple("stack".toByteArray(), "text/plain", "crash.log") })
            session.addSharedFile("app/Main.kt")
            session.addPluginMention(pluginRef)
            session.addPageRef(pageRef)

            // Start @ops handoff: composer clears while bots.handoff is in flight.
            session.send()
            assertEquals("", session.state.value.draft)

            // User starts writing a new draft before the handoff fails.
            session.updateDraft("Unrelated next message")
            firstAttemptGate.complete(Unit)

            // New draft stays untouched; failed handoff is kept in unsent with full metadata & refs.
            assertEquals("Unrelated next message", session.state.value.draft)
            assertEquals(1, session.state.value.unsent.size)
            val unsent = session.state.value.unsent.single()
            assertEquals("bot-ops", unsent.handoffBotId)
            assertEquals("Demo Session", unsent.handoffContextSummary)
            assertEquals("Bot busy", unsent.failure)
            assertTrue(unsent.text.startsWith("@ops inspect crash"))
            assertTrue(unsent.handoffText!!.contains("inspect crash"))
            assertTrue(unsent.handoffText!!.contains("NullPointerException at Main.kt:12"))
            assertTrue(unsent.handoffText!!.contains("app/Main.kt"))
            val refs = unsent.content.mapNotNull { (it as? UserContent.Ref)?.ref }
            assertEquals(listOf("att-h1"), refs.mapNotNull { (it as? ContentRef.AttachmentRef)?.attachment?.id })
            assertEquals(listOf("app/Main.kt"), refs.mapNotNull { (it as? ContentRef.Link)?.uri })
            assertEquals(listOf(pluginRef), refs.mapNotNull { (it as? ContentRef.Plugin)?.mention })
            assertEquals(listOf(pageRef), refs.filterIsInstance<ContentRef.Page>())

            // Persisted draft retains handoff target and payload across restarts.
            draftStore.flushNow()
            val persisted = draftStore.read(host.id, "s-handoff")
            assertNotNull(persisted)
            assertEquals(1, persisted!!.unsent.size)
            assertEquals("bot-ops", persisted.unsent.single().handoffBotId)
            assertEquals(unsent.handoffText, persisted.unsent.single().handoffText)

            // Retrying while still failing keeps handoff metadata and never falls back to queue/prompt.
            session.retryUnsent(unsent.id)
            assertEquals(2, handoffAttempts)
            assertEquals(1, session.state.value.unsent.size)
            assertEquals("bot-ops", session.state.value.unsent.single().handoffBotId)
            assertTrue(channel.recorded.none { it.method == "sessions.queue" || it.method == "sessions.prompt" })

            // Retrying once Bot recovers calls bots.handoff with exact botId, text, and contextSummary.
            failHandoff = false
            session.retryUnsent(unsent.id)
            assertEquals(3, handoffAttempts)
            assertTrue(session.state.value.unsent.isEmpty())
            val retryReq = channel.recorded.last { it.method == "bots.handoff" }
            assertEquals("bot-ops", retryReq.params.str("botId"))
            assertEquals("s-handoff", retryReq.params.str("sessionId"))
            assertEquals(unsent.handoffText, retryReq.params.str("text"))
            assertEquals("Demo Session", retryReq.params.str("contextSummary"))
            assertTrue(channel.recorded.none { it.method == "sessions.queue" || it.method == "sessions.prompt" })

            session.close()
        } finally {
            host.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `SessionModel editUnsent restores failed @Bot handoff text and references back to composer`() = runBlocking {
        val opsBot = BotView(id = "bot-ops", name = "Ops", handle = "ops")
        val attemptGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(opsBot))) }
            .handle("sessions.watch") { JsonNull }
            .handle("sessions.open") {
                sessionSnapshotJson(sessionId = "s-handoff-edit", agentId = "claude-code")
            }
            .handle("attachments.add") {
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-e1", type = "file", name = "spec.md", mimeType = "text/markdown", size = 8),
                )
            }
            .handle("bots.handoff") {
                attemptGate.await()
                throw HostRpcException("internal", "Temporarily unavailable")
            }
            .handle("sessions.context") { JsonNull }
            .handle("workflows.suggestions") { buildJsonArray {} }
            .handle("browser.tabs") { buildJsonArray {} }

        val host = sampleHost(channel)
        try {
            host.refreshBots()
            val session = host.sessionModel("s-handoff-edit")
            session.open()

            val pageRef = ContentRef.Page(tabId = "tab-9", name = "Docs")
            session.updateDraft("@ops review changes")
            session.attach({ Triple("doc".toByteArray(), "text/markdown", "spec.md") })
            session.addSharedFile("README.md")
            session.addPageRef(pageRef)
            session.send()

            session.updateDraft("Draft already typed")
            attemptGate.complete(Unit)

            val unsentId = session.state.value.unsent.single().id
            session.editUnsent(unsentId)

            assertTrue(session.state.value.unsent.isEmpty())
            assertEquals("@ops review changes\nDraft already typed", session.state.value.draft)
            assertEquals(listOf("att-e1"), session.state.value.attachments.map { it.id })
            assertEquals(listOf("README.md"), session.state.value.pendingFiles)
            assertEquals(listOf(pageRef), session.state.value.pendingPages)

            session.close()
        } finally {
            host.stop()
        }
    }

    @Test
    fun `BotComposerController preserves failed sendFirstChatMessage as retryable unsent item when a new draft was typed`() = runBlocking {
        val allAgentOptions = listOf(claudeOptions(), codexOptions())
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            chats = listOf(BotChat(id = "chat-2", kind = BotChatKind.USER, sessionId = null)),
        )
        val firstSendGate = CompletableDeferred<Unit>()
        var sendAttempts = 0
        var uploadCounter = 0
        val tempDir = Files.createTempDirectory("kettu-bot-first-chat-unsent").toFile()
        val draftStore = DraftStore(folder = tempDir, delayMillis = 0L)
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("attachments.add") { params ->
                uploadCounter += 1
                val name = params.obj("source")?.str("name") ?: "file-$uploadCounter.txt"
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-$uploadCounter",
                        type = "file",
                        name = name,
                        mimeType = "text/plain",
                        size = 4,
                    ),
                )
            }
            .respondOk("attachments.remove")
            .handle("bots.sendChat") {
                sendAttempts += 1
                when (sendAttempts) {
                    1 -> {
                        firstSendGate.await()
                        throw HostRpcException("internal", "Bot busy")
                    }
                    2 -> throw HostRpcException("internal", "Still busy")
                    else -> YuyuJson.parseToJsonElement(
                        """{"sessionId":"sess-chat-retry","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","chats":[{"id":"chat-2","kind":"user","sessionId":"sess-chat-retry"}]}}""",
                    )
                }
            }

        val host = sampleHost(channel, drafts = draftStore)
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionOption("model", ConfigValue.Text("gpt-5.3-codex"), "codex", allAgentOptions)
                controller.updateDraft("First chat question")
                controller.attachBatch(listOf({ Triple("first".toByteArray(), "text/plain", "first.txt") }))
                assertEquals(listOf("att-1"), controller.state.value.attachments.map { it.id })

                val failures = mutableListOf<String>()
                controller.sendFirstChatMessage(
                    bot = bot,
                    chatId = "chat-2",
                    agentOptions = allAgentOptions,
                    onFailure = { failures += it },
                )
                assertTrue(controller.state.value.sending)
                assertEquals("", controller.state.value.draft)

                // User types a new draft and adds a new attachment while the first send is in flight.
                controller.updateDraft("Follow-up draft")
                controller.attachBatch(listOf({ Triple("second".toByteArray(), "text/plain", "second.txt") }))
                assertEquals(listOf("att-2"), controller.state.value.attachments.map { it.id })

                // First send fails: new draft stays untouched and failed message moves to unsent.
                firstSendGate.complete(Unit)
                assertFalse(controller.state.value.sending)
                assertEquals(listOf("Bot busy"), failures)
                assertEquals("Follow-up draft", controller.state.value.draft)
                assertEquals(listOf("att-2"), controller.state.value.attachments.map { it.id })
                assertEquals(1, controller.state.value.unsent.size)
                val unsent = controller.state.value.unsent.single()
                assertEquals("First chat question", unsent.text)
                assertEquals("Bot busy", unsent.failure)
                val unsentAttIds = unsent.content.mapNotNull {
                    ((it as? UserContent.Ref)?.ref as? ContentRef.AttachmentRef)?.attachment?.id
                }
                assertEquals(listOf("att-1"), unsentAttIds)

                // Retrying while still failing keeps the unsent item with updated error and leaves composer intact.
                controller.retryUnsent(
                    id = unsent.id,
                    onFailure = { failures += it },
                )
                assertFalse(controller.state.value.sending)
                assertEquals(listOf("Bot busy", "Still busy"), failures)
                assertEquals("Follow-up draft", controller.state.value.draft)
                assertEquals(listOf("att-2"), controller.state.value.attachments.map { it.id })
                assertEquals("Still busy", controller.state.value.unsent.single().failure)

                // Retrying once recovered sends bots.sendChat with original payload + start picks and migrates draft.
                var createdSessionId: String? = null
                controller.retryUnsent(
                    id = unsent.id,
                    onSuccess = { createdSessionId = it },
                    onFailure = { failures += it },
                )
                assertEquals("sess-chat-retry", createdSessionId)
                assertFalse(controller.state.value.sending)
                assertTrue(controller.state.value.unsent.isEmpty())
                assertEquals("", controller.state.value.draft)
                assertTrue(controller.state.value.attachments.isEmpty())

                val retryReq = channel.recorded.last { it.method == "bots.sendChat" }
                assertEquals("chat-2", retryReq.params.str("chatId"))
                assertEquals("First chat question", retryReq.params.str("text"))
                val retryStart = retryReq.params.obj("start")
                assertNotNull(retryStart)
                assertEquals("codex", retryStart!!.str("agentId"))
                assertEquals("gpt-5.3-codex", retryStart.str("model"))

                val sessionModel = host.sessionModel("sess-chat-retry")
                assertEquals("Follow-up draft", sessionModel.state.value.draft)
                assertEquals(listOf("att-2"), sessionModel.state.value.attachments.map { it.id })
                draftStore.flushNow()
                val persisted = draftStore.read(host.id, "sess-chat-retry")
                assertNotNull(persisted)
                assertEquals("Follow-up draft", persisted!!.text)
                assertEquals(listOf("att-2"), persisted.attachments.map { it.id })
            } finally {
                controller.dispose()
            }

            // Disposing must NOT remove sent or migrated attachments on the host.
            assertTrue(channel.recorded.none { it.method == "attachments.remove" })
        } finally {
            host.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `BotComposerController preserves failed sendFirstMessage as unsent and migrates it when a later send succeeds`() = runBlocking {
        val bot = BotView(id = "bot-ops", name = "Ops", handle = "ops", agentId = "claude-code")
        val firstSendGate = CompletableDeferred<Unit>()
        var sendAttempts = 0
        val tempDir = Files.createTempDirectory("kettu-bot-main-unsent-migrate").toFile()
        val draftStore = DraftStore(folder = tempDir, delayMillis = 0L)
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("attachments.add") {
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-main-1",
                        type = "file",
                        name = "trace.log",
                        mimeType = "text/plain",
                        size = 5,
                    ),
                )
            }
            .respondOk("attachments.remove")
            .handle("bots.sendMain") {
                sendAttempts += 1
                if (sendAttempts == 1) {
                    firstSendGate.await()
                    throw HostRpcException("internal", "Agent starting")
                }
                YuyuJson.parseToJsonElement(
                    """{"sessionId":"sess-main-2","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-main-2"}}""",
                )
            }
            .respondOk("sessions.queue")

        val host = sampleHost(channel, drafts = draftStore)
        try {
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                controller.updateDraft("Opening question")
                controller.attachBatch(listOf({ Triple("trace".toByteArray(), "text/plain", "trace.log") }))
                controller.sendFirstMessage(bot = bot, agentOptions = emptyList())
                assertTrue(controller.state.value.sending)

                // User types a second message while the first send fails.
                controller.updateDraft("Second question")
                firstSendGate.complete(Unit)

                assertFalse(controller.state.value.sending)
                assertEquals("Second question", controller.state.value.draft)
                assertEquals(1, controller.state.value.unsent.size)
                assertEquals("Opening question", controller.state.value.unsent.single().text)
                assertEquals("Agent starting", controller.state.value.unsent.single().failure)

                // User sends the second message instead; once it creates the session, the failed first
                // message migrates into SessionModel.unsent and persists to DraftStore.
                var createdSessionId: String? = null
                controller.sendFirstMessage(
                    bot = bot,
                    agentOptions = emptyList(),
                    onSuccess = { createdSessionId = it },
                )
                assertEquals("sess-main-2", createdSessionId)
                assertTrue(controller.state.value.unsent.isEmpty())

                val sessionModel = host.sessionModel("sess-main-2")
                assertEquals(1, sessionModel.state.value.unsent.size)
                val migrated = sessionModel.state.value.unsent.single()
                assertEquals("Opening question", migrated.text)
                assertEquals("Agent starting", migrated.failure)
                val migratedAttIds = migrated.content.mapNotNull {
                    ((it as? UserContent.Ref)?.ref as? ContentRef.AttachmentRef)?.attachment?.id
                }
                assertEquals(listOf("att-main-1"), migratedAttIds)

                draftStore.flushNow()
                val persisted = draftStore.read(host.id, "sess-main-2")
                assertNotNull(persisted)
                assertEquals(listOf("Opening question"), persisted!!.unsent.map { it.text })

                // Retrying the migrated item on the live session dispatches via sessions.queue.
                sessionModel.retryUnsent(migrated.id)
                assertTrue(sessionModel.state.value.unsent.isEmpty())
                val queueReq = channel.recorded.last { it.method == "sessions.queue" }
                assertEquals("sess-main-2", queueReq.params.str("sessionId"))
            } finally {
                controller.dispose()
            }

            // Disposing must NOT remove attachments that migrated into SessionModel.unsent.
            assertTrue(channel.recorded.none { it.method == "attachments.remove" })
        } finally {
            host.stop()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun `BotComposerController restores failed first message when empty and handles editUnsent, removeUnsent, and dispose cleanup`() = runBlocking {
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            chats = listOf(BotChat(id = "main", kind = BotChatKind.MAIN, sessionId = null)),
        )
        var uploadCounter = 0
        var gate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("attachments.add") { params ->
                uploadCounter += 1
                val name = params.obj("source")?.str("name") ?: "file-$uploadCounter.txt"
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-$uploadCounter",
                        type = "file",
                        name = name,
                        mimeType = "text/plain",
                        size = 4,
                    ),
                )
            }
            .respondOk("attachments.remove")
            .handle("bots.sendChat") {
                gate.await()
                throw HostRpcException("internal", "Temporary error")
            }

        val host = sampleHost(channel)
        try {
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                // 1. Empty composer on failure restores draft and attachments directly into the composer.
                controller.updateDraft("Only draft")
                controller.attachBatch(listOf({ Triple("a".toByteArray(), "text/plain", "a.txt") }))
                gate = CompletableDeferred()
                controller.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
                gate.complete(Unit)

                assertEquals("Only draft", controller.state.value.draft)
                assertEquals(listOf("att-1"), controller.state.value.attachments.map { it.id })
                assertTrue(controller.state.value.unsent.isEmpty())

                // 2. Non-empty composer on failure creates an unsent item; editUnsent merges it back.
                gate = CompletableDeferred()
                controller.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
                controller.updateDraft("Newer draft")
                controller.attachBatch(listOf({ Triple("b".toByteArray(), "text/plain", "b.txt") }))
                gate.complete(Unit)

                val firstUnsentId = controller.state.value.unsent.single().id
                controller.editUnsent(firstUnsentId)
                assertTrue(controller.state.value.unsent.isEmpty())
                assertEquals("Only draft\nNewer draft", controller.state.value.draft)
                assertEquals(listOf("att-1", "att-2"), controller.state.value.attachments.map { it.id })

                // 3. removeUnsent discards the failed item and deletes only its own host attachments.
                controller.updateDraft("Discard me")
                controller.removeAttachment("att-1")
                controller.removeAttachment("att-2")
                controller.attachBatch(listOf({ Triple("c".toByteArray(), "text/plain", "c.txt") }))
                gate = CompletableDeferred()
                controller.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
                controller.updateDraft("Keep me")
                controller.attachBatch(listOf({ Triple("d".toByteArray(), "text/plain", "d.txt") }))
                gate.complete(Unit)

                val discardId = controller.state.value.unsent.single().id
                controller.removeUnsent(discardId)
                assertTrue(controller.state.value.unsent.isEmpty())
                assertEquals("Keep me", controller.state.value.draft)
                assertEquals(listOf("att-4"), controller.state.value.attachments.map { it.id })
                val removedAfterRemoveUnsent = channel.recorded
                    .filter { it.method == "attachments.remove" }
                    .mapNotNull { it.params.str("id") }
                assertTrue("att-3" in removedAfterRemoveUnsent)
                assertFalse("att-4" in removedAfterRemoveUnsent)

                // 4. Un-migrated unsent attachment is also cleaned up when dispose() runs.
                gate = CompletableDeferred()
                controller.sendFirstChatMessage(bot = bot, chatId = "main", agentOptions = emptyList())
                controller.updateDraft("Still unsent before exit")
                gate.complete(Unit)
                assertEquals(1, controller.state.value.unsent.size)
            } finally {
                controller.dispose()
            }

            val removedAfterDispose = channel.recorded
                .filter { it.method == "attachments.remove" }
                .mapNotNull { it.params.str("id") }
            assertTrue("att-4" in removedAfterDispose)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `BotComposerController retryUnsent preserves original agent, provider, and preSessionPicks across composer switches and repeated retries`() = runBlocking {
        val claudeOpts = claudeOptions().copy(
            config = claudeOptions().config + ConfigOption(
                id = "web_search",
                name = "Web search",
                category = ConfigOption.Category.OTHER,
                type = "boolean",
                value = ConfigValue.Bool(false),
            ),
        )
        val codexOpts = codexOptions().copy(
            config = codexOptions().config + ConfigOption(
                id = "service_tier",
                name = "Speed",
                category = ConfigOption.Category.OTHER,
                type = "select",
                value = ConfigValue.Text("standard"),
                choices = listOf(
                    ConfigOption.Choice("standard", "Standard"),
                    ConfigOption.Choice("fast", "Fast"),
                ),
            ),
        )
        val allAgentOptions = listOf(claudeOpts, codexOpts)
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            chats = listOf(BotChat(id = "chat-2", kind = BotChatKind.USER, sessionId = null)),
        )
        val providerA = HostModelProvider(
            id = "prov-a",
            name = "Provider A",
            endpoints = ProviderEndpoints(chat = "https://provider-a.example/v1"),
            models = listOf(ProviderModel(id = "model-a", name = "Model A", enabled = true)),
        )
        val providerB = HostModelProvider(
            id = "prov-b",
            name = "Provider B",
            endpoints = ProviderEndpoints(anthropic = "https://provider-b.example/anthropic"),
            models = listOf(ProviderModel(id = "model-b", name = "Model B", enabled = true)),
        )
        val firstSendGate = CompletableDeferred<Unit>()
        var sendAttempts = 0
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("bots.sendChat") {
                sendAttempts += 1
                when (sendAttempts) {
                    1 -> {
                        firstSendGate.await()
                        throw HostRpcException("internal", "Temporary error 1")
                    }
                    2 -> throw HostRpcException("internal", "Temporary error 2")
                    else -> YuyuJson.parseToJsonElement(
                        """{"sessionId":"sess-retry-preserved","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","chats":[{"id":"chat-2","kind":"user","sessionId":"sess-retry-preserved"}]}}""",
                    )
                }
            }
            .respondOk("sessions.setConfigOption")
            .handle("sessions.snapshot") {
                sessionSnapshotJson(sessionId = "sess-retry-preserved", agentId = "codex", config = codexOpts.config)
            }

        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                // Config A: Codex + custom provider A + low effort + read-only mode + extra speed pick.
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionProvider(
                    selection = ModelPickerProviderSelection(
                        provider = providerA,
                        protocol = ProviderProtocol.CHAT,
                        modelId = "model-a",
                        modelName = "Model A",
                    ),
                    agentId = "codex",
                    agentOptions = allAgentOptions,
                )
                controller.pickPreSessionOption("reasoning_effort", ConfigValue.Text("low"), "codex", allAgentOptions)
                controller.pickPreSessionOption("mode", ConfigValue.Text("read-only"), "codex", allAgentOptions)
                controller.pickPreSessionOption("service_tier", ConfigValue.Text("fast"), "codex", allAgentOptions)
                controller.updateDraft("Original config A message")

                val failures = mutableListOf<String>()
                controller.sendFirstChatMessage(
                    bot = bot,
                    chatId = "chat-2",
                    agentOptions = allAgentOptions,
                    onFailure = { failures += it },
                )
                assertTrue(controller.state.value.sending)

                // User types a new draft while the first send is in flight, then first send fails into unsent.
                controller.updateDraft("Follow-up draft")
                firstSendGate.complete(Unit)

                assertFalse(controller.state.value.sending)
                assertEquals(listOf("Temporary error 1"), failures)
                val unsent = controller.state.value.unsent.single()
                val expectedEncodedModelA = AgentProviderRouting.encodeProviderModelChoice("prov-a", "model-a")

                // Switch composer to Config B: Claude + custom provider B + high effort + bypassPermissions + web_search.
                controller.selectPreSessionAgent("claude-code", bot, allAgentOptions)
                controller.pickPreSessionProvider(
                    selection = ModelPickerProviderSelection(
                        provider = providerB,
                        protocol = ProviderProtocol.ANTHROPIC,
                        modelId = "model-b",
                        modelName = "Model B",
                    ),
                    agentId = "claude-code",
                    agentOptions = allAgentOptions,
                )
                controller.pickPreSessionOption("thought_level", ConfigValue.Text("high"), "claude-code", allAgentOptions)
                controller.pickPreSessionOption("mode", ConfigValue.Text("bypassPermissions"), "claude-code", allAgentOptions)
                controller.pickPreSessionOption("web_search", ConfigValue.Bool(true), "claude-code", allAgentOptions)

                // Retry #1 fails: must still use Config A, not Config B.
                controller.retryUnsent(
                    id = unsent.id,
                    onFailure = { failures += it },
                )
                assertFalse(controller.state.value.sending)
                assertEquals(listOf("Temporary error 1", "Temporary error 2"), failures)
                assertEquals("Temporary error 2", controller.state.value.unsent.single().failure)

                val retry1Start = channel.recorded.filter { it.method == "bots.sendChat" }[1].params.obj("start")
                assertNotNull(retry1Start)
                assertEquals("codex", retry1Start!!.str("agentId"))
                assertEquals(expectedEncodedModelA, retry1Start.str("model"))
                assertEquals("low", retry1Start.str("effort"))
                assertEquals("read-only", retry1Start.str("mode"))

                // Switch composer again to Config C: Codex + official model + high effort + full access + standard speed.
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionProvider(
                    selection = ModelPickerProviderSelection(
                        provider = null,
                        protocol = null,
                        modelId = "gpt-5.4",
                        modelName = "GPT-5.4",
                    ),
                    agentId = "codex",
                    agentOptions = allAgentOptions,
                )
                controller.pickPreSessionOption("reasoning_effort", ConfigValue.Text("high"), "codex", allAgentOptions)
                controller.pickPreSessionOption("mode", ConfigValue.Text("agent-full-access"), "codex", allAgentOptions)
                controller.pickPreSessionOption("service_tier", ConfigValue.Text("standard"), "codex", allAgentOptions)

                // Retry #2 via retryNextUnsent succeeds: must still use Config A's start and extraPostPicks.
                var createdSessionId: String? = null
                controller.retryNextUnsent(
                    onSuccess = { createdSessionId = it },
                    onFailure = { failures += it },
                )
                assertEquals("sess-retry-preserved", createdSessionId)
                assertTrue(controller.state.value.unsent.isEmpty())

                val retry2Start = channel.recorded.filter { it.method == "bots.sendChat" }[2].params.obj("start")
                assertNotNull(retry2Start)
                assertEquals("codex", retry2Start!!.str("agentId"))
                assertEquals(expectedEncodedModelA, retry2Start.str("model"))
                assertEquals("low", retry2Start.str("effort"))
                assertEquals("read-only", retry2Start.str("mode"))

                val setOptionReqs = channel.recorded.filter { it.method == "sessions.setConfigOption" }
                assertEquals(1, setOptionReqs.size)
                assertEquals("sess-retry-preserved", setOptionReqs.single().params.str("sessionId"))
                assertEquals("service_tier", setOptionReqs.single().params.str("optionId"))
                assertEquals("fast", setOptionReqs.single().params.str("value"))
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `BotComposerController retryUnsent preserves default Bot start plan when composer later sets overrides`() = runBlocking {
        val codexOpts = codexOptions().copy(
            config = codexOptions().config + ConfigOption(
                id = "service_tier",
                name = "Speed",
                category = ConfigOption.Category.OTHER,
                type = "select",
                value = ConfigValue.Text("standard"),
                choices = listOf(
                    ConfigOption.Choice("standard", "Standard"),
                    ConfigOption.Choice("fast", "Fast"),
                ),
            ),
        )
        val allAgentOptions = listOf(claudeOptions(), codexOpts)
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
            model = "claude-opus-4-6",
            effort = "high",
        )
        val firstSendGate = CompletableDeferred<Unit>()
        var sendAttempts = 0
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("bots.sendMain") {
                sendAttempts += 1
                when (sendAttempts) {
                    1 -> {
                        firstSendGate.await()
                        throw HostRpcException("internal", "Booting 1")
                    }
                    2 -> throw HostRpcException("internal", "Booting 2")
                    else -> YuyuJson.parseToJsonElement(
                        """{"sessionId":"sess-default-retry","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-default-retry"}}""",
                    )
                }
            }
            .respondOk("sessions.setConfigOption")

        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            val controller = BotComposerController(botId = bot.id, host = host)
            try {
                // Original send uses the Bot's default configuration (start == null, no extraPostPicks).
                controller.updateDraft("Default config message")
                controller.sendFirstMessage(bot = bot, agentOptions = allAgentOptions)
                controller.updateDraft("Second draft")
                firstSendGate.complete(Unit)

                val unsentId = controller.state.value.unsent.single().id

                // Switch composer to non-default overrides before retrying.
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionOption("model", ConfigValue.Text("gpt-5.3-codex"), "codex", allAgentOptions)
                controller.pickPreSessionOption("reasoning_effort", ConfigValue.Text("low"), "codex", allAgentOptions)
                controller.pickPreSessionOption("service_tier", ConfigValue.Text("fast"), "codex", allAgentOptions)

                // Retry #1 fails and Retry #2 succeeds: both must keep start == null and apply no extraPostPicks.
                controller.retryUnsent(id = unsentId)
                var createdSessionId: String? = null
                controller.retryUnsent(id = unsentId, onSuccess = { createdSessionId = it })
                assertEquals("sess-default-retry", createdSessionId)

                val mainReqs = channel.recorded.filter { it.method == "bots.sendMain" }
                assertEquals(3, mainReqs.size)
                assertNull(mainReqs[0].params.obj("start"))
                assertNull(mainReqs[1].params.obj("start"))
                assertNull(mainReqs[2].params.obj("start"))
                assertTrue(channel.recorded.none { it.method == "sessions.setConfigOption" })
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `BotComposerController ordinary new send uses current composer config independently of failed unsent items`() = runBlocking {
        val allAgentOptions = listOf(claudeOptions(), codexOptions())
        val bot = BotView(
            id = "bot-ops",
            name = "Ops",
            handle = "ops",
            agentId = "claude-code",
        )
        var sendGate = CompletableDeferred<Unit>()
        var sendAttempts = 0
        val channel = FixtureChannel()
            .handle("agents.options") { YuyuJson.encodeToJsonElement(allAgentOptions) }
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))) }
            .handle("bots.sendMain") {
                sendAttempts += 1
                when (sendAttempts) {
                    1, 2 -> {
                        sendGate.await()
                        throw HostRpcException("internal", "Failed attempt $sendAttempts")
                    }
                    3, 4 -> throw HostRpcException("internal", "Retry failed $sendAttempts")
                    else -> YuyuJson.parseToJsonElement(
                        """{"sessionId":"sess-current-cfg","bot":{"id":"bot-ops","name":"Ops","handle":"ops","agentId":"claude-code","mainSessionId":"sess-current-cfg"}}""",
                    )
                }
            }

        val host = sampleHost(channel)
        try {
            host.refreshAgentOptions()
            host.refreshBots()
            var fakeNow = 1_000L
            val controller = BotComposerController(botId = bot.id, host = host, nowMs = { fakeNow++ })
            try {
                // First send fails into unsent with Config A (Codex + gpt-5.3-codex + low).
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionOption("model", ConfigValue.Text("gpt-5.3-codex"), "codex", allAgentOptions)
                controller.pickPreSessionOption("reasoning_effort", ConfigValue.Text("low"), "codex", allAgentOptions)
                controller.updateDraft("Failed message A")
                sendGate = CompletableDeferred()
                controller.sendFirstMessage(bot = bot, agentOptions = allAgentOptions)
                controller.updateDraft("Ordinary message B")
                sendGate.complete(Unit)
                assertEquals(1, controller.state.value.unsent.size)

                // Switch composer to Config B (Claude + Opus + high + acceptEdits) and send a new message.
                controller.selectPreSessionAgent("claude-code", bot, allAgentOptions)
                controller.pickPreSessionOption("model", ConfigValue.Text("claude-opus-4-6"), "claude-code", allAgentOptions)
                controller.pickPreSessionOption("thought_level", ConfigValue.Text("high"), "claude-code", allAgentOptions)
                controller.pickPreSessionOption("mode", ConfigValue.Text("acceptEdits"), "claude-code", allAgentOptions)
                sendGate = CompletableDeferred()
                controller.sendFirstMessage(bot = bot, agentOptions = allAgentOptions)
                controller.updateDraft("Ordinary message C")
                sendGate.complete(Unit)

                // Second send used current composer Config B and entered unsent alongside message A.
                assertEquals(2, controller.state.value.unsent.size)
                val unsentA = controller.state.value.unsent[0]
                val unsentB = controller.state.value.unsent[1]
                val secondStart = channel.recorded.filter { it.method == "bots.sendMain" }[1].params.obj("start")
                assertNotNull(secondStart)
                assertEquals("claude-code", secondStart!!.str("agentId"))
                assertEquals("claude-opus-4-6", secondStart.str("model"))
                assertEquals("high", secondStart.str("effort"))
                assertEquals("acceptEdits", secondStart.str("mode"))

                // Switch composer to Config C (Codex + o3-mini); retrying each unsent item uses its own original plan.
                controller.selectPreSessionAgent("codex", bot, allAgentOptions)
                controller.pickPreSessionOption("model", ConfigValue.Text("o3-mini"), "codex", allAgentOptions)

                controller.retryUnsent(id = unsentA.id)
                val retryAStart = channel.recorded.filter { it.method == "bots.sendMain" }[2].params.obj("start")
                assertNotNull(retryAStart)
                assertEquals("codex", retryAStart!!.str("agentId"))
                assertEquals("gpt-5.3-codex", retryAStart.str("model"))
                assertEquals("low", retryAStart.str("effort"))

                controller.retryUnsent(id = unsentB.id)
                val retryBStart = channel.recorded.filter { it.method == "bots.sendMain" }[3].params.obj("start")
                assertNotNull(retryBStart)
                assertEquals("claude-code", retryBStart!!.str("agentId"))
                assertEquals("claude-opus-4-6", retryBStart.str("model"))
                assertEquals("high", retryBStart.str("effort"))
                assertEquals("acceptEdits", retryBStart.str("mode"))

                // Sending a new ordinary message still uses the current composer Config C.
                var createdSessionId: String? = null
                controller.sendFirstMessage(
                    bot = bot,
                    agentOptions = allAgentOptions,
                    onSuccess = { createdSessionId = it },
                )
                assertEquals("sess-current-cfg", createdSessionId)

                val thirdStart = channel.recorded.filter { it.method == "bots.sendMain" }[4].params.obj("start")
                assertNotNull(thirdStart)
                assertEquals("codex", thirdStart!!.str("agentId"))
                assertEquals("o3-mini", thirdStart.str("model"))
                assertNull(thirdStart.str("effort"))
                assertNull(thirdStart.str("mode"))
            } finally {
                controller.dispose()
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `resolveBotModeOption follows selected agent startMode only for unpinned personal chats and never sends mode unpicked`() {
        val claudeFull = claudeOptions().copy(startMode = "bypassPermissions")
        val claudeAsk = claudeOptions().copy(startMode = "default")
        val codexFull = codexOptions().copy(startMode = "agent-full-access")
        val codexReadOnly = codexOptions().copy(startMode = "read-only")
        val mainChat = BotChat(id = "main", kind = BotChatKind.MAIN)
        val pinnedChat = BotChat(id = "pinned", kind = BotChatKind.USER, level = BotGrantLevel.WRITE)
        val outsideGroup = BotChat(
            id = "grp",
            kind = BotChatKind.CHANNEL,
            channel = BotChatChannel(channelKey = "plugin:tg:bot", chatId = "oc_1"),
        )
        val unpinnedBot = BotView(
            id = "bot-unpinned",
            name = "Helper",
            handle = "helper",
            agentId = "claude-code",
            channels = mapOf("plugin:tg:bot" to BotChannelBinding(enabled = true, maxLevel = BotGrantLevel.READ)),
            chatLevel = null,
        )
        val readBot = unpinnedBot.copy(id = "bot-read", chatLevel = BotGrantLevel.READ)

        // Unpinned personal chat follows agent startMode (full access or ask) without setting start.mode.
        assertEquals(
            ConfigValue.Text("bypassPermissions"),
            resolveBotModeOption(unpinnedBot, mainChat, emptyList(), listOf(claudeFull, codexReadOnly))?.value,
        )
        assertNull(buildBotChatStart(unpinnedBot, unpinnedBot.agentId, emptyMap(), listOf(claudeFull)).start)
        assertEquals(
            ConfigValue.Text("default"),
            resolveBotModeOption(unpinnedBot, mainChat, emptyList(), listOf(claudeAsk))?.value,
        )

        // Switching the composer agent follows the switched agent's startMode.
        assertEquals(
            ConfigValue.Text("read-only"),
            resolveBotModeOption(
                unpinnedBot, mainChat, emptyList(), listOf(claudeFull, codexReadOnly), preSessionAgentId = "codex",
            )?.value,
        )
        assertEquals(
            ConfigValue.Text("agent-full-access"),
            resolveBotModeOption(
                unpinnedBot, mainChat, emptyList(), listOf(claudeAsk, codexFull), preSessionAgentId = "codex",
            )?.value,
        )
        assertNull(
            buildBotChatStart(unpinnedBot, "codex", emptyMap(), listOf(claudeAsk, codexFull)).start?.mode,
        )

        // Pinned Bot level, pinned chat level, and outside groups do not inherit startMode.
        assertEquals(
            ConfigValue.Text("default"),
            resolveBotModeOption(readBot, mainChat, emptyList(), listOf(claudeFull))?.value,
        )
        assertEquals(
            ConfigValue.Text("default"),
            resolveBotModeOption(unpinnedBot, pinnedChat, emptyList(), listOf(claudeFull))?.value,
        )
        assertEquals(
            ConfigValue.Text("default"),
            resolveBotModeOption(unpinnedBot, outsideGroup, emptyList(), listOf(claudeFull))?.value,
        )

        // Missing or unlisted startMode keeps existing level fallback.
        val claudeUnknownStart = claudeOptions().copy(startMode = "not-a-choice")
        assertEquals(
            ConfigValue.Text("default"),
            resolveBotModeOption(unpinnedBot, mainChat, emptyList(), listOf(claudeUnknownStart))?.value,
        )
    }
}
