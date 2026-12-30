package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentOwnSkill
import com.anzhiyu.yuyucode.kit.model.ExternalSkillConflictStrategy
import com.anzhiyu.yuyucode.kit.model.ExternalSkillImportResult
import com.anzhiyu.yuyucode.kit.model.LocalSkillConflict
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.McpDiscoveryRow
import com.anzhiyu.yuyucode.kit.model.McpDiscoverySource
import com.anzhiyu.yuyucode.kit.model.McpImportChoice
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

class ExternalAgentImportLogicTest {

    private val emptySpec = McpSpec(JsonObject(emptyMap()))
    private val manualUuidRegex =
        Regex("""^manual:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$""")

    @Test
    fun `mixed batch with two normal, one conflict, and one differentKeys row imports all four cleanly once resolved`() {
        val normal1 = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-linear", name = "linear", spec = emptySpec),
            sourceSummary = "Claude Code",
            agentLabels = listOf("Claude Code"),
        )
        val normal2 = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-notion", name = "notion", spec = emptySpec),
            sourceSummary = "Cursor",
            agentLabels = listOf("Cursor"),
        )
        val conflict = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-github", name = "github", spec = emptySpec, nameConflict = true),
            sourceSummary = "Claude Code",
            agentLabels = listOf("Claude Code"),
        )
        val srcClaude = McpDiscoverySource(id = "src-claude", name = "stripe", path = "~/.claude.json", agentId = "claude")
        val srcCursor = McpDiscoverySource(id = "src-cursor", name = "stripe", path = "~/.cursor/mcp.json", app = "cursor")
        val diff = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(
                id = "row-stripe",
                name = "stripe",
                spec = emptySpec,
                sources = listOf(srcClaude, srcCursor),
                differentKeys = listOf("STRIPE_API_KEY"),
            ),
            sourceSummary = "Claude Code, Cursor",
            agentLabels = listOf("Claude Code", "Cursor"),
        )
        val candidates = listOf(normal1, normal2, conflict, diff)
        val keptNames = listOf("github")

        var state = ExternalAgentImportState.initial(candidates, keptNames)
        assertEquals(2, state.selectedCount(candidates, keptNames))
        assertTrue(state.canImport(candidates, keptNames))
        val initialReady = state.mcpSelection(candidates, keptNames) as ExternalMcpSelection.Ready
        assertEquals(listOf("row-linear", "row-notion"), initialReady.choices.map { it.id })

        // Checking the differentKeys row without picking a source blocks submission.
        val missingSource = state.toggleMcp(diff.row, checked = true, keptNames = keptNames)
        assertEquals(ExternalMcpSelection.Incomplete, missingSource.mcpSelection(candidates, keptNames))
        assertFalse(missingSource.canImport(candidates, keptNames))

        // Checking the name-conflict row without renaming blocks submission.
        val missingRename = state.toggleMcp(conflict.row, checked = true, keptNames = keptNames)
        assertEquals(ExternalMcpSelection.Incomplete, missingRename.mcpSelection(candidates, keptNames))
        assertFalse(missingRename.canImport(candidates, keptNames))

        // Rename conflict + choose source for differentKeys -> all four rows checked and valid.
        state = state
            .editMcpName(conflict.row, "GitHub-Work", keptNames)
            .selectMcpSource(diff.row, "src-cursor", keptNames)

        assertEquals(4, state.selectedCount(candidates, keptNames))
        assertTrue(state.canImport(candidates, keptNames))
        val ready = state.mcpSelection(candidates, keptNames) as ExternalMcpSelection.Ready
        assertEquals(
            listOf(
                McpImportChoice(id = "row-linear", sourceId = null, name = "linear", another = null),
                McpImportChoice(id = "row-notion", sourceId = null, name = "notion", another = null),
                McpImportChoice(id = "row-github", sourceId = null, name = "github-work", another = null),
                McpImportChoice(id = "row-stripe", sourceId = "src-cursor", name = "stripe", another = null),
            ),
            ready.choices,
        )
    }

    @Test
    fun `already-installed MCP row with different keys blocks imported source and emits another=true`() {
        val importedSource = McpDiscoverySource(id = "src-1", name = "slack", path = "~/.claude.json", imported = true)
        val freshSource = McpDiscoverySource(id = "src-2", name = "slack", path = "~/.cursor/mcp.json", imported = false)
        val existingRow = McpDiscoveryRow(
            id = "row-slack",
            name = "slack",
            spec = emptySpec,
            sources = listOf(importedSource, freshSource),
            differentKeys = listOf("SLACK_TOKEN"),
            existing = listOf("manual:existing-slack"),
        )
        val candidates = listOf(
            ExternalImportCandidate.ExternalMcp(existingRow, "Claude Code, Cursor", listOf("Claude Code", "Cursor")),
        )
        val keptNames = listOf("slack")

        var state = ExternalAgentImportState.initial(candidates, keptNames)
        assertFalse(state.canImport(candidates, keptNames))

        // Selecting an already-imported source is ignored.
        state = state.selectMcpSource(existingRow, "src-1", keptNames)
        assertNull(state.pickFor(existingRow, keptNames).sourceId)

        // Selecting the un-imported source + entering a unique name emits another = true.
        state = state
            .selectMcpSource(existingRow, "src-2", keptNames)
            .editMcpName(existingRow, "slack-work", keptNames)

        assertTrue(state.canImport(candidates, keptNames))
        val ready = state.mcpSelection(candidates, keptNames) as ExternalMcpSelection.Ready
        assertEquals(
            listOf(McpImportChoice(id = "row-slack", sourceId = "src-2", name = "slack-work", another = true)),
            ready.choices,
        )
    }

    @Test
    fun `external skill KeepBoth omits newName and continues importing remaining selected skills`() = runTest {
        fun skillCand(name: String) = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = name, path = "/skills/$name"),
            sourceSummary = "/skills/$name",
            agentLabels = listOf("Claude Code"),
        )

        val first = skillCand("deploy")
        val second = skillCand("lint")
        val third = skillCand("release")

        val calls = mutableListOf<Triple<String, ExternalSkillConflictStrategy, String?>>()
        val importer: suspend (String, ExternalSkillConflictStrategy, String?) -> ExternalSkillImportResult =
            { path, strategy, newName ->
                calls += Triple(path, strategy, newName)
                when {
                    path == "/skills/deploy" && strategy == ExternalSkillConflictStrategy.CHECK ->
                        ExternalSkillImportResult.Conflict(
                            existing = LocalSkillConflict(id = "local:1", name = "deploy"),
                            incomingName = "deploy",
                            incomingDescription = "",
                            incomingPath = path,
                            incomingSkillMd = "# deploy",
                        )
                    path == "/skills/deploy" && strategy == ExternalSkillConflictStrategy.RENAME ->
                        ExternalSkillImportResult.Imported(
                            MarketSkill(id = "local:2", name = "deploy-2", source = "local"),
                        )
                    path == "/skills/lint" ->
                        ExternalSkillImportResult.Imported(
                            MarketSkill(id = "local:3", name = "lint", source = "local"),
                        )
                    path == "/skills/release" && strategy == ExternalSkillConflictStrategy.CHECK ->
                        ExternalSkillImportResult.Conflict(
                            existing = LocalSkillConflict(id = "local:4", name = "release"),
                            incomingName = "release",
                            incomingDescription = "",
                            incomingPath = path,
                            incomingSkillMd = "# release",
                        )
                    path == "/skills/release" && strategy == ExternalSkillConflictStrategy.REPLACE ->
                        ExternalSkillImportResult.Imported(
                            MarketSkill(id = "local:4", name = "release", source = "local"),
                            replacedId = "local:4",
                        )
                    else -> error("unexpected call: $path $strategy")
                }
            }

        // Initial pass pauses at first conflict and preserves remaining skills.
        val step1 = runExternalSkillImports(listOf(first, second, third), startImportedCount = 1, importSkill = importer)
        val need1 = step1 as ExternalSkillBatchStep.NeedsDecision
        assertEquals(1, need1.importedCount)
        assertEquals(first, need1.candidate)
        assertEquals(listOf(second, third), need1.remaining)

        // KeepBoth omits newName (null), imports "deploy-2", automatically imports "lint", then pauses at "release".
        val res1 = resolveExternalSkillConflict(
            action = ExternalSkillConflictAction.KeepBoth,
            candidate = need1.candidate,
            remaining = need1.remaining,
            importedCountSoFar = need1.importedCount,
            importSkill = importer,
        )
        assertEquals("deploy-2", res1.importedSkillName)
        val need2 = res1.nextStep as ExternalSkillBatchStep.NeedsDecision
        assertEquals(3, need2.importedCount)
        assertEquals(third, need2.candidate)
        assertTrue(need2.remaining.isEmpty())

        // Verify KeepBoth sent newName = null.
        assertEquals(Triple("/skills/deploy", ExternalSkillConflictStrategy.RENAME, null), calls[1])

        // Resolve final conflict with Replace -> finishes batch with all items counted.
        val res2 = resolveExternalSkillConflict(
            action = ExternalSkillConflictAction.Replace,
            candidate = need2.candidate,
            remaining = need2.remaining,
            importedCountSoFar = need2.importedCount,
            importSkill = importer,
        )
        val done = res2.nextStep as ExternalSkillBatchStep.Done
        assertEquals(4, done.importedCount)
    }

    @Test
    fun `addPastedMcp does not write settings when previewMcp fails with a network or RPC error`() = runTest {
        var settingsWrites = 0

        val networkErr = runCatching {
            addPastedMcp(
                rawInput = "https://mcp.example.com/mcp",
                currentServers = emptyList(),
                fallbackLabel = "Custom MCP",
                previewMcp = { throw IOException("network unreachable") },
                detectSignIn = { null },
                editMarketServers = {
                    settingsWrites++
                    MarketSettings()
                },
            )
        }.exceptionOrNull()
        assertTrue(networkErr is IOException)
        assertEquals("network unreachable", networkErr?.message)
        assertEquals(0, settingsWrites, "network error must never fall back to settings.update")

        val rpcErr = runCatching {
            addPastedMcp(
                rawInput = "https://mcp.example.com/mcp",
                currentServers = emptyList(),
                fallbackLabel = "Custom MCP",
                previewMcp = { throw HostRpcException("invalid_params", "Bad URL") },
                detectSignIn = { null },
                editMarketServers = {
                    settingsWrites++
                    MarketSettings()
                },
            )
        }.exceptionOrNull()
        assertTrue(rpcErr is HostRpcException)
        assertEquals("Bad URL", rpcErr?.message)
        assertEquals(0, settingsWrites, "non-unknown_method RPC error must never fall back to settings.update")

        val emptyOutcome = addPastedMcp(
            rawInput = "https://mcp.example.com/mcp",
            currentServers = emptyList(),
            fallbackLabel = "Custom MCP",
            previewMcp = { emptyList() },
            detectSignIn = { null },
            editMarketServers = {
                settingsWrites++
                MarketSettings()
            },
        )
        assertEquals(PastedMcpAddResult.Empty, emptyOutcome)
        assertEquals(0, settingsWrites, "empty preview on a modern host must not fall back to legacy add")
    }

    @Test
    fun `addPastedMcp only falls back on unknown_method with a real manual UUID and empty headers array`() = runTest {
        var savedServer: MarketServer? = null
        val outcome = addPastedMcp(
            rawInput = "https://mcp.example.com/mcp",
            currentServers = emptyList(),
            fallbackLabel = "Custom MCP",
            previewMcp = { throw HostRpcException("unknown_method", "Method not found") },
            detectSignIn = { "browser" },
            editMarketServers = { srv ->
                savedServer = srv
                MarketSettings(mcp = listOf(srv))
            },
        )
        assertTrue(outcome is PastedMcpAddResult.LegacyAdded)
        val srv = savedServer!!
        assertTrue(manualUuidRegex.matches(srv.id), "legacy fallback id must be manual:<uuid>, got ${srv.id}")
        assertEquals("manual", srv.source)
        val specObj = srv.spec.json.jsonObject
        assertEquals("http", specObj["type"]?.jsonPrimitive?.content)
        assertEquals("https://mcp.example.com/mcp", specObj["url"]?.jsonPrimitive?.content)
        assertEquals("streamable-http", specObj["transport"]?.jsonPrimitive?.content)
        assertEquals(JsonArray(emptyList()), specObj["headers"])
        assertEquals("browser", specObj["oauth"]?.jsonObject?.get("flow")?.jsonPrimitive?.content)
    }
}
