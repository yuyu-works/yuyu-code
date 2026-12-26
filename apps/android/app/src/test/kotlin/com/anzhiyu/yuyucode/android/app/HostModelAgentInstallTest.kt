package com.anzhiyu.yuyucode.android.app

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class HostModelAgentInstallTest {

    private class InstallHostChannel(
        private val onInstall: suspend (JsonObject) -> JsonElement?,
        private val agentProvider: (registered: Boolean) -> AgentStatus,
    ) : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 32)
        override val events: Flow<HostEvent> = _events

        val recorded = CopyOnWriteArrayList<Pair<String, JsonObject>>()

        @Volatile
        var registered: Boolean = false

        override suspend fun request(method: String, params: JsonObject): JsonElement? {
            recorded.add(method to params)
            return when (method) {
                "agents.install" -> onInstall(params)
                "agents.check" -> YuyuJson.encodeToJsonElement(listOf(agentProvider(registered)))
                "settings.update" -> {
                    val agents = params["patch"]?.jsonObject?.get("agents")?.jsonObject
                    if (agents?.get("codex")?.jsonObject?.get("enabled")?.toString() == "true") {
                        registered = true
                    }
                    YuyuJson.parseToJsonElement("{}")
                }
                "settings.get" -> YuyuJson.parseToJsonElement("{}")
                "sessions.list" -> YuyuJson.encodeToJsonElement(emptyList<SessionSummary>())
                "projects.list" -> YuyuJson.encodeToJsonElement(emptyList<Project>())
                "agents.list" -> YuyuJson.encodeToJsonElement(listOf(agentProvider(registered)))
                "agents.options" -> YuyuJson.encodeToJsonElement(emptyList<AgentOptions>())
                "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
                else -> null
            }
        }
    }

    private fun testKnownHost(name: String, keyByte: Byte) = KnownHost(
        name = name,
        publicKey = ByteArray(32) { keyByte },
    )

    private fun codexStatus(
        installed: Boolean,
        registered: Boolean,
        task: AgentStatus.AgentTask? = null,
    ): AgentStatus = AgentStatus(
        id = "codex",
        name = "Codex",
        harnessId = "codex",
        isDefault = true,
        state = if (installed) "available" else "not-installed",
        registered = registered,
        uninstalled = false,
        disabled = false,
        task = task,
        cli = if (installed) {
            AgentStatus.Cli(
                command = "codex",
                installed = AgentStatus.Cli.Installed(path = "/usr/local/bin/codex", version = "1.0.0"),
            )
        } else {
            AgentStatus.Cli(command = "codex", installed = null)
        },
    )

    @Test
    fun `installAndRegisterAgent still checks, registers, and refreshes after the caller cancels`() = runBlocking {
        val installStarted = CompletableDeferred<Unit>()
        val finishInstall = CompletableDeferred<Unit>()
        var installed = false
        val channel = InstallHostChannel(
            onInstall = {
                installStarted.complete(Unit)
                finishInstall.await()
                installed = true
                JsonNull
            },
            agentProvider = { reg -> codexStatus(installed = installed, registered = reg) },
        )
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x31),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            channel.recorded.clear()
            var caught: Throwable? = null
            val caller = launch {
                try {
                    host.installAndRegisterAgent(codexStatus(installed = false, registered = false), "npm")
                } catch (t: Throwable) {
                    caught = t
                    throw t
                }
            }
            installStarted.await()
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })

            // Leaving the page cancels waiting in the UI coroutine, not the host-scoped install.
            caller.cancelAndJoin()
            assertTrue(caught is CancellationException)
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })

            finishInstall.complete(Unit)

            val methods = channel.recorded.map { it.first }
            assertEquals(listOf("agents.install", "agents.check", "settings.update"), methods.take(3))
            assertEquals(
                YuyuJson.parseToJsonElement("""{"agentId":"codex","method":"npm"}""").jsonObject,
                channel.recorded[0].second,
            )
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"agents":{"codex":{"enabled":true}}}}""").jsonObject,
                channel.recorded[2].second,
            )
            assertTrue("agents.list" in methods.drop(3))
            assertTrue(channel.registered)
            assertEquals(true, host.state.value.agents.first { it.id == "codex" }.registered)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `retryFailedAgent still checks, registers, and refreshes after the caller cancels`() = runBlocking {
        val installStarted = CompletableDeferred<Unit>()
        val finishInstall = CompletableDeferred<Unit>()
        var installed = false
        val failedTask = AgentStatus.AgentTask(
            kind = "install",
            state = "failed",
            command = "npm i -g @openai/codex",
            error = "exit 1",
            method = "npm",
        )
        val channel = InstallHostChannel(
            onInstall = {
                installStarted.complete(Unit)
                finishInstall.await()
                installed = true
                JsonNull
            },
            agentProvider = { reg ->
                codexStatus(installed = installed, registered = reg, task = if (installed) null else failedTask)
            },
        )
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x32),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            channel.recorded.clear()
            var caught: Throwable? = null
            val caller = launch {
                try {
                    host.retryFailedAgent(codexStatus(installed = false, registered = false, task = failedTask))
                } catch (t: Throwable) {
                    caught = t
                    throw t
                }
            }
            installStarted.await()
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })

            caller.cancelAndJoin()
            assertTrue(caught is CancellationException)
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })

            finishInstall.complete(Unit)

            val methods = channel.recorded.map { it.first }
            assertEquals(listOf("agents.install", "agents.check", "settings.update"), methods.take(3))
            assertEquals(
                YuyuJson.parseToJsonElement("""{"agentId":"codex","method":"npm"}""").jsonObject,
                channel.recorded[0].second,
            )
            assertEquals(
                YuyuJson.parseToJsonElement("""{"patch":{"agents":{"codex":{"enabled":true}}}}""").jsonObject,
                channel.recorded[2].second,
            )
            assertTrue("agents.list" in methods.drop(3))
            assertTrue(channel.registered)
            assertEquals(true, host.state.value.agents.first { it.id == "codex" }.registered)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `installAndRegisterAgent propagates host failure without registering`() = runBlocking {
        val failure = HostRpcException("agent_error", "npm install failed")
        val channel = InstallHostChannel(
            onInstall = { throw failure },
            agentProvider = { reg -> codexStatus(installed = false, registered = reg) },
        )
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x33),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            channel.recorded.clear()
            val caught = runCatching {
                host.installAndRegisterAgent(codexStatus(installed = false, registered = false), "npm")
            }.exceptionOrNull()

            assertTrue(caught is HostRpcException)
            assertEquals("agent_error", (caught as HostRpcException).code)
            assertEquals("npm install failed", caught.message)
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })
            assertFalse(channel.registered)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `retryFailedAgent propagates host failure without registering`() = runBlocking {
        val failure = HostRpcException("agent_error", "retry failed")
        val failedTask = AgentStatus.AgentTask(
            kind = "install",
            state = "failed",
            command = "npm i -g @openai/codex",
            error = "exit 1",
            method = "npm",
        )
        val channel = InstallHostChannel(
            onInstall = { throw failure },
            agentProvider = { reg -> codexStatus(installed = false, registered = reg, task = failedTask) },
        )
        val host = HostModel(
            knownHost = testKnownHost("Studio", 0x34),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            channel.recorded.clear()
            val caught = runCatching {
                host.retryFailedAgent(codexStatus(installed = false, registered = false, task = failedTask))
            }.exceptionOrNull()

            assertTrue(caught is HostRpcException)
            assertEquals("agent_error", (caught as HostRpcException).code)
            assertEquals("retry failed", caught.message)
            assertEquals(listOf("agents.install"), channel.recorded.map { it.first })
            assertFalse(channel.registered)
        } finally {
            host.stop()
        }
    }
}
