package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentAccount
import com.anzhiyu.yuyucode.kit.model.AgentStatus

class HarnessUninstallTest {
    private fun minimalSettingsResponse(): JsonObject = buildJsonObject {}

    @Test
    fun `isInstalledHarness matches desktop install-state rules for uninstall visibility`() {
        val notInstalledDefault = AgentStatus(
            id = "antigravity",
            name = "Google Antigravity",
            state = "not-installed",
            harnessId = "antigravity",
            isDefault = true,
            registered = true,
            uninstalled = false,
            cli = AgentStatus.Cli(command = "agy", installed = null),
            pkg = null,
            release = null,
            binaryOverride = null,
            uninstallCommand = null,
        )
        assertFalse(notInstalledDefault.isInstalledHarness)

        val markedUninstalled = AgentStatus(
            id = "codex",
            name = "Codex",
            state = "available",
            harnessId = "codex",
            isDefault = true,
            registered = false,
            uninstalled = true,
            cli = AgentStatus.Cli(
                command = "codex",
                installed = AgentStatus.Cli.Installed(path = "/usr/local/bin/codex", version = "1.0.0"),
            ),
            binaryOverride = "/opt/codex",
        )
        assertFalse(markedUninstalled.isInstalledHarness)
        assertFalse(markedUninstalled.listedInstalled)
        assertFalse(markedUninstalled.canStart)

        val awaitsPkg = AgentStatus(
            id = "opencode",
            name = "OpenCode",
            state = "available",
            harnessId = "opencode",
            pkg = AgentStatus.Package(installed = false),
            cli = null,
        )
        assertFalse(awaitsPkg.isInstalledHarness)

        val installedCli = AgentStatus(
            id = "codex",
            name = "Codex",
            state = "available",
            harnessId = "codex",
            cli = AgentStatus.Cli(
                command = "codex",
                installed = AgentStatus.Cli.Installed(path = "/usr/local/bin/codex", version = "1.0.0"),
            ),
        )
        assertTrue(installedCli.isInstalledHarness)
        val wrongProgram = installedCli.copy(
            state = "not-installed",
            cli = AgentStatus.Cli(
                command = "codex",
                installed = AgentStatus.Cli.Installed(
                    path = "/usr/local/bin/codex",
                    problem = AgentStatus.Cli.Installed.Problem(kind = "failed", wrongProgram = true),
                ),
            ),
        )
        assertFalse(wrongProgram.isInstalledHarness)
        assertFalse(wrongProgram.canStart)

        val installedPkg = AgentStatus(
            id = "claude-code",
            name = "Claude Code",
            state = "available",
            harnessId = "claude-code",
            pkg = AgentStatus.Package(installed = true, isSdk = true),
        )
        assertTrue(installedPkg.isInstalledHarness)

        val missingBinaryPath = AgentStatus(
            id = "goose",
            name = "Goose",
            state = "failed",
            harnessId = "goose",
            binaryCommand = "goose",
            binaryPath = null,
            release = null,
        )
        assertFalse(missingBinaryPath.isInstalledHarness)

        val customOverride = AgentStatus(
            id = "droid",
            name = "Droid",
            state = "not-installed",
            harnessId = "droid",
            binaryOverride = "/opt/custom/droid",
        )
        assertTrue(customOverride.isInstalledHarness)
    }

    private val codex = AgentStatus(id = "codex", name = "Codex", state = "available", registered = true)
    private val work = AgentStatus(
        id = "codex~work", name = "Work", state = "ready", harnessId = "codex", registered = true,
        account = AgentAccount("account", "Pro", id = "work"), signIn = "signed-in", canVerifyLogin = true,
    )

    @Test
    fun `registered Codex accounts require individual removal before any uninstall request`() = runTest {
        for (snapshot in listOf(
            listOf(codex, work),
            listOf(work),
            listOf(codex.copy(registered = false), work.copy(canVerifyLogin = null, registered = null)),
            listOf(work.copy(account = null, signIn = "unknown", hidden = true)),
        )) {
            for (removeProgram in listOf(true, false)) {
                val channel = FixtureChannel()
                val result = HostClient(channel).uninstallHarnessAndUpdateSettings("codex", snapshot, removeProgram)
                assertEquals("Verify and remove each added Codex account before uninstalling Codex.", result.error)
                assertTrue(channel.recorded.isEmpty())
            }
        }
    }

    @Test
    fun `an old host listing an added Codex account after confirmation receives no writes`() = runTest {
        val channel = FixtureChannel().respond(
            "agents.list", YuyuJson.encodeToJsonElement(listOf(codex, work.copy(canVerifyLogin = null))),
        )
        val result = HostClient(channel).uninstallHarnessAndUpdateSettings("codex", listOf(codex), true)
        assertEquals("Verify and remove each added Codex account before uninstalling Codex.", result.error)
        assertEquals(listOf("agents.list"), channel.recorded.map { it.method })
    }

    @Test
    fun `Codex uninstall stops if the fresh list fails`() = runTest {
        val channel = FixtureChannel().fail("agents.list", "unavailable")
        val error = runCatching {
            HostClient(channel).uninstallHarnessAndUpdateSettings("codex", listOf(codex), true)
        }.exceptionOrNull()
        assertEquals("unavailable", (error as? HostRpcException)?.code)
        assertEquals(listOf("agents.list"), channel.recorded.map { it.method })
    }

    @Test
    fun `Codex without added registrations completes the uninstall and updates settings`() = runTest {
        val agents = listOf(codex, work.copy(registered = false))
        val channel = FixtureChannel()
            .respond("agents.list", YuyuJson.encodeToJsonElement(agents))
            .respondJson("agents.uninstall", "{}")
            .respondOk("settings.removeAgent")
            .respond("settings.update", minimalSettingsResponse())
        val result = HostClient(channel).uninstallHarnessAndUpdateSettings("codex", agents, true)
        assertNull(result.error)
        assertEquals(
            listOf("agents.list", "agents.uninstall", "settings.removeAgent", "settings.update"),
            channel.recorded.map { it.method },
        )
        assertEquals("codex", channel.recorded[1].params.str("agentId"))
        assertEquals("codex", channel.recorded[2].params.str("agentId"))
        assertEquals(false, channel.recorded[2].params["trash"]?.jsonPrimitive?.booleanOrNull)
        val patch = channel.recorded[3].params["patch"]!!.jsonObject["agents"]!!.jsonObject["codex"]!!.jsonObject
        assertEquals(true, patch["uninstalled"]?.jsonPrimitive?.booleanOrNull)
        assertEquals(false, patch["enabled"]?.jsonPrimitive?.booleanOrNull)
    }

    @Test
    fun `uninstallHarnessAndUpdateSettings unregisters harness agents and writes uninstalled patch`() = runTest {
        val channel = FixtureChannel()
            .handle("agents.uninstall") {
                buildJsonObject {
                    put("command", JsonPrimitive("brew uninstall opencode"))
                    put("error", JsonPrimitive("brew exited 1"))
                }
            }
            .handle("settings.removeAgent") { buildJsonObject {} }
            .handle("settings.update") { minimalSettingsResponse() }

        val agents = listOf(
            AgentStatus(id = "opencode", name = "OpenCode", state = "available", harnessId = "opencode", registered = true),
            AgentStatus(id = "opencode~work", name = "Work", state = "available", harnessId = "opencode", isDefault = false, registered = true),
            AgentStatus(id = "opencode~work", name = "Work", state = "available", isDefault = false, hidden = true),
            AgentStatus(id = "opencode~off", name = "Off", state = "available", harnessId = "opencode", isDefault = false, registered = false),
            AgentStatus(id = "codex~work", name = "Work", state = "available", harnessId = "codex", registered = true),
        )

        val result = HostClient(channel).uninstallHarnessAndUpdateSettings(
            harnessId = "opencode",
            agents = agents,
            removeProgram = true,
        )

        assertEquals("brew uninstall opencode", result.command)
        assertEquals("brew exited 1", result.error)
        assertEquals(
            listOf("agents.uninstall", "settings.removeAgent", "settings.removeAgent", "settings.update"),
            channel.recorded.map { it.method },
        )

        val uninstallParams = channel.recorded[0].params
        assertEquals("opencode", uninstallParams.str("agentId"))
        assertEquals(true, uninstallParams["removeProgram"]?.jsonPrimitive?.booleanOrNull)

        assertEquals("opencode", channel.recorded[1].params.str("agentId"))
        assertEquals(false, channel.recorded[1].params["trash"]?.jsonPrimitive?.booleanOrNull)
        assertEquals("opencode~work", channel.recorded[2].params.str("agentId"))
        assertEquals(false, channel.recorded[2].params["trash"]?.jsonPrimitive?.booleanOrNull)

        val patch = channel.recorded[3].params["patch"]!!.jsonObject
        val opencodePatch = patch["agents"]!!.jsonObject["opencode"]!!.jsonObject
        assertEquals(true, opencodePatch["uninstalled"]?.jsonPrimitive?.booleanOrNull)
        assertEquals(false, opencodePatch["enabled"]?.jsonPrimitive?.booleanOrNull)
    }

    @Test
    fun `uninstallHarnessAndUpdateSettings throws when settings update fails`() = runTest {
        val channel = FixtureChannel()
            .handle("agents.uninstall") { buildJsonObject {} }
            .handle("settings.removeAgent") { buildJsonObject {} }
            .handle("settings.update") { throw HostRpcException("unavailable", "settings refused") }

        val agents = listOf(
            AgentStatus(id = "antigravity", name = "Antigravity", state = "available", harnessId = "antigravity", registered = true),
        )

        val error = assertThrows<HostRpcException> {
            HostClient(channel).uninstallHarnessAndUpdateSettings(
                harnessId = "antigravity",
                agents = agents,
                removeProgram = false,
            )
        }
        assertEquals("settings refused", error.message)
    }
}
