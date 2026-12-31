package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.WorkflowFolderFile
import com.anzhiyu.yuyucode.kit.client.WorkflowImport
import com.anzhiyu.yuyucode.kit.client.importWorkflowFile
import com.anzhiyu.yuyucode.kit.client.workflowFiles
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.BrokenThemeNotice
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeStoreState
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.HostFolderBrowserSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.MarketSkillInstall
import com.anzhiyu.yuyucode.kit.client.bundlePrepareLocal
import com.anzhiyu.yuyucode.kit.client.importExternalSkill
import com.anzhiyu.yuyucode.kit.client.importMcp
import com.anzhiyu.yuyucode.kit.client.inspectPlugin
import com.anzhiyu.yuyucode.kit.client.previewLocalSkill
import com.anzhiyu.yuyucode.kit.model.AgentOwnPlugins
import com.anzhiyu.yuyucode.kit.model.BuiltInSkill
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.CommunityItem
import com.anzhiyu.yuyucode.kit.model.ExternalSkillConflictStrategy
import com.anzhiyu.yuyucode.kit.model.ExternalSkillImportResult
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.LocalSkillPreview
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketSkills
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.McpImportPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalApps
import com.anzhiyu.yuyucode.kit.model.McpServerInsight
import com.anzhiyu.yuyucode.kit.model.McpStatus
import com.anzhiyu.yuyucode.kit.model.McpToolChanges
import com.anzhiyu.yuyucode.kit.model.PluginPlan
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

// ============================================================================
// Installed space: Needs attention, Updates & external discovery, category chips,
// 4 grouped cards (Plugins / Skills / MCP servers / Workflows), Built into Kettu,
// empty state, and unified Import from your agents sheet.
// ============================================================================

internal fun LazyListScope.installedSectionItems(
    locale: String,
    host: HostModel,
    hostName: String,
    isOnline: Boolean,
    agentNames: Map<String, String>,
    selectedFilter: InstalledKindFilter,
    onSelectFilter: (InstalledKindFilter) -> Unit,
    attentionRows: List<InstalledAttentionRow>,
    updates: List<InstalledUpdateCandidate>,
    updatingAll: Boolean,
    externalCandidates: List<ExternalImportCandidate>,
    installedPlugins: List<InstalledYuyuPlugin>,
    ownPlugins: AgentOwnPlugins?,
    settings: MarketSettings,
    connections: Map<String, MarketConnection>,
    mcpStatus: McpStatus?,
    mcpChecks: Map<String, McpCheck>,
    mcpInsights: Map<String, McpServerInsight>,
    mcpToolChanges: Map<String, McpToolChanges>,
    skillsCatalog: MarketSkills?,
    builtInSkills: List<BuiltInSkill>,
    communityInstalled: CommunityInstalled?,
    workflows: List<WorkflowEntry>,
    themeState: ThemeStoreState,
    reinstallingBrokenTheme: Boolean,
    starterEntries: List<DiscoverEntry>,
    installingKeys: Set<String>,
    onHandleAttention: (InstalledAttentionRow) -> Unit,
    onUpdateAll: () -> Unit,
    onOpenImportAgents: () -> Unit,
    onBrowseDiscover: () -> Unit,
    onOpenStarterItem: (DiscoverEntry) -> Unit,
    onInstallStarter: (DiscoverEntry) -> Unit,
    onTogglePlugin: (InstalledYuyuPlugin, Boolean) -> Unit,
    onOpenPluginHome: (InstalledYuyuPlugin) -> Unit,
    onOpenPluginById: (String) -> Unit,
    onToggleSkill: (MarketSkill, Boolean) -> Unit,
    onOpenSkillDetail: (MarketSkill) -> Unit,
    onToggleServer: (MarketServer, Boolean) -> Unit,
    onOpenServerDetail: (MarketServer) -> Unit,
    onToggleWorkflow: (WorkflowEntry, Boolean) -> Unit,
    onOpenWorkflowDetail: (WorkflowEntry) -> Unit,
    onOpenTheme: (InstalledTheme) -> Unit,
    onUseTheme: (String) -> Unit,
    onUpdateTheme: (InstalledTheme, String) -> Unit,
    onRemoveTheme: (InstalledTheme) -> Unit,
    onImportThemeFile: () -> Unit,
    onReinstallBrokenTheme: (BrokenThemeNotice) -> Unit,
    onOpenBuiltin: () -> Unit,
) {
    val counts = computeInstalledCounts(installedPlugins, settings, workflows, themeState.installed)

    // Empty state (matching single-column layout), unless viewing Themes where built-in Kettu always lives.
    if (counts.total == 0 && selectedFilter != InstalledKindFilter.Themes && themeState.brokenActiveTheme == null) {
        item(key = "installed_empty_chips") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val chips = listOf(
                    InstalledKindFilter.All to YuyuStrings.t("All"),
                    InstalledKindFilter.Themes to YuyuStrings.t("Themes"),
                )
                chips.forEach { (filter, label) ->
                    MarketFilterChip(
                        label = label,
                        selected = selectedFilter == filter,
                        count = if (filter == InstalledKindFilter.Themes) 1 else 0,
                        showZeroCount = true,
                        enabled = true,
                        onClick = { onSelectFilter(filter) },
                    )
                }
            }
        }
        item(key = "installed_empty_state") {
            InstalledEmptyCard(
                agentNames = agentNames,
                externalCount = externalCandidates.size,
                onImportFromAgents = onOpenImportAgents,
                onBrowseDiscover = onBrowseDiscover,
            )
        }
        if (starterEntries.isNotEmpty()) {
            item(key = "installed_starters") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("People usually start with"))
                    MarketGroupedCard {
                        starterEntries.take(3).forEachIndexed { idx, entry ->
                            if (idx > 0) MarketCardDivider()
                            MarketDiscoverRow(
                                entry = entry,
                                omitKindInMeta = false,
                                installing = entry.key in installingKeys,
                                onOpen = { onOpenStarterItem(entry) },
                                onInstallClick = { onInstallStarter(entry) },
                            )
                        }
                    }
                }
            }
        }
        val builtinCount = builtInSkills.size.takeIf { it > 0 } ?: skillsCatalog?.builtIn?.size ?: 0
        val builtinServer = mcpStatus?.servers?.firstOrNull { it.builtIn }
        if (builtinServer != null || builtinCount > 0) {
            item(key = "installed_builtin_empty") {
                BuiltIntoYuyuSection(
                    builtinServer = builtinServer,
                    builtInSkillCount = builtinCount,
                    onClick = onOpenBuiltin,
                )
            }
        }
        return
    }

    // 1. Needs attention card (one problem per item, no left accent stripe)
    if (attentionRows.isNotEmpty()) {
        item(key = "installed_needs_attention") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("Needs attention"),
                    count = attentionRows.size,
                )
                MarketGroupedCard {
                    attentionRows.forEachIndexed { idx, row ->
                        if (idx > 0) MarketCardDivider()
                        AttentionCardRow(
                            row = row,
                            onAction = { onHandleAttention(row) },
                        )
                    }
                }
            }
        }
    }

    // 2. Combined secondary card: available updates + external items found in agents
    if (updates.isNotEmpty() || externalCandidates.isNotEmpty()) {
        item(key = "installed_secondary_actions") {
            MarketGroupedCard {
                var shownFirst = false
                if (updates.isNotEmpty()) {
                    shownFirst = true
                    UpdatesSummaryRow(
                        updates = updates,
                        busy = updatingAll,
                        onUpdateAll = onUpdateAll,
                    )
                }
                if (externalCandidates.isNotEmpty()) {
                    if (shownFirst) MarketCardDivider()
                    ExternalDiscoverySummaryRow(
                        candidates = externalCandidates,
                        onReview = onOpenImportAgents,
                    )
                }
            }
        }
    }

    // 3. Category filter chips with counts
    item(key = "installed_filter_chips") {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val chips = listOf(
                InstalledKindFilter.All to YuyuStrings.t("All"),
                InstalledKindFilter.Plugins to YuyuStrings.t("Plugins"),
                InstalledKindFilter.Skills to YuyuStrings.t("Skills"),
                InstalledKindFilter.Mcp to YuyuStrings.t("MCP servers"),
                InstalledKindFilter.Workflows to YuyuStrings.t("Workflows"),
                InstalledKindFilter.Themes to YuyuStrings.t("Themes"),
            )
            chips.forEach { (filter, label) ->
                val count = counts.countFor(filter)
                MarketFilterChip(
                    label = label,
                    selected = selectedFilter == filter,
                    count = count,
                    showZeroCount = true,
                    enabled = filter == InstalledKindFilter.All ||
                        filter == InstalledKindFilter.Themes ||
                        count > 0 ||
                        selectedFilter == filter,
                    onClick = { onSelectFilter(filter) },
                )
            }
        }
    }

    // 4. Plugins group
    if ((selectedFilter == InstalledKindFilter.All || selectedFilter == InstalledKindFilter.Plugins) &&
        installedPlugins.isNotEmpty()
    ) {
        item(key = "installed_group_plugins") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("Plugins"),
                    count = installedPlugins.size,
                )
                MarketGroupedCard {
                    installedPlugins.forEachIndexed { idx, plugin ->
                        if (idx > 0) MarketCardDivider()
                        InstalledPluginCardRow(
                            plugin = plugin,
                            locale = locale,
                            onToggle = { on -> onTogglePlugin(plugin, on) },
                            onClick = { onOpenPluginHome(plugin) },
                        )
                    }
                }
            }
        }
    }

    // 5. Skills group
    if ((selectedFilter == InstalledKindFilter.All || selectedFilter == InstalledKindFilter.Skills) &&
        settings.skills.isNotEmpty()
    ) {
        item(key = "installed_group_skills") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("Skills"),
                    count = settings.skills.size,
                )
                MarketGroupedCard {
                    settings.skills.forEachIndexed { idx, skill ->
                        if (idx > 0) MarketCardDivider()
                        InstalledSkillCardRow(
                            skill = skill,
                            agentNames = agentNames,
                            communityInstalled = communityInstalled,
                            onToggle = { on -> onToggleSkill(skill, on) },
                            onClick = { onOpenSkillDetail(skill) },
                        )
                    }
                }
            }
        }
    }

    // 6. MCP servers group
    if ((selectedFilter == InstalledKindFilter.All || selectedFilter == InstalledKindFilter.Mcp) &&
        settings.mcp.isNotEmpty()
    ) {
        item(key = "installed_group_mcp") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("MCP servers"),
                    count = settings.mcp.size,
                )
                MarketGroupedCard {
                    settings.mcp.forEachIndexed { idx, server ->
                        if (idx > 0) MarketCardDivider()
                        InstalledMcpCardRow(
                            server = server,
                            connection = connections[server.id],
                            check = mcpChecks[server.id],
                            insight = mcpInsights[server.id],
                            toolChanges = mcpToolChanges[server.id],
                            onToggle = { on -> onToggleServer(server, on) },
                            onClick = { onOpenServerDetail(server) },
                        )
                    }
                }
            }
        }
    }

    // 7. Workflows group
    if ((selectedFilter == InstalledKindFilter.All || selectedFilter == InstalledKindFilter.Workflows) &&
        workflows.isNotEmpty()
    ) {
        item(key = "installed_group_workflows") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("Workflows"),
                    count = workflows.size,
                )
                MarketGroupedCard {
                    workflows.forEachIndexed { idx, wf ->
                        if (idx > 0) MarketCardDivider()
                        InstalledWorkflowCardRow(
                            workflow = wf,
                            onToggle = { on -> onToggleWorkflow(wf, on) },
                            onClick = { onOpenWorkflowDetail(wf) },
                        )
                    }
                }
            }
        }
    }

    // 7.5 Themes group (always shown in Themes filter; shown in All when custom/broken themes exist)
    if (selectedFilter == InstalledKindFilter.Themes ||
        (selectedFilter == InstalledKindFilter.All &&
            (themeState.installed.isNotEmpty() || themeState.brokenActiveTheme != null || themeState.failed.isNotEmpty()))
    ) {
        installedThemesSectionItems(
            host = host,
            hostName = hostName,
            isOnline = isOnline,
            themeState = themeState,
            communityInstalled = communityInstalled,
            compactOverview = selectedFilter != InstalledKindFilter.Themes,
            reinstallingBroken = reinstallingBrokenTheme,
            onOpenTheme = onOpenTheme,
            onUseTheme = onUseTheme,
            onUpdateTheme = onUpdateTheme,
            onRemoveTheme = onRemoveTheme,
            onOpenPlugin = onOpenPluginById,
            onImportFile = onImportThemeFile,
            onReinstallBroken = onReinstallBrokenTheme,
        )
    }

    // 8. Built into Kettu (always on, no toggle; opens dedicated built-in management page)
    val builtinCount = builtInSkills.size.takeIf { it > 0 } ?: skillsCatalog?.builtIn?.size ?: 0
    val builtinServer = mcpStatus?.servers?.firstOrNull { it.builtIn }
    if (selectedFilter == InstalledKindFilter.All && (builtinServer != null || builtinCount > 0)) {
        item(key = "installed_builtin_kettu") {
            BuiltIntoYuyuSection(
                builtinServer = builtinServer,
                builtInSkillCount = builtinCount,
                onClick = onOpenBuiltin,
            )
        }
    }

    // 9. Read-only native agent plugins (kept reachable at the bottom when present)
    val externalPlugins = ownPlugins?.plugins.orEmpty()
    if (externalPlugins.isNotEmpty() &&
        (selectedFilter == InstalledKindFilter.All || selectedFilter == InstalledKindFilter.Plugins)
    ) {
        item(key = "installed_agent_own_plugins") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketSectionHeader(
                    title = YuyuStrings.t("Agent's own plugins"),
                    count = externalPlugins.size,
                )
                MarketGroupedCard {
                    externalPlugins.forEachIndexed { idx, op ->
                        if (idx > 0) MarketCardDivider()
                        val agName = agentNames[op.agentId] ?: op.agentId
                        val sub = listOfNotNull(
                            agName,
                            op.version?.let { "v$it" },
                            YuyuStrings.t("Managed by agent"),
                        ).joinToString(" · ")
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            MarketIconTile(
                                title = op.name,
                                fallbackIcon = YuyuIcon.Puzzle,
                                size = 40.dp,
                                cornerRadius = 10.dp,
                            )
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = op.name,
                                    style = YuyuType.rowTitle,
                                    color = Palette.colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = sub,
                                    style = YuyuType.facts,
                                    color = Palette.colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun InstalledEmptyCard(
    agentNames: Map<String, String>,
    externalCount: Int,
    onImportFromAgents: () -> Unit,
    onBrowseDiscover: () -> Unit,
) {
    val colors = Palette.colors
    val agentsList = agentNames.values.distinct().take(4).joinToString(", ")
    val body = if (agentsList.isNotBlank()) {
        YuyuStrings.tf(
            "What you install here works in every agent on this computer: %@ share one copy.",
            agentsList,
        )
    } else {
        YuyuStrings.t("What you install here works in every agent on this computer.")
    }

    MarketGroupedCard {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 26.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Marketplace, size = 24.dp, tint = colors.ink2)
            }
            Text(
                text = YuyuStrings.t("Nothing installed yet"),
                style = YuyuType.navTitle.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            Text(
                text = body,
                style = YuyuType.facts,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(4.dp))
            if (externalCount > 0) {
                MarketPillButton(
                    text = YuyuStrings.tf("Import %lld from your agents", externalCount),
                    variant = MarketPillButtonVariant.Primary,
                    onClick = onImportFromAgents,
                    modifier = Modifier.fillMaxWidth(),
                )
                MarketPillButton(
                    text = YuyuStrings.t("Browse Discover"),
                    variant = MarketPillButtonVariant.Tonal,
                    onClick = onBrowseDiscover,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                MarketPillButton(
                    text = YuyuStrings.t("Browse Discover"),
                    variant = MarketPillButtonVariant.Primary,
                    onClick = onBrowseDiscover,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun AttentionCardRow(
    row: InstalledAttentionRow,
    onAction: () -> Unit,
) {
    val colors = Palette.colors
    val icon = when (row.filterKind) {
        InstalledKindFilter.Plugins -> YuyuIcon.Puzzle
        InstalledKindFilter.Skills -> YuyuIcon.Sparkles
        InstalledKindFilter.Mcp -> YuyuIcon.Mcp
        InstalledKindFilter.Workflows -> YuyuIcon.Workflow
        InstalledKindFilter.Themes -> YuyuIcon.Appearance
        InstalledKindFilter.All -> YuyuIcon.Marketplace
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onAction)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarketIconTile(
            title = row.title,
            iconUrl = row.iconUrl,
            siteUrl = row.siteUrl,
            fallbackIcon = icon,
            size = 44.dp,
            cornerRadius = 11.dp,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                text = row.title,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            MarketWarningInline(text = row.warning, waits = row.waits)
            Text(
                text = row.explanation,
                style = YuyuType.facts.copy(fontSize = 13.sp, lineHeight = 18.sp),
                color = colors.ink2,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        MarketTonalSmallButton(
            text = row.actionLabel,
            onClick = onAction,
        )
    }
}

@Composable
private fun UpdatesSummaryRow(
    updates: List<InstalledUpdateCandidate>,
    busy: Boolean,
    onUpdateAll: () -> Unit,
) {
    val colors = Palette.colors
    val title = YuyuStrings.tf("%lld updates", updates.size)
    val names = updates.map { it.name }.take(4).joinToString(", ")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(colors.primaryBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Download, size = 17.dp, tint = colors.primaryInk)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = names,
                style = YuyuType.facts.copy(fontSize = 13.sp),
                color = colors.ink3,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        MarketTonalSmallButton(
            text = YuyuStrings.t("Update all"),
            loading = busy,
            enabled = !busy,
            onClick = onUpdateAll,
        )
    }
}

@Composable
private fun ExternalDiscoverySummaryRow(
    candidates: List<ExternalImportCandidate>,
    onReview: () -> Unit,
) {
    val colors = Palette.colors
    val agentSummary = formatExternalAgentsSummary(candidates)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onReview)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Search, size = 17.dp, tint = colors.iconInk)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = YuyuStrings.tf("%lld more in %@", candidates.size, agentSummary),
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = YuyuStrings.t("They set these up themselves, so your other agents can't use them yet."),
                style = YuyuType.facts.copy(fontSize = 13.sp, lineHeight = 18.sp),
                color = colors.ink3,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        MarketTonalSmallButton(
            text = YuyuStrings.t("Review"),
            onClick = onReview,
        )
    }
}

@Composable
private fun InstalledPluginCardRow(
    plugin: InstalledYuyuPlugin,
    locale: String,
    onToggle: (Boolean) -> Unit,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val title = plugin.contents.shownTitle(locale)
    val broken = plugin.state == InstalledYuyuPlugin.State.NEEDS_SETUP || plugin.state == InstalledYuyuPlugin.State.ERROR
    val needsWarning = broken || plugin.held != null
    val warningText = when {
        plugin.state == InstalledYuyuPlugin.State.NEEDS_SETUP -> YuyuStrings.t("Needs setup")
        plugin.state == InstalledYuyuPlugin.State.ERROR -> plugin.status?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Error")
        plugin.held != null -> YuyuStrings.t("Update needs approval")
        else -> null
    }
    val subText = if (!plugin.enabled) {
        YuyuStrings.t("Off")
    } else {
        buildList {
            plugin.status?.takeIf { it.isNotBlank() }?.let { add(it) }
            val surfaceParts = buildList {
                if (plugin.contents.views.any { it.pane == true }) add(YuyuStrings.t("panel"))
                if (plugin.contents.mentions.isNotEmpty()) add(YuyuStrings.t("@mentions"))
                val channels = plugin.declaredBotChannels.size
                if (channels > 0) add(YuyuStrings.tf("%lld bot channels", channels))
            }
            if (surfaceParts.isNotEmpty()) add(surfaceParts.joinToString(" and "))
            if (isEmpty()) {
                plugin.contents.version?.let { add("v$it") } ?: add(pluginStateLabel(plugin.state))
            }
        }.joinToString(" · ")
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarketIconTile(
            title = title,
            iconUrl = plugin.contents.icon,
            fallbackIcon = YuyuIcon.Puzzle,
            useInitialFallback = true,
            size = 44.dp,
            cornerRadius = 11.dp,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (needsWarning && warningText != null) {
                MarketWarningInline(text = warningText, waits = !broken)
            } else {
                Text(
                    text = subText,
                    style = YuyuType.facts.copy(fontSize = 13.sp, lineHeight = 18.sp),
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        YuyuSwitch(
            checked = plugin.enabled,
            onCheckedChange = onToggle,
            label = title,
        )
    }
}

@Composable
private fun InstalledSkillCardRow(
    skill: MarketSkill,
    agentNames: Map<String, String>,
    communityInstalled: CommunityInstalled?,
    onToggle: (Boolean) -> Unit,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val listingId = CommunityIds.listingOf(skill.id)
    val updateVer = listingId?.let { communityInstalled?.standings?.get(it)?.updateFrom(skill.version) }
    val subtitle = when {
        !skill.on -> YuyuStrings.t("Off")
        skill.source == "local" -> {
            val slug = skill.id.removePrefix("local:").ifBlank { skill.name }
            YuyuStrings.tf("Local folder · %@", slug)
        }
        updateVer != null -> "${formatAgentScopeSummary(skill.agents, agentNames)} · ${YuyuStrings.tf("Update v%@", updateVer)}"
        else -> formatAgentScopeSummary(skill.agents, agentNames)
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarketIconTile(
            title = skill.name,
            fallbackIcon = YuyuIcon.Sparkles,
            size = 44.dp,
            cornerRadius = 11.dp,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = skill.name,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = YuyuType.facts.copy(fontSize = 13.sp),
                color = if (updateVer != null && skill.on) colors.primaryInk else colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuSwitch(
            checked = skill.on,
            onCheckedChange = onToggle,
            label = skill.name,
        )
    }
}

@Composable
private fun InstalledMcpCardRow(
    server: MarketServer,
    connection: MarketConnection?,
    check: McpCheck?,
    insight: McpServerInsight?,
    toolChanges: McpToolChanges?,
    onToggle: (Boolean) -> Unit,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val title = server.title.ifBlank { server.name }
    val needsSignIn = server.on && server.spec.oauthFlow != null && connection !is MarketConnection.Connected
    val changeCount = toolChanges?.count ?: 0
    val shownCheck = McpCheck.shown(check = check, oauth = server.spec.oauthFlow != null, connection = connection)
    val warningText = when {
        server.on && shownCheck is McpCheck.KeysHeld -> YuyuStrings.t("Keys not confirmed")
        needsSignIn -> if (connection is MarketConnection.NeedsReconnect) {
            YuyuStrings.t("Sign-in expired")
        } else {
            YuyuStrings.t("Needs sign-in")
        }
        changeCount > 0 -> YuyuStrings.tf("%lld tools changed", changeCount)
        else -> null
    }
    val subText = when {
        !server.on -> YuyuStrings.t("Off")
        insight?.tools != null -> YuyuStrings.tf("Ready · %lld tools", insight.tools!!.size)
        shownCheck is McpCheck.Connected -> YuyuStrings.tf("Ready · %lld tools", shownCheck.tools)
        shownCheck != null -> mcpCheckSummary(shownCheck, server.on)
        else -> YuyuStrings.t("Ready")
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarketIconTile(
            title = title,
            siteUrl = server.spec.url,
            fallbackIcon = YuyuIcon.Mcp,
            size = 44.dp,
            cornerRadius = 11.dp,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (warningText != null) {
                MarketWarningInline(text = warningText, waits = !needsSignIn && shownCheck !is McpCheck.KeysHeld)
            } else {
                Text(
                    text = subText,
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        YuyuSwitch(
            checked = server.on,
            onCheckedChange = onToggle,
            label = title,
        )
    }
}

@Composable
private fun InstalledWorkflowCardRow(
    workflow: WorkflowEntry,
    onToggle: (Boolean) -> Unit,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val needsApproval = workflow.approval == WorkflowApproval.PENDING || workflow.approval == WorkflowApproval.CHANGED
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarketIconTile(
            title = workflow.name,
            fallbackIcon = YuyuIcon.Workflow,
            size = 44.dp,
            cornerRadius = 11.dp,
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = workflow.name,
                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (needsApproval && workflow.enabled) {
                MarketWarningInline(
                    text = if (workflow.approval == WorkflowApproval.CHANGED) {
                        YuyuStrings.t("Workflow changed")
                    } else {
                        YuyuStrings.t("Needs approval")
                    },
                    waits = true,
                )
            } else {
                Text(
                    text = if (workflow.enabled) {
                        YuyuStrings.t("In the Workflow menu")
                    } else {
                        YuyuStrings.t("Off")
                    },
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        YuyuSwitch(
            checked = workflow.enabled,
            onCheckedChange = onToggle,
            label = workflow.name,
        )
    }
}

@Composable
private fun BuiltIntoYuyuSection(
    builtinServer: McpStatus.Server?,
    builtInSkillCount: Int,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val subtitle = buildList {
        val toolCount = builtinServer?.tools?.size ?: 0
        if (toolCount > 0) add(YuyuStrings.tf("%lld tools", toolCount))
        if (builtInSkillCount > 0) add(YuyuStrings.tf("%lld skills", builtInSkillCount))
        if (builtinServer?.error != null) add(YuyuStrings.t("Needs retry"))
        else add(YuyuStrings.t("always on for every agent"))
    }.joinToString(" · ")

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        MarketSectionHeader(title = YuyuStrings.t("Built into Kettu"))
        MarketGroupedCard {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onClick)
                    .padding(horizontal = 14.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                MarketYuyuTile(size = 44.dp)
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = YuyuBrand.shownName(YuyuStrings.isChinese()),
                        style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                    )
                    if (builtinServer?.error != null) {
                        SelectionContainer {
                            MarketWarningInline(text = builtinServer.error!!)
                        }
                    } else {
                        Text(
                            text = subtitle,
                            style = YuyuType.facts.copy(fontSize = 13.sp, lineHeight = 18.sp),
                            color = colors.ink3,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.ink3)
            }
        }
    }
}

// ============================================================================
// Unified Import from your agents sheet (MCP servers + external agent Skills)
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ImportFromAgentsSheet(
    app: AppModel,
    host: HostModel,
    candidates: List<ExternalImportCandidate>,
    keptNames: List<String> = emptyList(),
    agentNames: Map<String, String> = emptyMap(),
    onImported: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var importState by remember {
        mutableStateOf(ExternalAgentImportState.initial(candidates, keptNames))
    }
    LaunchedEffect(candidates, keptNames) {
        importState = importState.reconcile(candidates, keptNames)
    }
    val effectiveState = remember(importState, candidates, keptNames) {
        importState.reconcile(candidates, keptNames)
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var conflictStep by remember { mutableStateOf<ExternalSkillBatchStep.NeedsDecision?>(null) }

    val mcpSelection = remember(effectiveState, candidates, keptNames) {
        effectiveState.mcpSelection(candidates, keptNames)
    }
    val selectedSkills = remember(effectiveState, candidates) {
        effectiveState.selectedSkills(candidates)
    }
    val selectedCount = remember(effectiveState, candidates, keptNames) {
        effectiveState.selectedCount(candidates, keptNames)
    }
    val canImport = remember(effectiveState, candidates, keptNames) {
        effectiveState.canImport(candidates, keptNames)
    }
    val duplicateRowIds = remember(effectiveState, candidates, keptNames) {
        effectiveState.duplicateCheckedRowIds(candidates, keptNames)
    }
    val duplicateOriginalIds = remember(effectiveState, candidates) {
        effectiveState.duplicateOriginalNameRowIds(candidates)
    }
    val allMcpPicks = remember(effectiveState, candidates, keptNames) {
        candidates.filterIsInstance<ExternalImportCandidate.ExternalMcp>()
            .map { effectiveState.pickFor(it.row, keptNames) }
    }

    fun finishSkillStep(step: ExternalSkillBatchStep) {
        when (step) {
            is ExternalSkillBatchStep.NeedsDecision -> {
                conflictStep = step
            }
            is ExternalSkillBatchStep.Done -> {
                if (step.importedCount > 0) {
                    app.showToast(YuyuStrings.tf("Imported %lld items", step.importedCount))
                }
                onDismiss()
            }
        }
    }

    fun handleSkillConflict(action: ExternalSkillConflictAction) {
        val current = conflictStep ?: return
        conflictStep = null
        busy = true
        error = null
        scope.launch {
            var importedThisTurn = 0
            try {
                val resolution = resolveExternalSkillConflict(
                    action = action,
                    candidate = current.candidate,
                    remaining = current.remaining,
                    importedCountSoFar = current.importedCount,
                    onSkillImported = { cand ->
                        importedThisTurn++
                        importState = importState.markSkillImported(cand.key)
                    },
                    onSkillSkipped = { cand ->
                        importState = importState.toggleSkill(cand.key, false)
                    },
                    importSkill = { path, strategy, newName ->
                        host.client.importExternalSkill(path = path, conflict = strategy, newName = newName)
                    },
                )
                if (importedThisTurn > 0) onImported()
                finishSkillStep(resolution.nextStep)
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                error = err.message ?: YuyuStrings.t("Could not import items")
                if (importedThisTurn > 0) onImported()
            } finally {
                busy = false
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = YuyuStrings.t("Import from your agents"),
                onClose = { if (!busy) onDismiss() },
            )
            Text(
                text = YuyuStrings.t("Kettu keeps one copy of each and gives it to every agent. Your agents' own settings stay as they are."),
                style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                color = colors.ink2,
            )

            if (!error.isNullOrBlank()) {
                MarketBanner(text = error!!, tone = "danger")
            }

            if (candidates.isEmpty()) {
                MarketGroupedCard {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(20.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = YuyuStrings.t("Nothing else found in your agents right now."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                ) {
                    MarketGroupedCard {
                        candidates.forEachIndexed { idx, candidate ->
                            if (idx > 0) MarketCardDivider()
                            val checked = when (candidate) {
                                is ExternalImportCandidate.ExternalMcp ->
                                    effectiveState.pickFor(candidate.row, keptNames).checked
                                is ExternalImportCandidate.ExternalSkill ->
                                    effectiveState.skillChecked[candidate.key] == true
                            }
                            val toggleCandidate: (Boolean) -> Unit = { next ->
                                if (!busy) {
                                    importState = when (candidate) {
                                        is ExternalImportCandidate.ExternalMcp ->
                                            effectiveState.toggleMcp(candidate.row, next, keptNames)
                                        is ExternalImportCandidate.ExternalSkill ->
                                            effectiveState.toggleSkill(candidate.key, next)
                                    }
                                }
                            }
                            Column(modifier = Modifier.fillMaxWidth()) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !busy) { toggleCandidate(!checked) }
                                        .padding(horizontal = 12.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Checkbox(
                                        checked = checked,
                                        onCheckedChange = toggleCandidate,
                                        colors = CheckboxDefaults.colors(
                                            checkedColor = colors.control,
                                            uncheckedColor = colors.ink3,
                                        ),
                                    )
                                    MarketIconTile(
                                        title = candidate.name,
                                        siteUrl = (candidate as? ExternalImportCandidate.ExternalMcp)?.row?.spec?.url,
                                        fallbackIcon = when (candidate) {
                                            is ExternalImportCandidate.ExternalMcp -> YuyuIcon.Mcp
                                            is ExternalImportCandidate.ExternalSkill -> YuyuIcon.Sparkles
                                        },
                                        size = 38.dp,
                                        cornerRadius = 9.dp,
                                    )
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = candidate.name,
                                            style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val kindText = when (candidate) {
                                            is ExternalImportCandidate.ExternalMcp -> YuyuStrings.t("MCP server")
                                            is ExternalImportCandidate.ExternalSkill -> YuyuStrings.t("Skill")
                                        }
                                        Text(
                                            text = YuyuStrings.tf("%@ · in %@", kindText, candidate.sourceSummary),
                                            style = YuyuType.facts.copy(fontSize = 12.5.sp),
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }

                                if (candidate is ExternalImportCandidate.ExternalMcp) {
                                    val row = candidate.row
                                    val pick = effectiveState.pickFor(row, keptNames)
                                    val duplicateInBatch = row.id in duplicateRowIds
                                    val showSources = row.differentKeys.isNotEmpty()
                                    val showNameField = effectiveState.showsNameField(
                                        row = row,
                                        candidates = candidates,
                                        keptNames = keptNames,
                                        duplicateCheckedIds = duplicateRowIds,
                                        duplicateOriginalIds = duplicateOriginalIds,
                                    )
                                    val showExistingNote = row.existing.isNotEmpty()
                                    if (showExistingNote || showSources || showNameField) {
                                        Column(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(start = 54.dp, end = 12.dp, bottom = 12.dp),
                                            verticalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            if (showExistingNote) {
                                                Text(
                                                    text = YuyuStrings.t("Already in Kettu"),
                                                    style = YuyuType.tag,
                                                    color = colors.ink3,
                                                )
                                            }
                                            if (showSources) {
                                                val missingSource = checked && pick.sourceId == null
                                                Text(
                                                    text = YuyuStrings.tf(
                                                        "Different values for %@ — pick which file to import:",
                                                        row.differentKeys.joinToString(", "),
                                                    ),
                                                    style = YuyuType.tag,
                                                    color = if (missingSource) colors.dangerStrong else colors.warning,
                                                )
                                                Row(
                                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    row.sources.forEach { src ->
                                                        val disabled = McpImportPlan.blocked(src, pick, allMcpPicks)
                                                        val label = src.app?.let { McpTerminalApps.NAMES[it] ?: it }
                                                            ?: src.agentId?.let { agentNames[it] ?: it }
                                                            ?: src.name
                                                        MarketFilterChip(
                                                            label = label,
                                                            selected = pick.sourceId == src.id,
                                                            enabled = !disabled && !busy,
                                                            onClick = {
                                                                if (!disabled && !busy) {
                                                                    importState = effectiveState.selectMcpSource(row, src.id, keptNames)
                                                                }
                                                            },
                                                        )
                                                    }
                                                }
                                            }
                                            if (showNameField) {
                                                val trimmed = pick.name.trim()
                                                val emptyName = checked && trimmed.isEmpty()
                                                val reservedName = McpImportPlan.isReservedName(trimmed)
                                                val nameInUse = trimmed.isNotEmpty() && keptNames.any { it.equals(trimmed, ignoreCase = true) }
                                                val invalidName = trimmed.isNotEmpty() && !McpImportPlan.validName(trimmed)
                                                Text(
                                                    text = when {
                                                        emptyName -> YuyuStrings.t("The name is empty.")
                                                        reservedName -> YuyuStrings.t("This name is reserved for the app. Choose another.")
                                                        nameInUse -> YuyuStrings.t("Name already in use — choose a unique name")
                                                        duplicateInBatch -> YuyuStrings.t("This name is already used above.")
                                                        invalidName -> YuyuStrings.t("This name is already used or needs to be changed.")
                                                        else -> YuyuStrings.t("Server name")
                                                    },
                                                    style = YuyuType.tag,
                                                    color = if (emptyName || reservedName || nameInUse || duplicateInBatch || invalidName) {
                                                        colors.dangerStrong
                                                    } else {
                                                        colors.ink2
                                                    },
                                                )
                                                MarketTextField(
                                                    value = pick.name,
                                                    onValueChange = { nextName ->
                                                        if (!busy) {
                                                            importState = effectiveState.editMcpName(row, nextName, keptNames)
                                                        }
                                                    },
                                                    placeholder = "server-name",
                                                    mono = true,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("%lld selected", selectedCount),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier.weight(1f),
                )
                TextButton(enabled = !busy, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
                MarketPillButton(
                    text = if (selectedCount == 0) {
                        YuyuStrings.t("Import")
                    } else {
                        YuyuStrings.tf("Import %lld", selectedCount)
                    },
                    variant = MarketPillButtonVariant.Primary,
                    loading = busy,
                    enabled = !busy && canImport,
                    onClick = {
                        if (busy || !canImport) return@MarketPillButton
                        busy = true
                        error = null
                        scope.launch {
                            try {
                                val result = runExternalAgentImportPass(
                                    mcpSelection = mcpSelection,
                                    skills = selectedSkills,
                                    onMcpImported = { ids ->
                                        importState = importState.markMcpImported(ids)
                                    },
                                    onSkillImported = { cand ->
                                        importState = importState.markSkillImported(cand.key)
                                    },
                                    onImportedAny = onImported,
                                    importMcp = { choices -> host.client.importMcp(choices) },
                                    importSkill = { path, strategy, newName ->
                                        host.client.importExternalSkill(path = path, conflict = strategy, newName = newName)
                                    },
                                )
                                if (result.error != null) {
                                    error = result.error.message ?: YuyuStrings.t("Could not import items")
                                } else if (result.step != null) {
                                    finishSkillStep(result.step)
                                }
                            } finally {
                                busy = false
                            }
                        }
                    },
                )
            }
        }
    }

    val conflict = conflictStep
    if (conflict != null) {
        val info = conflict.conflict
        AlertDialog(
            onDismissRequest = { if (!busy) conflictStep = null },
            title = { Text(YuyuStrings.tf("Skill name in use: %@", info.existing.name)) },
            text = {
                Text(YuyuStrings.tf("Already installed on this computer: %@.", info.existing.name))
            },
            confirmButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(
                        enabled = !busy,
                        onClick = { handleSkillConflict(ExternalSkillConflictAction.KeepBoth) },
                    ) {
                        Text(YuyuStrings.t("Keep both"))
                    }
                    TextButton(
                        enabled = !busy,
                        onClick = { handleSkillConflict(ExternalSkillConflictAction.Replace) },
                    ) {
                        Text(YuyuStrings.t("Replace"), color = colors.dangerStrong)
                    }
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !busy,
                    onClick = { handleSkillConflict(ExternalSkillConflictAction.Skip) },
                ) {
                    Text(YuyuStrings.t("Skip"))
                }
            },
        )
    }
}

// ============================================================================
// AddFromFolderSheet: Add a skill, plugin, workflow, or .mcpb bundle from a
// path on the paired computer (uses HostFolderBrowserSheet + previewLocalSkill
// / inspectPlugin(Local) / bundlePrepareLocal).
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddFromFolderSheet(
    host: HostModel,
    hostName: String,
    onSkillAdded: (MarketSettings, MarketSkill) -> Unit,
    onPluginPlanReady: (PluginPlan) -> Unit,
    onBundlePlanReady: (CommunityItem, BundlePlan) -> Unit,
    onWorkflowAdded: (WorkflowEntry) -> Unit,
    onOpenWorkflowManual: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val hostUi by host.state.collectAsState()
    val routes = hostUi.marketRoutes
    val skillInstall = remember(host, routes) { MarketSkillInstall(host.client) }
    var kind by remember { mutableStateOf("skill") }
    var pathDraft by remember { mutableStateOf("") }
    var skillPreview by remember { mutableStateOf<LocalSkillPreview?>(null) }
    var workflowPath by remember { mutableStateOf("") }
    var workflowFiles by remember { mutableStateOf(emptyList<WorkflowFolderFile>()) }
    var selectedFile by remember { mutableStateOf<WorkflowFolderFile?>(null) }
    var showFolderBrowser by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun chooseWorkflowPath(path: String) {
        workflowPath = path
        workflowFiles = emptyList()
        selectedFile = null
        error = null
    }
    fun inspectWorkflow(path: String) {
        if (busy || path.isBlank()) return
        chooseWorkflowPath(path)
        busy = true
        scope.launch {
            try {
                runCatchingActive { host.client.workflowFiles(path.trim(), hostUi.platform) }
                    .onSuccess { files ->
                        workflowFiles = files
                        selectedFile = files.firstOrNull()
                        if (files.isEmpty()) error = YuyuStrings.t("No matching files")
                    }
                    .onFailure { error = it.message ?: YuyuStrings.t("Could not read folder") }
            } finally {
                busy = false
            }
        }
    }

    ModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() }, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = YuyuStrings.tf("From a folder on %@", hostName),
                onClose = { if (!busy) onDismiss() },
            )
            Text(
                text = YuyuStrings.t("Choose a skill folder, a Kettu plugin folder, a .mcpb bundle file, or add a workflow."),
                style = YuyuType.facts,
                color = colors.ink2,
            )

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf(
                    "skill" to YuyuStrings.t("Skill"),
                    "plugin" to YuyuStrings.t("Plugin"),
                    "bundle" to ".mcpb",
                    "workflow" to YuyuStrings.t("Workflow"),
                ).forEach { (id, label) ->
                    MarketFilterChip(
                        label = label,
                        selected = kind == id,
                        enabled = !busy,
                        onClick = {
                            kind = id
                            error = null
                            skillPreview = null
                        },
                    )
                }
            }

            if (kind == "workflow") {
                MarketTextField(
                    value = workflowPath,
                    onValueChange = ::chooseWorkflowPath,
                    placeholder = "/path/to/workflow.yaml",
                    mono = true,
                    enabled = !busy,
                )
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MarketTonalSmallButton(
                        text = YuyuStrings.t("Browse folder"),
                        enabled = !busy,
                        onClick = { showFolderBrowser = true },
                    )
                    MarketTonalSmallButton(
                        text = YuyuStrings.t("Choose a workflow"),
                        enabled = !busy && workflowPath.isNotBlank(),
                        loading = busy && selectedFile == null,
                        onClick = { inspectWorkflow(workflowPath) },
                    )
                }
                if (workflowFiles.isNotEmpty()) {
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        for (file in workflowFiles) {
                            MarketFilterChip(
                                label = file.name,
                                selected = file == selectedFile,
                                enabled = !busy,
                                onClick = {
                                    selectedFile = file
                                    error = null
                                },
                            )
                        }
                    }
                }
                error?.let { MarketBanner(text = it) }
                selectedFile?.let { file ->
                    MarketPillButton(
                        text = YuyuStrings.t("Add workflow"),
                        modifier = Modifier.fillMaxWidth(),
                        loading = busy,
                        enabled = !busy,
                        onClick = {
                            if (busy) return@MarketPillButton
                            busy = true
                            error = null
                            scope.launch {
                                try {
                                    val result = runCatchingActive {
                                        host.client.importWorkflowFile(file) { host.state.value.marketRoutes === routes }
                                    }
                                    if (host.state.value.marketRoutes !== routes) return@launch
                                    result.onSuccess { imported ->
                                        when (imported) {
                                            is WorkflowImport.Added -> onWorkflowAdded(imported.entry)
                                            WorkflowImport.TooLarge -> error = YuyuStrings.t("File is too large")
                                            WorkflowImport.Unreadable -> error = YuyuStrings.t("Couldn't read file")
                                            WorkflowImport.Changed -> Unit
                                        }
                                    }.onFailure { error = it.message ?: YuyuStrings.t("Action failed") }
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    )
                }
                MarketGroupedCard {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Add a workflow from a URL or paste YAML directly."),
                            style = YuyuType.facts,
                            color = colors.ink2,
                        )
                        MarketPillButton(
                            text = YuyuStrings.t("Continue"),
                            enabled = !busy,
                            variant = MarketPillButtonVariant.Primary,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                onDismiss()
                                onOpenWorkflowManual()
                            },
                        )
                    }
                }
            } else {
                MarketTextField(
                    value = pathDraft,
                    onValueChange = {
                        pathDraft = it
                        skillPreview = null
                        error = null
                    },
                    placeholder = when (kind) {
                        "bundle" -> "/path/to/server.mcpb"
                        "plugin" -> "/path/to/my-plugin"
                        else -> "/path/to/my-skill"
                    },
                    mono = true,
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    MarketTonalSmallButton(
                        text = YuyuStrings.t("Browse folder"),
                        enabled = !busy,
                        onClick = { showFolderBrowser = true },
                    )
                    if (kind == "skill" && pathDraft.isNotBlank()) {
                        MarketTonalSmallButton(
                            text = YuyuStrings.t("Preview"),
                            enabled = !busy,
                            onClick = {
                                busy = true
                                error = null
                                scope.launch {
                                    runCatching {
                                        skillPreview = host.client.previewLocalSkill(pathDraft.trim())
                                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not read folder") }
                                    busy = false
                                }
                            },
                        )
                    }
                }

                skillPreview?.let { preview ->
                    MarketGroupedCard {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = preview.name.ifBlank { pathDraft.substringAfterLast('/') },
                                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                            )
                            if (preview.description.isNotBlank()) {
                                Text(text = preview.description, style = YuyuType.facts, color = colors.ink2)
                            }
                            if (preview.conflict != null) {
                                MarketWarningInline(
                                    text = YuyuStrings.tf("A skill named %@ already exists", preview.conflict!!.name),
                                )
                            }
                        }
                    }
                }

                if (!error.isNullOrBlank()) {
                    MarketBanner(text = error!!, tone = "danger")
                }

                MarketPillButton(
                    text = when (kind) {
                        "plugin" -> YuyuStrings.t("Inspect plugin")
                        "bundle" -> YuyuStrings.t("Prepare bundle")
                        else -> YuyuStrings.t("Add skill")
                    },
                    variant = MarketPillButtonVariant.Primary,
                    loading = busy,
                    enabled = !busy && pathDraft.trim().isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        if (busy) return@MarketPillButton
                        val trimmed = pathDraft.trim()
                        busy = true
                        error = null
                        scope.launch {
                            runCatching {
                                when (kind) {
                                    "plugin" -> {
                                        val plan = host.client.inspectPlugin(PluginSource.Local(trimmed))
                                        onDismiss()
                                        onPluginPlanReady(plan)
                                    }
                                    "bundle" -> {
                                        val plan = host.client.bundlePrepareLocal(trimmed)
                                        val item = CommunityItem(
                                            id = "local-bundle",
                                            handle = "",
                                            slug = "local-bundle",
                                            name = plan.name.ifBlank { trimmed.substringAfterLast('/') },
                                            kind = "mcp-server",
                                        )
                                        onDismiss()
                                        onBundlePlanReady(item, plan)
                                    }
                                    else -> {
                                        val (updated, saved) = skillInstall.install(SkillSource.Local(trimmed)) {
                                            host.state.value.marketRoutes === routes
                                        }
                                        onSkillAdded(updated, saved)
                                        onDismiss()
                                    }
                                }
                            }.onFailure { err ->
                                if (host.state.value.marketRoutes === routes) {
                                    error = if (kind == "skill") skillInstallError(err) else err.message ?: YuyuStrings.t("Could not open path")
                                }
                            }
                            busy = false
                        }
                    },
                )
            }
        }
    }

    if (showFolderBrowser) {
        HostFolderBrowserSheet(
            host = host,
            actionLabel = YuyuStrings.t("Choose"),
            verbLabel = YuyuStrings.t("Chooses"),
            onDismiss = { showFolderBrowser = false },
            onChoose = { picked ->
                showFolderBrowser = false
                if (kind == "workflow") {
                    inspectWorkflow(picked)
                } else {
                    pathDraft = picked
                    if (kind == "skill") {
                        runCatching { skillPreview = host.client.previewLocalSkill(picked) }
                    }
                }
            },
        )
    }
}
