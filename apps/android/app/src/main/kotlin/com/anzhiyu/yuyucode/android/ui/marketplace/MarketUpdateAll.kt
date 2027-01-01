package com.anzhiyu.yuyucode.android.ui.marketplace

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
import com.anzhiyu.yuyucode.kit.model.SkillFilesResult
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** One page selection. Each launch owns its busy flag until completion or a switch away. */
internal class MarketUpdatePage(
    private val store: MarketplaceStateHolder,
    private val routes: MarketRouteCache,
    private val isSelected: () -> Boolean,
) {
    private var running: Job? = null

    fun cancel() {
        val old = running ?: return
        running = null
        store.endUpdateAll(old)
        old.cancel()
    }

    fun isCurrent(owner: Job): Boolean =
        owner.isActive && store.state.value.updateAllJob === owner && isSelected()

    fun launch(
        scope: CoroutineScope,
        verify: suspend () -> Boolean,
        update: suspend (current: () -> Boolean) -> MarketUpdateAllResult,
        onResult: suspend (result: MarketUpdateAllResult, current: () -> Boolean) -> Unit,
    ): Job = scope.launch(start = CoroutineStart.UNDISPATCHED) batch@{
        val owner = coroutineContext.job
        if (!isSelected() || !store.beginUpdateAll(routes, owner)) return@batch
        running = owner
        val current = { isCurrent(owner) }
        try {
            if (!current() || !verify() || !current()) return@batch
            val result = update(current)
            if (current()) onResult(result, current)
        } finally {
            if (running === owner) running = null
            store.endUpdateAll(owner)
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
    // A check for one plugin returns a full list. A later hold on another row takes precedence.
    val merged = existing.map { if (it.held != null) it else byId[it.id] ?: it }
    return merged + incoming.filter { it.id !in existingIds }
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
    skillFiles: suspend (String) -> SkillFilesResult? = { null },
    addCommunityWorkflow: suspend (listingId: String) -> WorkflowEntry,
    installTheme: suspend (listingId: String, use: Boolean) -> ThemeInstallResponse,
): MarketUpdateAllResult {
    val outcomes = mutableListOf<MarketUpdateOutcome>()

    fun MarketUpdateAllSnapshot.isCurrent() = expectedSession == null || session === expectedSession
    fun MarketUpdateAllSnapshot.held(id: String) = plugins.any { it.id == id && it.held != null }

    for (index in candidates.indices) {
        val snap = latestState()
        if (!snap.isCurrent()) {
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

                fun resolvePluginTimeout(): MarketUpdateOutcome {
                    val afterTimeout = latestState()
                    if (!afterTimeout.isCurrent()) return MarketUpdateOutcome.FAILED
                    if (afterTimeout.held(current.id)) return MarketUpdateOutcome.NEEDS_CONFIRMATION
                    val latest = afterTimeout.plugins.firstOrNull { it.id == current.id }
                    val resolved = MarketUpdateOutcome.forPluginUpdate(before = current, after = latest)
                    return if (resolved == MarketUpdateOutcome.NEEDS_CONFIRMATION || resolved == MarketUpdateOutcome.UPDATED) {
                        resolved
                    } else {
                        MarketUpdateOutcome.FAILED
                    }
                }

                val outcome = runCatchingActive check@{
                    val found = checkPluginUpdates(current.id)
                    val checked = found.firstOrNull { it.id == current.id }
                    val first = MarketUpdateOutcome.forPluginUpdate(before = current, after = checked)
                    val live = latestState()
                    // Keep completed outcomes for diagnostics, but never publish them to another session.
                    if (!live.isCurrent()) return@check first
                    if (live.held(current.id)) return@check MarketUpdateOutcome.NEEDS_CONFIRMATION
                    onPluginsUpdated(found)
                    if (first != MarketUpdateOutcome.NO_UPDATE || checked?.availableUpdate == null) return@check first

                    val beforeApply = latestState()
                    if (!beforeApply.isCurrent()) return@check MarketUpdateOutcome.FAILED
                    if (beforeApply.held(current.id)) return@check MarketUpdateOutcome.NEEDS_CONFIRMATION
                    try {
                        // Apply only a safe recorded update; never pass updateToken here.
                        val applied = applyPluginUpdate(current.id)
                        val afterApply = latestState()
                        if (afterApply.isCurrent()) {
                            if (afterApply.held(current.id)) return@check MarketUpdateOutcome.NEEDS_CONFIRMATION
                            onPluginUpdated(applied)
                        }
                        MarketUpdateOutcome.forPluginUpdate(before = current, after = applied)
                    } catch (e: HostRpcException) {
                        if (e.code == "timeout") return@check resolvePluginTimeout()
                        if ((e.code != "conflict" && e.code != "restricted") || !latestState().isCurrent()) {
                            return@check MarketUpdateOutcome.FAILED
                        }
                        val refreshed = runCatchingActive { reloadPlugins() }.getOrNull()
                        val afterReload = latestState()
                        if (!afterReload.isCurrent()) return@check MarketUpdateOutcome.FAILED
                        if (afterReload.held(current.id)) return@check MarketUpdateOutcome.NEEDS_CONFIRMATION
                        if (refreshed != null) onPluginsUpdated(refreshed)
                        val latest = refreshed?.firstOrNull { it.id == current.id }
                            ?: afterReload.plugins.firstOrNull { it.id == current.id }
                        val resolved = MarketUpdateOutcome.forPluginUpdate(before = current, after = latest)
                        if (resolved == MarketUpdateOutcome.NEEDS_CONFIRMATION || resolved == MarketUpdateOutcome.UPDATED) {
                            resolved
                        } else {
                            MarketUpdateOutcome.FAILED
                        }
                    }
                }.getOrElse { error ->
                    if (isPluginUpdateTimeout(error)) resolvePluginTimeout() else MarketUpdateOutcome.FAILED
                }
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
                        val before = runCatchingActive { skillFiles(current.id) }.getOrNull()
                        val ready = latestState()
                        if (!ready.isCurrent() || current !in ready.skills) return@runCatchingActive MarketUpdateOutcome.FAILED
                        val after = if (src != null) addSkill(src) else reloadSkill(current.id)
                        when {
                            after.id != current.id || !latestState().isCurrent() -> MarketUpdateOutcome.FAILED
                            after.version != null && after.version != current.version -> MarketUpdateOutcome.UPDATED
                            before == null -> MarketUpdateOutcome.NO_UPDATE
                            else -> {
                                val files = skillFiles(current.id)
                                if (files != null && (before.skillMd != files.skillMd || before.files != files.files)) {
                                    MarketUpdateOutcome.UPDATED
                                } else MarketUpdateOutcome.NO_UPDATE
                            }
                        }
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

private fun isPluginUpdateTimeout(error: Throwable): Boolean =
    error is TimeoutCancellationException ||
        (error is HostRpcException && error.code == "timeout")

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
