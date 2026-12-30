package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ExternalSkillConflictStrategy
import com.anzhiyu.yuyucode.kit.model.ExternalSkillImportResult
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpDiscoveryRow
import com.anzhiyu.yuyucode.kit.model.McpImportChoice
import com.anzhiyu.yuyucode.kit.model.McpImportPick
import com.anzhiyu.yuyucode.kit.model.McpImportPlan
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URI
import java.util.Locale
import java.util.UUID

/** Validation state of the checked MCP rows inside `ImportFromAgentsSheet`. */
internal sealed interface ExternalMcpSelection {
    data object None : ExternalMcpSelection
    data object Incomplete : ExternalMcpSelection
    data class Ready(val choices: List<McpImportChoice>) : ExternalMcpSelection
}

/** Pure selection/editing state for importing MCP servers and external skills from other agents. */
internal data class ExternalAgentImportState(
    val mcpPicks: Map<String, McpImportPick>,
    val skillChecked: Map<String, Boolean>,
) {
    fun pickFor(row: McpDiscoveryRow, keptNames: List<String> = emptyList()): McpImportPick =
        mcpPicks[row.id] ?: McpImportPlan.pickForCandidate(row, keptNames)

    fun toggleMcp(row: McpDiscoveryRow, checked: Boolean, keptNames: List<String> = emptyList()): ExternalAgentImportState {
        val current = pickFor(row, keptNames)
        return copy(mcpPicks = mcpPicks + (row.id to current.copy(checked = checked)))
    }

    fun selectMcpSource(row: McpDiscoveryRow, sourceId: String, keptNames: List<String> = emptyList()): ExternalAgentImportState {
        val current = pickFor(row, keptNames)
        val allPicks = mcpPicks.values.toList()
        val src = row.sources.firstOrNull { it.id == sourceId } ?: return this
        if (McpImportPlan.blocked(src, current, allPicks)) return this
        val updated = McpImportPlan.choose(sourceId, row, current).copy(checked = true)
        return copy(mcpPicks = mcpPicks + (row.id to updated))
    }

    fun editMcpName(row: McpDiscoveryRow, nextName: String, keptNames: List<String> = emptyList()): ExternalAgentImportState {
        val current = pickFor(row, keptNames)
        val normalized = nextName.lowercase(Locale.ROOT)
        val autoCheck = current.checked || normalized.isNotBlank()
        return copy(mcpPicks = mcpPicks + (row.id to current.copy(name = normalized, checked = autoCheck)))
    }

    fun toggleSkill(candidateKey: String, checked: Boolean): ExternalAgentImportState =
        copy(skillChecked = skillChecked + (candidateKey to checked))

    fun mcpSelection(
        candidates: List<ExternalImportCandidate>,
        keptNames: List<String>,
    ): ExternalMcpSelection {
        val mcpRows = candidates.filterIsInstance<ExternalImportCandidate.ExternalMcp>().map { it.row }
        val picks = mcpRows.map { pickFor(it, keptNames) }
        val checkedPicks = picks.filter { it.checked }
        if (checkedPicks.isEmpty()) return ExternalMcpSelection.None
        val choices = McpImportPlan.choices(
            picks = checkedPicks,
            add = false,
            keptNames = keptNames,
            rows = mcpRows,
        )
        return if (choices != null) ExternalMcpSelection.Ready(choices) else ExternalMcpSelection.Incomplete
    }

    fun selectedSkills(candidates: List<ExternalImportCandidate>): List<ExternalImportCandidate.ExternalSkill> =
        candidates.filterIsInstance<ExternalImportCandidate.ExternalSkill>()
            .filter { skillChecked[it.key] == true }

    fun selectedCount(candidates: List<ExternalImportCandidate>, keptNames: List<String>): Int {
        val mcpCount = candidates.filterIsInstance<ExternalImportCandidate.ExternalMcp>()
            .count { pickFor(it.row, keptNames).checked }
        val skillCount = selectedSkills(candidates).size
        return mcpCount + skillCount
    }

    fun canImport(candidates: List<ExternalImportCandidate>, keptNames: List<String>): Boolean {
        val mcpSel = mcpSelection(candidates, keptNames)
        if (mcpSel is ExternalMcpSelection.Incomplete) return false
        return mcpSel is ExternalMcpSelection.Ready || selectedSkills(candidates).isNotEmpty()
    }

    /** Returns row IDs whose checked names collide with an earlier checked row in the same batch. */
    fun duplicateCheckedRowIds(
        candidates: List<ExternalImportCandidate>,
        keptNames: List<String>,
    ): Set<String> {
        val seen = HashSet<String>()
        val duplicates = HashSet<String>()
        for (cand in candidates.filterIsInstance<ExternalImportCandidate.ExternalMcp>()) {
            val pick = pickFor(cand.row, keptNames)
            if (!pick.checked) continue
            val name = pick.name.trim().lowercase(Locale.ROOT)
            if (name.isEmpty()) continue
            if (!seen.add(name)) {
                duplicates.add(cand.row.id)
            }
        }
        return duplicates
    }

    companion object {
        fun initial(
            candidates: List<ExternalImportCandidate>,
            keptNames: List<String>,
        ): ExternalAgentImportState {
            val mcpMap = LinkedHashMap<String, McpImportPick>()
            val skillMap = LinkedHashMap<String, Boolean>()
            for (cand in candidates) {
                when (cand) {
                    is ExternalImportCandidate.ExternalMcp ->
                        mcpMap[cand.row.id] = McpImportPlan.pickForCandidate(cand.row, keptNames)
                    is ExternalImportCandidate.ExternalSkill ->
                        skillMap[cand.key] = true
                }
            }
            return ExternalAgentImportState(mcpPicks = mcpMap, skillChecked = skillMap)
        }
    }
}

internal enum class ExternalSkillConflictAction {
    KeepBoth,
    Replace,
    Skip,
}

internal sealed interface ExternalSkillBatchStep {
    val importedCount: Int

    data class Done(override val importedCount: Int) : ExternalSkillBatchStep

    data class NeedsDecision(
        override val importedCount: Int,
        val candidate: ExternalImportCandidate.ExternalSkill,
        val conflict: ExternalSkillImportResult.Conflict,
        val remaining: List<ExternalImportCandidate.ExternalSkill>,
    ) : ExternalSkillBatchStep
}

internal data class ExternalSkillConflictResolution(
    val importedSkillName: String?,
    val nextStep: ExternalSkillBatchStep,
)

/** Runs `market.importExternalSkill(conflict = CHECK)` sequentially, pausing on the first conflict with remaining skills preserved. */
internal suspend fun runExternalSkillImports(
    skills: List<ExternalImportCandidate.ExternalSkill>,
    startImportedCount: Int = 0,
    importSkill: suspend (path: String, conflict: ExternalSkillConflictStrategy, newName: String?) -> ExternalSkillImportResult,
): ExternalSkillBatchStep {
    var imported = startImportedCount
    skills.forEachIndexed { idx, candidate ->
        when (val result = importSkill(candidate.skill.path, ExternalSkillConflictStrategy.CHECK, null)) {
            is ExternalSkillImportResult.Imported -> imported++
            is ExternalSkillImportResult.Conflict -> {
                return ExternalSkillBatchStep.NeedsDecision(
                    importedCount = imported,
                    candidate = candidate,
                    conflict = result,
                    remaining = skills.drop(idx + 1),
                )
            }
        }
    }
    return ExternalSkillBatchStep.Done(importedCount = imported)
}

/**
 * Applies the user's conflict choice for one external skill and immediately continues importing
 * any remaining selected skills. "Keep both" omits `newName` so the host chooses a valid unique name.
 */
internal suspend fun resolveExternalSkillConflict(
    action: ExternalSkillConflictAction,
    candidate: ExternalImportCandidate.ExternalSkill,
    remaining: List<ExternalImportCandidate.ExternalSkill>,
    importedCountSoFar: Int,
    importSkill: suspend (path: String, conflict: ExternalSkillConflictStrategy, newName: String?) -> ExternalSkillImportResult,
): ExternalSkillConflictResolution {
    var nextImported = importedCountSoFar
    var resolvedName: String? = null
    when (action) {
        ExternalSkillConflictAction.KeepBoth -> {
            val res = importSkill(candidate.skill.path, ExternalSkillConflictStrategy.RENAME, null)
            if (res is ExternalSkillImportResult.Imported) {
                nextImported++
                resolvedName = res.skill.name
            }
        }
        ExternalSkillConflictAction.Replace -> {
            val res = importSkill(candidate.skill.path, ExternalSkillConflictStrategy.REPLACE, null)
            if (res is ExternalSkillImportResult.Imported) {
                nextImported++
                resolvedName = res.skill.name
            }
        }
        ExternalSkillConflictAction.Skip -> Unit
    }
    val nextStep = runExternalSkillImports(
        skills = remaining,
        startImportedCount = nextImported,
        importSkill = importSkill,
    )
    return ExternalSkillConflictResolution(
        importedSkillName = resolvedName,
        nextStep = nextStep,
    )
}

/** Outcome of pasting text or a URL into the MCP tab of `AddMarketItemSheet`. */
internal sealed interface PastedMcpAddResult {
    data class Preview(val rows: List<McpDiscoveryRow>) : PastedMcpAddResult
    data class LegacyAdded(val settings: MarketSettings) : PastedMcpAddResult
    data object Empty : PastedMcpAddResult
}

/**
 * Previews pasted MCP input via `market.previewMcp`.
 * Only falls back to legacy `settings.update` HTTP server creation when the host explicitly returns
 * `unknown_method` (an older host without `previewMcp`). All other errors propagate untouched
 * without writing settings.
 */
internal suspend fun addPastedMcp(
    rawInput: String,
    currentServers: List<MarketServer>,
    fallbackLabel: String,
    previewMcp: suspend (String) -> List<McpDiscoveryRow>,
    detectSignIn: suspend (String) -> String?,
    editMarketServers: suspend (MarketServer) -> MarketSettings,
    idGenerator: () -> String = { "manual:${UUID.randomUUID()}" },
): PastedMcpAddResult {
    val pasted = rawInput.trim()
    val preview = try {
        previewMcp(pasted)
    } catch (ce: CancellationException) {
        throw ce
    } catch (e: HostRpcException) {
        if (e.code != "unknown_method") throw e
        val isHttpUrl = pasted.startsWith("https://", ignoreCase = true) ||
            pasted.startsWith("http://", ignoreCase = true)
        if (!isHttpUrl) throw e
        val oauthFlow = try {
            detectSignIn(pasted)
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            null
        }
        val specJson = buildJsonObject {
            put("type", "http")
            put("url", pasted)
            put("transport", "streamable-http")
            put("headers", JsonArray(emptyList()))
            if (oauthFlow != null) {
                put("oauth", buildJsonObject { put("flow", oauthFlow) })
            }
        }
        val label = runCatching { URI(pasted).host }.getOrNull()?.takeIf { it.isNotBlank() }
            ?: fallbackLabel
        val srv = MarketServer(
            id = idGenerator(),
            name = MarketServer.nameFor(label, currentServers),
            title = label,
            source = "manual",
            spec = McpSpec(specJson),
        )
        return PastedMcpAddResult.LegacyAdded(editMarketServers(srv))
    }
    return if (preview.isNotEmpty()) {
        PastedMcpAddResult.Preview(preview)
    } else {
        PastedMcpAddResult.Empty
    }
}
