package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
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

    private suspend fun sent(call: suspend HostClient.() -> Unit): Pair<String, JsonObject> {
        val channel = FixtureChannel(fallback = { _, _ -> JsonNull })
        HostClient(channel).call()
        return channel.recorded.single().let { it.method to it.params }
    }

    private suspend fun install(status: AgentStatus) = sent { installAgent(status.id, status.installMethod) }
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
}
