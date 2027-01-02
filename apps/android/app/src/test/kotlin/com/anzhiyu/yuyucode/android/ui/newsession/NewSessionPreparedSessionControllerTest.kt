package com.anzhiyu.yuyucode.android.ui.newsession

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.PreparedInfo
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.RoleSuggests
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.startValues
import com.anzhiyu.yuyucode.kit.remote.KnownHost

@OptIn(ExperimentalCoroutinesApi::class)
class NewSessionPreparedSessionControllerTest {

    private data class SetOptionCall(
        val sessionId: String,
        val optionId: String,
        val value: String,
    )

    private data class PrepareCall(
        val agentId: String,
        val projectPath: String?,
        val options: Map<String, String>,
        val providerId: String?,
    )

    private fun modelOption(current: String): ConfigOption = ConfigOption(
        id = "model",
        name = "Model",
        category = ConfigOption.Category.MODEL,
        type = "select",
        value = ConfigValue.Text(current),
        choices = listOf(
            ConfigOption.Choice(value = "sonnet", name = "Claude Sonnet"),
            ConfigOption.Choice(value = "opus", name = "Claude Opus"),
            ConfigOption.Choice(value = "haiku", name = "Claude Haiku"),
        ),
    )

    private fun preparedSummary(
        id: String,
        modelValue: String,
        openedAt: Double = 1_000.0,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/repo",
        title = "",
        status = SessionStatus.READY,
        prepared = PreparedInfo(
            config = listOf(modelOption(modelValue)),
            openedAt = openedAt,
        ),
    )

    private fun testKnownHost(): KnownHost = KnownHost(
        name = "Studio",
        publicKey = ByteArray(32) { 0x42 },
    )

    private inner class FakePreparedChannel(
        private val onPrepare: suspend (PrepareCall, Int) -> SessionSummary,
        private val onSetConfigOption: suspend (SetOptionCall) -> Unit = {},
        private val onSetProvider: (sessionId: String, providerId: String?) -> Unit = { _, _ -> },
    ) : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 32)
        override val events: Flow<HostEvent> = _events

        val prepareCalls = mutableListOf<PrepareCall>()
        val setOptionCalls = mutableListOf<SetOptionCall>()
        val createCalls = mutableListOf<JsonObject>()
        val setProviderCalls = mutableListOf<Pair<String, String?>>()
        val discardCalls = mutableListOf<String>()

        suspend fun emitSessionRemoved(sessionId: String) {
            _events.emit(
                HostEvent(
                    name = "session.removed",
                    payload = jsonObj("type" to "session.removed", "sessionId" to sessionId),
                ),
            )
        }

        suspend fun emitPreparedSummary(summary: SessionSummary) {
            _events.emit(
                HostEvent(
                    name = "session.summary",
                    payload = JsonObject(
                        mapOf(
                            "type" to kotlinx.serialization.json.JsonPrimitive("session.summary"),
                            "summary" to YuyuJson.encodeToJsonElement(summary),
                        ),
                    ),
                ),
            )
        }

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "sessions.prepare" -> {
                val opts = params["options"]?.jsonObject?.mapValues { (_, v) ->
                    v.jsonPrimitive.content
                }.orEmpty()
                val provId = params["provider"]?.jsonObject?.get("providerId")?.jsonPrimitive?.content
                val call = PrepareCall(
                    agentId = params["agentId"]?.jsonPrimitive?.content.orEmpty(),
                    projectPath = params["projectPath"]?.let { el ->
                        if (el is JsonNull) null else el.jsonPrimitive.content
                    },
                    options = opts,
                    providerId = provId,
                )
                prepareCalls += call
                val summary = onPrepare(call, prepareCalls.size)
                YuyuJson.encodeToJsonElement(summary)
            }
            "sessions.create" -> {
                createCalls += params
                YuyuJson.encodeToJsonElement(preparedSummary("warm", "sonnet").copy(prepared = null))
            }
            "sessions.setConfigOption" -> {
                val call = SetOptionCall(
                    sessionId = params["sessionId"]?.jsonPrimitive?.content.orEmpty(),
                    optionId = params["optionId"]?.jsonPrimitive?.content.orEmpty(),
                    value = params["value"]?.jsonPrimitive?.content.orEmpty(),
                )
                setOptionCalls += call
                onSetConfigOption(call)
                JsonNull
            }
            "sessions.setProvider" -> {
                val sid = params["sessionId"]?.jsonPrimitive?.content.orEmpty()
                val provId = params["provider"]?.let { el ->
                    if (el is JsonNull) null else el.jsonObject["providerId"]?.jsonPrimitive?.content
                }
                setProviderCalls += (sid to provId)
                onSetProvider(sid, provId)
                JsonNull
            }
            "sessions.discard" -> {
                discardCalls += params["sessionId"]?.jsonPrimitive?.content.orEmpty()
                JsonNull
            }
            "agents.options" -> YuyuJson.encodeToJsonElement(
                listOf(
                    AgentOptions(
                        agentId = "claude-code",
                        config = listOf(modelOption("sonnet")),
                    ),
                ),
            )
            else -> null
        }
    }

    private fun startSummary(levels: List<String>): SessionSummary {
        val base = preparedSummary("warm", "sonnet")
        fun option(id: String, category: ConfigOption.Category, choices: List<String>) = ConfigOption(
            id = id, name = id, category = category, type = "select",
            value = ConfigValue.Text(choices.first()),
            choices = choices.map { ConfigOption.Choice(value = it, name = it) },
        )
        return base.copy(
            prepared = PreparedInfo(
                openedAt = 1_000.0,
                config = listOf(
                    modelOption("sonnet"),
                    option("depth", ConfigOption.Category.THOUGHT_LEVEL, levels),
                    option("mode", ConfigOption.Category.MODE, listOf("ask", "full")),
                ),
            ),
        )
    }

    private suspend fun withPrepared(
        channel: FakePreparedChannel,
        dispatcher: CoroutineDispatcher = Dispatchers.Unconfined,
        check: suspend (HostModel, NewSessionPreparedSessionController, String) -> Unit,
    ) {
        val host = HostModel(
            knownHost = testKnownHost(), channel = channel, deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + dispatcher)
        val controller = NewSessionPreparedSessionController(scope)
        try {
            controller.syncTarget(host, "claude-code", "/work/repo", true, 1L)
            check(host, controller, newSessionStartKey(host.id, "claude-code", "/work/repo")!!)
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun `only a compatible manual role effort reaches the explicit preparation before adoption`() = runBlocking {
        for (compatible in listOf(true, false)) {
            val levels = if (compatible) listOf("low", "medium") else listOf("low")
            val channel = FakePreparedChannel(onPrepare = { _, _ -> startSummary(levels) })
            withPrepared(channel) { host, controller, key ->
                val medium = ConfigValue.Text("medium")
                controller.pickOption(host, "claude-code", "depth", medium, draftEffort = true)
                val target = startSummary(listOf("high", "medium")).prepared!!.config[1]
                val known = AgentOptions(agentId = "claude-code", levels = mapOf("opus" to target))
                val shown = resolveDraftOptions(
                    host.state.value.copy(agentOptions = listOf(known)), controller.state.value, key,
                    "claude-code", null, RoleSuggests(model = "opus"),
                )
                assertEquals(medium, shown.config.startValues(shown.picks)["depth"])
                assertTrue(channel.setOptionCalls.isEmpty())
                val start = controller.optionsForStart(host, key, "claude-code", null, null, null)!!
                assertEquals("warm", start.preparedId)
                assertEquals(ConfigValue.Text("sonnet"), start.options["model"])
                assertEquals(if (compatible) medium else ConfigValue.Text("low"), start.options["depth"])
                val expected = if (compatible) listOf(SetOptionCall("warm", "depth", "medium")) else emptyList()
                assertEquals(expected, channel.setOptionCalls)
                host.client.createSession("claude-code", "/work/repo", start.options, null, start.preparedId)
                val sent = channel.createCalls.single()
                assertEquals("warm", sent["preparedId"]?.jsonPrimitive?.content)
                assertTrue("role" !in sent && "requestId" !in sent)
                val depth = sent["options"]?.jsonObject?.get("depth")?.jsonPrimitive?.content
                assertEquals(if (compatible) "medium" else "low", depth)
            }
        }
    }

    @Test
    fun `a different role preserves a manual model and effort after acknowledgement`() = runBlocking {
        val channel = FakePreparedChannel(onPrepare = { _, _ -> startSummary(listOf("low", "medium", "high")) })
        withPrepared(channel) { host, controller, key ->
            val model = ConfigValue.Text("sonnet")
            val effort = ConfigValue.Text("low")
            controller.pickOption(host, "claude-code", "model", model)
            controller.pickOption(host, "claude-code", "depth", effort)
            controller.awaitSettled()
            assertTrue(controller.state.value.optionPicks.isEmpty())
            val hints = RoleSuggests(model = "opus", effort = "high")
            val shown = resolveDraftOptions(host.state.value, controller.state.value, key, "claude-code", null, hints)
            val start = controller.optionsForStart(host, key, "claude-code", null, "another", hints)!!
            assertEquals(model, start.options["model"])
            assertEquals(effort, start.options["depth"])
            assertEquals(shown.config.startValues(shown.picks), start.options)

            // Switch roles again before the host publishes its next model list.
            val pending = ConfigValue.Text("haiku")
            controller.pickOption(host, "claude-code", "model", pending)
            val next = controller.optionsForStart(host, key, "claude-code", null, "third", hints)!!
            assertEquals(pending, next.options["model"])
            assertEquals(effort, next.options["depth"])
        }
    }

    @Test
    fun `quick role send respects delayed mode and model refusals`() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val channel = FakePreparedChannel(
            onPrepare = { _, _ -> startSummary(listOf("low", "high")) },
            onSetConfigOption = {
                gate.await()
                throw HostRpcException("invalid_params", "Refused")
            },
        )
        withPrepared(channel) { host, controller, key ->
            controller.pickOption(host, "claude-code", "mode", ConfigValue.Text("full"))
            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("opus"))
            val sending = async(start = CoroutineStart.UNDISPATCHED) {
                controller.optionsForStart(host, key, "claude-code", null, "writer", RoleSuggests(effort = "high"))
            }
            try {
                assertFalse(sending.isCompleted)
                gate.complete(Unit)
                val start = withTimeout(5_000) { sending.await()!! }
                assertEquals(listOf("mode", "model"), channel.setOptionCalls.map { it.optionId })
                assertEquals(ConfigValue.Text("ask"), start.options["mode"])
                assertEquals(ConfigValue.Text("sonnet"), start.options["model"])
                assertEquals(ConfigValue.Text("high"), start.options["depth"])
            } finally {
                gate.complete(Unit)
                sending.cancel()
            }
        }
    }

    @Test
    fun `a role alone does not wait forever for a session the computer took back`() = runTest {
        val channel = FakePreparedChannel(
            onPrepare = { _, attempt ->
                if (attempt == 2) CompletableDeferred<Unit>().await()
                startSummary(listOf("low", "high"))
            },
        )
        withPrepared(channel, UnconfinedTestDispatcher(testScheduler)) { host, controller, key ->
            channel.emitSessionRemoved("warm")
            assertTrue(controller.state.value.preparing)
            assertNull(controller.optionsForStart(host, key, "claude-code", null, "writer", null))
            assertEquals(120_000L, currentTime)
            assertFalse(controller.state.value.isRefreshingOptions)
            assertTrue(controller.state.value.outOfTime)
            assertNotNull(controller.state.value.error)
            // Nothing was picked that the saved list could lack, so the next send goes without a session.
            assertNotNull(controller.optionsForStart(host, key, "claude-code", null, "writer", null))
            assertEquals(2, channel.prepareCalls.size)
        }
    }

    @Test
    fun `sessions taken back on the way share one limit and another try keeps what was picked`() = runTest {
        val late = CompletableDeferred<Unit>()
        val channel = FakePreparedChannel(
            onPrepare = { call, attempt ->
                if (attempt == 2) delay(50_000)
                if (attempt == 3) late.await()
                // The computer answers the last two requests with the one session it opened for both.
                val model = if (attempt == 2) "sonnet" else call.options["model"] ?: "sonnet"
                preparedSummary("prep-${if (attempt == 3) 4 else attempt}", model)
            },
            onSetConfigOption = { if (it.sessionId == "prep-2") throw HostRpcException("not_found", "Session not found") },
        )
        withPrepared(channel, UnconfinedTestDispatcher(testScheduler)) { host, controller, key ->
            val opus = ConfigValue.Text("opus")
            controller.pickOption(host, "claude-code", "model", opus)
            channel.emitSessionRemoved("prep-1")
            assertNull(controller.optionsForStart(host, key, "claude-code", null, null, null))
            assertEquals(120_000L, currentTime)
            assertEquals(3, channel.prepareCalls.size)
            assertEquals(opus, controller.state.value.optionPicks["model"])

            val again = controller.optionsForStart(host, key, "claude-code", null, null, null)!!
            assertEquals("prep-4", again.preparedId)
            assertEquals(opus, again.options["model"])
            late.complete(Unit)
            assertEquals("prep-4", controller.state.value.preparedSessionId)
            assertFalse("prep-4" in channel.discardCalls)
        }
    }

    @Test
    fun `a slow session is still used and the next one has its own time`() = runTest {
        val channel = FakePreparedChannel(
            onPrepare = { call, attempt ->
                if (attempt > 1) delay(100_000)
                preparedSummary("prep-$attempt", call.options["model"] ?: "sonnet")
            },
        )
        withPrepared(channel, UnconfinedTestDispatcher(testScheduler)) { host, controller, key ->
            for (attempt in 2..3) {
                channel.emitSessionRemoved("prep-${attempt - 1}")
                val start = controller.optionsForStart(host, key, "claude-code", null, "writer", null)
                assertEquals("prep-$attempt", start?.preparedId)
            }
            advanceTimeBy(200_000)
            assertEquals("prep-3", controller.state.value.preparedSessionId)
            assertFalse(controller.state.value.outOfTime)
        }
    }

    private fun currentModelValue(
        host: HostModel,
        controller: NewSessionPreparedSessionController,
        key: String,
    ): String? {
        val opts = resolveNewSessionOptions(
            prepared = host.state.value.prepared,
            preparedForKey = controller.state.value.preparedForKey,
            expectedKey = key,
            agentId = "claude-code",
            agentOptions = listOf(AgentOptions(agentId = "claude-code", config = listOf(modelOption("sonnet")))),
            picks = controller.state.value.optionPicks,
        )
        return (opts.firstOrNull { it.id == "model" }?.value as? ConfigValue.Text)?.value
    }

    @Test
    fun `setConfigOption not_found invalidates stale prepared session, re-prepares, and preserves pick`() = runBlocking {
        val droppedIds = mutableSetOf("prep-1")
        lateinit var channel: FakePreparedChannel
        channel = FakePreparedChannel(
            onPrepare = { call, attempt ->
                val id = "prep-$attempt"
                // Simulate host honoring options passed to sessions.prepare on recovery.
                val model = call.options["model"] ?: "sonnet"
                preparedSummary(id = id, modelValue = model, openedAt = attempt * 1_000.0)
            },
            onSetConfigOption = { call ->
                if (call.sessionId in droppedIds) {
                    throw HostRpcException("not_found", "Session not found")
                }
            },
        )
        val host = HostModel(
            knownHost = testKnownHost(),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        try {
            val key = newSessionStartKey(host.id, "claude-code", "/work/repo")!!
            controller.syncTarget(
                host = host,
                agentId = "claude-code",
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = 1L,
            )
            assertEquals("prep-1", controller.state.value.preparedSessionId)
            assertEquals("sonnet", currentModelValue(host, controller, key))

            // User taps Claude Opus while prep-1 has already been dropped on the host.
            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("opus"))
            controller.awaitSettled()

            // Controller invalidated prep-1, re-prepared prep-2 with model=opus, and never reverted.
            assertEquals(2, channel.prepareCalls.size)
            assertEquals("opus", channel.prepareCalls[1].options["model"])
            assertEquals("prep-2", controller.state.value.preparedSessionId)
            assertEquals(key, controller.state.value.preparedForKey)
            assertEquals("prep-2", host.state.value.prepared?.id)
            assertNull(controller.state.value.error)
            assertEquals("opus", currentModelValue(host, controller, key))

            // Next tap targets the fresh prep-2 session instead of looping on prep-1.
            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("haiku"))
            controller.awaitSettled()
            assertEquals(2, channel.setOptionCalls.size)
            assertEquals(SetOptionCall("prep-1", "model", "opus"), channel.setOptionCalls[0])
            assertEquals(SetOptionCall("prep-2", "model", "haiku"), channel.setOptionCalls[1])
            assertEquals("haiku", currentModelValue(host, controller, key))
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun `SessionRemoved for active prepared session invalidates, preserves committed pick, and re-prepares`() = runBlocking {
        val channel = FakePreparedChannel(
            onPrepare = { call, attempt ->
                val model = call.options["model"] ?: "sonnet"
                preparedSummary(id = "prep-$attempt", modelValue = model, openedAt = attempt * 1_000.0)
            },
        )
        val host = HostModel(
            knownHost = testKnownHost(),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        try {
            val key = newSessionStartKey(host.id, "claude-code", "/work/repo")!!
            controller.syncTarget(
                host = host,
                agentId = "claude-code",
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = 1L,
            )
            assertEquals("prep-1", controller.state.value.preparedSessionId)

            // User picks opus on prep-1 and host confirms it in prepared summary (clearing optionPicks).
            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("opus"))
            channel.emitPreparedSummary(preparedSummary("prep-1", modelValue = "opus", openedAt = 1_500.0))
            controller.awaitSettled()
            assertEquals("opus", currentModelValue(host, controller, key))

            // Host drops prep-1 asynchronously via SessionRemoved.
            channel.emitSessionRemoved("prep-1")
            controller.awaitSettled()

            // Controller detected SessionRemoved, re-prepared prep-2 with opus preserved, and did not revert.
            assertEquals(2, channel.prepareCalls.size)
            assertEquals("opus", channel.prepareCalls[1].options["model"])
            assertEquals("prep-2", controller.state.value.preparedSessionId)
            assertEquals("prep-2", host.state.value.prepared?.id)
            assertEquals("opus", currentModelValue(host, controller, key))
            assertNull(controller.state.value.error)
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun `repeated not_found errors stop at bounded retry cap, keep user pick, and surface error`() = runBlocking {
        val channel = FakePreparedChannel(
            onPrepare = { _, attempt ->
                // Return sonnet so controller must call setConfigOption to apply opus, triggering not_found again.
                preparedSummary(id = "prep-$attempt", modelValue = "sonnet", openedAt = attempt * 1_000.0)
            },
            onSetConfigOption = {
                throw HostRpcException("not_found", "Prepared session expired")
            },
        )
        val host = HostModel(
            knownHost = testKnownHost(),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope, maxReprepareAttempts = 2)
        try {
            val key = newSessionStartKey(host.id, "claude-code", "/work/repo")!!
            controller.syncTarget(
                host = host,
                agentId = "claude-code",
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = 1L,
            )
            assertEquals("prep-1", controller.state.value.preparedSessionId)

            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("opus"))
            controller.awaitSettled()

            // Initial prepare + 2 bounded recovery attempts = 3 total prepare calls (no infinite loop).
            assertEquals(3, channel.prepareCalls.size)
            assertEquals(3, channel.setOptionCalls.size)
            assertNull(controller.state.value.preparedSessionId)
            assertNull(controller.state.value.preparedForKey)
            assertFalse(controller.state.value.preparing)
            assertEquals("Prepared session expired", controller.state.value.error)
            // User pick is preserved in fallback startConfig instead of silently reverting.
            assertEquals(ConfigValue.Text("opus"), controller.state.value.optionPicks["model"])
            assertEquals("opus", currentModelValue(host, controller, key))
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun `re-prepare failure surfaces error and preserves user pick`() = runBlocking {
        val channel = FakePreparedChannel(
            onPrepare = { _, attempt ->
                if (attempt == 1) {
                    preparedSummary(id = "prep-1", modelValue = "sonnet", openedAt = 1_000.0)
                } else {
                    throw HostRpcException("internal", "Host busy")
                }
            },
            onSetConfigOption = {
                throw HostRpcException("not_found", "Session not found")
            },
        )
        val host = HostModel(
            knownHost = testKnownHost(),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        try {
            val key = newSessionStartKey(host.id, "claude-code", "/work/repo")!!
            controller.syncTarget(
                host = host,
                agentId = "claude-code",
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = 1L,
            )
            controller.pickOption(host, "claude-code", "model", ConfigValue.Text("opus"))
            controller.awaitSettled()

            assertEquals(2, channel.prepareCalls.size)
            assertNull(controller.state.value.preparedSessionId)
            assertFalse(controller.state.value.preparing)
            assertEquals("Host busy", controller.state.value.error)
            assertEquals(ConfigValue.Text("opus"), controller.state.value.optionPicks["model"])
            assertEquals("opus", currentModelValue(host, controller, key))
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun `setProvider not_found invalidates stale prepared session and re-prepares with selected provider`() = runBlocking {
        val channel = FakePreparedChannel(
            onPrepare = { _, attempt ->
                preparedSummary(id = "prep-$attempt", modelValue = "sonnet", openedAt = attempt * 1_000.0)
            },
            onSetProvider = { sessionId, _ ->
                if (sessionId == "prep-1") {
                    throw HostRpcException("not_found", "Session not found")
                }
            },
        )
        val host = HostModel(
            knownHost = testKnownHost(),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        try {
            controller.syncTarget(
                host = host,
                agentId = "claude-code",
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = 1L,
            )
            val provider = SessionProviderArg.Provider(
                SessionProviderView(
                    providerId = "prov-custom",
                    model = "claude-opus-4",
                    protocol = ProviderProtocol.ANTHROPIC,
                ),
            )
            controller.setProvider(host, provider)
            controller.awaitSettled()

            assertEquals(2, channel.prepareCalls.size)
            assertEquals("prov-custom", channel.prepareCalls[1].providerId)
            assertEquals("prep-2", controller.state.value.preparedSessionId)
            assertTrue(channel.setProviderCalls.single().first == "prep-1")
            assertNotNull(host.state.value.prepared)
            assertNull(controller.state.value.error)
        } finally {
            controller.dispose()
            scope.cancel()
            host.stop()
        }
    }
}
