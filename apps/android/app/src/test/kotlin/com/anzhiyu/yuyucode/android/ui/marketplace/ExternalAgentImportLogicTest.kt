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
    fun `selecting an MCP source preserves a manually edited name`() {
        val row = McpDiscoveryRow(
            id = "row-github",
            name = "github",
            spec = emptySpec,
            sources = listOf(
                McpDiscoverySource(id = "a", name = "github", path = "~/.claude.json"),
                McpDiscoverySource(id = "b", name = "github", path = "~/.cursor/mcp.json"),
            ),
            differentKeys = listOf("GITHUB_TOKEN"),
        )
        val candidates = listOf(
            ExternalImportCandidate.ExternalMcp(row, "Claude Code, Cursor", listOf("Claude Code", "Cursor")),
        )
        val state = ExternalAgentImportState.initial(candidates, listOf("github"))
            .editMcpName(row, "github-work")
            .selectMcpSource(row, "b")

        val choice = (state.mcpSelection(candidates, listOf("github")) as ExternalMcpSelection.Ready).choices.single()
        assertEquals("b", choice.sourceId)
        assertEquals("github-work", choice.name)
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

    @Test
    fun `MCP import success followed by skill failure unchecks MCP, notifies refresh, and retries only remaining skills`() = runTest {
        val mcpRow = McpDiscoveryRow(id = "row-linear", name = "linear", spec = emptySpec)
        val mcpCand = ExternalImportCandidate.ExternalMcp(mcpRow, "Claude Code", listOf("Claude Code"))
        val skillCand = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = "deploy", path = "/skills/deploy"),
            sourceSummary = "/skills/deploy",
            agentLabels = listOf("Claude Code"),
        )
        val candidates = listOf(mcpCand, skillCand)
        var state = ExternalAgentImportState.initial(candidates, emptyList())
        val mcpBatches = mutableListOf<List<String>>()
        val skillPaths = mutableListOf<String>()
        var importedNotifications = 0
        var failSkill = true

        val firstPass = runExternalAgentImportPass(
            mcpSelection = state.mcpSelection(candidates, emptyList()),
            skills = state.selectedSkills(candidates),
            onMcpImported = { ids -> state = state.markMcpImported(ids) },
            onSkillImported = { cand -> state = state.markSkillImported(cand.key) },
            onImportedAny = { importedNotifications++ },
            importMcp = { choices -> mcpBatches += choices.map { it.id } },
            importSkill = { path, _, _ ->
                skillPaths += path
                if (failSkill) throw IOException("host disconnected")
                ExternalSkillImportResult.Imported(MarketSkill(id = "local:1", name = "deploy", source = "local"))
            },
        )
        assertTrue(firstPass.error is IOException)
        assertEquals(1, firstPass.importedThisPass)
        assertEquals(1, importedNotifications)
        assertEquals(listOf(listOf("row-linear")), mcpBatches)
        assertFalse(state.pickFor(mcpRow).checked)
        assertTrue(state.skillChecked[skillCand.key] == true)
        assertEquals(ExternalMcpSelection.None, state.mcpSelection(candidates, emptyList()))

        // Retry with same unrefreshed candidates: MCP is not re-sent, only the failed skill runs.
        failSkill = false
        val secondPass = runExternalAgentImportPass(
            mcpSelection = state.mcpSelection(candidates, emptyList()),
            skills = state.selectedSkills(candidates),
            onMcpImported = { ids -> state = state.markMcpImported(ids) },
            onSkillImported = { cand -> state = state.markSkillImported(cand.key) },
            onImportedAny = { importedNotifications++ },
            importMcp = { choices -> mcpBatches += choices.map { it.id } },
            importSkill = { path, _, _ ->
                skillPaths += path
                ExternalSkillImportResult.Imported(MarketSkill(id = "local:1", name = "deploy", source = "local"))
            },
        )
        assertNull(secondPass.error)
        assertEquals(ExternalSkillBatchStep.Done(1), secondPass.step)
        assertEquals(2, importedNotifications)
        assertEquals(listOf(listOf("row-linear")), mcpBatches)
        assertEquals(listOf("/skills/deploy", "/skills/deploy"), skillPaths)
        assertFalse(state.skillChecked[skillCand.key] == true)
    }

    @Test
    fun `second skill failure unchecks first skill, calls onImported, and retry does not re-import first skill`() = runTest {
        fun skillCand(name: String) = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = name, path = "/skills/$name"),
            sourceSummary = "/skills/$name",
            agentLabels = listOf("Claude Code"),
        )
        val first = skillCand("alpha")
        val second = skillCand("beta")
        val candidates = listOf(first, second)
        var state = ExternalAgentImportState.initial(candidates, emptyList())
        val calls = mutableListOf<String>()
        var importedNotifications = 0
        var failSecond = true

        val pass1 = runExternalAgentImportPass(
            mcpSelection = state.mcpSelection(candidates, emptyList()),
            skills = state.selectedSkills(candidates),
            onMcpImported = { ids -> state = state.markMcpImported(ids) },
            onSkillImported = { cand -> state = state.markSkillImported(cand.key) },
            onImportedAny = { importedNotifications++ },
            importMcp = {},
            importSkill = { path, _, _ ->
                calls += path
                if (path == "/skills/beta" && failSecond) throw IOException("timeout")
                ExternalSkillImportResult.Imported(MarketSkill(id = "local:$path", name = path, source = "local"))
            },
        )
        assertTrue(pass1.error is IOException)
        assertEquals(1, pass1.importedThisPass)
        assertEquals(1, importedNotifications)
        assertFalse(state.skillChecked[first.key] == true)
        assertTrue(state.skillChecked[second.key] == true)

        failSecond = false
        val pass2 = runExternalAgentImportPass(
            mcpSelection = state.mcpSelection(candidates, emptyList()),
            skills = state.selectedSkills(candidates),
            onMcpImported = { ids -> state = state.markMcpImported(ids) },
            onSkillImported = { cand -> state = state.markSkillImported(cand.key) },
            onImportedAny = { importedNotifications++ },
            importMcp = {},
            importSkill = { path, _, _ ->
                calls += path
                ExternalSkillImportResult.Imported(MarketSkill(id = "local:$path", name = path, source = "local"))
            },
        )
        assertNull(pass2.error)
        assertEquals(ExternalSkillBatchStep.Done(1), pass2.step)
        assertEquals(2, importedNotifications)
        assertEquals(listOf("/skills/alpha", "/skills/beta", "/skills/beta"), calls)
    }

    @Test
    fun `skip on conflict unchecks skipped skill and continues importing remaining skills`() = runTest {
        fun skillCand(name: String) = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = name, path = "/skills/$name"),
            sourceSummary = "/skills/$name",
            agentLabels = listOf("Claude Code"),
        )
        val conflictCand = skillCand("deploy")
        val nextCand = skillCand("lint")
        var state = ExternalAgentImportState.initial(listOf(conflictCand, nextCand), emptyList())

        val resolution = resolveExternalSkillConflict(
            action = ExternalSkillConflictAction.Skip,
            candidate = conflictCand,
            remaining = listOf(nextCand),
            importedCountSoFar = 0,
            onSkillImported = { cand -> state = state.markSkillImported(cand.key) },
            onSkillSkipped = { cand -> state = state.toggleSkill(cand.key, false) },
            importSkill = { path, _, _ ->
                ExternalSkillImportResult.Imported(MarketSkill(id = "local:$path", name = "lint", source = "local"))
            },
        )
        assertEquals(ExternalSkillBatchStep.Done(1), resolution.nextStep)
        assertFalse(state.skillChecked[conflictCand.key] == true)
        assertFalse(state.skillChecked[nextCand.key] == true)
    }

    @Test
    fun `reconcile preserves edited names, chosen sources, unchecked items, and keeps imported rows unchecked`() {
        val srcA = McpDiscoverySource(id = "src-a", name = "stripe", path = "~/.claude.json", agentId = "claude")
        val srcB = McpDiscoverySource(id = "src-b", name = "stripe", path = "~/.cursor/mcp.json", app = "cursor")
        val mcpEdit = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-github", name = "github", spec = emptySpec, nameConflict = true),
            sourceSummary = "Claude Code",
            agentLabels = listOf("Claude Code"),
        )
        val mcpDiff = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(
                id = "row-stripe",
                name = "stripe",
                spec = emptySpec,
                sources = listOf(srcA, srcB),
                differentKeys = listOf("STRIPE_KEY"),
            ),
            sourceSummary = "Claude Code, Cursor",
            agentLabels = listOf("Claude Code", "Cursor"),
        )
        val mcpImported = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-linear", name = "linear", spec = emptySpec),
            sourceSummary = "Claude Code",
            agentLabels = listOf("Claude Code"),
        )
        val mcpUnchecked = ExternalImportCandidate.ExternalMcp(
            row = McpDiscoveryRow(id = "row-notion", name = "notion", spec = emptySpec),
            sourceSummary = "Cursor",
            agentLabels = listOf("Cursor"),
        )
        val skillDone = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = "done", path = "/skills/done"),
            sourceSummary = "/skills/done",
            agentLabels = listOf("Claude Code"),
        )
        val skillNew = ExternalImportCandidate.ExternalSkill(
            skill = AgentOwnSkill(agentId = "claude", name = "fresh", path = "/skills/fresh"),
            sourceSummary = "/skills/fresh",
            agentLabels = listOf("Claude Code"),
        )

        val initialCandidates = listOf(mcpEdit, mcpDiff, mcpImported, mcpUnchecked, skillDone)
        var state = ExternalAgentImportState.initial(initialCandidates, listOf("github"))
            .editMcpName(mcpEdit.row, "github-work", listOf("github"))
            .selectMcpSource(mcpDiff.row, "src-b", listOf("github"))
            .toggleMcp(mcpUnchecked.row, checked = false, keptNames = listOf("github"))
            .markMcpImported(listOf("row-linear"))
            .markSkillImported(skillDone.key)

        // Refresh drops mcpUnchecked, transiently still contains mcpImported & skillDone, and adds skillNew.
        val refreshedCandidates = listOf(mcpEdit, mcpDiff, mcpImported, skillDone, skillNew)
        val reconciled = state.reconcile(refreshedCandidates, listOf("github", "linear"))

        assertEquals("github-work", reconciled.pickFor(mcpEdit.row, listOf("github", "linear")).name)
        assertTrue(reconciled.pickFor(mcpEdit.row, listOf("github", "linear")).checked)
        assertEquals("src-b", reconciled.pickFor(mcpDiff.row, listOf("github", "linear")).sourceId)
        assertFalse(reconciled.pickFor(mcpImported.row, listOf("github", "linear")).checked)
        assertNull(reconciled.mcpPicks["row-notion"])
        assertFalse(reconciled.skillChecked[skillDone.key] == true)
        assertTrue(reconciled.skillChecked[skillNew.key] == true)
    }

    @Test
    fun `two external MCPs with same original name keep rename input visible while editing or clearing`() {
        val row1 = McpDiscoveryRow(id = "row-gh-1", name = "github", spec = emptySpec)
        val row2 = McpDiscoveryRow(id = "row-gh-2", name = "github", spec = emptySpec)
        val candidates = listOf(
            ExternalImportCandidate.ExternalMcp(row1, "Claude Code", listOf("Claude Code")),
            ExternalImportCandidate.ExternalMcp(row2, "Cursor", listOf("Cursor")),
        )

        var state = ExternalAgentImportState.initial(candidates, emptyList())
        assertTrue(state.showsNameField(row1, candidates, emptyList()))
        assertTrue(state.showsNameField(row2, candidates, emptyList()))
        assertFalse(state.canImport(candidates, emptyList()))

        // Backspacing one character keeps the input visible.
        val edited = state.editMcpName(row2, "githu", emptyList())
        assertTrue(edited.showsNameField(row2, candidates, emptyList()))
        assertTrue(edited.canImport(candidates, emptyList()))

        // Clearing the input keeps it visible and disables Import until a non-empty name is typed.
        val cleared = edited.editMcpName(row2, "", emptyList())
        assertTrue(cleared.showsNameField(row2, candidates, emptyList()))
        assertFalse(cleared.canImport(candidates, emptyList()))
    }
}
