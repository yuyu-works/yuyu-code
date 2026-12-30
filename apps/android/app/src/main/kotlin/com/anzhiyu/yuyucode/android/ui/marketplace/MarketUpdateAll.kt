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
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin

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
                if (current.held != null) continue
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
                    onPluginsUpdated(found)
                    val checked = found.firstOrNull { it.id == current.id }
                    val first = MarketUpdateOutcome.forPluginUpdate(before = current, after = checked)
                    if (first != MarketUpdateOutcome.NO_UPDATE || checked?.availableUpdate == null) {
                        first
                    } else {
                        try {
                            // Apply only a safe recorded update; never pass updateToken here.
                            val applied = applyPluginUpdate(current.id)
                            onPluginUpdated(applied)
                            MarketUpdateOutcome.forPluginUpdate(before = current, after = applied)
                        } catch (e: HostRpcException) {
                            if (e.code == "conflict" || e.code == "restricted") {
                                val refreshed = runCatchingActive { reloadPlugins() }.getOrNull()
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
                if (current.pending != null) continue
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
