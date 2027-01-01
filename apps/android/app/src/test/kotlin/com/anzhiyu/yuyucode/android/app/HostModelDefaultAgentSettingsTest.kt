package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import com.anzhiyu.yuyucode.android.ui.newsession.SessionAccountChoice
import com.anzhiyu.yuyucode.android.ui.newsession.sessionStartAgent
import com.anzhiyu.yuyucode.kit.model.NewSessionPlace
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.hosts.formatDefaultAgentSettingLabel
import com.anzhiyu.yuyucode.android.ui.newsession.newSessionStartingAgentId
import com.anzhiyu.yuyucode.android.ui.newsession.reconcileNewSessionAgent
import com.anzhiyu.yuyucode.android.ui.newsession.resolveCrossComputerSwitch
import com.anzhiyu.yuyucode.android.ui.newsession.resolveNewSessionAgentId
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentAccount
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.DefaultAgentSetting
import com.anzhiyu.yuyucode.kit.model.resolveDefaultAgentSetting
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class HostModelDefaultAgentSettingsTest {

    private class SettingsHostChannel(
        var settingsJson: String,
        var agents: List<AgentStatus> = emptyList(),
        private val projects: List<Project> = emptyList(),
    ) : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 32)
        override val events: Flow<HostEvent> = _events

        suspend fun emitSettingsChanged(settingsPayloadJson: String) {
            val payload = YuyuJson.parseToJsonElement(
                """{"type":"settings.changed","settings":$settingsPayloadJson}""",
            ) as JsonObject
            _events.emit(HostEvent(name = "settings.changed", payload = payload))
        }

        val writes = mutableListOf<Pair<String, JsonObject>>()
        var onWrite: () -> Unit = {}
        var afterList: () -> Unit = {}
        var readError: String? = null
        var pending: CompletableDeferred<Unit>? = null
        var pendingWrite: CompletableDeferred<Unit>? = null
        var pendingAgents: CompletableDeferred<Unit>? = null

        suspend fun emitAgentStatus(status: AgentStatus) {
            val payload = YuyuJson.parseToJsonElement(
                """{"type":"agent.status","status":${YuyuJson.encodeToJsonElement(status)}}""",
            ) as JsonObject
            _events.emit(HostEvent(name = "agent.status", payload = payload))
        }

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "settings.get" -> {
                readError?.let { throw com.anzhiyu.yuyucode.kit.core.HostRpcException(it, "read") }
                val reply = YuyuJson.parseToJsonElement(settingsJson)
                pending?.await()
                reply
            }
            "settings.update", "settings.removeAgent" -> {
                writes += method to params
                onWrite()
                pendingWrite?.await()
                if (method == "settings.removeAgent") JsonNull else YuyuJson.parseToJsonElement(settingsJson)
            }
            "sessions.prepare", "sessions.create" -> {
                writes += method to params
                val id = params.getValue("agentId").jsonPrimitive.content
                if (method == "sessions.prepare") {
                    emitAgentStatus(agents.single { it.id == id }.copy(state = "starting"))
                }
                YuyuJson.parseToJsonElement("""{"id":"held-$id","agentId":"$id","projectPath":"/test","status":"ready"}""")
            }
            "sessions.list" -> YuyuJson.encodeToJsonElement(emptyList<SessionSummary>())
            "projects.list" -> YuyuJson.encodeToJsonElement(projects)
            "agents.list" -> {
                val reply = YuyuJson.encodeToJsonElement(agents)
                pendingAgents?.await()
                afterList()
                reply
            }
            "agents.options" -> YuyuJson.encodeToJsonElement(emptyList<AgentOptions>())
            "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
            else -> null
        }
    }

    @Test
    fun `a changed reset policy wins over pending reads and stale selections`() = runBlocking {
        val initial = """{"atLimit":{},"general":{"continueAfterLimit":true}}"""
        val updated = """{"atLimit":{"a":{"mode":"stop"}},"general":{"continueAfterLimit":true}}"""
        val channel = SettingsHostChannel(initial)
        val host = HostModel(
            knownHost = testKnownHost("Desk", 0x12),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val shown = requireNotNull(host.state.value.limitPolicy)
            channel.pending = CompletableDeferred()
            val write = async(Dispatchers.Unconfined) { host.saveLimitPolicy(shown, "a", true) { true } }
            channel.emitSettingsChanged(updated)
            channel.pending?.complete(Unit)
            assertFalse(write.await())
            val current = requireNotNull(host.state.value.limitPolicy)
            assertFalse(current.continuesAfterReset("a"))
            assertTrue(channel.writes.isEmpty())
            // A fresh read also detects changes when no event has arrived.
            assertFalse(host.saveLimitPolicy(current, "a", null) { true })
            assertEquals(shown, host.state.value.limitPolicy)
            assertTrue(channel.writes.isEmpty())
            assertTrue(host.saveLimitPolicy(shown, "a", true) { true })
            assertEquals(1, channel.writes.size)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `refreshing the same settings or only agent B allows one write to A`() = runBlocking {
        val initial = """{"atLimit":{},"general":{"continueAfterLimit":true}}"""
        val changedB = """{"atLimit":{"b":{"mode":"stop"}},"general":{"continueAfterLimit":true}}"""
        for (refresh in listOf(initial, changedB)) {
            val channel = SettingsHostChannel(initial)
            val host = HostModel(
                knownHost = testKnownHost("Desk", 0x13),
                channel = channel,
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
            )
            try {
                val shown = requireNotNull(host.state.value.limitPolicy)
                channel.pending = CompletableDeferred()
                val write = async(Dispatchers.Unconfined) { host.saveLimitPolicy(shown, "a", false) { true } }
                channel.emitSettingsChanged(refresh)
                channel.pending?.complete(Unit)
                assertTrue(write.await())
                assertEquals("settings.update", channel.writes.single().first)
                assertEquals(
                    YuyuJson.parseToJsonElement("""{"patch":{"atLimit":{"a":{"mode":"stop"}}}}"""),
                    channel.writes.single().second,
                )
                // A stale receipt cannot undo B's change.
                assertEquals(refresh == changedB, host.state.value.limitPolicy?.hasRule("b"))
            } finally {
                host.stop()
            }
        }
    }

    private fun testKnownHost(name: String, keyByte: Byte) = KnownHost(
        name = name,
        publicKey = ByteArray(32) { keyByte },
    )

    private fun readyAgent(id: String, name: String, isDefault: Boolean = true) = AgentStatus(
        id = id,
        name = name,
        state = "ready",
        isDefault = isDefault,
    )

    @Test
    fun `HostModel loads general defaultAgent on connect and updates live on settings changed`() = runBlocking {
        val agents = listOf(
            readyAgent("claude-code", "Claude Code", isDefault = true),
            readyAgent("codex", "Codex", isDefault = true),
            readyAgent("antigravity", "Google Antigravity", isDefault = true),
        )
        val channel = SettingsHostChannel(
            settingsJson = """
                {
                  "general": { "sessionTitles": true, "defaultAgent": "antigravity" },
                  "disabledAgents": [],
                  "remote": { "enabled": true, "name": "Studio" },
                  "cloud": { "enabled": true }
                }
            """.trimIndent(),
            agents = agents,
            projects = listOf(Project(path = "/Users/dev/app", name = "app", lastOpenedAt = 100.0)),
        )
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x11),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val initialState = host.state.value
            assertTrue(initialState.hostSettingsLoaded)
            assertEquals("antigravity", initialState.defaultAgentId)
            assertEquals(emptySet<String>(), initialState.disabledAgentIds)
            assertEquals(
                "antigravity",
                resolveNewSessionAgentId(
                    usableAgents = initialState.agents.menuAgents(),
                    configuredDefaultAgentId = initialState.defaultAgentId,
                    disabledAgentIds = initialState.disabledAgentIds,
                ),
            )

            assertTrue(initialState.agentOrder.isEmpty())
            channel.emitSettingsChanged(
                """{"general":{"defaultAgent":"antigravity"},"agentOrder":["codex~work","codex"]}""",
            )
            assertEquals(listOf("codex~work", "codex"), host.state.value.agentOrder)

            // Live settings.changed disabling antigravity forces a safe fallback.
            channel.emitSettingsChanged(
                """
                {
                  "general": { "sessionTitles": true, "defaultAgent": "antigravity" },
                  "disabledAgents": ["antigravity"],
                  "remote": { "enabled": true, "name": "Studio" },
                  "cloud": { "enabled": false }
                }
                """.trimIndent(),
            )
            val afterDisable = host.state.value
            assertFalse(afterDisable.cloudEnabled)
            assertEquals("antigravity", afterDisable.defaultAgentId)
            assertEquals(setOf("antigravity"), afterDisable.disabledAgentIds)
            val reconciledDisable = reconcileNewSessionAgent(
                currentAgentId = "antigravity",
                agentNeedsChoice = false,
                agentUserSelected = false,
                usableAgents = afterDisable.agents.menuAgents(),
                configuredDefaultAgentId = afterDisable.defaultAgentId,
                disabledAgentIds = afterDisable.disabledAgentIds,
            )
            assertEquals("claude-code", reconciledDisable.agentId)
            assertTrue(reconciledDisable.agentChanged)

            // Live settings.changed switching defaultAgent to codex updates HostUiState immediately.
            channel.emitSettingsChanged(
                """
                {
                  "general": { "sessionTitles": true, "defaultAgent": "codex" },
                  "disabledAgents": [],
                  "remote": { "enabled": true, "name": "Studio" },
                  "cloud": { "enabled": true }
                }
                """.trimIndent(),
            )
            val afterSwitch = host.state.value
            assertTrue(afterSwitch.cloudEnabled)
            assertEquals("codex", afterSwitch.defaultAgentId)
            assertEquals(emptySet<String>(), afterSwitch.disabledAgentIds)

            // Clearing defaultAgent back to null ("Ask each time") clears defaultAgentId cleanly.
            channel.emitSettingsChanged(
                """
                {
                  "general": { "sessionTitles": true, "defaultAgent": null },
                  "disabledAgents": [],
                  "remote": { "enabled": true, "name": "Studio" },
                  "cloud": { "enabled": true }
                }
                """.trimIndent(),
            )
            assertNull(host.state.value.defaultAgentId)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `switching between two HostModels resolves each host default agent and project match`() = runBlocking {
        val agentsA = listOf(
            readyAgent("claude-code", "Claude Code"),
            readyAgent("antigravity", "Google Antigravity"),
        )
        val agentsB = listOf(
            readyAgent("claude-code", "Claude Code"),
            readyAgent("antigravity", "Google Antigravity"),
            readyAgent("antigravity~skauto", "skauto", isDefault = false),
        )
        val hostA = HostModel(
            knownHost = testKnownHost("MacBook", 0x21),
            channel = SettingsHostChannel(
                settingsJson = """{"general":{"defaultAgent":"claude-code"}}""",
                agents = agentsA,
                projects = listOf(Project(path = "/Users/me/repo", name = "repo", lastOpenedAt = 10.0)),
            ),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val hostB = HostModel(
            knownHost = testKnownHost("Workstation", 0x22),
            channel = SettingsHostChannel(
                settingsJson = """{"general":{"defaultAgent":"antigravity~skauto"}}""",
                agents = agentsB,
                projects = listOf(Project(path = "/srv/work/repo", name = "repo", lastOpenedAt = 20.0)),
            ),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val stateA = hostA.state.value
            val stateB = hostB.state.value
            assertEquals("claude-code", stateA.defaultAgentId)
            assertEquals("antigravity~skauto", stateB.defaultAgentId)

            val initialAgentA = resolveNewSessionAgentId(
                usableAgents = stateA.agents.menuAgents(),
                configuredDefaultAgentId = stateA.defaultAgentId,
                disabledAgentIds = stateA.disabledAgentIds,
            )
            assertEquals("claude-code", initialAgentA)

            // Switching from hostA (auto-selected default) to hostB picks hostB's default agent
            // and matches the project across hosts by name.
            val switched = resolveCrossComputerSwitch(
                prevNoProject = false,
                prevProjectPath = "/Users/me/repo",
                prevProjectName = "repo",
                prevAgentId = initialAgentA,
                prevAgentName = "Claude Code",
                targetHostName = stateB.name,
                targetProjects = stateB.projects,
                targetUsableAgents = stateB.agents.menuAgents(),
                prevAgentExplicit = false,
                targetDefaultAgentId = stateB.defaultAgentId,
                targetDisabledAgentIds = stateB.disabledAgentIds,
                formatProjectMissing = { p, h -> "$p missing on $h" },
                formatAgentMissing = { a, h -> "$a missing on $h" },
            )
            assertEquals("/srv/work/repo", switched.projectPath)
            assertEquals("antigravity~skauto", switched.agentId)
            assertFalse(switched.agentNeedsChoice)
            assertFalse(switched.agentUserSelected)
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun accountChangeReachesPrepareAndCreate() = runBlocking {
        val a = readyAgent("codex", "Work").copy(account = AgentAccount("account", "Work", id = "first"))
        val b = readyAgent("codex~b", "Work", false)
        val c = readyAgent("codex~c", "Work", false).copy(account = AgentAccount("account", "Work", id = "third"))
        val channel = SettingsHostChannel(
            """{"general":{"defaultAgent":"codex"},"disabledAgents":["other"],"agentOrder":["codex","codex~b"]}""",
            listOf(a, b, c),
        )
        val host = HostModel(knownHost = testKnownHost("Test", 0x21), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            assertEquals(a.id, sessionStartAgent(host.state.value, null))
            assertTrue(channel.writes.isEmpty())
            channel.onWrite = { channel.settingsJson = channel.settingsJson.replace("\"codex\"}", "\"codex~b\"}") }
            host.changeAccount(AccountAction.Default, b) { true }
            assertEquals("""{"patch":{"general":{"defaultAgent":"codex~b"}}}""", channel.writes.single().second.toString())
            val selected = requireNotNull(sessionStartAgent(host.state.value, null))
            val prepared = host.client.prepareSession(selected, null)
            assertEquals("starting", host.state.value.agents.single { it.id == b.id }.state)
            val sending = requireNotNull(sessionStartAgent(host.state.value, null))
            assertEquals(b.id, sending)
            host.client.createSession(sending, null, prompt = emptyList(), preparedId = prepared.id)
            assertEquals(listOf("settings.update", "sessions.prepare", "sessions.create"), channel.writes.map { it.first })
            assertTrue(channel.writes.takeLast(2).all { it.second.getValue("agentId").jsonPrimitive.content == b.id })
            assertEquals("held-codex~b", channel.writes.last().second.getValue("preparedId").jsonPrimitive.content)
            assertEquals(a.id, sessionStartAgent(host.state.value, a.id, SessionAccountChoice(a)))
            val draft = NewSessionPlace(host.id, agentId = a.id, accountId = a.account?.id)
            assertEquals(a.id, sessionStartAgent(host.state.value, draft.agentId, SessionAccountChoice(draft.accountId)))
            assertEquals(listOf(a.id, b.id), host.state.value.agentOrder)
            channel.onWrite = {
                channel.settingsJson = channel.settingsJson.replace("""["other"]""", """["other","codex~c"]""")
                channel.agents = listOf(b, a, c.copy(disabled = true))
            }
            host.changeAccount(AccountAction.Disable, c) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"disabledAgents":["other","codex~c"]},"disabledAgentIds":["codex~c"]}"""),
                channel.writes.last().second,
            )
            channel.onWrite = {
                channel.settingsJson = channel.settingsJson.replace("""["other","codex~c"]""", """["other"]""")
                channel.agents = listOf(b, a, c)
            }
            host.changeAccount(AccountAction.Enable, c.copy(disabled = true)) { true }
            assertEquals(setOf("other"), host.state.value.disabledAgentIds)
            channel.onWrite = { channel.agents = listOf(b, a) }
            host.changeAccount(AccountAction.Remove, c) { true }
            assertEquals("settings.removeAgent", channel.writes.last().first)
            assertEquals(
                YuyuJson.parseToJsonElement("""{"agentId":"codex~c","trash":false,"expectedLoginId":"third"}"""),
                channel.writes.last().second,
            )
            assertEquals(b.id, sessionStartAgent(host.state.value, null))
        } finally {
            host.stop()
        }
    }

    @Test
    fun staleAccountWritesRefreshOnceWithoutRetrying() = runBlocking {
        val target = readyAgent("codex~work", "Work", false).copy(account = AgentAccount("account", "Work", id = "old"))
        for ((action, method) in listOf(AccountAction.Disable to "settings.update", AccountAction.Remove to "settings.removeAgent")) {
            val channel = SettingsHostChannel("""{"general":{"defaultAgent":null},"disabledAgents":[]}""", listOf(target))
            val host = HostModel(knownHost = testKnownHost("Test", 0x24), channel = channel, deviceCache = null,
                dispatcher = Dispatchers.Unconfined)
            try {
                var refreshes = 0
                channel.onWrite = {
                    channel.agents = listOf(target.copy(account = target.account?.copy(id = "new")))
                    channel.afterList = { refreshes++ }
                    throw HostRpcException("stale", "Confirm again")
                }
                val result = runCatching { host.changeAccount(action, target) { true } }
                assertTrue(result.exceptionOrNull() is AccountConfirmationChanged, method)
                withTimeout(5_000) { host.state.first { it.agents.singleOrNull()?.account?.id == "new" } }
                assertEquals(listOf(method), channel.writes.map { it.first })
                assertEquals(1, refreshes, method)
                assertFalse(host.state.value.changingAccount)
            } finally {
                host.stop()
            }
        }
    }

    @Test
    fun legacyHostAppliesAccountWritesIgnoringNewFields() = runBlocking {
        val target = readyAgent("codex~work", "Work", false).copy(account = AgentAccount("account", "Work", id = "login"))
        val initial = """{"general":{"defaultAgent":null},"disabledAgents":["other"]}"""
        val channel = SettingsHostChannel(initial, listOf(target))
        val host = HostModel(knownHost = testKnownHost("Test", 0x25), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            channel.onWrite = {
                val patch = channel.writes.last().second.getValue("patch") as JsonObject
                val disabled = patch.getValue("disabledAgents")
                channel.settingsJson = """{"general":{"defaultAgent":null},"disabledAgents":$disabled}"""
                channel.agents = listOf(target.copy(disabled = true))
            }
            host.changeAccount(AccountAction.Disable, target) { true }
            assertEquals(setOf("other", target.id), host.state.value.disabledAgentIds)
            channel.onWrite = {
                val id = channel.writes.last().second.getValue("agentId").jsonPrimitive.content
                channel.agents = channel.agents.filterNot { it.id == id }
                channel.settingsJson = initial
            }
            host.changeAccount(AccountAction.Remove, target.copy(disabled = true)) { true }
            assertEquals(listOf("settings.update", "settings.removeAgent"), channel.writes.map { it.first })
            assertEquals(setOf("other"), host.state.value.disabledAgentIds)
            assertTrue(channel.agents.isEmpty())
        } finally {
            host.stop()
        }
    }

    @Test
    fun loginPushInvalidatesRemovalWhileOldAgentListIsPending() = runBlocking {
        val original = readyAgent("codex~work", "Work", false).copy(account = AgentAccount("account", "Work", id = "a"))
        val replacement = original.copy(account = original.account?.copy(id = "b"))
        val channel = SettingsHostChannel("""{"general":{"defaultAgent":null},"disabledAgents":[]}""", listOf(original))
        val host = HostModel(knownHost = testKnownHost("Test", 0x23), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        val release = CompletableDeferred<Unit>()
        try {
            channel.pendingAgents = release
            val removal = async(Dispatchers.Unconfined) {
                runCatching { host.changeAccount(AccountAction.Remove, original) { true } }
            }
            assertFalse(removal.isCompleted)
            channel.agents = listOf(replacement)
            channel.emitAgentStatus(replacement)
            assertEquals("b", host.state.value.agents.single().account?.id)
            release.complete(Unit)
            val result = removal.await()
            assertTrue(channel.writes.isEmpty(), "The old confirmation must not remove the new login")
            assertTrue(result.exceptionOrNull() is AccountConfirmationChanged)
            assertFalse(host.state.value.changingAccount)
            assertEquals("b", host.state.value.agents.single().account?.id)

            channel.onWrite = { channel.agents = emptyList() }
            host.changeAccount(AccountAction.Remove, replacement) { true }
            assertEquals("settings.removeAgent", channel.writes.single().first)
        } finally {
            release.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun savingCompactThresholdKeepsNewerAccountSettings() = runBlocking {
        val channel = SettingsHostChannel("""{"general":{"defaultAgent":"antigravity"}}""")
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x11), channel = channel,
            deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        val gate = CompletableDeferred<Unit>()
        try {
            channel.pendingWrite = gate
            val saving = async(Dispatchers.Unconfined) { host.saveAntigravityThreshold(null) }
            assertEquals("settings.update", channel.writes.single().first)
            channel.emitSettingsChanged("""{"general":{"defaultAgent":"codex"},"disabledAgents":["antigravity"]}""")
            gate.complete(Unit)
            saving.await()
            assertEquals("codex", host.state.value.defaultAgentId)
            assertEquals(setOf("antigravity"), host.state.value.disabledAgentIds)
        } finally {
            gate.complete(Unit)
            host.stop()
        }
    }

    @Test
    fun lateReadAndStaleConfirmationCannotChangeAccounts() = runBlocking {
        val a = readyAgent("a", "Same").copy(account = AgentAccount("account", "Work", id = "one"))
        val b = readyAgent("b", "Same")
        val channel = SettingsHostChannel("""{"general":{"defaultAgent":"a"},"disabledAgents":[]}""", listOf(a, b))
        val host = HostModel(knownHost = testKnownHost("Test", 0x22), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            val release = CompletableDeferred<Unit>()
            channel.pending = release
            assertNull(sessionStartAgent(host.state.value.copy(settingsReadFinished = false), null))
            val read = async(Dispatchers.Unconfined) { host.refreshHostSettings() }
            channel.settingsJson = """{"general":{"defaultAgent":"b"},"disabledAgents":[]}"""
            channel.emitSettingsChanged(channel.settingsJson)
            release.complete(Unit)
            read.await()
            assertEquals("b", host.state.value.defaultAgentId)
            assertTrue(runCatching { host.changeAccount(AccountAction.Remove, a) { false } }.isFailure)
            channel.agents = listOf(a.copy(account = a.account?.copy(id = "two")), b)
            assertTrue(runCatching { host.changeAccount(AccountAction.Remove, a) { true } }.isFailure)
            channel.settingsJson = """{"general":{},"disabledAgents":[]}"""
            assertTrue(runCatching { host.changeAccount(AccountAction.Default, b) { true } }.isFailure)
            assertTrue(channel.writes.isEmpty())
            channel.settingsJson = """{"general":{"defaultAgent":null},"disabledAgents":[]}"""
            assertTrue(runCatching { host.changeAccount(AccountAction.Default, b) { true } }.isFailure)
            assertEquals(1, channel.writes.size)
            val blocked = CompletableDeferred<Unit>()
            channel.pending = blocked
            val first = async(Dispatchers.Unconfined) {
                runCatching { host.changeAccount(AccountAction.Default, b) { true } }
            }
            assertTrue(runCatching { host.changeAccount(AccountAction.Default, b) { true } }.isFailure)
            blocked.complete(Unit)
            assertTrue(first.await().isFailure)
            assertEquals(2, channel.writes.size)
            for (bad in listOf(b.copy(signIn = "required"), b.copy(registered = false), b.copy(disabled = true),
                b.copy(credentialExpired = true), b.copy(state = "failed"),
                b.copy(subscription = AgentStatus.Subscription(stopped = AgentStatus.Subscription.Stopped(1.0))))) {
                assertEquals(a.id, resolveNewSessionAgentId(listOf(a, bad), b.id))
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun disabledListIsReadAfterRegistrationConfirmation() = runBlocking {
        val target = readyAgent("codex", "Work")
        val channel = SettingsHostChannel("""{"general":{},"disabledAgents":[]}""", listOf(target))
        val host = HostModel(knownHost = testKnownHost("Test", 0x21), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            channel.afterList = { channel.readError = "timeout" }
            assertTrue(runCatching { host.changeAccount(AccountAction.Disable, target) { true } }.isFailure)
            assertTrue(channel.writes.isEmpty())
            channel.readError = null
            channel.afterList = { channel.settingsJson = """{"general":{},"disabledAgents":["other"]}""" }
            channel.onWrite = {
                channel.afterList = {}
                channel.settingsJson = """{"general":{},"disabledAgents":["other","codex"]}"""
                channel.agents = listOf(target.copy(disabled = true))
            }
            host.changeAccount(AccountAction.Disable, target) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"disabledAgents":["other","codex"]},"disabledAgentIds":["codex"]}"""),
                channel.writes.single().second,
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun settingsTimeoutKeepsTheOnlyLiveRegisteredAgentAvailable() = runBlocking {
        val target = readyAgent("codex", "Work").copy(
            registered = true, disabled = false, account = AgentAccount("account", "Work", id = "one"),
        )
        val channel = SettingsHostChannel("{}", listOf(target)).apply { readError = "timeout" }
        val host = HostModel(knownHost = testKnownHost("Test", 0x21), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            host.refreshHostSettings()
            val state = host.state.value
            assertTrue(state.settingsReadFailed)
            assertEquals(target.id, sessionStartAgent(state, null))
            assertNull(sessionStartAgent(state.copy(changingAccount = true), null))
            assertNull(sessionStartAgent(state.copy(settingsReadFinished = false), null))
            assertNull(sessionStartAgent(state.copy(disabledAgentIds = setOf(target.id)), null))
            val other = target.copy(id = "codex~other", account = target.account?.copy(id = "two"))
            assertNull(sessionStartAgent(state.copy(agents = listOf(target, other)), null))
            assertNull(sessionStartAgent(state, other.id, SessionAccountChoice(other)))
            assertNull(sessionStartAgent(state, target.id, SessionAccountChoice(target.copy(account = other.account))))
            for (invalid in listOf(
                target.copy(disabled = true), target.copy(hidden = true), target.copy(registered = false),
                target.copy(credentialExpired = true), target.copy(signIn = "required"), target.copy(state = "failed"),
            )) {
                assertNull(sessionStartAgent(state.copy(agents = listOf(invalid)), null))
            }
            val prepared = host.client.prepareSession(requireNotNull(sessionStartAgent(state, null)), null)
            host.client.createSession(requireNotNull(sessionStartAgent(host.state.value, null)), null,
                prompt = emptyList(), preparedId = prepared.id)
            assertEquals(listOf("sessions.prepare", "sessions.create"), channel.writes.map { it.first })
            assertTrue(channel.writes.all { it.second.getValue("agentId").jsonPrimitive.content == target.id })

            val release = CompletableDeferred<Unit>()
            channel.pendingAgents = release
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            assertNull(sessionStartAgent(host.state.value, null))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            assertTrue(host.state.value.settingsReadFailed)
            assertEquals(target.id, host.state.value.agents.single().id)
            assertNull(sessionStartAgent(host.state.value, null))
            release.complete(Unit)
            assertEquals(target.id, sessionStartAgent(host.state.value, null))

            channel.readError = null
            channel.settingsJson = """{"disabledAgents":["codex"]}"""
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            assertTrue(host.state.value.hostSettingsLoaded)
            assertFalse(host.state.value.settingsReadFailed)
            assertNull(sessionStartAgent(host.state.value, null))
        } finally {
            host.stop()
        }
    }

    @Test
    fun settingsTimeoutWithoutRegistrationFlagsRequiresAPickButUnknownMethodDoesNot() = runBlocking {
        val target = readyAgent("codex", "Work")
        val channel = SettingsHostChannel("{}", listOf(target)).apply { readError = "timeout" }
        val host = HostModel(knownHost = testKnownHost("Test", 0x21), channel = channel, deviceCache = null,
            dispatcher = Dispatchers.Unconfined)
        try {
            host.refreshHostSettings()
            val state = host.state.value
            assertNull(sessionStartAgent(state, null))
            assertEquals(target.id, sessionStartAgent(state, target.id, SessionAccountChoice(target)))
            channel.readError = "unknown_method"
            host.refreshHostSettings()
            assertEquals(target.id, sessionStartAgent(host.state.value, null))
        } finally {
            host.stop()
        }
    }

    @Test
    fun `defaultAgentUnset switches cleanly between last and ask and stays compatible with older hosts`() = runBlocking {
        val agents = listOf(
            readyAgent("claude-code", "Claude Code"),
            readyAgent("codex", "Codex"),
        )
        val modernChannel = SettingsHostChannel(
            settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last"},"disabledAgents":[]}""",
            agents = agents,
        )
        val modernHost = HostModel(
            knownHost = testKnownHost("Modern", 0x31),
            channel = modernChannel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertNull(modernHost.state.value.defaultAgentId)
            assertEquals("last", modernHost.state.value.defaultAgentUnset)

            // Picking "Ask each time" when host is in "last" sends both defaultAgent=null and defaultAgentUnset="ask".
            modernChannel.onWrite = {
                modernChannel.settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"ask"},"disabledAgents":[]}"""
            }
            modernHost.changeAccount(AccountAction.Default, null) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"general":{"defaultAgent":null,"defaultAgentUnset":"ask"}}}"""),
                modernChannel.writes.last().second,
            )
            assertNull(modernHost.state.value.defaultAgentId)
            assertEquals("ask", modernHost.state.value.defaultAgentUnset)

            // Picking "Last used" sends defaultAgent=null and defaultAgentUnset="last" without re-reading agents.
            var extraAgentReads = 0
            modernChannel.afterList = { extraAgentReads += 1 }
            modernChannel.onWrite = {
                modernChannel.settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last"},"disabledAgents":[]}"""
            }
            modernHost.changeAccount(AccountAction.LastUsed, null) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"general":{"defaultAgent":null,"defaultAgentUnset":"last"}}}"""),
                modernChannel.writes.last().second,
            )
            assertEquals("last", modernHost.state.value.defaultAgentUnset)
            assertEquals(0, extraAgentReads)

            // Picking a specific agent leaves defaultAgentUnset out of the patch.
            modernChannel.onWrite = {
                modernChannel.settingsJson = """{"general":{"defaultAgent":"codex","defaultAgentUnset":"last"},"disabledAgents":[]}"""
            }
            modernHost.changeAccount(AccountAction.Default, agents[1]) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"general":{"defaultAgent":"codex"}}}"""),
                modernChannel.writes.last().second,
            )
            assertEquals("codex", modernHost.state.value.defaultAgentId)

            // Host returning a mismatched defaultAgentUnset fails verification for both Ask and LastUsed.
            modernChannel.onWrite = {
                modernChannel.settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last"},"disabledAgents":[]}"""
            }
            assertTrue(runCatching { modernHost.changeAccount(AccountAction.Default, null) { true } }.isFailure)

            modernChannel.onWrite = {
                modernChannel.settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"ask"},"disabledAgents":[]}"""
            }
            assertTrue(runCatching { modernHost.changeAccount(AccountAction.LastUsed, null) { true } }.isFailure)
        } finally {
            modernHost.stop()
        }

        // Older host that does not report defaultAgentUnset: Ask sends only defaultAgent=null; LastUsed is rejected before writing.
        val legacyChannel = SettingsHostChannel(
            settingsJson = """{"general":{"defaultAgent":"codex"},"disabledAgents":[]}""",
            agents = agents,
        )
        val legacyHost = HostModel(
            knownHost = testKnownHost("Legacy", 0x32),
            channel = legacyChannel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertNull(legacyHost.state.value.defaultAgentUnset)
            assertTrue(runCatching { legacyHost.changeAccount(AccountAction.LastUsed, null) { true } }.isFailure)
            assertTrue(legacyChannel.writes.isEmpty())

            legacyChannel.onWrite = {
                legacyChannel.settingsJson = """{"general":{"defaultAgent":null},"disabledAgents":[]}"""
            }
            legacyHost.changeAccount(AccountAction.Default, null) { true }
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"general":{"defaultAgent":null}}}"""),
                legacyChannel.writes.single().second,
            )
            assertNull(legacyHost.state.value.defaultAgentId)
            assertNull(legacyHost.state.value.defaultAgentUnset)
        } finally {
            legacyHost.stop()
        }
    }

    @Test
    fun `resolveDefaultAgentSetting preserves disabled and unlisted agents and distinguishes last from ask`() {
        val active = readyAgent("claude-code", "Claude Code")
        val disabled = readyAgent("codex", "Codex").copy(disabled = true)
        val agents = listOf(active, disabled)

        val activeSetting = resolveDefaultAgentSetting("claude-code", "last")
        assertEquals(DefaultAgentSetting.Agent("claude-code"), activeSetting)
        assertEquals("Claude Code", formatDefaultAgentSettingLabel(activeSetting, agents, "Last used", "Ask each time"))

        val disabledSetting = resolveDefaultAgentSetting("codex", "last")
        assertEquals(DefaultAgentSetting.Agent("codex"), disabledSetting)
        assertEquals("Codex", formatDefaultAgentSettingLabel(disabledSetting, agents, "Last used", "Ask each time"))

        val unlistedSetting = resolveDefaultAgentSetting("ghost~1", "ask")
        assertEquals(DefaultAgentSetting.Agent("ghost~1"), unlistedSetting)
        assertEquals("ghost~1", formatDefaultAgentSettingLabel(unlistedSetting, agents, "Last used", "Ask each time"))

        val lastSetting = resolveDefaultAgentSetting(null, "last")
        assertEquals(DefaultAgentSetting.LastUsed, lastSetting)
        assertEquals("Last used", formatDefaultAgentSettingLabel(lastSetting, agents, "Last used", "Ask each time"))

        val askSetting = resolveDefaultAgentSetting(null, "ask")
        assertEquals(DefaultAgentSetting.Ask, askSetting)
        assertEquals("Ask each time", formatDefaultAgentSettingLabel(askSetting, agents, "Last used", "Ask each time"))

        val legacyAskSetting = resolveDefaultAgentSetting(null, null)
        assertEquals(DefaultAgentSetting.Ask, legacyAskSetting)
        assertEquals("Ask each time", formatDefaultAgentSettingLabel(legacyAskSetting, agents, "Last used", "Ask each time"))
    }

    @Test
    fun `new session follows host lastUsedAgent when defaultAgentUnset is last and preserves precedence`() = runBlocking {
        val a = readyAgent("codex~a", "A").copy(account = AgentAccount("account", "A", id = "login-a"))
        val b = readyAgent("codex~b", "B", isDefault = false).copy(account = AgentAccount("account", "B", id = "login-b"))
        val c = readyAgent("codex~c", "C", isDefault = false).copy(account = AgentAccount("account", "C", id = "login-c"))
        val d = readyAgent("codex~d", "D", isDefault = false).copy(account = AgentAccount("account", "D", id = "login-d"))
        val agents = listOf(a, b, c, d)

        val channel = SettingsHostChannel(
            settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last","lastUsedAgent":"  codex~b  "},"disabledAgents":[]}""",
            agents = agents,
            projects = listOf(Project(path = "/work/app", name = "app", lastOpenedAt = 10.0)),
        )
        val host = HostModel(
            knownHost = testKnownHost("HostOne", 0x41),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val state = host.state.value
            assertNull(state.defaultAgentId)
            assertEquals("last", state.defaultAgentUnset)
            assertEquals("codex~b", state.lastUsedAgentId)
            assertEquals(DefaultAgentSetting.LastUsed, resolveDefaultAgentSetting(state.defaultAgentId, state.defaultAgentUnset))

            // 1. Initial open and prepare both pick b even though first item / prior local agent is a.
            val initial = reconcileNewSessionAgent(
                currentAgentId = a.id,
                agentNeedsChoice = false,
                agentUserSelected = false,
                usableAgents = state.agents.menuAgents(),
                configuredDefaultAgentId = state.newSessionStartingAgentId(),
                disabledAgentIds = state.disabledAgentIds,
            )
            assertEquals(b.id, initial.agentId)
            assertFalse(initial.agentUserSelected)
            val startId = requireNotNull(sessionStartAgent(state, null))
            assertEquals(b.id, startId)
            host.client.prepareSession(startId, null)
            assertEquals("sessions.prepare", channel.writes.last().first)
            assertEquals(b.id, channel.writes.last().second.getValue("agentId").jsonPrimitive.content)

            // Explicit choice d takes precedence over lastUsedAgent b.
            val explicitD = reconcileNewSessionAgent(
                currentAgentId = d.id,
                agentNeedsChoice = false,
                agentUserSelected = true,
                usableAgents = state.agents.menuAgents(),
                configuredDefaultAgentId = state.newSessionStartingAgentId(),
                disabledAgentIds = state.disabledAgentIds,
            )
            assertEquals(d.id, explicitD.agentId)
            assertTrue(explicitD.agentUserSelected)
            assertEquals(d.id, sessionStartAgent(state, d.id, SessionAccountChoice(d)))

            // Fixed default c takes precedence over lastUsedAgent b; explicit d still wins over c.
            channel.emitSettingsChanged(
                """{"general":{"defaultAgent":"codex~c","defaultAgentUnset":"last","lastUsedAgent":"codex~b"},"disabledAgents":[]}""",
            )
            val pinnedState = host.state.value
            assertEquals(c.id, pinnedState.defaultAgentId)
            assertEquals(c.id, pinnedState.newSessionStartingAgentId())
            assertEquals(c.id, sessionStartAgent(pinnedState, null))
            assertEquals(d.id, sessionStartAgent(pinnedState, d.id, SessionAccountChoice(d)))

            // Disabled fixed default c does not jump to lastUsedAgent b; falls back to first usable a.
            channel.emitSettingsChanged(
                """{"general":{"defaultAgent":"codex~c","defaultAgentUnset":"last","lastUsedAgent":"codex~b"},"disabledAgents":["codex~c"]}""",
            )
            assertEquals(a.id, sessionStartAgent(host.state.value, null))

            // 2. Disabled or removed b falls back to first usable a; unavailable explicit choice returns null.
            channel.emitSettingsChanged(
                """{"general":{"defaultAgent":null,"defaultAgentUnset":"last","lastUsedAgent":"codex~b"},"disabledAgents":["codex~b"]}""",
            )
            assertEquals(a.id, sessionStartAgent(host.state.value, null))
            val removedB = host.state.value.copy(agents = listOf(a, c, d), disabledAgentIds = emptySet())
            assertEquals(a.id, sessionStartAgent(removedB, null))
            val replacedD = host.state.value.copy(
                agents = listOf(a, b, c, d.copy(account = AgentAccount("account", "D", id = "other-login"))),
                disabledAgentIds = emptySet(),
            )
            assertNull(sessionStartAgent(replacedD, d.id, SessionAccountChoice(d)))

            // 3. Switching to another computer uses the target computer's own lastUsedAgent (never carries host 1's).
            val hostTwo = HostModel(
                knownHost = testKnownHost("HostTwo", 0x42),
                channel = SettingsHostChannel(
                    settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last","lastUsedAgent":"codex~c"},"disabledAgents":[]}""",
                    agents = agents,
                    projects = listOf(Project(path = "/srv/app", name = "app", lastOpenedAt = 20.0)),
                ),
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
            )
            try {
                val stateTwo = hostTwo.state.value
                val switched = resolveCrossComputerSwitch(
                    prevNoProject = false,
                    prevProjectPath = "/work/app",
                    prevProjectName = "app",
                    prevAgentId = b.id,
                    prevAgentName = "B",
                    targetHostName = stateTwo.name,
                    targetProjects = stateTwo.projects,
                    targetUsableAgents = stateTwo.agents.menuAgents(),
                    prevAgentExplicit = false,
                    targetDefaultAgentId = stateTwo.newSessionStartingAgentId(),
                    targetDisabledAgentIds = stateTwo.disabledAgentIds,
                    formatProjectMissing = { p, h -> "$p missing on $h" },
                    formatAgentMissing = { ag, h -> "$ag missing on $h" },
                )
                assertEquals(c.id, switched.agentId)
                assertFalse(switched.agentUserSelected)
            } finally {
                hostTwo.stop()
            }

            // 4. Late-arriving settings update automatic selection, but never overwrite a manual pick.
            val lateChannel = SettingsHostChannel(
                settingsJson = """{"general":{"defaultAgent":null,"defaultAgentUnset":"last","lastUsedAgent":"codex~b"},"disabledAgents":[]}""",
                agents = agents,
            )
            lateChannel.pending = CompletableDeferred()
            val lateHost = HostModel(
                knownHost = testKnownHost("LateHost", 0x43),
                channel = lateChannel,
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
            )
            try {
                assertFalse(lateHost.state.value.settingsReadFinished)
                assertNull(sessionStartAgent(lateHost.state.value, null))
                val beforeSettings = reconcileNewSessionAgent(
                    currentAgentId = null,
                    agentNeedsChoice = false,
                    agentUserSelected = false,
                    usableAgents = lateHost.state.value.agents.menuAgents(),
                    configuredDefaultAgentId = lateHost.state.value.newSessionStartingAgentId(),
                    disabledAgentIds = lateHost.state.value.disabledAgentIds,
                )
                assertEquals(a.id, beforeSettings.agentId)

                lateChannel.pending!!.complete(Unit)
                withTimeout(5_000) { lateHost.state.first { it.hostSettingsLoaded } }
                val afterLateAuto = reconcileNewSessionAgent(
                    currentAgentId = beforeSettings.agentId,
                    agentNeedsChoice = false,
                    agentUserSelected = false,
                    usableAgents = lateHost.state.value.agents.menuAgents(),
                    configuredDefaultAgentId = lateHost.state.value.newSessionStartingAgentId(),
                    disabledAgentIds = lateHost.state.value.disabledAgentIds,
                )
                assertEquals(b.id, afterLateAuto.agentId)
                assertTrue(afterLateAuto.agentChanged)

                val afterLateManual = reconcileNewSessionAgent(
                    currentAgentId = d.id,
                    agentNeedsChoice = false,
                    agentUserSelected = true,
                    usableAgents = lateHost.state.value.agents.menuAgents(),
                    configuredDefaultAgentId = lateHost.state.value.newSessionStartingAgentId(),
                    disabledAgentIds = lateHost.state.value.disabledAgentIds,
                )
                assertEquals(d.id, afterLateManual.agentId)
                assertFalse(afterLateManual.agentChanged)
                assertTrue(afterLateManual.agentUserSelected)

                // Reconnecting clears cached lastUsedAgentId until fresh settings arrive.
                val reconnectGate = CompletableDeferred<Unit>()
                lateChannel.pending = reconnectGate
                lateHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
                lateHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
                assertNull(lateHost.state.value.lastUsedAgentId)
                reconnectGate.complete(Unit)
                withTimeout(5_000) { lateHost.state.first { it.hostSettingsLoaded } }
                assertEquals(b.id, lateHost.state.value.lastUsedAgentId)
            } finally {
                lateChannel.pending?.complete(Unit)
                lateHost.stop()
            }

            // 5. "ask" policy and legacy hosts without fields keep prior fallback and never treat history as fixed default.
            channel.emitSettingsChanged(
                """{"general":{"defaultAgent":null,"defaultAgentUnset":"ask","lastUsedAgent":"codex~b"},"disabledAgents":[]}""",
            )
            val askState = host.state.value
            assertNull(askState.defaultAgentId)
            assertEquals("ask", askState.defaultAgentUnset)
            assertEquals(DefaultAgentSetting.Ask, resolveDefaultAgentSetting(askState.defaultAgentId, askState.defaultAgentUnset))
            assertNull(askState.newSessionStartingAgentId())
            assertEquals(a.id, sessionStartAgent(askState, null))

            channel.emitSettingsChanged("""{"general":{"defaultAgent":null},"disabledAgents":[]}""")
            val legacyState = host.state.value
            assertNull(legacyState.defaultAgentId)
            assertNull(legacyState.defaultAgentUnset)
            assertNull(legacyState.lastUsedAgentId)
            assertNull(legacyState.newSessionStartingAgentId())
            assertEquals(a.id, sessionStartAgent(legacyState, null))
        } finally {
            host.stop()
        }
    }
}
