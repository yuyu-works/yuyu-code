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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.acceptMcpTools
import com.anzhiyu.yuyucode.kit.client.checkMcp
import com.anzhiyu.yuyucode.kit.client.communityInstalled
import com.anzhiyu.yuyucode.kit.client.disconnectServer
import com.anzhiyu.yuyucode.kit.client.editExistingMarketServer
import com.anzhiyu.yuyucode.kit.client.editMarketServers
import com.anzhiyu.yuyucode.kit.client.marketCatalog
import com.anzhiyu.yuyucode.kit.client.marketConnections
import com.anzhiyu.yuyucode.kit.client.marketHeldKeys
import com.anzhiyu.yuyucode.kit.client.mcpCalls
import com.anzhiyu.yuyucode.kit.client.mcpChecks
import com.anzhiyu.yuyucode.kit.client.mcpInsight
import com.anzhiyu.yuyucode.kit.client.mcpInstances
import com.anzhiyu.yuyucode.kit.client.mcpLogs
import com.anzhiyu.yuyucode.kit.client.mcpTerminal
import com.anzhiyu.yuyucode.kit.client.mcpToolChanges
import com.anzhiyu.yuyucode.kit.client.mcpToolDiff
import com.anzhiyu.yuyucode.kit.client.stopMcp
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketVersion
import com.anzhiyu.yuyucode.kit.model.McpCallRecord
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.McpCheckChange
import com.anzhiyu.yuyucode.kit.model.McpInstanceInfo
import com.anzhiyu.yuyucode.kit.model.McpProjects
import com.anzhiyu.yuyucode.kit.model.McpRun
import com.anzhiyu.yuyucode.kit.model.McpServerInsight
import com.anzhiyu.yuyucode.kit.model.McpServerLog
import com.anzhiyu.yuyucode.kit.model.McpSpec
import com.anzhiyu.yuyucode.kit.model.McpTerminalApps
import com.anzhiyu.yuyucode.kit.model.McpTerminalRow
import com.anzhiyu.yuyucode.kit.model.McpToolChanges
import com.anzhiyu.yuyucode.kit.model.McpToolDiff
import com.anzhiyu.yuyucode.kit.model.hasRiskToolTags
import com.anzhiyu.yuyucode.kit.model.preselectSafeChangedTools
import com.anzhiyu.yuyucode.kit.model.McpToolsChange
import com.anzhiyu.yuyucode.kit.model.commandLine
import com.anzhiyu.yuyucode.kit.model.running
import com.anzhiyu.yuyucode.kit.model.withUrl
import kotlin.math.roundToInt

// ============================================================================
// McpServerDetailScreen: Single-page installed MCP server layout with D5
// ("Also in the terminal" grouped under "Who can use it"), expandable tools
// toggles, account card, and overflow menu sheets for Activity/Logs/Settings/Keys.
// ============================================================================

internal fun canCheckMcpUpdate(id: String): Boolean = !id.startsWith("local-mcpb:")

internal suspend fun runMcpUpdateCheck(id: String, check: suspend () -> Unit): Result<Unit> =
    runCatching { if (canCheckMcpUpdate(id)) check() }

@Composable
fun McpServerDetailScreen(
    app: AppModel,
    host: HostModel,
    serverId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val agentNames = remember(hostUi.agents) { hostUi.agents.associate { it.id to it.name } }
    val allAgentIds = remember(hostUi.agents) { hostUi.agents.map { it.id }.ifEmpty { listOf("claude-code", "codex") } }

    var connection by remember(host.id, serverId) { mutableStateOf<MarketConnection?>(null) }
    val routes = hostUi.marketRoutes
    val currentSettings = key(routes) { routes.settings.collectAsState().value }
    val settings = currentSettings ?: MarketSettings()
    val keyNames = key(routes) { routes.keyNames.collectAsState().value }
    // Saved keys the computer asks about before it uses them; not in keyNames.
    var heldKeys by remember(host.id, routes) { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var check by remember(host.id, serverId) { mutableStateOf<McpCheck?>(null) }
    var insight by remember(host.id, serverId) { mutableStateOf<McpServerInsight?>(null) }
    var instances by remember(host.id, serverId) { mutableStateOf<List<McpInstanceInfo>>(emptyList()) }
    var toolChanges by remember(host.id, serverId) { mutableStateOf<McpToolChanges?>(null) }
    var toolDiffs by remember(host.id, serverId) { mutableStateOf<List<McpToolDiff>>(emptyList()) }
    var terminalRows by remember(host.id) { mutableStateOf<List<McpTerminalRow>>(emptyList()) }

    var showAllTools by remember(host.id, serverId) { mutableStateOf(false) }
    var loading by remember(host.id, serverId) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    // Overflow & modal sheet states
    var showOverflowMenu by remember { mutableStateOf(false) }
    var showDiffSheet by remember { mutableStateOf(false) }
    var showActivitySheet by remember { mutableStateOf(false) }
    var showLogsSheet by remember { mutableStateOf(false) }
    var showSettingsSheet by remember { mutableStateOf(false) }
    val profile by app.account.profileIdentities.collectAsState()
    var keyForm by remember(host, serverId, profile, hostUi.accountId) { mutableStateOf<ServerKeyForm?>(null) }
    var showTerminalAppsSheet by remember { mutableStateOf(false) }
    var terminalAction by remember { mutableStateOf<TerminalSheetAction?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    var confirmUrl by remember { mutableStateOf<String?>(null) }
    var reconnectStage by remember(host, hostUi.marketRoutes, serverId) { mutableStateOf<McpInstallFlowStage?>(null) }
    var availableUpdateVersion by remember(host.id, serverId) { mutableStateOf<String?>(null) }

    val server = remember(settings.mcp, serverId) { settings.mcp.firstOrNull { it.id == serverId } }

    fun openKeys() {
        val opened = settings
        val target = opened.mcp.firstOrNull { it.id == serverId } ?: return
        keyForm = ServerKeyForm(target, opened.mcpKeyTargetVersions[serverId], profile)
    }

    suspend fun reloadKeys(current: () -> Boolean = { true }) {
        host.state.value.marketRoutes.reloadKeys(host.client)
        if (!current()) return
        val held = runCatchingActive { host.client.marketHeldKeys() }.getOrDefault(heldKeys)
        if (current()) heldKeys = held
    }

    suspend fun reloadDetail() {
        loading = true
        error = null
        runCatching {
            routes.reloadSettings(host.client)
            val conns = runCatching { host.client.marketConnections() }.getOrDefault(emptyMap())
            connection = conns[serverId]
            reloadKeys()
            check = runCatching { host.client.mcpChecks()[serverId] }.getOrNull()
            insight = runCatching { host.client.mcpInsight(serverId).firstOrNull() }.getOrNull()
            instances = runCatching { host.client.mcpInstances(serverId) }.getOrDefault(emptyList())
            terminalRows = runCatching { host.client.mcpTerminal() }.getOrDefault(terminalRows)
            val changes = runCatching { host.client.mcpToolChanges().firstOrNull { it.serverId == serverId } }.getOrNull()
            toolChanges = changes
            toolDiffs = if (changes != null && changes.count > 0) {
                runCatching { host.client.mcpToolDiff(serverId) }.getOrDefault(emptyList())
            } else {
                emptyList()
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load MCP server") }
        loading = false
    }

    LaunchedEffect(host.id, serverId, routes) { reloadDetail() }

    // Live events for connection, health checks, and tool diffs
    LaunchedEffect(host.id, serverId, routes) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            MarketConnectionChange.fromEvent(obj)?.takeIf { it.serverId == serverId }?.let {
                connection = it.connection
                return@collect
            }
            McpCheckChange.fromEvent(obj)?.takeIf { it.serverId == serverId }?.let {
                val keysChanged = (check is McpCheck.KeysHeld) != (it.check is McpCheck.KeysHeld)
                check = it.check
                if (keysChanged) reloadKeys()
                if (it.check is McpCheck.Connected) {
                    insight = runCatching { host.client.mcpInsight(serverId).firstOrNull() }.getOrNull()
                }
                return@collect
            }
            McpToolsChange.fromEvent(obj)?.takeIf { it.serverId == serverId }?.let { change ->
                toolChanges = change.changes
                toolDiffs = if ((change.changes?.count ?: 0) > 0) {
                    runCatching { host.client.mcpToolDiff(serverId) }.getOrDefault(emptyList())
                } else {
                    emptyList()
                }
                return@collect
            }
        }
    }

    suspend fun saveExisting(shown: MarketServer, updated: MarketServer) {
        val accept = routes.settingsReceipt()
        val saved = host.client.editExistingMarketServer(
            shown, updated, isCurrent = { host.state.value.marketRoutes === routes },
            onRefresh = accept,
        )
        accept(saved)
        host.marketplaceState.markInstalledDirty()
    }

    fun updateServer(updated: MarketServer, triggerRecheck: Boolean = false, notify: Boolean = false) {
        val shown = server ?: return
        scope.launch {
            busy = true
            error = null
            runCatching {
                saveExisting(shown, updated)
                if (notify) app.showToast(YuyuStrings.t("Settings saved"))
                if (triggerRecheck) {
                    runCatching { host.client.checkMcp(updated.id) }
                }
            }.onFailure { error = it.message }
            busy = false
        }
    }

    fun startSignIn(srv: MarketServer) {
        reconnectStage = mcpReconnectStage(srv, agentNames, connection)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        MarketTopBar(
            title = "",
            onBack = onBack,
            showDivider = false,
            trailing = {
                Box {
                    MarketIconButton(
                        icon = YuyuIcon.More,
                        enabled = !busy,
                        onClick = { showOverflowMenu = true },
                    )
                    DropdownMenu(
                        expanded = showOverflowMenu,
                        onDismissRequest = { showOverflowMenu = false },
                        containerColor = colors.card,
                    ) {
                        if (canCheckMcpUpdate(serverId)) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Check for updates"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    scope.launch {
                                        busy = true
                                        error = null
                                        runMcpUpdateCheck(serverId) {
                                            val srv = server
                                            val listingId = CommunityIds.listingOf(serverId)
                                            var foundUpdate: String? = null
                                            when {
                                                listingId != null -> {
                                                    val ci = host.client.communityInstalled(refresh = true)
                                                    host.marketplaceState.update { it.copy(communityInstalledState = ci) }
                                                    foundUpdate = ci.standings[listingId]?.updateFrom(srv?.version)
                                                }
                                                srv?.source == "registry" -> {
                                                    val catalog = host.client.marketCatalog(refresh = true)
                                                    val remote = catalog.sections.asSequence()
                                                        .flatMap { it.items.asSequence() }
                                                        .firstOrNull { it.id == srv.id }
                                                    val remoteVer = remote?.version?.takeIf { it.isNotBlank() }
                                                    if (remoteVer != null &&
                                                        (srv.version.isNullOrBlank() || MarketVersion.compare(remoteVer, srv.version!!) > 0)
                                                    ) {
                                                        foundUpdate = remoteVer
                                                    }
                                                }
                                                else -> {
                                                    host.client.checkMcp(serverId)
                                                }
                                            }
                                            reloadDetail()
                                            availableUpdateVersion = foundUpdate
                                            app.showToast(
                                                if (foundUpdate != null) YuyuStrings.tf("Update v%@ available", foundUpdate)
                                                else YuyuStrings.t("Up to date"),
                                            )
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Re-check"), color = colors.ink) },
                            onClick = {
                                showOverflowMenu = false
                                scope.launch {
                                    busy = true
                                    runCatching {
                                        host.client.checkMcp(serverId)
                                        reloadDetail()
                                        app.showToast(YuyuStrings.t("Checked server"))
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Activity"), color = colors.ink) },
                            onClick = {
                                showOverflowMenu = false
                                showActivitySheet = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Logs"), color = colors.ink) },
                            onClick = {
                                showOverflowMenu = false
                                showLogsSheet = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Server settings"), color = colors.ink) },
                            onClick = {
                                showOverflowMenu = false
                                showSettingsSheet = true
                            },
                        )
                        if (server?.spec?.inputs.orEmpty().isNotEmpty() || keyNames?.get(serverId).orEmpty().isNotEmpty()) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Keys & secrets"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    openKeys()
                                },
                            )
                        }
                        if (terminalRows.isNotEmpty()) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Terminal apps & backups"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    showTerminalAppsSheet = true
                                },
                            )
                        }
                        val discoverRoute = when {
                            CommunityIds.listingOf(serverId) != null ->
                                AppRoute.MarketItem(host.id, "community", CommunityIds.listingOf(serverId)!!)
                            server?.source == "registry" ->
                                AppRoute.MarketItem(host.id, "server", serverId)
                            else -> null
                        }
                        if (discoverRoute != null) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("View in Discover"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    onNavigate(discoverRoute)
                                },
                            )
                        }
                        if (server != null && !server.isFromPlugin) {
                            HorizontalDivider(color = colors.lineSubtle)
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong) },
                                onClick = {
                                    showOverflowMenu = false
                                    confirmRemove = true
                                },
                            )
                        }
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item(key = "mcp_error") { MarketBanner(text = error!!, tone = "danger") }
            }

            if (availableUpdateVersion != null) {
                val updateDiscoverRoute = when {
                    CommunityIds.listingOf(serverId) != null ->
                        AppRoute.MarketItem(host.id, "community", CommunityIds.listingOf(serverId)!!)
                    server?.source == "registry" ->
                        AppRoute.MarketItem(host.id, "server", serverId)
                    else -> null
                }
                item(key = "mcp_update_banner") {
                    MarketGroupedCard(padding = PaddingValues(14.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(
                                modifier = Modifier.weight(1f).padding(end = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Update available"),
                                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.tf("Update v%@ available", availableUpdateVersion!!),
                                    style = YuyuType.facts.copy(fontSize = 13.sp),
                                    color = colors.ink2,
                                )
                            }
                            if (updateDiscoverRoute != null) {
                                MarketTonalSmallButton(
                                    text = YuyuStrings.t("View"),
                                    onClick = { onNavigate(updateDiscoverRoute) },
                                )
                            }
                        }
                    }
                }
            }

            if (loading && server == null) {
                item(key = "mcp_loading") { MarketLoadingCard(YuyuStrings.t("Loading MCP server…")) }
                return@LazyColumn
            }

            if (server == null) {
                item(key = "mcp_missing") {
                    MarketGroupedCard {
                        Box(modifier = Modifier.padding(16.dp)) {
                            Text(
                                text = if (currentSettings == null) YuyuStrings.t("Not checked yet")
                                    else YuyuStrings.t("This MCP server is no longer installed on this computer."),
                                style = YuyuType.body,
                                color = colors.ink3,
                            )
                        }
                    }
                }
                return@LazyColumn
            }

            val title = server.title.ifBlank { server.name }
            val hasOAuth = server.spec.oauthFlow != null
            val needsSignIn = server.on && hasOAuth && connection !is MarketConnection.Connected
            val changeCount = toolChanges?.count ?: 0
            val shownCheck = McpCheck.shown(check = check, oauth = hasOAuth, connection = connection)
            val missingKeys = server.missingRequiredInputs(keyNames)
            val keysHeld = server.on && shownCheck is McpCheck.KeysHeld

            // 1. Hero + status pill + primary fix CTA (matching m-and-gh)
            item(key = "mcp_hero") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        MarketIconTile(
                            title = title,
                            siteUrl = server.spec.url,
                            fallbackIcon = YuyuIcon.Mcp,
                            size = 68.dp,
                            cornerRadius = 16.dp,
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = title,
                                style = YuyuType.navTitle.copy(fontSize = 24.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                val publisherName = server.pluginTitle?.takeIf { it.isNotBlank() }
                                if (publisherName != null) {
                                    Text(
                                        text = "$publisherName · ${YuyuStrings.t("MCP server")}",
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                } else {
                                    Text(
                                        text = YuyuStrings.t("MCP server"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }

                    // Status pill (real status only; no fabricated last-used timestamp)
                    val (pillText, pillTone) = when {
                        !server.on -> YuyuStrings.t("Off") to "muted"
                        keysHeld -> YuyuStrings.t("Keys not confirmed") to "warn"
                        needsSignIn -> (
                            if (connection is MarketConnection.NeedsReconnect) YuyuStrings.t("Sign-in expired")
                            else YuyuStrings.t("Needs sign-in")
                        ) to "warn"
                        changeCount > 0 -> (
                            YuyuStrings.tf("%lld tools changed", changeCount)
                        ) to "warn"
                        missingKeys == null -> YuyuStrings.t("Not checked yet") to "muted"
                        missingKeys -> YuyuStrings.t("Needs keys") to "warn"
                        shownCheck is McpCheck.Error -> YuyuStrings.t("Could not reach") to "danger"
                        else -> YuyuStrings.t("Ready") to "ok"
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MarketStatusPill(text = pillText, tone = pillTone)
                        val errDetail = (shownCheck as? McpCheck.Error)?.detail
                        if (!errDetail.isNullOrBlank()) {
                            Text(
                                text = errDetail,
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    if (keysHeld) {
                        Text(
                            text = YuyuStrings.tf("Agents can use it once you confirm its saved keys on %@.", hostUi.name),
                            style = YuyuType.facts.copy(fontSize = 13.5.sp),
                            color = colors.ink2,
                        )
                    }

                    // Conditional primary fix button
                    when {
                        needsSignIn -> {
                            val cta = if (connection is MarketConnection.NeedsReconnect) {
                                YuyuStrings.t("Sign in again")
                            } else {
                                YuyuStrings.t("Sign in")
                            }
                            MarketPillButton(
                                text = cta,
                                variant = MarketPillButtonVariant.Primary,
                                loading = busy,
                                enabled = !busy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { startSignIn(server) },
                            )
                            val hintText = if (server.spec.oauthFlow == "device") {
                                YuyuStrings.tf("%@ gives you a code, so you can do this on your phone", title)
                            } else {
                                YuyuStrings.tf("%@ signs in through a browser on %@", title, hostUi.name)
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                YuyuIconView(
                                    icon = if (server.spec.oauthFlow == "device") YuyuIcon.Phone else YuyuIcon.Laptop,
                                    size = 13.dp,
                                    tint = colors.ink3,
                                )
                                Spacer(Modifier.width(5.dp))
                                Text(
                                    text = hintText,
                                    style = YuyuType.tag.copy(fontSize = 12.sp),
                                    color = colors.ink3,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        changeCount > 0 -> {
                            MarketPillButton(
                                text = YuyuStrings.tf("Review %lld tool changes", changeCount),
                                variant = MarketPillButtonVariant.Primary,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { showDiffSheet = true },
                            )
                        }
                        missingKeys == true -> {
                            MarketPillButton(
                                text = YuyuStrings.t("Set up keys"),
                                variant = MarketPillButtonVariant.Primary,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { openKeys() },
                            )
                        }
                    }
                }
            }

            // 2. Who can use it card (All your agents + D5 per-server "Also in the terminal")
            item(key = "mcp_who_can_use") {
                val isAllAgents = server.agents is MarketAgents.All
                val chosenIds = when (val a = server.agents) {
                    MarketAgents.All -> allAgentIds.toSet()
                    is MarketAgents.Some -> a.ids.toSet()
                }
                val terminalState = computeMcpServerTerminalState(
                    server = server,
                    terminalRows = terminalRows,
                    agentNames = agentNames,
                )

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("Who can use it"))
                    MarketGroupedCard {
                        val onToggleAllAgents: (Boolean) -> Unit = { all ->
                            val next = if (all) MarketAgents.All else MarketAgents.Some(allAgentIds)
                            updateServer(server.copy(agents = next))
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .kettuSwitchRow(
                                    checked = isAllAgents,
                                    enabled = !busy,
                                    onCheckedChange = onToggleAllAgents,
                                )
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = YuyuStrings.t("All your agents"),
                                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("Agents you add later get it too"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            YuyuSwitch(
                                checked = isAllAgents,
                                enabled = !busy,
                                onCheckedChange = onToggleAllAgents,
                                decorative = true,
                            )
                        }

                        if (!isAllAgents) {
                            allAgentIds.forEach { agId ->
                                MarketCardDivider()
                                val checked = agId in chosenIds
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !busy) {
                                            val next = if (checked) chosenIds - agId else chosenIds + agId
                                            updateServer(server.copy(agents = MarketAgents.Some(next.toList())))
                                        }
                                        .padding(horizontal = 12.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Checkbox(
                                        checked = checked,
                                        enabled = !busy,
                                        onCheckedChange = { on ->
                                            val next = if (on) chosenIds + agId else chosenIds - agId
                                            updateServer(server.copy(agents = MarketAgents.Some(next.toList())))
                                        },
                                        colors = CheckboxDefaults.colors(checkedColor = colors.control),
                                    )
                                    Text(
                                        text = agentNames[agId] ?: agId,
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                }
                            }
                        }

                        // D5：单服务“同时用于终端”开关（读写 MarketServer.terminal，绝不借单服务开关改写整机接管）
                        if (terminalRows.isNotEmpty()) {
                            MarketCardDivider()
                            val subtitleText = formatTerminalSwitchSubtitle(
                                state = terminalState,
                                hostName = hostUi.name,
                                isChinese = YuyuStrings.isChinese(),
                            )
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { showTerminalAppsSheet = true }
                                    .padding(horizontal = 14.dp, vertical = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = YuyuStrings.t("Also in the terminal"),
                                            style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = subtitleText,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    YuyuSwitch(
                                        checked = terminalState.checked,
                                        enabled = !busy,
                                        label = YuyuStrings.t("Also in the terminal"),
                                        onCheckedChange = { desired ->
                                            when (
                                                val action = decideMcpServerTerminalToggle(
                                                    server = server,
                                                    hasTerminalTakeover = terminalState.hasTerminalTakeover,
                                                    desiredChecked = desired,
                                                )
                                            ) {
                                                is McpTerminalToggleAction.UpdateServerTerminal -> {
                                                    scope.launch {
                                                        busy = true
                                                        error = null
                                                        runCatching {
                                                            saveExisting(server, action.updatedServer)
                                                        }.onFailure { err ->
                                                            error = if (isUnsupportedServerTerminalError(err)) {
                                                                formatUnsupportedServerTerminalMessage(hostUi.name)
                                                            } else {
                                                                err.message
                                                            }
                                                        }
                                                        busy = false
                                                    }
                                                }
                                                is McpTerminalToggleAction.OpenTakeoverSetup -> {
                                                    val toEnable = action.serverToEnable
                                                    if (toEnable != null) {
                                                        scope.launch {
                                                            busy = true
                                                            error = null
                                                            runCatching {
                                                                saveExisting(server, toEnable)
                                                            }.onFailure { err ->
                                                                error = if (isUnsupportedServerTerminalError(err)) {
                                                                    formatUnsupportedServerTerminalMessage(hostUi.name)
                                                                } else {
                                                                    err.message
                                                                }
                                                            }
                                                            busy = false
                                                            showTerminalAppsSheet = true
                                                        }
                                                    } else {
                                                        showTerminalAppsSheet = true
                                                    }
                                                }
                                                McpTerminalToggleAction.NoOp -> Unit
                                            }
                                        },
                                    )
                                }
                                if (terminalState.driftedRows.isNotEmpty()) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        MarketWarningInline(
                                            text = YuyuStrings.tf(
                                                "%lld terminal config changed outside Kettu",
                                                terminalState.driftedRows.size,
                                            ),
                                        )
                                        Text(
                                            text = YuyuStrings.t("Review"),
                                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                            color = colors.primaryInk,
                                            modifier = Modifier.clickable {
                                                terminalAction = TerminalSheetAction.ResolveDrift(
                                                    terminalState.driftedRows.first(),
                                                )
                                            },
                                        )
                                    }
                                }
                                Text(
                                    text = YuyuStrings.t("Manage terminal apps"),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.primaryInk,
                                    modifier = Modifier.clickable { showTerminalAppsSheet = true },
                                )
                            }
                        }
                    }
                }
            }

            // 3. Tools card (N of M on, first 5 tools with YuyuSwitch, Show N more)
            item(key = "mcp_tools_card") {
                val tools = insight?.tools
                val offSet = server.toolsOff.toSet()
                val totalTools = tools?.size ?: 0
                val enabledTools = tools?.count { !it.off && it.name !in offSet } ?: 0

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Tools"),
                            style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                        )
                        if (tools != null) {
                            Text(
                                text = YuyuStrings.tf("%lld of %lld on", enabledTools, totalTools),
                                style = YuyuType.facts.copy(fontSize = 13.sp),
                                color = colors.ink3,
                            )
                        }
                    }

                    MarketGroupedCard {
                        if (changeCount > 0) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { showDiffSheet = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    MarketWarningInline(
                                        text = YuyuStrings.tf("%lld tools changed", changeCount),
                                        waits = true,
                                    )
                                    Text(
                                        text = YuyuStrings.t("Agents won't see them until you review"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                MarketTonalSmallButton(
                                    text = YuyuStrings.t("Review"),
                                    onClick = { showDiffSheet = true },
                                )
                            }
                            if (!tools.isNullOrEmpty()) MarketCardDivider()
                        }

                        when {
                            tools == null -> {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Run Re-check to load this server's tools."),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        modifier = Modifier.weight(1f),
                                    )
                                    MarketTonalSmallButton(
                                        text = YuyuStrings.t("Re-check"),
                                        enabled = !busy,
                                        onClick = {
                                            scope.launch {
                                                busy = true
                                                runCatching {
                                                    host.client.checkMcp(server.id)
                                                    reloadDetail()
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
                                        },
                                    )
                                }
                            }
                            tools.isEmpty() -> {
                                Box(modifier = Modifier.padding(14.dp)) {
                                    Text(
                                        text = YuyuStrings.t("This server exposes no tools."),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            else -> {
                                val shown = if (showAllTools) tools else tools.take(5)
                                shown.forEachIndexed { idx, tool ->
                                    if (idx > 0) MarketCardDivider()
                                    val isOn = !tool.off && tool.name !in offSet
                                    val onToggleTool: (Boolean) -> Unit = { enabled ->
                                        val nextOff = offSet.toMutableSet()
                                        if (enabled) nextOff.remove(tool.name) else nextOff.add(tool.name)
                                        updateServer(server.withToolsOff(nextOff.sorted()))
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .kettuSwitchRow(
                                                checked = isOn,
                                                enabled = !busy,
                                                onCheckedChange = onToggleTool,
                                            )
                                            .padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(2.dp),
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    text = tool.name,
                                                    style = YuyuType.facts.copy(
                                                        fontFamily = FontFamily.Monospace,
                                                        fontSize = 14.sp,
                                                    ),
                                                    color = colors.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                if (tool.isHeld) {
                                                    YuyuTag(
                                                        text = YuyuStrings.t("Held"),
                                                        color = colors.warning,
                                                        background = colors.warningTint,
                                                    )
                                                }
                                            }
                                            if (showAllTools && tool.summary.isNotBlank()) {
                                                Text(
                                                    text = tool.summary,
                                                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                                                    color = colors.ink3,
                                                    maxLines = 2,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                        YuyuSwitch(
                                            checked = isOn,
                                            enabled = !busy,
                                            onCheckedChange = onToggleTool,
                                            decorative = true,
                                        )
                                    }
                                }
                                if (tools.size > 5) {
                                    MarketCardDivider()
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { showAllTools = !showAllTools }
                                            .padding(horizontal = 14.dp, vertical = 14.dp),
                                    ) {
                                        Text(
                                            text = if (showAllTools) {
                                                YuyuStrings.t("Show fewer")
                                            } else {
                                                YuyuStrings.tf("Show %lld more", tools.size - 5)
                                            },
                                            style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                                            color = colors.primaryInk,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 4. Account card (OAuth servers only)
            if (hasOAuth) {
                item(key = "mcp_account_card") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketSectionHeader(title = YuyuStrings.t("Account"))
                        MarketGroupedCard {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    Text(
                                        text = when (connection) {
                                            is MarketConnection.Connected,
                                            is MarketConnection.NeedsReconnect,
                                            -> YuyuStrings.tf("Signed in with %@", title)
                                            else -> YuyuStrings.tf("Sign in with %@", title)
                                        },
                                        style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                    )
                                    when (val c = connection) {
                                        is MarketConnection.Connected -> {
                                            Text(
                                                text = c.account?.takeIf { it.isNotBlank() }
                                                    ?: YuyuStrings.t("Connected"),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                        is MarketConnection.NeedsReconnect -> {
                                            MarketWarningInline(
                                                text = c.reason.ifBlank { YuyuStrings.t("Sign-in expired") },
                                            )
                                        }
                                        else -> {
                                            Text(
                                                text = YuyuStrings.t("Not signed in yet"),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                }
                                if (connection is MarketConnection.Connected) {
                                    MarketTonalSmallButton(
                                        text = YuyuStrings.t("Sign out"),
                                        enabled = !busy,
                                        onClick = {
                                            scope.launch {
                                                busy = true
                                                runCatching {
                                                    host.client.disconnectServer(server.id)
                                                    host.marketplaceState.markInstalledDirty()
                                                    reloadDetail()
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
                                        },
                                    )
                                } else {
                                    MarketTonalSmallButton(
                                        text = if (connection is MarketConnection.NeedsReconnect) {
                                            YuyuStrings.t("Sign in again")
                                        } else {
                                            YuyuStrings.t("Sign in")
                                        },
                                        enabled = !busy,
                                        onClick = { startSignIn(server) },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 5. Turned on + Version / View in Discover card
            item(key = "mcp_state_version") {
                val discoverListingId = CommunityIds.listingOf(server.id)
                val canViewInDiscover = discoverListingId != null || server.source == "registry"
                val sourcePhrase = when (server.source) {
                    "registry" -> YuyuStrings.t("from the official MCP Registry")
                    "community" -> YuyuStrings.t("from Kettu Marketplace")
                    "imported" -> YuyuStrings.t("imported from your agents")
                    "plugin" -> server.pluginTitle?.let { YuyuStrings.tf("from plugin %@", it) }
                        ?: YuyuStrings.t("from a Kettu plugin")
                    else -> YuyuStrings.t("added manually")
                }

                MarketGroupedCard {
                    val onToggleServerOn: (Boolean) -> Unit = { on -> updateServer(server.copy(on = on)) }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .kettuSwitchRow(
                                checked = server.on,
                                enabled = !busy,
                                onCheckedChange = onToggleServerOn,
                            )
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = YuyuStrings.t("Turned on"),
                                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                            Text(
                                text = YuyuStrings.tf("On %@", hostUi.name),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        YuyuSwitch(
                            checked = server.on,
                            enabled = !busy,
                            onCheckedChange = onToggleServerOn,
                            decorative = true,
                        )
                    }
                    MarketCardDivider()
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = server.version?.takeIf { it.isNotBlank() }?.let {
                                    YuyuStrings.tf("Version %@", it)
                                } ?: YuyuStrings.t("Installed"),
                                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                            Text(
                                text = sourcePhrase,
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        if (canViewInDiscover) {
                            Text(
                                text = YuyuStrings.t("View in Discover"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.primaryInk,
                                modifier = Modifier.clickable {
                                    if (discoverListingId != null) {
                                        onNavigate(AppRoute.MarketItem(host.id, "community", discoverListingId))
                                    } else {
                                        onNavigate(AppRoute.MarketItem(host.id, "server", server.id))
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // 6. Uninstall card (or plugin-owned link)
            item(key = "mcp_uninstall") {
                MarketGroupedCard {
                    if (server.isFromPlugin) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = server.pluginId != null) {
                                    server.pluginId?.let { pid -> onNavigate(AppRoute.PluginHome(host.id, pid)) }
                                }
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = YuyuStrings.t("Managed by plugin"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.tf(
                                        "This MCP server belongs to plugin %@ and cannot be removed separately.",
                                        server.pluginTitle ?: server.pluginId ?: "",
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            if (server.pluginId != null) {
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.ink3)
                            }
                        }
                    } else {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !busy) { confirmRemove = true }
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("Uninstall"),
                                style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                color = colors.dangerStrong,
                            )
                            Text(
                                text = YuyuStrings.tf("Removes it from every agent on %@", hostUi.name),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }
        }
    }

    // OAuth reconnect flow sheet
    reconnectStage?.let { stage ->
        MarketMcpInstallFlowSheet(
            pageScope = scope,
            onKeysNeeded = { error = it },
            app = app,
            hosts = listOf(host),
            activeHost = host,
            onSwitchHost = {},
            stage = stage,
            currentServers = settings.mcp,
            onStageChange = { reconnectStage = it },
            onSettingsUpdated = routes::savedSettings,
            onDismiss = {
                reconnectStage = null
                scope.launch { reloadDetail() }
            },
            onTryInNewSession = { prompt ->
                reconnectStage = null
                onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id, draft = prompt)))
            },
        )
    }

    // Tool changes diff review sheet
    if (showDiffSheet && server != null) {
        val toolTagsByName = remember(insight) {
            insight?.tools.orEmpty().associate { it.name to it.tags }
        }
        McpToolDiffSheet(
            app = app,
            host = host,
            server = server,
            holds = toolChanges?.holds == true,
            diffs = toolDiffs,
            tagsByTool = toolTagsByName,
            onAccepted = {
                showDiffSheet = false
                scope.launch { reloadDetail() }
            },
            onDismiss = { showDiffSheet = false },
        )
    }

    // Activity sheet (from overflow menu)
    if (showActivitySheet && server != null) {
        McpActivitySheet(
            host = host,
            serverId = server.id,
            agentNames = agentNames,
            onDismiss = { showActivitySheet = false },
        )
    }

    // Logs sheet (from overflow menu)
    if (showLogsSheet && server != null) {
        McpLogsSheet(
            app = app,
            host = host,
            server = server,
            onDismiss = { showLogsSheet = false },
        )
    }

    // Advanced settings & instances sheet (from overflow menu)
    if (showSettingsSheet && server != null) {
        McpAdvancedSettingsSheet(
            app = app,
            host = host,
            server = server,
            instances = instances,
            projects = hostUi.projects,
            busy = busy,
            onSaveServer = { updated, recheck ->
                updateServer(updated, triggerRecheck = recheck, notify = true)
            },
            onReloadInstances = {
                scope.launch {
                    instances = runCatching { host.client.mcpInstances(server.id) }.getOrDefault(instances)
                }
            },
            onDismiss = { showSettingsSheet = false },
        )
    }

    // Per-target terminal apps & backups sheet
    if (showTerminalAppsSheet) {
        McpTerminalAppsSheet(
            rows = terminalRows,
            agentNames = agentNames,
            onSwitch = { row, on ->
                showTerminalAppsSheet = false
                terminalAction = terminalSwitchAction(row, on)
            },
            onResolveDrift = { row ->
                showTerminalAppsSheet = false
                terminalAction = TerminalSheetAction.ResolveDrift(row)
            },
            onOpenBackups = { row ->
                showTerminalAppsSheet = false
                terminalAction = TerminalSheetAction.Backups(row)
            },
            onDismiss = { showTerminalAppsSheet = false },
        )
    }

    terminalAction?.let { action ->
        McpTerminalActionSheet(
            app = app,
            host = host,
            action = action,
            agentNames = agentNames,
            onDismiss = { terminalAction = null },
            onCompleted = {
                terminalAction = null
                scope.launch { terminalRows = runCatching { host.client.mcpTerminal() }.getOrDefault(terminalRows) }
            },
        )
    }

    keyForm?.let { opened ->
        fun refreshAfterEdit(saved: Boolean) {
            val owner = app.account.profileIdentities.value
            val place = app.currentNavigationPlace()
            val sheet = keyForm
            fun current() = app.account.profileIdentities.value === owner && keyForm === sheet &&
                app.hostById(host.id) === host && app.currentNavigationPlace() == place
            scope.launch {
                if (!current()) return@launch
                reloadKeys(::current)
                if (saved && current()) runCatchingActive { host.client.checkMcp(serverId) }
            }
        }

        ServerKeysSheet(
            app = app,
            host = host,
            form = opened,
            currentForm = { keyForm },
            setKeys = keyNames?.get(serverId).orEmpty().toSet(),
            heldKeys = heldKeys[serverId].orEmpty().toSet(),
            onDismiss = { if (keyForm === opened) keyForm = null },
            onTargetChanged = { latest ->
                routes.savedSettings(latest)
                host.marketplaceState.markInstalledDirty()
                refreshAfterEdit(saved = false)
            },
            onSaved = { updatedKeys ->
                routes.savedKeys(updatedKeys)
                keyForm = null
                app.showToast(YuyuStrings.t("Keys saved"))
                refreshAfterEdit(saved = true)
            },
        )
    }

    if (confirmRemove && server != null && !server.isFromPlugin) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Uninstall %@?", server.title.ifBlank { server.name }), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("This MCP server and its stored secrets/tokens will be removed from this computer."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        scope.launch {
                            runCatching {
                                host.client.editMarketServers(remove = listOf(server.id))
                                host.marketplaceState.markInstalledDirty()
                                app.showToast(YuyuStrings.t("Server removed"))
                                onBack()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemove = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpToolDiffSheet(
    app: AppModel,
    host: HostModel,
    server: MarketServer,
    holds: Boolean,
    diffs: List<McpToolDiff>,
    tagsByTool: Map<String, List<String>> = emptyMap(),
    onAccepted: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    // Preselect only safe (non-risk-tagged) tools; leave risk-tagged tools unchecked for explicit approval.
    val selected = remember(diffs, tagsByTool) {
        val safeNames = preselectSafeChangedTools(diffs, tagsByTool)
        mutableStateMapOf<String, Boolean>().apply {
            diffs.filter { it.kind != McpToolDiff.Kind.REMOVED }.forEach { diff ->
                put(diff.name, diff.name in safeNames)
            }
        }
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = YuyuStrings.t("Tool changes to review"),
                onClose = onDismiss,
            )
            Text(
                text = if (holds) {
                    YuyuStrings.t("Agents get the tools you check once you accept them; the rest stay held back.")
                } else {
                    YuyuStrings.t("Accepting a change stops the notice; agents have these tools either way.")
                },
                style = YuyuType.facts,
                color = colors.ink2,
            )
            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
            ) {
                MarketGroupedCard {
                    diffs.forEachIndexed { idx, diff ->
                        if (idx > 0) MarketCardDivider()
                        val canAccept = diff.kind != McpToolDiff.Kind.REMOVED
                        val checked = selected[diff.name] ?: false
                        val toolTags = tagsByTool[diff.name].orEmpty()
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .then(
                                        if (canAccept) {
                                            Modifier.kettuSwitchRow(
                                                checked = checked,
                                                onCheckedChange = { selected[diff.name] = it },
                                            )
                                        } else {
                                            Modifier
                                        },
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = diff.name,
                                        style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.ink,
                                    )
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    ) {
                                        YuyuTag(
                                            text = when (diff.kind) {
                                                McpToolDiff.Kind.ADDED -> YuyuStrings.t("New")
                                                McpToolDiff.Kind.CHANGED -> YuyuStrings.t("Changed")
                                                McpToolDiff.Kind.REMOVED -> YuyuStrings.t("Removed")
                                            },
                                            color = when (diff.kind) {
                                                McpToolDiff.Kind.ADDED -> colors.primaryInk
                                                McpToolDiff.Kind.REMOVED -> colors.ink2
                                                McpToolDiff.Kind.CHANGED -> colors.warning
                                            },
                                            background = when (diff.kind) {
                                                McpToolDiff.Kind.ADDED -> colors.primaryBg
                                                McpToolDiff.Kind.REMOVED -> colors.subtle
                                                McpToolDiff.Kind.CHANGED -> colors.warningTint
                                            },
                                        )
                                        toolTags.forEach { tag ->
                                            val risky = hasRiskToolTags(listOf(tag))
                                            val tagLabel = when (tag.lowercase()) {
                                                "read-only" -> YuyuStrings.t("Read-only")
                                                "changes" -> YuyuStrings.t("Changes data")
                                                "deletes" -> YuyuStrings.t("Deletes data")
                                                else -> tag
                                            }
                                            YuyuTag(
                                                text = tagLabel,
                                                color = if (tag.equals("deletes", ignoreCase = true)) {
                                                    colors.dangerStrong
                                                } else if (risky) {
                                                    colors.warning
                                                } else {
                                                    colors.ink2
                                                },
                                                background = if (tag.equals("deletes", ignoreCase = true)) {
                                                    colors.dangerTint
                                                } else if (risky) {
                                                    colors.warningTint
                                                } else {
                                                    colors.subtle
                                                },
                                            )
                                        }
                                    }
                                }
                                if (canAccept) {
                                    YuyuSwitch(
                                        checked = checked,
                                        onCheckedChange = { selected[diff.name] = it },
                                        decorative = true,
                                    )
                                }
                            }
                            if (diff.kind == McpToolDiff.Kind.REMOVED) {
                                Text(
                                    text = YuyuStrings.t("Gone from the server; nothing to accept."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            diff.descriptionLines.forEach { line ->
                                Text(
                                    text = "${if (line.added) "+" else "-"} ${line.text}",
                                    style = YuyuType.facts,
                                    color = if (line.added) colors.success else colors.dangerStrong,
                                )
                            }
                            diff.parameterLines.forEach { line ->
                                Text(
                                    text = "${if (line.added) "+" else "-"} ${line.text}",
                                    style = YuyuType.code.copy(fontSize = 11.sp),
                                    color = if (line.added) colors.success else colors.dangerStrong,
                                )
                            }
                        }
                    }
                }
            }
            val acceptList = diffs.filter {
                it.kind != McpToolDiff.Kind.REMOVED && (selected[it.name] == true)
            }.map { it.name }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MarketPillButton(
                    text = YuyuStrings.t("Keep all held"),
                    variant = MarketPillButtonVariant.Plain,
                    enabled = !busy,
                    onClick = onDismiss,
                )
                MarketPillButton(
                    text = YuyuStrings.tf("Accept %lld", acceptList.size),
                    variant = MarketPillButtonVariant.Primary,
                    loading = busy,
                    enabled = !busy && acceptList.isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    onClick = {
                        busy = true
                        error = null
                        scope.launch {
                            runCatching {
                                host.client.acceptMcpTools(server.id, acceptList)
                                host.marketplaceState.markInstalledDirty()
                                app.showToast(YuyuStrings.t("Tools accepted"))
                                onAccepted()
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpActivitySheet(
    host: HostModel,
    serverId: String,
    agentNames: Map<String, String>,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var calls by remember { mutableStateOf<List<McpCallRecord>>(emptyList()) }
    var failedOnly by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var days by remember { mutableStateOf(7) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(failedOnly, query, days) {
        loading = true
        error = null
        val since = System.currentTimeMillis() - days.toLong() * 86_400_000L
        runCatchingActive {
            calls = host.client.mcpCalls(
                serverId = serverId,
                failed = failedOnly,
                since = since,
                query = query.trim().ifBlank { null },
            )
        }.onFailure { error = it.message }
        loading = false
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Activity"), onClose = onDismiss)
            MarketSearchField(
                value = query,
                onValueChange = { query = it },
                placeholder = YuyuStrings.t("Filter by tool name…"),
            )
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MarketFilterChip(
                    label = YuyuStrings.t("All calls"),
                    selected = !failedOnly,
                    onClick = { failedOnly = false },
                )
                MarketFilterChip(
                    label = YuyuStrings.t("Failed only"),
                    selected = failedOnly,
                    onClick = { failedOnly = true },
                )
                listOf(1 to "24h", 7 to YuyuStrings.t("7d"), 30 to YuyuStrings.t("30d")).forEach { (d, label) ->
                    MarketFilterChip(
                        label = label,
                        selected = days == d,
                        onClick = { days = d },
                    )
                }
            }
            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
            ) {
                when {
                    loading -> MarketLoadingCard(YuyuStrings.t("Loading activity…"))
                    calls.isEmpty() -> {
                        MarketGroupedCard {
                            Box(modifier = Modifier.padding(16.dp)) {
                                Text(
                                    text = YuyuStrings.t("No tool calls recorded in this window."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    else -> {
                        MarketGroupedCard {
                            calls.take(100).forEachIndexed { idx, rec ->
                                if (idx > 0) MarketCardDivider()
                                val isOk = rec.result == "ok"
                                val caller = when {
                                    !rec.app.isNullOrBlank() -> McpTerminalApps.NAMES[rec.app] ?: rec.app!!
                                    !rec.folder.isNullOrBlank() -> YuyuStrings.tf("Terminal · %@", rec.folder!!.substringAfterLast('/'))
                                    !rec.agentId.isNullOrBlank() -> agentNames[rec.agentId] ?: rec.agentId!!
                                    else -> YuyuStrings.t("Session")
                                }
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = rec.tool,
                                            style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                        )
                                        YuyuTag(
                                            text = rec.result,
                                            color = if (isOk) colors.success else colors.dangerStrong,
                                            background = if (isOk) colors.successTint else colors.dangerTint,
                                        )
                                    }
                                    Text(
                                        text = "$caller · ${rec.ms.roundToInt()} ms · ${formatMarketBytes(rec.bytes)} · ${formatRelativeMillis(rec.at)}",
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                    rec.error?.takeIf { it.isNotBlank() }?.let { errText ->
                                        SelectionContainer {
                                            Text(text = errText, style = YuyuType.facts, color = colors.dangerStrong)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpLogsSheet(
    app: AppModel,
    host: HostModel,
    server: MarketServer,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var logs by remember { mutableStateOf<List<McpServerLog>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    suspend fun loadLogs() {
        loading = true
        error = null
        runCatching { logs = host.client.mcpLogs(server.id) }
            .onFailure { error = it.message }
        loading = false
    }

    LaunchedEffect(server.id) { loadLogs() }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Logs"), onClose = onDismiss)
            if (!error.isNullOrBlank()) MarketBanner(text = error!!, tone = "danger")
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when {
                    loading -> MarketLoadingCard(YuyuStrings.t("Loading logs…"))
                    server.spec.isRemote && logs.isEmpty() -> {
                        MarketGroupedCard {
                            Box(modifier = Modifier.padding(16.dp)) {
                                Text(
                                    text = YuyuStrings.t("Remote HTTP servers do not emit local stderr logs. Check Activity for call errors."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    logs.isEmpty() -> {
                        MarketGroupedCard {
                            Box(modifier = Modifier.padding(16.dp)) {
                                Text(
                                    text = YuyuStrings.t("No stderr logs captured yet."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    else -> {
                        logs.forEach { log ->
                            MarketGroupedCard {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = log.folder.ifBlank { log.instance },
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = if (log.running) YuyuStrings.t("Running") else YuyuStrings.t("Stopped"),
                                                style = YuyuType.tag,
                                                // color-role: a server that is up, not an agent at work
                                                color = if (log.running) colors.success else colors.ink3,
                                            )
                                        }
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            if (log.text.isNotBlank()) {
                                                YuyuButton(
                                                    text = YuyuStrings.t("Copy"),
                                                    style = YuyuButtonStyle.Ghost,
                                                    compact = true,
                                                    onClick = {
                                                        clipboard.setText(AnnotatedString(log.text))
                                                        app.showToast(YuyuStrings.t("Copied"))
                                                    },
                                                )
                                            }
                                            if (log.running) {
                                                YuyuButton(
                                                    text = YuyuStrings.t("Stop"),
                                                    style = YuyuButtonStyle.Danger,
                                                    compact = true,
                                                    onClick = {
                                                        scope.launch {
                                                            runCatching {
                                                                host.client.stopMcp(server.id, log.instance)
                                                                loadLogs()
                                                            }.onFailure { error = it.message }
                                                        }
                                                    },
                                                )
                                            }
                                        }
                                    }
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(colors.codeBlock)
                                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                                            .padding(10.dp),
                                    ) {
                                        SelectionContainer {
                                            Text(
                                                text = log.text.ifBlank { YuyuStrings.t("(empty)") },
                                                style = YuyuType.code.copy(fontSize = 11.sp, lineHeight = 16.sp),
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
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpAdvancedSettingsSheet(
    app: AppModel,
    host: HostModel,
    server: MarketServer,
    instances: List<McpInstanceInfo>,
    projects: List<com.anzhiyu.yuyucode.kit.model.ProjectInfo>,
    busy: Boolean,
    onSaveServer: (MarketServer, triggerRecheck: Boolean) -> Unit,
    onReloadInstances: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var edit by remember(host, host.state.value.marketRoutes, server.id) {
        mutableStateOf<Pair<McpSpec, String>?>(null)
    }
    val endpointDraft = edit?.second ?: server.spec.commandLine
    val needsReview = edit?.first?.let { it != server.spec } == true
    LaunchedEffect(server.spec) {
        edit?.let { (base, text) ->
            if (text.trim() == server.spec.commandLine || base.running(text) == server.spec) edit = null
        }
    }
    var endpointError by remember { mutableStateOf<String?>(null) }
    val canEditEndpoint = server.source == "manual" || server.source == "imported"

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Server settings"), onClose = onDismiss)

            // 1. Server URL / command
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                MarketSectionHeader(title = if (server.spec.isRemote) YuyuStrings.t("Server URL") else YuyuStrings.t("Command"))
                MarketGroupedCard {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (canEditEndpoint) {
                            MarketTextField(
                                value = endpointDraft,
                                onValueChange = {
                                    edit = if (it == server.spec.commandLine) null else (edit?.first ?: server.spec) to it
                                    endpointError = null
                                },
                                placeholder = if (server.spec.isRemote) "https://mcp.example.com/mcp" else "npx -y @org/server",
                                mono = true,
                            )
                            if (!endpointError.isNullOrBlank()) {
                                MarketBanner(text = endpointError!!, tone = "danger")
                            }
                            if (needsReview) {
                                MarketBanner(text = YuyuStrings.t("MCP servers changed"), tone = "warning")
                                Text(text = server.spec.commandLine, style = YuyuType.code, color = colors.ink2)
                            }
                            YuyuButton(
                                text = if (needsReview) YuyuStrings.t("I've checked") else YuyuStrings.t("Save & re-check"),
                                compact = true,
                                enabled = !busy && endpointDraft.trim() != server.spec.commandLine,
                                onClick = {
                                    if (needsReview) {
                                        edit = server.spec to endpointDraft
                                        return@YuyuButton
                                    }
                                    val nextSpec = if (server.spec.isRemote) {
                                        server.spec.withUrl(endpointDraft)
                                    } else {
                                        server.spec.running(endpointDraft)
                                    }
                                    if (nextSpec == null) {
                                        endpointError = YuyuStrings.t("Invalid URL or command syntax.")
                                    } else {
                                        onSaveServer(server.copy(spec = nextSpec), true)
                                    }
                                },
                            )
                        } else {
                            SelectionContainer {
                                Text(text = server.spec.commandLine, style = YuyuType.code, color = colors.ink2)
                            }
                        }
                    }
                }
            }

            // 2. Project scope
            if (projects.isNotEmpty()) {
                val scopeMode = server.projects?.mode ?: "all"
                val scopePaths = server.projects?.paths.orEmpty().toSet()
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("Projects"))
                    MarketGroupedCard {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                listOf(
                                    "all" to YuyuStrings.t("All projects"),
                                    "only" to YuyuStrings.t("Only selected"),
                                    "except" to YuyuStrings.t("All except"),
                                ).forEach { (m, label) ->
                                    MarketFilterChip(
                                        label = label,
                                        selected = scopeMode == m,
                                        onClick = {
                                            val next = if (m == "all") null else McpProjects(mode = m, paths = scopePaths.toList())
                                            onSaveServer(server.withProjects(next), false)
                                        },
                                    )
                                }
                            }
                            if (scopeMode != "all") {
                                projects.forEachIndexed { idx, p ->
                                    if (idx > 0) MarketCardDivider(startIndent = 0.dp)
                                    val checked = p.path in scopePaths
                                    val onToggleScopePath: (Boolean) -> Unit = { on ->
                                        val nextPaths = if (on) scopePaths + p.path else scopePaths - p.path
                                        onSaveServer(
                                            server.withProjects(McpProjects(mode = scopeMode, paths = nextPaths.toList())),
                                            false,
                                        )
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .kettuSwitchRow(checked = checked, onCheckedChange = onToggleScopePath)
                                            .padding(vertical = 6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = p.name.ifBlank { p.path.substringAfterLast('/') },
                                            style = YuyuType.facts,
                                            color = colors.ink,
                                            modifier = Modifier.weight(1f),
                                        )
                                        YuyuSwitch(
                                            checked = checked,
                                            onCheckedChange = onToggleScopePath,
                                            decorative = true,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 3. Run mode
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                MarketSectionHeader(title = YuyuStrings.t("How it runs"))
                MarketGroupedCard {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val currentMode = server.runMode
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            listOf(
                                "session" to YuyuStrings.t("Per session"),
                                "folder" to YuyuStrings.t("Shared per folder"),
                                "all" to YuyuStrings.t("Shared by all"),
                                "agent" to YuyuStrings.t("Direct to agent"),
                            ).forEach { (m, label) ->
                                MarketFilterChip(
                                    label = label,
                                    selected = currentMode == m,
                                    onClick = {
                                        val nextRun = (server.run ?: McpRun()).copy(mode = m)
                                        onSaveServer(server.withRun(nextRun), false)
                                    },
                                )
                            }
                        }
                        if (currentMode == "agent") {
                            MarketBanner(
                                text = YuyuStrings.t("Direct to agent bypasses Kettu's proxy. Secrets are passed at session start and calls/tool toggles are not filtered by Kettu."),
                                tone = "warn",
                            )
                        }
                        Text(
                            text = YuyuStrings.tf("Idle timeout: %lld min · Start timeout: %lld s", server.idleMinutes, server.startSeconds),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                }
            }

            // 4. Active instances
            if (instances.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("Running instances"), count = instances.size)
                    MarketGroupedCard {
                        instances.forEachIndexed { idx, inst ->
                            if (idx > 0) MarketCardDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                // color-role: a server that is up, not an agent at work
                                MarketStatusDot(tone = if (inst.running) "ok" else "idle")
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = inst.folder.ifBlank { inst.sharing },
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = listOfNotNull(
                                            inst.sharing,
                                            inst.lastCallAt?.let { formatRelativeMillis(it) },
                                        ).joinToString(" · "),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                                if (inst.running) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Stop"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        onClick = {
                                            scope.launch {
                                                runCatching {
                                                    host.client.stopMcp(server.id, inst.id)
                                                    onReloadInstances()
                                                    app.showToast(YuyuStrings.t("Stopped"))
                                                }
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
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpTerminalAppsSheet(
    rows: List<McpTerminalRow>,
    agentNames: Map<String, String>,
    onSwitch: (McpTerminalRow, Boolean) -> Unit,
    onResolveDrift: (McpTerminalRow) -> Unit,
    onOpenBackups: (McpTerminalRow) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Terminal apps & backups"), onClose = onDismiss)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
            ) {
                MarketGroupedCard {
                    rows.forEachIndexed { idx, row ->
                        if (idx > 0) MarketCardDivider()
                        val title = McpTerminalApps.displayName(row.target, agentNames[row.target])
                        val sub = when {
                            row.unsupported == "no-bridge" -> YuyuStrings.t("Bridge unavailable")
                            row.unsupported != null -> YuyuStrings.t("Format not supported")
                            row.error != null -> YuyuStrings.tf("Cannot read config (%@)", row.error!!)
                            row.changed > 0 -> YuyuStrings.tf("%lld entries changed outside Kettu", row.changed)
                            row.on -> YuyuStrings.t("Using Kettu's servers")
                            row.own > 0 -> YuyuStrings.tf("%lld own servers", row.own)
                            else -> row.file
                        }
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .kettuSwitchRow(
                                        checked = row.on,
                                        enabled = !row.switchDisabled,
                                        onCheckedChange = { on -> onSwitch(row, on) },
                                    ),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
                                    Text(
                                        text = sub,
                                        style = YuyuType.facts,
                                        color = if (row.error != null) colors.dangerStrong else colors.ink3,
                                    )
                                }
                                YuyuSwitch(
                                    checked = row.on,
                                    enabled = !row.switchDisabled,
                                    // It moves once the change was confirmed and done, not here.
                                    onCheckedChange = { on -> onSwitch(row, on) },
                                    decorative = true,
                                )
                            }
                            if (row.changed > 0 || row.backedUpAt != null) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (row.changed > 0) {
                                        MarketTonalSmallButton(
                                            text = YuyuStrings.t("Resolve changes"),
                                            onClick = { onResolveDrift(row) },
                                        )
                                    }
                                    if (row.backedUpAt != null) {
                                        TextButton(onClick = { onOpenBackups(row) }) {
                                            Text(YuyuStrings.t("Backups"), color = colors.primaryInk)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
