package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketBatchDecision
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketUpdateBatchSummary
import com.anzhiyu.yuyucode.kit.model.MarketUpdateOutcome
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.isActive

/** One batch per computer. Leaving its page selection retires even an outstanding confirmation. */
internal class MarketUpdateSlot {
    private var owner by mutableStateOf<Job?>(null)
    val busy get() = owner != null
    private var writer: Job? = null
    val applying get() = writer != null && writer === owner

    fun selection(selected: () -> Boolean) = Selection(selected)

    inner class Selection(private val selected: () -> Boolean) {
        private var closed = false
        private var running: Job? = null

        fun close() {
            closed = true
            val job = running ?: return
            if (owner === job) owner = null
            job.cancel()
        }

        suspend fun run(
            hostName: String,
            allow: suspend () -> Boolean,
            update: suspend (current: () -> Boolean) -> MarketUpdateAllResult,
            show: (String) -> Unit,
            reload: suspend (current: () -> Boolean) -> Unit,
        ) {
            if (closed || busy || !selected()) return
            coroutineScope {
                val job = coroutineContext[Job]!!
                running = job
                owner = job
                fun current() = isActive && !closed && owner === job && selected()
                try {
                    if (!current() || !allow() || !current()) return@coroutineScope
                    writer = job
                    val result = try {
                        update(::current)
                    } finally {
                        if (writer === job) writer = null
                    }
                    if (!current()) return@coroutineScope
                    result.summary?.let { show("$hostName · " + formatMarketUpdateAllSummary(it)) }
                    if (current()) reload(::current)
                } finally {
                    if (owner === job) owner = null
                    running = null
                }
            }
        }
    }
}

/** Latest installed state read before each item in a batch Marketplace update. */
internal data class MarketUpdateAllSnapshot(
    val plugins: List<InstalledYuyuPlugin>,
    val skills: List<MarketSkill>,
    val skillUpdates: List<SkillUpdateInfo>,
    val communityInstalled: CommunityInstalled?,
    val workflows: List<WorkflowEntry>,
    val installedThemes: List<InstalledTheme>,
    val installingKeys: Set<String> = emptySet(),
    val installingThemeListingId: String? = null,
    val selectedThemeId: String? = null,
    /** Token identifying the active connection/account session (e.g. `MarketRouteCache`). */
    val session: Any? = null,
)

/** Full per-item outcomes and toast summary for one batch Marketplace update run. */
internal data class MarketUpdateAllResult(
    val outcomes: List<MarketUpdateOutcome>,
    val summary: MarketUpdateBatchSummary?,
)

/** Merges updated plugin rows returned by `plugins.checkUpdates` / `plugins.list` into the local list. */
internal fun mergeUpdatedPlugins(
    existing: List<InstalledYuyuPlugin>,
    incoming: List<InstalledYuyuPlugin>,
): List<InstalledYuyuPlugin> {
    if (incoming.isEmpty()) return existing
    val byId = incoming.associateBy { it.id }
    val existingIds = existing.mapTo(HashSet(existing.size)) { it.id }
    val merged = existing.map { byId[it.id] ?: it }
    return merged + incoming.filter { it.id !in existingIds }
}

/** Accept the host's changes only for rows that did not change while the request was in flight. */
internal fun reconcilePluginRead(
    before: List<InstalledYuyuPlugin>,
    current: List<InstalledYuyuPlugin>,
    incoming: List<InstalledYuyuPlugin>,
): List<InstalledYuyuPlugin> {
    if (before === current) return incoming
    val old = before.associateBy { it.id }
    val live = current.associateBy { it.id }
    val changed = (old.keys + live.keys).filterTo(mutableSetOf()) { old[it] != live[it] }
    val returned = incoming.associateBy { it.id }
    val kept = current.filter { it.id in changed }.map { row ->
        val previous = old[row.id]
        val checked = returned[row.id]
        // A local toggle and a newly held update for the same install are independent.
        if (previous != null && previous.held == null && row.held == null && checked?.held != null &&
            row.source == checked.source && row.revision == checked.revision &&
            row.contents.version == checked.contents.version && row.installedAt == checked.installedAt
        ) {
            row.copy(held = checked.held, availableUpdate = null, updateError = checked.updateError)
        } else row
    }
    return incoming.filterNot { it.id in changed } + kept
}

/**
 * Runs a batch Marketplace update item-by-item with per-item error isolation, fresh-state rechecks
 * before each item, and the two-step safe plugin check-then-apply flow.
 *
 * Security invariant: [applyPluginUpdate] takes only a `pluginId` and never sends an approval
 * `updateToken` or any "shown" access flag. Updates requiring extra permissions stay held.
 */
internal suspend fun runMarketUpdateAll(
    candidates: List<InstalledUpdateCandidate>,
    latestState: () -> MarketUpdateAllSnapshot,
    expectedSession: Any? = null,
    checkPluginUpdates: suspend (pluginId: String) -> List<InstalledYuyuPlugin>,
    applyPluginUpdate: suspend (pluginId: String) -> InstalledYuyuPlugin,
    reloadPlugins: suspend () -> List<InstalledYuyuPlugin>,
    onPluginsUpdated: (List<InstalledYuyuPlugin>) -> Unit = {},
    onPluginUpdated: (InstalledYuyuPlugin) -> Unit = {},
    addSkill: suspend (SkillSource) -> MarketSkill,
    reloadSkill: suspend (skillId: String) -> MarketSkill,
    addCommunityWorkflow: suspend (listingId: String) -> WorkflowEntry,
    installTheme: suspend (listingId: String, use: Boolean) -> ThemeInstallResponse,
): MarketUpdateAllResult {
    val outcomes = mutableListOf<MarketUpdateOutcome>()
    fun currentSession() = expectedSession == null || latestState().session === expectedSession

    for (index in candidates.indices) {
        val snap = latestState()
        if (expectedSession != null && snap.session !== expectedSession) {
            repeat(candidates.size - index) { outcomes += MarketUpdateOutcome.FAILED }
            break
        }
        when (val cand = candidates[index]) {
            is InstalledUpdateCandidate.PluginUpdate -> {
                val current = snap.plugins.firstOrNull { it.id == cand.plugin.id }
                if (current == null) {
                    if (snap.communityInstalled == null) outcomes += MarketUpdateOutcome.FAILED
                    continue
                }
                if (current.held != null) {
                    outcomes += MarketUpdateOutcome.NEEDS_CONFIRMATION
                    continue
                }
                val listingId = (current.source as? PluginSource.Yuyu)?.id ?: continue
                when (MarketUpdateOutcome.batchDecision(
                    standings = snap.communityInstalled?.standings,
                    listingId = listingId,
                    installedVersion = current.contents.version,
                )) {
                    MarketBatchDecision.FAIL -> {
                        outcomes += MarketUpdateOutcome.FAILED
                        continue
                    }
                    MarketBatchDecision.SKIP -> continue
                    MarketBatchDecision.RUN -> Unit
                }
                if (isPluginIndividuallyBusy(snap.installingKeys, current.id, listingId)) continue

                val outcome = runCatchingActive {
                    val found = checkPluginUpdates(current.id)
                    val rows = if (currentSession()) {
                        reconcilePluginRead(snap.plugins, latestState().plugins, found).also(onPluginsUpdated)
                    } else {
                        found
                    }
                    val checked = rows.firstOrNull { it.id == current.id }
                    val first = MarketUpdateOutcome.forPluginUpdate(before = current, after = checked)
                    if (first != MarketUpdateOutcome.NO_UPDATE || checked?.availableUpdate == null) {
                        first
                    } else if (!currentSession()) {
                        MarketUpdateOutcome.FAILED
                    } else {
                        try {
                            // Apply only a safe recorded update; never pass updateToken here.
                            val applied = applyPluginUpdate(current.id)
                            if (currentSession()) onPluginUpdated(applied)
                            MarketUpdateOutcome.forPluginUpdate(before = current, after = applied)
                        } catch (e: HostRpcException) {
                            if ((e.code == "conflict" || e.code == "restricted") && currentSession()) {
                                val before = latestState().plugins
                                val response = runCatchingActive { reloadPlugins() }.getOrNull()
                                if (!currentSession()) return@runCatchingActive MarketUpdateOutcome.FAILED
                                val refreshed = response?.let { reconcilePluginRead(before, latestState().plugins, it) }
                                if (refreshed != null) onPluginsUpdated(refreshed)
                                val latest = refreshed?.firstOrNull { it.id == current.id }
                                    ?: latestState().plugins.firstOrNull { it.id == current.id }
                                val resolved = MarketUpdateOutcome.forPluginUpdate(before = current, after = latest)
                                if (resolved == MarketUpdateOutcome.NEEDS_CONFIRMATION ||
                                    resolved == MarketUpdateOutcome.UPDATED
                                ) {
                                    resolved
                                } else {
                                    MarketUpdateOutcome.FAILED
                                }
                            } else {
                                MarketUpdateOutcome.FAILED
                            }
                        }
                    }
                }.getOrElse { MarketUpdateOutcome.FAILED }
                outcomes += outcome
            }

            is InstalledUpdateCandidate.SkillUpdate -> {
                val candListingId = CommunityIds.listingOf(cand.skill.id)
                if (candListingId != null) {
                    val current = snap.skills.firstOrNull { it.id == cand.skill.id }
                    if (current == null) {
                        if (snap.communityInstalled == null) outcomes += MarketUpdateOutcome.FAILED
                        continue
                    }
                    when (MarketUpdateOutcome.batchDecision(
                        standings = snap.communityInstalled?.standings,
                        listingId = candListingId,
                        installedVersion = current.version,
                    )) {
                        MarketBatchDecision.FAIL -> {
                            outcomes += MarketUpdateOutcome.FAILED
                            continue
                        }
                        MarketBatchDecision.SKIP -> continue
                        MarketBatchDecision.RUN -> Unit
                    }
                    if (isSkillIndividuallyBusy(snap.installingKeys, current.id, candListingId)) continue

                    val outcome = runCatchingActive {
                        val updatedSkill = addSkill(SkillSource.Yuyu(candListingId))
                        MarketUpdateOutcome.forSkillUpdate(
                            beforeVersion = current.version,
                            afterVersion = updatedSkill.version,
                        )
                    }.getOrElse { MarketUpdateOutcome.FAILED }
                    outcomes += outcome
                } else {
                    val current = snap.skills.firstOrNull { it.id == cand.skill.id } ?: continue
                    val hasUpstreamUpdate = snap.skillUpdates.firstOrNull { it.id == current.id }?.hasUpdate == true
                    if (!hasUpstreamUpdate) continue
                    if (isSkillIndividuallyBusy(snap.installingKeys, current.id, null)) continue

                    val src = when {
                        current.source == "catalog" -> SkillSource.Catalog(current.id)
                        current.source == "github" && current.origin.isNotBlank() -> SkillSource.GitHub(current.origin)
                        else -> null
                    }
                    val outcome = runCatchingActive {
                        if (src != null) {
                            addSkill(src)
                        } else {
                            reloadSkill(current.id)
                        }
                        MarketUpdateOutcome.UPDATED
                    }.getOrElse { MarketUpdateOutcome.FAILED }
                    outcomes += outcome
                }
            }

            is InstalledUpdateCandidate.CommunityWorkflowUpdate -> {
                val current = snap.workflows.firstOrNull { it.id == cand.workflow.id }
                if (current == null) {
                    if (snap.communityInstalled == null) outcomes += MarketUpdateOutcome.FAILED
                    continue
                }
                if (current.pending != null) {
                    outcomes += MarketUpdateOutcome.NEEDS_CONFIRMATION
                    continue
                }
                val origin = current.origin as? WorkflowOrigin.Community ?: continue
                when (MarketUpdateOutcome.batchDecision(
                    standings = snap.communityInstalled?.standings,
                    listingId = origin.listingId,
                    installedVersion = origin.version,
                )) {
                    MarketBatchDecision.FAIL -> {
                        outcomes += MarketUpdateOutcome.FAILED
                        continue
                    }
                    MarketBatchDecision.SKIP -> continue
                    MarketBatchDecision.RUN -> Unit
                }
                if (isWorkflowIndividuallyBusy(snap.installingKeys, current.id, origin.listingId)) continue

                val outcome = runCatchingActive {
                    val updated = addCommunityWorkflow(origin.listingId)
                    MarketUpdateOutcome.forWorkflowUpdate(beforeVersion = origin.version, after = updated)
                }.getOrElse { MarketUpdateOutcome.FAILED }
                outcomes += outcome
            }

            is InstalledUpdateCandidate.ThemeUpdate -> {
                val current = snap.installedThemes.firstOrNull { it.id == cand.theme.id }
                if (current == null) {
                    if (snap.communityInstalled == null) outcomes += MarketUpdateOutcome.FAILED
                    continue
                }
                val source = current.marketplace ?: continue
                when (MarketUpdateOutcome.batchDecision(
                    standings = snap.communityInstalled?.standings,
                    listingId = source.listingId,
                    installedVersion = source.version,
                )) {
                    MarketBatchDecision.FAIL -> {
                        outcomes += MarketUpdateOutcome.FAILED
                        continue
                    }
                    MarketBatchDecision.SKIP -> continue
                    MarketBatchDecision.RUN -> Unit
                }
                if (isThemeIndividuallyBusy(snap.installingKeys, snap.installingThemeListingId, source.listingId)) {
                    continue
                }

                val outcome = runCatchingActive {
                    val res = installTheme(source.listingId, snap.selectedThemeId == current.id)
                    MarketUpdateOutcome.forThemeUpdate(res.status)
                }.getOrElse { MarketUpdateOutcome.FAILED }
                outcomes += outcome
            }
        }
    }

    return MarketUpdateAllResult(
        outcomes = outcomes,
        summary = MarketUpdateOutcome.batchSummary(outcomes),
    )
}

/** Formats the one-line three-count batch update toast matching iOS wording. */
internal fun formatMarketUpdateAllSummary(summary: MarketUpdateBatchSummary): String {
    val parts = buildList {
        if (summary.updated > 0) add(YuyuStrings.tf("%lld updated", summary.updated))
        if (summary.needsConfirmation > 0) add(YuyuStrings.tf("%lld need your approval", summary.needsConfirmation))
        if (summary.failed > 0) add(YuyuStrings.tf("%lld failed (update)", summary.failed))
    }
    val separator = if (YuyuStrings.isChinese()) "，" else ", "
    return parts.joinToString(separator)
}

private fun isPluginIndividuallyBusy(installingKeys: Set<String>, pluginId: String, listingId: String): Boolean =
    "plugin:$pluginId" in installingKeys || "community:$listingId" in installingKeys

private fun isSkillIndividuallyBusy(installingKeys: Set<String>, skillId: String, listingId: String?): Boolean =
    "skill:$skillId" in installingKeys || (listingId != null && "community:$listingId" in installingKeys)

private fun isWorkflowIndividuallyBusy(installingKeys: Set<String>, workflowId: String, listingId: String): Boolean =
    "workflow:$workflowId" in installingKeys || "community:$listingId" in installingKeys

private fun isThemeIndividuallyBusy(
    installingKeys: Set<String>,
    installingThemeListingId: String?,
    listingId: String,
): Boolean = "community:$listingId" in installingKeys || installingThemeListingId == listingId
