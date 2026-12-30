package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.BrokenThemeNotice
import com.anzhiyu.yuyucode.kit.client.SkillSaveFailed
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketSkills
import com.anzhiyu.yuyucode.kit.model.McpDiscovery
import com.anzhiyu.yuyucode.kit.model.McpDiscoveryRow
import com.anzhiyu.yuyucode.kit.model.McpTerminalApps
import com.anzhiyu.yuyucode.kit.model.McpTerminalRow
import com.anzhiyu.yuyucode.kit.model.McpToolChanges
import com.anzhiyu.yuyucode.kit.model.AgentOwnSkill
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import kotlinx.coroutines.TimeoutCancellationException

// ============================================================================
// Pure domain model & grouping helpers for Installed space (PR 2)
// ============================================================================

/** Category filter chips shown in the Installed space. */
internal enum class InstalledKindFilter { All, Plugins, Skills, Mcp, Workflows, Themes }

/** Actionable problem displayed in the Needs attention card. */
internal sealed interface InstalledAttentionAction {
    data class SignInMcp(val server: MarketServer) : InstalledAttentionAction
    data class ReviewMcpTools(val server: MarketServer) : InstalledAttentionAction
    data class OpenMcpServer(val server: MarketServer) : InstalledAttentionAction
    data class OpenPlugin(val plugin: InstalledYuyuPlugin) : InstalledAttentionAction
    data class OpenWorkflow(val workflow: WorkflowEntry) : InstalledAttentionAction
    data class ResolveTerminalDrift(val row: McpTerminalRow) : InstalledAttentionAction
    data object OpenInstalledThemes : InstalledAttentionAction
}

/** Single row in the Needs attention card (one problem per item, no left stripe). */
internal data class InstalledAttentionRow(
    val key: String,
    val title: String,
    val warning: String,
    val explanation: String,
    val actionLabel: String,
    val filterKind: InstalledKindFilter,
    val iconUrl: String? = null,
    val siteUrl: String? = null,
    val action: InstalledAttentionAction,
    /** A review that waits for the user, rather than a problem. */
    val waits: Boolean = false,
)

/** Unified update candidate across plugins, community items, and GitHub skills. */
internal sealed interface InstalledUpdateCandidate {
    val id: String
    val name: String
    val targetVersion: String?

    data class PluginUpdate(
        val plugin: InstalledYuyuPlugin,
        override val targetVersion: String?,
    ) : InstalledUpdateCandidate {
        override val id: String = "plugin:${plugin.id}"
        override val name: String = plugin.contents.title.ifBlank { plugin.id }
    }

    data class SkillUpdate(
        val skill: MarketSkill,
        val info: SkillUpdateInfo?,
        override val targetVersion: String?,
    ) : InstalledUpdateCandidate {
        override val id: String = "skill:${skill.id}"
        override val name: String = skill.name
    }

    data class CommunityWorkflowUpdate(
        val workflow: WorkflowEntry,
        val listingId: String,
        override val targetVersion: String,
    ) : InstalledUpdateCandidate {
        override val id: String = "workflow:${workflow.id}"
        override val name: String = workflow.name
    }

    data class ThemeUpdate(
        val theme: InstalledTheme,
        val listingId: String,
        override val targetVersion: String,
    ) : InstalledUpdateCandidate {
        override val id: String = "theme:${theme.id}"
        override val name: String = theme.theme.name
    }
}

/** Unified external item discovered in user's agents (MCP servers + unmanaged agent skills). */
internal sealed interface ExternalImportCandidate {
    val key: String
    val name: String
    val kindLabel: String
    val sourceSummary: String
    val agentLabels: List<String>

    data class ExternalMcp(
        val row: McpDiscoveryRow,
        override val sourceSummary: String,
        override val agentLabels: List<String>,
    ) : ExternalImportCandidate {
        override val key: String = "mcp:${row.id}"
        override val name: String = row.name
        override val kindLabel: String = "MCP server"
    }

    data class ExternalSkill(
        val skill: AgentOwnSkill,
        override val sourceSummary: String,
        override val agentLabels: List<String>,
    ) : ExternalImportCandidate {
        override val key: String = "skill:${skill.path.ifBlank { "${skill.agentId}:${skill.name}" }}"
        override val name: String = skill.name
        override val kindLabel: String = "Skill"
    }
}

/** Counts per Installed filter chip (Built into Kettu excluded, matching spec). */
internal data class InstalledCounts(
    val plugins: Int,
    val skills: Int,
    val mcp: Int,
    val workflows: Int,
    val themes: Int = 0,
) {
    val total: Int get() = plugins + skills + mcp + workflows + themes
    fun countFor(filter: InstalledKindFilter): Int = when (filter) {
        InstalledKindFilter.All -> total
        InstalledKindFilter.Plugins -> plugins
        InstalledKindFilter.Skills -> skills
        InstalledKindFilter.Mcp -> mcp
        InstalledKindFilter.Workflows -> workflows
        InstalledKindFilter.Themes -> 1 + themes
    }
}

/** Builds actionable rows for the Needs attention card (also drives the Installed (N) badge). */
internal fun buildInstalledAttentionRows(
    locale: String,
    plugins: List<InstalledYuyuPlugin>,
    servers: List<MarketServer>,
    connections: Map<String, MarketConnection>,
    checks: Map<String, McpCheck>,
    toolChanges: Map<String, McpToolChanges>,
    terminalRows: List<McpTerminalRow>,
    workflows: List<WorkflowEntry>,
    agentNames: Map<String, String>,
    hostName: String,
    brokenTheme: BrokenThemeNotice? = null,
): List<InstalledAttentionRow> {
    val rows = mutableListOf<InstalledAttentionRow>()

    // 1. MCP servers needing their keys confirmed, sign-in or tool change review (one problem per item)
    servers.forEach { srv ->
        val displayTitle = srv.title.ifBlank { srv.name }
        val conn = connections[srv.id]
        val changes = toolChanges[srv.id]
        val needsSignIn = srv.on && srv.spec.oauthFlow != null && conn !is MarketConnection.Connected
        when {
            srv.on && checks[srv.id] is McpCheck.KeysHeld -> {
                rows += InstalledAttentionRow(
                    key = "mcp-keys:${srv.id}",
                    title = displayTitle,
                    warning = YuyuStrings.t("Keys not confirmed"),
                    explanation = YuyuStrings.tf("Agents can use it once you confirm its saved keys on %@.", hostName),
                    actionLabel = YuyuStrings.t("Review"),
                    filterKind = InstalledKindFilter.Mcp,
                    siteUrl = srv.spec.url,
                    action = InstalledAttentionAction.OpenMcpServer(srv),
                )
            }
            needsSignIn -> {
                val warning = if (conn is MarketConnection.NeedsReconnect) {
                    YuyuStrings.t("Sign-in expired")
                } else {
                    YuyuStrings.t("Needs sign-in")
                }
                rows += InstalledAttentionRow(
                    key = "mcp-auth:${srv.id}",
                    title = displayTitle,
                    warning = warning,
                    explanation = YuyuStrings.tf("Agents can't use %@ until you sign in again", displayTitle),
                    actionLabel = YuyuStrings.t("Sign in"),
                    filterKind = InstalledKindFilter.Mcp,
                    siteUrl = srv.spec.url,
                    action = InstalledAttentionAction.SignInMcp(srv),
                )
            }
            changes != null && changes.count > 0 -> {
                val warn = YuyuStrings.tf("%lld tools changed", changes.count)
                rows += InstalledAttentionRow(
                    key = "mcp-tools:${srv.id}",
                    title = displayTitle,
                    warning = warn,
                    explanation = YuyuStrings.t("Agents won't see them until you review"),
                    actionLabel = YuyuStrings.t("Review"),
                    filterKind = InstalledKindFilter.Mcp,
                    siteUrl = srv.spec.url,
                    action = InstalledAttentionAction.ReviewMcpTools(srv),
                    waits = true,
                )
            }
        }
    }

    // 2. Plugins needing setup, errored, or holding an update awaiting approval
    plugins.forEach { plugin ->
        val title = plugin.contents.shownTitle(locale)
        when {
            plugin.state == InstalledYuyuPlugin.State.NEEDS_SETUP -> {
                rows += InstalledAttentionRow(
                    key = "plugin-setup:${plugin.id}",
                    title = title,
                    warning = YuyuStrings.t("Needs setup"),
                    explanation = YuyuStrings.t("Finish setup before agents and Kettu can use it"),
                    actionLabel = YuyuStrings.t("Set up"),
                    filterKind = InstalledKindFilter.Plugins,
                    iconUrl = plugin.contents.icon,
                    action = InstalledAttentionAction.OpenPlugin(plugin),
                )
            }
            plugin.state == InstalledYuyuPlugin.State.ERROR -> {
                rows += InstalledAttentionRow(
                    key = "plugin-err:${plugin.id}",
                    title = title,
                    warning = YuyuStrings.t("Error"),
                    explanation = plugin.status?.takeIf { it.isNotBlank() }
                        ?: YuyuStrings.t("Open the plugin page to inspect the problem"),
                    actionLabel = YuyuStrings.t("Review"),
                    filterKind = InstalledKindFilter.Plugins,
                    iconUrl = plugin.contents.icon,
                    action = InstalledAttentionAction.OpenPlugin(plugin),
                )
            }
            plugin.held != null -> {
                rows += InstalledAttentionRow(
                    key = "plugin-held:${plugin.id}",
                    title = title,
                    warning = YuyuStrings.t("Update needs approval"),
                    explanation = YuyuStrings.t("The new version asks for extra permissions"),
                    actionLabel = YuyuStrings.t("Review"),
                    filterKind = InstalledKindFilter.Plugins,
                    iconUrl = plugin.contents.icon,
                    action = InstalledAttentionAction.OpenPlugin(plugin),
                    waits = true,
                )
            }
        }
    }

    // 3. Workflows needing approval, changed on disk, or holding a staged pending update
    workflows.forEach { wf ->
        if (wf.approval == WorkflowApproval.PENDING || wf.approval == WorkflowApproval.CHANGED || wf.pending != null) {
            rows += InstalledAttentionRow(
                key = "wf-approval:${wf.id}",
                title = wf.name,
                warning = if (wf.approval == WorkflowApproval.CHANGED) {
                    YuyuStrings.t("Workflow changed")
                } else {
                    YuyuStrings.t("Needs approval")
                },
                explanation = YuyuStrings.t("Review steps before agents can run it"),
                actionLabel = YuyuStrings.t("Review"),
                filterKind = InstalledKindFilter.Workflows,
                action = InstalledAttentionAction.OpenWorkflow(wf),
                waits = true,
            )
        }
    }

    // 4. Terminal configs modified outside Kettu
    terminalRows.filter { it.changed > 0 }.forEach { row ->
        val name = McpTerminalApps.displayName(row.target, agentNames[row.target])
        rows += InstalledAttentionRow(
            key = "terminal-drift:${row.target}",
            title = name,
            warning = YuyuStrings.tf("%lld entries changed outside Kettu", row.changed),
            explanation = YuyuStrings.t("Review changes to keep terminal configs in sync"),
            actionLabel = YuyuStrings.t("Review"),
            filterKind = InstalledKindFilter.Mcp,
            action = InstalledAttentionAction.ResolveTerminalDrift(row),
        )
    }

    // 5. Broken active theme recovery
    if (brokenTheme != null) {
        rows += InstalledAttentionRow(
            key = "theme-broken:${brokenTheme.id}",
            title = brokenTheme.name,
            warning = YuyuStrings.t("Theme couldn't load"),
            explanation = brokenTheme.reason,
            actionLabel = YuyuStrings.t("Review"),
            filterKind = InstalledKindFilter.Themes,
            action = InstalledAttentionAction.OpenInstalledThemes,
        )
    }

    return rows
}

/** Collects real available updates across plugins, skills, community workflows, and themes. */
internal fun buildInstalledUpdates(
    plugins: List<InstalledYuyuPlugin>,
    skills: List<MarketSkill>,
    skillUpdates: List<SkillUpdateInfo>,
    communityInstalled: CommunityInstalled?,
    workflows: List<WorkflowEntry>,
    installedThemes: List<InstalledTheme> = emptyList(),
): List<InstalledUpdateCandidate> {
    val result = mutableListOf<InstalledUpdateCandidate>()
    val skillUpdateMap = skillUpdates.associateBy { it.id }

    plugins.forEach { plugin ->
        if (plugin.held == null) {
            val listingId = (plugin.source as? PluginSource.Yuyu)?.id
            val nextVer = listingId?.let { communityInstalled?.standings?.get(it)?.updateFrom(plugin.contents.version) }
            if (nextVer != null) {
                result += InstalledUpdateCandidate.PluginUpdate(plugin, nextVer)
            }
        }
    }

    skills.forEach { skill ->
        val gitUpdate = skillUpdateMap[skill.id]?.takeIf { it.hasUpdate }
        val listingId = CommunityIds.listingOf(skill.id)
        val communityVer = listingId?.let { communityInstalled?.standings?.get(it)?.updateFrom(skill.version) }
        if (gitUpdate != null || communityVer != null) {
            result += InstalledUpdateCandidate.SkillUpdate(
                skill = skill,
                info = gitUpdate,
                targetVersion = communityVer ?: gitUpdate?.latest?.take(7),
            )
        }
    }

    workflows.forEach { wf ->
        if (wf.pending != null) return@forEach
        val origin = wf.origin as? WorkflowOrigin.Community ?: return@forEach
        val communityVer = communityInstalled?.standings?.get(origin.listingId)?.updateFrom(origin.version)
        if (communityVer != null) {
            result += InstalledUpdateCandidate.CommunityWorkflowUpdate(
                workflow = wf,
                listingId = origin.listingId,
                targetVersion = communityVer,
            )
        }
    }

    installedThemes.forEach { theme ->
        val source = theme.marketplace ?: return@forEach
        val communityVer = communityInstalled?.standings?.get(source.listingId)?.updateFrom(source.version)
        if (communityVer != null) {
            result += InstalledUpdateCandidate.ThemeUpdate(
                theme = theme,
                listingId = source.listingId,
                targetVersion = communityVer,
            )
        }
    }

    return result
}

/** Collects unmanaged MCP servers and unmanaged agent skills discovered on the host. */
internal fun buildExternalImportCandidates(
    discovery: McpDiscovery?,
    skillsCatalog: MarketSkills?,
    settings: MarketSettings,
    agentNames: Map<String, String>,
): List<ExternalImportCandidate> {
    val out = mutableListOf<ExternalImportCandidate>()

    discovery?.servers?.filter { it.listedAsFound }.orEmpty().forEach { row ->
        val agents = row.sources.mapNotNull { src ->
            src.app?.let { McpTerminalApps.NAMES[it] ?: it }
                ?: src.agentId?.let { agentNames[it] ?: it }
                ?: src.project
        }.distinct()
        val summary = agents.joinToString(", ").ifBlank { row.spec.runs }
        out += ExternalImportCandidate.ExternalMcp(
            row = row,
            sourceSummary = summary,
            agentLabels = agents,
        )
    }

    val managedNames = settings.skills.map { it.name.lowercase() }.toSet()
    val managedPaths = settings.skills
        .filter { it.source == "local" }
        .mapNotNull { it.origin.takeIf { p -> p.isNotBlank() } }
        .toSet()
    val dedupedOwn = skillsCatalog?.own.orEmpty()
        .filter { own ->
            val pathMatches = own.path.isNotBlank() && own.path in managedPaths
            val nameMatches = own.name.lowercase() in managedNames
            !pathMatches && !nameMatches
        }
        .distinctBy { it.path.ifBlank { "${it.agentId}:${it.name}" } }

    dedupedOwn.forEach { own ->
        val agentLabel = agentNames[own.agentId] ?: McpTerminalApps.NAMES[own.agentId] ?: own.agentId
        val pathSummary = own.path.takeIf { it.isNotBlank() }?.let { shortenHomePath(it) } ?: agentLabel
        out += ExternalImportCandidate.ExternalSkill(
            skill = own,
            sourceSummary = pathSummary,
            agentLabels = listOf(agentLabel),
        )
    }

    return out
}

/** Summarizes the distinct agent names behind external candidates (e.g. "Claude Code and Codex"). */
internal fun formatExternalAgentsSummary(candidates: List<ExternalImportCandidate>): String {
    val distinct = candidates.flatMap { it.agentLabels }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    return when (distinct.size) {
        0 -> YuyuStrings.t("your agents")
        1 -> distinct[0]
        2 -> "${distinct[0]} ${YuyuStrings.t("and")} ${distinct[1]}"
        else -> "${distinct.take(2).joinToString(", ")} ${YuyuStrings.t("and")} +${distinct.size - 2}"
    }
}

/** Formats the concise agent availability phrase shown under installed Skills / MCP items. */
internal fun formatAgentScopeSummary(
    agents: MarketAgents,
    agentNames: Map<String, String>,
): String = when (agents) {
    MarketAgents.All -> YuyuStrings.t("All your agents")
    is MarketAgents.Some -> {
        val names = agents.ids.map { agentNames[it] ?: it }.distinct()
        when (names.size) {
            0 -> YuyuStrings.t("No agents selected")
            1 -> YuyuStrings.tf("Only %@", names[0])
            2 -> YuyuStrings.tf("Only %@ and %@", names[0], names[1])
            else -> YuyuStrings.tf("Only %@ and %lld more", names.take(2).joinToString(", "), names.size - 2)
        }
    }
}

private fun shortenHomePath(path: String): String {
    val homePrefix = Regex("""^/(Users|home)/[^/]+/""")
    val replaced = path.replace(homePrefix, "~/")
    val slashIdx = replaced.lastIndexOf('/')
    return if (slashIdx > 2) replaced.substring(0, slashIdx) else replaced
}

/** Computes counts per Installed category filter. */
internal fun computeInstalledCounts(
    plugins: List<InstalledYuyuPlugin>,
    settings: MarketSettings,
    workflows: List<WorkflowEntry>,
    installedThemes: List<InstalledTheme> = emptyList(),
): InstalledCounts = InstalledCounts(
    plugins = plugins.size,
    skills = settings.skills.size,
    mcp = settings.mcp.size,
    workflows = workflows.size,
    themes = installedThemes.size,
)

internal fun MarketSkill.installedMessage(title: String): String =
    if (on && agents is MarketAgents.All) YuyuStrings.tf("%@ is installed · all your agents can use it", title)
    else YuyuStrings.tf("%@ installed", title)

internal class SkillInstallSync {
    private var startedWith: MarketSettings? = null

    fun update(installing: Boolean, market: MarketSettings?): MarketSettings? {
        if (installing) {
            if (startedWith == null) startedWith = market
            return null
        }
        val before = startedWith ?: return null
        startedWith = null
        return market?.takeIf { it !== before }
    }
}

internal fun skillInstallError(error: Throwable): String = when (error) {
    is TimeoutCancellationException -> YuyuStrings.t("Could not install skill") + " · " + YuyuStrings.t("Try again")
    is SkillSaveFailed -> YuyuStrings.t("Could not save settings") + " · " + YuyuStrings.t("Try again")
    else -> error.message ?: YuyuStrings.t("Could not install skill")
}
