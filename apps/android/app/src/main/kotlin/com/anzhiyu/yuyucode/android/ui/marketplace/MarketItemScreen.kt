package com.anzhiyu.yuyucode.android.ui.marketplace

import android.net.Uri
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemePreviewColors
import com.anzhiyu.yuyucode.android.theme.ThemeStore
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.addCommunityWorkflow
import com.anzhiyu.yuyucode.kit.client.addSkill
import com.anzhiyu.yuyucode.kit.client.bundleCancel
import com.anzhiyu.yuyucode.kit.client.bundlePrepare
import com.anzhiyu.yuyucode.kit.client.communityListing
import com.anzhiyu.yuyucode.kit.client.communityWorkflow
import com.anzhiyu.yuyucode.kit.client.discardPlugin
import com.anzhiyu.yuyucode.kit.client.editMarketServers
import com.anzhiyu.yuyucode.kit.client.inspectPlugin
import com.anzhiyu.yuyucode.kit.client.marketCatalog
import com.anzhiyu.yuyucode.kit.client.marketConnect
import com.anzhiyu.yuyucode.kit.client.marketConnections
import com.anzhiyu.yuyucode.kit.client.marketSkills
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.plugins
import com.anzhiyu.yuyucode.kit.client.reportCommunity
import com.anzhiyu.yuyucode.kit.client.setMarketKeys
import com.anzhiyu.yuyucode.kit.client.setMarketSkills
import com.anzhiyu.yuyucode.kit.client.skillFiles
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.model.CatalogServer
import com.anzhiyu.yuyucode.kit.model.CatalogSkill
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.CommunityItem
import com.anzhiyu.yuyucode.kit.model.CommunityListing
import com.anzhiyu.yuyucode.kit.model.CommunityWorkflow
import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.YuyuThemeMode
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketThemeSummary
import com.anzhiyu.yuyucode.kit.model.MarketVersion
import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.PluginPlan
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.SkillFilesResult
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry

/** MCP 服务器安装与 OAuth 登录流弹窗阶段模型（配置 -> 确认/等待浏览器或设备码 -> 就绪）。 */
internal sealed interface McpInstallFlowStage {
    data class Configure(
        val serverId: String,
        val title: String,
        val source: String,
        val version: String?,
        val spec: McpSpec,
        val website: String?,
    ) : McpInstallFlowStage

    /** 已安装浏览器 OAuth 服务的重新登录确认页（主按钮为“在 <电脑> 上继续”）。 */
    data class ConfirmSignIn(
        val serverId: String,
        val title: String,
        val domain: String,
        val agentSummary: String,
        val isExpired: Boolean = false,
    ) : McpInstallFlowStage

    data class WaitingBrowser(
        val serverId: String,
        val title: String,
        val loginId: String,
        val authUrl: String,
        val domain: String,
        val agentSummary: String,
        /** 主机是否已自动拉起本地浏览器（`true` 已打开，`false` 无头/失败，`null` 旧宿主未返回）。 */
        val openedOnHost: Boolean? = null,
        /** `true` 表示首次安装流程，`false` 表示已安装服务的重新登录流程。 */
        val isInstallFlow: Boolean = true,
    ) : McpInstallFlowStage

    data class WaitingDevice(
        val serverId: String,
        val title: String,
        val device: ConnectStart.Device,
        val domain: String,
    ) : McpInstallFlowStage

    data class Ready(
        val serverId: String,
        val title: String,
        val account: String?,
        val agentSummary: String,
        val tryPrompt: String,
    ) : McpInstallFlowStage
}

/**
 * Full-screen pre-install Marketplace item page for MCP servers, Skills, Workflows, and Plugins.
 * Follows the single-column mobile hierarchy: hero -> Install + target computer -> description ->
 * 3-column facts strip -> Before you install -> kind-specific content -> Publisher.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MarketItemScreen(
    app: AppModel,
    host: HostModel,
    itemKind: String,
    itemId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val appState by app.state.collectAsState()
    var targetHostId by remember(host.id) { mutableStateOf(host.id) }
    val activeHost = appState.hosts.firstOrNull { it.id == targetHostId } ?: host
    val state by activeHost.state.collectAsState()
    // Dispose the old preview, file sheets and pending installs together on account changes.
    key(state.marketRoutes) {
        MarketItemContent(app, activeHost, itemKind, itemId, onBack, onNavigate) { targetHostId = it.id }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MarketItemContent(
    app: AppModel,
    activeHost: HostModel,
    itemKind: String,
    itemId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onSelectHost: (HostModel) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val appState by app.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val hostUi by activeHost.state.collectAsState()
    val routes = hostUi.marketRoutes

    var server by remember(activeHost.id, itemKind, itemId) {
        mutableStateOf(if (itemKind == "server") routes.getServer(activeHost.id, itemId) else null)
    }
    var skill by remember(activeHost.id, itemKind, itemId) {
        mutableStateOf(if (itemKind == "skill") routes.getSkill(activeHost.id, itemId) else null)
    }
    var communityItem by remember(activeHost.id, itemKind, itemId) {
        mutableStateOf(if (itemKind == "community") routes.getCommunity(activeHost.id, itemId) else null)
    }
    var communityDetail by remember(activeHost.id, itemKind, itemId) { mutableStateOf<CommunityListing?>(null) }
    var workflowPreview by remember(activeHost.id, itemKind, itemId) { mutableStateOf<CommunityWorkflow?>(null) }
    var skillFilesData by remember(activeHost.id, itemKind, itemId) { mutableStateOf<SkillFilesResult?>(null) }
    var expandSkillMd by remember { mutableStateOf(false) }

    var settings by remember(activeHost.id) { mutableStateOf(MarketSettings()) }
    var installedPlugins by remember(activeHost.id) { mutableStateOf<List<InstalledYuyuPlugin>>(emptyList()) }
    var workflows by remember(activeHost.id) { mutableStateOf<List<WorkflowEntry>>(emptyList()) }

    var loading by remember(activeHost.id, itemKind, itemId) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var showMoreMenu by remember { mutableStateOf(false) }
    var showHostPicker by remember { mutableStateOf(false) }
    var showReportDialog by remember { mutableStateOf(false) }
    var reportText by remember { mutableStateOf("") }
    var reporting by remember { mutableStateOf(false) }
    var confirmUrl by remember { mutableStateOf<String?>(null) }

    var installFlowStage by remember { mutableStateOf<McpInstallFlowStage?>(null) }
    var bundlePlan by remember { mutableStateOf<Pair<CommunityItem, BundlePlan>?>(null) }
    var pluginPlan by remember { mutableStateOf<PluginPlan?>(null) }
    var snackbarState by remember { mutableStateOf<Pair<String, (() -> Unit)?>?>(null) }
    var showSkillAgentsSheet by remember { mutableStateOf<String?>(null) }
    var themeConflict by remember { mutableStateOf<ThemeConflictPrompt?>(null) }
    val themeStore = app.themeStore
    val themeState by themeStore.state.collectAsState()

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            settings = runCatching { activeHost.client.marketplace() }.getOrDefault(settings)
            installedPlugins = runCatching { activeHost.client.plugins() }.getOrDefault(emptyList())
            workflows = runCatching { activeHost.client.workflows() }.getOrDefault(emptyList())
            runCatching { themeStore.refresh(activeHost) }
            when (itemKind) {
                "server" -> {
                    if (server == null) {
                        val cat = runCatching { activeHost.client.marketCatalog() }.getOrNull()
                        server = cat?.sections.orEmpty().flatMap { it.items }.firstOrNull { it.id == itemId }
                    }
                }
                "skill" -> {
                    if (skill == null) {
                        val skCat = runCatching { activeHost.client.marketSkills() }.getOrNull()
                        skill = skCat?.catalog.orEmpty().firstOrNull { it.id == itemId }
                    }
                    if (settings.skills.any { it.id == itemId }) {
                        skillFilesData = runCatching { activeHost.client.skillFiles(itemId, kind = "installed") }.getOrNull()
                    }
                }
                "community" -> {
                    val detail = runCatching { activeHost.client.communityListing(itemId) }.getOrNull()
                    communityDetail = detail
                    val listed = detail as? CommunityListing.Listed
                    val effectiveKind = listed?.listing?.kind ?: communityItem?.kind
                    if (effectiveKind == "workflow") {
                        workflowPreview = runCatching { activeHost.client.communityWorkflow(itemId) }.getOrNull()
                    }
                    val keptSkillId = CommunityIds.kept(itemId)
                    if (effectiveKind == "skill" && settings.skills.any { it.id == keptSkillId }) {
                        skillFilesData = runCatching { activeHost.client.skillFiles(keptSkillId, kind = "installed") }.getOrNull()
                    }
                }
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load item") }
        loading = false
    }

    LaunchedEffect(activeHost.id, itemKind, itemId, hostUi.linkVisual == HostLinkVisual.Online) {
        if (hostUi.linkVisual == HostLinkVisual.Online) reload()
    }

    LaunchedEffect(snackbarState) {
        if (snackbarState != null) {
            delay(5000L)
            snackbarState = null
        }
    }

    // Resolve normalized fields across the three source kinds
    val listed = communityDetail as? CommunityListing.Listed
    val resolvedKindFilter = when {
        itemKind == "server" -> DiscoverKindFilter.Mcp
        itemKind == "skill" -> DiscoverKindFilter.Skills
        else -> when (listed?.listing?.kind ?: communityItem?.kind) {
            "agent-plugin", "plugin" -> DiscoverKindFilter.Plugins
            "skill" -> DiscoverKindFilter.Skills
            "mcp-server" -> DiscoverKindFilter.Mcp
            "workflow" -> DiscoverKindFilter.Workflows
            "theme" -> DiscoverKindFilter.Themes
            else -> DiscoverKindFilter.Plugins
        }
    }
    val title = when {
        server != null -> server!!.shownTitle(locale)
        skill != null -> skill!!.shownName(locale)
        listed != null -> listed.listing.shownName(locale)
        communityItem != null -> communityItem!!.shownName(locale)
        else -> itemId
    }
    val description = when {
        server != null -> server!!.shownDescription(locale)
        skill != null -> skill!!.shownDescription(locale)
        listed != null -> listed.listing.shownDescription(locale)
        communityItem != null -> communityItem!!.shownDescription(locale)
        else -> ""
    }
    val verified = when {
        server != null -> server!!.official
        skill != null -> skill!!.isOfficial || skill!!.isVerified
        listed != null -> listed.listing.official == true
        communityItem != null -> communityItem!!.official == true
        else -> false
    }
    val publisherHandle = listed?.listing?.handle ?: communityItem?.handle
    val publisherName = when {
        server != null -> server!!.publisher.ifBlank { "MCP Registry" }
        skill != null -> skill!!.publisher.ifBlank { YuyuStrings.t("Community") }
        else -> communityPublisherName(publisherHandle, verified)
    }
    val communityInstalls = if (!verified && itemKind == "community") {
        (listed?.listing?.installs ?: communityItem?.installs)?.takeIf { it > 0 }
    } else {
        null
    }
    val iconUrl = listed?.listing?.resolvedIcon ?: communityItem?.icon
    val siteUrl = server?.website?.takeIf { it.isNotBlank() } ?: server?.spec?.url
    val sourceRepoUrl = server?.repository?.takeIf { it.isNotBlank() }
        ?: skill?.repository?.takeIf { it.isNotBlank() }
    val websiteUrl = server?.website?.takeIf { it.isNotBlank() }
    val versionText = when {
        server != null -> server!!.version.ifBlank { null }
        skill != null -> skill!!.version?.take(7)
        listed != null -> listed.listing.version.ifBlank { null }
        communityItem != null -> communityItem!!.version?.ifBlank { null }
        else -> null
    }
    val updatedShort = when {
        server != null -> formatIsoShortDate(server!!.updated)
        listed != null -> formatIsoShortDate(listed.listing.updatedAt)
        communityItem != null -> formatIsoShortDate(communityItem!!.updatedAt)
        else -> null
    }

    val installedServer = server?.let { findInstalledServerMatch(it, settings.mcp) }
        ?: if (itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Mcp) {
            settings.mcp.firstOrNull { it.id == CommunityIds.kept(itemId) || it.id == itemId }
        } else {
            null
        }
    val installedSkill = when (itemKind) {
        "skill" -> settings.skills.firstOrNull { it.id == itemId }
        "community" -> if (resolvedKindFilter == DiscoverKindFilter.Skills) {
            settings.skills.firstOrNull { it.id == CommunityIds.kept(itemId) || it.id == itemId }
        } else {
            null
        }
        else -> null
    }
    val installedPlugin = if (itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Plugins) {
        val ci = communityItem
        installedPlugins.firstOrNull { p ->
            (p.source is PluginSource.Yuyu && (p.source as PluginSource.Yuyu).id == itemId) ||
                (ci != null && p.origin == "@${ci.handle}/${ci.slug}") ||
                p.id == itemId
        }
    } else {
        null
    }
    val installedWorkflow = if (itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Workflows) {
        workflows.firstOrNull { w ->
            (w.origin as? WorkflowOrigin.Community)?.listingId == itemId || w.id == CommunityIds.kept(itemId)
        }
    } else {
        null
    }
    val themeSummary: MarketThemeSummary? = listed?.listing?.theme ?: communityItem?.theme
    val themeImageUrl: String? = listed?.listing?.resolvedThemeImage ?: communityItem?.themeImage ?: themeSummary?.image?.url
    val installedTheme = if (itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Themes) {
        themeState.installedForListing(itemId)
    } else {
        null
    }
    val isThemeActive = installedTheme != null &&
        themeState.selectedId == installedTheme.id &&
        themeState.brokenActiveTheme == null
    val hasThemeUpdate = installedTheme != null &&
        !versionText.isNullOrBlank() &&
        installedTheme.marketplace?.version?.let { cur -> MarketVersion.compare(versionText, cur) > 0 } == true
    val isInstalled = installedServer != null || installedSkill != null || installedPlugin != null ||
        installedWorkflow != null || installedTheme != null

    val agentIds = remember(hostUi.agents) {
        hostUi.agents.map { it.id }.ifEmpty { listOf("claude-code", "codex") }
    }

    fun installThemeAction(update: Boolean, use: Boolean) {
        busy = true
        error = null
        scope.launch {
            runCatching {
                val res = themeStore.installMarketplace(
                    listingId = itemId,
                    host = activeHost,
                    update = update,
                    use = use,
                )
                when (res.status) {
                    "installed" -> {
                        app.showToast(
                            when {
                                update -> YuyuStrings.tf("Updated \"%@\"", title)
                                use -> YuyuStrings.tf("Installed \"%@\" and switched to it.", title)
                                else -> YuyuStrings.tf("Installed \"%@\"", title)
                            },
                        )
                    }
                    "conflict" -> res.token?.let { tok ->
                        themeConflict = ThemeConflictPrompt(
                            token = tok,
                            name = res.name ?: title,
                            installedName = res.installedName ?: res.name ?: title,
                        )
                    }
                    else -> error = res.error?.let { ThemeStore.describeThemeError(it) }
                        ?: YuyuStrings.t("Couldn't install theme")
                }
            }.onFailure { error = it.message ?: YuyuStrings.t("Couldn't install theme") }
            busy = false
        }
    }

    fun handleInstallPrimary() {
        if (resolvedKindFilter == DiscoverKindFilter.Themes) {
            when {
                installedTheme != null && hasThemeUpdate -> installThemeAction(update = true, use = false)
                installedTheme != null && !isThemeActive -> {
                    themeStore.select(installedTheme.id, host = activeHost)
                    app.showToast(YuyuStrings.tf("Switched to \"%@\"", installedTheme.theme.name))
                }
                installedTheme == null -> installThemeAction(update = false, use = true)
            }
            return
        }
        if (isInstalled) {
            when {
                installedServer != null -> onNavigate(AppRoute.McpServerDetail(activeHost.id, installedServer.id))
                installedPlugin != null -> onNavigate(AppRoute.PluginHome(activeHost.id, installedPlugin.id))
                installedWorkflow != null -> onNavigate(AppRoute.WorkflowDetail(activeHost.id, installedWorkflow.id))
                installedSkill != null -> onNavigate(AppRoute.MarketSkillDetail(activeHost.id, installedSkill.id))
            }
            return
        }
        when {
            // MCP from registry -> open 3-stage install sheet
            server != null -> {
                val srv = server!!
                installFlowStage = McpInstallFlowStage.Configure(
                    serverId = srv.id,
                    title = srv.shownTitle(locale),
                    source = "registry",
                    version = srv.version.ifBlank { null },
                    spec = srv.spec,
                    website = srv.website,
                )
            }
            // Catalog Skill -> one-tap install for all agents + Snackbar with Change
            skill != null -> {
                val sk = skill!!
                busy = true
                error = null
                scope.launch {
                    runCatching {
                        activeHost.client.addSkill(SkillSource.Catalog(sk.id))
                        activeHost.marketplaceState.markInstalledDirty()
                        reload()
                        snackbarState = YuyuStrings.tf("%@ is installed · all your agents can use it", sk.shownName(locale)) to {
                            showSkillAgentsSheet = sk.id
                        }
                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not install skill") }
                    busy = false
                }
            }
            // Community Skill -> one-tap install for all agents + Snackbar with Change
            itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Skills -> {
                busy = true
                error = null
                scope.launch {
                    runCatching {
                        activeHost.client.addSkill(SkillSource.Yuyu(itemId))
                        activeHost.marketplaceState.markInstalledDirty()
                        reload()
                        val keptId = CommunityIds.kept(itemId)
                        snackbarState = YuyuStrings.tf("%@ is installed · all your agents can use it", title) to {
                            showSkillAgentsSheet = keptId
                        }
                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not install skill") }
                    busy = false
                }
            }
            // Community Workflow -> one-tap install & approve + Snackbar
            itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Workflows -> {
                busy = true
                error = null
                scope.launch {
                    runCatching {
                        val addedWf = activeHost.client.addCommunityWorkflow(itemId, approve = true)
                        activeHost.marketplaceState.markInstalledDirty()
                        reload()
                        snackbarState = YuyuStrings.tf("%@ is installed · all your agents can use it", addedWf.name) to {
                            onNavigate(AppRoute.WorkflowDetail(activeHost.id, addedWf.id))
                        }
                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not install workflow") }
                    busy = false
                }
            }
            // Community MCP (bundle or server spec)
            itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Mcp -> {
                val ci = communityItem ?: listed?.listing?.let {
                    CommunityItem(id = it.id, handle = it.handle, slug = it.slug, name = it.name, kind = it.kind, description = it.description)
                }
                when {
                    listed?.bundle != null && ci != null -> {
                        busy = true
                        scope.launch {
                            runCatching {
                                val plan = activeHost.client.bundlePrepare(itemId)
                                bundlePlan = ci to plan
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    }
                    listed?.server != null -> {
                        val srv = listed.server!!
                        installFlowStage = McpInstallFlowStage.Configure(
                            serverId = CommunityIds.kept(itemId),
                            title = title,
                            source = "kettu",
                            version = listed.listing.version.ifBlank { null },
                            spec = srv.spec,
                            website = srv.website,
                        )
                    }
                    else -> error = YuyuStrings.t("This MCP server cannot be installed on this computer.")
                }
            }
            // Community Plugin -> inspect first, then confirm permissions
            itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Plugins -> {
                busy = true
                error = null
                scope.launch {
                    runCatching {
                        val plan = activeHost.client.inspectPlugin(PluginSource.Yuyu(itemId))
                        pluginPlan = plan
                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not prepare plugin") }
                    busy = false
                }
            }
        }
    }

    val canReport = itemKind == "community" && listed?.listing?.mine != true
    val canAddWorkflow = itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Workflows &&
        installedWorkflow == null
    val canAddTheme = itemKind == "community" && resolvedKindFilter == DiscoverKindFilter.Themes &&
        installedTheme == null
    val hasMenuItems = websiteUrl != null || sourceRepoUrl != null || canReport || canAddWorkflow || canAddTheme
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            MarketTopBar(
                title = "",
                onBack = onBack,
                showDivider = false,
                trailing = {
                    if (hasMenuItems) Box {
                        MarketIconButton(
                            icon = YuyuIcon.More,
                            onClick = { showMoreMenu = true },
                        )
                        DropdownMenu(
                            expanded = showMoreMenu,
                            onDismissRequest = { showMoreMenu = false },
                            containerColor = colors.raised,
                        ) {
                            if (canAddTheme) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Install without switching"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Download, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showMoreMenu = false
                                        installThemeAction(update = false, use = false)
                                    },
                                )
                            }
                            if (canAddWorkflow) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Add without approving"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Plus, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showMoreMenu = false
                                        scope.launch {
                                            busy = true
                                            error = null
                                            runCatching {
                                                activeHost.client.addCommunityWorkflow(itemId, approve = false)
                                                activeHost.marketplaceState.markInstalledDirty()
                                                reload()
                                                app.showToast(YuyuStrings.t("Workflow added"))
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                            if (websiteUrl != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Open website"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Globe, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showMoreMenu = false
                                        confirmUrl = websiteUrl
                                    },
                                )
                            }
                            if (sourceRepoUrl != null) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Source code"), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.SourceCode, size = 18.dp, tint = colors.ink2) },
                                    onClick = {
                                        showMoreMenu = false
                                        confirmUrl = sourceRepoUrl
                                    },
                                )
                            }
                            if (canReport) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Report a problem"), color = colors.dangerStrong) },
                                    leadingIcon = { YuyuIconView(YuyuIcon.Flag, size = 18.dp, tint = colors.dangerStrong) },
                                    onClick = {
                                        showMoreMenu = false
                                        showReportDialog = true
                                    },
                                )
                            }
                        }
                    }
                },
            )

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 84.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                if (!error.isNullOrBlank()) {
                    item(key = "item_error") { MarketBanner(text = error!!, tone = "danger") }
                }

                // External links can arrive without a cached Discover row, or just as the computer disconnects.
                if (itemKind == "community" && communityItem == null && communityDetail == null &&
                    (!loading || hostUi.linkVisual != HostLinkVisual.Online)
                ) {
                    item(key = "listing_unreadable") {
                        MarketBanner(text = YuyuStrings.t("Couldn't read this listing"), tone = "warn")
                    }
                    return@LazyColumn
                }

                if (loading && server == null && skill == null && communityItem == null && listed == null) {
                    item(key = "item_loading") { MarketLoadingCard(YuyuStrings.t("Loading details…")) }
                    return@LazyColumn
                }

                if (communityDetail is CommunityListing.TakenDown || communityDetail is CommunityListing.Gone) {
                    item(key = "item_unavailable") {
                        MarketBanner(text = YuyuStrings.t("This listing is no longer available."), tone = "warn")
                    }
                }

                // 1. Hero block
                item(key = "item_hero") {
                    val quietTile = iconUrl.isNullOrBlank() && siteUrl.isNullOrBlank()
                    Column(modifier = Modifier.padding(horizontal = 4.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            if (resolvedKindFilter == DiscoverKindFilter.Themes) {
                                ThemeCardSwatch(
                                    light = ThemePreviewColors.from(themeSummary, dark = false),
                                    dark = ThemePreviewColors.from(themeSummary, dark = true),
                                    pinnedMode = themeSummary?.pinnedMode,
                                    imageUrl = themeImageUrl,
                                    size = 72.dp,
                                    cornerRadius = 18.dp,
                                )
                            } else {
                                MarketIconTile(
                                    title = title,
                                    iconUrl = iconUrl,
                                    siteUrl = siteUrl,
                                    fallbackIcon = kindFallbackIcon(resolvedKindFilter),
                                    size = 72.dp,
                                    cornerRadius = 18.dp,
                                    accentBackground = if (quietTile) colors.subtle else colors.card,
                                    accentTint = if (quietTile) colors.ink2 else colors.ink,
                                    useInitialFallback = false,
                                )
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(
                                    text = title,
                                    style = YuyuType.pageTitle.copy(fontSize = 24.sp, fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = publisherName,
                                        style = YuyuType.facts.copy(fontSize = 14.sp),
                                        color = colors.ink2,
                                    )
                                    if (verified) {
                                        MarketOfficialBadge(size = 14.dp)
                                    }
                                    val restMeta = buildList {
                                        add(kindDisplayLabel(resolvedKindFilter))
                                        communityInstalls?.let { n ->
                                            add(YuyuStrings.tf("%@ installs", formatCompactInstalls(n)))
                                        }
                                    }.joinToString(" · ")
                                    Text(
                                        text = "· $restMeta",
                                        style = YuyuType.facts.copy(fontSize = 14.sp),
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }

                        Spacer(Modifier.height(16.dp))

                        val primaryLabel = when {
                            resolvedKindFilter == DiscoverKindFilter.Themes && isThemeActive ->
                                YuyuStrings.t("Active on this device")
                            resolvedKindFilter == DiscoverKindFilter.Themes && installedTheme != null && hasThemeUpdate ->
                                YuyuStrings.t("Update")
                            resolvedKindFilter == DiscoverKindFilter.Themes && installedTheme != null ->
                                YuyuStrings.t("Use")
                            resolvedKindFilter == DiscoverKindFilter.Themes ->
                                YuyuStrings.t("Install and use")
                            isInstalled -> YuyuStrings.t("Installed")
                            else -> YuyuStrings.t("Install")
                        }
                        val primaryVariant = when {
                            resolvedKindFilter == DiscoverKindFilter.Themes && isThemeActive -> MarketPillButtonVariant.Tonal
                            resolvedKindFilter == DiscoverKindFilter.Themes -> MarketPillButtonVariant.Primary
                            isInstalled -> MarketPillButtonVariant.Tonal
                            else -> MarketPillButtonVariant.Primary
                        }
                        val primaryIcon = when {
                            resolvedKindFilter == DiscoverKindFilter.Themes && isThemeActive -> YuyuIcon.Check
                            resolvedKindFilter != DiscoverKindFilter.Themes && isInstalled -> YuyuIcon.Check
                            else -> null
                        }
                        val primaryEnabled = communityDetail !is CommunityListing.TakenDown &&
                            communityDetail !is CommunityListing.Gone &&
                            !(resolvedKindFilter == DiscoverKindFilter.Themes && isThemeActive)
                        MarketPillButton(
                            text = primaryLabel,
                            variant = primaryVariant,
                            icon = primaryIcon,
                            loading = busy,
                            enabled = primaryEnabled,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { handleInstallPrimary() },
                        )

                        Spacer(Modifier.height(8.dp))

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(
                                    if (appState.hosts.size >= 2) Modifier.clickable { showHostPicker = true } else Modifier,
                                )
                                .padding(vertical = 2.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Laptop, size = 15.dp, tint = colors.ink2)
                            Spacer(Modifier.width(5.dp))
                            Text(
                                text = YuyuStrings.tf("Installs on %@", hostUi.name),
                                style = YuyuType.facts.copy(fontSize = 13.sp),
                                color = colors.ink2,
                            )
                        }

                        if (description.isNotBlank()) {
                            Spacer(Modifier.height(14.dp))
                            Text(
                                text = description,
                                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 22.sp),
                                color = colors.ink,
                            )
                        }
                    }
                }

                // 1.5 Theme interactive Light/Dark preview, live options (when installed), and amber contrast warning
                if (resolvedKindFilter == DiscoverKindFilter.Themes && themeSummary != null) {
                    item(key = "item_theme_preview") {
                        ThemeDetailPreviewCard(
                            summary = themeSummary,
                            imageUrl = themeImageUrl,
                        )
                    }
                    if (installedTheme != null && !installedTheme.theme.options.isNullOrEmpty()) {
                        item(key = "item_theme_options") {
                            val currentMode = installedTheme.theme.pinnedMode
                                ?: if (colors.isDark) YuyuThemeMode.DARK else YuyuThemeMode.LIGHT
                            ThemeOptionsSection(
                                installed = installedTheme,
                                storedValues = themeState.optionValuesFor(installedTheme.id),
                                locale = locale,
                                previewMode = currentMode,
                                onSetOption = { optionId, value ->
                                    themeStore.setThemeOption(installedTheme.id, optionId, value)
                                },
                                onReset = {
                                    themeStore.resetThemeOptions(installedTheme.id)
                                },
                            )
                        }
                    }
                    if (themeSummary.totalContrastIssues > 0) {
                        item(key = "item_theme_contrast_warn") {
                            ThemeContrastWarningBanner(summary = themeSummary)
                        }
                    }
                }

                // 2. 3-column Facts strip
                item(key = "item_facts") {
                    ItemFactsStrip(
                        kindFilter = resolvedKindFilter,
                        agentIds = agentIds,
                        server = server ?: listed?.server,
                        skill = skill,
                        workflowPreview = workflowPreview,
                        fallbackSteps = communityItem?.steps.orEmpty(),
                        fallbackWaits = communityItem?.waits.orEmpty(),
                        adds = listed?.listing?.adds ?: communityItem?.adds,
                        themeSummary = themeSummary,
                        version = versionText,
                        updatedShort = updatedShort,
                    )
                }

                // 3. Before you install box (placed immediately after facts on phones)
                item(key = "item_before_install") {
                    val beforeRows = buildBeforeYouInstallRows(
                        kindFilter = resolvedKindFilter,
                        title = title,
                        hostName = hostUi.name,
                        server = server ?: listed?.server,
                        skill = skill,
                        workflowPreview = workflowPreview,
                        fallbackWaits = communityItem?.waits.orEmpty(),
                        adds = listed?.listing?.adds ?: communityItem?.adds,
                        themeSummary = themeSummary,
                    )
                    if (beforeRows.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            MarketGroupHeader(title = YuyuStrings.t("Before you install"))
                            MarketGroupedCard {
                                beforeRows.forEachIndexed { idx, row ->
                                    if (idx > 0) MarketCardDivider(startIndent = 60.dp)
                                    BeforeInstallRowItem(row = row)
                                }
                            }
                        }
                    }
                }

                // 4. Kind-specific main sections
                when (resolvedKindFilter) {
                    DiscoverKindFilter.Workflows -> {
                        item(key = "item_workflow_flow") {
                            WorkflowPreInstallFlowSection(
                                preview = workflowPreview,
                                fallbackSteps = communityItem?.steps.orEmpty(),
                                fallbackWaits = communityItem?.waits.orEmpty(),
                                locale = locale,
                            )
                        }
                    }
                    DiscoverKindFilter.Plugins -> {
                        val adds = listed?.listing?.adds ?: communityItem?.adds
                        if (!adds.isNullOrEmpty()) {
                            item(key = "item_plugin_adds") {
                                PluginPreInstallAddsAndCommands(adds = adds)
                            }
                        }
                    }
                    DiscoverKindFilter.Skills -> {
                        val files = skillFilesData
                        if (files != null && files.skillMd.isNotBlank()) {
                            item(key = "item_skill_md") {
                                SkillInstructionsPreviewSection(
                                    files = files,
                                    expanded = expandSkillMd,
                                    onToggleExpand = { expandSkillMd = !expandSkillMd },
                                )
                            }
                        }
                    }
                    DiscoverKindFilter.Themes -> {
                        if (themeSummary != null && themeSummary.knownParts.isNotEmpty()) {
                            item(key = "item_theme_parts") {
                                ThemeIncludedPartsSection(summary = themeSummary)
                            }
                        }
                    }
                    else -> Unit
                }

                // 5. About section (when distinct long-form documentation exists)
                val about = listed?.listing?.shownAbout(locale)?.takeIf { it.text != description.trim() }
                if (about != null) {
                    item(key = "item_about") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            MarketGroupHeader(
                                title = YuyuStrings.t("About"),
                                trailing = if (about.englishFallback) {
                                    { MarketEnglishOriginalTag() }
                                } else {
                                    null
                                },
                            )
                            Box(modifier = Modifier.padding(horizontal = 4.dp)) {
                                YuyuMarkdown(
                                    markdown = about.text,
                                    modifier = Modifier.fillMaxWidth(),
                                    onLinkClick = { confirmUrl = it },
                                )
                            }
                        }
                    }
                }

                // 6. Publisher card
                item(key = "item_publisher") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketGroupHeader(title = YuyuStrings.t("Publisher"))
                        MarketGroupedCard {
                            var rowIndex = 0
                            // Publisher profile row
                            val canOpenPublisher = !publisherHandle.isNullOrBlank()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .then(
                                        if (canOpenPublisher) {
                                            Modifier.clickable {
                                                onNavigate(AppRoute.MarketPublisher(activeHost.id, publisherHandle!!))
                                            }
                                        } else {
                                            Modifier
                                        },
                                    )
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                MarketIconTile(
                                    title = publisherName,
                                    iconUrl = iconUrl,
                                    siteUrl = siteUrl,
                                    fallbackIcon = kindFallbackIcon(resolvedKindFilter),
                                    size = 30.dp,
                                    cornerRadius = 8.dp,
                                    useInitialFallback = true,
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Text(
                                            text = publisherName,
                                            style = YuyuType.body.copy(fontSize = 15.sp),
                                            color = colors.ink,
                                        )
                                        if (verified) MarketOfficialBadge(size = 14.dp)
                                    }
                                    val subLine = when {
                                        !publisherHandle.isNullOrBlank() -> "@$publisherHandle"
                                        skill?.repository?.isNotBlank() == true -> skill!!.repository.removePrefix("https://github.com/")
                                        else -> null
                                    }
                                    if (!subLine.isNullOrBlank() && subLine != publisherName) {
                                        Text(
                                            text = subLine,
                                            style = YuyuType.facts.copy(fontSize = 13.sp),
                                            color = colors.ink2,
                                        )
                                    }
                                }
                                if (canOpenPublisher) {
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                }
                            }
                            rowIndex++

                            if (websiteUrl != null) {
                                MarketCardDivider(startIndent = 16.dp)
                                val displayHost = runCatching { Uri.parse(websiteUrl).host }.getOrNull() ?: websiteUrl
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { confirmUrl = websiteUrl }
                                        .padding(horizontal = 16.dp, vertical = 14.dp),
                                ) {
                                    Text(
                                        text = displayHost,
                                        style = YuyuType.body.copy(fontSize = 15.sp),
                                        color = colors.control,
                                    )
                                }
                                rowIndex++
                            }

                            if (sourceRepoUrl != null) {
                                MarketCardDivider(startIndent = 16.dp)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { confirmUrl = sourceRepoUrl }
                                        .padding(horizontal = 16.dp, vertical = 14.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Source code"),
                                        style = YuyuType.body.copy(fontSize = 15.sp),
                                        color = colors.control,
                                    )
                                }
                                rowIndex++
                            }

                            if (itemKind == "community" && listed?.listing?.mine != true) {
                                MarketCardDivider(startIndent = 16.dp)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { showReportDialog = true }
                                        .padding(horizontal = 16.dp, vertical = 14.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Report a problem"),
                                        style = YuyuType.body.copy(fontSize = 15.sp),
                                        color = colors.control,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Bottom Snackbar after one-tap Skill/Workflow install
        snackbarState?.let { (msg, onAction) ->
            MarketSnackbarBar(
                message = msg,
                actionLabel = if (onAction != null) YuyuStrings.t("Change") else null,
                onAction = {
                    val act = onAction
                    snackbarState = null
                    act?.invoke()
                },
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }
    }

    // 3-stage MCP install modal sheet
    installFlowStage?.let { stage ->
        MarketMcpInstallFlowSheet(
            app = app,
            hosts = appState.hosts,
            activeHost = activeHost,
            onSwitchHost = onSelectHost,
            stage = stage,
            currentServers = settings.mcp,
            onStageChange = { installFlowStage = it },
            onSettingsUpdated = {
                settings = it
                activeHost.marketplaceState.markInstalledDirty()
            },
            onDismiss = { installFlowStage = null },
            onTryInNewSession = { prompt ->
                installFlowStage = null
                onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = activeHost.id, draft = prompt)))
            },
        )
    }

    // Bundle (.mcpb) form sheet
    bundlePlan?.let { (ci, plan) ->
        BundleConfigSheet(
            host = activeHost,
            item = ci,
            plan = plan,
            currentServers = settings.mcp,
            onDismiss = {
                bundlePlan = null
                plan.token?.let { t -> scope.launch { runCatching { activeHost.client.bundleCancel(t) } } }
            },
            onInstalled = { updated ->
                bundlePlan = null
                settings = updated
                activeHost.marketplaceState.markInstalledDirty()
                app.showToast(YuyuStrings.tf("%@ installed", ci.name))
                scope.launch { reload() }
            },
        )
    }

    // Plugin permission consent sheet
    pluginPlan?.let { plan ->
        PluginInstallPlanSheet(
            host = activeHost,
            plan = plan,
            onDismiss = {
                pluginPlan = null
                scope.launch { runCatching { activeHost.client.discardPlugin(plan.token) } }
            },
            onInstalled = { installed ->
                pluginPlan = null
                activeHost.marketplaceState.markInstalledDirty()
                app.showToast(YuyuStrings.t("Plugin installed"))
                scope.launch { reload() }
                onNavigate(AppRoute.PluginHome(activeHost.id, installed.id))
            },
        )
    }

    themeConflict?.let { conflict ->
        ThemeConflictDialog(
            conflict = conflict,
            onConfirmReplace = {
                themeConflict = null
                busy = true
                scope.launch {
                    runCatching {
                        val res = themeStore.replaceConflict(
                            token = conflict.token,
                            host = activeHost,
                            activate = true,
                        )
                        if (res.status == "installed") {
                            app.showToast(YuyuStrings.tf("Installed \"%@\" and switched to it.", conflict.name))
                        } else {
                            error = res.error?.let { ThemeStore.describeThemeError(it) }
                                ?: YuyuStrings.t("Couldn't replace this theme.")
                        }
                    }.onFailure { error = it.message }
                    busy = false
                }
            },
            onDismiss = { themeConflict = null },
        )
    }

    // Quick agent selector sheet triggered from the Skill install Snackbar "Change" action
    showSkillAgentsSheet?.let { skId ->
        val currentSkill = settings.skills.firstOrNull { it.id == skId }
        if (currentSkill != null) {
            SkillAgentsChoiceSheet(
                host = activeHost,
                skillName = currentSkill.name,
                currentAgents = currentSkill.agents,
                onDismiss = { showSkillAgentsSheet = null },
                onSave = { nextAgents ->
                    showSkillAgentsSheet = null
                    scope.launch {
                        runCatching {
                            val updatedList = settings.skills.map {
                                if (it.id == skId) it.copy(agents = nextAgents) else it
                            }
                            settings = activeHost.client.setMarketSkills(updatedList)
                            activeHost.marketplaceState.markInstalledDirty()
                            app.showToast(YuyuStrings.t("Saved"))
                        }.onFailure { error = it.message }
                    }
                },
            )
        }
    }

    if (showHostPicker) {
        MarketHostSwitchSheet(
            hosts = appState.hosts,
            selectedHostId = activeHost.id,
            onSelect = onSelectHost,
            onDismiss = { showHostPicker = false },
        )
    }

    if (showReportDialog && itemKind == "community") {
        AlertDialog(
            onDismissRequest = { showReportDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Report a problem: %@", title), style = YuyuType.navTitle, color = colors.ink) },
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
                                activeHost.client.reportCommunity(itemId, reportText.trim())
                                app.showToast(YuyuStrings.t("Report sent"))
                                reportText = ""
                                showReportDialog = false
                            }.onFailure { error = it.message ?: YuyuStrings.t("Could not submit report") }
                            reporting = false
                        }
                    },
                ) { Text(YuyuStrings.t("Submit"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { showReportDialog = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    confirmUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                confirmUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { confirmUrl = null },
        )
    }
}

// ============================================================================
// Item page sections
// ============================================================================

@Composable
private fun ItemFactsStrip(
    kindFilter: DiscoverKindFilter,
    agentIds: List<String>,
    server: CatalogServer?,
    skill: CatalogSkill?,
    workflowPreview: CommunityWorkflow?,
    fallbackSteps: List<String>,
    fallbackWaits: List<String>,
    adds: List<com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Adds>?,
    themeSummary: MarketThemeSummary? = null,
    version: String?,
    updatedShort: String?,
) {
    val colors = Palette.colors
    Column(modifier = Modifier.padding(horizontal = 4.dp)) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            when (kindFilter) {
                DiscoverKindFilter.Themes -> {
                    val modesValue = themeSummary?.let { ThemePresentation.modesDescription(it.modes) }
                        ?: YuyuStrings.t("Light and Dark")
                    val partsCount = themeSummary?.knownParts?.size ?: 0
                    FactCell(
                        label = YuyuStrings.t("Modes"),
                        value = modesValue,
                        sub = if (themeSummary?.pinnedMode != null) YuyuStrings.t("Single mode") else YuyuStrings.t("Dual mode"),
                        modifier = Modifier.weight(1f),
                    )
                    FactDivider()
                    FactCell(
                        label = YuyuStrings.t("Includes"),
                        value = if (partsCount > 0) partsCount.toString() else "-",
                        sub = if (themeSummary?.css == true) YuyuStrings.t("Includes desktop CSS") else YuyuStrings.t("Theme parts"),
                        modifier = Modifier.weight(1f),
                    )
                    FactDivider()
                    FactCell(
                        label = YuyuStrings.t("Version"),
                        value = version ?: "-",
                        sub = updatedShort.orEmpty(),
                        modifier = Modifier.weight(1f),
                    )
                }
                DiscoverKindFilter.Workflows -> {
                    val stepsCount = workflowPreview?.workflow?.steps?.size ?: fallbackSteps.size
                    val waitsCount = workflowPreview?.workflow?.steps?.count { it.by == StepBy.YOU || it.youReview }
                        ?: fallbackWaits.size
                    FactCell(
                        label = YuyuStrings.t("Steps"),
                        value = if (stepsCount > 0) stepsCount.toString() else "—",
                        sub = YuyuStrings.t("Workflow"),
                        modifier = Modifier.weight(1f),
                    )
                    FactDivider()
                    FactCell(
                        label = YuyuStrings.t("You decide"),
                        value = when (waitsCount) {
                            0 -> YuyuStrings.t("Never")
                            1 -> YuyuStrings.t("Once")
                            else -> YuyuStrings.tf("%lld times", waitsCount)
                        },
                        sub = if (waitsCount > 0) YuyuStrings.t("Approval gates") else YuyuStrings.t("Runs straight through"),
                        modifier = Modifier.weight(1f),
                    )
                    FactDivider()
                    FactCell(
                        label = YuyuStrings.t("Version"),
                        value = version ?: "—",
                        sub = updatedShort.orEmpty(),
                        modifier = Modifier.weight(1f),
                    )
                }
                else -> {
                    // Column 1: Works with (overlapping agent marks)
                    Column(
                        modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Works with"),
                            style = YuyuType.facts.copy(fontSize = 12.sp),
                            color = colors.faint,
                        )
                        Box(modifier = Modifier.height(22.dp), contentAlignment = Alignment.Center) {
                            MarketAgentMarksStack(agentIds = agentIds)
                        }
                        Text(
                            text = YuyuStrings.t("All your agents"),
                            style = YuyuType.facts.copy(fontSize = 12.sp),
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    FactDivider()
                    // Column 2: Runs / Adds
                    when (kindFilter) {
                        DiscoverKindFilter.Mcp -> {
                            val isRemote = server?.spec?.isRemote == true
                            val hostDomain = server?.spec?.url?.let { runCatching { Uri.parse(it).host }.getOrNull() }
                            FactCell(
                                label = YuyuStrings.t("Runs"),
                                value = if (isRemote) YuyuStrings.t("Remote") else YuyuStrings.t("Local"),
                                sub = if (isRemote) (hostDomain ?: YuyuStrings.t("Remote server")) else YuyuStrings.t("On your computer"),
                                modifier = Modifier.weight(1f),
                            )
                        }
                        DiscoverKindFilter.Skills -> {
                            FactCell(
                                label = YuyuStrings.t("Runs"),
                                value = YuyuStrings.t("Text only"),
                                sub = YuyuStrings.t("No code"),
                                modifier = Modifier.weight(1f),
                            )
                        }
                        else -> {
                            val summary = adds.orEmpty()
                                .filter { it.items.isNotEmpty() }
                                .take(2)
                                .joinToString(", ") { formatAddCategoryShort(it.label) }
                                .ifBlank { YuyuStrings.t("Extension") }
                            FactCell(
                                label = YuyuStrings.t("Adds to Kettu"),
                                value = if (adds.orEmpty().any { it.label == "script" }) YuyuStrings.t("Sandboxed") else YuyuStrings.t("Extensions"),
                                sub = summary,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                    FactDivider()
                    // Column 3: Version / License
                    val thirdLabel = if (kindFilter == DiscoverKindFilter.Skills && !skill?.license.isNullOrBlank()) {
                        YuyuStrings.t("License")
                    } else {
                        YuyuStrings.t("Version")
                    }
                    val thirdValue = if (kindFilter == DiscoverKindFilter.Skills && !skill?.license.isNullOrBlank()) {
                        skill!!.license!!
                    } else {
                        version ?: "—"
                    }
                    val thirdSub = if (kindFilter == DiscoverKindFilter.Skills && !skill?.license.isNullOrBlank()) {
                        version.orEmpty()
                    } else {
                        updatedShort.orEmpty()
                    }
                    FactCell(
                        label = thirdLabel,
                        value = thirdValue,
                        sub = thirdSub,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

@Composable
private fun FactCell(
    label: String,
    value: String,
    sub: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier.padding(horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.facts.copy(fontSize = 12.sp),
            color = colors.faint,
            maxLines = 1,
        )
        Box(modifier = Modifier.height(22.dp), contentAlignment = Alignment.Center) {
            Text(
                text = value,
                style = YuyuType.rowTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.Bold),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (sub.isNotBlank()) {
            Text(
                text = sub,
                style = YuyuType.facts.copy(fontSize = 12.sp),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun FactDivider() {
    Box(
        modifier = Modifier
            .width(0.5.dp)
            .height(44.dp)
            .background(Palette.colors.lineSubtle),
    )
}

private data class BeforeInstallRow(
    val icon: YuyuIcon,
    val title: String,
    val subtitle: String,
)

private fun buildBeforeYouInstallRows(
    kindFilter: DiscoverKindFilter,
    title: String,
    hostName: String,
    server: CatalogServer?,
    skill: CatalogSkill?,
    workflowPreview: CommunityWorkflow?,
    fallbackWaits: List<String>,
    adds: List<com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Adds>?,
    themeSummary: MarketThemeSummary? = null,
): List<BeforeInstallRow> = buildList {
    when (kindFilter) {
        DiscoverKindFilter.Mcp -> {
            val spec = server?.spec ?: return@buildList
            val domain = spec.url?.let { runCatching { Uri.parse(it).host }.getOrNull() }
            when (spec.oauthFlow) {
                "browser" -> add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Key,
                        title = YuyuStrings.tf("You sign in to %@ on %@", title, hostName),
                        subtitle = YuyuStrings.tf(
                            "%@ opens in the browser there. Kettu keeps the sign-in; agents never see it.",
                            domain ?: title,
                        ),
                    ),
                )
                "device" -> add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Phone,
                        title = YuyuStrings.tf("You sign in to %@ with a code", title),
                        subtitle = YuyuStrings.t("You can enter the code right on your phone. Kettu keeps the sign-in; agents never see it."),
                    ),
                )
                else -> if (spec.inputs.isNotEmpty()) {
                    add(
                        BeforeInstallRow(
                            icon = YuyuIcon.Key,
                            title = YuyuStrings.tf("Needs %lld configuration values", spec.inputs.size),
                            subtitle = YuyuStrings.tf("Stored in Kettu's encrypted key store on %@; agents never see secrets.", hostName),
                        ),
                    )
                }
            }
            if (spec.isRemote) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Globe,
                        title = YuyuStrings.t("Nothing runs on your computer"),
                        subtitle = YuyuStrings.tf("Agents reach %@ through Kettu.", domain ?: YuyuStrings.t("this server")),
                    ),
                )
            } else {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Terminal,
                        title = YuyuStrings.tf("Runs a command on %@", hostName),
                        subtitle = spec.runs,
                    ),
                )
            }
        }
        DiscoverKindFilter.Skills -> {
            add(
                BeforeInstallRow(
                    icon = YuyuIcon.Check,
                    title = YuyuStrings.t("Nothing to set up"),
                    subtitle = YuyuStrings.t("No account, key or sign-in."),
                ),
            )
            val allowed = skill?.allowedTools.orEmpty()
            if (allowed.isNotEmpty()) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Shield,
                        title = YuyuStrings.t("Allowed tools without asking"),
                        subtitle = allowed.joinToString(", "),
                    ),
                )
            } else {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Doc,
                        title = YuyuStrings.t("Instructions only"),
                        subtitle = YuyuStrings.t("It runs no code and asks for no tools."),
                    ),
                )
            }
        }
        DiscoverKindFilter.Workflows -> {
            add(
                BeforeInstallRow(
                    icon = YuyuIcon.Check,
                    title = YuyuStrings.t("Nothing to set up"),
                    subtitle = YuyuStrings.t("Runs only when you pick it for a task."),
                ),
            )
            val wf = workflowPreview?.workflow
            val waits = wf?.steps?.filter { it.by == StepBy.YOU || it.youReview }?.map { it.name }
                ?: fallbackWaits
            if (waits.isNotEmpty()) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.UserCheck,
                        title = YuyuStrings.t("Pauses for your decision"),
                        subtitle = waits.joinToString(", "),
                    ),
                )
            }
            val neededMcp = wf?.steps?.flatMap { it.tools.mcp }?.distinct().orEmpty()
            val neededSkills = wf?.steps?.flatMap { it.tools.skills }?.distinct().orEmpty()
            if (neededMcp.isNotEmpty() || neededSkills.isNotEmpty()) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Plug,
                        title = YuyuStrings.t("Uses tools from your library"),
                        subtitle = (neededMcp + neededSkills).joinToString(", "),
                    ),
                )
            }
        }
        DiscoverKindFilter.Plugins -> {
            val scriptPerms = adds.orEmpty().firstOrNull { it.label == "script" }?.items.orEmpty()
            if (scriptPerms.isNotEmpty()) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.ShieldCheck,
                        title = YuyuStrings.t("Runs in Kettu's sandbox"),
                        subtitle = scriptPerms.joinToString(", "),
                    ),
                )
            } else {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.ShieldCheck,
                        title = YuyuStrings.t("Content only"),
                        subtitle = YuyuStrings.t("Adds commands, roles, skills, or workflows without running custom code."),
                    ),
                )
            }
        }
        DiscoverKindFilter.Themes -> {
            add(
                BeforeInstallRow(
                    icon = YuyuIcon.Phone,
                    title = YuyuStrings.t("Applied only on this device"),
                    subtitle = YuyuStrings.tf(
                        "Stored on %@ and cached locally for offline use. Other devices keep their own chosen theme.",
                        hostName,
                    ),
                ),
            )
            add(
                BeforeInstallRow(
                    icon = YuyuIcon.ShieldCheck,
                    title = YuyuStrings.t("Text size and trust sheets stay protected"),
                    subtitle = YuyuStrings.t(
                        "Themes never override your Text size in Settings > Appearance, and trust sheets always stay in the built-in Kettu palette.",
                    ),
                ),
            )
            if (themeSummary?.css == true) {
                add(
                    BeforeInstallRow(
                        icon = YuyuIcon.Info,
                        title = YuyuStrings.t("Desktop custom CSS is ignored on Android"),
                        subtitle = YuyuStrings.t(
                            "This theme package includes custom CSS for desktop Kettu. Android ignores custom CSS and applies all supported tokens and assets.",
                        ),
                    ),
                )
            }
        }
        DiscoverKindFilter.All -> Unit
    }
}

@Composable
private fun BeforeInstallRowItem(row: BeforeInstallRow) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(
            modifier = Modifier
                .padding(top = 1.dp)
                .size(30.dp)
                .clip(CircleShape)
                .background(colors.primaryBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = row.icon, size = 16.dp, tint = colors.primaryInk)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = row.title,
                style = YuyuType.body.copy(fontSize = 15.sp),
                color = colors.ink,
            )
            Text(
                text = row.subtitle,
                style = YuyuType.facts.copy(fontSize = 13.sp, lineHeight = 18.sp),
                color = colors.ink2,
            )
        }
    }
}

@Composable
private fun WorkflowPreInstallFlowSection(
    preview: CommunityWorkflow?,
    fallbackSteps: List<String>,
    fallbackWaits: List<String>,
    locale: String,
) {
    val colors = Palette.colors
    val wf = preview?.workflow
    val nodes = remember(wf, locale) { wf?.toFlowchart(locale = locale)?.nodes }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        MarketGroupHeader(title = YuyuStrings.t("How it runs"))
        if (!preview?.problem.isNullOrBlank()) {
            MarketBanner(text = preview!!.problem!!, tone = "warn")
        }
        if (!nodes.isNullOrEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                nodes.forEachIndexed { idx, node ->
                    if (idx > 0) {
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                    }
                    val waitsForYou = node.by == StepBy.YOU || node.youReview
                    val shape = RoundedCornerShape(14.dp)
                    Column(
                        modifier = Modifier
                            .width(148.dp)
                            .clip(shape)
                            .background(colors.card)
                            .border(
                                width = if (waitsForYou) 1.5.dp else 0.5.dp,
                                color = if (waitsForYou) colors.ink else colors.line,
                                shape = shape,
                            )
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            YuyuIconView(
                                icon = if (waitsForYou) YuyuIcon.User else YuyuIcon.Auto,
                                size = 13.dp,
                                tint = if (waitsForYou) colors.ink else colors.fox,
                            )
                            Text(
                                text = if (waitsForYou) YuyuStrings.t("You") else YuyuStrings.t("Agent"),
                                style = YuyuType.tag.copy(fontSize = 11.5.sp),
                                color = colors.ink2,
                            )
                        }
                        Text(
                            text = node.name,
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            Row(
                modifier = Modifier.padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LegendSwatch(borderColor = colors.line, label = YuyuStrings.t("An agent does it"))
                LegendSwatch(borderColor = colors.ink, label = YuyuStrings.t("Waits for you"))
            }
        } else if (fallbackSteps.isNotEmpty()) {
            MarketGroupedCard {
                fallbackSteps.forEachIndexed { idx, step ->
                    if (idx > 0) MarketCardDivider(startIndent = 16.dp)
                    val waits = step in fallbackWaits
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = "${idx + 1}. $step",
                            style = YuyuType.body.copy(fontSize = 15.sp),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        if (waits) {
                            MarketStatusPill(text = YuyuStrings.t("Waits for you"), tone = "warn")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LegendSwatch(borderColor: androidx.compose.ui.graphics.Color, label: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(12.dp)
                .clip(RoundedCornerShape(3.dp))
                .border(1.2.dp, borderColor, RoundedCornerShape(3.dp)),
        )
        Text(text = label, style = YuyuType.facts.copy(fontSize = 12.sp), color = Palette.colors.ink2)
    }
}

@Composable
private fun PluginPreInstallAddsAndCommands(
    adds: List<com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Adds>,
) {
    val colors = Palette.colors
    val capabilityGroups = adds.filter { it.label !in setOf("commands", "roles", "script") && it.items.isNotEmpty() }
    val commands = adds.firstOrNull { it.label == "commands" }?.items.orEmpty()
    val roles = adds.firstOrNull { it.label == "roles" }?.items.orEmpty()

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (capabilityGroups.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketGroupHeader(title = YuyuStrings.t("What it adds"))
                Column(
                    modifier = Modifier.padding(horizontal = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    capabilityGroups.forEach { group ->
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(
                                icon = YuyuIcon.Check,
                                size = 17.dp,
                                tint = colors.added,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                            Text(
                                text = "${formatAddCategoryShort(group.label)} — ${group.items.joinToString(", ")}",
                                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                                color = colors.ink,
                            )
                        }
                    }
                }
            }
        }

        // D4: Commands & Roles appear on the page of the plugin that provides them.
        if (commands.isNotEmpty() || roles.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                MarketGroupHeader(title = YuyuStrings.t("Commands & Roles"))
                MarketGroupedCard {
                    var idx = 0
                    commands.forEach { cmd ->
                        if (idx++ > 0) MarketCardDivider(startIndent = 16.dp)
                        val shown = if (cmd.startsWith("/")) cmd else "/$cmd"
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Slash, size = 17.dp, tint = colors.primaryInk)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = shown, style = YuyuType.mono, color = colors.ink)
                                Text(
                                    text = YuyuStrings.t("Slash command"),
                                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                    roles.forEach { role ->
                        if (idx++ > 0) MarketCardDivider(startIndent = 16.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.User, size = 17.dp, tint = colors.ink2)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = role, style = YuyuType.body.copy(fontSize = 15.sp), color = colors.ink)
                                Text(
                                    text = YuyuStrings.t("Agent role"),
                                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun formatAddCategoryShort(label: String): String = when (label) {
    "views" -> YuyuStrings.t("Side panel")
    "mentions" -> YuyuStrings.t("@mentions")
    "tools" -> YuyuStrings.t("Agent tools")
    "skills" -> YuyuStrings.t("Skills")
    "servers" -> YuyuStrings.t("MCP servers")
    "workflows" -> YuyuStrings.t("Workflows")
    "commands" -> YuyuStrings.t("Commands")
    "roles" -> YuyuStrings.t("Roles")
    "botChannels" -> YuyuStrings.t("Bot channels")
    "channels" -> YuyuStrings.t("Notification channels")
    "themes" -> YuyuStrings.t("Themes")
    else -> label
}

@Composable
private fun SkillInstructionsPreviewSection(
    files: SkillFilesResult,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
) {
    val colors = Palette.colors
    val lines = remember(files.skillMd) { files.skillMd.lines() }
    val shownText = if (expanded || lines.size <= 10) files.skillMd else lines.take(10).joinToString("\n")
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        MarketGroupHeader(title = YuyuStrings.t("What it tells agents"))
        MarketGroupedCard(padding = PaddingValues(14.dp)) {
            Text(
                text = shownText,
                style = YuyuType.code.copy(fontSize = 12.5.sp, lineHeight = 18.sp),
                color = colors.ink2,
            )
            if (lines.size > 10 || files.files.size > 1) {
                Spacer(Modifier.height(10.dp))
                val label = if (expanded) {
                    YuyuStrings.t("Show less")
                } else if (files.files.size > 1) {
                    YuyuStrings.tf("Open SKILL.md and %lld other files", files.files.size - 1)
                } else {
                    YuyuStrings.t("Show full SKILL.md")
                }
                Text(
                    text = label,
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
                    color = colors.control,
                    modifier = Modifier.clickable(onClick = onToggleExpand),
                )
            }
            if (expanded && files.files.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Spacer(Modifier.height(8.dp))
                files.files.forEach { f ->
                    Text(
                        text = "${f.path} (${formatMarketBytes(f.size)})",
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink3,
                    )
                }
            }
        }
    }
}

// ============================================================================
// 3-Stage MCP Install Modal Sheet (Configure -> Wait/Device -> Ready)
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MarketMcpInstallFlowSheet(
    app: AppModel,
    hosts: List<HostModel>,
    activeHost: HostModel,
    onSwitchHost: (HostModel) -> Unit,
    stage: McpInstallFlowStage,
    currentServers: List<MarketServer>,
    onStageChange: (McpInstallFlowStage) -> Unit,
    onSettingsUpdated: (MarketSettings) -> Unit,
    onDismiss: () -> Unit,
    onTryInNewSession: (String) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val hostUi by activeHost.state.collectAsState()

    var allAgents by remember(stage is McpInstallFlowStage.Configure) { mutableStateOf(true) }
    val selectedAgents = remember(hostUi.agents) {
        mutableStateMapOf<String, Boolean>().apply {
            hostUi.agents.forEach { put(it.id, true) }
        }
    }
    val keyInputs = remember(stage) { mutableStateMapOf<String, String>() }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var showHostSheet by remember { mutableStateOf(false) }
    var confirmUrl by remember { mutableStateOf<String?>(null) }

    val agentListSummary = remember(hostUi.agents, allAgents, selectedAgents.toMap()) {
        if (allAgents) {
            YuyuStrings.t("All your agents")
        } else {
            val chosen = hostUi.agents.filter { selectedAgents[it.id] == true }.map { it.name }
            if (chosen.isEmpty()) YuyuStrings.t("No agents") else chosen.joinToString(", ")
        }
    }

    // Listen to live market.connectionChanged events while waiting for sign-in
    val waitingServerId = when (stage) {
        is McpInstallFlowStage.WaitingBrowser -> stage.serverId
        is McpInstallFlowStage.WaitingDevice -> stage.serverId
        else -> null
    }
    val waitingTitle = when (stage) {
        is McpInstallFlowStage.WaitingBrowser -> stage.title
        is McpInstallFlowStage.WaitingDevice -> stage.title
        else -> null
    }
    val waitingLoginId = waitingLoginIdFor(stage)
    val pendingLogin = rememberPendingMcpLoginHandle(host = activeHost, loginId = waitingLoginId)
    val latestPendingLogin by rememberUpdatedState(pendingLogin)
    val waitingAgentSummary = when (stage) {
        is McpInstallFlowStage.WaitingBrowser -> stage.agentSummary
        else -> agentListSummary
    }

    LaunchedEffect(activeHost.id, waitingServerId) {
        val srvId = waitingServerId ?: return@LaunchedEffect
        val srvTitle = waitingTitle ?: srvId
        activeHost.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            MarketConnectionChange.fromEvent(obj)?.takeIf { it.serverId == srvId }?.let { change ->
                when (val conn = change.connection) {
                    is MarketConnection.Connected -> {
                        latestPendingLogin?.markCompleted()
                        onStageChange(
                            McpInstallFlowStage.Ready(
                                serverId = srvId,
                                title = srvTitle,
                                account = conn.account,
                                agentSummary = waitingAgentSummary,
                                tryPrompt = YuyuStrings.tf("Use %@ to help with this project", srvTitle),
                            ),
                        )
                    }
                    is MarketConnection.Error -> {
                        error = change.error ?: conn.message
                    }
                    else -> Unit
                }
            }
        }
    }

    // Fallback polling during OAuth wait in case a push event was missed
    LaunchedEffect(activeHost.id, waitingServerId, waitingLoginId) {
        val srvId = waitingServerId ?: return@LaunchedEffect
        val srvTitle = waitingTitle ?: srvId
        while (isActive) {
            delay(2500L)
            val conns = runCatching { activeHost.client.marketConnections() }.getOrNull() ?: continue
            val conn = conns[srvId]
            if (conn is MarketConnection.Connected) {
                latestPendingLogin?.markCompleted()
                onStageChange(
                    McpInstallFlowStage.Ready(
                        serverId = srvId,
                        title = srvTitle,
                        account = conn.account,
                        agentSummary = waitingAgentSummary,
                        tryPrompt = YuyuStrings.tf("Use %@ to help with this project", srvTitle),
                    ),
                )
                break
            }
        }
    }

    fun cancelWaitingAndClose() {
        pendingLogin?.cancelIfPending()
        onDismiss()
    }

    ModalBottomSheet(
        onDismissRequest = ::cancelWaitingAndClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (stage) {
                is McpInstallFlowStage.Configure -> {
                    MarketSheetHeader(
                        title = YuyuStrings.tf("Install %@", stage.title),
                        onClose = onDismiss,
                    )

                    if (!error.isNullOrBlank()) {
                        Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                            MarketBanner(text = error!!, tone = "danger")
                        }
                    }

                    // Who can use it
                    Column(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MarketGroupHeader(title = YuyuStrings.t("Who can use it"))
                        val allSub = if (hostUi.agents.isNotEmpty()) {
                            YuyuStrings.tf("%@, and agents you add later", hostUi.agents.joinToString(", ") { it.name })
                        } else {
                            YuyuStrings.t("Every agent on this computer, and agents you add later")
                        }
                        MarketGroupedCard {
                            MarketRadioRow(
                                selected = allAgents,
                                title = YuyuStrings.t("All your agents"),
                                subtitle = allSub,
                                onClick = { allAgents = true },
                            )
                            MarketCardDivider(startIndent = 16.dp)
                            MarketRadioRow(
                                selected = !allAgents,
                                title = YuyuStrings.t("Only some agents"),
                                subtitle = YuyuStrings.t("Choose them now; you can change this later"),
                                onClick = { allAgents = false },
                            )
                            if (!allAgents && hostUi.agents.isNotEmpty()) {
                                hostUi.agents.forEach { ag ->
                                    MarketCardDivider(startIndent = 16.dp)
                                    val checked = selectedAgents[ag.id] == true
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { selectedAgents[ag.id] = !checked }
                                            .padding(horizontal = 16.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        AgentMark(agentId = ag.id, size = 20.dp)
                                        Text(
                                            text = ag.name,
                                            style = YuyuType.body.copy(fontSize = 15.sp),
                                            color = colors.ink,
                                            modifier = Modifier.weight(1f),
                                        )
                                        YuyuSwitch(
                                            checked = checked,
                                            onCheckedChange = { selectedAgents[ag.id] = it },
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Required API keys / inputs
                    if (stage.spec.inputs.isNotEmpty()) {
                        Column(
                            modifier = Modifier.padding(horizontal = 16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            MarketGroupHeader(title = YuyuStrings.t("Configuration"))
                            MarketGroupedCard(padding = PaddingValues(14.dp)) {
                                stage.spec.inputs.forEachIndexed { idx, inp ->
                                    if (idx > 0) Spacer(Modifier.height(10.dp))
                                    Text(
                                        text = if (inp.required) "${inp.name} *" else inp.name,
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    MarketTextField(
                                        value = keyInputs[inp.name].orEmpty(),
                                        onValueChange = { keyInputs[inp.name] = it },
                                        placeholder = inp.description ?: inp.name,
                                        mono = true,
                                        secret = inp.secret,
                                    )
                                }
                            }
                        }
                    }

                    // Install on
                    Column(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MarketGroupHeader(title = YuyuStrings.t("Install on"))
                        MarketGroupedCard {
                            val online = hostUi.effectiveLinkVisual() == com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual.Online
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .then(if (hosts.size >= 2) Modifier.clickable { showHostSheet = true } else Modifier)
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(CircleShape)
                                        .background(colors.primaryBg),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Laptop, size = 16.dp, tint = colors.primaryInk)
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = hostUi.name,
                                        style = YuyuType.body.copy(fontSize = 15.sp),
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = if (online) {
                                            YuyuStrings.t("Online · the computer you're viewing")
                                        } else {
                                            YuyuStrings.t("Offline")
                                        },
                                        style = YuyuType.facts.copy(fontSize = 13.sp),
                                        color = colors.ink2,
                                    )
                                }
                                if (hosts.size >= 2) {
                                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 16.dp, tint = colors.faint)
                                }
                            }
                        }
                    }

                    // OAuth note box
                    val domain = stage.website?.let { runCatching { Uri.parse(it).host }.getOrNull() }
                        ?: stage.spec.url?.let { runCatching { Uri.parse(it).host }.getOrNull() }
                        ?: stage.title
                    if (stage.spec.oauthFlow == "browser") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.primaryBg)
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Key, size = 18.dp, tint = colors.primaryInk)
                            Text(
                                text = YuyuStrings.tf(
                                    "%@ signs in through a browser, so you finish on %@: %@ opens there.",
                                    stage.title,
                                    hostUi.name,
                                    domain,
                                ),
                                style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                                color = colors.ink,
                            )
                        }
                    } else if (stage.spec.oauthFlow == "device") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.primaryBg)
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Phone, size = 18.dp, tint = colors.primaryInk)
                            Text(
                                text = YuyuStrings.tf(
                                    "%@ gives you a code, so you can sign in right on your phone.",
                                    stage.title,
                                ),
                                style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                                color = colors.ink,
                            )
                        }
                    }

                    // Primary button
                    val primaryText = when (stage.spec.oauthFlow) {
                        "browser" -> YuyuStrings.tf("Continue on %@", hostUi.name)
                        "device" -> YuyuStrings.t("Continue")
                        else -> YuyuStrings.t("Install")
                    }
                    Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                        MarketPillButton(
                            text = primaryText,
                            loading = busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                val missing = stage.spec.inputs.firstOrNull { it.required && keyInputs[it.name].isNullOrBlank() }
                                if (missing != null) {
                                    error = YuyuStrings.tf("Please fill in %@", missing.name)
                                    return@MarketPillButton
                                }
                                val chosenAgents = if (allAgents) {
                                    MarketAgents.All
                                } else {
                                    MarketAgents.Some(hostUi.agents.filter { selectedAgents[it.id] == true }.map { it.id })
                                }
                                busy = true
                                error = null
                                scope.launch {
                                    runCatching {
                                        if (keyInputs.isNotEmpty()) {
                                            activeHost.client.setMarketKeys(
                                                stage.serverId,
                                                keyInputs.mapValues { it.value.trim().ifBlank { null } },
                                            )
                                        }
                                        val added = MarketServer(
                                            id = stage.serverId,
                                            name = MarketServer.nameFor(stage.serverId, currentServers),
                                            title = stage.title,
                                            source = stage.source,
                                            version = stage.version,
                                            spec = stage.spec,
                                            agents = chosenAgents,
                                        )
                                        val updated = activeHost.client.editMarketServers(
                                            put = listOf(added),
                                            kept = currentServers,
                                        )
                                        onSettingsUpdated(updated)

                                        if (stage.spec.oauthFlow != null) {
                                            when (val start = activeHost.client.marketConnect(stage.serverId, openOnHost = true)) {
                                                is ConnectStart.Browser -> {
                                                    val displayDomain = extractOAuthDisplayDomain(
                                                        authUrl = start.url,
                                                        website = stage.website,
                                                        serverUrl = stage.spec.url,
                                                        fallback = domain,
                                                    )
                                                    onStageChange(
                                                        McpInstallFlowStage.WaitingBrowser(
                                                            serverId = stage.serverId,
                                                            title = stage.title,
                                                            loginId = start.loginId,
                                                            authUrl = start.url,
                                                            domain = displayDomain,
                                                            agentSummary = agentListSummary,
                                                            openedOnHost = start.openedOnHost,
                                                            isInstallFlow = true,
                                                        ),
                                                    )
                                                }
                                                is ConnectStart.Device -> {
                                                    onStageChange(
                                                        McpInstallFlowStage.WaitingDevice(
                                                            serverId = stage.serverId,
                                                            title = stage.title,
                                                            device = start,
                                                            domain = domain,
                                                        ),
                                                    )
                                                }
                                                is ConnectStart.Open -> {
                                                    onStageChange(
                                                        McpInstallFlowStage.Ready(
                                                            serverId = stage.serverId,
                                                            title = stage.title,
                                                            account = null,
                                                            agentSummary = agentListSummary,
                                                            tryPrompt = YuyuStrings.tf("Use %@ to help with this project", stage.title),
                                                        ),
                                                    )
                                                }
                                            }
                                        } else {
                                            onStageChange(
                                                McpInstallFlowStage.Ready(
                                                    serverId = stage.serverId,
                                                    title = stage.title,
                                                    account = null,
                                                    agentSummary = agentListSummary,
                                                    tryPrompt = YuyuStrings.tf("Use %@ to help with this project", stage.title),
                                                ),
                                            )
                                        }
                                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not install server") }
                                    busy = false
                                }
                            },
                        )
                    }
                }

                is McpInstallFlowStage.ConfirmSignIn -> {
                    MarketSheetHeader(
                        title = if (stage.isExpired) {
                            YuyuStrings.t("Sign in again")
                        } else {
                            YuyuStrings.tf("Sign in to %@", stage.title)
                        },
                        onClose = onDismiss,
                    )

                    if (!error.isNullOrBlank()) {
                        Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                            MarketBanner(text = error!!, tone = "danger")
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.primaryBg)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Laptop, size = 18.dp, tint = colors.primaryInk)
                        Text(
                            text = YuyuStrings.tf(
                                "%@ signs in through a browser, so you finish on %@: %@ opens there.",
                                stage.title,
                                hostUi.name,
                                stage.domain,
                            ),
                            style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                            color = colors.ink,
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MarketPillButton(
                            text = YuyuStrings.t("Cancel"),
                            variant = MarketPillButtonVariant.Plain,
                            enabled = !busy,
                            onClick = onDismiss,
                        )
                        MarketPillButton(
                            text = YuyuStrings.tf("Continue on %@", hostUi.name),
                            variant = MarketPillButtonVariant.Primary,
                            loading = busy,
                            enabled = !busy,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                busy = true
                                error = null
                                scope.launch {
                                    runCatching {
                                        when (val start = activeHost.client.marketConnect(stage.serverId, openOnHost = true)) {
                                            is ConnectStart.Browser -> {
                                                val displayDomain = extractOAuthDisplayDomain(
                                                    authUrl = start.url,
                                                    fallback = stage.domain,
                                                )
                                                onStageChange(
                                                    McpInstallFlowStage.WaitingBrowser(
                                                        serverId = stage.serverId,
                                                        title = stage.title,
                                                        loginId = start.loginId,
                                                        authUrl = start.url,
                                                        domain = displayDomain,
                                                        agentSummary = stage.agentSummary,
                                                        openedOnHost = start.openedOnHost,
                                                        isInstallFlow = false,
                                                    ),
                                                )
                                            }
                                            is ConnectStart.Device -> {
                                                onStageChange(
                                                    McpInstallFlowStage.WaitingDevice(
                                                        serverId = stage.serverId,
                                                        title = stage.title,
                                                        device = start,
                                                        domain = stage.domain,
                                                    ),
                                                )
                                            }
                                            is ConnectStart.Open -> {
                                                onStageChange(
                                                    McpInstallFlowStage.Ready(
                                                        serverId = stage.serverId,
                                                        title = stage.title,
                                                        account = null,
                                                        agentSummary = stage.agentSummary,
                                                        tryPrompt = YuyuStrings.tf("Use %@ to help with this project", stage.title),
                                                    ),
                                                )
                                            }
                                        }
                                    }.onFailure { error = it.message ?: YuyuStrings.t("Could not sign in") }
                                    busy = false
                                }
                            },
                        )
                    }
                }

                is McpInstallFlowStage.WaitingBrowser -> {
                    var reopenBusy by remember(stage.loginId) { mutableStateOf(false) }
                    var hostOpenDegraded by remember(stage.loginId) { mutableStateOf(false) }
                    val openedOnHost = stage.openedOnHost == true && !hostOpenDegraded
                    val cancelLabel = if (stage.isInstallFlow) {
                        YuyuStrings.t("Cancel install")
                    } else {
                        YuyuStrings.t("Cancel")
                    }

                    MarketSheetHeader(title = "", onClose = { cancelWaitingAndClose() })

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(56.dp)
                                .clip(CircleShape)
                                .background(colors.primaryBg),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Laptop, size = 26.dp, tint = colors.primaryInk)
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = YuyuStrings.tf("Finish on %@", hostUi.name),
                            style = YuyuType.pageTitle.copy(fontSize = 22.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            textAlign = TextAlign.Center,
                        )
                        Text(
                            text = if (openedOnHost) {
                                YuyuStrings.tf(
                                    "%@ opened on %@. Complete sign-in there — this updates by itself.",
                                    stage.domain,
                                    hostUi.name,
                                )
                            } else {
                                YuyuStrings.tf(
                                    "Could not open %@ automatically on %@. Copy the sign-in link and open it in a browser on %@ — this updates by itself.",
                                    stage.domain,
                                    hostUi.name,
                                    hostUi.name,
                                )
                            },
                            style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                            color = colors.ink2,
                            textAlign = TextAlign.Center,
                        )
                    }

                    if (!error.isNullOrBlank()) {
                        Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                            MarketBanner(text = error!!, tone = "danger")
                        }
                    }

                    Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                        MarketGroupedCard {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 13.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(CircleShape)
                                        .background(colors.primaryBg),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    DotMatrix(size = 15.dp, color = colors.primaryInk, animated = true)
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = YuyuStrings.t("Waiting for the sign-in"),
                                        style = YuyuType.body.copy(fontSize = 15.sp),
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = if (stage.isInstallFlow) {
                                            YuyuStrings.tf("Installed for %@ · not usable until then", stage.agentSummary)
                                        } else {
                                            YuyuStrings.tf("Agents can't use %@ until you sign in", stage.title)
                                        },
                                        style = YuyuType.facts.copy(fontSize = 13.sp),
                                        color = colors.ink2,
                                    )
                                }
                            }
                        }
                    }

                    // 主机已打开浏览器时：主按钮为“重新打开 <domain>”，次级为“复制登录链接”与“取消”
                    // 主机无头/旧版未能自动打开时：保持“复制登录链接”为主操作按钮
                    if (openedOnHost) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            MarketPillButton(
                                text = YuyuStrings.tf("Open %@ again", stage.domain),
                                variant = MarketPillButtonVariant.Primary,
                                loading = reopenBusy,
                                enabled = !reopenBusy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    reopenBusy = true
                                    error = null
                                    scope.launch {
                                        when (val outcome = executeMarketOpenConnect(activeHost.client, stage.loginId)) {
                                            ReopenBrowserOutcome.Reopened -> {
                                                app.showToast(YuyuStrings.tf("Opened %@ on %@", stage.domain, hostUi.name))
                                            }
                                            ReopenBrowserOutcome.FallbackToCopyLink -> {
                                                hostOpenDegraded = true
                                                clipboard.setText(AnnotatedString(stage.authUrl))
                                                app.showToast(
                                                    YuyuStrings.tf(
                                                        "Couldn't open automatically on %@ — sign-in link copied",
                                                        hostUi.name,
                                                    ),
                                                )
                                            }
                                            ReopenBrowserOutcome.LoginNotFound -> {
                                                val conn = runCatching {
                                                    activeHost.client.marketConnections()[stage.serverId]
                                                }.getOrNull()
                                                if (conn is MarketConnection.Connected) {
                                                    latestPendingLogin?.markCompleted()
                                                    onStageChange(
                                                        McpInstallFlowStage.Ready(
                                                            serverId = stage.serverId,
                                                            title = stage.title,
                                                            account = conn.account,
                                                            agentSummary = stage.agentSummary,
                                                            tryPrompt = YuyuStrings.tf(
                                                                "Use %@ to help with this project",
                                                                stage.title,
                                                            ),
                                                        ),
                                                    )
                                                } else {
                                                    error = YuyuStrings.t("This sign-in session has expired. Close and try signing in again.")
                                                }
                                            }
                                            is ReopenBrowserOutcome.Failed -> {
                                                error = outcome.message
                                            }
                                        }
                                        reopenBusy = false
                                    }
                                },
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                MarketPillButton(
                                    text = cancelLabel,
                                    variant = MarketPillButtonVariant.Plain,
                                    onClick = { cancelWaitingAndClose() },
                                )
                                MarketPillButton(
                                    text = YuyuStrings.t("Copy sign-in link"),
                                    variant = MarketPillButtonVariant.Tonal,
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        clipboard.setText(AnnotatedString(stage.authUrl))
                                        app.showToast(YuyuStrings.t("Sign-in link copied"))
                                    },
                                )
                            }
                        }
                    } else {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            MarketPillButton(
                                text = cancelLabel,
                                variant = MarketPillButtonVariant.Plain,
                                onClick = { cancelWaitingAndClose() },
                            )
                            MarketPillButton(
                                text = YuyuStrings.t("Copy sign-in link"),
                                variant = MarketPillButtonVariant.Primary,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    clipboard.setText(AnnotatedString(stage.authUrl))
                                    app.showToast(YuyuStrings.t("Sign-in link copied"))
                                },
                            )
                        }
                    }
                }

                is McpInstallFlowStage.WaitingDevice -> {
                    MarketSheetHeader(
                        title = YuyuStrings.tf("Sign in to %@", stage.title),
                        onClose = { cancelWaitingAndClose() },
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Enter this code on the verification page to finish signing in on your phone."),
                            style = YuyuType.body.copy(fontSize = 14.5.sp),
                            color = colors.ink2,
                            textAlign = TextAlign.Center,
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.card)
                                .border(0.5.dp, colors.line, RoundedCornerShape(16.dp))
                                .clickable {
                                    clipboard.setText(AnnotatedString(stage.device.userCode))
                                    app.showToast(YuyuStrings.t("Code copied"))
                                }
                                .padding(vertical = 18.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = stage.device.userCode,
                                style = YuyuType.pageTitle.copy(fontSize = 28.sp, letterSpacing = 3.sp),
                                color = colors.ink,
                            )
                        }
                        MarketInlineLoading(YuyuStrings.t("Waiting for authorization…"))
                        if (stage.device.expiresAt > 0.0) {
                            var nowMs by remember(stage.device.loginId) {
                                mutableStateOf(System.currentTimeMillis().toDouble())
                            }
                            LaunchedEffect(stage.device.loginId) {
                                while (true) {
                                    delay(30_000L)
                                    nowMs = System.currentTimeMillis().toDouble()
                                }
                            }
                            val remainingMin = kotlin.math.ceil((stage.device.expiresAt - nowMs) / 60_000.0).toInt()
                            Text(
                                text = if (remainingMin > 0) {
                                    if (YuyuStrings.isChinese()) {
                                        "验证码将在 $remainingMin 分钟后过期"
                                    } else {
                                        CountForms.english("Code expires in %lld {minute|minutes}", remainingMin)
                                    }
                                } else {
                                    YuyuStrings.t("Code expired")
                                },
                                style = YuyuType.facts,
                                color = if (remainingMin > 0) colors.ink3 else colors.warning,
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            MarketPillButton(
                                text = YuyuStrings.t("Cancel"),
                                variant = MarketPillButtonVariant.Plain,
                                onClick = { cancelWaitingAndClose() },
                            )
                            MarketPillButton(
                                text = YuyuStrings.tf("Open %@", stage.domain),
                                variant = MarketPillButtonVariant.Primary,
                                modifier = Modifier.weight(1f),
                                onClick = { confirmUrl = stage.device.verificationUri },
                            )
                        }
                    }
                }

                is McpInstallFlowStage.Ready -> {
                    MarketSheetHeader(title = YuyuStrings.t("Installed"), onClose = onDismiss)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(56.dp)
                                .clip(CircleShape)
                                .background(colors.added.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 28.dp, tint = colors.added)
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = YuyuStrings.tf("%@ is ready", stage.title),
                            style = YuyuType.pageTitle.copy(fontSize = 22.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            textAlign = TextAlign.Center,
                        )
                        val bodyMsg = if (!stage.account.isNullOrBlank()) {
                            YuyuStrings.tf(
                                "Signed in as %@. %@ can use it in new sessions on %@.",
                                stage.account,
                                stage.agentSummary,
                                hostUi.name,
                            )
                        } else {
                            YuyuStrings.tf(
                                "%@ can use it in new sessions on %@.",
                                stage.agentSummary,
                                hostUi.name,
                            )
                        }
                        Text(
                            text = bodyMsg,
                            style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                            color = colors.ink2,
                            textAlign = TextAlign.Center,
                        )
                    }

                    Column(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MarketGroupHeader(title = YuyuStrings.t("Try it"))
                        MarketGroupedCard {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Message, size = 18.dp, tint = colors.ink2)
                                Text(
                                    text = stage.tryPrompt,
                                    style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 19.sp),
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = YuyuStrings.t("Copy"),
                                    style = YuyuType.buttonSmall.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                    modifier = Modifier
                                        .clickable {
                                            clipboard.setText(AnnotatedString(stage.tryPrompt))
                                            app.showToast(YuyuStrings.t("Copied"))
                                        }
                                        .padding(horizontal = 4.dp, vertical = 2.dp),
                                )
                            }
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MarketPillButton(
                            text = YuyuStrings.t("Done"),
                            variant = MarketPillButtonVariant.Plain,
                            onClick = onDismiss,
                        )
                        MarketPillButton(
                            text = YuyuStrings.t("Try it in a new session"),
                            variant = MarketPillButtonVariant.Primary,
                            modifier = Modifier.weight(1f),
                            onClick = { onTryInNewSession(stage.tryPrompt) },
                        )
                    }
                }
            }
        }
    }

    if (showHostSheet) {
        MarketHostSwitchSheet(
            hosts = hosts,
            selectedHostId = activeHost.id,
            onSelect = onSwitchHost,
            onDismiss = { showHostSheet = false },
        )
    }

    confirmUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                confirmUrl = null
                openExternalUrl(context, url)
            },
            onDismiss = { confirmUrl = null },
        )
    }
}

/** Lightweight bottom sheet to change which agents can use a newly installed skill. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SkillAgentsChoiceSheet(
    host: HostModel,
    skillName: String,
    currentAgents: MarketAgents,
    onDismiss: () -> Unit,
    onSave: (MarketAgents) -> Unit,
) {
    val colors = Palette.colors
    val hostUi by host.state.collectAsState()
    var allAgents by remember(currentAgents) { mutableStateOf(currentAgents is MarketAgents.All) }
    val selected = remember(currentAgents, hostUi.agents) {
        mutableStateMapOf<String, Boolean>().apply {
            hostUi.agents.forEach { ag ->
                put(ag.id, currentAgents.includes(ag.id))
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = YuyuStrings.tf("Agents for %@", skillName),
                onClose = onDismiss,
            )
            Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                MarketGroupedCard {
                    MarketRadioRow(
                        selected = allAgents,
                        title = YuyuStrings.t("All your agents"),
                        subtitle = YuyuStrings.t("Agents you add later get it too"),
                        onClick = { allAgents = true },
                    )
                    MarketCardDivider(startIndent = 16.dp)
                    MarketRadioRow(
                        selected = !allAgents,
                        title = YuyuStrings.t("Only some agents"),
                        subtitle = YuyuStrings.t("Pick which agents can use this skill"),
                        onClick = { allAgents = false },
                    )
                    if (!allAgents) {
                        hostUi.agents.forEach { ag ->
                            MarketCardDivider(startIndent = 16.dp)
                            val on = selected[ag.id] == true
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { selected[ag.id] = !on }
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                AgentMark(agentId = ag.id, size = 20.dp)
                                Text(text = ag.name, style = YuyuType.body, color = colors.ink, modifier = Modifier.weight(1f))
                                YuyuSwitch(checked = on, onCheckedChange = { selected[ag.id] = it })
                            }
                        }
                    }
                }
            }
            Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                MarketPillButton(
                    text = YuyuStrings.t("Save"),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        val next = if (allAgents) {
                            MarketAgents.All
                        } else {
                            MarketAgents.Some(hostUi.agents.filter { selected[it.id] == true }.map { it.id })
                        }
                        onSave(next)
                    },
                )
            }
        }
    }
}
