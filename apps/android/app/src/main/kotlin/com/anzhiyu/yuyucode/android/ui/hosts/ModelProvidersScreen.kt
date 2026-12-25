package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.activity.compose.BackHandler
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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.applyProviderModelSync
import com.anzhiyu.yuyucode.kit.client.clearProviderApiKey
import com.anzhiyu.yuyucode.kit.client.createProvider
import com.anzhiyu.yuyucode.kit.client.discoverConfigProviders
import com.anzhiyu.yuyucode.kit.client.getProvider
import com.anzhiyu.yuyucode.kit.client.importConfigProvider
import com.anzhiyu.yuyucode.kit.client.listAllAgentProviders
import com.anzhiyu.yuyucode.kit.client.listProviders
import com.anzhiyu.yuyucode.kit.client.providerPresets
import com.anzhiyu.yuyucode.kit.client.refreshProviderBalance
import com.anzhiyu.yuyucode.kit.client.removeProvider
import com.anzhiyu.yuyucode.kit.client.setProviderApiKey
import com.anzhiyu.yuyucode.kit.client.syncProviderModels
import com.anzhiyu.yuyucode.kit.client.testProvider
import com.anzhiyu.yuyucode.kit.client.updateProvider
import com.anzhiyu.yuyucode.kit.model.AgentProvidersConfig
import com.anzhiyu.yuyucode.kit.model.DiscoveredConfigProvider
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.ProviderAuthKind
import com.anzhiyu.yuyucode.kit.model.ProviderConnectionState
import com.anzhiyu.yuyucode.kit.model.ProviderCreateInput
import com.anzhiyu.yuyucode.kit.model.ProviderEndpoints
import com.anzhiyu.yuyucode.kit.model.ProviderFormat
import com.anzhiyu.yuyucode.kit.model.ProviderImportInput
import com.anzhiyu.yuyucode.kit.model.ProviderImportLink
import com.anzhiyu.yuyucode.kit.model.ProviderModel
import com.anzhiyu.yuyucode.kit.model.ProviderModelSource
import com.anzhiyu.yuyucode.kit.model.ProviderPreset
import com.anzhiyu.yuyucode.kit.model.ProviderPresetCategory
import com.anzhiyu.yuyucode.kit.model.ProviderPresetsState
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.ProviderSyncApplyInput
import com.anzhiyu.yuyucode.kit.model.ProviderSyncModelsResult
import com.anzhiyu.yuyucode.kit.model.ProviderTestInput
import com.anzhiyu.yuyucode.kit.model.ProviderTestOutcome
import com.anzhiyu.yuyucode.kit.model.ProviderTestResult
import com.anzhiyu.yuyucode.kit.model.ProviderUpdatePatch

/**
 * Model Providers management screen for one computer (`g11-computers`).
 * Strictly honors the one-way provider/agent principle: providers manage only endpoints, keys,
 * balances, and models; agent bindings are chosen on each agent's page (shown read-only here).
 *
 * Exported cleanly for Integration route wiring and also supports built-in detail sub-navigation
 * via [BackHandler] when [onOpenDetail] is omitted.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelProvidersScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpenDetail: ((String) -> Unit)? = null,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var selectedProviderId by remember(host.id) { mutableStateOf<String?>(null) }
    var providers by remember(host.id) { mutableStateOf<List<HostModelProvider>>(emptyList()) }
    var discovered by remember(host.id) { mutableStateOf<List<DiscoveredConfigProvider>>(emptyList()) }
    var presets by remember(host.id) { mutableStateOf<ProviderPresetsState?>(null) }
    var agentConfigs by remember(host.id) { mutableStateOf<Map<String, AgentProvidersConfig>>(emptyMap()) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var importingId by remember(host.id) { mutableStateOf<String?>(null) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var showAddSheet by remember(host.id) { mutableStateOf(false) }
    var pendingImportDraft by remember(host.id) { mutableStateOf<ProviderImportLink?>(null) }
    val queuedImport by app.pendingProviderImport.collectAsState()

    LaunchedEffect(host.id, queuedImport) {
        val consumed = app.consumePendingProviderImport(host.id)
        if (consumed != null) {
            pendingImportDraft = consumed
            showAddSheet = true
        }
    }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            providers = host.client.listProviders()
            discovered = runCatching { host.client.discoverConfigProviders() }.getOrDefault(emptyList())
            agentConfigs = runCatching { host.client.listAllAgentProviders() }.getOrDefault(emptyMap())
            if (presets == null) {
                presets = runCatching { host.client.providerPresets(refresh = false) }.getOrNull()
            }
        }.onFailure { err ->
            error = err.message ?: YuyuStrings.t("Model providers are not supported by this computer.")
        }
        loading = false
    }

    LaunchedEffect(host.id, hostUi.linkVisual) {
        if (host.isOnline) reload() else loading = false
    }

    // Internal detail screen navigation when Integration has not wired a dedicated route yet.
    val activeDetailId = selectedProviderId
    if (activeDetailId != null) {
        BackHandler { selectedProviderId = null }
        ModelProviderDetailScreen(
            app = app,
            host = host,
            providerId = activeDetailId,
            initialProvider = providers.firstOrNull { it.id == activeDetailId },
            agentConfigs = agentConfigs,
            onBack = {
                selectedProviderId = null
                scope.launch { reload() }
            },
            onNavigate = onNavigate,
        )
        return
    }

    val unimportedDiscovered = remember(discovered) {
        discovered.filter { it.matchedProviderId.isNullOrBlank() }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Model providers"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (loading && providers.isNotEmpty()) {
                        Box(modifier = Modifier.size(38.dp), contentAlignment = Alignment.Center) {
                            DotMatrix(size = 14.dp, color = colors.control)
                        }
                    } else {
                        HostTopBarIconButton(
                            icon = YuyuIcon.Refresh,
                            enabled = host.isOnline && !loading,
                            onClick = { scope.launch { reload() } },
                            contentDescription = YuyuStrings.t("Refresh"),
                        )
                    }
                    HostTopBarIconButton(
                        icon = YuyuIcon.Plus,
                        enabled = host.isOnline,
                        onClick = { showAddSheet = true },
                        contentDescription = YuyuStrings.t("Add provider"),
                    )
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading && providers.isEmpty()) {
                item { HostLoadingCard(YuyuStrings.t("Loading model providers…")) }
            } else {
                // Discovered config providers from local agent files
                if (unimportedDiscovered.isNotEmpty()) {
                    item(key = "discovered_providers") {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Found in agent configs"),
                            count = unimportedDiscovered.size,
                        )
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            unimportedDiscovered.forEachIndexed { idx, disc ->
                                if (idx > 0) HostCardDivider()
                                val importing = importingId == disc.id
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(32.dp)
                                            .clip(RoundedCornerShape(9.dp))
                                            .background(colors.subtle),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        AgentMark(agentId = disc.agentId, size = 18.dp)
                                    }
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = disc.matchedPresetName ?: disc.effectiveHostLabel,
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val detail = buildList {
                                            add(disc.sourceFileName.ifBlank { disc.effectiveHarnessId })
                                            add(protocolLabel(disc.protocolKind))
                                            if (disc.keyFound && !disc.keyLast4.isNullOrBlank()) add("••••${disc.keyLast4}")
                                        }.joinToString(" · ")
                                        Text(
                                            text = detail,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    if (importing) {
                                        DotMatrix(size = 14.dp, color = colors.control)
                                    } else {
                                        YuyuButton(
                                            text = YuyuStrings.t("Import"),
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = {
                                                importingId = disc.id
                                                scope.launch {
                                                    runCatching {
                                                        host.client.importConfigProvider(
                                                            ProviderImportInput(
                                                                agentId = disc.agentId,
                                                                discoveredId = disc.id,
                                                                name = disc.matchedPresetName ?: disc.effectiveHostLabel,
                                                                bindAgent = false,
                                                            ),
                                                        )
                                                    }.onSuccess { res ->
                                                        app.showToast(YuyuStrings.tf("Imported %@", res.provider.name))
                                                        reload()
                                                    }.onFailure { err ->
                                                        error = err.message
                                                    }
                                                    importingId = null
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Configured providers list
                item(key = "configured_providers") {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Configured"),
                        count = providers.size,
                    )
                    Spacer(Modifier.height(4.dp))
                    if (providers.isEmpty()) {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 10.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(46.dp)
                                        .clip(RoundedCornerShape(13.dp))
                                        .background(colors.subtle),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Chip, size = 22.dp, tint = colors.ink2)
                                }
                                Text(
                                    text = YuyuStrings.t("No model providers yet"),
                                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("Add API keys and endpoints once, then choose them on any agent's page."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                Spacer(Modifier.height(2.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Add a provider"),
                                    icon = YuyuIcon.Plus,
                                    enabled = host.isOnline,
                                    onClick = { showAddSheet = true },
                                )
                            }
                        }
                    } else {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            providers.forEachIndexed { idx, provider ->
                                if (idx > 0) HostCardDivider()
                                ProviderListRow(
                                    provider = provider,
                                    usedByCount = countAgentsUsingProvider(agentConfigs, provider.id),
                                    onClick = {
                                        if (onOpenDetail != null) onOpenDetail(provider.id)
                                        else selectedProviderId = provider.id
                                    },
                                )
                            }
                        }
                    }
                }

                item(key = "providers_footnote") {
                    Text(
                        text = YuyuStrings.t("Providers supply endpoints, keys, and models. Choose which providers an agent uses on that agent's page."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            }
        }
    }

    if (showAddSheet) {
        AddModelProviderSheet(
            host = host,
            presetsState = presets,
            initialImport = pendingImportDraft,
            onRefreshPresets = {
                scope.launch {
                    runCatching { presets = host.client.providerPresets(refresh = true) }
                }
            },
            onCreated = { created ->
                showAddSheet = false
                pendingImportDraft = null
                app.showToast(YuyuStrings.tf("Added %@", created.name))
                scope.launch { reload() }
                if (onOpenDetail != null) onOpenDetail(created.id)
                else selectedProviderId = created.id
            },
            onDismiss = {
                showAddSheet = false
                pendingImportDraft = null
            },
        )
    }
}

@Composable
private fun ProviderListRow(
    provider: HostModelProvider,
    usedByCount: Int,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val statusColor = when (provider.status.state) {
        ProviderConnectionState.CONNECTED -> colors.ok
        ProviderConnectionState.AUTH_ERROR, ProviderConnectionState.ERROR, ProviderConnectionState.UNREACHABLE -> colors.dangerStrong
        ProviderConnectionState.UNKNOWN -> colors.faint
    }
    val balanceLabel = ProviderFormat.balance(provider.balance)
    val subtitle = buildList {
        provider.endpoints.primaryHost?.let { add(it) }
        add(YuyuStrings.tf("%lld models", provider.enabledModelsCount))
        if (usedByCount > 0) add(YuyuStrings.tf("%lld agents", usedByCount))
    }.joinToString(" · ")

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Chip, size = 18.dp, tint = colors.ink2)
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(2.dp)
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(statusColor)
                    .border(1.dp, colors.card, CircleShape),
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = provider.name,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (!provider.key.set && provider.authKind != ProviderAuthKind.NONE && !provider.isLocal) {
                    YuyuTag(
                        text = YuyuStrings.t("No key"),
                        color = colors.warning,
                        background = colors.warningTint,
                    )
                }
            }
            Text(
                text = subtitle,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (balanceLabel != null) {
            YuyuTag(
                text = balanceLabel,
                color = colors.success,
                background = colors.successTint,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
}

/**
 * Detail & configuration screen for a single model provider.
 * Strictly read-only on agent usage (`agentProviders.listAll`), linking to `AppRoute.AgentDetail`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelProviderDetailScreen(
    app: AppModel,
    host: HostModel,
    providerId: String,
    initialProvider: HostModelProvider? = null,
    agentConfigs: Map<String, AgentProvidersConfig> = emptyMap(),
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var provider by remember(providerId) { mutableStateOf(initialProvider) }
    var bindingsMap by remember(providerId) { mutableStateOf(agentConfigs) }
    var loading by remember(providerId) { mutableStateOf(initialProvider == null) }
    var busy by remember(providerId) { mutableStateOf(false) }
    var testing by remember(providerId) { mutableStateOf(false) }
    var refreshingBalance by remember(providerId) { mutableStateOf(false) }
    var syncingModels by remember(providerId) { mutableStateOf(false) }
    var testResult by remember(providerId) { mutableStateOf<ProviderTestResult?>(null) }
    var syncPreview by remember(providerId) { mutableStateOf<ProviderSyncModelsResult?>(null) }
    var error by remember(providerId) { mutableStateOf<String?>(null) }

    // Inline editors & dialogs
    var showRenameDialog by remember { mutableStateOf(false) }
    var renameDraft by remember { mutableStateOf("") }
    var showKeySheet by remember { mutableStateOf(false) }
    var keyDraft by remember { mutableStateOf("") }
    var confirmClearKey by remember { mutableStateOf(false) }
    var confirmRemove by remember { mutableStateOf(false) }
    var showAddModelDialog by remember { mutableStateOf(false) }
    var newModelIdDraft by remember { mutableStateOf("") }
    var newModelNameDraft by remember { mutableStateOf("") }
    var newModelCtxDraft by remember { mutableStateOf("128000") }
    var editingModelContext by remember { mutableStateOf<ProviderModel?>(null) }
    var modelSearch by remember { mutableStateOf("") }

    // Endpoint drafts
    var anthropicDraft by remember(providerId) { mutableStateOf(initialProvider?.endpoints?.anthropic.orEmpty()) }
    var chatDraft by remember(providerId) { mutableStateOf(initialProvider?.endpoints?.chat.orEmpty()) }
    var responsesDraft by remember(providerId) { mutableStateOf(initialProvider?.endpoints?.responses.orEmpty()) }

    fun syncDrafts(p: HostModelProvider) {
        anthropicDraft = p.endpoints.anthropic.orEmpty()
        chatDraft = p.endpoints.chat.orEmpty()
        responsesDraft = p.endpoints.responses.orEmpty()
    }

    suspend fun reload() {
        loading = provider == null
        error = null
        runCatching {
            val fresh = host.client.getProvider(providerId)
            provider = fresh
            if (fresh != null) syncDrafts(fresh)
            bindingsMap = runCatching { host.client.listAllAgentProviders() }.getOrDefault(bindingsMap)
        }.onFailure { err ->
            error = err.message
        }
        loading = false
    }

    LaunchedEffect(host.id, providerId) { reload() }

    val usedByAgents = remember(bindingsMap, hostUi.agents, providerId) {
        bindingsMap.entries
            .filter { (_, cfg) -> cfg.bindings.any { it.providerId == providerId } }
            .map { (agentId, cfg) ->
                val agent = hostUi.agents.firstOrNull { it.id == agentId }
                val mainModel = cfg.bindings.firstOrNull { it.providerId == providerId }?.mainModel.orEmpty()
                Triple(agentId, agent?.name ?: agentId, mainModel)
            }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = provider?.name ?: YuyuStrings.t("Provider"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Edit,
                    enabled = provider != null && !busy,
                    onClick = {
                        renameDraft = provider?.name.orEmpty()
                        showRenameDialog = true
                    },
                    contentDescription = YuyuStrings.t("Rename"),
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading && provider == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading provider…")) }
            } else if (provider == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("This model provider was removed."),
                            style = YuyuType.body,
                            color = colors.ink3,
                        )
                    }
                }
            } else {
                val p = provider!!

                // Hero & Test connection
                item(key = "prov_hero") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(colors.subtle),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Chip, size = 22.dp, tint = colors.ink)
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(text = p.name, style = YuyuType.navTitle, color = colors.ink)
                                val statusLine = buildList {
                                    add(connectionStateLabel(p.status.state))
                                    p.status.latencyMs?.let { add("$it ms") }
                                    p.endpoints.primaryHost?.let { add(it) }
                                }.joinToString(" · ")
                                Text(text = statusLine, style = YuyuType.facts, color = colors.ink3)
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            YuyuButton(
                                text = if (testing) YuyuStrings.t("Testing…") else YuyuStrings.t("Test connection"),
                                icon = if (testing) null else YuyuIcon.Test,
                                style = YuyuButtonStyle.Primary,
                                enabled = !testing && !busy,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    testing = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            host.client.testProvider(ProviderTestInput(providerId = p.id))
                                        }.onSuccess { res ->
                                            testResult = res
                                            reload()
                                        }.onFailure { err ->
                                            error = err.message
                                        }
                                        testing = false
                                    }
                                },
                            )
                            if (testing) {
                                DotMatrix(size = 16.dp, color = colors.control)
                            }
                        }

                        testResult?.let { res ->
                            Spacer(Modifier.height(10.dp))
                            val ok = res.outcome == ProviderTestOutcome.OK || res.outcome == ProviderTestOutcome.NO_MODELS_ENDPOINT
                            val msg = buildString {
                                append(testOutcomeLabel(res.outcome))
                                res.latencyMs?.let { append(" · $it ms") }
                                if (res.models.isNotEmpty()) append(" · ${YuyuStrings.tf("%lld models", res.models.size)}")
                                if (!res.message.isNullOrBlank()) append("\n${res.message}")
                            }
                            HostBanner(text = msg, tone = if (ok) "ok" else "danger")
                        }
                    }
                }

                // API key & Auth header
                item(key = "prov_key") {
                    YuyuSectionHeader(title = YuyuStrings.t("Authentication"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = YuyuStrings.t("API key"), style = YuyuType.rowTitle, color = colors.ink)
                                Text(
                                    text = if (p.key.set) {
                                        "••••${p.key.last4 ?: "****"}"
                                    } else {
                                        YuyuStrings.t("Not set")
                                    },
                                    style = YuyuType.mono.copy(fontSize = 13.sp),
                                    color = if (p.key.set) colors.ink2 else colors.ink3,
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuButton(
                                    text = if (p.key.set) YuyuStrings.t("Replace") else YuyuStrings.t("Set key"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = {
                                        keyDraft = ""
                                        showKeySheet = true
                                    },
                                )
                                if (p.key.set) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Clear"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = { confirmClearKey = true },
                                    )
                                }
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        Text(text = YuyuStrings.t("Auth header"), style = YuyuType.facts, color = colors.ink3)
                        Spacer(Modifier.height(6.dp))
                        YuyuSegmentedControl(
                            options = listOf(
                                ProviderAuthKind.BEARER to "Bearer",
                                ProviderAuthKind.X_API_KEY to "x-api-key",
                                ProviderAuthKind.NONE to YuyuStrings.t("None"),
                            ),
                            selected = p.authKind,
                            onSelect = { nextAuth ->
                                if (nextAuth != p.authKind) {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            provider = host.client.updateProvider(p.id, ProviderUpdatePatch(authKind = nextAuth))
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }

                // Balance section
                if (p.balanceSpec != null || p.balance != null) {
                    item(key = "prov_balance") {
                        YuyuSectionHeader(title = YuyuStrings.t("Balance"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = ProviderFormat.balance(p.balance) ?: YuyuStrings.t("Unavailable"),
                                        style = YuyuType.navTitle.tabular,
                                        color = colors.ink,
                                    )
                                    p.balance?.error?.takeIf { it.isNotBlank() }?.let { errText ->
                                        Text(text = errText, style = YuyuType.facts, color = colors.dangerStrong)
                                    }
                                }
                                if (refreshingBalance) {
                                    DotMatrix(size = 15.dp, color = colors.control)
                                } else {
                                    YuyuButton(
                                        text = YuyuStrings.t("Refresh"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = {
                                            refreshingBalance = true
                                            scope.launch {
                                                runCatching {
                                                    val updatedBal = host.client.refreshProviderBalance(p.id)
                                                    provider = provider?.copy(balance = updatedBal)
                                                }.onFailure { error = it.message }
                                                refreshingBalance = false
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                // Endpoints section
                item(key = "prov_endpoints") {
                    YuyuSectionHeader(title = YuyuStrings.t("Endpoints"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(text = "Anthropic", style = YuyuType.facts, color = colors.ink3)
                            HostTextField(
                                value = anthropicDraft,
                                onValueChange = { anthropicDraft = it },
                                placeholder = "https://api.example.com/anthropic",
                                mono = true,
                            )
                            Text(text = "OpenAI Chat", style = YuyuType.facts, color = colors.ink3)
                            HostTextField(
                                value = chatDraft,
                                onValueChange = { chatDraft = it },
                                placeholder = "https://api.example.com/v1",
                                mono = true,
                            )
                            Text(text = "OpenAI Responses", style = YuyuType.facts, color = colors.ink3)
                            HostTextField(
                                value = responsesDraft,
                                onValueChange = { responsesDraft = it },
                                placeholder = "https://api.example.com/v1",
                                mono = true,
                            )

                            val dirty = anthropicDraft.trim() != p.endpoints.anthropic.orEmpty().trim() ||
                                chatDraft.trim() != p.endpoints.chat.orEmpty().trim() ||
                                responsesDraft.trim() != p.endpoints.responses.orEmpty().trim()

                            YuyuButton(
                                text = YuyuStrings.t("Save endpoints"),
                                compact = true,
                                enabled = dirty && !busy,
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            val next = ProviderEndpoints(
                                                anthropic = anthropicDraft.trim().ifEmpty { null },
                                                chat = chatDraft.trim().ifEmpty { null },
                                                responses = responsesDraft.trim().ifEmpty { null },
                                            )
                                            val updated = host.client.updateProvider(p.id, ProviderUpdatePatch(endpoints = next))
                                            provider = updated
                                            syncDrafts(updated)
                                            app.showToast(YuyuStrings.t("Endpoints saved"))
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )

                            if (!p.presetId.isNullOrBlank()) {
                                HostCardDivider(startIndent = 0.dp)
                                HostSwitchRow(
                                    title = YuyuStrings.t("Follow preset updates"),
                                    subtitle = YuyuStrings.t("Keep preset model metadata and pricing updated automatically"),
                                    checked = p.followPresetUpdates,
                                    enabled = !busy,
                                    onCheckedChange = { on ->
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                provider = host.client.updateProvider(
                                                    p.id,
                                                    ProviderUpdatePatch(followPresetUpdates = on),
                                                )
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                // Models section
                item(key = "prov_models") {
                    val filteredModels = remember(p.models, modelSearch) {
                        val q = modelSearch.trim().lowercase()
                        if (q.isEmpty()) p.models else p.models.filter {
                            it.id.lowercase().contains(q) || it.displayName.lowercase().contains(q)
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Models"),
                            count = p.enabledModelsCount,
                            modifier = Modifier.weight(1f),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (syncingModels) {
                                DotMatrix(size = 14.dp, color = colors.control)
                            } else {
                                YuyuButton(
                                    text = YuyuStrings.t("Sync"),
                                    icon = YuyuIcon.Refresh,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = {
                                        syncingModels = true
                                        error = null
                                        scope.launch {
                                            runCatching {
                                                syncPreview = host.client.syncProviderModels(p.id)
                                            }.onFailure { error = it.message }
                                            syncingModels = false
                                        }
                                    },
                                )
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Add"),
                                icon = YuyuIcon.Plus,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !busy,
                                onClick = {
                                    newModelIdDraft = ""
                                    newModelNameDraft = ""
                                    newModelCtxDraft = "128000"
                                    showAddModelDialog = true
                                },
                            )
                        }
                    }
                    Spacer(Modifier.height(6.dp))

                    if (p.models.size > 6) {
                        HostTextField(
                            value = modelSearch,
                            onValueChange = { modelSearch = it },
                            placeholder = YuyuStrings.t("Filter models…"),
                        )
                        Spacer(Modifier.height(8.dp))
                    }

                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        if (filteredModels.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("No models match."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(14.dp),
                            )
                        } else {
                            filteredModels.forEachIndexed { idx, model ->
                                if (idx > 0) HostCardDivider()
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { editingModelContext = model }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = model.displayName,
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val meta = buildList {
                                            if (model.displayName != model.id) add(model.id)
                                            model.contextWindow?.takeIf { it > 0 }?.let { add(ProviderFormat.contextTokens(it)) }
                                            model.price?.let { pr ->
                                                add("${ProviderFormat.compactPriceAmount(pr.input, pr.currency)} / ${ProviderFormat.compactPriceAmount(pr.output, pr.currency)}")
                                            }
                                            if (model.source == ProviderModelSource.CUSTOM) add(YuyuStrings.t("Custom"))
                                        }.joinToString(" · ")
                                        if (meta.isNotBlank()) {
                                            Text(
                                                text = meta,
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    YuyuSwitch(
                                        checked = model.enabled,
                                        enabled = !busy,
                                        onCheckedChange = { on ->
                                            val updatedModels = p.models.map { m ->
                                                if (m.id == model.id) m.copy(enabled = on, userModified = true) else m
                                            }
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    provider = host.client.updateProvider(p.id, ProviderUpdatePatch(models = updatedModels))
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

                // Read-only "Used in" agents section (strictly honoring one-way provider/agent principle)
                item(key = "prov_used_in") {
                    YuyuSectionHeader(title = YuyuStrings.t("Used in"), count = usedByAgents.size)
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        if (usedByAgents.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("Not selected by any agent yet. Choose model providers on each agent's page."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(14.dp),
                            )
                        } else {
                            usedByAgents.forEachIndexed { idx, (agentId, agentName, mainModel) ->
                                if (idx > 0) HostCardDivider()
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onNavigate(AppRoute.AgentDetail(host.id, agentId)) }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    AgentMark(agentId = agentId, size = 20.dp)
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = agentName, style = YuyuType.rowTitle, color = colors.ink)
                                        if (mainModel.isNotBlank()) {
                                            Text(text = mainModel, style = YuyuType.facts, color = colors.ink3)
                                        }
                                    }
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                }
                            }
                        }
                    }
                }

                // Remove provider
                item(key = "prov_remove") {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                        YuyuButton(
                            text = YuyuStrings.t("Remove provider"),
                            icon = YuyuIcon.Trash,
                            style = YuyuButtonStyle.Danger,
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { confirmRemove = true },
                        )
                    }
                }
            }
        }
    }

    // Rename dialog
    if (showRenameDialog && provider != null) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename provider"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                HostTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it.take(64) },
                    placeholder = YuyuStrings.t("Provider name"),
                )
            },
            confirmButton = {
                TextButton(
                    enabled = renameDraft.trim().isNotEmpty() && !busy,
                    onClick = {
                        val next = renameDraft.trim()
                        showRenameDialog = false
                        busy = true
                        scope.launch {
                            runCatching {
                                provider = host.client.updateProvider(providerId, ProviderUpdatePatch(name = next))
                                app.showToast(YuyuStrings.t("Renamed"))
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Save"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { showRenameDialog = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    // API key bottom sheet
    if (showKeySheet && provider != null) {
        ModalBottomSheet(
            onDismissRequest = { showKeySheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(text = YuyuStrings.t("Set API key"), style = YuyuType.navTitle, color = colors.ink)
                Text(
                    text = YuyuStrings.tf("Sent directly to %@ over your encrypted connection. This phone stores no copy.", hostUi.name),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
                HostTextField(
                    value = keyDraft,
                    onValueChange = { keyDraft = it },
                    placeholder = "sk-...",
                    mono = true,
                    secret = true,
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        modifier = Modifier.weight(1f),
                        onClick = { showKeySheet = false },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Save"),
                        enabled = keyDraft.trim().isNotEmpty() && !busy,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            val trimmed = keyDraft.trim()
                            showKeySheet = false
                            busy = true
                            scope.launch {
                                runCatching {
                                    provider = host.client.setProviderApiKey(providerId, trimmed)
                                    app.showToast(YuyuStrings.t("API key saved"))
                                }.onFailure { error = it.message }
                                busy = false
                            }
                        },
                    )
                }
                Spacer(Modifier.height(8.dp))
            }
        }
    }

    // Sync models diff preview dialog
    syncPreview?.let { diff ->
        AlertDialog(
            onDismissRequest = { syncPreview = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Sync models"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.tf("Found %lld upstream models.", diff.upstreamCount),
                        style = YuyuType.body,
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.tf("%lld new · %lld missing · %lld unchanged", diff.added.size, diff.missing.size, diff.unchanged.size),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = diff.added.isNotEmpty() && !busy,
                    onClick = {
                        val toAdd = diff.added.map { it.toSyncedModel(enabled = true) }
                        syncPreview = null
                        busy = true
                        scope.launch {
                            runCatching {
                                provider = host.client.applyProviderModelSync(
                                    ProviderSyncApplyInput(providerId = providerId, add = toAdd),
                                )
                                app.showToast(YuyuStrings.t("Models updated"))
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Add new"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { syncPreview = null }) { Text(YuyuStrings.t("Close"), color = colors.ink2) }
            },
        )
    }

    // Add custom model dialog
    if (showAddModelDialog && provider != null) {
        val current = provider!!
        AlertDialog(
            onDismissRequest = { showAddModelDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Add custom model"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    HostTextField(
                        value = newModelIdDraft,
                        onValueChange = { newModelIdDraft = it },
                        placeholder = YuyuStrings.t("Model ID (e.g. gpt-4.1)"),
                        mono = true,
                    )
                    HostTextField(
                        value = newModelNameDraft,
                        onValueChange = { newModelNameDraft = it },
                        placeholder = YuyuStrings.t("Display name (optional)"),
                    )
                    HostTextField(
                        value = newModelCtxDraft,
                        onValueChange = { newModelCtxDraft = it.filter(Char::isDigit) },
                        placeholder = YuyuStrings.t("Context window tokens (optional)"),
                        mono = true,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = newModelIdDraft.trim().isNotEmpty() && !busy,
                    onClick = {
                        val id = newModelIdDraft.trim()
                        val added = ProviderModel(
                            id = id,
                            name = newModelNameDraft.trim().ifEmpty { null },
                            contextWindow = newModelCtxDraft.toIntOrNull()?.takeIf { it > 0 },
                            enabled = true,
                            source = ProviderModelSource.CUSTOM,
                            userModified = true,
                        )
                        val nextModels = current.models.filterNot { it.id == id } + added
                        showAddModelDialog = false
                        busy = true
                        scope.launch {
                            runCatching {
                                provider = host.client.updateProvider(current.id, ProviderUpdatePatch(models = nextModels))
                                app.showToast(YuyuStrings.t("Model added"))
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Add"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { showAddModelDialog = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    // Model context window editor sheet
    editingModelContext?.let { targetModel ->
        val current = provider
        if (current != null) {
            ModalBottomSheet(
                onDismissRequest = { editingModelContext = null },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = colors.card,
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .padding(horizontal = 18.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(text = targetModel.displayName, style = YuyuType.navTitle, color = colors.ink)
                    Text(text = YuyuStrings.t("Context window"), style = YuyuType.section, color = colors.ink3)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val options: List<Int?> = listOf(null) + ProviderFormat.contextWindowPresets
                        options.forEach { preset ->
                            val selected = targetModel.contextWindow == preset
                            val label = preset?.let { ProviderFormat.contextTokens(it) } ?: YuyuStrings.t("Auto")
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(9.dp))
                                    .background(if (selected) colors.primaryBg else colors.subtle)
                                    .border(0.5.dp, if (selected) colors.control else colors.line, RoundedCornerShape(9.dp))
                                    .clickable {
                                        val nextModels = current.models.map { m ->
                                            if (m.id == targetModel.id) m.copy(contextWindow = preset, userModified = true) else m
                                        }
                                        editingModelContext = null
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                provider = host.client.updateProvider(current.id, ProviderUpdatePatch(models = nextModels))
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    }
                                    .padding(horizontal = 12.dp, vertical = 7.dp),
                            ) {
                                Text(
                                    text = label,
                                    style = YuyuType.buttonSmall,
                                    color = if (selected) colors.primaryInk else colors.ink2,
                                )
                            }
                        }
                    }
                    if (targetModel.source == ProviderModelSource.CUSTOM) {
                        YuyuButton(
                            text = YuyuStrings.t("Remove custom model"),
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                val nextModels = current.models.filterNot { it.id == targetModel.id }
                                editingModelContext = null
                                busy = true
                                scope.launch {
                                    runCatching {
                                        provider = host.client.updateProvider(current.id, ProviderUpdatePatch(models = nextModels))
                                    }.onFailure { error = it.message }
                                    busy = false
                                }
                            },
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
        }
    }

    if (confirmClearKey) {
        AlertDialog(
            onDismissRequest = { confirmClearKey = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Clear API key?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("Agents using this provider will stop working until a new key is set."), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClearKey = false
                        busy = true
                        scope.launch {
                            runCatching {
                                provider = host.client.clearProviderApiKey(providerId)
                                app.showToast(YuyuStrings.t("API key cleared"))
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Clear"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearKey = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (confirmRemove && provider != null) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Remove %@?", provider!!.name), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("This removes the provider and its stored key from this computer."), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.removeProvider(providerId)
                                app.showToast(YuyuStrings.t("Provider removed"))
                                onBack()
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Remove"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemove = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

/** 3-step Add Provider bottom sheet: Pick Preset/Custom -> Credentials & Endpoints + Test -> Models & Create. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddModelProviderSheet(
    host: HostModel,
    presetsState: ProviderPresetsState?,
    initialImport: ProviderImportLink? = null,
    onRefreshPresets: () -> Unit,
    onCreated: (HostModelProvider) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val initialMatchedPreset = remember(initialImport, presetsState) {
        val pid = initialImport?.presetId?.takeIf { it.isNotBlank() } ?: return@remember null
        presetsState?.presets?.firstOrNull { it.id.equals(pid, ignoreCase = true) }
    }

    var step by remember(initialImport) { mutableStateOf(if (initialImport != null) 1 else 0) }
    var selectedPreset by remember(initialImport) { mutableStateOf(initialMatchedPreset) }
    var name by remember(initialImport) {
        mutableStateOf(initialImport?.name ?: initialMatchedPreset?.name.orEmpty())
    }
    var apiKey by remember(initialImport) { mutableStateOf(initialImport?.apiKey.orEmpty()) }
    var authKind by remember(initialImport) {
        mutableStateOf(initialImport?.authKind ?: initialMatchedPreset?.authKind ?: ProviderAuthKind.BEARER)
    }
    var anthropicUrl by remember(initialImport) {
        mutableStateOf(initialImport?.endpoints?.anthropic ?: initialMatchedPreset?.endpoints?.anthropic.orEmpty())
    }
    var chatUrl by remember(initialImport) {
        mutableStateOf(
            initialImport?.endpoints?.chat
                ?: initialImport?.baseUrl
                ?: initialMatchedPreset?.endpoints?.chat.orEmpty(),
        )
    }
    var responsesUrl by remember(initialImport) {
        mutableStateOf(initialImport?.endpoints?.responses ?: initialMatchedPreset?.endpoints?.responses.orEmpty())
    }
    var customModelId by remember { mutableStateOf("") }
    val draftModels = remember(initialImport) {
        mutableStateListOf<ProviderModel>().apply {
            val importedModels = initialImport?.models.orEmpty()
            if (importedModels.isNotEmpty()) {
                importedModels.forEach { mid ->
                    add(ProviderModel(id = mid, enabled = true, source = ProviderModelSource.CUSTOM))
                }
            } else {
                initialMatchedPreset?.models?.forEach { pm ->
                    add(pm.toProviderModel(enabled = pm.recommended != false))
                }
            }
        }
    }

    // Backfill preset endpoints/defaults when presets finish loading asynchronously after an import link opened.
    LaunchedEffect(initialImport, initialMatchedPreset) {
        if (initialImport != null && initialMatchedPreset != null && selectedPreset == null) {
            selectedPreset = initialMatchedPreset
            if (name.isBlank()) name = initialMatchedPreset.name
            if (initialImport.authKind == null) authKind = initialMatchedPreset.authKind
            if (anthropicUrl.isBlank()) anthropicUrl = initialMatchedPreset.endpoints.anthropic.orEmpty()
            if (chatUrl.isBlank()) chatUrl = initialMatchedPreset.endpoints.chat.orEmpty()
            if (responsesUrl.isBlank()) responsesUrl = initialMatchedPreset.endpoints.responses.orEmpty()
            if (draftModels.isEmpty()) {
                initialMatchedPreset.models.forEach { pm ->
                    draftModels.add(pm.toProviderModel(enabled = pm.recommended != false))
                }
            }
        }
    }

    val mergedHeaders: Map<String, String>? = remember(selectedPreset, initialImport) {
        val combined = LinkedHashMap<String, String>()
        selectedPreset?.headers?.let(combined::putAll)
        initialImport?.headers?.let(combined::putAll)
        combined.takeIf { it.isNotEmpty() }
    }
    val effectiveCurrency: String? = initialImport?.currency ?: selectedPreset?.currency

    var presetQuery by remember { mutableStateOf("") }
    var testing by remember { mutableStateOf(false) }
    var testResult by remember { mutableStateOf<ProviderTestResult?>(null) }
    var creating by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun applyPreset(preset: ProviderPreset?) {
        selectedPreset = preset
        name = preset?.name.orEmpty()
        authKind = preset?.authKind ?: ProviderAuthKind.BEARER
        anthropicUrl = preset?.endpoints?.anthropic.orEmpty()
        chatUrl = preset?.endpoints?.chat.orEmpty()
        responsesUrl = preset?.endpoints?.responses.orEmpty()
        draftModels.clear()
        preset?.models?.forEach { pm ->
            draftModels.add(pm.toProviderModel(enabled = pm.recommended != false))
        }
        testResult = null
        error = null
        step = 1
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
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = when (step) {
                        0 -> YuyuStrings.t("Add model provider")
                        1 -> YuyuStrings.t("Configure endpoint")
                        else -> YuyuStrings.t("Select models")
                    },
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                TextButton(onClick = onDismiss) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                when (step) {
                    0 -> {
                        val allPresets = presetsState?.presets.orEmpty()
                        if (allPresets.isNotEmpty()) {
                            HostTextField(
                                value = presetQuery,
                                onValueChange = { presetQuery = it },
                                placeholder = YuyuStrings.t("Search presets"),
                            )
                        }
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            HostNavRow(
                                title = YuyuStrings.t("Custom API provider"),
                                subtitle = YuyuStrings.t("Any OpenAI-compatible or Anthropic-compatible endpoint"),
                                icon = YuyuIcon.Sliders,
                                iconTint = colors.primaryInk,
                                onClick = { applyPreset(null) },
                            )
                        }
                        val grouped = allPresets.filter { it.matchesSearch(presetQuery) }.groupBy { it.category }
                        if (allPresets.isEmpty()) {
                            YuyuButton(
                                text = YuyuStrings.t("Load provider presets"),
                                icon = YuyuIcon.Refresh,
                                style = YuyuButtonStyle.Subtle,
                                onClick = onRefreshPresets,
                            )
                        } else {
                            ProviderPresetCategory.entries.forEach { cat ->
                                val list = grouped[cat].orEmpty()
                                if (list.isNotEmpty()) {
                                    YuyuSectionHeader(title = presetCategoryLabel(cat), count = list.size)
                                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                        list.forEachIndexed { idx, preset ->
                                            if (idx > 0) HostCardDivider()
                                            HostNavRow(
                                                title = preset.name,
                                                subtitle = preset.endpoints.primaryHost ?: YuyuStrings.tf("%lld models", preset.models.size),
                                                icon = YuyuIcon.Chip,
                                                onClick = { applyPreset(preset) },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    1 -> {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                HostTextField(
                                    value = name,
                                    onValueChange = { name = it },
                                    placeholder = YuyuStrings.t("Provider name"),
                                )
                                HostTextField(
                                    value = apiKey,
                                    onValueChange = { apiKey = it },
                                    placeholder = YuyuStrings.t("API key (optional for local)"),
                                    mono = true,
                                    secret = true,
                                )
                                YuyuSegmentedControl(
                                    options = listOf(
                                        ProviderAuthKind.BEARER to "Bearer",
                                        ProviderAuthKind.X_API_KEY to "x-api-key",
                                        ProviderAuthKind.NONE to YuyuStrings.t("None"),
                                    ),
                                    selected = authKind,
                                    onSelect = { authKind = it },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Text(text = YuyuStrings.t("OpenAI Chat base URL"), style = YuyuType.facts, color = colors.ink3)
                                HostTextField(
                                    value = chatUrl,
                                    onValueChange = { chatUrl = it },
                                    placeholder = "https://api.example.com/v1",
                                    mono = true,
                                )
                                Text(text = YuyuStrings.t("Anthropic base URL"), style = YuyuType.facts, color = colors.ink3)
                                HostTextField(
                                    value = anthropicUrl,
                                    onValueChange = { anthropicUrl = it },
                                    placeholder = "https://api.example.com/anthropic",
                                    mono = true,
                                )
                                Text(text = YuyuStrings.t("OpenAI Responses base URL"), style = YuyuType.facts, color = colors.ink3)
                                HostTextField(
                                    value = responsesUrl,
                                    onValueChange = { responsesUrl = it },
                                    placeholder = "https://api.example.com/v1",
                                    mono = true,
                                )

                                val builtEndpoints = ProviderEndpoints(
                                    anthropic = anthropicUrl.trim().ifEmpty { null },
                                    chat = chatUrl.trim().ifEmpty { null },
                                    responses = responsesUrl.trim().ifEmpty { null },
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    YuyuButton(
                                        text = if (testing) YuyuStrings.t("Testing…") else YuyuStrings.t("Test connection"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = !testing && builtEndpoints.availableProtocols.isNotEmpty(),
                                        onClick = {
                                            testing = true
                                            error = null
                                            scope.launch {
                                                runCatching {
                                                    host.client.testProvider(
                                                        ProviderTestInput(
                                                            endpoints = builtEndpoints,
                                                            authKind = authKind,
                                                            headers = mergedHeaders,
                                                            apiKey = apiKey.trim().ifEmpty { null },
                                                        ),
                                                    )
                                                }.onSuccess { res ->
                                                    testResult = res
                                                    res.models.forEach { disc ->
                                                        if (draftModels.none { it.id == disc.id }) {
                                                            draftModels.add(disc.toSyncedModel(enabled = draftModels.size < 8))
                                                        }
                                                    }
                                                }.onFailure { error = it.message }
                                                testing = false
                                            }
                                        },
                                    )
                                    if (testing) DotMatrix(size = 14.dp, color = colors.control)
                                }

                                testResult?.let { res ->
                                    val ok = res.outcome == ProviderTestOutcome.OK || res.outcome == ProviderTestOutcome.NO_MODELS_ENDPOINT
                                    HostBanner(
                                        text = buildString {
                                            append(testOutcomeLabel(res.outcome))
                                            res.latencyMs?.let { append(" · $it ms") }
                                            if (res.models.isNotEmpty()) append(" · ${YuyuStrings.tf("%lld models", res.models.size)}")
                                        },
                                        tone = if (ok) "ok" else "danger",
                                    )
                                }
                            }
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Back"),
                                style = YuyuButtonStyle.Subtle,
                                modifier = Modifier.weight(1f),
                                onClick = { step = 0 },
                            )
                            val hasUrl = anthropicUrl.isNotBlank() || chatUrl.isNotBlank() || responsesUrl.isNotBlank()
                            YuyuButton(
                                text = YuyuStrings.t("Next"),
                                enabled = name.trim().isNotEmpty() && hasUrl,
                                modifier = Modifier.weight(1f),
                                onClick = { step = 2 },
                            )
                        }
                    }

                    else -> {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                HostTextField(
                                    value = customModelId,
                                    onValueChange = { customModelId = it },
                                    placeholder = YuyuStrings.t("Add model ID…"),
                                    mono = true,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Add"),
                                    compact = true,
                                    enabled = customModelId.trim().isNotEmpty(),
                                    onClick = {
                                        val id = customModelId.trim()
                                        if (draftModels.none { it.id == id }) {
                                            draftModels.add(0, ProviderModel(id = id, enabled = true, source = ProviderModelSource.CUSTOM))
                                        }
                                        customModelId = ""
                                    },
                                )
                            }
                        }

                        if (draftModels.isNotEmpty()) {
                            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                draftModels.forEachIndexed { idx, model ->
                                    if (idx > 0) HostCardDivider()
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = model.displayName,
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        YuyuSwitch(
                                            checked = model.enabled,
                                            onCheckedChange = { on ->
                                                draftModels[idx] = model.copy(enabled = on)
                                            },
                                        )
                                    }
                                }
                            }
                        }

                        if (!error.isNullOrBlank()) {
                            HostBanner(text = error!!, tone = "danger")
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Back"),
                                style = YuyuButtonStyle.Subtle,
                                modifier = Modifier.weight(1f),
                                onClick = { step = 1 },
                            )
                            YuyuButton(
                                text = if (creating) YuyuStrings.t("Creating…") else YuyuStrings.t("Create"),
                                enabled = !creating && name.trim().isNotEmpty(),
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    creating = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            host.client.createProvider(
                                                ProviderCreateInput(
                                                    name = name.trim(),
                                                    icon = selectedPreset?.icon,
                                                    presetId = selectedPreset?.id,
                                                    followPresetUpdates = selectedPreset != null,
                                                    endpoints = ProviderEndpoints(
                                                        anthropic = anthropicUrl.trim().ifEmpty { null },
                                                        chat = chatUrl.trim().ifEmpty { null },
                                                        responses = responsesUrl.trim().ifEmpty { null },
                                                    ),
                                                    authKind = authKind,
                                                    headers = mergedHeaders,
                                                    apiKey = apiKey.trim().ifEmpty { null },
                                                    currency = effectiveCurrency,
                                                    balanceSpec = selectedPreset?.balance,
                                                    models = draftModels.toList(),
                                                ),
                                            )
                                        }.onSuccess { created ->
                                            creating = false
                                            onCreated(created)
                                        }.onFailure { err ->
                                            creating = false
                                            error = err.message ?: YuyuStrings.t("Could not create provider")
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

private fun countAgentsUsingProvider(
    agentConfigs: Map<String, AgentProvidersConfig>,
    providerId: String,
): Int = agentConfigs.values.count { cfg -> cfg.bindings.any { it.providerId == providerId } }

private fun protocolLabel(proto: ProviderProtocol): String = when (proto) {
    ProviderProtocol.ANTHROPIC -> "Anthropic"
    ProviderProtocol.CHAT -> "OpenAI Chat"
    ProviderProtocol.RESPONSES -> "Responses"
    ProviderProtocol.GEMINI -> "Gemini"
}

private fun presetCategoryLabel(cat: ProviderPresetCategory): String = when (cat) {
    ProviderPresetCategory.PARTNER -> if (YuyuStrings.isChinese()) "合作伙伴 · 赞助" else "Partners · Sponsored" // yuyu: ours
    ProviderPresetCategory.OFFICIAL -> YuyuStrings.t("Official")
    ProviderPresetCategory.CODING_PLAN -> YuyuStrings.t("Coding plans")
    ProviderPresetCategory.AGGREGATOR -> YuyuStrings.t("Aggregators")
    ProviderPresetCategory.LOCAL -> YuyuStrings.t("Local")
}

private fun connectionStateLabel(state: ProviderConnectionState): String = when (state) {
    ProviderConnectionState.CONNECTED -> YuyuStrings.t("Connected")
    ProviderConnectionState.AUTH_ERROR -> YuyuStrings.t("Auth error")
    ProviderConnectionState.UNREACHABLE -> YuyuStrings.t("Unreachable")
    ProviderConnectionState.ERROR -> YuyuStrings.t("Error")
    ProviderConnectionState.UNKNOWN -> YuyuStrings.t("Not tested")
}

private fun testOutcomeLabel(outcome: ProviderTestOutcome): String = when (outcome) {
    ProviderTestOutcome.OK -> YuyuStrings.t("Connection verified")
    ProviderTestOutcome.NO_MODELS_ENDPOINT -> YuyuStrings.t("Reachable (no /models list)")
    ProviderTestOutcome.AUTH_ERROR -> YuyuStrings.t("Authentication failed")
    ProviderTestOutcome.UNREACHABLE -> YuyuStrings.t("Endpoint unreachable")
    ProviderTestOutcome.ERROR -> YuyuStrings.t("Connection test failed")
}
