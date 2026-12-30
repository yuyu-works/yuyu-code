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
    val importedMcpIds: Set<String> = emptySet(),
    val importedSkillKeys: Set<String> = emptySet(),
    val editedMcpNameRowIds: Set<String> = emptySet(),
) {
    fun pickFor(row: McpDiscoveryRow, keptNames: List<String> = emptyList()): McpImportPick =
        mcpPicks[row.id] ?: McpImportPlan.pickForCandidate(row, keptNames).let { pick ->
            if (row.id in importedMcpIds) pick.copy(checked = false) else pick
        }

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
        return copy(
            mcpPicks = mcpPicks + (row.id to current.rename(normalized).copy(checked = autoCheck)),
            editedMcpNameRowIds = editedMcpNameRowIds + row.id,
        )
    }

    fun toggleSkill(candidateKey: String, checked: Boolean): ExternalAgentImportState =
        copy(skillChecked = skillChecked + (candidateKey to checked))

    fun markMcpImported(rowIds: Collection<String>): ExternalAgentImportState {
        if (rowIds.isEmpty()) return this
        val idSet = rowIds.toSet()
        val nextPicks = LinkedHashMap<String, McpImportPick>(mcpPicks.size)
        for ((id, pick) in mcpPicks) {
            nextPicks[id] = if (id in idSet) pick.copy(checked = false) else pick
        }
        return copy(
            mcpPicks = nextPicks,
            importedMcpIds = importedMcpIds + idSet,
        )
    }

    fun markSkillImported(candidateKey: String): ExternalAgentImportState = copy(
        skillChecked = skillChecked + (candidateKey to false),
        importedSkillKeys = importedSkillKeys + candidateKey,
    )

    /**
     * Merges a refreshed [candidates] / [keptNames] snapshot without wiping user edits on rows
     * that remain visible. New rows get defaults, vanished rows are dropped, and items already
     * imported in this sheet stay unchecked.
     */
    fun reconcile(
        candidates: List<ExternalImportCandidate>,
        keptNames: List<String>,
    ): ExternalAgentImportState {
        val nextMcp = LinkedHashMap<String, McpImportPick>()
        val nextSkills = LinkedHashMap<String, Boolean>()
        val activeMcpIds = HashSet<String>()
        for (cand in candidates) {
            when (cand) {
                is ExternalImportCandidate.ExternalMcp -> {
                    activeMcpIds.add(cand.row.id)
                    val existing = mcpPicks[cand.row.id]
                    if (existing != null) {
                        val validSourceId = existing.sourceId?.takeIf { sid ->
                            cand.row.sources.any { it.id == sid && it.imported != true }
                        }
                        val isCopy = existing.copy || cand.row.existing.isNotEmpty()
                        nextMcp[cand.row.id] = existing.copy(
                            sourceId = validSourceId,
                            checked = if (cand.row.id in importedMcpIds) false else existing.checked,
                            copy = isCopy,
                            another = existing.another || isCopy,
                        )
                    } else {
                        val fresh = McpImportPlan.pickForCandidate(cand.row, keptNames)
                        nextMcp[cand.row.id] = if (cand.row.id in importedMcpIds) {
                            fresh.copy(checked = false)
                        } else {
                            fresh
                        }
                    }
                }
                is ExternalImportCandidate.ExternalSkill -> {
                    val existing = skillChecked[cand.key]
                    nextSkills[cand.key] = when {
                        cand.key in importedSkillKeys -> false
                        existing != null -> existing
                        else -> true
                    }
                }
            }
        }
        return copy(
            mcpPicks = nextMcp,
            skillChecked = nextSkills,
            editedMcpNameRowIds = editedMcpNameRowIds.filterTo(HashSet()) { it in activeMcpIds },
        )
    }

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

    /** Returns row IDs whose original discovered name collides with another MCP row in [candidates]. */
    fun duplicateOriginalNameRowIds(candidates: List<ExternalImportCandidate>): Set<String> {
        val counts = HashMap<String, Int>()
        val mcpRows = candidates.filterIsInstance<ExternalImportCandidate.ExternalMcp>().map { it.row }
        for (row in mcpRows) {
            val normalized = row.name.trim().lowercase(Locale.ROOT)
            if (normalized.isNotEmpty()) {
                counts[normalized] = (counts[normalized] ?: 0) + 1
            }
        }
        return mcpRows.mapNotNull { row ->
            val normalized = row.name.trim().lowercase(Locale.ROOT)
            if (normalized.isNotEmpty() && (counts[normalized] ?: 0) > 1) row.id else null
        }.toSet()
    }

    /**
     * Keeps the rename field visible whenever the row originally collides with another MCP in the
     * same batch, collides with a checked row or kept server, has an invalid original name, or was edited.
     */
    fun showsNameField(
        row: McpDiscoveryRow,
        candidates: List<ExternalImportCandidate>,
        keptNames: List<String>,
        duplicateCheckedIds: Set<String> = duplicateCheckedRowIds(candidates, keptNames),
        duplicateOriginalIds: Set<String> = duplicateOriginalNameRowIds(candidates),
    ): Boolean {
        val pick = pickFor(row, keptNames)
        if (McpImportPlan.needsNameField(row, pick, keptNames)) return true
        if (row.id in duplicateCheckedIds || row.id in duplicateOriginalIds) return true
        if (row.id in editedMcpNameRowIds) return true
        val defaultName = McpImportPlan.pickForCandidate(row, keptNames).name
        return !pick.name.equals(defaultName, ignoreCase = true)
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

internal data class ExternalImportPassResult(
    val importedThisPass: Int,
    val step: ExternalSkillBatchStep?,
    val error: Throwable? = null,
)

/**
 * Runs one import pass: imports checked MCP servers first (immediately notifying [onMcpImported] on
 * success), then imports checked external skills sequentially (notifying [onSkillImported] after
 * each success). Always invokes [onImportedAny] when at least one item was imported, whether the
 * pass finishes, pauses at a conflict, or fails mid-way.
 */
internal suspend fun runExternalAgentImportPass(
    mcpSelection: ExternalMcpSelection,
    skills: List<ExternalImportCandidate.ExternalSkill>,
    onMcpImported: (List<String>) -> Unit,
    onSkillImported: (ExternalImportCandidate.ExternalSkill) -> Unit,
    onImportedAny: () -> Unit,
    importMcp: suspend (List<McpImportChoice>) -> Unit,
    importSkill: suspend (path: String, conflict: ExternalSkillConflictStrategy, newName: String?) -> ExternalSkillImportResult,
): ExternalImportPassResult {
    var importedThisPass = 0
    try {
        if (mcpSelection is ExternalMcpSelection.Ready) {
            importMcp(mcpSelection.choices)
            importedThisPass += mcpSelection.choices.size
            onMcpImported(mcpSelection.choices.map { it.id })
        }
        val step = runExternalSkillImports(
            skills = skills,
            startImportedCount = importedThisPass,
            onSkillImported = { candidate ->
                importedThisPass++
                onSkillImported(candidate)
            },
            importSkill = importSkill,
        )
        if (importedThisPass > 0) onImportedAny()
        return ExternalImportPassResult(importedThisPass = importedThisPass, step = step)
    } catch (ce: CancellationException) {
        throw ce
    } catch (err: Throwable) {
        if (importedThisPass > 0) onImportedAny()
        return ExternalImportPassResult(importedThisPass = importedThisPass, step = null, error = err)
    }
}

/** Runs `market.importExternalSkill(conflict = CHECK)` sequentially, pausing on the first conflict with remaining skills preserved. */
internal suspend fun runExternalSkillImports(
    skills: List<ExternalImportCandidate.ExternalSkill>,
    startImportedCount: Int = 0,
    onSkillImported: (ExternalImportCandidate.ExternalSkill) -> Unit = {},
    importSkill: suspend (path: String, conflict: ExternalSkillConflictStrategy, newName: String?) -> ExternalSkillImportResult,
): ExternalSkillBatchStep {
    var imported = startImportedCount
    skills.forEachIndexed { idx, candidate ->
        when (val result = importSkill(candidate.skill.path, ExternalSkillConflictStrategy.CHECK, null)) {
            is ExternalSkillImportResult.Imported -> {
                imported++
                onSkillImported(candidate)
            }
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
    onSkillImported: (ExternalImportCandidate.ExternalSkill) -> Unit = {},
    onSkillSkipped: (ExternalImportCandidate.ExternalSkill) -> Unit = {},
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
                onSkillImported(candidate)
            }
        }
        ExternalSkillConflictAction.Replace -> {
            val res = importSkill(candidate.skill.path, ExternalSkillConflictStrategy.REPLACE, null)
            if (res is ExternalSkillImportResult.Imported) {
                nextImported++
                resolvedName = res.skill.name
                onSkillImported(candidate)
            }
        }
        ExternalSkillConflictAction.Skip -> {
            onSkillSkipped(candidate)
        }
    }
    val nextStep = runExternalSkillImports(
        skills = remaining,
        startImportedCount = nextImported,
        onSkillImported = onSkillImported,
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
