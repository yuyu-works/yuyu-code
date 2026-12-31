package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestText

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.MarketServerInstall
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.hosts.formatMemoryLayersList
import com.anzhiyu.yuyucode.android.ui.requests.CompactDiffPreview
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import com.anzhiyu.yuyucode.android.ui.requests.RequestFoldsScope
import com.anzhiyu.yuyucode.kit.client.addCommunityWorkflow
import com.anzhiyu.yuyucode.kit.client.addMcp
import com.anzhiyu.yuyucode.kit.client.addSkill
import com.anzhiyu.yuyucode.kit.client.MarketSkillInstall
import com.anzhiyu.yuyucode.kit.client.addWorkflow
import com.anzhiyu.yuyucode.kit.client.bundleCommit
import com.anzhiyu.yuyucode.kit.client.bundlePrepare
import com.anzhiyu.yuyucode.kit.client.communityListing
import com.anzhiyu.yuyucode.kit.client.communityWorkflow
import com.anzhiyu.yuyucode.kit.client.detectSignIn
import com.anzhiyu.yuyucode.kit.client.editMarketServers
import com.anzhiyu.yuyucode.kit.client.importMcp
import com.anzhiyu.yuyucode.kit.client.inspectPlugin
import com.anzhiyu.yuyucode.kit.client.installPlugin
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.mcpTerminalBackups
import com.anzhiyu.yuyucode.kit.client.mcpTerminalDrift
import com.anzhiyu.yuyucode.kit.client.mcpTerminalOff
import com.anzhiyu.yuyucode.kit.client.mcpTerminalOffPlan
import com.anzhiyu.yuyucode.kit.client.mcpTerminalOn
import com.anzhiyu.yuyucode.kit.client.mcpTerminalPlan
import com.anzhiyu.yuyucode.kit.client.mcpTerminalResolve
import com.anzhiyu.yuyucode.kit.client.mcpTerminalRestore
import com.anzhiyu.yuyucode.kit.client.previewMcp
import com.anzhiyu.yuyucode.kit.client.reportCommunity
import com.anzhiyu.yuyucode.kit.client.setMarketKeys
import com.anzhiyu.yuyucode.kit.client.editMarketSkills
import com.anzhiyu.yuyucode.kit.model.BundleInput
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.model.CatalogServer
import com.anzhiyu.yuyucode.kit.model.CatalogSkill
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.CommunityItem
import com.anzhiyu.yuyucode.kit.model.CommunityListing
import com.anzhiyu.yuyucode.kit.model.CommunityWorkflow
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketShownText
import com.anzhiyu.yuyucode.kit.model.McpDiscoveryRow
import com.anzhiyu.yuyucode.kit.model.McpImportPick
import com.anzhiyu.yuyucode.kit.model.McpImportPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalApps
import com.anzhiyu.yuyucode.kit.model.McpTerminalBackup
import com.anzhiyu.yuyucode.kit.model.McpTerminalDrift
import com.anzhiyu.yuyucode.kit.model.McpTerminalOffPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalRow
import com.anzhiyu.yuyucode.kit.model.PluginAllowance
import com.anzhiyu.yuyucode.kit.model.areDecided
import com.anzhiyu.yuyucode.kit.model.commandLine
import com.anzhiyu.yuyucode.kit.model.firstChoices
import com.anzhiyu.yuyucode.kit.model.PluginPermission
import com.anzhiyu.yuyucode.kit.model.PluginPlan
import com.anzhiyu.yuyucode.kit.model.PluginRisk
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.PluginTag
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import java.util.Locale

// ============================================================================
// 条目详情（含社区 Workflow 装前预览与举报）、.mcpb 表单、插件审批、导入与终端接管弹窗
// ============================================================================

/** 详情 BottomSheet 承载的条目联合模型。 */
internal sealed interface MarketDetailTarget {
    data class Server(val server: CatalogServer) : MarketDetailTarget
    data class Skill(val skill: CatalogSkill) : MarketDetailTarget
    data class Community(val item: CommunityItem) : MarketDetailTarget
}

/** 终端接管操作弹窗模式。 */
internal sealed interface TerminalSheetAction {
    data class TurnOn(val row: McpTerminalRow) : TerminalSheetAction
    data class TurnOff(val row: McpTerminalRow) : TerminalSheetAction
    data class ResolveDrift(val row: McpTerminalRow) : TerminalSheetAction
    data class Backups(val row: McpTerminalRow) : TerminalSheetAction
}

/** What the switch of a terminal asks for: the sheet with the plan, in both directions. */
internal fun terminalSwitchAction(row: McpTerminalRow, on: Boolean): TerminalSheetAction =
    if (on) TerminalSheetAction.TurnOn(row) else TerminalSheetAction.TurnOff(row)

/** 市场条目详情 BottomSheet（接通 communityListing / communityWorkflow / reportCommunity）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MarketDetailSheet(
    app: AppModel,
    host: HostModel,
    target: MarketDetailTarget,
    settings: MarketSettings,
    installedPlugins: List<InstalledYuyuPlugin>,
    workflows: List<WorkflowEntry>,
    onDismiss: () -> Unit,
    onSettingsUpdated: (MarketSettings) -> Unit,
    onStartOAuth: (serverId: String, title: String) -> Unit,
    onOpenBundleForm: (CommunityItem, BundlePlan) -> Unit,
    onOpenPluginPlan: (PluginPlan) -> Unit,
    onOpenPluginHome: (InstalledYuyuPlugin) -> Unit,
    onOpenServerDetail: (MarketServer) -> Unit,
    onWorkflowAdded: (WorkflowEntry) -> Unit,
    onMutated: () -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"

    var communityDetail by remember(target) { mutableStateOf<CommunityListing?>(null) }
    var workflowPreview by remember(target) { mutableStateOf<CommunityWorkflow?>(null) }
    var loadingDetail by remember(target) { mutableStateOf(target is MarketDetailTarget.Community) }
    val hostUi by host.state.collectAsState()
    val routes = hostUi.marketRoutes
    val install = remember(host, routes, target) {
        (target as? MarketDetailTarget.Server)?.let { MarketServerInstall(host.client, it.server.id) }
    }
    var open by remember(install) { mutableStateOf(true) }
    DisposableEffect(install) { onDispose { open = false } }
    fun current() = open && !app.lock.locked.value && host.state.value.marketRoutes === routes
    var busy by remember(install) { mutableStateOf(false) }
    var error by remember(install) { mutableStateOf<String?>(null) }
    var showReportDialog by remember { mutableStateOf(false) }
    var reportText by remember { mutableStateOf("") }
    var reporting by remember { mutableStateOf(false) }
    val keyInputs = remember(install) { mutableStateMapOf<String, String>() }

    LaunchedEffect(target) {
        if (target is MarketDetailTarget.Community) {
            loadingDetail = true
            communityDetail = runCatching { host.client.communityListing(target.item.id) }.getOrNull()
            if (target.item.kind == "workflow") {
                workflowPreview = runCatching { host.client.communityWorkflow(target.item.id) }.getOrNull()
            }
            loadingDetail = false
        }
    }

    ModalBottomSheet(
        onDismissRequest = {
            open = false
            onDismiss()
        },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")

            when (target) {
                is MarketDetailTarget.Server -> {
                    val srv = target.server
                    val form = checkNotNull(install)
                    val installed = findInstalledServerMatch(srv, settings.mcp).takeUnless { busy || form.registered }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MarketIconTile(
                            title = srv.shownTitle(locale),
                            siteUrl = srv.website?.takeIf { it.isNotBlank() } ?: srv.spec.url,
                            fallbackIcon = YuyuIcon.Mcp,
                            size = 44.dp,
                            cornerRadius = 11.dp,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text(text = srv.shownTitle(locale), style = YuyuType.navTitle, color = colors.ink)
                                if (srv.official) MarketOfficialBadge(size = 15.dp)
                            }
                            Text(
                                text = buildList {
                                    add(srv.publisher)
                                    if (srv.version.isNotBlank()) add("v${srv.version}")
                                    if (srv.official) add(YuyuStrings.t("Official"))
                                }.joinToString(" · "),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }

                    val desc = srv.shownDescription(locale)
                    if (desc.isNotBlank()) {
                        Text(text = desc, style = YuyuType.body, color = colors.ink2)
                    }
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.codeBlock) {
                        Text(text = visibleRequestText(srv.spec.runs), style = YuyuType.code, color = colors.ink2)
                    }
                    if (srv.spec.inputs.isNotEmpty() && installed == null) {
                        Text(text = YuyuStrings.t("Required configuration"), style = YuyuType.section, color = colors.ink3)
                        srv.spec.inputs.forEach { inp ->
                            MarketTextField(
                                value = keyInputs[inp.name].orEmpty(),
                                enabled = !busy,
                                onValueChange = { if (!busy) keyInputs[inp.name] = it },
                                placeholder = inp.description ?: inp.name,
                                mono = true,
                                secret = inp.secret,
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (installed != null) {
                            YuyuButton(
                                text = YuyuStrings.t("Manage server"),
                                icon = YuyuIcon.Settings,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    onDismiss()
                                    onOpenServerDetail(installed)
                                },
                            )
                        } else {
                            val installLabel = when {
                                busy -> YuyuStrings.t("Installing…")
                                srv.spec.oauthFlow != null -> YuyuStrings.t("Connect")
                                srv.spec.inputs.isNotEmpty() -> YuyuStrings.t("Set up (action)")
                                else -> YuyuStrings.t("Install MCP server")
                            }
                            YuyuButton(
                                text = installLabel,
                                icon = if (srv.spec.oauthFlow != null) YuyuIcon.Key else YuyuIcon.Download,
                                enabled = !busy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    if (busy) return@YuyuButton
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatchingActive {
                                            val saved = form.install(keyInputs.toMap(), onSettingsUpdated, ::current) {
                                                MarketServer(
                                                    id = srv.id,
                                                    name = form.nameFor(settings.mcp),
                                                    title = srv.title,
                                                    source = "registry",
                                                    version = srv.version.ifBlank { null },
                                                    spec = srv.spec,
                                                )
                                            }
                                            if (!saved) {
                                                error = installKeysError(srv.title)
                                                return@runCatchingActive
                                            }
                                            app.showToast(YuyuStrings.tf("%@ installed", srv.title))
                                            if (srv.spec.oauthFlow != null) {
                                                onStartOAuth(srv.id, srv.title)
                                            } else {
                                                onDismiss()
                                            }
                                        }.onFailure { if (current()) error = it.message }
                                        if (current()) busy = false
                                    }
                                },
                            )
                        }
                    }
                    srv.repository?.takeIf { it.isNotBlank() }?.let { repo ->
                        YuyuButton(
                            text = YuyuStrings.t("View repository"),
                            icon = YuyuIcon.External,
                            style = YuyuButtonStyle.Ghost,
                            compact = true,
                            onClick = { onOpenUrl(repo) },
                        )
                    }
                }

                is MarketDetailTarget.Skill -> {
                    val sk = target.skill
                    val installed = settings.skills.firstOrNull { it.id == sk.id }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MarketIconTile(
                            title = sk.shownName(locale),
                            fallbackIcon = YuyuIcon.Sparkles,
                            size = 44.dp,
                            cornerRadius = 11.dp,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text(text = sk.shownName(locale), style = YuyuType.navTitle, color = colors.ink)
                                if (sk.isOfficial) MarketOfficialBadge(size = 15.dp)
                            }
                            Text(
                                text = listOfNotNull(
                                    sk.publisher.takeIf { it.isNotBlank() },
                                    sk.version?.let { "v$it" },
                                    sk.license?.takeIf { it.isNotBlank() },
                                ).joinToString(" · "),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                    val desc = sk.shownDescription(locale)
                    if (desc.isNotBlank()) {
                        Text(text = desc, style = YuyuType.body, color = colors.ink2)
                    }
                    if (!sk.allowedTools.isNullOrEmpty()) {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                            Text(text = YuyuStrings.t("Allowed tools"), style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold), color = colors.ink2)
                            Spacer(Modifier.height(4.dp))
                            Text(text = sk.allowedTools!!.joinToString(", "), style = YuyuType.code, color = colors.ink3)
                        }
                    }
                    if (installed != null) {
                        YuyuButton(
                            text = YuyuStrings.t("Remove skill"),
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy,
                            onClick = {
                                busy = true
                                scope.launch {
                                    runCatching {
                                        val updated = host.client.editMarketSkills(remove = listOf(sk.id))
                                        onSettingsUpdated(updated)
                                        onDismiss()
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                    } else {
                        YuyuButton(
                            text = if (busy) YuyuStrings.t("Installing…") else YuyuStrings.t("Add skill"),
                            icon = YuyuIcon.Download,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy,
                            onClick = {
                                busy = true
                                scope.launch {
                                    runCatching {
                                        host.client.addSkill(SkillSource.Catalog(sk.id))
                                        app.showToast(YuyuStrings.tf("%@ installed", sk.name))
                                        onMutated()
                                        onDismiss()
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                    }
                }

                is MarketDetailTarget.Community -> {
                    val ci = target.item
                    val listed = communityDetail as? CommunityListing.Listed
                    val match = findInstalledCommunityMatch(ci, settings, installedPlugins, workflows)
                    val title = listed?.listing?.shownName(locale) ?: ci.shownName(locale)
                    val iconUrl = listed?.listing?.resolvedIcon ?: ci.icon
                    val fallbackIcon = when (ci.kind) {
                        "workflow" -> YuyuIcon.Workflow
                        "skill" -> YuyuIcon.Sparkles
                        "mcp-server" -> YuyuIcon.Mcp
                        else -> YuyuIcon.Puzzle
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MarketIconTile(
                            title = title,
                            iconUrl = iconUrl,
                            fallbackIcon = fallbackIcon,
                            useInitialFallback = ci.kind == "agent-plugin" || ci.kind == "plugin",
                            size = 46.dp,
                            cornerRadius = 11.dp,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text(text = title, style = YuyuType.navTitle, color = colors.ink)
                                if ((listed?.listing?.official ?: ci.official) == true) {
                                    MarketOfficialBadge(size = 15.dp)
                                }
                            }
                            val meta = buildList {
                                add("@${ci.handle}")
                                add(kindLabel(ci.kind))
                                (listed?.listing?.version ?: ci.version)?.takeIf { it.isNotBlank() }?.let { add("v$it") }
                                runtimeTierLabel(listed?.listing?.runtimeTier ?: ci.runtimeTier)?.let { add(it) }
                                val installs = listed?.listing?.installs ?: ci.installs ?: 0
                                if (installs > 0) add(YuyuStrings.tf("%lld installs", installs))
                            }.joinToString(" · ")
                            Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                        }
                    }

                    val tags = remember(listed?.listing?.adds, ci.adds) {
                        PluginTag.of(listed?.listing?.adds ?: ci.adds)
                    }
                    if (tags.isNotEmpty()) {
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            tags.forEach { t ->
                                YuyuTag(text = if (t.name != null) t.name!! else "${t.count} ${t.kind.rawValue}")
                            }
                        }
                    }

                    if (loadingDetail) {
                        MarketLoadingCard(YuyuStrings.t("Loading details…"))
                    } else {
                        val lead = listed?.listing?.shownLead(locale)?.takeIf { it.text.isNotBlank() }
                            ?: MarketShownText(ci.shownDescription(locale))
                        if (lead.englishFallback) MarketEnglishOriginalTag()
                        if (lead.text.isNotBlank()) {
                            YuyuMarkdown(markdown = lead.text, modifier = Modifier.fillMaxWidth(), onLinkClick = onOpenUrl)
                        }

                        // 社区 Workflow 装前预览步骤树与依赖（接通 communityWorkflow）
                        if (ci.kind == "workflow") {
                            CommunityWorkflowPreviewCard(
                                preview = workflowPreview,
                                fallbackSteps = ci.steps.orEmpty(),
                                fallbackWaits = ci.waits.orEmpty(),
                                locale = locale,
                            )
                        }

                        if (communityDetail is CommunityListing.TakenDown || communityDetail is CommunityListing.Gone) {
                            MarketBanner(text = YuyuStrings.t("This listing is no longer available."), tone = "warn")
                        } else if (match is DiscoverInstalledMatch.Plugin) {
                            YuyuButton(
                                text = YuyuStrings.t("Open plugin home"),
                                icon = YuyuIcon.Settings,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    onDismiss()
                                    onOpenPluginHome(match.plugin)
                                },
                            )
                        } else if (match is DiscoverInstalledMatch.Server) {
                            YuyuButton(
                                text = YuyuStrings.t("Manage server"),
                                icon = YuyuIcon.Settings,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    onDismiss()
                                    onOpenServerDetail(match.server)
                                },
                            )
                        } else if (ci.kind == "workflow") {
                            // 预览完流程图后支持一步“安装并批准”
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Add to library"),
                                    style = YuyuButtonStyle.Subtle,
                                    enabled = !busy,
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        busy = true
                                        error = null
                                        scope.launch {
                                            runCatching {
                                                val entry = host.client.addCommunityWorkflow(ci.id, approve = false)
                                                onWorkflowAdded(entry)
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                                YuyuButton(
                                    text = if (busy) YuyuStrings.t("Installing…") else YuyuStrings.t("Install & approve"),
                                    icon = YuyuIcon.CheckCircle,
                                    enabled = !busy,
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        busy = true
                                        error = null
                                        scope.launch {
                                            runCatching {
                                                val entry = host.client.addCommunityWorkflow(ci.id, approve = true)
                                                onWorkflowAdded(entry)
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                        } else {
                            YuyuButton(
                                text = if (busy) YuyuStrings.t("Preparing…") else YuyuStrings.t("Install"),
                                icon = YuyuIcon.Download,
                                enabled = !busy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            when {
                                                ci.kind == "skill" -> {
                                                    host.client.addSkill(SkillSource.Yuyu(ci.id))
                                                    app.showToast(YuyuStrings.tf("%@ installed", ci.name))
                                                    onMutated()
                                                    onDismiss()
                                                }
                                                ci.kind == "mcp-server" && listed?.bundle != null -> {
                                                    val plan = host.client.bundlePrepare(ci.id)
                                                    onOpenBundleForm(ci, plan)
                                                }
                                                ci.kind == "mcp-server" && listed?.server != null -> {
                                                    val srv = listed.server!!
                                                    val added = MarketServer(
                                                        id = CommunityIds.kept(ci.id),
                                                        name = MarketServer.nameFor(srv.id, settings.mcp),
                                                        title = srv.title,
                                                        source = "registry",
                                                        version = listed.listing.version.ifBlank { null },
                                                        spec = srv.spec,
                                                    )
                                                    val updated = host.client.editMarketServers(put = listOf(added))
                                                    onSettingsUpdated(updated)
                                                    app.showToast(YuyuStrings.tf("%@ installed", ci.name))
                                                    onDismiss()
                                                }
                                                else -> {
                                                    val plan = host.client.inspectPlugin(PluginSource.Yuyu(ci.id))
                                                    onOpenPluginPlan(plan)
                                                }
                                            }
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                        }

                        // 克制的社区条目举报入口（接通 reportCommunity）
                        if (listed?.listing?.mine != true) {
                            YuyuButton(
                                text = YuyuStrings.t("Report listing"),
                                icon = YuyuIcon.Flag,
                                style = YuyuButtonStyle.Ghost,
                                compact = true,
                                onClick = { showReportDialog = true },
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
        }
    }

    if (showReportDialog && target is MarketDetailTarget.Community) {
        AlertDialog(
            onDismissRequest = { showReportDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Report listing: %@", target.item.name), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = YuyuStrings.t("Describe the security, policy, or misleading behavior issue so Kettu admins can review it."),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    MarketTextField(
                        value = reportText,
                        onValueChange = { reportText = it },
                        placeholder = YuyuStrings.t("Reason for report…"),
                        singleLine = false,
                        minLines = 3,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !reporting && reportText.trim().length >= 4,
                    onClick = {
                        reporting = true
                        scope.launch {
                            runCatching {
                                host.client.reportCommunity(target.item.id, reportText.trim())
                                app.showToast(YuyuStrings.t("Report sent"))
                                reportText = ""
                                showReportDialog = false
                            }.onFailure { error = it.message ?: YuyuStrings.t("Could not submit report") }
                            reporting = false
                        }
                    },
                ) { Text(YuyuStrings.t("Submit abuse report"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { showReportDialog = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

/** 社区 Workflow 安装前预览步骤树与依赖工具（来自 `market.communityWorkflow`）。 */
@Composable
private fun CommunityWorkflowPreviewCard(
    preview: CommunityWorkflow?,
    fallbackSteps: List<String>,
    fallbackWaits: List<String>,
    locale: String,
) {
    val colors = Palette.colors
    val wf = preview?.workflow
    if (preview?.problem != null) {
        MarketBanner(text = preview.problem!!, tone = "warn")
    }
    if (wf != null) {
        val chart = remember(wf, locale) { wf.toFlowchart(locale = locale) }
        val neededMcp = remember(wf) { wf.steps.flatMap { it.tools.mcp }.distinct() }
        val neededSkills = remember(wf) { wf.steps.flatMap { it.tools.skills }.distinct() }
        YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
            Text(
                text = YuyuStrings.tf("Workflow steps (%lld)", chart.nodes.size),
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
            Spacer(Modifier.height(8.dp))
            chart.nodes.forEachIndexed { idx, node ->
                val outgoing = chart.edges.filter { it.from == node.id }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 3.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(20.dp)
                            .clip(CircleShape)
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "${idx + 1}",
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Bold),
                            color = colors.ink2,
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Text(text = node.name, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                            if (node.by == StepBy.YOU || node.youReview) {
                                YuyuTag(
                                    text = if (node.by == StepBy.YOU) YuyuStrings.t("You") else YuyuStrings.t("Review (step)"),
                                    color = colors.ink2,
                                    background = colors.subtle,
                                )
                            }
                        }
                        outgoing.forEach { edge ->
                            val dest = edge.to?.let { wf.stepName(it, locale) }
                                ?: edge.end?.rawValue?.uppercase(Locale.ROOT)
                                ?: "END"
                            Text(
                                text = "${if (edge.back) "↩" else "→"} ${wf.outcomeName(edge.from, edge.outcome, locale)}: $dest",
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }
            if (neededMcp.isNotEmpty() || neededSkills.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                MarketCardDivider(startIndent = 0.dp)
                Spacer(Modifier.height(6.dp))
                Text(
                    text = YuyuStrings.t("Requires"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink2,
                )
                val zh = YuyuStrings.isChinese()
                val reqs = buildList {
                    neededMcp.forEach { add("MCP · ${YuyuBrand.workflowServerName(it, zh)}") }
                    neededSkills.forEach { add("Skill · ${YuyuBrand.workflowSkillName(it)}") }
                }
                Text(text = reqs.joinToString("  ·  "), style = YuyuType.tag, color = colors.ink3)
            }
        }
    } else if (fallbackSteps.isNotEmpty()) {
        YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
            Text(
                text = YuyuStrings.tf("Workflow steps (%lld)", fallbackSteps.size),
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
            Spacer(Modifier.height(6.dp))
            fallbackSteps.forEachIndexed { idx, step ->
                val waits = step in fallbackWaits
                Text(
                    text = "${idx + 1}. $step" + if (waits) " (${YuyuStrings.t("Waits for you")})" else "",
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
        }
    }
}

/** `.mcpb` 包配置与安装确认弹窗。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BundleConfigSheet(
    app: AppModel,
    pageScope: CoroutineScope,
    onKeysNeeded: (String) -> Unit,
    host: HostModel,
    item: CommunityItem,
    plan: BundlePlan,
    currentServers: List<MarketServer>,
    onDismiss: () -> Unit,
    onInstalled: (MarketSettings) -> Unit,
    onComplete: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostUi by host.state.collectAsState()
    val routes = hostUi.marketRoutes
    val id = CommunityIds.kept(item.id)
    val install = remember(host, routes, id, plan.token) {
        MarketServerInstall(host.client, id, pageScope) {
            app.hostById(host.id) === host && host.state.value.marketRoutes === routes
        }
    }
    var open by remember(install) { mutableStateOf(true) }
    DisposableEffect(install) { onDispose { open = false } }
    fun current() = open && !app.lock.locked.value && host.state.value.marketRoutes === routes
    var committed by remember(install) { mutableStateOf<CatalogServer?>(null) }
    val values = remember(install) {
        mutableStateMapOf<String, String>().apply {
            plan.inputs.forEach { inp ->
                put(inp.key, plan.previous?.get(inp.key) ?: inp.default.orEmpty())
            }
        }
    }
    var busy by remember(install) { mutableStateOf(false) }
    var error by remember(install) { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = {
            open = false
            onDismiss()
        },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = YuyuStrings.tf("Configure %@", plan.name), style = YuyuType.navTitle, color = colors.ink)
            Text(text = "${plan.type} · v${plan.version}", style = YuyuType.facts, color = colors.ink3)
            if (!plan.blocked.isNullOrBlank()) MarketBanner(text = visibleRequestText(plan.blocked!!), tone = "danger")
            if (plan.runs.isNotBlank()) {
                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.codeBlock) {
                    Text(text = visibleRequestText(plan.runs), style = YuyuType.code, color = colors.ink2)
                }
            }
            val fields = McpInstallFields(install, { busy }, { committed != null })
            plan.inputs.forEach { inp ->
                fun change(value: String) {
                    if (fields.canEdit(inp)) values[inp.key] = value
                }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = if (inp.required) "${inp.title} *" else inp.title,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    if (!inp.description.isNullOrBlank()) {
                        Text(text = inp.description!!, style = YuyuType.tag, color = colors.ink3)
                    }
                    if (inp.type == "boolean") {
                        val boolVal = values[inp.key].equals("true", ignoreCase = true)
                        YuyuSwitch(
                            checked = boolVal,
                            enabled = fields.canEdit(inp),
                            onCheckedChange = { change(it.toString()) },
                            label = inp.title,
                        )
                    } else {
                        MarketTextField(
                            value = values[inp.key].orEmpty(),
                            enabled = fields.canEdit(inp),
                            onValueChange = ::change,
                            placeholder = inp.default ?: inp.key,
                            mono = inp.type == "directory" || inp.type == "file" || inp.secret,
                            secret = inp.secret,
                        )
                    }
                }
            }
            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")
            YuyuButton(
                text = if (busy) YuyuStrings.t("Installing…") else YuyuStrings.t("Install bundle"),
                enabled = !busy && plan.blocked == null && plan.token != null,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    if (busy) return@YuyuButton
                    val missing = plan.inputs.firstOrNull { it.required && values[it.key].isNullOrBlank() }
                    if (missing != null) {
                        error = YuyuStrings.tf("Please fill in %@", missing.title)
                        return@YuyuButton
                    }
                    busy = true
                    error = null
                    scope.launch {
                        runCatchingActive {
                            val split = plan.split(values.toMap())
                            val saved = install.install(
                                split.env, onInstalled, ::current,
                                onKeysNeeded = { onKeysNeeded(installKeysNotice(plan.name)) },
                            ) {
                                val server = committed ?: host.client.bundleCommit(plan.token!!, split.args).also {
                                    if (current()) committed = it
                                }
                                MarketServer(
                                    id = id,
                                    name = install.nameFor(currentServers, server.id),
                                    title = server.title,
                                    source = "registry",
                                    version = plan.version.ifBlank { null },
                                    spec = server.spec,
                                )
                            }
                            if (saved) onComplete() else error = installKeysError(plan.name)
                        }.onFailure { if (current()) error = it.message }
                        if (current()) busy = false
                    }
                },
            )
            Spacer(Modifier.height(10.dp))
        }
    }
}

/** 插件安装前权限审计与整包确认弹窗。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PluginInstallPlanSheet(
    host: HostModel,
    plan: PluginPlan,
    onDismiss: () -> Unit,
    onInstalled: (InstalledYuyuPlugin) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val permissions = remember(plan.contents.permissions) { PluginPermission.listed(plan.contents.permissions) }
    val allowances = remember(plan.contents.allows) { PluginAllowance.listed(plan.contents.allows) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        val maxSheetHeight = (androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp * 0.85f)
            .coerceAtLeast(320f).dp
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = maxSheetHeight)
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    MarketIconTile(
                        title = plan.contents.shownTitle(locale),
                        iconUrl = plan.contents.icon,
                        fallbackIcon = YuyuIcon.Puzzle,
                        useInitialFallback = true,
                        size = 44.dp,
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = plan.contents.shownTitle(locale), style = YuyuType.navTitle, color = colors.ink)
                        val meta = listOfNotNull(
                            plan.contents.version?.let { "v$it" },
                            runtimeTierLabel(plan.contents.runtimeTier),
                        ).joinToString(" · ")
                        if (meta.isNotBlank()) Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                    }
                }
                val desc = plan.contents.shownDescription(locale)
                if (desc.isNotBlank()) Text(text = desc, style = YuyuType.facts, color = colors.ink2)

                if (!plan.blocked.isNullOrBlank()) MarketBanner(text = visibleRequestText(plan.blocked!!), tone = "danger")
                if (plan.contents.hooks) {
                    MarketBanner(text = YuyuStrings.t("This plugin's portable hooks do not run in Kettu."), tone = "neutral")
                }
                if (!plan.skipped.isNullOrEmpty()) {
                    MarketBanner(
                        text = YuyuStrings.tf(
                            "Skipped duplicate skills: %@",
                            plan.skipped!!.joinToString(", ") { "${it.name} (${it.from})" },
                        ),
                        tone = "warn",
                    )
                }
                plan.contents.warnings.forEach { w -> MarketBanner(text = w, tone = "warn") }

                // Memory backend provider summary (when declared by the plugin)
                plan.contents.memoryBackend?.let { mb ->
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Brain, size = 14.dp, tint = colors.ink2)
                            Text(
                                text = YuyuStrings.t("Memory provider"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = mb.shownTitle(locale),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                        )
                        if (mb.layers.isNotEmpty()) {
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = YuyuStrings.tf("Memory layers: %@", formatMemoryLayersList(mb.layers)),
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                        mb.shownDescription(locale)?.let { mbDesc ->
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = mbDesc,
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                    }
                }

                // 包含内容清单
                val summaryItems = buildList {
                    if (plan.contents.memoryBackend != null) add(YuyuStrings.t("Memory provider"))
                    if (plan.contents.skills.isNotEmpty()) add(YuyuStrings.tf("%lld skills", plan.contents.skills.size))
                    if (plan.contents.servers.isNotEmpty()) add(YuyuStrings.tf("%lld MCP servers", plan.contents.servers.size))
                    if (plan.contents.workflows.isNotEmpty()) add(YuyuStrings.tf("%lld workflows", plan.contents.workflows.size))
                    if (plan.contents.commands.isNotEmpty()) add(YuyuStrings.tf("%lld commands", plan.contents.commands.size))
                    if (plan.contents.roles.isNotEmpty()) add(YuyuStrings.tf("%lld roles", plan.contents.roles.size))
                    if (plan.contents.botChannels.isNotEmpty()) add(YuyuStrings.tf("%lld bot channels", plan.contents.botChannels.size))
                    if (plan.contents.channels.isNotEmpty()) add(YuyuStrings.tf("%lld notification channels", plan.contents.channels.size))
                }
                if (summaryItems.isNotEmpty()) {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        Text(text = YuyuStrings.t("Includes"), style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold), color = colors.ink2)
                        Spacer(Modifier.height(4.dp))
                        Text(text = summaryItems.joinToString(" · "), style = YuyuType.facts, color = colors.ink)
                    }
                }

                if (plan.contents.servers.isNotEmpty()) {
                    Text(text = YuyuStrings.t("MCP servers"), style = YuyuType.section, color = colors.ink3)
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        plan.contents.servers.forEach { srv ->
                            Column(modifier = Modifier.padding(vertical = 2.dp)) {
                                Text(
                                    text = "• ${visibleRequestText(srv.name)} (${visibleRequestText(srv.type)})",
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                if (srv.runs.isNotBlank()) {
                                    Text(
                                        text = visibleRequestText(srv.runs),
                                        style = YuyuType.code,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }

                if (plan.hasNativeProgram) {
                    Text(text = YuyuStrings.t("Bundled native program"), style = YuyuType.section, color = colors.dangerStrong)
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.dangerTint,
                        borderColor = colors.dangerBorder,
                    ) {
                        Text(
                            text = YuyuStrings.t("Includes a native program that runs directly on the computer."),
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                        )
                        val own = plan.program?.own
                        if (own != null) {
                            Spacer(Modifier.height(4.dp))
                            val targetMeta = listOf(own.platform, own.arch).filter { it.isNotBlank() }.joinToString(" ")
                            val line = if (targetMeta.isNotBlank()) "${own.displayName} ($targetMeta)" else own.displayName
                            Text(text = visibleRequestText(line), style = YuyuType.code, color = colors.dangerStrong)
                        } else {
                            val names = plan.contents.programs?.programs.orEmpty()
                                .map { it.displayName }
                                .filter { it.isNotBlank() }
                                .distinct()
                            names.forEach { progName ->
                                Spacer(Modifier.height(2.dp))
                                Text(text = "• ${visibleRequestText(progName)}", style = YuyuType.code, color = colors.dangerStrong)
                            }
                        }
                        val repo = plan.contents.programs?.source?.takeIf { it.isNotBlank() }
                        if (repo != null) {
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = YuyuStrings.tf("Source: %@", visibleRequestText(repo)),
                                style = YuyuType.tag,
                                color = colors.ink2,
                            )
                        }
                    }
                }

                if (allowances.isNotEmpty()) {
                    Text(text = YuyuStrings.t("Allowed without asking"), style = YuyuType.section, color = colors.ink3)
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        allowances.forEach { row ->
                            val fg = if (row.high) colors.dangerStrong else colors.warning
                            val itemsLabel = row.items.joinToString(", ")
                            Column(modifier = Modifier.padding(vertical = 2.dp)) {
                                Text(
                                    text = "• ${visibleRequestText(row.displayText)}",
                                    style = YuyuType.code,
                                    color = fg,
                                )
                                if (itemsLabel.isNotBlank()) {
                                    Text(
                                        text = visibleRequestText(itemsLabel),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }

                if (permissions.isNotEmpty()) {
                    Text(text = YuyuStrings.t("Requested permissions"), style = YuyuType.section, color = colors.ink3)
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        permissions.forEach { perm ->
                            val riskColor = when (perm.risk) {
                                PluginRisk.HIGH -> colors.dangerStrong
                                PluginRisk.CAUTION -> colors.warning
                                PluginRisk.NORMAL -> colors.ink2
                            }
                            Text(
                                text = "• ${visibleRequestText(perm.raw)}",
                                style = YuyuType.code,
                                color = riskColor,
                                modifier = Modifier.padding(vertical = 2.dp),
                            )
                        }
                    }
                }
            }

            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    onClick = onDismiss,
                )
                YuyuButton(
                    text = if (busy) YuyuStrings.t("Installing…") else YuyuStrings.t("Approve & install"),
                    enabled = !busy && plan.blocked == null,
                    modifier = Modifier.weight(1f),
                    onClick = {
                        busy = true
                        scope.launch {
                            if (!host.answers.verifyAllow(allows = true, grantsFullAccess = false)) {
                                busy = false
                                return@launch
                            }
                            runCatching { host.client.installPlugin(plan.token) }
                                .onSuccess { onInstalled(it) }
                                .onFailure { error = it.message }
                            busy = false
                        }
                    },
                )
            }
            Spacer(Modifier.height(6.dp))
        }
    }
}

/** 已安装 MCP 服务器密钥配置弹窗（仅写入主机加密存储，绝不回传明文）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ServerKeysSheet(
    host: HostModel,
    server: MarketServer,
    expectedTargetVersion: String?,
    isSelected: () -> Boolean,
    setKeys: Set<String>,
    heldKeys: Set<String>,
    onDismiss: () -> Unit,
    onTargetChanged: (MarketSettings) -> Unit,
    onSaved: (Map<String, List<String>>) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostName by host.state.collectSliceAsState { it.name }
    val form = remember(host, server.id) { ServerKeyForm(server, expectedTargetVersion) }
    var open by remember(form) { mutableStateOf(true) }
    DisposableEffect(form) { onDispose { open = false } }

    ModalBottomSheet(
        onDismissRequest = { open = false; onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(text = YuyuStrings.tf("%@ keys", server.title.ifBlank { server.name }), style = YuyuType.navTitle, color = colors.ink)
            Text(
                text = YuyuStrings.tf(
                    "Sent to %@ over the encrypted channel and kept in its keychain. Leave a field empty to keep what is there.",
                    hostName,
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )
            server.spec.inputs.forEach { inp ->
                val state = when (inp.name) {
                    in heldKeys -> " (${YuyuStrings.t("not confirmed")})"
                    in setKeys -> " (${YuyuStrings.t("set")})"
                    else -> ""
                }
                Text(
                    text = inp.name + state,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                )
                MarketTextField(
                    value = form.drafts[inp.name].orEmpty(),
                    onValueChange = { form.drafts[inp.name] = it },
                    placeholder = inp.description ?: inp.name,
                    mono = true,
                    secret = inp.secret,
                    enabled = !form.busy,
                )
            }
            if (form.refreshFailed) MarketBanner(text = YuyuStrings.t("Could not load MCP server"))
            form.error?.let { MarketBanner(text = it, tone = "danger") }
            form.review?.let { review ->
                val notice = if (review.nextVersion == null) {
                    YuyuStrings.t("The inputs changed. Reopen the form to check them.")
                } else YuyuStrings.t("The key destination changed. Check it before saving again.")
                val instructions = if (review.checkOnComputer || review.nextVersion == null) {
                    YuyuStrings.t("Check the destination on your computer.")
                } else null
                MarketBanner(text = listOfNotNull(notice, review.origin, instructions).joinToString("\n"), tone = "warn")
                if (review.nextVersion != null) {
                    YuyuButton(
                        text = YuyuStrings.t("I've checked"),
                        modifier = Modifier.fillMaxWidth(),
                        onClick = form::confirm,
                    )
                }
            }
            YuyuButton(
                text = if (form.busy) YuyuStrings.t("Saving…") else YuyuStrings.t("Save keys"),
                enabled = form.canSave,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val routes = host.state.value.marketRoutes
                    scope.launch {
                        form.save(
                            send = { values, version -> host.client.setMarketKeys(server.id, values, version) },
                            refresh = { host.client.marketplace() },
                            isCurrent = { open && isSelected() && host.state.value.marketRoutes === routes },
                            onTargetChanged = onTargetChanged,
                        )?.let(onSaved)
                    }
                },
            )
            Spacer(Modifier.height(10.dp))
        }
    }
}

/** 右上角 `+` 添加自定义条目弹窗（MCP 接通 `previewMcp` / `addMcp`，兼容旧宿主回退手动 HTTP）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddMarketItemSheet(
    host: HostModel,
    defaultMode: String,
    onSkillAdded: (MarketSettings, MarketSkill) -> Unit,
    currentServers: List<MarketServer>,
    onDismiss: () -> Unit,
    onWorkflowAdded: (WorkflowEntry) -> Unit,
    onSettingsUpdated: (MarketSettings) -> Unit,
    onMcpPreviewReady: (List<McpDiscoveryRow>) -> Unit,
    onInspectPlugin: (PluginPlan) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostUi by host.state.collectAsState()
    val routes = hostUi.marketRoutes
    val skillInstall = remember(host, routes) { MarketSkillInstall(host.client) }
    var mode by remember(defaultMode) { mutableStateOf(defaultMode) }
    var workflowInputMode by remember { mutableStateOf("url") }
    var urlOrPath by remember { mutableStateOf("") }
    var titleOrFile by remember { mutableStateOf("") }
    var rawBody by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = YuyuStrings.t("Add your own"), style = YuyuType.navTitle, color = colors.ink)
            YuyuSegmentedControl(
                options = listOf(
                    "mcp" to "MCP",
                    "plugin" to YuyuStrings.t("Plugin"),
                    "skill" to YuyuStrings.t("Skill"),
                    "workflow" to YuyuStrings.t("Workflow"),
                ),
                selected = mode,
                onSelect = {
                    mode = it
                    error = null
                },
                modifier = Modifier.fillMaxWidth(),
            )

            when (mode) {
                "mcp" -> {
                    Text(
                        text = YuyuStrings.t("Paste a URL, command, mcpServers JSON, or claude mcp add line. Kettu checks what will run before adding anything."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                    MarketTextField(
                        value = rawBody,
                        onValueChange = { rawBody = it },
                        placeholder = "https://mcp.example.com/mcp  or  npx -y @org/mcp-server",
                        mono = true,
                        singleLine = false,
                        minLines = 3,
                    )
                }
                "workflow" -> {
                    YuyuSegmentedControl(
                        options = listOf(
                            "url" to YuyuStrings.t("From URL"),
                            "yaml" to YuyuStrings.t("Paste YAML / MD"),
                        ),
                        selected = workflowInputMode,
                        onSelect = { workflowInputMode = it },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (workflowInputMode == "url") {
                        MarketTextField(
                            value = urlOrPath,
                            onValueChange = { urlOrPath = it },
                            placeholder = "https://github.com/org/repo/blob/main/workflow.yaml",
                            mono = true,
                        )
                    } else {
                        MarketTextField(
                            value = titleOrFile,
                            onValueChange = { titleOrFile = it },
                            placeholder = "my-workflow.yaml",
                            mono = true,
                        )
                        MarketTextField(
                            value = rawBody,
                            onValueChange = { rawBody = it },
                            placeholder = YuyuStrings.t("Paste workflow YAML or Markdown definition…"),
                            mono = true,
                            singleLine = false,
                            minLines = 6,
                        )
                    }
                }
                "skill" -> {
                    MarketTextField(
                        value = urlOrPath,
                        onValueChange = { urlOrPath = it },
                        placeholder = YuyuStrings.t("GitHub URL or host folder path (/path/to/skill)"),
                        mono = true,
                    )
                }
                "plugin" -> {
                    MarketTextField(
                        value = urlOrPath,
                        onValueChange = { urlOrPath = it },
                        placeholder = YuyuStrings.t("GitHub URL or host folder path (/path/to/plugin)"),
                        mono = true,
                    )
                }
            }

            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")

            YuyuButton(
                text = if (busy) YuyuStrings.t("Checking…") else if (mode == "mcp") YuyuStrings.t("Preview & add") else YuyuStrings.t("Add"),
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    if (busy) return@YuyuButton
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            when (mode) {
                                "mcp" -> {
                                    val pasted = rawBody.trim()
                                    require(pasted.isNotEmpty()) { YuyuStrings.t("Paste a server URL, command, or JSON first.") }
                                    when (
                                        val outcome = addPastedMcp(
                                            rawInput = pasted,
                                            currentServers = currentServers,
                                            fallbackLabel = YuyuStrings.t("Custom MCP"),
                                            previewMcp = { host.client.previewMcp(it) },
                                            detectSignIn = { host.client.detectSignIn(it, emptyList()) },
                                            editMarketServers = { host.client.editMarketServers(put = listOf(it)) },
                                        )
                                    ) {
                                        is PastedMcpAddResult.Preview -> onMcpPreviewReady(outcome.rows)
                                        is PastedMcpAddResult.LegacyAdded -> onSettingsUpdated(outcome.settings)
                                        PastedMcpAddResult.Empty -> {
                                            error = YuyuStrings.t("Could not parse any MCP server from this text.")
                                        }
                                    }
                                }
                                "workflow" -> {
                                    val entry = if (workflowInputMode == "url") {
                                        host.client.addWorkflow(urlOrPath.trim())
                                    } else {
                                        host.client.addWorkflow(
                                            fileName = titleOrFile.trim().ifBlank { "workflow.yaml" },
                                            text = rawBody,
                                        )
                                    }
                                    onWorkflowAdded(entry)
                                }
                                "skill" -> {
                                    val raw = urlOrPath.trim()
                                    val src = if (raw.startsWith("http://") || raw.startsWith("https://")) {
                                        SkillSource.GitHub(raw)
                                    } else {
                                        SkillSource.Local(raw)
                                    }
                                    val (updated, saved) = skillInstall.install(src) {
                                        host.state.value.marketRoutes === routes
                                    }
                                    onSkillAdded(updated, saved)
                                }
                                "plugin" -> {
                                    val raw = urlOrPath.trim()
                                    val src = if (raw.startsWith("http://") || raw.startsWith("https://")) {
                                        PluginSource.GitHub(raw)
                                    } else {
                                        PluginSource.Local(raw)
                                    }
                                    val plan = host.client.inspectPlugin(src)
                                    onInspectPlugin(plan)
                                }
                            }
                        }.onFailure {
                            if (host.state.value.marketRoutes === routes) {
                                error = if (mode == "skill") skillInstallError(it) else it.message ?: YuyuStrings.t("Could not add item")
                            }
                        }
                        busy = false
                    }
                },
            )
            Spacer(Modifier.height(10.dp))
        }
    }
}

/** 外部发现导入或粘贴预览确认弹窗（支持多来源密钥选择、名称冲突改名与批量提交）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun McpImportSheet(
    app: AppModel,
    host: HostModel,
    rows: List<McpDiscoveryRow>,
    isAddMode: Boolean,
    givenRowId: String?,
    keptNames: List<String>,
    agentNames: Map<String, String>,
    onDismiss: () -> Unit,
    onCompleted: (List<String>) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var picks by remember(rows, isAddMode, givenRowId) {
        mutableStateOf(McpImportPlan.picks(rows, add = isAddMode, given = givenRowId))
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val rowById = remember(rows) { rows.associateBy { it.id } }
    val validChoices = remember(picks, isAddMode, keptNames, rows) {
        McpImportPlan.choices(picks, add = isAddMode, keptNames = keptNames, rows = rows)
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (isAddMode) YuyuStrings.t("Confirm MCP servers") else YuyuStrings.t("Import MCP servers"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t("Hardcoded secrets are moved into Kettu's encrypted key store on this computer."),
                style = YuyuType.facts,
                color = colors.ink3,
            )

            picks.forEachIndexed { idx, pick ->
                val row = rowById[pick.rowId] ?: return@forEachIndexed
                val onTogglePick: (Boolean) -> Unit = { checked ->
                    picks = picks.toMutableList().also { it[idx] = pick.copy(checked = checked) }
                }
                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(
                                if (!isAddMode) {
                                    Modifier.kettuSwitchRow(
                                        checked = pick.checked,
                                        onCheckedChange = onTogglePick,
                                    )
                                } else {
                                    Modifier
                                },
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = visibleRequestText(row.name), style = YuyuType.rowTitle, color = colors.ink)
                            Text(
                                text = visibleRequestText(row.spec.runs),
                                style = YuyuType.code.copy(fontSize = 11.sp),
                                color = colors.ink3,
                                maxLines = 2,
                            )
                        }
                        if (!isAddMode) {
                            YuyuSwitch(
                                checked = pick.checked,
                                onCheckedChange = onTogglePick,
                                decorative = true,
                            )
                        }
                    }

                    if (row.differentKeys.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = YuyuStrings.tf("Different values for %@ — pick which file to import:", row.differentKeys.joinToString(", ")),
                            style = YuyuType.tag,
                            color = colors.warning,
                        )
                        Spacer(Modifier.height(4.dp))
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            row.sources.forEach { src ->
                                val disabled = McpImportPlan.blocked(src, pick, picks)
                                val label = src.app?.let { McpTerminalApps.NAMES[it] ?: it }
                                    ?: src.agentId?.let { agentNames[it] ?: it }
                                    ?: src.name
                                MarketFilterChip(
                                    label = label,
                                    selected = pick.sourceId == src.id,
                                    enabled = !disabled,
                                    onClick = {
                                        if (!disabled) {
                                            picks = picks.toMutableList().also {
                                                it[idx] = McpImportPlan.choose(src.id, row, pick).copy(checked = true)
                                            }
                                        }
                                    },
                                )
                            }
                        }
                    }

                    val nameInUse = McpImportPlan.nameInUse(pick, picks, isAddMode, keptNames)
                    if (nameInUse || McpImportPlan.needsNameField(row, pick, keptNames)) {
                        val reservedName = McpImportPlan.isReservedName(pick.name)
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = when {
                                reservedName -> YuyuStrings.t("This name is reserved for the app. Choose another.")
                                nameInUse -> YuyuStrings.t("Name already in use — choose a unique name")
                                else -> YuyuStrings.t("Server name")
                            },
                            style = YuyuType.tag,
                            color = if (reservedName || nameInUse) colors.dangerStrong else colors.ink2,
                        )
                        Spacer(Modifier.height(4.dp))
                        MarketTextField(
                            value = pick.name,
                            onValueChange = { nextName ->
                                picks = picks.toMutableList().also { it[idx] = pick.rename(nextName.lowercase(Locale.ROOT)) }
                            },
                            placeholder = "server-name",
                            mono = true,
                        )
                    }
                }
            }

            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")

            YuyuButton(
                text = if (busy) YuyuStrings.t("Saving…") else if (isAddMode) YuyuStrings.t("Add to library") else YuyuStrings.t("Import selected"),
                enabled = !busy && validChoices != null,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val choices = validChoices ?: return@YuyuButton
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            val ids = if (isAddMode) host.client.addMcp(choices) else host.client.importMcp(choices)
                            app.showToast(YuyuStrings.tf("%lld servers added", ids.size))
                            onCompleted(ids)
                        }.onFailure { error = it.message ?: YuyuStrings.t("Could not import servers") }
                        busy = false
                    }
                },
            )
            Spacer(Modifier.height(10.dp))
        }
    }
}

/** An entry changed outside Kettu: what the file has now and what Kettu would put back, one of them picked. */
@Composable
private fun McpDriftCard(
    drift: McpTerminalDrift,
    agent: String,
    isApp: Boolean,
    kettuCommand: String?,
    picked: String?,
    onPick: (String) -> Unit,
) {
    val colors = Palette.colors
    val fileNow = when {
        drift.isRemoved && isApp -> YuyuStrings.tf("%@ goes without this server", agent)
        drift.isRemoved -> YuyuStrings.tf("%@ goes without this server in a terminal", agent)
        !drift.isReadable -> YuyuStrings.t("What the file has now can’t be read. Look at it on the computer before you choose.")
        else -> listOfNotNull(
            if (drift.keys == true) YuyuStrings.t("has a key") else drift.command?.let(::visibleRequestText),
            YuyuStrings.tf("%@ runs it itself, and Kettu lists it under Found elsewhere", agent),
        ).joinToString("\n")
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(colors.subtle)
            .selectableGroup(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, top = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(text = visibleRequestText(drift.name), style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.weight(1f))
            Text(
                text = if (drift.isRemoved) YuyuStrings.t("Removed") else YuyuStrings.t("Changed"),
                style = YuyuType.tag,
                color = if (drift.isRemoved) colors.ink3 else colors.warning,
            )
        }
        MarketRadioRow(
            selected = picked == "file",
            title = if (drift.isRemoved) YuyuStrings.t("Leave it out") else YuyuStrings.t("Keep the file’s version"),
            subtitle = fileNow,
            onClick = { onPick("file") },
        )
        MarketRadioRow(
            selected = picked == "kettu",
            title = YuyuStrings.t("Put Kettu’s back"),
            subtitle = listOfNotNull(
                kettuCommand?.takeIf { drift.keys != true && it.isNotBlank() }?.let(::visibleRequestText),
                YuyuStrings.tf("%@ gets it through Kettu again", agent),
            ).joinToString("\n"),
            onClick = { onPick("kettu") },
        )
    }
}

/** 终端与第三方应用 MCP 接管预览、关闭还原、漂移解决与备份恢复弹窗。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun McpTerminalActionSheet(
    app: AppModel,
    host: HostModel,
    action: TerminalSheetAction,
    agentNames: Map<String, String>,
    onDismiss: () -> Unit,
    onCompleted: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val targetRow = when (action) {
        is TerminalSheetAction.TurnOn -> action.row
        is TerminalSheetAction.TurnOff -> action.row
        is TerminalSheetAction.ResolveDrift -> action.row
        is TerminalSheetAction.Backups -> action.row
    }
    val displayName = McpTerminalApps.displayName(targetRow.target, agentNames[targetRow.target])

    var loading by remember(host, action) { mutableStateOf(true) }
    var busy by remember(host, action) { mutableStateOf(false) }
    var error by remember(host, action) { mutableStateOf<String?>(null) }

    var onPlan by remember(host, action) { mutableStateOf<McpTerminalPlan?>(null) }
    var offPlan by remember(host, action) { mutableStateOf<McpTerminalOffPlan?>(null) }
    var drifts by remember(host, action) { mutableStateOf<List<McpTerminalDrift>>(emptyList()) }
    val driftChoices = remember(host, action) { mutableStateMapOf<String, String>() }
    var kettuCommands by remember(host, action) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var backups by remember(host, action) { mutableStateOf<List<McpTerminalBackup>>(emptyList()) }

    LaunchedEffect(host, action) {
        loading = true
        error = null
        runCatching {
            when (action) {
                is TerminalSheetAction.TurnOn -> onPlan = host.client.mcpTerminalPlan(targetRow.target)
                is TerminalSheetAction.TurnOff -> offPlan = host.client.mcpTerminalOffPlan(targetRow.target)
                is TerminalSheetAction.ResolveDrift -> {
                    val list = host.client.mcpTerminalDrift(targetRow.target)
                    driftChoices.putAll(list.firstChoices())
                    // Only what Kettu's side shows; the choice is there without it.
                    kettuCommands = runCatching {
                        host.client.marketplace().mcp
                            .filterNot { server -> server.spec.inputs.any { it.secret } }
                            .associate { it.name to it.spec.commandLine }
                    }.getOrDefault(emptyMap())
                    drifts = list
                }
                is TerminalSheetAction.Backups -> backups = host.client.mcpTerminalBackups(targetRow.target)
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load terminal plan") }
        loading = false
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = when (action) {
                    is TerminalSheetAction.TurnOn -> YuyuStrings.tf("Use Kettu's servers in %@", displayName)
                    is TerminalSheetAction.TurnOff -> YuyuStrings.tf("Turn off for %@", displayName)
                    is TerminalSheetAction.ResolveDrift -> YuyuStrings.tf("Resolve changes in %@", displayName)
                    is TerminalSheetAction.Backups -> YuyuStrings.tf("%@ backups", displayName)
                },
                style = YuyuType.navTitle,
                color = colors.ink,
            )

            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")

            if (loading) {
                MarketLoadingCard(YuyuStrings.t("Checking configuration…"))
            } else {
                when (action) {
                    is TerminalSheetAction.TurnOn -> {
                        val plan = onPlan?.takeIf { it.target == targetRow.target }
                        if (plan != null) {
                            Text(
                                text = YuyuStrings.t("Kettu backs up the original config first, imports own servers into Kettu's library, and writes lightweight bridge entries with no plaintext secrets."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            if (plan.imports.isNotEmpty()) {
                                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                                    Text(text = YuyuStrings.tf("Imports first (%lld)", plan.imports.size), style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold), color = colors.ink)
                                    Spacer(Modifier.height(4.dp))
                                    plan.imports.forEach { imp ->
                                        val command = if (imp.keys) YuyuStrings.t("has a key") else visibleRequestText(imp.command)
                                        Text(text = "• ${visibleRequestText(imp.name)}: $command", style = YuyuType.code, color = colors.ink2)
                                    }
                                }
                            }
                            if (plan.entries.isNotEmpty()) {
                                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                                    Text(text = YuyuStrings.tf("Bridge entries (%lld)", plan.entries.size), style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold), color = colors.ink)
                                    Spacer(Modifier.height(4.dp))
                                    Text(text = plan.entries.joinToString(", ") { it.name }, style = YuyuType.facts, color = colors.ink2)
                                }
                            }
                            val folds = remember(host, action, plan) { RequestFolds() }
                            TerminalPlanReview(folds) { showAll, interceptApply ->
                                plan.files.forEach { file ->
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(text = visibleRequestText(file.path), style = YuyuType.code, color = colors.ink3)
                                        if (plan.imports.none { it.keys }) {
                                            CompactDiffPreview(
                                                remember(file) { LineDiff.compute(file.before, file.after, context = 2) },
                                            )
                                        }
                                    }
                                }
                                val applying = remember { mutableStateOf(false) }
                                YuyuButton(
                                    text = when {
                                        applying.value -> YuyuStrings.t("Applying…")
                                        showAll -> YuyuStrings.t("Show all")
                                        else -> YuyuStrings.t("Turn on")
                                    },
                                    enabled = !applying.value,
                                    modifier = Modifier.fillMaxWidth(),
                                    onClick = scope.terminalPlanClick(applying, interceptApply, {
                                        host.client.mcpTerminalOn(targetRow.target, plan.id)
                                    }) { result ->
                                        result.onSuccess {
                                            app.showToast(YuyuStrings.tf("%@ now uses Kettu’s servers", displayName))
                                            onCompleted()
                                        }.onFailure { error = it.message?.ifBlank { null } ?: YuyuStrings.t("Something went wrong") }
                                    },
                                )
                            }
                        }
                    }

                    is TerminalSheetAction.TurnOff -> {
                        val plan = offPlan?.takeIf { it.target == targetRow.target }
                        if (plan != null) {
                            Text(
                                text = YuyuStrings.tf(
                                    "Removes %lld Kettu bridge entries and restores %lld original entries.",
                                    plan.removed.size,
                                    plan.back.size,
                                ),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                                Text(text = targetRow.file, style = YuyuType.code, color = colors.ink3)
                                plan.removed.forEach { name ->
                                    Text(text = "− $name", style = YuyuType.code, color = colors.removed)
                                }
                                plan.back.forEach { entry ->
                                    // A key is never shown; the line then says only that the entry comes back.
                                    val command = entry.command.takeIf { !entry.keys && it.isNotBlank() }?.let(::visibleRequestText)
                                    Text(
                                        text = listOfNotNull("+ ${visibleRequestText(entry.name)}", command).joinToString(": "),
                                        style = YuyuType.code,
                                        color = colors.added,
                                    )
                                }
                            }
                            YuyuButton(
                                text = if (busy) YuyuStrings.t("Restoring…") else YuyuStrings.t("Turn off & restore"),
                                style = YuyuButtonStyle.Danger,
                                enabled = !busy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            host.client.mcpTerminalOff(targetRow.target)
                                            app.showToast(YuyuStrings.tf("%@ uses its own servers again", displayName))
                                            onCompleted()
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                        }
                    }

                    is TerminalSheetAction.ResolveDrift -> {
                        Text(
                            text = YuyuStrings.tf(
                                "In %@, entries Kettu wrote were changed outside Kettu. Kettu won’t change them back on its own.",
                                targetRow.file,
                            ),
                            style = YuyuType.facts,
                            color = colors.ink2,
                        )
                        drifts.forEach { d ->
                            McpDriftCard(
                                drift = d,
                                agent = displayName,
                                isApp = McpTerminalApps.appOf(targetRow.target) != null,
                                kettuCommand = kettuCommands[d.name],
                                picked = driftChoices[d.name],
                                onPick = { driftChoices[d.name] = it },
                            )
                        }
                        Text(
                            text = YuyuStrings.t("Kettu backs up the file again before it writes."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        YuyuButton(
                            text = if (busy) YuyuStrings.t("Applying…") else YuyuStrings.t("Apply choices"),
                            enabled = !busy && drifts.areDecided(driftChoices),
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                busy = true
                                scope.launch {
                                    runCatching {
                                        host.client.mcpTerminalResolve(targetRow.target, driftChoices.toMap())
                                        app.showToast(YuyuStrings.t("Changes resolved"))
                                        onCompleted()
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                    }

                    is TerminalSheetAction.Backups -> {
                        if (backups.isEmpty()) {
                            Text(text = YuyuStrings.t("No backups saved yet."), style = YuyuType.facts, color = colors.ink3)
                        } else {
                            backups.forEach { bk ->
                                YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = if (bk.first) YuyuStrings.t("Before takeover") else bk.reason,
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = "${formatRelativeMillis(bk.at)} · ${YuyuStrings.tf("%lld servers", bk.servers)}",
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                        YuyuButton(
                                            text = YuyuStrings.t("Restore"),
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            enabled = !busy,
                                            onClick = {
                                                busy = true
                                                scope.launch {
                                                    runCatching {
                                                        host.client.mcpTerminalRestore(targetRow.target, bk.id)
                                                        app.showToast(YuyuStrings.tf("%@ restored", displayName))
                                                        onCompleted()
                                                    }.onFailure { error = it.message }
                                                    busy = false
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
        }
    }
}

@Composable
internal fun TerminalPlanReview(
    folds: RequestFolds,
    content: @Composable (showAll: Boolean, interceptApply: () -> Boolean) -> Unit,
) {
    // A different plan can have identical diffs. Reset the previews' own expansion state too.
    key(folds) {
        val showAll = folds.any
        // Expanding the last diff by hand unregisters it without calling openAll. Start the same pause.
        var wasFolded by remember(folds.openedCount) { mutableStateOf(false) }
        SideEffect {
            if (wasFolded && !showAll) folds.openAll()
            wasFolded = showAll
        }
        RequestFoldsScope(folds) {
            // A tap on a still-visible "Show all" must never apply, even between recompositions.
            content(showAll) { folds.interceptAllow(allows = true) || showAll }
        }
    }
}

internal fun CoroutineScope.terminalPlanClick(
    applying: MutableState<Boolean>,
    interceptApply: () -> Boolean,
    send: suspend () -> Unit,
    onResult: (Result<Unit>) -> Unit,
): () -> Unit = click@{
    if (applying.value || interceptApply()) return@click
    applying.value = true
    launch {
        // A successful reply can arrive a frame before the button disappears.
        val result = runCatching { send() }.onFailure { applying.value = false }
        onResult(result)
    }
}

internal fun installKeysError(title: String): String =
    YuyuStrings.tf("%@ is installed, but its keys weren't saved: %@", title, YuyuStrings.t("Try again"))

internal fun installKeysNotice(title: String): String =
    YuyuStrings.tf(
        "%@ is installed, but its keys weren't saved: %@",
        title,
        YuyuStrings.t("Manage server") + " → " + YuyuStrings.t("Set up keys"),
    )

internal class McpInstallFields(
    private val install: MarketServerInstall,
    private val busy: () -> Boolean,
    private val committed: () -> Boolean = { false },
) {
    val canChooseAgents: Boolean get() = !busy() && !install.registered

    fun canEdit(input: BundleInput): Boolean =
        !busy() && ((!committed() && !install.registered) || (!input.args && input.env != null))
}
