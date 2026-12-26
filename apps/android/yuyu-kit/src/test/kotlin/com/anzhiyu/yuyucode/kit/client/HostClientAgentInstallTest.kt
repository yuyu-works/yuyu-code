package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ModelJson

class HostClientAgentInstallTest {

    /** OpenCode as a computer sends it when its program is there and does not run. */
    private val broken = parse(
        """
        {
          "id": "opencode", "name": "OpenCode", "state": "not-installed", "limits": [], "task": null,
          "detail": "OpenCode could not read the version of its program: spawn ENOEXEC",
          "installMethods": [
            {"id": "script", "label": "Install script", "command": "curl -fsSL https://opencode.ai/install | bash", "available": true},
            {"id": "npm", "label": "npm", "command": "npm install -g opencode-ai@latest", "available": true}
          ],
          "cli": {
            "command": "opencode", "method": "npm", "update": null, "checkable": true, "newerVersion": null,
            "installed": {
              "path": "/usr/local/lib/node_modules/opencode-ai/bin/opencode", "version": null, "variable": null,
              "problem": {"kind": "failed", "reason": "spawn ENOEXEC"}
            }
          }
        }
        """,
    )

    private fun parse(json: String): JsonObject = YuyuJson.parseToJsonElement(json.trimIndent()).jsonObject

    private fun status(changes: String = "{}", cli: String = "{}"): AgentStatus {
        val program = JsonObject(broken.getValue("cli").jsonObject + parse(cli))
        return ModelJson.decodeFromJsonElement(
            AgentStatus.serializer(),
            JsonObject(broken + ("cli" to program) + parse(changes)),
        )
    }

    private fun failed(kind: String, method: String?): String {
        val way = method?.let { "\"$it\"" } ?: "null"
        return """{"task": {"kind": "$kind", "state": "failed", "command": "it ran", "error": "exit 1", "method": $way}}"""
    }

    private fun statusJson(changes: String = "{}", cli: String = "{}"): JsonObject {
        val program = JsonObject(broken.getValue("cli").jsonObject + parse(cli))
        return JsonObject(broken + ("cli" to program) + parse(changes))
    }

    private suspend fun sent(call: suspend HostClient.() -> Unit): Pair<String, JsonObject> {
        val channel = FixtureChannel(fallback = { method, _ ->
            if (method == "agents.check") JsonArray(emptyList()) else JsonNull
        })
        HostClient(channel).call()
        val first = channel.recorded.first()
        if (first.method == "agents.install") {
            assertEquals(listOf("agents.install", "agents.check"), channel.recorded.map { it.method })
        } else {
            assertEquals(1, channel.recorded.size)
        }
        return first.method to first.params
    }

    private suspend fun install(status: AgentStatus) = sent { installAndRegisterAgent(status, status.installMethod) }
    private suspend fun retry(status: AgentStatus) = sent { retryFailed(status) }

    private fun request(name: String, method: String? = null): Pair<String, JsonObject> =
        name to buildJsonObject {
            put("agentId", "opencode")
            method?.let { put("method", it) }
        }

    /** The computer knows the way: neither the first one it documents nor the one a failed try took. */
    @Test
    fun `a program that cannot run is installed again without naming a way`() = runTest {
        val again = """{"canReinstall": true}"""
        val status = status(cli = again)
        assertTrue(status.isBroken && status.canReinstall)
        assertEquals("OpenCode could not read the version of its program: spawn ENOEXEC", status.shownDetail)
        assertEquals(request("agents.install"), install(status))
        assertEquals(request("agents.install"), retry(status(failed("install", "npm"), cli = again)))
    }

    @Test
    fun `a computer that cannot reinstall is asked for a documented way`() = runTest {
        val status = status()
        assertTrue(status.isBroken)
        assertFalse(status.canReinstall)
        assertEquals(request("agents.install", "script"), install(status))
        assertEquals(request("agents.install", "npm"), retry(status(failed("install", "npm"))))
    }

    @Test
    fun `a missing program is installed by the first way whose tool is there`() = runTest {
        val missing = """{"installed": null, "method": null}"""
        assertFalse(status(cli = missing).isBroken)
        assertEquals(request("agents.install", "script"), install(status(cli = missing)))
        val npm = """{"installMethods": [
            {"id": "brew", "label": "Homebrew", "command": "brew install opencode", "available": false},
            {"id": "npm", "label": "npm", "command": "npm install -g opencode-ai@latest", "available": true}
        ]}"""
        assertEquals(request("agents.install", "npm"), install(status(npm, cli = missing)))
        assertEquals(request("agents.install"), install(status("""{"installMethods": []}""", cli = missing)))
    }

    @Test
    fun `a failed install runs again the way it ran`() = runTest {
        val missing = """{"installed": null, "method": null}"""
        assertEquals(request("agents.install", "npm"), retry(status(failed("install", "npm"), cli = missing)))
        // A reinstall that removed the program first: its way need not be a documented one.
        assertEquals(request("agents.install", "pnpm"), retry(status(failed("install", "pnpm"), cli = missing)))
        // One without a way, such as uv's, keeps none.
        assertEquals(request("agents.install"), retry(status(failed("install", null), cli = missing)))
        // Kettu's package fails without a task, and a way would install the vendor's program instead.
        val adapter = """{"state": "failed", "package": {"installed": false, "name": "@kettu/pi-acp"}}"""
        assertEquals(request("agents.install"), retry(status(adapter, cli = missing)))
    }

    @Test
    fun `updates and starts that failed keep their own requests`() = runTest {
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        assertEquals(request("agents.updateCli"), retry(status(failed("update", "npm"), cli = runs)))
        assertEquals(request("agents.update"), retry(status(failed("update", null), cli = runs)))
        val again = """{"canReinstall": true}"""
        assertEquals(request("agents.updateCli"), retry(status(failed("update", "npm"), cli = again)))
        assertEquals(request("agents.retry"), retry(status("""{"state": "failed"}""", cli = runs)))
        val adapter = """{"state": "failed", "package": {"installed": true, "name": "@kettu/pi-acp"}}"""
        assertEquals(request("agents.retry"), retry(status(adapter, cli = runs)))
    }

    @Test
    fun `only a program that is there and cannot run is broken`() {
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        assertFalse(status("""{"state": "ready"}""", cli = runs).isBroken)
        // One that is too old is updated, and an uninstalled harness is not installed, whatever is left.
        val old = """{"installed": {"path": "/x", "version": "0.1.0", "problem": {"kind": "too-old", "minimum": "1.0.0"}}}"""
        assertFalse(status(cli = old).isBroken)
        assertFalse(status("""{"uninstalled": true}""").isBroken)
        assertFalse(status("""{"cli": null}""").isBroken)
    }

    @Test
    fun `installAndRegisterAgent waits for install to finish, re-checks status, and registers the harness`() = runTest {
        val installStarted = CompletableDeferred<Unit>()
        val finishInstall = CompletableDeferred<Unit>()
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        val checked = statusJson("""{"state": "available", "registered": false, "uninstalled": false, "task": null}""", cli = runs)
        val channel = FixtureChannel()
            .handle("agents.install") {
                installStarted.complete(Unit)
                finishInstall.await()
                JsonNull
            }
            .respond("agents.check", JsonArray(listOf(checked)))
            .respondJson("settings.update", "{}")

        val initial = status("""{"registered": false, "uninstalled": false}""", cli = """{"installed": null, "method": null}""")
        val job = launch { HostClient(channel).installAndRegisterAgent(initial, "npm") }
        installStarted.await()
        // Must not register before agents.install completes.
        assertEquals(listOf("agents.install"), channel.recorded.map { it.method })

        finishInstall.complete(Unit)
        job.join()

        assertEquals(listOf("agents.install", "agents.check", "settings.update"), channel.recorded.map { it.method })
        assertEquals(buildJsonObject { put("agentId", "opencode"); put("method", "npm") }, channel.recorded[0].params)
        assertEquals(buildJsonObject { put("agentId", "opencode") }, channel.recorded[1].params)
        assertEquals(
            parse("""{"patch": {"agents": {"opencode": {"enabled": true}}}}"""),
            channel.recorded[2].params,
        )
    }

    @Test
    fun `installAndRegisterAgent registers an SDK harness once its CLI is available`() = runTest {
        val checked = parse(
            """
            {
              "id": "claude-code", "name": "Claude Code", "harnessId": "claude-code",
              "state": "available", "registered": false, "uninstalled": false, "task": null,
              "package": {"installed": false, "isSdk": true, "name": "@anthropic-ai/claude-agent-sdk"},
              "cli": {"command": "claude", "installed": {"path": "/usr/local/bin/claude", "version": "2.1.0", "problem": null}}
            }
            """.trimIndent(),
        )
        val channel = FixtureChannel()
            .respondOk("agents.install")
            .respond("agents.check", JsonArray(listOf(checked)))
            .respondJson("settings.update", "{}")

        val initial = ModelJson.decodeFromJsonElement(
            AgentStatus.serializer(),
            parse("""{"id": "claude-code", "name": "Claude Code", "harnessId": "claude-code", "state": "not-installed", "registered": false}"""),
        )
        HostClient(channel).installAndRegisterAgent(initial, "script")

        assertEquals(listOf("agents.install", "agents.check", "settings.update"), channel.recorded.map { it.method })
        assertEquals(
            parse("""{"patch": {"agents": {"claude-code": {"enabled": true}}}}"""),
            channel.recorded[2].params,
        )
    }

    @Test
    fun `installAndRegisterAgent does not check or register when install fails`() = runTest {
        val channel = FixtureChannel()
            .fail("agents.install", "agent_error", "install failed")
            .respond("agents.check", JsonArray(emptyList()))
            .respondJson("settings.update", "{}")

        val initial = status("""{"registered": false}""", cli = """{"installed": null, "method": null}""")
        val err = runCatching { HostClient(channel).installAndRegisterAgent(initial, "npm") }.exceptionOrNull()
        assertTrue(err is HostRpcException)
        assertEquals(listOf("agents.install"), channel.recorded.map { it.method })
    }

    @Test
    fun `installAndRegisterAgent does not register cancelled, registered, disabled, uninstalled, or active task agents`() = runTest {
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        val cases = listOf(
            statusJson("""{"state": "not-installed", "registered": false}""", cli = """{"installed": null}"""),
            statusJson("""{"state": "available", "registered": false, "package": {"installed": false, "name": "@kettu/pi-acp"}, "cli": null}"""),
            statusJson("""{"state": "available", "registered": true}""", cli = runs),
            statusJson("""{"state": "available"}""", cli = runs),
            statusJson("""{"state": "available", "registered": false, "disabled": true}""", cli = runs),
            statusJson("""{"state": "available", "registered": false, "uninstalled": true}""", cli = runs),
            statusJson(
                """{"state": "available", "registered": false, "task": {"kind": "install", "state": "running", "command": "npm i"}}""",
                cli = runs,
            ),
            statusJson(
                """{"state": "available", "registered": false, "task": {"kind": "install", "state": "failed", "command": "npm i", "error": "exit 1"}}""",
                cli = runs,
            ),
        )
        val initial = status("""{"registered": false}""", cli = """{"installed": null, "method": null}""")
        for (checked in cases) {
            val channel = FixtureChannel()
                .respondOk("agents.install")
                .respond("agents.check", JsonArray(listOf(checked)))
                .respondJson("settings.update", "{}")
            HostClient(channel).installAndRegisterAgent(initial, "npm")
            assertEquals(listOf("agents.install", "agents.check"), channel.recorded.map { it.method })
        }
    }

    @Test
    fun `installAndRegisterAgent takes back an uninstalled harness before installing or registering`() = runTest {
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        val missing = """{"installed": null, "method": null}"""

        // Program is still on the computer: take back and register without calling agents.install.
        val presentChannel = FixtureChannel()
            .respondJson("settings.update", "{}")
            .respond(
                "agents.check",
                JsonArray(listOf(statusJson("""{"state": "available", "registered": false, "uninstalled": false}""", cli = runs))),
            )
        val uninstalled = status("""{"registered": false, "uninstalled": true}""", cli = missing)
        HostClient(presentChannel).installAndRegisterAgent(uninstalled, "npm")
        assertEquals(
            listOf("settings.update", "agents.check", "settings.update"),
            presentChannel.recorded.map { it.method },
        )
        assertEquals(
            parse("""{"patch": {"agents": {"opencode": {"uninstalled": false}}}}"""),
            presentChannel.recorded[0].params,
        )
        assertEquals(
            parse("""{"patch": {"agents": {"opencode": {"enabled": true}}}}"""),
            presentChannel.recorded[2].params,
        )

        // Program is missing: take back, install, re-check, and register.
        var installed = false
        val missingChannel = FixtureChannel()
            .respondJson("settings.update", "{}")
            .handle("agents.install") {
                installed = true
                JsonNull
            }
            .handle("agents.check") {
                JsonArray(
                    listOf(
                        if (installed) statusJson("""{"state": "available", "registered": false, "uninstalled": false}""", cli = runs)
                        else statusJson("""{"state": "not-installed", "registered": false, "uninstalled": false}""", cli = missing),
                    ),
                )
            }
        HostClient(missingChannel).installAndRegisterAgent(uninstalled, "npm")
        assertEquals(
            listOf("settings.update", "agents.check", "agents.install", "agents.check", "settings.update"),
            missingChannel.recorded.map { it.method },
        )
        assertEquals(
            parse("""{"patch": {"agents": {"opencode": {"enabled": true}}}}"""),
            missingChannel.recorded[4].params,
        )
    }

    @Test
    fun `retryFailed registers a newly installed unregistered agent after a failed install succeeds`() = runTest {
        val runs = """{"installed": {"path": "/usr/local/bin/opencode", "version": "1.0.0", "problem": null}}"""
        val missing = """{"installed": null, "method": null}"""
        val checked = statusJson("""{"state": "available", "registered": false, "uninstalled": false, "task": null}""", cli = runs)
        val channel = FixtureChannel()
            .respondOk("agents.install")
            .respond("agents.check", JsonArray(listOf(checked)))
            .respondJson("settings.update", "{}")

        val failedInstall = status(
            """{"registered": false, "task": {"kind": "install", "state": "failed", "command": "npm i", "error": "exit 1", "method": "npm"}}""",
            cli = missing,
        )
        HostClient(channel).retryFailed(failedInstall)
        assertEquals(listOf("agents.install", "agents.check", "settings.update"), channel.recorded.map { it.method })
        assertEquals(
            parse("""{"patch": {"agents": {"opencode": {"enabled": true}}}}"""),
            channel.recorded[2].params,
        )
    }
}
