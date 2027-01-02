package com.anzhiyu.yuyucode.android.ui.hosts

import android.Manifest
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.AccountAction
import com.anzhiyu.yuyucode.android.app.AccountConfirmationChanged
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.ProviderMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.agentColorValue
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopSettingsSection
import com.anzhiyu.yuyucode.android.ui.remotedesktop.rememberRemoteDesktopStatus
import com.anzhiyu.yuyucode.android.ui.requests.formatProblemReportFailure
import com.anzhiyu.yuyucode.kit.client.CODEX_DEVICE_URL
import com.anzhiyu.yuyucode.kit.client.activateProvider
import com.anzhiyu.yuyucode.kit.client.addAgent
import com.anzhiyu.yuyucode.kit.client.agentEnvironment
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.autoCompact
import com.anzhiyu.yuyucode.kit.client.buildReport
import com.anzhiyu.yuyucode.kit.client.cancelAgentTask
import com.anzhiyu.yuyucode.kit.client.checkAgentUpdates
import com.anzhiyu.yuyucode.kit.client.checkAgents
import com.anzhiyu.yuyucode.kit.client.claudeSettings
import com.anzhiyu.yuyucode.kit.client.clearApiKey
import com.anzhiyu.yuyucode.kit.client.clearUsageRecord
import com.anzhiyu.yuyucode.kit.client.connectCloudflare
import com.anzhiyu.yuyucode.kit.client.deviceActivity
import com.anzhiyu.yuyucode.kit.client.diagnosticsStatus
import com.anzhiyu.yuyucode.kit.client.disconnectAllForwards
import com.anzhiyu.yuyucode.kit.client.draftReport
import com.anzhiyu.yuyucode.kit.client.forwardsStatus
import com.anzhiyu.yuyucode.kit.client.gitTools
import com.anzhiyu.yuyucode.kit.client.hostDetails
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.importMemory
import com.anzhiyu.yuyucode.kit.client.inboxStatus
import com.anzhiyu.yuyucode.kit.client.isCloudflareToken
import com.anzhiyu.yuyucode.kit.client.lightAgents
import com.anzhiyu.yuyucode.kit.client.listLoopbackPorts
import com.anzhiyu.yuyucode.kit.client.logOut
import com.anzhiyu.yuyucode.kit.client.logOutProvider
import com.anzhiyu.yuyucode.kit.client.measureRelays
import com.anzhiyu.yuyucode.kit.client.memoryEntries
import com.anzhiyu.yuyucode.kit.client.memoryEntry
import com.anzhiyu.yuyucode.kit.client.memoryImportScan
import com.anzhiyu.yuyucode.kit.client.memoryOverview
import com.anzhiyu.yuyucode.kit.client.moveMemoryToGlobal
import com.anzhiyu.yuyucode.kit.client.queryMemory
import com.anzhiyu.yuyucode.kit.client.newShareCode
import com.anzhiyu.yuyucode.android.ui.artifacts.MakePublicDialog
import com.anzhiyu.yuyucode.android.ui.artifacts.SHARING_CLOSED_NOTE
import com.anzhiyu.yuyucode.android.ui.artifacts.TAKEN_DOWN_NOTE
import com.anzhiyu.yuyucode.android.ui.artifacts.sharingFailureText
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.android.ui.composer.pickMode
import com.anzhiyu.yuyucode.kit.client.openSharedLink
import com.anzhiyu.yuyucode.kit.client.refreshSharing
import com.anzhiyu.yuyucode.kit.client.refreshAccount
import com.anzhiyu.yuyucode.kit.client.reinstallHarness
import com.anzhiyu.yuyucode.kit.client.reimportUsage
import com.anzhiyu.yuyucode.kit.client.reloadEnvironment
import com.anzhiyu.yuyucode.kit.client.remoteStatus
import com.anzhiyu.yuyucode.kit.client.removeAllSessions
import com.anzhiyu.yuyucode.kit.client.removeCloudflare
import com.anzhiyu.yuyucode.kit.client.removeDevice
import com.anzhiyu.yuyucode.kit.client.removeMemory
import com.anzhiyu.yuyucode.kit.client.renameAgent
import com.anzhiyu.yuyucode.kit.client.renameDevice
import com.anzhiyu.yuyucode.kit.remote.isAgentNameTooLong
import com.anzhiyu.yuyucode.kit.remote.normalizedAgentName
import com.anzhiyu.yuyucode.kit.client.retryDirect
import com.anzhiyu.yuyucode.kit.client.retryRelay
import com.anzhiyu.yuyucode.kit.client.saveMemory
import com.anzhiyu.yuyucode.kit.client.setAgentBinary
import com.anzhiyu.yuyucode.kit.client.setAgentColor
import com.anzhiyu.yuyucode.kit.client.setApiKey
import com.anzhiyu.yuyucode.kit.client.setAutoCompact
import com.anzhiyu.yuyucode.kit.client.setAutoPublish
import com.anzhiyu.yuyucode.kit.client.setBotMemoryEnabled
import com.anzhiyu.yuyucode.kit.client.setClaudeSetting
import com.anzhiyu.yuyucode.kit.client.setMemoryEnabled
import com.anzhiyu.yuyucode.kit.client.setMemoryProviders
import com.anzhiyu.yuyucode.kit.client.setProviderKey
import com.anzhiyu.yuyucode.kit.client.setShareAccess
import com.anzhiyu.yuyucode.kit.client.setShareCode
import com.anzhiyu.yuyucode.kit.client.setShellPath
import com.anzhiyu.yuyucode.kit.client.setWorkflowSettings
import com.anzhiyu.yuyucode.kit.client.signInToCodex
import com.anzhiyu.yuyucode.kit.client.skipAgentUpdate
import com.anzhiyu.yuyucode.kit.client.submitReport
import com.anzhiyu.yuyucode.kit.client.syncUsage
import com.anzhiyu.yuyucode.kit.client.uninstallHarnessAndUpdateSettings
import com.anzhiyu.yuyucode.kit.client.unpublish
import com.anzhiyu.yuyucode.kit.client.unskipAgentUpdate
import com.anzhiyu.yuyucode.kit.client.updateAgent
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.client.updateProgram
import com.anzhiyu.yuyucode.kit.client.usageStatus
import com.anzhiyu.yuyucode.kit.client.workflowSettings
import com.anzhiyu.yuyucode.kit.model.AgentProvider
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import com.anzhiyu.yuyucode.kit.model.AutoCompactSettings
import com.anzhiyu.yuyucode.kit.model.ClaudeSettingChange
import com.anzhiyu.yuyucode.kit.model.ClaudeSettings
import com.anzhiyu.yuyucode.kit.model.CloudflareAccountChoice
import com.anzhiyu.yuyucode.kit.model.CloudflareConnection
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.DeviceActivity
import com.anzhiyu.yuyucode.kit.model.DeviceReport
import com.anzhiyu.yuyucode.kit.model.DirectStatus
import com.anzhiyu.yuyucode.kit.model.DiscoveredLoopbackPort
import com.anzhiyu.yuyucode.kit.model.EnvironmentInfo
import com.anzhiyu.yuyucode.kit.model.GitTools
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostDiagnosticsStatus
import com.anzhiyu.yuyucode.kit.model.HostInboxStatus
import com.anzhiyu.yuyucode.kit.model.DefaultAgentSetting
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.resolveDefaultAgentSetting
import com.anzhiyu.yuyucode.kit.model.HostUpdateStatus
import com.anzhiyu.yuyucode.kit.model.HostUpdateTracker
import com.anzhiyu.yuyucode.kit.model.LightAgent
import com.anzhiyu.yuyucode.kit.model.BUILTIN_MEMORY_BACKEND_ID
import com.anzhiyu.yuyucode.kit.model.MemoryDraft
import com.anzhiyu.yuyucode.kit.model.MemoryEntry
import com.anzhiyu.yuyucode.kit.model.MemoryImportScan
import com.anzhiyu.yuyucode.kit.model.MemoryLayer
import com.anzhiyu.yuyucode.kit.model.MemoryLayerBackendStatus
import com.anzhiyu.yuyucode.kit.model.MemoryOverview
import com.anzhiyu.yuyucode.kit.model.MemoryProvidersConfig
import com.anzhiyu.yuyucode.kit.model.MemoryRefusal
import com.anzhiyu.yuyucode.kit.model.MemoryScope
import com.anzhiyu.yuyucode.kit.model.PluginMemoryBackendInfo
import com.anzhiyu.yuyucode.kit.model.buildDefaultProviderUpdate
import com.anzhiyu.yuyucode.kit.model.buildLayerOverrideUpdate
import com.anzhiyu.yuyucode.kit.model.isHostVersionKnownAtLeast
import com.anzhiyu.yuyucode.kit.model.isValidExternalMemoryUrl
import com.anzhiyu.yuyucode.kit.model.memoryBackendDisplayName
import com.anzhiyu.yuyucode.kit.model.OwnRelayReport
import com.anzhiyu.yuyucode.kit.model.PairedDevice
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PublishedArtifact
import com.anzhiyu.yuyucode.kit.model.RecordedSpan
import com.anzhiyu.yuyucode.kit.model.RelayDisableWarning
import com.anzhiyu.yuyucode.kit.model.RelayLink
import com.anzhiyu.yuyucode.kit.model.RelayRegionStatus
import com.anzhiyu.yuyucode.kit.model.RelayReport
import com.anzhiyu.yuyucode.kit.model.RemoteAccessPolicy
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.model.evaluateRelayDisableWarning
import com.anzhiyu.yuyucode.kit.model.ReportExtra
import com.anzhiyu.yuyucode.kit.model.ReportRange
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.ShareAccessCode
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import com.anzhiyu.yuyucode.kit.model.SubmittedReport
import com.anzhiyu.yuyucode.kit.model.UpdateConfirmationAction
import com.anzhiyu.yuyucode.kit.model.UsageStatus
import com.anzhiyu.yuyucode.kit.model.UserForwardsStatus
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowSettings
import com.anzhiyu.yuyucode.android.ui.usage.PlanDivider
import com.anzhiyu.yuyucode.android.ui.usage.PlanLinkRow
import com.anzhiyu.yuyucode.android.ui.usage.formatResetShort
import com.anzhiyu.yuyucode.kit.model.cardGroups
import com.anzhiyu.yuyucode.android.ui.usage.badge
import com.anzhiyu.yuyucode.android.ui.usage.buildPlanCards
import com.anzhiyu.yuyucode.android.ui.usage.planKey
import com.anzhiyu.yuyucode.kit.model.planUnavailable
import com.anzhiyu.yuyucode.kit.model.subscriptionPlansEnabled
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.NotificationsState
import com.anzhiyu.yuyucode.kit.push.NotificationsUpdate
import com.anzhiyu.yuyucode.kit.push.applying
import com.anzhiyu.yuyucode.kit.push.isMasterAlertOn
import com.anzhiyu.yuyucode.kit.push.masterOffUpdate
import com.anzhiyu.yuyucode.kit.push.masterOnUpdate
import com.anzhiyu.yuyucode.kit.push.rememberedAlertKindsBeforeMasterOff
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.shownName
import java.io.File
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

// ============================================================================
// 1. HostManageScreen：统一分发 HostManagePage 全部 7 个管理子页面
// ============================================================================

@Composable
fun HostManageScreen(
    app: AppModel,
    host: HostModel,
    page: HostManagePage,
    recordedFrom: Double? = null,
    recordedTo: Double? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    when (page) {
        HostManagePage.Agents -> HostAgentsManagePage(app, host, onBack, onNavigate)
        HostManagePage.Harnesses -> HostHarnessesManagePage(app, host, onBack, onNavigate)
        HostManagePage.RemoteAccess -> HostRemoteAccessPage(app, host, onBack, onNavigate)
        HostManagePage.HostFiles -> HostFileBrowserScreen(app, host, onBack)
        HostManagePage.CloudSync -> if (YuyuBrand.CLOUD_SYNC) {
            HostCloudSyncScreen(app, host, onBack)
        } else {
            LaunchedEffect(Unit) { onBack() }
        }
        HostManagePage.Updates -> HostUpdatesPage(app, host, onBack, onNavigate)
        HostManagePage.Memory -> HostMemoryPage(app, host, onBack, onNavigate)
        HostManagePage.Sharing -> HostSharingPage(app, host, onBack)
        HostManagePage.ComputerUse -> HostComputerUsePage(host, onBack)
        HostManagePage.ReportProblem -> {
            val recordedSpan = if (recordedFrom != null && recordedTo != null) {
                RecordedSpan(from = recordedFrom, to = recordedTo)
            } else {
                null
            }
            HostReportProblemPage(app, host, recordedSpan = recordedSpan, onBack = onBack)
        }
    }
}

// ============================================================================
// 1.1 Agents 管理页（启用状态、账号、版本、更新标记、添加自定义 Agent）
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostAgentsManagePage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var agents by remember(host) { mutableStateOf<List<AgentStatus>>(hostUi.agents) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var showAddSheet by remember { mutableStateOf(false) }

    suspend fun reload(checkUpdates: Boolean = false) {
        loading = true
        error = null
        runCatching {
            val fetched = if (checkUpdates) host.client.checkAgentUpdates() else host.client.agents()
            host.refreshHostSettings()
            agents = fetched
            host.refreshAll()
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load agents") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    val activeAgents = remember(agents) { agents.filter { it.registered != false && it.disabled != true } }
    val disabledAgents = remember(agents) { agents.filter { it.disabled == true } }
    val harnessChoices = remember(agents) {
        agents.filter { it.isDefault == true || it.id == (it.harnessId ?: it.id) }
            .distinctBy { it.harnessId ?: it.id }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Agents"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    HostTopBarIconButton(
                        icon = YuyuIcon.Refresh,
                        enabled = !loading,
                        onClick = { scope.launch { reload(checkUpdates = true) } },
                    )
                    HostTopBarIconButton(
                        icon = YuyuIcon.Plus,
                        enabled = hostUi.linkVisual == HostLinkVisual.Online,
                        onClick = { showAddSheet = true },
                    )
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading && agents.isEmpty()) {
                item { HostLoadingCard(YuyuStrings.t("Loading agents…")) }
            } else {
                // 已启用 Agent 列表
                item {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Enabled"),
                        count = activeAgents.size,
                    )
                    Spacer(Modifier.height(4.dp))
                    if (activeAgents.isEmpty()) {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = YuyuStrings.t("No enabled agents on this computer yet."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    } else {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            activeAgents.forEachIndexed { idx, agent ->
                                if (idx > 0) HostCardDivider(startIndent = 56.dp)
                                AgentSummaryRow(
                                    agent = agent,
                                    sessionDefault = agent.id == hostUi.defaultAgentId &&
                                        agent.eligibleForDefault(hostUi.disabledAgentIds),
                                    officialDisabled = hostUi.isOfficialDisabled(agent.id),
                                    boundProviderNames = hostUi.boundProviders(agent.id).map { it.provider.name },
                                    onClick = { onNavigate(AppRoute.AgentDetail(host.id, agent.id)) },
                                )
                            }
                        }
                    }
                }

                // 已禁用 Agent 列表
                if (disabledAgents.isNotEmpty()) {
                    item {
                        YuyuSectionHeader(
                            title = YuyuStrings.t("Disabled"),
                            count = disabledAgents.size,
                        )
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            disabledAgents.forEachIndexed { idx, agent ->
                                if (idx > 0) HostCardDivider(startIndent = 56.dp)
                                AgentSummaryRow(
                                    agent = agent,
                                    muted = true,
                                    officialDisabled = hostUi.isOfficialDisabled(agent.id),
                                    boundProviderNames = hostUi.boundProviders(agent.id).map { it.provider.name },
                                    onClick = { onNavigate(AppRoute.AgentDetail(host.id, agent.id)) },
                                )
                            }
                        }
                    }
                }

                hostUi.limitPolicy?.takeIf { it.defaultWait != null }?.let { policy ->
                    item { AgentLimitSettings(app, host, policy, agents) }
                }

                // 引导进入 Harnesses 安装或更新
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        HostNavRow(
                            title = YuyuStrings.t("Manage Harnesses"),
                            subtitle = YuyuStrings.t("Install, update or inspect agent runtimes on this computer"),
                            icon = YuyuIcon.Package,
                            onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Harnesses)) },
                        )
                    }
                }
            }
        }
    }

    if (showAddSheet) {
        AddCustomAgentSheet(
            host = host,
            harnesses = harnessChoices,
            onDismiss = { showAddSheet = false },
            onAdded = { newId ->
                showAddSheet = false
                app.showToast(YuyuStrings.t("Agent added"))
                scope.launch { reload() }
                onNavigate(AppRoute.AgentDetail(host.id, newId))
            },
        )
    }
}

@Composable
private fun AgentSummaryRow(
    agent: AgentStatus,
    sessionDefault: Boolean = false,
    muted: Boolean = false,
    officialDisabled: Boolean = false,
    boundProviderNames: List<String> = emptyList(),
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val hasUpdate = (agent.update != null || agent.cli?.update != null) && agent.updateSkipped != true
    val showSignInWarning = agent.signIn == "required" && boundProviderNames.isEmpty() && !officialDisabled
    val showNoSourcesWarning = officialDisabled && boundProviderNames.isEmpty() && agent.disabled != true && agent.listedInstalled
    val statusText = when {
        agent.disabled == true -> YuyuStrings.t("Disabled")
        agent.task?.state == "running" -> if (agent.task?.kind == "install") YuyuStrings.t("Installing…") else YuyuStrings.t("Updating…")
        agent.isBroken -> YuyuStrings.t("Can't run")
        !agent.listedInstalled -> YuyuStrings.t("Not installed")
        officialDisabled && boundProviderNames.isNotEmpty() -> boundProviderNames.joinToString(" · ")
        officialDisabled -> YuyuStrings.t("No sources")
        showSignInWarning -> YuyuStrings.t("Sign in required")
        agent.signIn == "required" && boundProviderNames.isNotEmpty() -> boundProviderNames.joinToString(" · ")
        agent.account != null -> agent.account?.email ?: agent.account?.label ?: YuyuStrings.t("Signed in")
        else -> YuyuStrings.t("Ready")
    }
    val subtitle = buildList {
        add(statusText)
        agent.version?.takeIf { it.isNotBlank() }?.let { add("v$it") }
        if (!officialDisabled) {
            agent.account?.tier?.takeIf { it.isNotBlank() }?.let { add(it) }
        }
    }.joinToString(" · ")

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (muted) 0.65f else 1f)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            AgentMark(agentId = agent.id, size = 21.dp)
            agentColorValue(agent.color)?.let { dotColor ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(2.dp)
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(dotColor)
                        .border(1.dp, colors.card, CircleShape),
                )
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = agent.name,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (agent.isDefault == false) {
                    YuyuTag(
                        text = YuyuStrings.t("Custom"),
                        color = colors.ink2,
                        background = colors.subtle,
                    )
                }
            }
            Spacer(Modifier.height(2.dp))
            if (sessionDefault) {
                Text(YuyuStrings.t("New session default"), style = YuyuType.facts, color = colors.ink3)
            }
            Text(
                text = subtitle,
                style = YuyuType.facts,
                color = if (showSignInWarning || showNoSourcesWarning) colors.warning else colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (hasUpdate) {
            YuyuTag(
                text = YuyuStrings.t("Update"),
                color = colors.primaryInk,
                background = colors.primaryBg,
            )
        } else if (!agent.listedInstalled) {
            YuyuTag(
                text = if (agent.canReinstall) YuyuStrings.t("Reinstall") else YuyuStrings.t("Install"),
                color = colors.warning,
                background = colors.warningTint,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddCustomAgentSheet(
    host: HostModel,
    harnesses: List<AgentStatus>,
    onDismiss: () -> Unit,
    onAdded: (String) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var selectedHarness by remember(harnesses) {
        mutableStateOf(harnesses.firstOrNull()?.let { it.harnessId ?: it.id } ?: "claude-code")
    }
    var name by remember { mutableStateOf("") }
    var folder by remember { mutableStateOf("") }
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
            Text(
                text = YuyuStrings.t("Add agent"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t("Run an extra account or isolated profile alongside the default agent."),
                style = YuyuType.facts,
                color = colors.ink3,
            )

            Text(text = YuyuStrings.t("Harness"), style = YuyuType.section, color = colors.ink3)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                harnesses.forEach { item ->
                    val hId = item.harnessId ?: item.id
                    val selected = hId == selectedHarness
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (selected) colors.primaryBg else colors.subtle)
                            .border(
                                0.5.dp,
                                if (selected) colors.control else colors.line,
                                RoundedCornerShape(10.dp),
                            )
                            .clickable { selectedHarness = hId }
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        AgentMark(agentId = hId, size = 16.dp)
                        Text(
                            text = item.harnessName ?: item.name,
                            style = YuyuType.buttonSmall,
                            color = if (selected) colors.primaryInk else colors.ink2,
                        )
                    }
                }
            }

            HostTextField(
                value = name,
                onValueChange = { name = it },
                placeholder = YuyuStrings.t("Display name (e.g. Work Claude)"),
            )
            HostTextField(
                value = folder,
                onValueChange = { folder = it },
                placeholder = YuyuStrings.t("Config folder path (optional — leave blank to create one)"),
                mono = true,
            )

            if (!error.isNullOrBlank()) {
                HostBanner(text = error!!, tone = "danger")
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                    onClick = onDismiss,
                )
                YuyuButton(
                    text = if (busy) YuyuStrings.t("Adding…") else YuyuStrings.t("Add"),
                    enabled = !busy && name.trim().isNotEmpty(),
                    modifier = Modifier.weight(1f),
                    onClick = {
                        busy = true
                        error = null
                        scope.launch {
                            runCatching {
                                host.client.addAgent(
                                    harnessId = selectedHarness,
                                    name = name.trim(),
                                    folder = folder.trim().ifBlank { null },
                                )
                            }.onSuccess { id ->
                                busy = false
                                onAdded(id)
                            }.onFailure {
                                busy = false
                                error = it.message ?: YuyuStrings.t("Could not add agent")
                            }
                        }
                    },
                )
            }
            Spacer(Modifier.height(10.dp))
        }
    }
}

// ============================================================================
// 1.2 Harnesses 管理页（安装 / 更新 / 卸载 / 实时进度日志 / 环境刷新）
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostHarnessesManagePage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var allAgents by remember(host) { mutableStateOf<List<AgentStatus>>(emptyList()) }
    val agents = remember(allAgents) { allAgents.filter { it.isDefault != false } }
    var env by remember { mutableStateOf<EnvironmentInfo?>(null) }
    var settings by remember { mutableStateOf<HostSettings?>(null) }
    var loading by remember { mutableStateOf(true) }
    var busyIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var error by remember { mutableStateOf<String?>(null) }
    var installMethodTarget by remember { mutableStateOf<AgentStatus?>(null) }
    var uninstallTarget by remember(host) { mutableStateOf<AgentStatus?>(null) }
    var uninstallRemoveProgram by remember(host) { mutableStateOf(false) }
    var activeHarnessDetailId by remember { mutableStateOf<String?>(null) }
    var activeHarnessLogId by remember { mutableStateOf<String?>(null) }

    if (activeHarnessLogId != null) {
        val logId = activeHarnessLogId!!
        BackHandler { activeHarnessLogId = null }
        HarnessLogScreen(
            app = app,
            host = host,
            harnessId = logId,
            onBack = { activeHarnessLogId = null },
        )
        return
    }

    if (activeHarnessDetailId != null) {
        val detailId = activeHarnessDetailId!!
        BackHandler { activeHarnessDetailId = null }
        HarnessDetailScreen(
            app = app,
            host = host,
            harnessId = detailId,
            onBack = { activeHarnessDetailId = null },
            onNavigate = onNavigate,
            onOpenLog = { activeHarnessLogId = detailId },
        )
        return
    }

    suspend fun reload(checkUpdates: Boolean = false) {
        runCatching {
            allAgents = if (checkUpdates) host.client.checkAgentUpdates() else host.client.agents()
            env = runCatching { host.client.agentEnvironment() }.getOrNull()
            settings = runCatching { host.client.hostSettings() }.getOrNull()
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load harnesses") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    // 若存在正在安装或更新中的 Harness，每 1.5 秒自动轮询进度日志行
    // An install started here answers only once it ends, so its progress is read meanwhile too.
    val hasRunningTask = remember(agents) { agents.any { it.task?.state == "running" } } || busyIds.isNotEmpty()
    LaunchedEffect(host.id, hasRunningTask) {
        if (!hasRunningTask) return@LaunchedEffect
        while (isActive) {
            delay(1500L)
            runCatching {
                allAgents = host.client.agents()
            }
        }
    }

    fun runHarnessAction(agentId: String, refreshHost: Boolean = true, block: suspend () -> Unit) {
        busyIds = busyIds + agentId
        error = null
        scope.launch {
            try {
                block()
                reload()
                if (refreshHost) host.refreshAll()
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                error = t.message ?: YuyuStrings.t("Action failed")
                reload()
            } finally {
                busyIds = busyIds - agentId
            }
        }
    }

    fun reinstall(agent: AgentStatus) {
        if (agent.isBroken) {
            runHarnessAction(agent.id, refreshHost = false) {
                host.installAndRegisterAgent(agent, agent.installMethod)
            }
        } else {
            runHarnessAction(agent.id) { host.client.reinstallHarness(agent.id) }
        }
    }

    val updatable = remember(agents) {
        agents.filter { (it.update != null || it.cli?.update != null) && it.isInstalledHarness }
    }
    val installed = remember(agents) {
        agents.filter { it.isInstalledHarness && it.update == null && it.cli?.update == null }
    }
    val available = remember(agents) {
        agents.filter { !it.isInstalledHarness }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Harnesses"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading,
                    onClick = {
                        loading = true
                        scope.launch { reload(checkUpdates = true) }
                    },
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            // 环境状态卡片
            env?.let { info ->
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Terminal, size = 18.dp, tint = colors.iconInk)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = YuyuStrings.t("Environment"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                val detail = buildList {
                                    add(localizedEnvSource(info.source))
                                    info.shell?.let { add(it) }
                                    info.nodeVersion?.let { add("Node $it") }
                                }.joinToString(" · ")
                                Text(text = detail, style = YuyuType.facts, color = colors.ink3)
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Reload"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = {
                                    loading = true
                                    scope.launch {
                                        runCatching {
                                            allAgents = host.client.reloadEnvironment()
                                            env = runCatching { host.client.agentEnvironment() }.getOrNull()
                                            app.showToast(YuyuStrings.t("Environment reloaded"))
                                        }.onFailure { error = it.message }
                                        loading = false
                                    }
                                },
                            )
                        }
                        if (!info.warning.isNullOrBlank()) {
                            Spacer(Modifier.height(8.dp))
                            HostBanner(text = info.warning!!, tone = "warn")
                        }
                    }
                }
            }

            if (loading && agents.isEmpty()) {
                item { HostLoadingCard(YuyuStrings.t("Checking harnesses…")) }
            } else {
                if (updatable.isNotEmpty()) {
                    item { YuyuSectionHeader(title = YuyuStrings.t("Updates available"), count = updatable.size) }
                    items(LazyListKeyUtils.deduplicateByKey(updatable) { it.id }, key = { "upd_${it.id}" }) { agent ->
                        HarnessItemCard(
                            agent = agent,
                            autoUpdate = settings?.agents?.get(agent.harnessId ?: agent.id)?.autoUpdate ?: true,
                            busy = agent.id in busyIds,
                            onToggleAutoUpdate = { on ->
                                val hId = agent.harnessId ?: agent.id
                                runHarnessAction(agent.id) {
                                    settings = host.client.updateHostSettings(HostSettingsPatch().autoUpdate(hId, on))
                                }
                            },
                            onInstall = { installMethodTarget = agent },
                            onUpdate = { runHarnessAction(agent.id) { host.client.updateAgent(agent.id) } },
                            onUpdateCli = { runHarnessAction(agent.id) { host.client.updateProgram(agent.id) } },
                            onReinstall = { reinstall(agent) },
                            onCancel = { runHarnessAction(agent.id) { host.client.cancelAgentTask(agent.id) } },
                            onRetry = { runHarnessAction(agent.id, refreshHost = false) { host.retryFailedAgent(agent) } },
                            onToggleSkip = {
                                runHarnessAction(agent.id) {
                                    if (agent.updateSkipped == true) host.client.unskipAgentUpdate(agent.id)
                                    else host.client.skipAgentUpdate(agent.id)
                                }
                            },
                            onUninstall = {
                                uninstallRemoveProgram = false
                                uninstallTarget = agent
                            },
                            onOpenDetail = { onNavigate(AppRoute.HarnessDetail(host.id, agent.id)) },
                            onOpenLog = { onNavigate(AppRoute.HarnessLog(host.id, agent.id)) },
                        )
                    }
                }

                if (installed.isNotEmpty()) {
                    item { YuyuSectionHeader(title = YuyuStrings.t("Installed"), count = installed.size) }
                    items(LazyListKeyUtils.deduplicateByKey(installed) { it.id }, key = { "inst_${it.id}" }) { agent ->
                        HarnessItemCard(
                            agent = agent,
                            autoUpdate = settings?.agents?.get(agent.harnessId ?: agent.id)?.autoUpdate ?: true,
                            busy = agent.id in busyIds,
                            onToggleAutoUpdate = { on ->
                                val hId = agent.harnessId ?: agent.id
                                runHarnessAction(agent.id) {
                                    settings = host.client.updateHostSettings(HostSettingsPatch().autoUpdate(hId, on))
                                }
                            },
                            onInstall = { installMethodTarget = agent },
                            onUpdate = { runHarnessAction(agent.id) { host.client.updateAgent(agent.id) } },
                            onUpdateCli = { runHarnessAction(agent.id) { host.client.updateProgram(agent.id) } },
                            onReinstall = { reinstall(agent) },
                            onCancel = { runHarnessAction(agent.id) { host.client.cancelAgentTask(agent.id) } },
                            onRetry = { runHarnessAction(agent.id, refreshHost = false) { host.retryFailedAgent(agent) } },
                            onToggleSkip = {},
                            onUninstall = {
                                uninstallRemoveProgram = false
                                uninstallTarget = agent
                            },
                            onOpenDetail = { onNavigate(AppRoute.HarnessDetail(host.id, agent.id)) },
                            onOpenLog = { onNavigate(AppRoute.HarnessLog(host.id, agent.id)) },
                        )
                    }
                }

                if (available.isNotEmpty()) {
                    item { YuyuSectionHeader(title = YuyuStrings.t("Available to install"), count = available.size) }
                    items(LazyListKeyUtils.deduplicateByKey(available) { it.id }, key = { "avail_${it.id}" }) { agent ->
                        HarnessItemCard(
                            agent = agent,
                            autoUpdate = true,
                            busy = agent.id in busyIds,
                            onToggleAutoUpdate = {},
                            onInstall = {
                                // Another way would leave the program that does not run in place.
                                val methods = agent.installMethods.orEmpty().filter { it.available }
                                if (methods.size > 1 && !agent.canReinstall) {
                                    installMethodTarget = agent
                                } else {
                                    runHarnessAction(agent.id, refreshHost = false) {
                                        host.installAndRegisterAgent(agent, agent.installMethod)
                                    }
                                }
                            },
                            onUpdate = {},
                            onUpdateCli = {},
                            onReinstall = {},
                            onCancel = { runHarnessAction(agent.id) { host.client.cancelAgentTask(agent.id) } },
                            onRetry = { runHarnessAction(agent.id, refreshHost = false) { host.retryFailedAgent(agent) } },
                            onToggleSkip = {},
                            onUninstall = {},
                            onOpenDetail = {
                                if (agent.task != null || agent.state == "installing") {
                                    onNavigate(AppRoute.HarnessLog(host.id, agent.id))
                                } else {
                                    onNavigate(AppRoute.HarnessDetail(host.id, agent.id))
                                }
                            },
                            onOpenLog = { onNavigate(AppRoute.HarnessLog(host.id, agent.id)) },
                        )
                    }
                }
            }
        }
    }

    // 安装方式选择弹窗
    installMethodTarget?.let { target ->
        ModalBottomSheet(
            onDismissRequest = { installMethodTarget = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.desk,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("Install %@", target.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    target.installMethods.orEmpty().forEach { method ->
                        val presentation = installMethodPresentation(method)
                        val textAlpha = if (presentation.isClickable) 1f else 0.45f
                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .semantics(mergeDescendants = true) {
                                    installMethodSemantics(method)
                                }
                                .clickable(enabled = presentation.isClickable, role = Role.Button) {
                                    installMethodTarget = null
                                    runHarnessAction(target.id, refreshHost = false) {
                                        host.installAndRegisterAgent(target, method.id)
                                    }
                                },
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = method.label,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    modifier = Modifier
                                        .weight(1f, fill = false)
                                        .alpha(textAlpha),
                                )
                                presentation.unavailableBadge?.let { badge ->
                                    YuyuTag(
                                        text = badge,
                                        color = colors.ink3,
                                        background = colors.subtle,
                                        modifier = Modifier.clearAndSetSemantics {},
                                    )
                                }
                            }
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = method.command,
                                style = YuyuType.code,
                                color = colors.ink3,
                                modifier = Modifier.alpha(textAlpha),
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
        }
    }

    // 卸载二次确认弹窗
    uninstallTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { uninstallTarget = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Uninstall %@?", target.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = YuyuStrings.t("Existing sessions stay on disk, but new sessions with this harness will be unavailable until reinstalled."),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    if (!target.uninstallCommand.isNullOrBlank()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .kettuSwitchRow(
                                    checked = uninstallRemoveProgram,
                                    onCheckedChange = { uninstallRemoveProgram = it },
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = YuyuStrings.t("Also remove CLI program"),
                                style = YuyuType.facts,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuSwitch(
                                checked = uninstallRemoveProgram,
                                onCheckedChange = { uninstallRemoveProgram = it },
                                decorative = true,
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val removeCli = uninstallRemoveProgram
                        val targetId = target.id
                        val targetHarnessKey = target.harnessKey
                        val snapshot = allAgents.ifEmpty { hostUi.agents }.ifEmpty { listOf(target) }
                        uninstallTarget = null
                        runHarnessAction(targetId) {
                            val res = host.client.uninstallHarnessAndUpdateSettings(
                                harnessId = targetHarnessKey,
                                agents = snapshot,
                                removeProgram = removeCli,
                            )
                            if (!res.error.isNullOrBlank()) {
                                error = res.error
                            } else {
                                app.showToast(YuyuStrings.t("Uninstalled"))
                            }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { uninstallTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

@Composable
private fun HarnessItemCard(
    agent: AgentStatus,
    autoUpdate: Boolean,
    busy: Boolean,
    onToggleAutoUpdate: (Boolean) -> Unit,
    onInstall: () -> Unit,
    onUpdate: () -> Unit,
    onUpdateCli: () -> Unit,
    onReinstall: () -> Unit,
    onCancel: () -> Unit,
    onRetry: () -> Unit,
    onToggleSkip: () -> Unit,
    onUninstall: () -> Unit,
    onOpenDetail: () -> Unit,
    onOpenLog: () -> Unit = {},
) {
    val colors = Palette.colors
    val task = agent.task
    val isRunning = task?.state == "running"
    val isFailed = task?.state == "failed"
    val logLines = remember(agent.progress, task?.progress) {
        (task?.progress.orEmpty().ifEmpty { agent.progress.orEmpty() }).takeLast(8)
    }

    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onOpenDetail),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                AgentMark(agentId = agent.id, size = 22.dp)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(text = agent.harnessName ?: agent.name, style = YuyuType.rowTitle, color = colors.ink)
                val info = buildList {
                    agent.version?.let { add("v$it") }
                    agent.cli?.installed?.version?.let { add("CLI $it") }
                    agent.update?.adapterVersion?.let { add("→ $it") }
                }.joinToString(" · ")
                if (info.isNotEmpty()) {
                    Text(text = info, style = YuyuType.facts, color = colors.ink3)
                } else if (agent.uninstalled != true && !agent.isBroken && !agent.shownDetail.isNullOrBlank()) {
                    // 已卸载项统一按普通“未安装”展示，避免旧版主机下发“已卸载”文案。
                    Text(text = agent.shownDetail!!, style = YuyuType.facts, color = colors.ink3, maxLines = 2)
                }
                BrokenReason(agent, maxLines = 4)
            }
            if (isRunning) {
                DotMatrix(size = 16.dp, color = colors.ink3)
            } else if (agent.isBroken) {
                YuyuTag(
                    text = YuyuStrings.t("Can't run"),
                    color = colors.dangerStrong,
                    background = colors.dangerTint,
                )
            } else if (agent.isInstalledHarness) {
                YuyuTag(
                    text = YuyuStrings.t("Installed"),
                    color = colors.success,
                    background = colors.successTint,
                )
            } else {
                YuyuTag(
                    text = YuyuStrings.t("Not installed"),
                    color = colors.ink3,
                    background = colors.subtle,
                )
            }
        }

        // 实时安装/更新进度日志行终端预览
        if (logLines.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.codeBlock)
                    .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(8.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (!task?.command.isNullOrBlank()) {
                    Text(
                        text = "$ ${task?.command}",
                        style = YuyuType.code.copy(fontSize = 11.sp),
                        color = colors.primaryInk,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                logLines.forEach { line ->
                    Text(
                        text = line,
                        style = YuyuType.code.copy(fontSize = 11.sp),
                        color = colors.ink2,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        if (isFailed && !task?.error.isNullOrBlank()) {
            Spacer(Modifier.height(8.dp))
            HostBanner(text = task?.error!!, tone = "danger")
        }

        // 自动更新开关（已安装时显示）
        if (agent.isInstalledHarness && agent.pkg != null) {
            Spacer(Modifier.height(10.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .kettuSwitchRow(
                        checked = autoUpdate,
                        enabled = !busy && !isRunning,
                        onCheckedChange = onToggleAutoUpdate,
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = YuyuStrings.t("Auto-update harness"),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
                YuyuSwitch(
                    checked = autoUpdate,
                    enabled = !busy && !isRunning,
                    onCheckedChange = onToggleAutoUpdate,
                    decorative = true,
                )
            }
        }

        // 操作按钮行
        Spacer(Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            when {
                isRunning -> {
                    YuyuButton(
                        text = YuyuStrings.t("View log"),
                        icon = YuyuIcon.Terminal,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = onOpenLog,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        onClick = onCancel,
                    )
                }
                isFailed -> {
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        icon = YuyuIcon.Refresh,
                        compact = true,
                        enabled = !busy,
                        onClick = onRetry,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("View log"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = onOpenLog,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !busy,
                        onClick = onCancel,
                    )
                }
                !agent.isInstalledHarness -> {
                    YuyuButton(
                        text = when {
                            busy -> YuyuStrings.t("Starting…")
                            agent.canReinstall -> YuyuStrings.t("Reinstall")
                            else -> YuyuStrings.t("Install")
                        },
                        icon = YuyuIcon.Download,
                        compact = true,
                        enabled = !busy,
                        onClick = onInstall,
                    )
                }
                else -> {
                    if (agent.update != null) {
                        YuyuButton(
                            text = YuyuStrings.tf("Update to %@", agent.update!!.adapterVersion),
                            icon = YuyuIcon.Download,
                            compact = true,
                            enabled = !busy,
                            onClick = onUpdate,
                        )
                        YuyuButton(
                            text = if (agent.updateSkipped == true) YuyuStrings.t("Unskip") else YuyuStrings.t("Skip"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = !busy,
                            onClick = onToggleSkip,
                        )
                    } else if (agent.cli?.update != null) {
                        YuyuButton(
                            text = YuyuStrings.tf("Update CLI (%@)", agent.cli!!.update!!.version),
                            icon = YuyuIcon.Download,
                            compact = true,
                            enabled = !busy,
                            onClick = onUpdateCli,
                        )
                    } else {
                        YuyuButton(
                            text = YuyuStrings.t("Reinstall"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = !busy,
                            onClick = onReinstall,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    YuyuButton(
                        text = YuyuStrings.t("Uninstall"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        enabled = !busy,
                        onClick = onUninstall,
                    )
                }
            }
        }
    }
}

/** Why the program on the computer does not run, in the computer's words; nothing for any other state. */
@Composable
private fun BrokenReason(agent: AgentStatus, maxLines: Int = Int.MAX_VALUE) {
    val reason = agent.shownDetail
    if (!agent.isBroken || reason.isNullOrBlank()) return
    Text(
        text = reason,
        style = YuyuType.facts,
        color = Palette.colors.dangerStrong,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

/**
 * Detail page for a single harness on a connected computer: program path, version & updates,
 * auto-update toggle, agents running on this harness, install/update log link, reinstall, and uninstall.
 */
@Composable
fun HarnessDetailScreen(
    app: AppModel,
    host: HostModel,
    harnessId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpenLog: (() -> Unit)? = null,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var allAgents by remember(host.id) { mutableStateOf(hostUi.agents) }
    var settings by remember(host.id) { mutableStateOf<HostSettings?>(null) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var busy by remember(host.id) { mutableStateOf(false) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var confirmUninstall by remember { mutableStateOf(false) }
    var uninstallRemoveCli by remember { mutableStateOf(false) }
    var showLogInline by remember { mutableStateOf(false) }

    if (showLogInline) {
        BackHandler { showLogInline = false }
        HarnessLogScreen(app = app, host = host, harnessId = harnessId, onBack = { showLogInline = false })
        return
    }

    suspend fun reload() {
        runCatching {
            allAgents = host.client.agents()
            settings = runCatching { host.client.hostSettings() }.getOrNull()
        }.onFailure { error = it.message }
        loading = false
    }

    LaunchedEffect(host.id, harnessId) { reload() }

    val harness = remember(allAgents, harnessId) {
        allAgents.firstOrNull { it.id == harnessId }
            ?: allAgents.firstOrNull { it.harnessKey == harnessId && it.isDefault != false }
    }
    val harnessKey = harness?.harnessKey ?: harnessId
    val harnessAgents = remember(allAgents, harnessKey) {
        allAgents.filter { it.harnessKey == harnessKey && it.registered != false }
    }
    val hasTask = harness?.task != null || harness?.state == "installing"
    val isRunning = harness?.task?.state == "running" || harness?.state == "installing"
    val autoUpdate = settings?.agents?.get(harnessKey)?.autoUpdate ?: true

    // An install answers only once it ends, so its progress and the way to its log are read meanwhile.
    LaunchedEffect(host.id, isRunning || busy) {
        if (!isRunning && !busy) return@LaunchedEffect
        while (isActive) {
            delay(1500L)
            runCatching { allAgents = host.client.agents() }
        }
    }

    fun runAction(refreshHost: Boolean = true, block: suspend () -> Unit) {
        busy = true
        error = null
        scope.launch {
            try {
                block()
                reload()
                if (refreshHost) host.refreshAll()
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                error = t.message ?: YuyuStrings.t("Action failed")
                reload()
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = harness?.harnessName ?: harness?.name ?: harnessId,
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading && !busy,
                    onClick = { scope.launch { reload() } },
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

            if (loading && harness == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading harness…")) }
            } else if (harness == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("Harness not found on this computer."),
                            style = YuyuType.body,
                            color = colors.ink3,
                        )
                    }
                }
            } else {
                // Header card
                item {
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
                                AgentMark(agentId = harness.id, size = 26.dp)
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = harness.harnessName ?: harness.name,
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                )
                                val meta = buildList {
                                    harness.version?.let { add("v$it") }
                                    harness.cli?.installed?.version?.let { add("CLI $it") }
                                    if (harness.isBroken) add(YuyuStrings.t("Can't run"))
                                    else if (harness.isInstalledHarness) add(YuyuStrings.t("Installed"))
                                    else add(YuyuStrings.t("Not installed"))
                                }.joinToString(" · ")
                                Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                                BrokenReason(harness)
                            }
                            if (isRunning) {
                                DotMatrix(size = 16.dp, color = colors.ink3)
                            }
                        }

                        if (hasTask) {
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (harness.task?.state == "failed") {
                                        YuyuStrings.t("Last install or update failed")
                                    } else {
                                        YuyuStrings.t("Install or update in progress")
                                    },
                                    style = YuyuType.facts,
                                    color = if (harness.task?.state == "failed") colors.dangerStrong else colors.ink2,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("View log"),
                                    icon = YuyuIcon.Terminal,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = {
                                        if (onOpenLog != null) onOpenLog() else showLogInline = true
                                    },
                                )
                            }
                        }
                    }
                }

                // Program & Updates section
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Program"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val path = harness.binaryOverride ?: harness.cli?.installed?.path ?: harness.binaryCommand ?: harness.program?.command
                        if (!path.isNullOrBlank()) {
                            Text(text = YuyuStrings.t("Executable path"), style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.height(4.dp))
                            SelectionContainer {
                                Text(text = path, style = YuyuType.code, color = colors.ink)
                            }
                        }
                        if (harness.isInstalledHarness && harness.pkg != null) {
                            if (!path.isNullOrBlank()) {
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(10.dp))
                            }
                            HostSwitchRow(
                                title = YuyuStrings.t("Auto-update harness"),
                                subtitle = YuyuStrings.t("Keep Kettu's managed adapter up to date automatically"),
                                checked = autoUpdate,
                                enabled = !busy && harness.task?.state != "running",
                                onCheckedChange = { on ->
                                    runAction {
                                        settings = host.client.updateHostSettings(HostSettingsPatch().autoUpdate(harnessKey, on))
                                    }
                                },
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (!harness.isInstalledHarness || harness.isBroken) {
                                YuyuButton(
                                    text = when {
                                        busy && !isRunning -> YuyuStrings.t("Starting…")
                                        harness.canReinstall -> YuyuStrings.t("Reinstall")
                                        else -> YuyuStrings.t("Install")
                                    },
                                    icon = YuyuIcon.Download,
                                    compact = true,
                                    enabled = !busy && !isRunning,
                                    onClick = {
                                        runAction(refreshHost = false) { host.installAndRegisterAgent(harness, harness.installMethod) }
                                    },
                                )
                            } else {
                                if (harness.update != null) {
                                    YuyuButton(
                                        text = YuyuStrings.tf("Update to %@", harness.update!!.adapterVersion),
                                        icon = YuyuIcon.Download,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = { runAction { host.client.updateAgent(harness.id) } },
                                    )
                                } else if (harness.cli?.update != null) {
                                    YuyuButton(
                                        text = YuyuStrings.tf("Update CLI (%@)", harness.cli!!.update!!.version),
                                        icon = YuyuIcon.Download,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = { runAction { host.client.updateProgram(harness.id) } },
                                    )
                                }
                                YuyuButton(
                                    text = YuyuStrings.t("Reinstall"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = { runAction { host.client.reinstallHarness(harness.id) } },
                                )
                            }
                        }
                    }
                }

                // Agents running on this harness
                if (harnessAgents.isNotEmpty()) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Agents"), count = harnessAgents.size)
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            harnessAgents.forEachIndexed { idx, ag ->
                                if (idx > 0) HostCardDivider()
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onNavigate(AppRoute.AgentDetail(host.id, ag.id)) }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    AgentMark(agentId = ag.id, size = 20.dp)
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = ag.name, style = YuyuType.rowTitle, color = colors.ink)
                                        Text(
                                            text = if (ag.isBroken) YuyuStrings.t("Can't run")
                                            else ag.account?.label ?: localizedAgentState(ag.state),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                }
                            }
                        }
                    }
                }

                // Danger zone
                if (harness.isInstalledHarness) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Danger zone"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                            YuyuButton(
                                text = YuyuStrings.t("Uninstall"),
                                icon = YuyuIcon.Trash,
                                style = YuyuButtonStyle.Danger,
                                modifier = Modifier.fillMaxWidth(),
                                enabled = !busy,
                                onClick = {
                                    uninstallRemoveCli = false
                                    confirmUninstall = true
                                },
                            )
                        }
                    }
                }
            }
        }
    }

    if (confirmUninstall && harness != null) {
        AlertDialog(
            onDismissRequest = { confirmUninstall = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Uninstall %@?", harness.harnessName ?: harness.name), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = YuyuStrings.t("Existing sessions stay on disk, but new sessions with this harness will be unavailable until reinstalled."),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    if (!harness.uninstallCommand.isNullOrBlank()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Also remove CLI program"),
                            checked = uninstallRemoveCli,
                            onCheckedChange = { uninstallRemoveCli = it },
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val removeCli = uninstallRemoveCli
                        confirmUninstall = false
                        runAction {
                            val res = host.client.uninstallHarnessAndUpdateSettings(
                                harnessId = harnessKey,
                                agents = allAgents.ifEmpty { hostUi.agents }.ifEmpty { listOf(harness) },
                                removeProgram = removeCli,
                            )
                            if (!res.error.isNullOrBlank()) {
                                error = res.error
                            } else {
                                app.showToast(YuyuStrings.t("Uninstalled"))
                                onBack()
                            }
                        }
                    },
                ) { Text(YuyuStrings.t("Uninstall"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmUninstall = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

private val HarnessErrorLineRegex = Regex("\\b(error|failed|fatal)\\b|ERR!", RegexOption.IGNORE_CASE)

/**
 * Live install/update log screen for a harness (1:1 parity with iOS `HarnessLogPage.swift`).
 * Displays streaming log lines with red error highlighting, Copy log, Retry, and Cancel.
 */
@Composable
fun HarnessLogScreen(
    app: AppModel,
    host: HostModel,
    harnessId: String,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current

    var harness by remember(host.id, harnessId) {
        mutableStateOf(hostUi.agents.firstOrNull { it.id == harnessId })
    }
    var busy by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var copied by remember { mutableStateOf(false) }
    var lastKind by remember { mutableStateOf(harness?.task?.kind) }

    // Retry answers only once the install it sends again ends, so its progress is read meanwhile.
    LaunchedEffect(host.id, harnessId, busy) {
        while (isActive) {
            runCatching {
                val found = host.client.agents().firstOrNull { it.id == harnessId }
                if (found != null) {
                    harness = found
                    found.task?.kind?.let { lastKind = it }
                }
            }
            val stillRunning = harness?.task?.state == "running" || harness?.state == "installing"
            if (!stillRunning && !busy) break
            delay(1500L)
        }
    }

    val task = harness?.task
    val isRunning = task?.state == "running" || harness?.state == "installing"
    val isFailed = task?.state == "failed" || (task == null && harness?.state == "failed")
    val isUpdate = (task?.kind ?: lastKind) == "update"
    val displayName = harness?.harnessName ?: harness?.name ?: harnessId
    val command = task?.command
    val lines = task?.progress.orEmpty().ifEmpty { harness?.progress.orEmpty() }
    val taskError = task?.error ?: if (isFailed) harness?.shownDetail else null

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = if (isUpdate) YuyuStrings.tf("%@ update", displayName) else YuyuStrings.tf("Install %@", displayName),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            // Status summary header
            item {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        when {
                            isRunning -> DotMatrix(size = 20.dp, color = colors.ink3)
                            isFailed -> YuyuIconView(icon = YuyuIcon.XCircle, size = 24.dp, tint = colors.dangerStrong)
                            else -> YuyuIconView(icon = YuyuIcon.CheckCircle, size = 24.dp, tint = colors.ok)
                        }
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = when {
                                    isRunning && isUpdate -> YuyuStrings.tf("Updating %@", displayName)
                                    isRunning -> YuyuStrings.tf("Installing %@", displayName)
                                    isFailed && isUpdate -> YuyuStrings.t("Update failed")
                                    isFailed -> YuyuStrings.t("Install failed")
                                    isUpdate -> YuyuStrings.tf("%@ is updated", displayName)
                                    else -> YuyuStrings.tf("%@ is installed", displayName)
                                },
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            val sub = when {
                                isRunning && isUpdate -> YuyuStrings.t("Running sessions keep going.")
                                isRunning -> lines.lastOrNull() ?: command ?: YuyuStrings.t("Installing…")
                                isFailed -> taskError ?: YuyuStrings.t("The command exited with an error.")
                                isUpdate -> YuyuStrings.tf("%@ uses the new version from its next start.", displayName)
                                else -> YuyuStrings.t("Ready to start sessions.")
                            }
                            Text(text = sub, style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                }
            }

            // Monospace log output card
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Log"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    backgroundColor = colors.codeBlock,
                ) {
                    SelectionContainer {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (!command.isNullOrBlank()) {
                                Text(
                                    text = "$ $command",
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.ink,
                                )
                            }
                            if (lines.isEmpty() && !isRunning) {
                                Text(
                                    text = YuyuStrings.t("It stopped before printing anything."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            } else {
                                lines.forEach { line ->
                                    val isErrLine = HarnessErrorLineRegex.containsMatchIn(line)
                                    Text(
                                        text = line,
                                        style = YuyuType.code.copy(fontSize = 12.sp),
                                        color = if (isErrLine) colors.dangerStrong else colors.ink2,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Actions
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (isRunning) {
                        YuyuButton(
                            text = if (isUpdate) YuyuStrings.t("Cancel update") else YuyuStrings.t("Cancel install"),
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !cancelling,
                            onClick = {
                                cancelling = true
                                scope.launch {
                                    runCatching {
                                        host.client.cancelAgentTask(harnessId)
                                        onBack()
                                    }.onFailure { error = it.message }
                                    cancelling = false
                                }
                            },
                        )
                    } else {
                        if (isFailed) {
                            YuyuButton(
                                text = YuyuStrings.t("Retry"),
                                icon = YuyuIcon.Refresh,
                                enabled = !busy,
                                onClick = {
                                    busy = true
                                    error = null
                                    scope.launch {
                                        try {
                                            if (isUpdate && task?.method != null) {
                                                host.client.updateProgram(harnessId)
                                                harness = host.client.agents().firstOrNull { it.id == harnessId }
                                                host.refreshAll()
                                            } else if (isUpdate) {
                                                host.client.updateAgent(harnessId)
                                                harness = host.client.agents().firstOrNull { it.id == harnessId }
                                                host.refreshAll()
                                            } else {
                                                harness?.let { host.retryFailedAgent(it) }
                                                harness = host.client.agents().firstOrNull { it.id == harnessId }
                                            }
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (t: Throwable) {
                                            error = t.message
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                            )
                        }
                        YuyuButton(
                            text = if (copied) YuyuStrings.t("Log copied") else YuyuStrings.t("Copy log"),
                            icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                            style = YuyuButtonStyle.Subtle,
                            onClick = {
                                val fullLog = buildList {
                                    command?.let { add("$ $it") }
                                    addAll(lines)
                                    taskError?.let { add(it) }
                                }.joinToString("\n")
                                clipboard.setText(AnnotatedString(fullLog))
                                copied = true
                                app.showToast(YuyuStrings.t("Log copied"))
                            },
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostRemoteAccessPage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val thisDeviceId = remember(app) {
        runCatching { KnownHost.deviceId(app.deviceKeyStore.key().publicKey) }.getOrNull()
    }
    val accountStatus by app.account.status.collectAsState()
    val remoteDesktopStatus = rememberRemoteDesktopStatus(host = host, online = host.isOnline)

    var status by remember { mutableStateOf<RemoteAccessStatus?>(null) }
    var settings by remember { mutableStateOf<HostSettings?>(null) }
    var details by remember { mutableStateOf<HostDetails?>(null) }
    var forwards by remember { mutableStateOf<UserForwardsStatus?>(null) }
    var discoveredPorts by remember { mutableStateOf<List<DiscoveredLoopbackPort>>(emptyList()) }
    var inbox by remember { mutableStateOf<HostInboxStatus?>(null) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var measuringRelays by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    // Editable host display name (`remote.name`).
    var hostNameDraft by remember { mutableStateOf("") }

    // Selected device detail sheet (rename, 30-day activity, and self-removal only).
    var selectedDevice by remember { mutableStateOf<PairedDevice?>(null) }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            val st = host.client.remoteStatus()
            val cfg = host.client.hostSettings()
            val det = runCatching { host.client.hostDetails() }.getOrNull()
            status = st
            settings = cfg
            details = det
            hostNameDraft = host.currentKnownHost.displayName ?: cfg.remote.name ?: st.hostName
            if (det?.remoteDataControl == true) {
                forwards = runCatching { host.client.forwardsStatus() }.getOrNull()
                inbox = runCatching { host.client.inboxStatus() }.getOrNull()
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load remote access status") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    // Subscribe to live remote status and settings updates pushed by the host.
    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            when (val ev = HostAdminEvent.fromJson(obj)) {
                is HostAdminEvent.RemoteChanged -> status = ev.status
                is HostAdminEvent.SettingsChanged -> settings = ev.settings
                is HostAdminEvent.ForwardsChanged -> forwards = ev.status
                is HostAdminEvent.InboxChanged -> inbox = ev.status
                else -> Unit
            }
        }
    }

    fun updateSettings(patch: HostSettingsPatch, verifyRelaxing: Boolean = false) {
        if (!RemoteAccessPolicy.isRemoteSettingsPatchAllowedForAndroid(patch)) return
        busy = true
        error = null
        scope.launch {
            try {
                if (verifyRelaxing && !app.lock.mayChooseFullAccess()) return@launch
                runCatching {
                    settings = host.client.updateHostSettings(patch)
                    status = runCatching { host.client.remoteStatus() }.getOrNull() ?: status
                }.onFailure { error = it.message ?: YuyuStrings.t("Could not save setting") }
            } finally {
                busy = false
            }
        }
    }

    fun renameComputer(name: String) {
        busy = true
        error = null
        scope.launch {
            runCatching { app.renameComputer(host, name) }
                .onSuccess { app.showToast(it.message) }
                .onFailure { error = it.message ?: YuyuStrings.t("Couldn't rename") }
            busy = false
        }
    }

    fun retryHostRelay() {
        busy = true
        error = null
        scope.launch {
            runCatching { host.client.retryRelay() }
                .onSuccess { app.showToast(YuyuStrings.t("Retrying relay…")) }
                .onFailure { error = it.message }
            busy = false
        }
    }

    fun triggerMeasureRelays() {
        if (measuringRelays) return
        measuringRelays = true
        error = null
        scope.launch {
            runCatching {
                host.client.measureRelays()
                status = runCatching { host.client.remoteStatus() }.getOrNull() ?: status
            }.onFailure { error = it.message ?: YuyuStrings.t("Could not test relay speeds") }
            measuringRelays = false
        }
    }

    val isDaemon = details?.remoteSwitch == false
    val isDaemonHost = isDaemon || status?.service == true
    val isSameAccount = remember(status?.account, accountStatus) {
        val hostAccount = status?.account
        val myAccount = accountStatus.accountOrNull?.profile?.id
        hostAccount == null || myAccount == null || hostAccount == myAccount
    }
    val capabilities = remember(isSameAccount, details?.remoteDataControl, details?.relayMeasure) {
        RemoteAccessPolicy.resolveAndroidCapabilities(
            isSameAccount = isSameAccount,
            remoteDataControlSupported = details?.remoteDataControl == true,
            relayMeasureSupported = details?.relayMeasure != false,
        )
    }
    val displayHostName = host.currentKnownHost.displayName?.takeIf { it.isNotBlank() }
        ?: status?.hostName?.takeIf { it.isNotBlank() }
        ?: hostUi.name
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Remote Access"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading,
                    onClick = { scope.launch { reload() } },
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

            if (loading && status == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading remote access…")) }
            } else {
                val st = status
                val cfg = settings
                val isMultiRelay = details?.multiRelay == true ||
                    cfg?.remote?.ownRelays != null ||
                    cfg?.remote?.relayOrder != null ||
                    cfg?.remote?.officialRelay != null ||
                    cfg?.remote?.communityRelay != null
                val isDualRelay = isMultiRelay || details?.dualRelay == true || cfg?.remote?.ownRelayEnabled != null
                val officialOn = cfg?.remote?.kettuRelayEnabled ?: (st?.relay is RelayReport.On)
                val ownOn = cfg?.remote?.isOwnRelayEnabled ?: (st?.allOwnRelays?.isNotEmpty() == true)
                val accountStatusSnap = app.account.status.value
                val hasOfficialEntitlement = (accountStatusSnap as? com.anzhiyu.yuyucode.kit.account.AccountStatus.SignedIn)
                    ?.account?.hasOfficialRelayEntitlement == true
                val currentChoice = cfg?.remote?.choice ?: if (st?.ownRelay != null) {
                    HostSettings.RelayChoice.OWN
                } else {
                    HostSettings.RelayChoice.KETTU
                }
                val supportsOwnRelay = details?.ownRelay == true ||
                    cfg?.remote?.relayChoice != null ||
                    st?.ownRelay != null
                val ownLink = st?.ownRelay?.connection ?: (st?.relay as? RelayReport.On)?.relays?.firstOrNull()?.connection
                val savedKeyEnd = st?.ownRelay?.keyEnd ?: st?.ownRelayKeyEnd

                // Computer identity, writable display name (`remote.name`), and read-only protected switches.
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Computer identity"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = displayHostName, style = YuyuType.rowTitle, color = colors.ink)
                                val summaryLine = buildList {
                                    st?.systemName?.takeIf { it.isNotBlank() }?.let { add(it) }
                                    st?.online?.size?.takeIf { it > 0 }?.let { count ->
                                        add(YuyuStrings.tf("%lld online", count))
                                    }
                                    st?.ownRelay?.let { add(YuyuStrings.tf("Own relay · %@", OwnRelay.name(it.url))) }
                                }.joinToString(" · ")
                                if (summaryLine.isNotEmpty()) {
                                    Text(
                                        text = summaryLine,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            YuyuTag(
                                text = localizedRemoteState(st?.state ?: "on"),
                                color = if (st?.state == "on") colors.success else colors.warning,
                                background = if (st?.state == "on") colors.successTint else colors.warningTint,
                            )
                        }
                        if (cfg != null && !isDaemon) {
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostReadOnlyStatusRow(
                                title = YuyuStrings.t("Remote access"),
                                subtitle = YuyuStrings.t("Let paired devices connect to this computer"),
                                on = cfg.remote.enabled,
                            )
                        } else if (isDaemon) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Running as a daemon; remote access stays on."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            HostTextField(
                                value = hostNameDraft,
                                onValueChange = { hostNameDraft = it },
                                placeholder = YuyuStrings.t("Display name for this computer"),
                                enabled = capabilities.canEditHostName && !busy,
                                modifier = Modifier.weight(1f),
                            )
                            if (capabilities.canEditHostName) {
                                YuyuButton(
                                    text = YuyuStrings.t("Save"),
                                    compact = true,
                                    enabled = !busy && hostNameDraft.trim().isNotEmpty(),
                                    onClick = {
                                        renameComputer(hostNameDraft.trim())
                                    },
                                )
                            }
                        }
                        if (cfg != null) {
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            val discoverableDisplay = resolveHostDiscoverableStatus(
                                isDualRelay = isDualRelay,
                                supportsOwnRelay = supportsOwnRelay,
                                officialOn = officialOn,
                                ownOn = ownOn,
                                currentChoice = currentChoice,
                            )
                            HostReadOnlyStatusRow(
                                title = YuyuStrings.t("Allow remote terminal"),
                                subtitle = YuyuStrings.t("Let paired phones open a shell on this computer"),
                                on = cfg.remote.terminal,
                            )
                            Spacer(Modifier.height(10.dp))
                            HostReadOnlyStatusRow(
                                title = discoverableDisplay.title,
                                subtitle = discoverableDisplay.subtitle,
                                on = discoverableDisplay.canDiscover && (cfg.remote.discoverable ?: true),
                            )
                            cfg.remote.preventSleep?.let { sleepMode ->
                                Spacer(Modifier.height(10.dp))
                                HostReadOnlyValueRow(
                                    title = YuyuStrings.t("Prevent idle sleep"),
                                    subtitle = YuyuStrings.tf("Keep %@ awake while remote access is on.", displayHostName),
                                    value = when (sleepMode) {
                                        "ac" -> YuyuStrings.t("On power")
                                        "always" -> YuyuStrings.t("Always")
                                        else -> YuyuStrings.t("Off")
                                    },
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    HostBanner(
                        text = hostOnlyRemoteAccessGuidance(displayHostName, isDaemonHost),
                        icon = YuyuIcon.Lock,
                        tone = "neutral",
                    )
                }

                // Remote Desktop readiness & one-tap launch card (hidden on headless/unsupported hosts).
                if (remoteDesktopStatus?.isOffered == true) {
                    item(key = "remote_desktop_section") {
                        RemoteDesktopSettingsSection(
                            status = remoteDesktopStatus,
                            hostName = displayHostName,
                            online = host.isOnline,
                            onOpenViewer = { onNavigate(AppRoute.RemoteDesktop(host.id)) },
                        )
                    }
                }

                // Read-only three-tier multi-relay combination UI for newer hosts; falls back to dual/legacy UI for older hosts.
                if (isMultiRelay && cfg != null) {
                    item(key = "multi_relay_host_section") {
                        MultiRelayHostSection(
                            displayHostName = displayHostName,
                            isDaemon = isDaemonHost,
                            remote = cfg.remote,
                            status = st,
                            hasOfficialEntitlement = hasOfficialEntitlement,
                            regionSnapshot = regionSnapshot,
                            relayMain = app.regions.main,
                        )
                    }
                    if (officialOn && (st?.relay is RelayReport.On || st?.relay is RelayReport.SignedOut)) {
                        item(key = "multi_relay_regions_section") {
                            val canMeasure = st.relay is RelayReport.On && capabilities.canMeasureRelays
                            YuyuSectionHeader(
                                title = YuyuStrings.t("Cloud relay nodes"),
                                trailing = if (canMeasure) {
                                    {
                                        Row(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(8.dp))
                                                .clickable(enabled = !measuringRelays && !busy) { triggerMeasureRelays() }
                                                .padding(horizontal = 6.dp, vertical = 2.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            if (measuringRelays) {
                                                DotMatrix(size = 13.dp, color = colors.control)
                                            } else {
                                                YuyuIconView(icon = YuyuIcon.Refresh, size = 14.dp, tint = colors.control)
                                            }
                                            Text(
                                                text = if (measuringRelays) YuyuStrings.t("Testing…") else YuyuStrings.t("Test"),
                                                style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                                                color = colors.control,
                                            )
                                        }
                                    }
                                } else {
                                    null
                                },
                            )
                            Spacer(Modifier.height(4.dp))
                            AutomaticRelayRegionsCard(
                                relay = st.relay,
                                busy = busy,
                                regionSnapshot = regionSnapshot,
                                relayMain = app.regions.main,
                                onRetry = ::retryHostRelay,
                            )
                        }
                    }
                } else if (isDualRelay && cfg != null) {
                    val offlineRelayWarning = if (st != null) {
                        evaluateRelayDisableWarning(
                            target = RelayDisableWarning.Target.OFFICIAL,
                            officialEnabled = officialOn,
                            ownEnabled = ownOn,
                            status = st,
                            excludingDeviceId = thisDeviceId,
                        )
                    } else {
                        null
                    }
                    item {
                        val keptOwn = cfg.remote.ownRelay
                        YuyuSectionHeader(title = YuyuStrings.t("Relays"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            Box(modifier = Modifier.padding(14.dp)) {
                                val officialSub = if (officialOn && st?.relay is RelayReport.SignedOut) {
                                    YuyuStrings.tf("%@ is signed out of Kettu", displayHostName)
                                } else {
                                    YuyuStrings.t("Run by Kettu, with your Kettu account.")
                                }
                                HostReadOnlyStatusRow(
                                    title = YuyuStrings.t("Use official Kettu relay"),
                                    subtitle = officialSub,
                                    on = officialOn,
                                )
                            }
                            HostCardDivider(startIndent = 0.dp)
                            Box(modifier = Modifier.padding(14.dp)) {
                                val ownSub = keptOwn?.let { OwnRelay.name(it.url) }
                                    ?: YuyuStrings.t("One you run on your own server. No account needed.")
                                HostReadOnlyStatusRow(
                                    title = YuyuStrings.t("Use your own relay"),
                                    subtitle = ownSub,
                                    on = ownOn,
                                )
                            }
                        }
                        if (officialOn && ownOn) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Both relays run at once; devices use whichever connects fastest."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            )
                            if (offlineRelayWarning != null) {
                                Spacer(Modifier.height(10.dp))
                                val deviceNames = offlineRelayWarning.offlineDevices.take(3).joinToString(", ") { it.name }
                                val remainingCount = (offlineRelayWarning.offlineDevices.size - 3).coerceAtLeast(0)
                                val displayList = if (remainingCount > 0) {
                                    "$deviceNames +$remainingCount"
                                } else {
                                    deviceNames
                                }
                                HostBanner(
                                    title = YuyuStrings.t("Offline paired devices"),
                                    text = YuyuStrings.tf(
                                        "%lld paired devices are currently offline (%@). Turning off either relay on %@ before they reconnect may prevent them from reaching this computer remotely.",
                                        offlineRelayWarning.offlineDevices.size,
                                        displayList,
                                        displayHostName,
                                    ),
                                    icon = YuyuIcon.Alert,
                                    tone = "warn",
                                )
                            }
                        } else if (!officialOn && !ownOn) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("Local network, a VPN or SSH only."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        HostBanner(
                            text = hostOnlyRelayGuidance(displayHostName, isDaemonHost),
                            icon = YuyuIcon.Lock,
                            tone = "neutral",
                        )
                    }

                    if (officialOn && (st?.relay is RelayReport.On || st?.relay is RelayReport.SignedOut)) {
                        item {
                            val canMeasure = st.relay is RelayReport.On && capabilities.canMeasureRelays
                            YuyuSectionHeader(
                                title = YuyuStrings.t("Automatic regions"),
                                trailing = if (canMeasure) {
                                    {
                                        Row(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(8.dp))
                                                .clickable(enabled = !measuringRelays && !busy) { triggerMeasureRelays() }
                                                .padding(horizontal = 6.dp, vertical = 2.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            if (measuringRelays) {
                                                DotMatrix(size = 13.dp, color = colors.control)
                                            } else {
                                                YuyuIconView(icon = YuyuIcon.Refresh, size = 14.dp, tint = colors.control)
                                            }
                                            Text(
                                                text = if (measuringRelays) YuyuStrings.t("Testing…") else YuyuStrings.t("Test"),
                                                style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                                                color = colors.control,
                                            )
                                        }
                                    }
                                } else {
                                    null
                                },
                            )
                            Spacer(Modifier.height(4.dp))
                            AutomaticRelayRegionsCard(
                                relay = st.relay,
                                busy = busy,
                                regionSnapshot = regionSnapshot,
                                relayMain = app.regions.main,
                                onRetry = ::retryHostRelay,
                            )
                            if (st.relay is RelayReport.On) {
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = YuyuStrings.tf(
                                        "Automatically connects to the main relay, the fastest regions for %@, and regions preferred by your paired devices.",
                                        displayHostName,
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 4.dp),
                                )
                            }
                        }
                    }

                    if (ownOn) {
                        val keptOwn = cfg.remote.ownRelay
                        val activeOwn = st?.ownRelay ?: keptOwn?.let {
                            OwnRelayReport(url = it.url, pinned = !it.pin.isNullOrBlank(), keyEnd = savedKeyEnd)
                        }
                        if (activeOwn != null) {
                            item {
                                YuyuSectionHeader(title = YuyuStrings.t("Your own relay"))
                                Spacer(Modifier.height(4.dp))
                                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                    OwnRelayStatusRow(
                                        report = activeOwn,
                                        link = ownLink,
                                        busy = busy,
                                        onRetry = ::retryHostRelay,
                                    )
                                    HostCardDivider()
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = YuyuStrings.t("Access key"),
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = if (!savedKeyEnd.isNullOrBlank()) {
                                                    "krk_••••$savedKeyEnd"
                                                } else {
                                                    YuyuStrings.tf("Saved on %@", displayHostName)
                                                },
                                                style = if (!savedKeyEnd.isNullOrBlank()) YuyuType.code else YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Relay"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            if (supportsOwnRelay) {
                                Box(modifier = Modifier.padding(14.dp)) {
                                    val (modeLabel, modeSubtitle) = when (currentChoice) {
                                        HostSettings.RelayChoice.KETTU -> YuyuStrings.t("Kettu relay") to
                                            YuyuStrings.t("Run by Kettu, with your Kettu account.")
                                        HostSettings.RelayChoice.OWN -> YuyuStrings.t("Your own relay") to
                                            YuyuStrings.t("A kettu-relay you run yourself. No Kettu account needed.")
                                        HostSettings.RelayChoice.OFF -> YuyuStrings.t("No relay") to
                                            YuyuStrings.t("Direct connections over your own network, VPN, or SSH only.")
                                    }
                                    HostReadOnlyValueRow(
                                        title = YuyuStrings.t("Relay mode"),
                                        subtitle = modeSubtitle,
                                        value = modeLabel,
                                    )
                                }
                            } else if (cfg != null) {
                                Box(modifier = Modifier.padding(14.dp)) {
                                    HostReadOnlyStatusRow(
                                        title = YuyuStrings.t("Use the Kettu relay"),
                                        subtitle = YuyuStrings.t("Run by Kettu, with your Kettu account."),
                                        on = cfg.remote.relay,
                                    )
                                }
                            }

                            if (currentChoice == HostSettings.RelayChoice.OWN) {
                                val activeOwn = st?.ownRelay ?: cfg?.remote?.ownRelay?.let {
                                    OwnRelayReport(url = it.url, pinned = !it.pin.isNullOrBlank(), keyEnd = savedKeyEnd)
                                }
                                if (activeOwn != null) {
                                    HostCardDivider(startIndent = 0.dp)
                                    OwnRelayStatusRow(
                                        report = activeOwn,
                                        link = ownLink,
                                        busy = busy,
                                        onRetry = ::retryHostRelay,
                                    )
                                    HostCardDivider()
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = YuyuStrings.t("Access key"),
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = if (!savedKeyEnd.isNullOrBlank()) {
                                                    "krk_••••$savedKeyEnd"
                                                } else {
                                                    YuyuStrings.tf("Saved on %@", displayHostName)
                                                },
                                                style = if (!savedKeyEnd.isNullOrBlank()) YuyuType.code else YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                }
                            } else if (currentChoice == HostSettings.RelayChoice.KETTU) {
                                HostCardDivider(startIndent = 0.dp)
                                AutomaticRelayRegionsContent(
                                    relay = st?.relay,
                                    busy = busy,
                                    regionSnapshot = regionSnapshot,
                                    relayMain = app.regions.main,
                                    onRetry = ::retryHostRelay,
                                    canMeasure = capabilities.canMeasureRelays,
                                    measuring = measuringRelays,
                                    onMeasure = ::triggerMeasureRelays,
                                    modifier = Modifier.padding(14.dp),
                                )
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        HostBanner(
                            text = hostOnlyRelayGuidance(displayHostName, isDaemonHost),
                            icon = YuyuIcon.Lock,
                            tone = "neutral",
                        )
                    }
                }

                // Direct LAN connections: read-only host settings with live Retry direct action.
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Direct connections"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (cfg != null) {
                            val directCanTurnOff = if (isDualRelay) {
                                cfg.remote.kettuRelayEnabled || cfg.remote.isOwnRelayEnabled
                            } else {
                                st?.relay is RelayReport.On
                            }
                            val directHeldOn = !directCanTurnOff && cfg.remote.direct.enabled
                            val directSub = if (directHeldOn) {
                                YuyuStrings.t("Stays on while no relay is active so devices can still reach this computer.")
                            } else {
                                YuyuStrings.t("Fastest connection when phone and computer share a network")
                            }
                            HostReadOnlyStatusRow(
                                title = YuyuStrings.t("Allow direct LAN connections"),
                                subtitle = directSub,
                                on = cfg.remote.direct.enabled,
                            )
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostReadOnlyStatusRow(
                                title = YuyuStrings.t("LAN HTTP web client"),
                                subtitle = YuyuStrings.t("Serve the web client over cleartext HTTP on the direct port. Only enable on a trusted private network or VPN."),
                                on = cfg.remote.direct.web,
                            )
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostReadOnlyValueRow(
                                title = YuyuStrings.t("Port"),
                                value = cfg.remote.direct.port?.toString() ?: YuyuStrings.t("Automatic"),
                                mono = cfg.remote.direct.port != null,
                            )
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                        }
                        when (val direct = st?.direct) {
                            is DirectStatus.Listening -> {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = YuyuStrings.tf("Listening on port %lld", direct.port),
                                        style = YuyuType.facts,
                                        color = colors.success,
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Retry direct"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = {
                                            busy = true
                                            scope.launch {
                                                runCatching { host.client.retryDirect() }
                                                    .onFailure { error = it.message }
                                                reload()
                                                busy = false
                                            }
                                        },
                                    )
                                }
                                if (direct.addresses.isNotEmpty()) {
                                    Spacer(Modifier.height(8.dp))
                                    direct.addresses.forEach { addr ->
                                        Text(
                                            text = "${addr.host}:${addr.port}",
                                            style = YuyuType.code,
                                            color = colors.ink2,
                                            modifier = Modifier.padding(vertical = 2.dp),
                                        )
                                    }
                                }
                            }
                            is DirectStatus.Failed -> {
                                HostBanner(
                                    text = YuyuStrings.tf(
                                        "Direct listener failed on port %lld (%@)",
                                        direct.port,
                                        localizedDirectFailReason(direct.reason),
                                    ),
                                    tone = "danger",
                                    actionLabel = YuyuStrings.t("Retry"),
                                    onAction = {
                                        busy = true
                                        scope.launch {
                                            runCatching { host.client.retryDirect() }
                                                .onFailure { error = it.message }
                                            reload()
                                            busy = false
                                        }
                                    },
                                )
                            }
                            else -> {
                                Text(
                                    text = YuyuStrings.t("Direct listener is currently off."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }

                        // Read-only list of custom direct addresses configured on the host.
                        if (cfg != null) {
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            Text(
                                text = YuyuStrings.t("Extra direct addresses (VPN / Tailscale)"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink2,
                            )
                            if (cfg.remote.direct.addresses.isEmpty()) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = YuyuStrings.t("None configured."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            } else {
                                Spacer(Modifier.height(6.dp))
                                cfg.remote.direct.addresses.forEach { extra ->
                                    Text(
                                        text = "${extra.host}:${extra.port}",
                                        style = YuyuType.code,
                                        color = colors.ink,
                                        modifier = Modifier.padding(vertical = 3.dp),
                                    )
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    HostBanner(
                        text = hostOnlyDirectGuidance(displayHostName, isDaemonHost),
                        icon = YuyuIcon.Lock,
                        tone = "neutral",
                    )
                }

                // Paired devices list with host-only pairing and other-device management guidance.
                item {
                    val devices = st?.devices.orEmpty()
                    val onlineSet = st?.online.orEmpty().toSet()
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Paired devices"),
                        count = devices.size,
                    )
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        if (devices.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("No paired devices reported."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(14.dp),
                            )
                        } else {
                            devices.forEachIndexed { idx, device ->
                                if (idx > 0) HostCardDivider()
                                val isOnline = device.id in onlineSet
                                val isCurrent = RemoteAccessPolicy.canAndroidRemoveDevice(device.id, thisDeviceId)
                                val devIcon = pairedDeviceIcon(device.kind)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { selectedDevice = device }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(32.dp)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(colors.subtle),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        YuyuIconView(icon = devIcon, size = 18.dp, tint = colors.ink2)
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            Text(
                                                text = device.name,
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            if (isCurrent) {
                                                YuyuTag(text = YuyuStrings.t("This device"))
                                            } else if (st?.isOtherAccount(device) == true) {
                                                YuyuTag(
                                                    text = YuyuStrings.t("Another Kettu account"),
                                                    color = colors.warning,
                                                    background = colors.warningTint,
                                                )
                                            }
                                        }
                                        val sub = buildList {
                                            val modelText = device.model.trim()
                                            if (modelText.isNotEmpty()) {
                                                add(modelText)
                                            } else {
                                                add(pairedDeviceKindLabel(device.kind))
                                            }
                                            if (isOnline) {
                                                if (isCurrent) {
                                                    val via = hostUi.displayReachLabel(regionSnapshot, app.regions.main)
                                                    add(
                                                        if (via.isNotBlank()) "${YuyuStrings.t("Online")} · $via"
                                                        else YuyuStrings.t("Online"),
                                                    )
                                                } else {
                                                    add(YuyuStrings.t("Online"))
                                                }
                                            } else {
                                                device.lastConnectedAt?.let { add(formatRelativeMs(it)) }
                                            }
                                        }.joinToString(" · ")
                                        Text(text = sub, style = YuyuType.facts, color = colors.ink3)
                                    }
                                    ConnectionStatusDot(
                                        state = if (isOnline) HostLinkVisual.Online else HostLinkVisual.Offline,
                                        size = 7.dp,
                                    )
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = YuyuStrings.t("A device that doesn't connect for 90 days is removed automatically."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                    Spacer(Modifier.height(8.dp))
                    HostBanner(
                        text = hostOnlyDevicesGuidance(displayHostName, isDaemonHost),
                        icon = YuyuIcon.Lock,
                        tone = "neutral",
                    )
                }

                if (details?.remoteDataControl == true && cfg != null) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Port tunnels"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            val tunnelsAllowed = forwards?.allowed ?: (cfg.remote.allowUserForwards ?: true)
                            val lanAllowed = forwards?.allowLan ?: (cfg.remote.allowLanForwards ?: false)
                            val confirmInbox = inbox?.requireConfirm ?: (cfg.remote.inbox?.requireConfirm ?: false)
                            if (capabilities.canEditPortForwardsAndInbox) {
                                HostSwitchRow(
                                    title = YuyuStrings.t("Allow loopback port forwarding"),
                                    subtitle = YuyuStrings.tf("Paired devices can tunnel localhost ports on %@.", displayHostName),
                                    checked = tunnelsAllowed,
                                    enabled = !busy,
                                    onCheckedChange = { on -> updateSettings(HostSettingsPatch().allowUserForwards(on), verifyRelaxing = on) },
                                )
                                Spacer(Modifier.height(8.dp))
                                HostSwitchRow(
                                    title = YuyuStrings.t("Allow LAN port forwarding"),
                                    subtitle = YuyuStrings.tf("Also allow forwarding private LAN targets reachable from %@.", displayHostName),
                                    checked = lanAllowed,
                                    enabled = !busy && tunnelsAllowed,
                                    onCheckedChange = { on -> updateSettings(HostSettingsPatch().allowLanForwards(on), verifyRelaxing = on) },
                                )
                                Spacer(Modifier.height(8.dp))
                                HostSwitchRow(
                                    title = YuyuStrings.t("Confirm incoming files"),
                                    subtitle = YuyuStrings.tf("Ask before saving files pushed to %@'s inbox.", displayHostName),
                                    checked = confirmInbox,
                                    enabled = !busy,
                                    onCheckedChange = { on -> updateSettings(HostSettingsPatch().inboxRequireConfirm(on), verifyRelaxing = !on) },
                                )
                            } else {
                                HostReadOnlyStatusRow(
                                    title = YuyuStrings.t("Allow loopback port forwarding"),
                                    on = tunnelsAllowed,
                                )
                                Spacer(Modifier.height(8.dp))
                                HostReadOnlyStatusRow(
                                    title = YuyuStrings.t("Allow LAN port forwarding"),
                                    on = lanAllowed,
                                )
                                Spacer(Modifier.height(8.dp))
                                HostReadOnlyStatusRow(
                                    title = YuyuStrings.t("Confirm incoming files"),
                                    on = confirmInbox,
                                )
                            }
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuButton(
                                    text = YuyuStrings.t("Scan listening ports"),
                                    icon = YuyuIcon.Network,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy && tunnelsAllowed,
                                    onClick = {
                                        scope.launch {
                                            busy = true
                                            runCatching { discoveredPorts = host.client.listLoopbackPorts() }
                                                .onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                                val activeCount = forwards?.activeTunnels?.size ?: 0
                                if (capabilities.canDisconnectAllForwards && activeCount > 0) {
                                    YuyuButton(
                                        text = YuyuStrings.tf("Disconnect all tunnels (%lld)", activeCount),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = {
                                            scope.launch {
                                                busy = true
                                                runCatching {
                                                    host.client.disconnectAllForwards()
                                                    forwards = host.client.forwardsStatus()
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
                                        },
                                    )
                                }
                            }
                            if (discoveredPorts.isNotEmpty()) {
                                Spacer(Modifier.height(8.dp))
                                discoveredPorts.forEach { p ->
                                    val label = p.process ?: p.label ?: p.address
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(vertical = 2.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = "${p.address}:${p.port}",
                                            style = YuyuType.code,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = label,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                            inbox?.dir?.takeIf { it.isNotBlank() }?.let { dir ->
                                Spacer(Modifier.height(8.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    text = "${YuyuStrings.t("Inbox folder")}: $dir",
                                    style = YuyuType.code,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
                // Reset Remote Access is strictly host-local (`remote.reset` always returns `forbidden`).
                if (details?.remoteReset != false) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Reset remote access"))
                        Spacer(Modifier.height(4.dp))
                        HostBanner(
                            text = hostOnlyResetGuidance(displayHostName, isDaemonHost),
                            icon = YuyuIcon.Lock,
                            tone = "neutral",
                        )
                    }
                }
            }
        }
    }

    // Paired device detail sheet (rename, 30-day activity, and self-removal only).
    selectedDevice?.let { device ->
        PairedDeviceSheet(
            host = host,
            hostName = displayHostName,
            isDaemon = isDaemonHost,
            device = device,
            thisDeviceId = thisDeviceId,
            onDismiss = { selectedDevice = null },
            onMutated = {
                selectedDevice = null
                scope.launch { reload() }
            },
            onRenamedThisDevice = { newName -> app.adoptDeviceNameIfUnset(newName) },
        )
    }
}

/** Read-only card wrapper for automatic official relay regions managed by the host (D2). */
@Composable
private fun AutomaticRelayRegionsCard(
    relay: RelayReport?,
    busy: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onRetry: () -> Unit,
) {
    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        AutomaticRelayRegionsContent(
            relay = relay,
            busy = busy,
            regionSnapshot = regionSnapshot,
            relayMain = relayMain,
            onRetry = onRetry,
        )
    }
}

/**
 * Renders read-only automatic official relay regions with localized names, live connection dots,
 * host-reported RTT latency pills, optional probe trigger (`remote.measureRelays`), and retry
 * action when disconnected. Never exposes raw official hostnames, bare IPs, or raw region IDs.
 */
@Composable
private fun AutomaticRelayRegionsContent(
    relay: RelayReport?,
    busy: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    relayMain: String,
    onRetry: () -> Unit,
    canMeasure: Boolean = false,
    measuring: Boolean = false,
    onMeasure: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when (relay) {
            is RelayReport.On -> {
                val showHeaderRow = relay.summary != "connected" || (canMeasure && onMeasure != null)
                if (showHeaderRow) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = if (relay.summary == "connected") {
                                YuyuStrings.t("Automatic regions")
                            } else {
                                YuyuStrings.tf("Relay state: %@", localizedRelayState(relay.summary))
                            },
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = if (relay.summary == "connected") colors.ink2 else colors.warning,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (canMeasure && onMeasure != null) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !measuring && !busy, onClick = onMeasure)
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (measuring) {
                                        DotMatrix(size = 13.dp, color = colors.control)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.Refresh, size = 14.dp, tint = colors.control)
                                    }
                                    Text(
                                        text = if (measuring) YuyuStrings.t("Testing…") else YuyuStrings.t("Test"),
                                        style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                                        color = colors.control,
                                    )
                                }
                            }
                            if (relay.summary != "connected") {
                                YuyuButton(
                                    text = YuyuStrings.t("Retry relay"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = onRetry,
                                )
                            }
                        }
                    }
                }

                val activeNodes = relay.relays.ifEmpty { relay.available }
                    .filter { YuyuBrand.PRO_RELAY || it.group != RelayGroup.OFFICIAL }
                if (activeNodes.isEmpty()) {
                    Text(
                        text = YuyuStrings.t("Selecting fastest official regions automatically…"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                } else {
                    activeNodes.forEachIndexed { idx, region ->
                        if (idx > 0 || showHeaderRow) {
                            HostCardDivider(startIndent = 0.dp)
                        }
                        val regionLabel = RelayDisplay.resolveRemoteAccessRegionName(
                            region = region,
                            snapshot = regionSnapshot,
                            main = relayMain,
                        )
                        val isConnected = region.connection.state == "connected"
                        val dotColor = when (region.connection.state) {
                            "connected" -> colors.success
                            "reconnecting" -> colors.warning
                            else -> colors.ink3
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(dotColor),
                            )
                            Text(
                                text = regionLabel,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val rtt = region.rtt
                            if (isConnected && rtt != null) {
                                YuyuTag(
                                    text = "$rtt ms",
                                    color = if (rtt < 80) colors.success else colors.ink2,
                                    background = if (rtt < 80) colors.successTint else colors.subtle,
                                )
                            } else {
                                val (ink, tint) = when (region.connection.state) {
                                    "connected" -> colors.success to colors.successTint
                                    "connecting" -> colors.ink2 to colors.subtle
                                    else -> colors.warning to colors.warningTint
                                }
                                YuyuTag(
                                    text = localizedRelayState(region.connection.state),
                                    color = ink,
                                    background = tint,
                                )
                            }
                        }
                    }
                }
            }
            is RelayReport.SignedOut -> {
                HostBanner(
                    text = YuyuStrings.t("Sign in to a Kettu account on this computer to use Kettu Relay."),
                    tone = "warn",
                )
            }
            is RelayReport.Off, null -> {
                Text(
                    text = YuyuStrings.t("Relay is off. Connections only work over your local network."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PairedDeviceSheet(
    host: HostModel,
    hostName: String,
    isDaemon: Boolean,
    device: PairedDevice,
    thisDeviceId: String?,
    onDismiss: () -> Unit,
    onMutated: () -> Unit,
    onRenamedThisDevice: (String) -> Unit = {},
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val canRemoveThisDevice = RemoteAccessPolicy.canAndroidRemoveDevice(
        targetDeviceId = device.id,
        thisDeviceId = thisDeviceId,
    )
    var nameDraft by remember(device.id) { mutableStateOf(device.name) }
    var activities by remember(device.id) { mutableStateOf<List<DeviceActivity>>(emptyList()) }
    var loadingActivity by remember(device.id) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }

    LaunchedEffect(device.id) {
        loadingActivity = true
        activities = runCatching { host.client.deviceActivity(device.id) }.getOrDefault(emptyList())
        loadingActivity = false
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
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = device.name, style = YuyuType.navTitle, color = colors.ink)
            Text(
                text = buildList {
                    val platformLabel = formatDevicePlatformLabel(device.platform, device.kind)
                        .ifBlank { pairedDeviceKindLabel(device.kind) }
                    if (platformLabel.isNotBlank()) add(platformLabel)
                    device.model.takeIf { it.isNotBlank() }?.let { add(it) }
                    if (device.addedAt > 0) add(YuyuStrings.tf("Added %@", formatRelativeMs(device.addedAt)))
                }.joinToString(" · "),
                style = YuyuType.facts,
                color = colors.ink3,
            )

            // Rename device (allowed remotely for paired devices).
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                HostTextField(
                    value = nameDraft,
                    onValueChange = { nameDraft = it },
                    placeholder = YuyuStrings.t("Device name"),
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Rename"),
                    compact = true,
                    enabled = !busy && nameDraft.trim().isNotEmpty() && nameDraft.trim() != device.name,
                    onClick = {
                        busy = true
                        error = null
                        scope.launch {
                            val trimmed = nameDraft.trim()
                            runCatching { host.client.renameDevice(device.id, trimmed) }
                                .onSuccess {
                                    if (thisDeviceId != null && device.id == thisDeviceId) {
                                        onRenamedThisDevice(trimmed)
                                    }
                                    onMutated()
                                }
                                .onFailure { error = it.message }
                            busy = false
                        }
                    },
                )
            }

            if (!error.isNullOrBlank()) {
                HostBanner(text = error!!, tone = "danger")
            }

            // 30-day device activity log.
            Text(
                text = YuyuStrings.t("Activity (last 30 days)"),
                style = YuyuType.section,
                color = colors.ink3,
            )
            YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                if (loadingActivity) {
                    Text(text = YuyuStrings.t("Loading activity…"), style = YuyuType.facts, color = colors.ink3)
                } else if (activities.isEmpty()) {
                    Text(text = YuyuStrings.t("No recorded activity in the last 30 days."), style = YuyuType.facts, color = colors.ink3)
                } else {
                    activities.take(20).forEachIndexed { idx, act ->
                        if (idx > 0) {
                            Spacer(Modifier.height(6.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(6.dp))
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = act.title?.takeIf { it.isNotBlank() } ?: localizedDeviceActivityKind(act.kind),
                                style = YuyuType.facts,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = formatRelativeMs(act.at),
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }
                    }
                }
            }

            // Paired Android clients may only remove themselves (`remote.removeDevice` rejects other IDs with `forbidden`).
            if (canRemoveThisDevice) {
                YuyuButton(
                    text = YuyuStrings.t("Remove this device"),
                    icon = YuyuIcon.Trash,
                    style = YuyuButtonStyle.Danger,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !busy,
                    onClick = { confirmRemove = true },
                )
            } else {
                HostBanner(
                    text = hostOnlyRemoveOtherDeviceGuidance(hostName, isDaemon),
                    icon = YuyuIcon.Lock,
                    tone = "neutral",
                )
            }
            Spacer(Modifier.height(10.dp))
        }
    }

    if (confirmRemove && canRemoveThisDevice) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Remove %@?", device.name), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.t("This device will immediately lose remote access to this computer."),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        busy = true
                        scope.launch {
                            runCatching { host.client.removeDevice(device.id) }
                                .onSuccess { onMutated() }
                                .onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Remove"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemove = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

/** Resolves the device icon for a paired device kind, including HarmonyOS mobile clients. */
internal fun pairedDeviceIcon(kind: String): YuyuIcon = when (kind.lowercase(Locale.ROOT)) {
    "ios", "android", "harmonyos" -> YuyuIcon.Phone
    "web" -> YuyuIcon.Web
    else -> YuyuIcon.Computer
}

/** Resolves the display label for a paired device kind, including HarmonyOS. */
internal fun pairedDeviceKindLabel(kind: String): String = when (kind.lowercase(Locale.ROOT)) {
    "ios" -> "iOS"
    "android" -> "Android"
    "harmonyos" -> "HarmonyOS"
    "web" -> "Web"
    else -> YuyuStrings.t("Desktop")
}

/** Read-only status row for an active owner-hosted relay, keeping Retry for failed links. */
@Composable
private fun OwnRelayStatusRow(
    report: OwnRelayReport,
    link: RelayLink?,
    busy: Boolean,
    onRetry: () -> Unit,
) {
    val colors = Palette.colors
    val relayName = OwnRelay.name(report.url)
    val state = link?.state
    val dotColor = when (state) {
        "connected" -> colors.ok
        "connecting", null -> colors.ink3
        else -> colors.dangerStrong
    }
    val statusLine = when (state) {
        "connected" -> buildList {
            add(YuyuStrings.t("Connected"))
            report.rtt?.let { add("$it ms") }
            report.version?.takeIf { it.isNotBlank() }?.let {
                add(YuyuStrings.tf("relay %@", it))
            }
        }.joinToString(" · ")
        "connecting", null -> YuyuStrings.t("Connecting…")
        "conflict" -> YuyuStrings.t("Another copy of Kettu signs in as this computer.")
        else -> when (link.error) {
            "unauthorized", "forbidden" -> YuyuStrings.t("The relay refused the access key")
            else -> YuyuStrings.tf("Can't reach %@", relayName)
        }
    }
    val showRetry = state != null && state != "connected" && state != "connecting"

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = relayName,
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (report.pinned) {
                    YuyuTag(
                        text = YuyuStrings.t("Certificate pinned"),
                        color = colors.ink2,
                        background = colors.subtle,
                    )
                }
            }
            SelectionContainer {
                Text(
                    text = statusLine,
                    style = YuyuType.facts,
                    color = if (dotColor == colors.ok) colors.ink3 else dotColor,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (showRetry) {
            YuyuButton(
                text = YuyuStrings.t("Retry"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = !busy,
                onClick = onRetry,
            )
        }
    }
}

// ============================================================================
// 1.4 Updates 管理页（远程更新全生命周期：受理、下载、时机确认、等待空闲、主机系统确认、重启重连与结果提示）
// ============================================================================

@Composable
private fun HostUpdatesPage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    val online = hostUi.linkVisual == HostLinkVisual.Online
    val update = hostUi.updateStatus
    val tracker = hostUi.updateTracker
    val pendingAction = hostUi.pendingUpdateAction
    val completedUpdate = hostUi.completedUpdate
    val isRestarting = hostUi.isRestartingForUpdate
    val details = hostUi.hostDetails
    val currentDeviceId = host.ownDeviceId

    var settings by remember(host.id) { mutableStateOf<HostSettings?>(null) }
    var loading by remember(host.id) { mutableStateOf(update == null && !isRestarting) }
    var checking by remember(host.id) { mutableStateOf(false) }
    var busy by remember(host.id) { mutableStateOf(false) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var confirmRestart by remember(host.id) { mutableStateOf(false) }
    var confirmUrl by remember(host.id) { mutableStateOf<String?>(null) }
    var restartClockMs by remember(host.id) { mutableLongStateOf(System.currentTimeMillis()) }

    val actionBusy = busy || pendingAction != null

    suspend fun reload() {
        if (!online) {
            loading = false
            return
        }
        loading = update == null && !isRestarting
        error = null
        val refreshResult = host.refreshUpdateStatus()
        refreshResult.onFailure {
            if (!isRestarting) error = it.message ?: YuyuStrings.t("Could not load update status")
        }
        settings = runCatching { host.client.hostSettings() }.getOrNull() ?: settings
        loading = false
    }

    LaunchedEffect(host.id, online) {
        if (online) reload()
    }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            val ev = HostAdminEvent.fromJson(obj)
            if (ev is HostAdminEvent.SettingsChanged) settings = ev.settings
        }
    }

    // 重启等待期间每 5 秒推进本地时钟以检测重启超时
    LaunchedEffect(host.id, tracker.restartSession?.startedAtMs) {
        if (tracker.restartSession == null) return@LaunchedEffect
        while (isActive) {
            restartClockMs = System.currentTimeMillis()
            delay(5_000L)
        }
    }

    fun runAction(block: suspend () -> Result<*>) {
        if (actionBusy) return
        busy = true
        error = null
        scope.launch {
            block().onFailure { error = it.message ?: YuyuStrings.t("Action failed") }
            busy = false
        }
    }

    fun triggerCheck() {
        if (checking || actionBusy || !online || isRestarting) return
        checking = true
        error = null
        scope.launch {
            host.checkForUpdate().onFailure { error = it.message ?: YuyuStrings.t("Update check failed") }
            checking = false
        }
    }

    fun triggerRestart() {
        if (hostUi.supportsRemoteUpdateFlow) {
            runAction { host.restartToUpdate() }
        } else {
            val runningCount = hostUi.visibleSessions.count { it.status.isRunning }
            if (runningCount > 0) {
                confirmRestart = true
            } else {
                runAction { host.restartToUpdate() }
            }
        }
    }

    val runningSessionsCount = remember(hostUi.sessions) {
        hostUi.visibleSessions.count { it.status.isRunning }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Updates"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = online && !isRestarting && !checking && !actionBusy && details?.updates != false,
                    onClick = { triggerCheck() },
                    contentDescription = YuyuStrings.t("Check for updates"),
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item(key = "error_banner") {
                    HostBanner(
                        text = error!!,
                        tone = "danger",
                        onDismiss = { error = null },
                    )
                }
            }

            if (details?.updates == false) {
                item(key = "daemon_updates_card") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.tf("%@ is updated from its terminal", hostUi.name),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = YuyuStrings.tf("Run kettu update on %@; the daemon restarts by itself.", hostUi.name),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            } else if (isRestarting) {
                item(key = "restarting_card") {
                    val session = tracker.restartSession
                    val target = session?.targetVersion ?: update?.targetVersion
                    val timedOut = tracker.isRestartTimedOut(nowMs = restartClockMs)
                    val disconnected = !online || session?.sawDisconnect == true

                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostUpdateCardHeader(
                            title = if (!target.isNullOrBlank()) {
                                YuyuStrings.tf("Updating to Kettu %@…", target)
                            } else {
                                YuyuStrings.t("Restarting Kettu…")
                            },
                            subtitle = if (disconnected) {
                                YuyuStrings.tf("%@ is restarting to install the update. Reconnecting automatically…", hostUi.name)
                            } else {
                                YuyuStrings.tf("Stopping services and starting the installer on %@…", hostUi.name)
                            },
                            loading = !timedOut,
                        )
                        if (timedOut) {
                            Spacer(Modifier.height(12.dp))
                            HostBanner(
                                text = YuyuStrings.tf(
                                    "Restarting is taking longer than usual. Check %@ in case a system prompt or installer window is waiting.",
                                    hostUi.name,
                                ),
                                icon = YuyuIcon.Alert,
                                tone = "warn",
                                actionLabel = if (host.remote != null) YuyuStrings.t("Reconnect") else null,
                                onAction = if (host.remote != null) {
                                    { host.remote.retry() }
                                } else {
                                    null
                                },
                            )
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = YuyuStrings.tf(
                            "The connection drops briefly while %@ installs the update. This device reconnects automatically.",
                            hostUi.name,
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            } else if (loading && update == null) {
                item(key = "loading_card") { HostLoadingCard(YuyuStrings.t("Checking update status…")) }
            } else if (update != null) {
                item(key = "kettu_update_card") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (completedUpdate != null) {
                            HostBanner(
                                title = YuyuStrings.tf("Updated to Kettu %@", completedUpdate.toVersion),
                                text = YuyuStrings.tf("Upgraded from %@ on %@.", completedUpdate.fromVersion, hostUi.name),
                                icon = YuyuIcon.CheckCircle,
                                tone = "ok",
                                onDismiss = { host.dismissCompletedUpdate() },
                            )
                            Spacer(Modifier.height(12.dp))
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(40.dp)
                                    .clip(RoundedCornerShape(11.dp))
                                    .background(colors.subtle),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Rocket, size = 21.dp, tint = colors.iconInk)
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${YuyuBrand.shownName(YuyuStrings.isChinese())} ${update.current.ifBlank { hostUi.effectiveVersion.orEmpty() }}",
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = hostUi.name,
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(12.dp))

                        HostUpdateLifecycleContent(
                            hostName = hostUi.name,
                            status = update,
                            online = online,
                            actionBusy = actionBusy,
                            checking = checking,
                            pendingAction = pendingAction,
                            currentDeviceId = currentDeviceId,
                            runningSessionsCount = runningSessionsCount,
                            onCheck = { triggerCheck() },
                            onDownload = { runAction { host.downloadUpdate() } },
                            onRestart = { triggerRestart() },
                            onRestartNow = { runAction { host.restartToUpdate() } },
                            onConfirm = { reqId, action -> runAction { host.confirmUpdate(reqId, action) } },
                            onCancel = { runAction { host.cancelUpdate() } },
                            onDismiss = { runAction { host.dismissUpdate() } },
                            onOpenUrl = { url -> confirmUrl = url },
                        )
                    }

                    val footerText = hostUpdateFooterText(hostUi.name, update)
                    if (!footerText.isNullOrBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = footerText,
                            style = YuyuType.facts,
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                    }
                }
            } else {
                item(key = "empty_update_card") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("Could not load update status"),
                            style = YuyuType.body,
                            color = colors.ink2,
                        )
                        Spacer(Modifier.height(10.dp))
                        YuyuButton(
                            text = YuyuStrings.t("Try again"),
                            icon = YuyuIcon.Refresh,
                            style = YuyuButtonStyle.Subtle,
                            enabled = online && !checking && !actionBusy,
                            onClick = { scope.launch { reload() } },
                        )
                    }
                }
            }

            // 手动检查更新快捷行
            if (details?.updates != false) {
                item(key = "check_updates_row") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (checking) YuyuStrings.t("Checking for updates…") else YuyuStrings.t("Check for updates"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                val checkedAt = (update?.state as? HostUpdateStatus.State.Idle)?.checkedAt
                                val checkedLabel = checkedAt?.let { formatRelativeMs(it) }
                                if (!checkedLabel.isNullOrBlank()) {
                                    Text(
                                        text = YuyuStrings.tf("Checked %@", checkedLabel),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Check"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                loading = checking,
                                enabled = online && !isRestarting && !actionBusy && !checking,
                                onClick = { triggerCheck() },
                            )
                        }
                    }
                }
            }

            // 自动更新策略选择
            if (details?.updates != false) {
                settings?.let { cfg ->
                    item(key = "auto_update_policy") {
                        YuyuSectionHeader(title = YuyuStrings.t("Automatic updates"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            YuyuSegmentedControl(
                                options = listOf(
                                    "download" to YuyuStrings.t("Download"),
                                    "restart" to YuyuStrings.t("Auto"),
                                    "notify" to YuyuStrings.t("Notify"),
                                    "off" to YuyuStrings.t("Off"),
                                ),
                                selected = cfg.updates.automatic,
                                onSelect = { mode ->
                                    if (!online || isRestarting) return@YuyuSegmentedControl
                                    scope.launch {
                                        runCatching {
                                            settings = host.client.updateHostSettings(HostSettingsPatch().automaticUpdates(mode))
                                        }.onFailure { error = it.message }
                                    }
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .alpha(if (online && !isRestarting) 1f else 0.45f),
                            )
                            Spacer(Modifier.height(8.dp))
                            val desc = when (cfg.updates.automatic) {
                                "restart" -> YuyuStrings.t("Download and restart automatically when no sessions are running.")
                                "notify" -> YuyuStrings.t("Only notify when a new Kettu version is released.")
                                "off" -> YuyuStrings.t("Never check automatically.")
                                else -> YuyuStrings.t("Download updates in the background and wait for you to restart.")
                            }
                            Text(text = desc, style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                }
            }

            // 快捷查看 Harness 更新
            item(key = "harness_updates_row") {
                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                    HostNavRow(
                        title = YuyuStrings.t("Harness updates"),
                        subtitle = YuyuStrings.t("Check updates for Claude Code, Codex and other installed agents"),
                        icon = YuyuIcon.Package,
                        enabled = online && !isRestarting,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Harnesses)) },
                    )
                }
            }
        }
    }

    // 兼容旧版主机（< v0.1.32）存在运行中会话时的本地二次确认弹窗
    if (confirmRestart) {
        AlertDialog(
            onDismissRequest = { confirmRestart = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Restart Kettu on this computer?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.t("The connection will pause for a few seconds while the computer installs the update and restarts."),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRestart = false
                        runAction { host.restartToUpdate() }
                    },
                ) {
                    Text(YuyuStrings.t("Restart"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmRestart = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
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

/** 更新状态卡片顶部标题行（含可选加载圈）。 */
@Composable
private fun HostUpdateCardHeader(
    title: String,
    subtitle: String,
    loading: Boolean = false,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            if (subtitle.isNotBlank()) {
                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
            }
        }
        if (loading) {
            DotMatrix(size = 16.dp, color = colors.ink3)
        }
    }
}

/** 渲染主机端统一更新生命周期阶段（涵盖受理、时机确认、等待空闲、主机系统确认、取消/失败及全部基础状态）。 */
@Composable
private fun HostUpdateLifecycleContent(
    hostName: String,
    status: HostUpdateStatus,
    online: Boolean,
    actionBusy: Boolean,
    checking: Boolean,
    pendingAction: HostUpdateTracker.PendingAction?,
    currentDeviceId: String?,
    runningSessionsCount: Int,
    onCheck: () -> Unit,
    onDownload: () -> Unit,
    onRestart: () -> Unit,
    onRestartNow: () -> Unit,
    onConfirm: (requestId: String, action: UpdateConfirmationAction) -> Unit,
    onCancel: () -> Unit,
    onDismiss: () -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    when (status.effectivePhase) {
        HostUpdateStatus.Phase.Accepted -> {
            val target = status.targetVersion
            HostUpdateCardHeader(
                title = if (!target.isNullOrBlank()) {
                    YuyuStrings.tf("Preparing Kettu %@…", target)
                } else {
                    YuyuStrings.t("Preparing update…")
                },
                subtitle = YuyuStrings.tf("%@ accepted the request and is getting ready.", hostName),
                loading = true,
            )
        }
        HostUpdateStatus.Phase.AwaitingConfirmation -> {
            val confirmation = status.confirmation
            if (confirmation != null) {
                HostUpdateConfirmationSection(
                    hostName = hostName,
                    status = status,
                    confirmation = confirmation,
                    online = online,
                    actionBusy = actionBusy,
                    pendingAction = pendingAction,
                    currentDeviceId = currentDeviceId,
                    onConfirm = onConfirm,
                )
            } else {
                HostUpdateCardHeader(
                    title = YuyuStrings.t("Preparing update…"),
                    subtitle = YuyuStrings.tf("%@ accepted the request and is getting ready.", hostName),
                    loading = true,
                )
            }
        }
        HostUpdateStatus.Phase.WaitingForIdle -> {
            HostUpdateWaitingForIdleSection(
                status = status,
                online = online,
                actionBusy = actionBusy,
                pendingAction = pendingAction,
                currentDeviceId = currentDeviceId,
                onRestartNow = onRestartNow,
                onCancel = onCancel,
            )
        }
        HostUpdateStatus.Phase.AwaitingHostConfirmation -> {
            HostUpdateHostConfirmationSection(
                hostName = hostName,
                status = status,
            )
        }
        HostUpdateStatus.Phase.Cancelled, HostUpdateStatus.Phase.Failed -> {
            status.outcome?.let { outcome ->
                HostUpdateOutcomeBanner(hostName = hostName, outcome = outcome, status = status)
                Spacer(Modifier.height(12.dp))
            }
            HostUpdateBaseStateSection(
                hostName = hostName,
                status = status,
                online = online,
                actionBusy = actionBusy,
                checking = checking,
                pendingAction = pendingAction,
                runningSessionsCount = runningSessionsCount,
                onCheck = onCheck,
                onDownload = onDownload,
                onRestart = onRestart,
                onCancel = onCancel,
                onDismiss = onDismiss,
                onOpenUrl = onOpenUrl,
            )
        }
        else -> {
            HostUpdateBaseStateSection(
                hostName = hostName,
                status = status,
                online = online,
                actionBusy = actionBusy,
                checking = checking,
                pendingAction = pendingAction,
                runningSessionsCount = runningSessionsCount,
                onCheck = onCheck,
                onDownload = onDownload,
                onRestart = onRestart,
                onCancel = onCancel,
                onDismiss = onDismiss,
                onOpenUrl = onOpenUrl,
            )
        }
    }
}

/** `awaiting_confirmation`：等待用户决策更新时机（立即重启 / 等待空闲后重启 / 取消，或只读等待其他发起方）。 */
@Composable
private fun HostUpdateConfirmationSection(
    hostName: String,
    status: HostUpdateStatus,
    confirmation: HostUpdateStatus.ConfirmationRequest,
    online: Boolean,
    actionBusy: Boolean,
    pendingAction: HostUpdateTracker.PendingAction?,
    currentDeviceId: String?,
    onConfirm: (requestId: String, action: UpdateConfirmationAction) -> Unit,
) {
    val version = confirmation.version ?: status.targetVersion
    val canAnswer = confirmation.canAnswer(currentDeviceId)
    val busySummary = confirmation.busy
    val hasUnsaved = busySummary.unsavedFiles > 0

    HostUpdateCardHeader(
        title = if (!version.isNullOrBlank()) {
            YuyuStrings.tf("Update to Kettu %@?", version)
        } else {
            YuyuStrings.tf("Restart %@ to update?", hostName)
        },
        subtitle = formatUpdateBusySummary(hostName, busySummary),
    )
    Spacer(Modifier.height(10.dp))

    val explanation = when {
        hasUnsaved -> YuyuStrings.tf(
            "Unsaved changes on %@ will be lost if you restart now. Save them on the computer first, or cancel.",
            hostName,
        )
        confirmation.allowsWhenIdle && busySummary.sessions > busySummary.waitableSessions ->
            YuyuStrings.t("Wait until idle restarts automatically once active turns and terminals finish. Background tasks still stop when Kettu restarts.")
        confirmation.allowsWhenIdle ->
            YuyuStrings.t("Wait until idle restarts automatically once running work finishes. Restarting now interrupts running tasks and resumes sessions afterwards.")
        else -> YuyuStrings.tf(
            "Restarting now interrupts running work on %@. Background tasks cannot be waited on automatically.",
            hostName,
        )
    }
    HostBanner(
        text = explanation,
        icon = YuyuIcon.Alert,
        tone = if (hasUnsaved) "danger" else "warn",
    )
    Spacer(Modifier.height(12.dp))

    if (canAnswer) {
        if (confirmation.allowsWhenIdle) {
            val isWaitingChoice = pendingAction == HostUpdateTracker.PendingAction.Confirming(UpdateConfirmationAction.WHEN_IDLE)
            YuyuButton(
                text = if (isWaitingChoice) YuyuStrings.t("Scheduling restart…") else YuyuStrings.t("Wait until idle"),
                style = YuyuButtonStyle.Primary,
                loading = isWaitingChoice,
                enabled = online && !actionBusy,
                onClick = { onConfirm(confirmation.requestId, UpdateConfirmationAction.WHEN_IDLE) },
                modifier = Modifier.fillMaxWidth(),
            )
            if (confirmation.allowsNow || confirmation.allowsCancel) {
                Spacer(Modifier.height(8.dp))
            }
        }
        if (confirmation.allowsNow || confirmation.allowsCancel) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (confirmation.allowsNow) {
                    val isNowChoice = pendingAction == HostUpdateTracker.PendingAction.Confirming(UpdateConfirmationAction.NOW)
                    val nowStyle = when {
                        hasUnsaved -> YuyuButtonStyle.Danger
                        !confirmation.allowsWhenIdle -> YuyuButtonStyle.Primary
                        else -> YuyuButtonStyle.Subtle
                    }
                    val nowLabel = when {
                        isNowChoice -> YuyuStrings.t("Restarting…")
                        hasUnsaved -> YuyuStrings.t("Restart without saving")
                        else -> YuyuStrings.t("Restart now")
                    }
                    YuyuButton(
                        text = nowLabel,
                        style = nowStyle,
                        loading = isNowChoice,
                        enabled = online && !actionBusy,
                        onClick = { onConfirm(confirmation.requestId, UpdateConfirmationAction.NOW) },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (confirmation.allowsCancel) {
                    val isCancelChoice = pendingAction == HostUpdateTracker.PendingAction.Confirming(UpdateConfirmationAction.CANCEL)
                    YuyuButton(
                        text = if (isCancelChoice) YuyuStrings.t("Cancelling…") else YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        loading = isCancelChoice,
                        enabled = online && !actionBusy,
                        onClick = { onConfirm(confirmation.requestId, UpdateConfirmationAction.CANCEL) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    } else {
        val initiator = confirmation.initiator
        val waitText = when {
            initiator.kind == HostUpdateStatus.Initiator.Kind.Local ->
                YuyuStrings.tf("Waiting for someone on %@ to choose when to restart.", hostName)
            !initiator.deviceName.isNullOrBlank() ->
                YuyuStrings.tf("Waiting for confirmation on %@ or %@.", initiator.deviceName, hostName)
            else ->
                YuyuStrings.t("Waiting for confirmation on the device that started this update.")
        }
        HostBanner(
            text = waitText,
            icon = YuyuIcon.Info,
            tone = "neutral",
        )
    }
}

/** `waiting_for_idle`：等待运行中的会话与终端完成后自动重启，支持立即重启或按权限取消。 */
@Composable
private fun HostUpdateWaitingForIdleSection(
    status: HostUpdateStatus,
    online: Boolean,
    actionBusy: Boolean,
    pendingAction: HostUpdateTracker.PendingAction?,
    currentDeviceId: String?,
    onRestartNow: () -> Unit,
    onCancel: () -> Unit,
) {
    val version = status.targetVersion
    val wait = status.restartWhenIdle
    val canCancel = status.canCancel(currentDeviceId)
    val isRestarting = pendingAction == HostUpdateTracker.PendingAction.Restarting
    val isCancelling = pendingAction == HostUpdateTracker.PendingAction.Cancelling

    HostUpdateCardHeader(
        title = if (!version.isNullOrBlank()) {
            YuyuStrings.tf("Waiting to update to Kettu %@", version)
        } else {
            YuyuStrings.t("Waiting to restart")
        },
        subtitle = formatWaitingForIdleDetail(wait),
        loading = true,
    )
    Spacer(Modifier.height(12.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        YuyuButton(
            text = if (isRestarting) YuyuStrings.t("Restarting…") else YuyuStrings.t("Restart now"),
            style = YuyuButtonStyle.Subtle,
            loading = isRestarting,
            enabled = online && !actionBusy,
            onClick = onRestartNow,
        )
        if (canCancel) {
            YuyuButton(
                text = if (isCancelling) YuyuStrings.t("Cancelling…") else YuyuStrings.t("Cancel"),
                style = YuyuButtonStyle.Danger,
                loading = isCancelling,
                enabled = online && !actionBusy,
                onClick = onCancel,
            )
        }
    }
}

/** `awaiting_host_confirmation`：等待电脑端系统权限/安全弹窗批准（Windows UAC/SmartScreen 或 macOS 授权）。 */
@Composable
private fun HostUpdateHostConfirmationSection(
    hostName: String,
    status: HostUpdateStatus,
) {
    val colors = Palette.colors
    val hostConfirm = status.hostConfirmation
    val version = hostConfirm?.version ?: status.targetVersion
    val isWindows = hostConfirm?.kind == HostUpdateStatus.HostConfirmation.Kind.WindowsSystem ||
        hostConfirm?.platform == "win32"
    val isMacOS = hostConfirm?.kind == HostUpdateStatus.HostConfirmation.Kind.MacosAuthorization ||
        hostConfirm?.platform == "darwin"

    HostUpdateCardHeader(
        title = YuyuStrings.tf("Confirm on %@", hostName),
        subtitle = if (!version.isNullOrBlank()) {
            YuyuStrings.tf("Kettu %@ needs system confirmation on the computer", version)
        } else {
            YuyuStrings.t("Installer needs system confirmation on the computer")
        },
    )
    Spacer(Modifier.height(10.dp))

    val promptText = when {
        isWindows -> YuyuStrings.tf(
            "Windows is waiting for a security or administrator prompt (UAC / SmartScreen). Approve it on %@ to install the update and restart.",
            hostName,
        )
        isMacOS -> YuyuStrings.tf(
            "macOS is asking for administrator authorization to move Kettu into Applications. Approve it on %@ to continue.",
            hostName,
        )
        else -> YuyuStrings.tf(
            "The installer is waiting for a system confirmation prompt on %@. Approve it on the computer to continue.",
            hostName,
        )
    }
    HostBanner(
        text = promptText,
        icon = YuyuIcon.Shield,
        tone = "fox",
    )
    Spacer(Modifier.height(10.dp))
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        DotMatrix(size = 14.dp, color = colors.att)
        Text(
            text = YuyuStrings.tf("Waiting for approval on %@…", hostName),
            style = YuyuType.facts,
            color = colors.ink3,
        )
    }
}

/** 取消或失败结果横幅，展示明确原因并交由下方基础状态卡片提供重试入口。 */
@Composable
private fun HostUpdateOutcomeBanner(
    hostName: String,
    outcome: HostUpdateStatus.Outcome,
    status: HostUpdateStatus,
) {
    val isFailure = outcome.kind == HostUpdateStatus.Outcome.Kind.Failed
    val headline = formatUpdateOutcomeHeadline(hostName, outcome)
    val detail = if (status.state is HostUpdateStatus.State.Error) {
        null
    } else {
        outcome.message?.takeIf { it.isNotBlank() }
    }
    HostBanner(
        title = if (detail != null) headline else null,
        text = detail ?: headline,
        icon = if (isFailure) YuyuIcon.AlertCircle else YuyuIcon.Info,
        tone = if (isFailure) "danger" else "neutral",
    )
}

/** 基础更新状态展示（可用、就绪、下载中、移动中、检查中、最新、错误及不可用）。 */
@Composable
private fun HostUpdateBaseStateSection(
    hostName: String,
    status: HostUpdateStatus,
    online: Boolean,
    actionBusy: Boolean,
    checking: Boolean,
    pendingAction: HostUpdateTracker.PendingAction?,
    runningSessionsCount: Int,
    onCheck: () -> Unit,
    onDownload: () -> Unit,
    onRestart: () -> Unit,
    onCancel: () -> Unit,
    onDismiss: () -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    val colors = Palette.colors
    when (val st = status.state) {
        is HostUpdateStatus.State.Checking -> {
            HostUpdateCardHeader(
                title = YuyuStrings.t("Checking for updates…"),
                subtitle = YuyuStrings.tf("On %@ · now %@", hostName, status.current),
                loading = true,
            )
        }
        is HostUpdateStatus.State.Available -> {
            val isStarting = pendingAction == HostUpdateTracker.PendingAction.Downloading
            val subtitle = if (st.mode == "install") {
                if (status.readOnly) {
                    YuyuStrings.tf("%@ has %@. Moves to Applications, then updates.", hostName, status.current)
                } else {
                    YuyuStrings.tf("%@ has %@. Downloads, then restarts.", hostName, status.current)
                }
            } else {
                YuyuStrings.tf("Download it on %@ from the release page.", hostName)
            }
            Text(
                text = YuyuStrings.tf("Kettu %@ is out", st.version),
                style = YuyuType.rowTitle,
                color = colors.primaryInk,
            )
            Spacer(Modifier.height(2.dp))
            Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (st.mode == "install") {
                    YuyuButton(
                        text = if (isStarting) YuyuStrings.t("Starting…") else YuyuStrings.t("Update"),
                        icon = YuyuIcon.Download,
                        loading = isStarting,
                        enabled = online && !actionBusy,
                        onClick = onDownload,
                    )
                } else {
                    val url = st.downloadUrl?.takeIf { it.isNotBlank() }
                        ?: "${YuyuBrand.REPOSITORY_URL}/releases/tag/v${st.version}"
                    YuyuButton(
                        text = YuyuStrings.t("Open download page"),
                        icon = YuyuIcon.External,
                        onClick = { onOpenUrl(url) },
                    )
                }
                if (status.dismissed != st.version) {
                    YuyuButton(
                        text = YuyuStrings.t("Not now"),
                        style = YuyuButtonStyle.Subtle,
                        enabled = online && !actionBusy,
                        onClick = onDismiss,
                    )
                }
            }
        }
        is HostUpdateStatus.State.Downloading -> {
            val pct = (status.downloadPercent ?: st.percent.coerceIn(0.0, 100.0))
            val shownPct = pct.roundToInt()
            val isCancelling = pendingAction == HostUpdateTracker.PendingAction.Cancelling
            Text(
                text = YuyuStrings.tf("Downloading Kettu %@", st.version),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = if (status.manual) {
                    YuyuStrings.tf("%lld%% · then %@ restarts it", shownPct, hostName)
                } else {
                    "$shownPct%"
                },
                style = YuyuType.facts,
                color = colors.ink3,
            )
            Spacer(Modifier.height(8.dp))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(colors.line),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth((pct / 100.0).toFloat().coerceIn(0f, 1f))
                        .height(6.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(colors.control),
                )
            }
            Spacer(Modifier.height(10.dp))
            YuyuButton(
                text = if (isCancelling) YuyuStrings.t("Cancelling…") else YuyuStrings.t("Cancel update"),
                style = YuyuButtonStyle.Danger,
                compact = true,
                loading = isCancelling,
                enabled = online && !actionBusy,
                onClick = onCancel,
            )
        }
        is HostUpdateStatus.State.Moving -> {
            HostUpdateCardHeader(
                title = YuyuStrings.tf("Getting Kettu %@…", st.version),
                subtitle = YuyuStrings.tf("On %@ · now %@", hostName, status.current),
                loading = true,
            )
        }
        is HostUpdateStatus.State.Ready -> {
            val isStartingRestart = pendingAction == HostUpdateTracker.PendingAction.Restarting
            Text(
                text = YuyuStrings.tf("Kettu %@ is ready", st.version),
                style = YuyuType.rowTitle,
                color = colors.success,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = YuyuStrings.t("Your sessions come back"),
                style = YuyuType.facts,
                color = colors.ink3,
            )
            val noteLang = if (YuyuStrings.isChinese()) "zh-CN" else "en"
            val bullets = st.notes[noteLang]
                ?: st.notes["en"]
                ?: st.notes.values.firstOrNull { it.isNotEmpty() }
            if (!bullets.isNullOrEmpty()) {
                Spacer(Modifier.height(8.dp))
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    bullets.forEach { bullet ->
                        Text(
                            text = "• $bullet",
                            style = YuyuType.facts,
                            color = colors.ink2,
                        )
                    }
                }
            }
            if (runningSessionsCount > 0) {
                Spacer(Modifier.height(10.dp))
                HostBanner(
                    title = YuyuStrings.tf("%lld turns are running", runningSessionsCount),
                    text = YuyuStrings.t("It resumes after the restart; the session keeps its place."),
                    icon = YuyuIcon.Alert,
                    tone = "warn",
                )
            }
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                YuyuButton(
                    text = if (isStartingRestart) YuyuStrings.t("Restarting…") else YuyuStrings.t("Restart"),
                    icon = YuyuIcon.Refresh,
                    loading = isStartingRestart,
                    enabled = online && !actionBusy,
                    onClick = onRestart,
                )
                if (status.dismissed != st.version) {
                    YuyuButton(
                        text = YuyuStrings.t("Not now"),
                        style = YuyuButtonStyle.Subtle,
                        enabled = online && !actionBusy,
                        onClick = onDismiss,
                    )
                }
            }
        }
        is HostUpdateStatus.State.Off -> {
            Text(
                text = YuyuStrings.tf(
                    "Automatic updates are unavailable (%@).",
                    localizedUpdateOffReason(st.reason),
                ),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }
        is HostUpdateStatus.State.Error -> {
            val errorTitle = when {
                status.moveFailed -> YuyuStrings.t("Couldn't move Kettu to Applications")
                status.githubUnreachable -> YuyuStrings.t("Couldn't reach GitHub")
                else -> YuyuStrings.t("Couldn't update Kettu")
            }
            HostBanner(
                title = errorTitle,
                text = st.message.ifBlank { YuyuStrings.t("Update check failed") },
                icon = YuyuIcon.Alert,
                tone = "danger",
            )
            Spacer(Modifier.height(10.dp))
            YuyuButton(
                text = YuyuStrings.t("Try again"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                loading = checking,
                enabled = online && !checking && !actionBusy,
                onClick = onCheck,
            )
        }
        is HostUpdateStatus.State.Idle -> {
            val subtitle = when {
                !status.updatedFrom.isNullOrBlank() -> YuyuStrings.tf("Updated from %@", status.updatedFrom)
                st.checkedAt != null -> formatRelativeMs(st.checkedAt)?.let { YuyuStrings.tf("Checked %@", it) }
                    ?: YuyuStrings.t("Up to date")
                else -> YuyuStrings.t("Not checked yet")
            }
            Text(
                text = YuyuStrings.tf("Kettu %@ is up to date", status.current),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            Spacer(Modifier.height(2.dp))
            Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
        }
    }
}

/** 组合格式化阻碍立即重启的运行中会话、终端与未保存文件计数。 */
internal fun formatUpdateBusySummary(
    hostName: String,
    busy: HostUpdateStatus.BusySummary,
): String {
    val parts = buildList {
        if (busy.sessions > 0) {
            add(YuyuStrings.tf("^[%lld running session](inflect: true)", busy.sessions))
        }
        if (busy.terminals > 0) {
            add(YuyuStrings.tf("^[%lld running terminal](inflect: true)", busy.terminals))
        }
        if (busy.unsavedFiles > 0) {
            add(YuyuStrings.tf("^[%lld unsaved file](inflect: true)", busy.unsavedFiles))
        }
    }
    return if (parts.isEmpty()) {
        YuyuStrings.tf("Work is still running on %@", hostName)
    } else {
        parts.joinToString(" · ")
    }
}

/** 格式化等待任务空闲后自动重启时的剩余工作详情。 */
internal fun formatWaitingForIdleDetail(wait: HostUpdateStatus.RestartWhenIdle?): String {
    if (wait == null) return YuyuStrings.t("Restarts automatically once running work finishes.")
    return when {
        wait.sessions > 0 && wait.terminals > 0 -> YuyuStrings.tf(
            "Restarts after ^[%lld session](inflect: true) and ^[%lld terminal](inflect: true) finish.",
            wait.sessions,
            wait.terminals,
        )
        wait.sessions > 0 -> YuyuStrings.tf(
            "Restarts automatically after ^[%lld session](inflect: true) finish.",
            wait.sessions,
        )
        wait.terminals > 0 -> YuyuStrings.tf(
            "Restarts automatically after ^[%lld terminal](inflect: true) finish.",
            wait.terminals,
        )
        else -> YuyuStrings.t("Running work finished. Restarting soon…")
    }
}

/** 将更新取消或失败结果码映射为清晰的双语标题。 */
internal fun formatUpdateOutcomeHeadline(
    hostName: String,
    outcome: HostUpdateStatus.Outcome,
): String = when (outcome.code) {
    HostUpdateStatus.Outcome.Code.UserCancelled ->
        if (outcome.by == HostUpdateStatus.Outcome.Source.Local) {
            YuyuStrings.tf("Update was cancelled on %@.", hostName)
        } else {
            YuyuStrings.t("Update was cancelled.")
        }
    HostUpdateStatus.Outcome.Code.InitiatorDisconnected ->
        YuyuStrings.t("Update was cancelled because the requesting device disconnected.")
    HostUpdateStatus.Outcome.Code.PermissionRevoked ->
        YuyuStrings.t("Update was cancelled because this device no longer has update permission.")
    HostUpdateStatus.Outcome.Code.HostConfirmationCancelled ->
        YuyuStrings.tf("System confirmation on %@ was cancelled.", hostName)
    HostUpdateStatus.Outcome.Code.HostConfirmationFailed ->
        YuyuStrings.tf("System confirmation on %@ failed.", hostName)
    HostUpdateStatus.Outcome.Code.DownloadFailed ->
        YuyuStrings.t("Couldn't download the update.")
    HostUpdateStatus.Outcome.Code.CheckFailed ->
        YuyuStrings.t("Couldn't check for updates.")
    HostUpdateStatus.Outcome.Code.MoveFailed ->
        YuyuStrings.t("Couldn't move Kettu to Applications.")
    HostUpdateStatus.Outcome.Code.InstallFailed ->
        YuyuStrings.t("Couldn't install the update.")
    HostUpdateStatus.Outcome.Code.RestartFailed ->
        YuyuStrings.t("Couldn't restart to install the update.")
    HostUpdateStatus.Outcome.Code.Unsupported ->
        YuyuStrings.tf("Remote updates aren't supported on %@.", hostName)
    is HostUpdateStatus.Outcome.Code.Unknown ->
        if (outcome.kind == HostUpdateStatus.Outcome.Kind.Failed) {
            YuyuStrings.t("Update failed.")
        } else {
            YuyuStrings.t("Update was cancelled.")
        }
}

/** 根据当前更新生命周期阶段生成底部补充说明。 */
private fun hostUpdateFooterText(
    hostName: String,
    status: HostUpdateStatus,
): String? = when (status.effectivePhase) {
    HostUpdateStatus.Phase.AwaitingConfirmation ->
        YuyuStrings.tf("You can also respond on %@; both devices stay in sync.", hostName)
    HostUpdateStatus.Phase.WaitingForIdle ->
        YuyuStrings.tf("Cancelling keeps the downloaded update ready on %@ for later.", hostName)
    HostUpdateStatus.Phase.AwaitingHostConfirmation ->
        YuyuStrings.tf("If you cancel the prompt on %@, Kettu stays on %@ and you can try again.", hostName, status.current)
    HostUpdateStatus.Phase.Restarting ->
        YuyuStrings.tf("The connection drops briefly while %@ installs the update. This device reconnects automatically.", hostName)
    else -> when (val st = status.state) {
        is HostUpdateStatus.State.Available ->
            if (st.mode == "install" && status.dismissed != st.version) {
                YuyuStrings.tf("Not now hides the mark on %@ until a newer version is out. Sessions come back after the restart.", hostName)
            } else {
                null
            }
        is HostUpdateStatus.State.Ready ->
            YuyuStrings.tf("%@ runs %@. Kettu restarts only when you tap Restart.", hostName, status.current)
        is HostUpdateStatus.State.Downloading ->
            YuyuStrings.tf("Cancel stops the download on %@; the current version stays.", hostName)
        else -> null
    }
}

// ============================================================================
// 1.5 Memory Management Page (providers, per-layer routing, search, pagination, CRUD & import)
// ============================================================================

private const val MEMORY_QUERY_PAGE_SIZE = 30
private const val MEMORY_INHERIT_OPTION = "__inherit__"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostMemoryPage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val botSwitchController = remember { HostMemoryBotSwitchController(host.id) }
    remember(host.id) { botSwitchController.selectHost(host.id) }

    var overview by remember(host.id) { mutableStateOf<MemoryOverview?>(null) }
    var currentScope by remember(host.id) { mutableStateOf<MemoryScope>(MemoryScope.Global) }
    var entries by remember(host.id) { mutableStateOf<List<MemoryEntry>>(emptyList()) }
    var hasMore by remember(host.id) { mutableStateOf(false) }
    var totalCount by remember(host.id) { mutableStateOf<Int?>(null) }
    var queryMode by remember(host.id) { mutableStateOf<String?>(null) }
    var loadingMore by remember(host.id) { mutableStateOf(false) }
    var search by remember(host.id) { mutableStateOf("") }
    var loading by remember(host.id) { mutableStateOf(true) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var refreshNonce by remember(host.id) { mutableLongStateOf(0L) }
    var lastExternalQueryKey by remember(host.id) { mutableStateOf<String?>(null) }

    // Provider configuration UI state
    var perLayerUserToggle by remember(host.id) { mutableStateOf<Boolean?>(null) }
    var providerBusy by remember(host.id) { mutableStateOf(false) }

    // Entry detail/editor & scan/import sheet state
    var editorOpen by remember { mutableStateOf(false) }
    var editingEntry by remember { mutableStateOf<MemoryEntry?>(null) }
    var showImportSheet by remember { mutableStateOf(false) }

    suspend fun fetchScopeEntries(
        ov: MemoryOverview,
        target: MemoryScope,
        queryText: String,
    ) {
        val layerStatus = ov.layerStatus(target.layer)
        if (layerStatus.isDegraded) {
            entries = emptyList()
            hasMore = false
            totalCount = null
            queryMode = null
            return
        }
        if (!layerStatus.isBuiltin) {
            val trimmed = queryText.trim()
            val queryKey = "${target.layer.rawValue}:${target.project.orEmpty()}:$trimmed:${layerStatus.backendId}:${layerStatus.state}"
            val result = host.client.queryMemory(
                scope = target,
                query = trimmed.ifEmpty { null },
                offset = 0,
                limit = MEMORY_QUERY_PAGE_SIZE,
            )
            entries = result.items
            hasMore = result.hasMore
            totalCount = result.total
            queryMode = result.mode
            lastExternalQueryKey = queryKey
        } else {
            val list = when (target) {
                MemoryScope.Global -> ov.global
                is MemoryScope.Project -> host.client.memoryEntries(target)
                is MemoryScope.Bot -> host.client.memoryEntries(target)
            }
            entries = list
            hasMore = false
            totalCount = list.size
            queryMode = null
        }
    }

    suspend fun reloadOverviewAndScope(target: MemoryScope = currentScope, queryText: String = search) {
        val requestHostId = host.id
        loading = true
        error = null
        runCatchingActive {
            val ov = host.client.memoryOverview()
            if (botSwitchController.activeHostId != requestHostId) return@runCatchingActive
            overview = ov
            fetchScopeEntries(ov, target, queryText)
        }.onFailure {
            if (botSwitchController.activeHostId == requestHostId) {
                error = memoryErrorText(it)
            }
        }
        if (botSwitchController.activeHostId == requestHostId) {
            loading = false
        }
    }

    val reloadOverviewAction: suspend () -> Unit = { reloadOverviewAndScope() }
    val clearMemoryErrorAction: () -> Unit = { error = null }
    val reportMemoryErrorAction: (Throwable) -> Unit = { error = memoryErrorText(it) }
    val latestReloadOverview = rememberUpdatedState(reloadOverviewAction)
    val latestClearMemoryError = rememberUpdatedState(clearMemoryErrorAction)
    val latestReportMemoryError = rememberUpdatedState(reportMemoryErrorAction)

    suspend fun loadMoreExternal() {
        val ov = overview ?: return
        val status = ov.layerStatus(currentScope.layer)
        if (status.isBuiltin || status.isDegraded || !hasMore || loadingMore) return
        loadingMore = true
        error = null
        runCatching {
            val trimmed = search.trim()
            val page = host.client.queryMemory(
                scope = currentScope,
                query = trimmed.ifEmpty { null },
                offset = entries.size,
                limit = MEMORY_QUERY_PAGE_SIZE,
            )
            val seen = entries.mapTo(HashSet(entries.size)) { it.id }
            val appended = page.items.filter { seen.add(it.id) }
            entries = entries + appended
            hasMore = page.hasMore && appended.isNotEmpty()
            if (page.total != null) totalCount = page.total
            if (page.mode != null) queryMode = page.mode
        }.onFailure { error = memoryErrorText(it) }
        loadingMore = false
    }

    // Initial load & reload on host/scope/explicit refresh
    LaunchedEffect(host.id, currentScope, refreshNonce) {
        reloadOverviewAndScope(currentScope, search)
    }

    // Debounced remote search when active layer is an external memory provider
    val activeLayerStatus = overview?.layerStatus(currentScope.layer) ?: MemoryLayerBackendStatus.BUILTIN
    LaunchedEffect(host.id, currentScope, search, activeLayerStatus.backendId, activeLayerStatus.state) {
        val ov = overview ?: return@LaunchedEffect
        val st = ov.layerStatus(currentScope.layer)
        if (st.isBuiltin || st.isDegraded) return@LaunchedEffect
        val key = "${currentScope.layer.rawValue}:${currentScope.project.orEmpty()}:${search.trim()}:${st.backendId}:${st.state}"
        if (key == lastExternalQueryKey) return@LaunchedEffect
        if (search.isNotEmpty()) delay(280)
        loading = true
        error = null
        try {
            runCatchingActive { fetchScopeEntries(ov, currentScope, search) }
                .onFailure { error = memoryErrorText(it) }
        } finally {
            // Going back to the query already shown starts no new load that would clear this.
            loading = false
        }
    }

    // Refresh when host broadcasts memory or plugin state updates
    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            when (HostAdminEvent.fromJson(obj)) {
                HostAdminEvent.MemoryChanged,
                HostAdminEvent.PluginsChanged,
                -> refreshNonce++
                else -> Unit
            }
        }
    }

    val filtered = remember(entries, search, activeLayerStatus.isBuiltin) {
        val q = search.trim()
        if (!activeLayerStatus.isBuiltin || q.isEmpty()) entries
        else entries.filter {
            it.title.contains(q, ignoreCase = true) ||
                it.description.contains(q, ignoreCase = true) ||
                it.body.contains(q, ignoreCase = true)
        }
    }

    val globalStatus = overview?.layerStatus(MemoryLayer.GLOBAL) ?: MemoryLayerBackendStatus.BUILTIN
    val projectStatus = overview?.layerStatus(MemoryLayer.PROJECT) ?: MemoryLayerBackendStatus.BUILTIN
    val anySemanticSearchReady = globalStatus.supportsSemanticSearch ||
        projectStatus.supportsSemanticSearch ||
        queryMode == "semantic"
    val canAddInCurrentScope = overview?.enabled != false && activeLayerStatus.canWrite

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Memory"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    HostTopBarIconButton(
                        icon = YuyuIcon.Download,
                        contentDescription = YuyuStrings.t("Scan & Import"),
                        onClick = { showImportSheet = true },
                    )
                    if (canAddInCurrentScope) {
                        HostTopBarIconButton(
                            icon = YuyuIcon.Plus,
                            enabled = !loading,
                            onClick = {
                                editingEntry = null
                                editorOpen = true
                            },
                        )
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item(key = "memory_error") { HostBanner(text = error!!, tone = "danger") }
            }

            // Master switch, provider controls, and Scan & Import banner
            overview?.let { ov ->
                val providers = ov.effectiveProviders
                val backends = ov.availableBackends.orEmpty()
                val overrideCount = providers.layerOverrides?.activeCount ?: 0
                val perLayerExpanded = perLayerUserToggle ?: (overrideCount > 0)

                item(key = "memory_controls_card") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Enable host memory"),
                            subtitle = YuyuStrings.t("Share remembered preferences and project facts across agents"),
                            checked = ov.enabled,
                            onCheckedChange = { on ->
                                scope.launch {
                                    runCatching {
                                        host.client.setMemoryEnabled(on)
                                        reloadOverviewAndScope()
                                    }.onFailure { error = memoryErrorText(it) }
                                }
                            },
                        )

                        val botRow = botSwitchController.rowState(host.id, ov)
                        if (botRow != null) {
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Bot memory"),
                                subtitle = YuyuStrings.t("Applies to all Bots on this computer."),
                                checked = botRow.checked,
                                enabled = !botRow.busy,
                                onCheckedChange = { on ->
                                    val targetHost = host
                                    botSwitchController.toggle(
                                        scope = scope,
                                        hostId = targetHost.id,
                                        overview = ov,
                                        enabled = on,
                                        setBotEnabled = { next -> targetHost.client.setBotMemoryEnabled(next) },
                                        reload = { latestReloadOverview.value.invoke() },
                                        onClearError = { latestClearMemoryError.value.invoke() },
                                        onError = { err -> latestReportMemoryError.value.invoke(err) },
                                    )
                                },
                            )
                        }

                        if (ov.enabled) {
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))

                            if (backends.isEmpty() && !hasConfiguredExternalMemory(providers)) {
                                // Lightweight single row when no memory plugins are installed
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = YuyuStrings.t("Memory provider"),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        Spacer(Modifier.height(2.dp))
                                        Text(
                                            text = YuyuStrings.t("Using Kettu built-in (Markdown)"),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    YuyuButton(
                                        text = YuyuStrings.t("Browse memory plugins"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = { openMemoryPluginsMarketplace(host.id, onNavigate) },
                                    )
                                }
                            } else {
                                // Default provider selector + Configure plugin / More plugins
                                MemoryDefaultProviderSection(
                                    hostId = host.id,
                                    providers = providers,
                                    backends = backends,
                                    busy = providerBusy,
                                    onSelectDefault = { selectedId ->
                                        providerBusy = true
                                        error = null
                                        scope.launch {
                                            val result = buildDefaultProviderUpdate(providers, selectedId, backends)
                                            runCatching {
                                                host.client.setMemoryProviders(result.next)
                                            }.onSuccess {
                                                result.routedPartial?.let { routed ->
                                                    perLayerUserToggle = true
                                                    val layersText = formatMemoryLayerEnumsList(routed.layers)
                                                    val fallbackName = memoryBackendDisplayName(
                                                        result.next.defaultBackend,
                                                        backends,
                                                        memoryBuiltinDisplayName(),
                                                    )
                                                    app.showToast(
                                                        YuyuStrings.tf(
                                                            "%@ supports %@ only — routed there while other layers stay on %@",
                                                            routed.backend.name,
                                                            layersText,
                                                            fallbackName,
                                                        ),
                                                    )
                                                }
                                                reloadOverviewAndScope()
                                            }.onFailure { error = memoryErrorText(it) }
                                            providerBusy = false
                                        }
                                    },
                                    onNavigate = onNavigate,
                                )

                                Spacer(Modifier.height(12.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(10.dp))

                                // Collapsible per-layer overrides section
                                MemoryPerLayerOverridesSection(
                                    overview = ov,
                                    providers = providers,
                                    backends = backends,
                                    expanded = perLayerExpanded,
                                    busy = providerBusy,
                                    onToggle = { perLayerUserToggle = !perLayerExpanded },
                                    onSelectLayerOverride = { layer, nextBackendId ->
                                        providerBusy = true
                                        error = null
                                        scope.launch {
                                            val next = buildLayerOverrideUpdate(providers, layer, nextBackendId)
                                            runCatching {
                                                host.client.setMemoryProviders(next)
                                                reloadOverviewAndScope()
                                            }.onFailure { error = memoryErrorText(it) }
                                            providerBusy = false
                                        }
                                    },
                                )
                            }
                        }

                        if (ov.importable > 0) {
                            Spacer(Modifier.height(12.dp))
                            HostBanner(
                                text = YuyuStrings.tf("%lld memories found in other tools", ov.importable),
                                icon = YuyuIcon.Sparkles,
                                tone = "info",
                                actionLabel = YuyuStrings.t("Scan & Import"),
                                onAction = { showImportSheet = true },
                            )
                        }
                    }
                }

                // Scope selector chips (Global + projects)
                item(key = "memory_scope_chips") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val globalChipLabel = if (globalStatus.isDegraded) {
                            YuyuStrings.t("Global")
                        } else if (!globalStatus.isBuiltin && currentScope is MemoryScope.Global && totalCount != null) {
                            "${YuyuStrings.t("Global")} ($totalCount)"
                        } else if (!globalStatus.isBuiltin && ov.global.isEmpty()) {
                            YuyuStrings.t("Global")
                        } else {
                            "${YuyuStrings.t("Global")} (${ov.global.size})"
                        }
                        MemoryScopeChip(
                            label = globalChipLabel,
                            selected = currentScope is MemoryScope.Global,
                            onClick = { currentScope = MemoryScope.Global },
                        )
                        ov.projects.forEach { proj ->
                            val projLabel = if (proj.countUnknown == true) {
                                proj.displayName
                            } else {
                                "${proj.displayName} (${proj.count})"
                            }
                            MemoryScopeChip(
                                label = projLabel,
                                selected = (currentScope as? MemoryScope.Project)?.path == proj.path,
                                onClick = { currentScope = MemoryScope.Project(proj.path) },
                            )
                        }
                    }
                }

                // Active layer heading + clickable external provider source pill
                item(key = "memory_layer_header") {
                    val activeProjectName = (currentScope as? MemoryScope.Project)?.let { projScope ->
                        ov.projects.firstOrNull { it.path == projScope.path }?.displayName
                            ?: projScope.path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = if (currentScope is MemoryScope.Global) {
                                YuyuStrings.t("Global memory")
                            } else {
                                activeProjectName ?: YuyuStrings.t("Project memory")
                            },
                            style = YuyuType.section,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (!activeLayerStatus.isBuiltin) {
                            Spacer(Modifier.width(8.dp))
                            MemorySourcePill(
                                status = activeLayerStatus,
                                backends = backends,
                                onClick = {
                                    openMemoryBackendPlugin(
                                        hostId = host.id,
                                        backendId = activeLayerStatus.backendId,
                                        state = activeLayerStatus.state,
                                        onNavigate = onNavigate,
                                    )
                                },
                            )
                        }
                    }
                }
            }

            // Degraded external backend guide card (never silently falls back to builtin)
            if (activeLayerStatus.isDegraded) {
                overview?.let { ov ->
                    item(key = "memory_degraded_card") {
                        MemoryDegradedLayerCard(
                            app = app,
                            host = host,
                            layer = currentScope.layer,
                            status = activeLayerStatus,
                            providers = ov.effectiveProviders,
                            backends = ov.availableBackends,
                            onNavigate = onNavigate,
                            onSwitchedToBuiltin = {
                                scope.launch { reloadOverviewAndScope() }
                            },
                        )
                    }
                }
            } else {
                // Search bar with optional semantic search hint/badge
                item(key = "memory_search") {
                    MemorySearchBar(
                        value = search,
                        onValueChange = { search = it },
                        placeholder = if (activeLayerStatus.supportsSemanticSearch) {
                            YuyuStrings.t("Semantic search memories…")
                        } else {
                            YuyuStrings.t("Search memories…")
                        },
                        showSemanticBadge = anySemanticSearchReady,
                    )
                }

                if (loading && entries.isEmpty()) {
                    item(key = "memory_loading") { HostLoadingCard(YuyuStrings.t("Loading memories…")) }
                } else if (filtered.isEmpty()) {
                    item(key = "memory_empty") {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = if (search.isBlank()) YuyuStrings.t("No memories in this scope yet.")
                                else YuyuStrings.t("No matching memories."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                } else {
                    items(LazyListKeyUtils.deduplicateByKey(filtered) { it.id }, key = { "mem:${it.id}" }) { entry ->
                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    editingEntry = entry
                                    editorOpen = true
                                },
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = entry.title,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = formatRelativeMs(entry.updatedAt.takeIf { it > 0 } ?: entry.createdAt),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                )
                            }
                            if (entry.description.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = entry.description,
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            val srcAgent = entry.source.agentId
                            if (!srcAgent.isNullOrBlank() || entry.isReadOnly) {
                                Spacer(Modifier.height(6.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    if (!srcAgent.isNullOrBlank()) {
                                        YuyuTag(
                                            text = srcAgent,
                                            color = colors.ink2,
                                            background = colors.subtle,
                                        )
                                    }
                                    if (entry.isReadOnly) {
                                        YuyuTag(
                                            text = YuyuStrings.t("Read-only"),
                                            color = colors.ink3,
                                            background = colors.subtle,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (!activeLayerStatus.isBuiltin && hasMore) {
                        item(key = "memory_load_more") {
                            YuyuButton(
                                text = if (loadingMore) YuyuStrings.t("Loading…") else YuyuStrings.t("Load more"),
                                style = YuyuButtonStyle.Subtle,
                                enabled = !loadingMore,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { scope.launch { loadMoreExternal() } },
                            )
                        }
                    }
                }

                // Concise E2EE Cloud Sync boundary footer when hosted by an external provider
                if (!activeLayerStatus.isBuiltin) {
                    item(key = "memory_sync_boundary") {
                        Text(
                            text = YuyuStrings.t("Entries hosted by external providers stay in that provider and are not synced via Kettu Cloud Sync."),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        }
    }

    if (editorOpen) {
        val activeProviderName = if (activeLayerStatus.isBuiltin) {
            null
        } else {
            memoryBackendDisplayName(
                activeLayerStatus.backendId,
                overview?.availableBackends,
                memoryBuiltinDisplayName(),
            )
        }
        MemoryEditorSheet(
            host = host,
            scope = currentScope,
            existing = editingEntry,
            layerStatus = activeLayerStatus,
            globalLayerStatus = globalStatus,
            providerName = activeProviderName,
            onOpenProvider = if (!activeLayerStatus.isBuiltin) {
                {
                    editorOpen = false
                    openMemoryBackendPlugin(
                        hostId = host.id,
                        backendId = activeLayerStatus.backendId,
                        state = activeLayerStatus.state,
                        onNavigate = onNavigate,
                    )
                }
            } else {
                null
            },
            onDismiss = { editorOpen = false },
            onSaved = {
                editorOpen = false
                app.showToast(YuyuStrings.t("Memory saved"))
                scope.launch { reloadOverviewAndScope() }
            },
            onDeleted = {
                editorOpen = false
                app.showToast(YuyuStrings.t("Memory deleted"))
                scope.launch { reloadOverviewAndScope() }
            },
            onMovedToGlobal = {
                editorOpen = false
                app.showToast(YuyuStrings.t("Moved to Global memory"))
                currentScope = MemoryScope.Global
                scope.launch { reloadOverviewAndScope(MemoryScope.Global) }
            },
        )
    }

    if (showImportSheet) {
        MemoryImportSheet(
            host = host,
            overview = overview,
            onDismiss = { showImportSheet = false },
            onImported = { count ->
                showImportSheet = false
                app.showToast(YuyuStrings.tf("Imported %lld memories", count))
                scope.launch { reloadOverviewAndScope() }
            },
        )
    }
}

private data class MemoryDropdownOption(
    val id: String,
    val label: String,
    val subtitle: String? = null,
    val state: String? = null,
    val dividerBefore: Boolean = false,
)

@Composable
private fun MemoryDefaultProviderSection(
    hostId: String,
    providers: MemoryProvidersConfig,
    backends: List<PluginMemoryBackendInfo>,
    busy: Boolean,
    onSelectDefault: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val builtinLabel = memoryBuiltinDisplayName()
    val selectedPlugin = backends.firstOrNull { it.id == providers.defaultBackend }
    val options = remember(providers.defaultBackend, backends, builtinLabel, langVersion) {
        buildList {
            add(MemoryDropdownOption(id = BUILTIN_MEMORY_BACKEND_ID, label = builtinLabel))
            backends.forEach { backend ->
                val hint = if (!backend.coversAllLayers) {
                    YuyuStrings.tf("Supports %@", formatMemoryLayersList(backend.layers))
                } else {
                    backend.description?.takeIf { it.isNotBlank() }
                }
                add(
                    MemoryDropdownOption(
                        id = backend.id,
                        label = memoryBackendOptionLabel(backend),
                        subtitle = hint,
                        state = backend.state,
                    ),
                )
            }
            if (providers.defaultBackend != BUILTIN_MEMORY_BACKEND_ID &&
                none { it.id == providers.defaultBackend }
            ) {
                val missingName = memoryBackendDisplayName(providers.defaultBackend, backends, builtinLabel)
                add(
                    MemoryDropdownOption(
                        id = providers.defaultBackend,
                        label = "$missingName (${YuyuStrings.t("Not installed")})",
                        state = "missing",
                    ),
                )
            }
        }
    }
    val selectedOption = options.firstOrNull { it.id == providers.defaultBackend }
        ?: options.first()

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = YuyuStrings.t("Default provider"),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t("Used for Global, Project, and Bot memory unless overridden below."),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MemoryProviderPickerButton(
                selected = selectedOption,
                options = options,
                enabled = !busy,
                onSelect = onSelectDefault,
                modifier = Modifier.weight(1f),
            )
            if (selectedPlugin != null) {
                YuyuButton(
                    text = YuyuStrings.t("Configure plugin"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = { onNavigate(AppRoute.PluginHome(hostId, selectedPlugin.pluginId)) },
                )
            } else {
                YuyuButton(
                    text = YuyuStrings.t("More plugins"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = { openMemoryPluginsMarketplace(hostId, onNavigate) },
                )
            }
        }
    }
}

@Composable
private fun MemoryPerLayerOverridesSection(
    overview: MemoryOverview,
    providers: MemoryProvidersConfig,
    backends: List<PluginMemoryBackendInfo>,
    expanded: Boolean,
    busy: Boolean,
    onToggle: () -> Unit,
    onSelectLayerOverride: (MemoryLayer, String?) -> Unit,
) {
    val colors = Palette.colors
    val builtinLabel = memoryBuiltinDisplayName()
    val overrideCount = providers.layerOverrides?.activeCount ?: 0
    val defaultPlugin = backends.firstOrNull { it.id == providers.defaultBackend }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onToggle)
                .padding(vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Per-layer provider"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    if (overrideCount > 0) {
                        YuyuTag(text = YuyuStrings.tf("%lld overridden", overrideCount.toLong()))
                    }
                }
                Text(
                    text = YuyuStrings.t("Route Global, Project, or Bot memory to a specific provider"),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            YuyuIconView(
                icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                size = 15.dp,
                tint = colors.ink3,
            )
        }

        if (expanded) {
            MemoryLayer.CANONICAL.forEachIndexed { idx, layer ->
                if (idx > 0) HostCardDivider(startIndent = 0.dp)
                val overrideId = providers.layerOverrides?.get(layer)
                val layerStatus = overview.layerStatus(layer)
                val inheritedSupported = providers.defaultBackend == BUILTIN_MEMORY_BACKEND_ID ||
                    (defaultPlugin != null && defaultPlugin.supports(layer))
                val inheritedName = if (inheritedSupported) {
                    memoryBackendDisplayName(providers.defaultBackend, backends, builtinLabel)
                } else {
                    builtinLabel
                }
                val compatible = backends.filter { it.supports(layer) }
                val options = buildList {
                    add(
                        MemoryDropdownOption(
                            id = MEMORY_INHERIT_OPTION,
                            label = YuyuStrings.tf("Follow default (%@)", inheritedName),
                        ),
                    )
                    add(
                        MemoryDropdownOption(
                            id = BUILTIN_MEMORY_BACKEND_ID,
                            label = builtinLabel,
                            dividerBefore = true,
                        ),
                    )
                    compatible.forEach { backend ->
                        add(
                            MemoryDropdownOption(
                                id = backend.id,
                                label = memoryBackendOptionLabel(backend),
                                subtitle = backend.description?.takeIf { it.isNotBlank() },
                                state = backend.state,
                            ),
                        )
                    }
                    if (!overrideId.isNullOrBlank() && none { it.id == overrideId }) {
                        val installed = backends.firstOrNull { it.id == overrideId }
                        val state = if (installed != null) layerStatus.state else "missing"
                        val note = memoryBackendStateAnnotation(state)
                        val name = memoryBackendDisplayName(overrideId, backends, builtinLabel)
                        add(
                            MemoryDropdownOption(
                                id = overrideId,
                                label = if (note != null) "$name ($note)" else name,
                                state = state,
                            ),
                        )
                    }
                }
                val currentValue = overrideId ?: MEMORY_INHERIT_OPTION
                val selectedOption = options.firstOrNull { it.id == currentValue } ?: options.first()
                val overriddenToPlugin = !overrideId.isNullOrBlank() && overrideId != BUILTIN_MEMORY_BACKEND_ID
                val layerIcon = when (layer) {
                    MemoryLayer.GLOBAL -> YuyuIcon.User
                    MemoryLayer.PROJECT -> YuyuIcon.Folder
                    MemoryLayer.BOT -> YuyuIcon.Bot
                }

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(icon = layerIcon, size = 15.dp, tint = colors.ink2)
                        Text(
                            text = memoryLayerShortLabel(layer),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        MemoryProviderPickerButton(
                            selected = selectedOption,
                            options = options,
                            enabled = !busy,
                            onSelect = { picked ->
                                onSelectLayerOverride(layer, if (picked == MEMORY_INHERIT_OPTION) null else picked)
                            },
                            modifier = Modifier.weight(1.7f),
                        )
                    }
                    if (overriddenToPlugin) {
                        Text(
                            text = YuyuStrings.t("External provider entries are not included in Kettu Cloud Sync."),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MemoryProviderPickerButton(
    selected: MemoryDropdownOption,
    options: List<MemoryDropdownOption>,
    enabled: Boolean,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    var expanded by remember { mutableStateOf(false) }

    Box(modifier = modifier) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .clickable(enabled = enabled) { expanded = true },
            shape = RoundedCornerShape(10.dp),
            color = colors.subtle,
            border = BorderStroke(0.5.dp, colors.line),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                selected.state?.let { st ->
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(memoryBackendStatusColor(st)),
                    )
                }
                Text(
                    text = selected.label,
                    style = YuyuType.facts,
                    color = if (enabled) colors.ink else colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
            }
        }

        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = colors.raised,
        ) {
            options.forEach { option ->
                if (option.dividerBefore) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                }
                DropdownMenuItem(
                    text = {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                option.state?.let { st ->
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(memoryBackendStatusColor(st)),
                                    )
                                }
                                Text(
                                    text = option.label,
                                    style = YuyuType.facts.copy(
                                        fontWeight = if (option.id == selected.id) FontWeight.SemiBold else FontWeight.Normal,
                                    ),
                                    color = if (option.id == selected.id) colors.control else colors.ink,
                                )
                            }
                            if (!option.subtitle.isNullOrBlank()) {
                                Text(
                                    text = option.subtitle,
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    },
                    trailingIcon = if (option.id == selected.id) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        expanded = false
                        if (option.id != selected.id) onSelect(option.id)
                    },
                )
            }
        }
    }
}

@Composable
private fun MemorySearchBar(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    showSemanticBadge: Boolean,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(42.dp)
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.line, shape)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Search, size = 15.dp, tint = colors.faint)
        Box(modifier = Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(
                    text = placeholder,
                    style = YuyuType.facts,
                    color = colors.faint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = YuyuType.facts.copy(color = colors.ink),
                cursorBrush = SolidColor(colors.control),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (showSemanticBadge) {
            SemanticSearchBadge()
        }
        if (value.isNotEmpty()) {
            YuyuIconView(
                icon = YuyuIcon.XCircle,
                size = 15.dp,
                tint = colors.faint,
                modifier = Modifier.clickable { onValueChange("") },
            )
        }
    }
}

@Composable
private fun MemoryScopeChip(
    label: String,
    selected: Boolean,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) colors.primaryBg else colors.card)
            .border(0.5.dp, if (selected) colors.control else colors.line, RoundedCornerShape(999.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.buttonSmall,
            color = if (selected) colors.primaryInk else colors.ink2,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MemoryEditorSheet(
    host: HostModel,
    scope: MemoryScope,
    existing: MemoryEntry?,
    initialEditMode: Boolean = false,
    layerStatus: MemoryLayerBackendStatus = MemoryLayerBackendStatus.BUILTIN,
    globalLayerStatus: MemoryLayerBackendStatus = MemoryLayerBackendStatus.BUILTIN,
    providerName: String? = null,
    onOpenProvider: (() -> Unit)? = null,
    onDismiss: () -> Unit,
    onSaved: () -> Unit,
    onDeleted: () -> Unit,
    onMovedToGlobal: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val coroutines = rememberCoroutineScope()

    var loadedEntry by remember(existing?.id) { mutableStateOf(existing) }
    var loadingEntry by remember(existing?.id) { mutableStateOf(false) }
    var title by remember(existing?.id) { mutableStateOf(existing?.title.orEmpty()) }
    var description by remember(existing?.id) { mutableStateOf(existing?.description.orEmpty()) }
    var body by remember(existing?.id) { mutableStateOf(existing?.body.orEmpty()) }
    var userEdited by remember(existing?.id) { mutableStateOf(false) }

    // Fetch full entry via memory.get when viewing an existing entry (silently falls back on older hosts)
    LaunchedEffect(host.id, scope, existing?.id) {
        val target = existing ?: return@LaunchedEffect
        if (layerStatus.isBuiltin && target.body.isNotBlank()) return@LaunchedEffect
        loadingEntry = true
        runCatching { host.client.memoryEntry(scope, target.id) }
            .onSuccess { fresh ->
                if (fresh != null) {
                    loadedEntry = fresh
                    if (!userEdited) {
                        title = fresh.title
                        description = fresh.description
                        body = fresh.body
                    }
                }
            }
        loadingEntry = false
    }

    val activeEntry = loadedEntry ?: existing
    val canEdit = if (activeEntry == null) {
        layerStatus.canWrite
    } else {
        layerStatus.canUpdate && !activeEntry.isReadOnly
    }
    val canDelete = activeEntry != null && layerStatus.canDelete && !activeEntry.isReadOnly
    val canMoveToGlobal = activeEntry != null &&
        scope is MemoryScope.Project &&
        canDelete &&
        globalLayerStatus.canWrite
    val entryReadOnly = activeEntry != null && (activeEntry.isReadOnly || (!layerStatus.canUpdate && !layerStatus.canDelete))
    val validExternalUrl = activeEntry?.externalUrl?.takeIf { isValidExternalMemoryUrl(it) }

    var previewMode by remember(existing?.id, initialEditMode, canEdit) {
        mutableStateOf(
            when {
                activeEntry == null -> false
                !canEdit -> true
                else -> !initialEditMode
            },
        )
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }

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
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = if (activeEntry == null) YuyuStrings.t("New memory") else YuyuStrings.t("Memory"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                if (activeEntry != null && canEdit) {
                    YuyuSegmentedControl(
                        options = listOf(true to YuyuStrings.t("Read (preview)"), false to YuyuStrings.t("Edit")),
                        selected = previewMode,
                        onSelect = { previewMode = it },
                        modifier = Modifier.width(150.dp),
                    )
                }
            }

            if (activeEntry != null && (providerName != null || entryReadOnly)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (providerName != null) {
                        Surface(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .then(
                                    if (onOpenProvider != null) Modifier.clickable(onClick = onOpenProvider)
                                    else Modifier,
                                ),
                            shape = RoundedCornerShape(999.dp),
                            color = colors.subtle,
                            border = BorderStroke(0.5.dp, colors.line),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .background(memoryBackendStatusColor(layerStatus.state)),
                                )
                                Text(
                                    text = providerName,
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink2,
                                )
                                if (onOpenProvider != null) {
                                    YuyuIconView(icon = YuyuIcon.OpenLink, size = 11.dp, tint = colors.ink3)
                                }
                            }
                        }
                    }
                    if (entryReadOnly) {
                        YuyuTag(
                            text = YuyuStrings.t("Read-only"),
                            color = colors.ink3,
                            background = colors.subtle,
                        )
                    }
                }
            }

            if (loadingEntry && activeEntry != null && activeEntry.body.isBlank()) {
                HostLoadingCard(YuyuStrings.t("Loading memory…"))
            } else if (previewMode && activeEntry != null) {
                Text(text = activeEntry.title, style = YuyuType.rowTitle, color = colors.ink)
                if (activeEntry.description.isNotBlank()) {
                    Text(text = activeEntry.description, style = YuyuType.facts, color = colors.ink3)
                }
                HostCardDivider(startIndent = 0.dp)
                YuyuMarkdown(markdown = activeEntry.body.ifBlank { "_Empty_" }, modifier = Modifier.fillMaxWidth())
            } else if (canEdit) {
                HostTextField(
                    value = title,
                    onValueChange = {
                        if (it.length <= MemoryDraft.TITLE_CHARS) {
                            userEdited = true
                            title = it
                        }
                    },
                    placeholder = YuyuStrings.t("Title (max 80 chars)"),
                )
                HostTextField(
                    value = description,
                    onValueChange = {
                        if (it.length <= MemoryDraft.DESCRIPTION_CHARS) {
                            userEdited = true
                            description = it
                        }
                    },
                    placeholder = YuyuStrings.t("One-line index description"),
                )
                HostTextField(
                    value = body,
                    onValueChange = {
                        if (it.length <= MemoryDraft.BODY_CHARS) {
                            userEdited = true
                            body = it
                        }
                    },
                    placeholder = YuyuStrings.t("Markdown details…"),
                    singleLine = false,
                    minLines = 5,
                    maxLines = 12,
                )
            }

            if (!error.isNullOrBlank()) {
                HostBanner(text = error!!, tone = "danger")
            }

            if (validExternalUrl != null) {
                YuyuButton(
                    text = YuyuStrings.t("Open externally"),
                    icon = YuyuIcon.OpenLink,
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { openExternalMemoryUrl(context, validExternalUrl) },
                )
            }

            if (!previewMode && canEdit) {
                YuyuButton(
                    text = if (busy) YuyuStrings.t("Saving…") else YuyuStrings.t("Save memory"),
                    enabled = !busy && title.trim().isNotEmpty() && body.trim().isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        busy = true
                        error = null
                        coroutines.launch {
                            runCatching {
                                host.client.saveMemory(
                                    scope = scope,
                                    id = activeEntry?.id,
                                    draft = MemoryDraft(
                                        title = title.trim(),
                                        description = description.trim(),
                                        body = body.trim(),
                                    ),
                                )
                            }.onSuccess { onSaved() }
                                .onFailure { error = memoryErrorText(it) }
                            busy = false
                        }
                    },
                )
            }

            if (activeEntry != null && (canMoveToGlobal || canDelete)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (canMoveToGlobal && scope is MemoryScope.Project) {
                        YuyuButton(
                            text = YuyuStrings.t("Move to Global"),
                            style = YuyuButtonStyle.Subtle,
                            modifier = Modifier.weight(1f),
                            enabled = !busy,
                            onClick = {
                                busy = true
                                coroutines.launch {
                                    runCatching { host.client.moveMemoryToGlobal(scope.path, activeEntry.id) }
                                        .onSuccess { onMovedToGlobal() }
                                        .onFailure { error = memoryErrorText(it) }
                                    busy = false
                                }
                            },
                        )
                    }
                    if (canDelete) {
                        YuyuButton(
                            text = YuyuStrings.t("Delete"),
                            icon = YuyuIcon.Trash,
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.weight(1f),
                            enabled = !busy,
                            onClick = { confirmDelete = true },
                        )
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
        }
    }

    if (confirmDelete && activeEntry != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete this memory?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(activeEntry.title, style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        busy = true
                        coroutines.launch {
                            runCatching { host.client.removeMemory(scope, activeEntry.id) }
                                .onSuccess { onDeleted() }
                                .onFailure { error = memoryErrorText(it) }
                            busy = false
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MemoryImportSheet(
    host: HostModel,
    overview: MemoryOverview?,
    onDismiss: () -> Unit,
    onImported: (Int) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var scan by remember { mutableStateOf<MemoryImportScan?>(null) }
    var loading by remember { mutableStateOf(true) }
    var importing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val selectedSources = remember { mutableStateListOf<String>() }
    val globalKeys = remember { mutableStateListOf<String>() }

    val builtinLabel = memoryBuiltinDisplayName()
    val backends = overview?.availableBackends
    val projectStatus = overview?.layerStatus(MemoryLayer.PROJECT) ?: MemoryLayerBackendStatus.BUILTIN
    val globalStatus = overview?.layerStatus(MemoryLayer.GLOBAL) ?: MemoryLayerBackendStatus.BUILTIN
    val projectProviderName = memoryBackendDisplayName(projectStatus.backendId, backends, builtinLabel)
    val globalProviderName = memoryBackendDisplayName(globalStatus.backendId, backends, builtinLabel)
    val projectWritable = projectStatus.canWrite
    val globalWritable = globalStatus.canWrite

    fun targetIssueNote(status: MemoryLayerBackendStatus, providerName: String): String? = when {
        !status.isReady -> YuyuStrings.tf(
            "%@ is unavailable (%@).",
            providerName,
            memoryBackendStateAnnotation(status.state) ?: YuyuStrings.t("Error"),
        )
        !status.canWrite -> YuyuStrings.tf("%@ is read-only.", providerName)
        else -> null
    }

    val projectIssue = targetIssueNote(projectStatus, projectProviderName)
    val globalIssue = targetIssueNote(globalStatus, globalProviderName)

    LaunchedEffect(host.id, globalWritable) {
        loading = true
        runCatching {
            val res = host.client.memoryImportScan()
            scan = res
            selectedSources.clear()
            selectedSources.addAll(res.sources.map { it.id })
            globalKeys.clear()
            if (globalWritable) {
                globalKeys.addAll(res.sources.flatMap { it.entries }.filter { it.aboutUser }.map { it.key })
            }
        }.onFailure { error = memoryErrorText(it) }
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
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(text = YuyuStrings.t("Scan & Import memories"), style = YuyuType.navTitle, color = colors.ink)
            if (!error.isNullOrBlank()) HostBanner(text = error!!, tone = "danger")

            if (loading) {
                HostLoadingCard(YuyuStrings.t("Scanning other agent tools…"))
            } else {
                val sources = scan?.sources.orEmpty()
                if (sources.isEmpty()) {
                    Text(
                        text = YuyuStrings.t("No external memories found to import."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                } else {
                    val chosenSources = sources.filter { it.id in selectedSources }
                    val aboutUserEntries = chosenSources.flatMap { it.entries }.filter { it.aboutUser }
                    val activeGlobalKeys = aboutUserEntries.filter { globalWritable && it.key in globalKeys }.map { it.key }
                    val totalEntries = chosenSources.sumOf { it.entries.size }
                    val projectEntryCount = (totalEntries - activeGlobalKeys.size).coerceAtLeast(0)
                    val blockedByTarget = (projectEntryCount > 0 && !projectWritable) ||
                        (activeGlobalKeys.isNotEmpty() && !globalWritable)

                    // Target provider disclosure card
                    YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                        Text(
                            text = YuyuStrings.t("Target providers"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink2,
                        )
                        Spacer(Modifier.height(6.dp))
                        MemoryImportTargetRow(
                            layerLabel = YuyuStrings.t("Project"),
                            providerName = projectProviderName,
                            state = projectStatus.state,
                            issueNote = projectIssue,
                        )
                        if (aboutUserEntries.isNotEmpty() || globalIssue != null) {
                            Spacer(Modifier.height(8.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(8.dp))
                            MemoryImportTargetRow(
                                layerLabel = YuyuStrings.t("Global"),
                                providerName = globalProviderName,
                                state = globalStatus.state,
                                issueNote = globalIssue,
                            )
                        }
                    }

                    sources.forEach { src ->
                        val picked = src.id in selectedSources
                        val onToggleSource: (Boolean) -> Unit = { on ->
                            if (on && src.id !in selectedSources) selectedSources.add(src.id)
                            else if (!on) selectedSources.remove(src.id)
                        }
                        YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .kettuSwitchRow(checked = picked, onCheckedChange = onToggleSource),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${src.displayAgentName} · ${src.displayProjectName}",
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.tf("%lld memories", src.entries.size),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                YuyuSwitch(
                                    checked = picked,
                                    onCheckedChange = onToggleSource,
                                    decorative = true,
                                )
                            }
                        }
                    }

                    if (aboutUserEntries.isNotEmpty()) {
                        YuyuCard(modifier = Modifier.fillMaxWidth(), backgroundColor = colors.subtle) {
                            Text(
                                text = YuyuStrings.t("Save to Global memory"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                            )
                            Spacer(Modifier.height(6.dp))
                            aboutUserEntries.forEachIndexed { idx, entry ->
                                if (idx > 0) {
                                    Spacer(Modifier.height(6.dp))
                                    HostCardDivider(startIndent = 0.dp)
                                    Spacer(Modifier.height(6.dp))
                                }
                                val toGlobal = globalWritable && entry.key in globalKeys
                                val onToggleGlobal: (Boolean) -> Unit = { on ->
                                    if (on && entry.key !in globalKeys) globalKeys.add(entry.key)
                                    else if (!on) globalKeys.remove(entry.key)
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .kettuSwitchRow(
                                            checked = toGlobal,
                                            enabled = !importing && globalWritable,
                                            onCheckedChange = onToggleGlobal,
                                        ),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = entry.title,
                                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                            color = if (globalWritable) colors.ink else colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (entry.description.isNotBlank()) {
                                            Text(
                                                text = entry.description,
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    YuyuSwitch(
                                        checked = toGlobal,
                                        enabled = !importing && globalWritable,
                                        onCheckedChange = onToggleGlobal,
                                        decorative = true,
                                    )
                                }
                            }
                        }
                    }

                    if (blockedByTarget) {
                        HostBanner(
                            text = YuyuStrings.t("One or more target memory providers are read-only or unavailable. Configure or switch them before importing."),
                            tone = "warn",
                        )
                    }

                    YuyuButton(
                        text = if (importing) YuyuStrings.t("Importing…") else YuyuStrings.t("Import selected"),
                        enabled = !importing && selectedSources.isNotEmpty() && !blockedByTarget,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            importing = true
                            error = null
                            scope.launch {
                                runCatching {
                                    host.client.importMemory(chosenSources, activeGlobalKeys)
                                }.onSuccess { res ->
                                    onImported(res.imported)
                                }.onFailure { error = memoryErrorText(it) }
                                importing = false
                            }
                        },
                    )
                }
            }
            Spacer(Modifier.height(10.dp))
        }
    }
}

@Composable
private fun MemoryImportTargetRow(
    layerLabel: String,
    providerName: String,
    state: String,
    issueNote: String?,
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = layerLabel,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(memoryBackendStatusColor(state)),
                )
                Text(
                    text = providerName,
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
        }
        if (!issueNote.isNullOrBlank()) {
            Text(
                text = issueNote,
                style = YuyuType.tag,
                color = colors.warning,
            )
        }
    }
}

private fun memoryErrorText(error: Throwable): String = when (MemoryRefusal.fromError(error)) {
    MemoryRefusal.SECRET -> YuyuStrings.t("Secrets or tokens cannot be saved in memory.")
    MemoryRefusal.FULL -> YuyuStrings.t("Memory is full. Remove older entries first.")
    MemoryRefusal.CHANGED -> YuyuStrings.t("This memory changed elsewhere. Reload and try again.")
    MemoryRefusal.OFF -> YuyuStrings.t("Host memory is turned off.")
    MemoryRefusal.NOT_FOUND, MemoryRefusal.GONE -> YuyuStrings.t("This memory no longer exists.")
    MemoryRefusal.CONFLICT -> YuyuStrings.t("A memory with this title already exists.")
    MemoryRefusal.INVALID -> YuyuStrings.t("Please check the title and body.")
    MemoryRefusal.READ_ONLY -> YuyuStrings.t("This memory is read-only and cannot be changed.")
    null -> error.message ?: YuyuStrings.t("Memory operation failed")
}

// ============================================================================
// 1.6 Sharing 管理页（已分享 Artifact 链接管理、权限/访问码、Cloudflare 绑定）
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostSharingPage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current

    var status by remember { mutableStateOf<SharingStatus?>(null) }
    var artifactMap by remember { mutableStateOf<Map<String, ArtifactSummary>>(emptyMap()) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var cfToken by remember { mutableStateOf("") }
    val mayPublish by app.state.collectSliceAsState { it.instancePolicy.allowPublicSharing }
    var cfChoices by remember { mutableStateOf<List<CloudflareAccountChoice>>(emptyList()) }
    var confirmUnpublish by remember { mutableStateOf<PublishedArtifact?>(null) }
    var confirmPublic by remember { mutableStateOf<PublishedArtifact?>(null) }
    var confirmRemoveCf by remember { mutableStateOf(false) }
    var confirmUrl by remember { mutableStateOf<String?>(null) }
    var editingCodeItem by remember { mutableStateOf<PublishedArtifact?>(null) }
    var editingCodeDraft by remember { mutableStateOf("") }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            if (YuyuBrand.CLOUD_SHARING) host.refreshCloudEnabled()
            status = host.client.refreshSharing()
            artifactMap = runCatching { host.client.artifacts().associateBy { it.id } }.getOrDefault(emptyMap())
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load sharing status") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            when (val ev = HostAdminEvent.fromJson(obj)) {
                is HostAdminEvent.SharingChanged -> status = ev.status
                else -> Unit
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Sharing"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading,
                    onClick = { scope.launch { reload() } },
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
            if (!mayPublish) {
                item {
                    HostBanner(
                        text = YuyuInstanceStrings.t("Your company doesn’t allow publishing pages online."),
                        icon = YuyuIcon.ShieldCheck,
                        tone = "neutral",
                    )
                }
            }

            if (loading && status == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading sharing status…")) }
            } else {
                val st = status
                val cloudEnabled = YuyuBrand.CLOUD_SHARING && hostUi.cloudEnabled
                val closed = st?.kettu?.offered == false
                // Kettu Cloud sharing section (hidden when host cloud.enabled is false or the service takes no pages)
                if (cloudEnabled && st?.kettu?.canShare == true) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Kettu Cloud sharing"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            val acct = st?.kettu?.account
                            if (acct == null) {
                                Text(
                                    text = YuyuStrings.t("Sign in to your Kettu account on this computer to publish shareable artifact links."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            } else {
                                Text(text = acct.email, style = YuyuType.rowTitle, color = colors.ink)
                                st.kettu.storage?.let { storage ->
                                    Spacer(Modifier.height(6.dp))
                                    val ratio = if (storage.limit > 0) (storage.used / storage.limit).toFloat().coerceIn(0f, 1f) else 0f
                                    Text(
                                        text = "${formatByteSize(storage.used)} / ${formatByteSize(storage.limit)}",
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(6.dp)
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(colors.line),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth(ratio)
                                                .height(6.dp)
                                                .clip(RoundedCornerShape(999.dp))
                                                .background(if (ratio > 0.9f) colors.dangerStrong else colors.control),
                                        )
                                    }
                                }
                                st.auto?.let { auto ->
                                    Spacer(Modifier.height(10.dp))
                                    HostCardDivider(startIndent = 0.dp)
                                    Spacer(Modifier.height(10.dp))
                                    HostSwitchRow(
                                        title = YuyuStrings.t("Auto-publish new versions"),
                                        subtitle = YuyuStrings.t("Automatically update shared links when artifacts change"),
                                        checked = auto.enabled,
                                        enabled = !busy,
                                        onCheckedChange = { on ->
                                            busy = true
                                            scope.launch {
                                                runCatching { status = host.client.setAutoPublish(on) }
                                                    .onFailure { error = sharingFailureText(it) }
                                                busy = false
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                // 已分享的 Artifact 列表
                item {
                    val published = st?.visiblePages().orEmpty()
                    YuyuSectionHeader(title = YuyuStrings.t("Shared links"), count = published.size)
                    Spacer(Modifier.height(4.dp))
                    if (published.isEmpty()) {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = YuyuStrings.t("No shared artifacts yet."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            published.forEach { item ->
                                val title = artifactMap[item.id]?.title ?: item.id
                                val isKettuLockedByCloud = item.target == SharingTarget.KETTU && !cloudEnabled
                                val isClosed = item.target == SharingTarget.KETTU && cloudEnabled && closed
                                val itemChangeable = !item.otherAccount && !isKettuLockedByCloud && !isClosed &&
                                    if (item.target == SharingTarget.KETTU) st?.kettu?.account != null else st?.cloudflare != null
                                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = title,
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = "${item.shortUrl} · v${item.version}",
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        YuyuTag(
                                            text = item.openTo?.let { localizedShareAccess(it) } ?: YuyuStrings.t("Taken down"),
                                            color = if (item.takenDown) colors.dangerStrong else colors.info,
                                            background = if (item.takenDown) colors.dangerTint else colors.infoTint,
                                        )
                                    }

                                    if (item.takenDown || isClosed) {
                                        Spacer(Modifier.height(6.dp))
                                        Text(
                                            text = YuyuStrings.t(if (item.takenDown) TAKEN_DOWN_NOTE else SHARING_CLOSED_NOTE),
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }

                                    if (isKettuLockedByCloud) {
                                        Spacer(Modifier.height(6.dp))
                                        Text(
                                            text = YuyuStrings.tf(
                                                "Kettu cloud is off on %@, so pages on Kettu cannot be changed here.",
                                                hostUi.name,
                                            ),
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }

                                    if (itemChangeable && !item.takenDown && item.target == SharingTarget.KETTU) {
                                        Spacer(Modifier.height(10.dp))
                                        YuyuSegmentedControl(
                                            options = listOf(
                                                ShareAccess.PUBLIC to YuyuStrings.t("Public"),
                                                ShareAccess.CODE to YuyuStrings.t("Code"),
                                                ShareAccess.PRIVATE to YuyuStrings.t("Private"),
                                            ),
                                            selected = item.access,
                                            onSelect = { access ->
                                                if (access == ShareAccess.PUBLIC && item.access != access) {
                                                    confirmPublic = item
                                                } else {
                                                    scope.launch {
                                                        runCatching { status = host.client.setShareAccess(item.id, access) }
                                                            .onFailure { error = sharingFailureText(it) }
                                                    }
                                                }
                                            },
                                            modifier = Modifier.fillMaxWidth(),
                                        )
                                    }

                                    if (item.openTo == ShareAccess.CODE && !item.code.isNullOrBlank()) {
                                        Spacer(Modifier.height(8.dp))
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(colors.subtle)
                                                .padding(horizontal = 10.dp, vertical = 6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(
                                                text = YuyuStrings.tf("Passcode: %@", item.code!!),
                                                style = YuyuType.code,
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            if (itemChangeable) {
                                                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                    if (YuyuBrand.CUSTOM_SHARE_CODES) {
                                                        YuyuButton(
                                                            text = YuyuStrings.t("Edit"),
                                                            style = YuyuButtonStyle.Ghost,
                                                            compact = true,
                                                            onClick = {
                                                                editingCodeItem = item
                                                                editingCodeDraft = item.code.orEmpty()
                                                            },
                                                        )
                                                    }
                                                    YuyuButton(
                                                        text = YuyuStrings.t("New code"),
                                                        style = YuyuButtonStyle.Ghost,
                                                        compact = true,
                                                        onClick = {
                                                            scope.launch {
                                                                runCatching { status = host.client.newShareCode(item.id) }
                                                                    .onFailure { error = sharingFailureText(it) }
                                                            }
                                                        },
                                                    )
                                                }
                                            }
                                        }
                                    }

                                    Spacer(Modifier.height(10.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        if (!item.takenDown) YuyuButton(
                                            text = YuyuStrings.t("Copy"),
                                            icon = YuyuIcon.Copy,
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = {
                                                clipboard.setText(AnnotatedString(item.url))
                                                app.showToast(YuyuStrings.t("Link copied"))
                                            },
                                        )
                                        if (!item.takenDown) YuyuButton(
                                            text = YuyuStrings.t("Open"),
                                            icon = YuyuIcon.External,
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = {
                                                scope.launch {
                                                    val url = if (item.target == SharingTarget.KETTU && itemChangeable) {
                                                        runCatching { host.client.openSharedLink(item.id) }.getOrDefault(item.url)
                                                    } else {
                                                        item.url
                                                    }
                                                    confirmUrl = url
                                                }
                                            },
                                        )
                                        Spacer(Modifier.weight(1f))
                                        YuyuButton(
                                            text = YuyuStrings.t("Unpublish"),
                                            style = YuyuButtonStyle.Danger,
                                            compact = true,
                                            enabled = itemChangeable && host.isOnline,
                                            onClick = { confirmUnpublish = item },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Cloudflare 自行托管发布配置
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Cloudflare Workers"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val cf = st?.cloudflare
                        if (cf != null) {
                            Text(text = "${cf.subdomain}.workers.dev", style = YuyuType.rowTitle, color = colors.ink)
                            Text(
                                text = YuyuStrings.tf("Account ID: %@", cf.accountId),
                                style = YuyuType.code,
                                color = colors.ink3,
                            )
                            Spacer(Modifier.height(10.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Disconnect Cloudflare"),
                                style = YuyuButtonStyle.Danger,
                                compact = true,
                                onClick = { confirmRemoveCf = true },
                            )
                        } else {
                            Text(
                                text = YuyuStrings.t("Optionally connect your own Cloudflare API token to publish artifacts to your workers.dev domain."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                            Spacer(Modifier.height(8.dp))
                            HostTextField(
                                value = cfToken,
                                onValueChange = { cfToken = it },
                                placeholder = YuyuStrings.t("Cloudflare API token"),
                                mono = true,
                                secret = true,
                            )
                            Spacer(Modifier.height(8.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Connect Cloudflare"),
                                enabled = !busy && isCloudflareToken(cfToken.trim()),
                                onClick = {
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatching { host.client.connectCloudflare(cfToken.trim()) }
                                            .onSuccess { res ->
                                                when (res) {
                                                    is CloudflareConnection.Connected -> {
                                                        status = res.status
                                                        cfToken = ""
                                                        app.showToast(YuyuStrings.t("Cloudflare connected"))
                                                    }
                                                    is CloudflareConnection.Choose -> cfChoices = res.accounts
                                                }
                                            }
                                            .onFailure { error = sharingFailureText(it) }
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

    if (cfChoices.isNotEmpty()) {
        ModalBottomSheet(
            onDismissRequest = { cfChoices = emptyList() },
            containerColor = colors.desk,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(text = YuyuStrings.t("Choose Cloudflare account"), style = YuyuType.navTitle, color = colors.ink)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    cfChoices.forEach { acc ->
                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    cfChoices = emptyList()
                                    busy = true
                                    scope.launch {
                                        runCatching { host.client.connectCloudflare(cfToken.trim(), acc.id) }
                                            .onSuccess { res ->
                                                if (res is CloudflareConnection.Connected) {
                                                    status = res.status
                                                    cfToken = ""
                                                    app.showToast(YuyuStrings.t("Cloudflare connected"))
                                                }
                                            }
                                            .onFailure { error = sharingFailureText(it) }
                                        busy = false
                                    }
                                },
                        ) {
                            Text(text = acc.name, style = YuyuType.rowTitle, color = colors.ink)
                            acc.subdomain?.let { Text(text = "$it.workers.dev", style = YuyuType.facts, color = colors.ink3) }
                        }
                    }
                }
            }
        }
    }

    confirmPublic?.let { item ->
        MakePublicDialog(
            onConfirm = {
                confirmPublic = null
                scope.launch {
                    runCatching { status = host.client.setShareAccess(item.id, ShareAccess.PUBLIC) }
                        .onFailure { error = sharingFailureText(it) }
                }
            },
            onDismiss = { confirmPublic = null },
        )
    }

    editingCodeItem?.let { item ->
        val parsed = ShareAccessCode.parse(editingCodeDraft)
        val dirty = ShareAccessCode.normalize(editingCodeDraft) != item.code.orEmpty()
        val invalid = editingCodeDraft.isNotEmpty() && parsed == null
        AlertDialog(
            onDismissRequest = { editingCodeItem = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Edit access code"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    HostTextField(
                        value = editingCodeDraft,
                        onValueChange = { next ->
                            if (next.length <= ShareAccessCode.MAX_LENGTH) editingCodeDraft = next
                        },
                        placeholder = YuyuStrings.t("4–16 letters or numbers"),
                        mono = true,
                    )
                    Text(
                        text = if (invalid) {
                            YuyuStrings.t("Use 4–16 letters (A–Z) and numbers (0–9).")
                        } else {
                            YuyuStrings.t("4–16 letters or numbers, case-insensitive.")
                        },
                        style = YuyuType.facts,
                        color = if (invalid) colors.dangerStrong else colors.ink3,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Random"),
                        style = YuyuButtonStyle.Ghost,
                        compact = true,
                        onClick = { editingCodeDraft = ShareAccessCode.random() },
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = parsed != null && dirty,
                    onClick = {
                        val valid = parsed ?: return@TextButton
                        editingCodeItem = null
                        scope.launch {
                            runCatching { status = host.client.setShareCode(item.id, valid) }
                                .onFailure { error = sharingFailureText(it) }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Save"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { editingCodeItem = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    confirmUnpublish?.let { item ->
        AlertDialog(
            onDismissRequest = { confirmUnpublish = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Unpublish link?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(item.shortUrl, style = YuyuType.code, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmUnpublish = null
                        scope.launch {
                            runCatching { status = host.client.unpublish(item.id, item.target) }
                                .onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Unpublish"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmUnpublish = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (confirmRemoveCf) {
        AlertDialog(
            onDismissRequest = { confirmRemoveCf = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Disconnect Cloudflare?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("Your Cloudflare API token will be removed from this computer."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemoveCf = false
                        scope.launch {
                            runCatching { status = host.client.removeCloudflare() }
                                .onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Disconnect"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemoveCf = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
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
// 1.7 Report Problem 管理页（诊断日志打包、文件清单预览、本地分享与提交）
// ============================================================================

@Composable
private fun HostReportProblemPage(
    app: AppModel,
    host: HostModel,
    recordedSpan: RecordedSpan? = null,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val appState by app.state.collectAsState()
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    val saveOnly = appState.localMode || !hostUi.cloudEnabled
    val hostOnline = hostUi.effectiveLinkVisual() == HostLinkVisual.Online

    var description by remember(host.id) { mutableStateOf("") }
    var range by remember(host.id, recordedSpan) {
        mutableStateOf<ReportRange>(
            recordedSpan?.let { ReportRange.Span(it.from, it.to) } ?: ReportRange.TODAY,
        )
    }
    var includeTitles by remember(host.id) { mutableStateOf(false) }
    var includeMessages by remember(host.id) { mutableStateOf(false) }
    var includeVerbose by remember(host.id, recordedSpan) { mutableStateOf(recordedSpan != null) }
    var includeDumps by remember(host.id) { mutableStateOf(false) }

    var drafting by remember(host.id) { mutableStateOf(false) }
    var draftNotice by remember(host.id) { mutableStateOf<String?>(null) }
    var draftNoticeTone by remember(host.id) { mutableStateOf(HostReportDraftNoticeTone.Info) }
    var draftJob by remember(host.id) { mutableStateOf<Job?>(null) }
    var draftRequestId by remember(host.id) { mutableLongStateOf(0L) }
    var building by remember(host.id) { mutableStateOf(false) }
    var submitting by remember(host.id) { mutableStateOf(false) }
    var built by remember(host.id) { mutableStateOf<DeviceReport?>(null) }
    var submitted by remember(host.id) { mutableStateOf<SubmittedReport?>(null) }
    var savedLocally by remember(host.id) { mutableStateOf(false) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var confirmUrl by remember(host.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(host.id, hostOnline) {
        if (hostOnline) {
            if (error == hostReportOfflineMessage(hostUi.name)) {
                error = null
            }
            host.refreshCloudEnabled()
        }
    }
    DisposableEffect(host.id) {
        onDispose { draftJob?.cancel() }
    }

    val saveZipLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        val pkg = built ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        runCatching {
            context.contentResolver.openOutputStream(uri)?.use { out ->
                out.write(pkg.zip)
            } ?: error(YuyuStrings.t("Could not open destination file"))
            savedLocally = true
            app.showToast(YuyuStrings.t("Saved locally"))
        }.onFailure {
            error = formatLocalReportActionError(it, YuyuStrings.t("Could not open destination file"))
        }
    }

    fun shareZipLocally(report: DeviceReport) {
        runCatching {
            val outDir = File(context.serverCacheDir, "reports").apply { mkdirs() }
            val outFile = File(outDir, "yuyu-report-${System.currentTimeMillis()}.zip")
            outFile.writeBytes(report.zip)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "application/zip"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(Intent.createChooser(intent, YuyuStrings.t("Share diagnostic report")))
        }.onFailure {
            error = formatLocalReportActionError(it, YuyuStrings.t("Something went wrong on this phone. Try again."))
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Report a problem"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!hostOnline) {
                item { HostBanner(text = hostReportOfflineMessage(hostUi.name), tone = "warn") }
            }
            val bannerError = visibleHostReportErrorBanner(
                error = error,
                hostOnline = hostOnline,
                hostName = hostUi.name,
            )
            if (bannerError != null) {
                item { HostBanner(text = bannerError, tone = "danger") }
            }

            // 提交成功回执卡
            submitted?.let { done ->
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.successEdge) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.CheckCircle, size = 24.dp, tint = colors.success)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = YuyuStrings.t("Report submitted"), style = YuyuType.rowTitle, color = colors.ink)
                                Text(text = done.id, style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold), color = colors.ink2)
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Copy ID"),
                                icon = YuyuIcon.Copy,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = {
                                    clipboard.setText(AnnotatedString(done.id))
                                    app.showToast(YuyuStrings.t("Report ID copied"))
                                },
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open GitHub Issue"),
                                icon = YuyuIcon.Github,
                                compact = true,
                                onClick = {
                                    val encoded = Uri.encode("Report ID: ${done.id}\nVersion: ${done.version}\nSystem: ${done.system}\n\n$description")
                                    confirmUrl = "${YuyuBrand.REPOSITORY_URL}/issues/new?body=$encoded"
                                },
                            )
                        }
                    }
                }
            }

            // 问题描述 + AI 起草
            item {
                YuyuSectionHeader(title = YuyuStrings.t("What happened?"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    HostTextField(
                        value = description,
                        onValueChange = {
                            description = it
                            built = null
                            if (draftNoticeTone == HostReportDraftNoticeTone.Warning) {
                                draftNotice = null
                            }
                        },
                        placeholder = YuyuStrings.t("Describe what went wrong and what you expected…"),
                        singleLine = false,
                        minLines = 4,
                        maxLines = 8,
                    )
                    Spacer(Modifier.height(10.dp))
                    YuyuButton(
                        text = if (drafting) YuyuStrings.t("Drafting…") else YuyuStrings.t("Draft with agent"),
                        icon = YuyuIcon.Sparkles,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !drafting,
                        loading = drafting,
                        onClick = {
                            if (drafting) return@YuyuButton
                            val requestId = ++draftRequestId
                            val onlineNow = hostOnline && host.isOnline
                            if (!onlineNow) {
                                val transition = applyHostReportDraftOutcome(
                                    currentDescription = description,
                                    outcome = HostReportDraftOutcome.HostOffline(
                                        hostReportOfflineMessage(hostUi.name),
                                    ),
                                )
                                draftNotice = transition.draftNotice
                                draftNoticeTone = transition.draftNoticeTone
                                error = transition.error
                                transition.toastMessage?.let(app::showToast)
                                return@YuyuButton
                            }
                            drafting = true
                            error = null
                            draftNotice = null
                            draftJob?.cancel()
                            draftJob = scope.launch {
                                try {
                                    val outcome = requestHostReportDraft(
                                        isHostOnline = hostOnline && host.isOnline,
                                        hostName = hostUi.name,
                                        origin = hostReportDraftOrigin(hasRecordedSpan = recordedSpan != null),
                                        language = hostReportDraftLanguage(),
                                    ) { origin, lang ->
                                        host.client.draftReport(origin, null, null, null, lang)
                                    }
                                    if (draftRequestId != requestId) return@launch
                                    val transition = applyHostReportDraftOutcome(
                                        currentDescription = description,
                                        outcome = outcome,
                                    )
                                    description = transition.description
                                    if (transition.invalidateBuilt) built = null
                                    draftNotice = transition.draftNotice
                                    draftNoticeTone = transition.draftNoticeTone
                                    error = transition.error
                                    transition.toastMessage?.let(app::showToast)
                                } finally {
                                    if (draftRequestId == requestId) {
                                        drafting = false
                                    }
                                }
                            }
                        },
                    )
                    val inlineHint = if (!hostOnline) {
                        hostReportOfflineMessage(hostUi.name)
                    } else {
                        draftNotice?.takeIf { it.isNotBlank() }
                    }
                    if (inlineHint != null) {
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = inlineHint,
                            style = YuyuType.tag,
                            color = if (!hostOnline || draftNoticeTone == HostReportDraftNoticeTone.Warning) {
                                colors.warning
                            } else {
                                colors.ink3
                            },
                        )
                    }
                }
            }

            // 日志时间范围与附加项
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Logs to include"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    val rangeOptions: List<Pair<ReportRange, String>> = buildList {
                        if (recordedSpan != null) {
                            add(ReportRange.Span(recordedSpan.from, recordedSpan.to) to YuyuStrings.t("The recording"))
                        }
                        add(ReportRange.HOUR to YuyuStrings.t("Last hour"))
                        add(ReportRange.TODAY to YuyuStrings.t("Today"))
                        add(ReportRange.TWO_DAYS to YuyuStrings.t("2 days"))
                    }
                    YuyuSegmentedControl(
                        options = rangeOptions,
                        selected = range,
                        onSelect = {
                            range = it
                            built = null
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val activeSpan = range as? ReportRange.Span
                    if (activeSpan != null) {
                        val timeLocale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
                        val timeFmt = remember(timeLocale) { DateFormat.getTimeInstance(DateFormat.SHORT, timeLocale) }
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = YuyuStrings.tf(
                                "Recorded %@ – %@",
                                timeFmt.format(Date(activeSpan.from.toLong())),
                                timeFmt.format(Date(activeSpan.to.toLong())),
                            ),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    HostSwitchRow(
                        title = YuyuStrings.t("Include session titles"),
                        checked = includeTitles,
                        onCheckedChange = { includeTitles = it; built = null },
                    )
                    Spacer(Modifier.height(8.dp))
                    HostSwitchRow(
                        title = YuyuStrings.t("Include recent messages"),
                        checked = includeMessages,
                        onCheckedChange = { includeMessages = it; built = null },
                    )
                    Spacer(Modifier.height(8.dp))
                    HostSwitchRow(
                        title = YuyuStrings.t("Verbose runtime logs"),
                        checked = includeVerbose,
                        onCheckedChange = { includeVerbose = it; built = null },
                    )
                    Spacer(Modifier.height(8.dp))
                    HostSwitchRow(
                        title = YuyuStrings.t("Crash & state dumps"),
                        checked = includeDumps,
                        onCheckedChange = { includeDumps = it; built = null },
                    )
                }
            }

            // 打包与预览
            item {
                YuyuButton(
                    text = if (building) YuyuStrings.t("Building diagnostic package…") else YuyuStrings.t("Build diagnostic package"),
                    icon = YuyuIcon.Package,
                    enabled = !building && description.trim().isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        if (!hostOnline || !host.isOnline) {
                            val msg = hostReportOfflineMessage(hostUi.name)
                            error = msg
                            app.showToast(msg)
                            return@YuyuButton
                        }
                        building = true
                        error = null
                        submitted = null
                        val extras = buildList {
                            if (includeTitles) add(ReportExtra.TITLES)
                            if (includeMessages) add(ReportExtra.MESSAGES)
                            if (includeVerbose) add(ReportExtra.VERBOSE)
                            if (includeDumps) add(ReportExtra.DUMPS)
                        }
                        scope.launch {
                            try {
                                built = host.client.buildReport(description.trim(), range, extras)
                            } catch (cancel: CancellationException) {
                                throw cancel
                            } catch (t: Throwable) {
                                error = formatProblemReportFailure(t, hostUi.name)
                            } finally {
                                building = false
                            }
                        }
                    },
                )
            }

            built?.let { pkg ->
                item {
                    YuyuSectionHeader(
                        title = YuyuStrings.tf("Package preview · %@", formatByteSize(pkg.size.toDouble())),
                        count = pkg.files.size,
                    )
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        pkg.files.forEachIndexed { idx, file ->
                            if (idx > 0) {
                                Spacer(Modifier.height(5.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(5.dp))
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = file.path,
                                    style = YuyuType.code,
                                    color = colors.ink2,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = formatByteSize(file.size.toDouble()),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                )
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = if (saveOnly) {
                                YuyuStrings.tf(
                                    "%@ in all. Kettu cloud is off, so the report is only saved or shared locally.",
                                    formatByteSize(pkg.size.toDouble()),
                                )
                            } else {
                                YuyuStrings.tf(
                                    "%@ in all. Sending uses %@'s Kettu account; sharing hands you the file.",
                                    formatByteSize(pkg.size.toDouble()),
                                    hostUi.name,
                                )
                            },
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                        if (savedLocally) {
                            Spacer(Modifier.height(8.dp))
                            HostBanner(
                                text = YuyuStrings.t("Saved locally. Attach the saved file to an issue if you want to share it."),
                                tone = "ok",
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuButton(
                                text = YuyuStrings.t("Share the file"),
                                icon = YuyuIcon.Share,
                                style = YuyuButtonStyle.Subtle,
                                modifier = Modifier.weight(1f),
                                onClick = { shareZipLocally(pkg) },
                            )
                            if (saveOnly) {
                                YuyuButton(
                                    text = YuyuStrings.t("Save locally"),
                                    icon = YuyuIcon.Save,
                                    modifier = Modifier.weight(1f),
                                    onClick = { saveZipLauncher.launch("yuyu-report.zip") },
                                )
                            } else {
                                YuyuButton(
                                    text = if (submitting) YuyuStrings.t("Submitting…") else YuyuStrings.t("Send to Kettu"),
                                    icon = YuyuIcon.Send,
                                    enabled = !submitting,
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        if (!hostOnline || !host.isOnline) {
                                            val msg = hostReportOfflineMessage(hostUi.name)
                                            error = msg
                                            app.showToast(msg)
                                            return@YuyuButton
                                        }
                                        submitting = true
                                        error = null
                                        scope.launch {
                                            try {
                                                submitted = host.client.submitReport(pkg.ref)
                                                app.showToast(YuyuStrings.t("Report submitted"))
                                            } catch (cancel: CancellationException) {
                                                throw cancel
                                            } catch (t: Throwable) {
                                                error = formatProblemReportFailure(t, hostUi.name)
                                            } finally {
                                                submitting = false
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
// 2. AgentDetailScreen：单个 Agent 完整配置页
// ============================================================================

@Composable
private fun CodexDeviceSignIn(
    app: AppModel,
    online: Boolean,
    enabled: Boolean,
    signingIn: Boolean,
    code: String?,
    failed: Boolean,
    onStart: () -> Unit,
    onCancel: () -> Unit,
) {
    val context = LocalContext.current
    val colors = Palette.colors
    val zh = YuyuStrings.isChinese()
    fun copy(text: String, sensitive: Boolean = false) {
        val copied = runCatching {
            val manager = requireNotNull(context.getSystemService(ClipboardManager::class.java))
            val clip = ClipData.newPlainText("Codex", text)
            if (sensitive) {
                clip.description.extras = PersistableBundle().apply {
                    putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                }
            }
            manager.setPrimaryClip(clip)
        }.isSuccess
        if (!copied) app.showToast(YuyuStrings.t("Copy failed"))
        else if (Build.VERSION.SDK_INT < 33) app.showToast(YuyuStrings.t("Copied"))
    }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (!online) {
            Text(YuyuStrings.t("The computer isn't connected. Try again once it's back."), style = YuyuType.facts, color = colors.ink3)
        } else if (failed) {
            Text(YuyuStrings.t("Couldn't sign in. Please try again."), style = YuyuType.facts, color = colors.dangerStrong)
        }
        if (!signingIn) {
            YuyuButton(
                text = if (zh) "用设备码登录 ChatGPT" else "Sign in to ChatGPT with a device code",
                modifier = Modifier.fillMaxWidth(),
                compact = true,
                maxLines = 2,
                enabled = enabled && online,
                onClick = onStart,
            )
        } else if (online) {
            if (code == null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    DotMatrix(size = 15.dp, color = colors.ink3, animated = true)
                    Text(if (zh) "正在获取设备码…" else "Getting a device code…", style = YuyuType.facts, color = colors.ink2)
                }
            } else {
                Text(
                    text = if (zh) "在验证页输入一次性代码，为这台电脑登录 Codex。请勿与他人分享代码。"
                        else "Enter this one-time code on the verification page to sign in to Codex on the computer. Never share it.",
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(code, style = YuyuType.code.copy(fontSize = 18.sp), color = colors.ink, modifier = Modifier.weight(1f))
                    YuyuButton(
                        text = YuyuStrings.t("Copy code"),
                        compact = true,
                        onClick = { copy(code, sensitive = true) },
                    )
                }
                Text(CODEX_DEVICE_URL, style = YuyuType.code, color = colors.ink2)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    YuyuButton(
                        text = YuyuStrings.t("Open"),
                        icon = YuyuIcon.External,
                        compact = true,
                        onClick = {
                            openExternalUrl(context, CODEX_DEVICE_URL) {
                                app.showToast(if (zh) "无法打开浏览器，请复制链接。" else "Couldn’t open the browser. Copy the link instead.")
                            }
                        },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Copy link"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = { copy(CODEX_DEVICE_URL) },
                    )
                }
            }
            YuyuButton(text = YuyuStrings.t("Cancel"), compact = true, style = YuyuButtonStyle.Subtle, onClick = onCancel)
        }
        Text(
            text = if (zh) "无痕窗口、其他浏览器或设备都可以使用。若提示未启用，请在 ChatGPT 的「设置 → 安全」中开启设备码授权，或联系工作区管理员。"
                else "Use a private window, another browser or another device. If prompted, enable device code authorization in ChatGPT under Settings → Security, or contact your workspace admin.",
            style = YuyuType.facts,
            color = colors.ink3,
        )
    }
}

private fun accountChangeError(failure: Throwable): String =
    if (failure is AccountConfirmationChanged) {
        YuyuStrings.t("The account list changed. Check the account and confirm again.")
    } else YuyuStrings.t("Could not save setting")

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AgentDetailScreen(
    app: AppModel,
    host: HostModel,
    agentId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val haptics = rememberYuyuHaptics()
    // 邮箱复制完成态与重置协程任务
    var emailCopied by remember(agentId) { mutableStateOf(false) }
    var emailCopyJob by remember(agentId) { mutableStateOf<Job?>(null) }

    var agent by remember(host.id, agentId) { mutableStateOf<AgentStatus?>(hostUi.agents.firstOrNull { it.id == agentId }) }
    var settings by remember(host.id, agentId) { mutableStateOf<HostSettings?>(null) }
    var compact by remember(host.id, agentId) { mutableStateOf<AutoCompactSettings?>(null) }
    var claude by remember(host.id, agentId) { mutableStateOf<ClaudeSettings?>(null) }
    var loading by remember(host.id, agentId) { mutableStateOf(host.isOnline) }
    var busy by remember(host.id, agentId) { mutableStateOf(false) }
    var error by remember(host.id, agentId) { mutableStateOf<String?>(null) }

    // 表单草稿
    var nameDraft by remember(host.id, agentId) {
        mutableStateOf(hostUi.agents.firstOrNull { it.id == agentId }?.name.orEmpty())
    }
    var binaryDraft by remember(host.id, agentId) { mutableStateOf("") }
    var apiKeyInput by remember(host.id, agentId) { mutableStateOf("") }
    var apiBaseUrlInput by remember(host.id, agentId) { mutableStateOf("") }
    var apiModelInput by remember(host.id, agentId) { mutableStateOf("") }
    var compactAllDraft by remember(host.id, agentId) { mutableStateOf("") }
    var agyCompactDraft by remember(host.id, agentId) { mutableStateOf("") }
    var fallbackHostVersion by remember(host.id) { mutableStateOf<String?>(null) }
    var providerKeyTarget by remember(host.id, agentId) { mutableStateOf<AgentProvider?>(null) }
    var providerKeyDraft by remember(host.id, agentId) { mutableStateOf("") }

    // Dangerous action confirmation & mode picker state.
    var confirmLogout by remember(host.id, agentId) { mutableStateOf(false) }
    var confirmation by remember(host, agentId, hostUi.connectionEpoch, hostUi.linkVisual) {
        mutableStateOf<Pair<AccountAction, AgentStatus>?>(null)
    }
    var showModeSheet by remember(host.id, agentId) { mutableStateOf(false) }

    suspend fun reload() {
        val cached = host.state.value.agents.firstOrNull { it.id == agentId }
        // 主机离线时直接展示本地缓存只读视图，避免误弹网络失败红框。
        if (!host.isOnline) {
            agent = cached
            if (cached != null && nameDraft.isEmpty()) nameDraft = cached.name
            loading = false
            return
        }
        loading = true
        error = null
        runCatching {
            val list = host.client.agents()
            val found = list.firstOrNull { it.id == agentId && it.registered != false }
            agent = found
            val cfg = host.refreshHostSettings() ?: host.client.hostSettings()
            settings = cfg
            if (host.state.value.effectiveVersion.isNullOrBlank()) {
                fallbackHostVersion = runCatching { host.client.hostDetails().version }.getOrNull()
            }
            if (found != null) {
                nameDraft = found.name
                val hId = found.harnessId ?: found.id
                binaryDraft = found.binaryOverride ?: cfg.agents[hId]?.binaryPath.orEmpty()
                compact = runCatching { host.client.autoCompact(agentId) }.getOrNull()
                compactAllDraft = compact?.all?.toString().orEmpty()
                val agyThreshold = cfg.agents["antigravity"]?.autoCompactThreshold
                agyCompactDraft = when (agyThreshold) {
                    is HostSettings.Harness.AutoCompactThreshold.Percent -> agyThreshold.percent.toString()
                    else -> ""
                }
                if (hId.contains("claude", ignoreCase = true)) {
                    claude = runCatching { host.client.claudeSettings(agentId) }.getOrNull()
                }
            }
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load agent details") }
        loading = false
    }

    val page = AppRoute.AgentDetail(host.id, agentId)
    val canManage = host.isOnline && !busy && !loading && !hostUi.changingAccount &&
        settings != null && hostUi.hostSettingsLoaded && hostUi.reportsDisabledAgents
    fun changeAccount(action: AccountAction, target: AgentStatus) {
        if (busy || !canManage || !app.viewing(host, page)) return
        busy = true
        error = null
        scope.launch {
            try {
                host.changeAccount(action, target) { isActive && app.viewing(host, page) }
                if (isActive && app.viewing(host, page)) {
                    if (action == AccountAction.Remove) onBack() else reload()
                }
            } catch (failure: Exception) {
                if (isActive && app.viewing(host, page)) {
                    reload()
                    error = accountChangeError(failure)
                }
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(host.id, agentId, host.isOnline) { reload() }

    // Keep the request above the lazy list so scrolling the account card away cannot restart it.
    val shownAgent = if (subscriptionPlansEnabled && host.hasAuthoritativeAgents) {
        hostUi.agents.firstOrNull { it.id == agentId }
            ?: agent?.takeIf { it.disabled == true || it.hidden == true }
    } else agent
    val plan = if (subscriptionPlansEnabled && shownAgent != null) {
        val hosts = app.state.collectAsState().value.hosts
        val snapshots = hosts.map {
            val snapshot = it.state.collectAsState().value
            snapshot.agents to snapshot.linkVisual
        }
        remember(hosts, snapshots, shownAgent, host) {
            buildPlanCards(hosts).singleOrNull { card ->
                card.cardKey == shownAgent.planKey(host.id) &&
                    card.hosts.any { it.hostId == host.id && it.agentId == agentId }
            }
        }
    } else null
    val supportsDeviceCode = shownAgent?.let {
        it.supportsCodexDeviceSignIn && !hostUi.isOfficialDisabled(agentId) &&
            (it.signIn == "required" || it.signIn == "expired" || it.credentialExpired == true)
    } == true
    val online = hostUi.linkVisual == HostLinkVisual.Online
    var signingIn by remember(host, agentId) { mutableStateOf(false) }
    var signInFailed by remember(host, agentId) { mutableStateOf(false) }
    var deviceCode by remember(host, agentId, signingIn) { mutableStateOf<String?>(null) }
    LaunchedEffect(host, agentId, signingIn, online, supportsDeviceCode) {
        if (!signingIn) return@LaunchedEffect
        val success = online && supportsDeviceCode && runCatching {
            host.client.signInToCodex(agentId) { deviceCode = it }
        }.isSuccess
        if (!isActive) return@LaunchedEffect
        signInFailed = !success
        signingIn = false
        busy = false
        if (success) {
            app.showToast(YuyuStrings.t("Signed in"))
            scope.launch { reload() }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = shownAgent?.name ?: agentId,
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading && !signingIn,
                    onClick = { scope.launch { reload() } },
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

            if (loading && shownAgent == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading agent configuration…")) }
            } else if (shownAgent == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(text = YuyuStrings.t("Agent not found on this computer."), style = YuyuType.body, color = colors.ink3)
                    }
                }
            } else {
                val a = shownAgent
                val harnessId = a.harnessId ?: a.id
                val isEnabled = if (hostUi.hostSettingsLoaded) a.id !in hostUi.disabledAgentIds else a.disabled != true
                val label = "${a.account?.email ?: a.name} (${a.id})"

                val removeAccount: @Composable () -> Unit = {
                    YuyuButton(
                        text = YuyuStrings.t("Remove from this computer…"),
                        enabled = canManage,
                        style = YuyuButtonStyle.Danger,
                        maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else 3,
                        onClick = { confirmation = AccountAction.Remove to a },
                    )
                }

                // 顶部概览与启用开关
                item {
                    val onToggleAgentEnabled: (Boolean) -> Unit = { enable ->
                        if (enable) changeAccount(AccountAction.Enable, a)
                        else confirmation = AccountAction.Disable to a
                    }
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .kettuSwitchRow(
                                    checked = isEnabled,
                                    enabled = canManage,
                                    onCheckedChange = onToggleAgentEnabled,
                                ),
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
                                AgentMark(agentId = a.id, size = 26.dp, color = if (subscriptionPlansEnabled) a.color else null)
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = a.name, style = YuyuType.navTitle, color = colors.ink)
                                val meta = buildList {
                                    a.harnessName?.let { add(it) }
                                    a.version?.let { add("v$it") }
                                    add(plan?.status?.badge(java.time.LocalDate.now())
                                        ?: if (a.isBroken) YuyuStrings.t("Can't run") else localizedAgentState(a.state))
                                }.joinToString(" · ")
                                Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                                BrokenReason(a)
                            }
                            YuyuSwitch(
                                modifier = Modifier.semantics { contentDescription = label },
                                checked = isEnabled,
                                enabled = canManage,
                                onCheckedChange = onToggleAgentEnabled,
                                decorative = true,
                            )
                        }
                        Text(YuyuStrings.tf("Viewing %@", label), style = YuyuType.facts, color = colors.ink3)
                        if (hostUi.reportsDefaultAgent && a.eligibleForDefault(hostUi.disabledAgentIds)) {
                            if (a.id == hostUi.defaultAgentId) {
                                Text(YuyuStrings.t("New session default"), style = YuyuType.facts, color = colors.ink3)
                            } else {
                                YuyuButton(
                                    text = YuyuStrings.t("Set as default for new sessions"),
                                    enabled = canManage,
                                    style = YuyuButtonStyle.Subtle,
                                    maxLines = if (subscriptionPlansEnabled) Int.MAX_VALUE else 3,
                                    onClick = { changeAccount(AccountAction.Default, a) },
                                )
                            }
                        }
                        if (!subscriptionPlansEnabled) removeAccount()

                        // 自定义名称与颜色标记
                        Spacer(Modifier.height(12.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(12.dp))
                        val cleanedName = normalizedAgentName(nameDraft)
                        val nameTooLong = isAgentNameTooLong(nameDraft)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            HostTextField(
                                value = nameDraft,
                                onValueChange = { nameDraft = it },
                                placeholder = YuyuStrings.t("Agent display name"),
                                enabled = host.isOnline && !busy,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Save"),
                                compact = true,
                                enabled = host.isOnline && !busy && cleanedName != null && cleanedName != a.name,
                                onClick = {
                                    val nextName = cleanedName ?: return@YuyuButton
                                    busy = true
                                    error = null
                                    scope.launch {
                                        runCatching {
                                            host.client.renameAgent(a.id, nextName)
                                            app.showToast(YuyuStrings.t("Renamed"))
                                            host.refreshAll()
                                            reload()
                                        }.onFailure { error = it.message ?: YuyuStrings.t("Couldn't change it") }
                                        busy = false
                                    }
                                },
                            )
                        }
                        if (nameTooLong) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t("At most 40 characters."),
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }

                        // 仅支持颜色标记的新增智能体（由宿主下发 color 字段）展示颜色点选择，避免默认智能体点击报错
                        if (!a.color.isNullOrBlank()) {
                            Spacer(Modifier.height(10.dp))
                            val accents: @Composable () -> Unit = {
                                Text(text = YuyuStrings.t("Color accent"), style = YuyuType.facts, color = colors.ink2)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    AgentStatus.COLORS.forEach { colorName ->
                                        val dot = agentColorValue(colorName) ?: colors.control
                                        val picked = a.color == colorName
                                        Box(
                                            modifier = Modifier
                                                .size(24.dp)
                                                .clip(CircleShape)
                                                .background(dot)
                                                .border(
                                                    width = if (picked) 2.5.dp else 0.5.dp,
                                                    color = if (picked) colors.ink else Color.Transparent,
                                                    shape = CircleShape,
                                                )
                                                .clickable {
                                                    scope.launch {
                                                        runCatching {
                                                            host.client.setAgentColor(a.id, colorName)
                                                            reload()
                                                        }.onFailure { error = it.message }
                                                    }
                                                },
                                        )
                                    }
                                }
                            }
                            if (subscriptionPlansEnabled) {
                                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                                    itemVerticalAlignment = Alignment.CenterVertically,
                                    verticalArrangement = Arrangement.spacedBy(8.dp)) { accents() }
                            } else {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween) { accents() }
                            }
                        }
                    }
                }

                val executablePath: @Composable () -> Unit = {
                    YuyuSectionHeader(title = YuyuStrings.t("Executable path"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val detected = a.cli?.installed?.path ?: a.binaryCommand ?: a.program?.command
                        if (!detected.isNullOrBlank()) {
                            Text(
                                text = YuyuStrings.tf("Detected: %@", detected),
                                style = YuyuType.code,
                                color = colors.ink3,
                            )
                            Spacer(Modifier.height(8.dp))
                        }
                        HostTextField(
                            value = binaryDraft,
                            onValueChange = { binaryDraft = it },
                            placeholder = YuyuStrings.t("Custom binary path override"),
                            mono = true,
                        )
                        Spacer(Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Save path"),
                                compact = true,
                                enabled = !busy && binaryDraft.trim().isNotEmpty(),
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            settings = host.client.setAgentBinary(harnessId, binaryDraft.trim())
                                            app.showToast(YuyuStrings.t("Binary path updated"))
                                            reload()
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                            if (!a.binaryOverride.isNullOrBlank()) {
                                YuyuButton(
                                    text = YuyuStrings.t("Use detected"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = {
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                settings = host.client.updateHostSettings(HostSettingsPatch().foundProgram(harnessId))
                                                binaryDraft = ""
                                                reload()
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                if (!subscriptionPlansEnabled) item { executablePath() }

                // 账号与 API Key
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Account & credentials"))
                    Spacer(Modifier.height(4.dp))
                    AgentAccountCard(app, plan, hostUi.name, onNavigate) { integrated ->
                        val accountEmail = a.account?.email?.trim()?.takeIf { it.isNotEmpty() }
                        val copyEmail: (String) -> Unit = { email ->
                            clipboard.setText(AnnotatedString(email))
                            haptics.confirm()
                            emailCopied = true
                            emailCopyJob?.cancel()
                            emailCopyJob = scope.launch {
                                delay(1_500L)
                                emailCopied = false
                            }
                            app.showToast(YuyuStrings.t("Copied"))
                        }
                        val accountActions: @Composable () -> Unit = {
                            YuyuButton(
                                text = YuyuStrings.t("Refresh"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = !busy,
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        runCatching {
                                            host.client.refreshAccount(a.id)
                                            reload()
                                        }.onFailure { error = it.message }
                                        busy = false
                                    }
                                },
                            )
                            if (a.canLogout == true) {
                                YuyuButton(
                                    text = YuyuStrings.t("Log out"),
                                    style = YuyuButtonStyle.Danger,
                                    compact = true,
                                    enabled = !busy,
                                    onClick = { confirmLogout = true },
                                )
                            }
                        }
                        if (integrated) {
                            AgentPlanIdentity(a.account, accountEmail, emailCopied, copyEmail, accountActions)
                        } else {
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = a.account?.label ?: YuyuStrings.t("No account linked"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    val tier = a.account?.tier?.trim()?.takeIf { it.isNotEmpty() }
                                    if (tier != null) {
                                        Text(text = tier, style = YuyuType.facts, color = colors.ink3)
                                    }
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { accountActions() }
                            }
                            if (accountEmail != null) {
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(6.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { copyEmail(accountEmail) }
                                        .padding(vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Email"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Row(
                                        modifier = Modifier.weight(1f),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
                                    ) {
                                        Text(
                                            text = accountEmail,
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                            maxLines = 1,
                                            overflow = TextOverflow.MiddleEllipsis,
                                            textAlign = TextAlign.End,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                        YuyuIconView(
                                            icon = if (emailCopied) YuyuIcon.Check else YuyuIcon.Copy,
                                            size = 14.dp,
                                            tint = if (emailCopied) colors.success else colors.ink3,
                                        )
                                    }
                                }
                            }
                        }

                        if (supportsDeviceCode) {
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            CodexDeviceSignIn(
                                app = app,
                                online = online,
                                enabled = !busy && !loading,
                                signingIn = signingIn,
                                code = deviceCode,
                                failed = signInFailed,
                                onStart = {
                                    busy = true
                                    signInFailed = false
                                    signingIn = true
                                },
                                onCancel = {
                                    signingIn = false
                                    busy = false
                                },
                            )
                        }

                        // Plan usage limits (active windows for this agent)
                        val limits = if (subscriptionPlansEnabled) {
                            plan?.limits ?: a.limits.takeUnless { a.planUnavailable || a.limitsError != null }.orEmpty()
                        } else a.limits
                        if (limits.isNotEmpty()) {
                            val now = System.currentTimeMillis().toDouble()
                            val sortedLimits = if (integrated) {
                                limits.cardGroups(now).flatMap { group -> group.windows.map { it.limit } } +
                                    limits.filter { it.usedPercent == null }
                            } else {
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(10.dp))
                                Text(text = YuyuStrings.t("Plan limits"), style = YuyuType.rowTitle, color = colors.ink)
                                Spacer(Modifier.height(8.dp))
                                limits.sortedWith(
                                    compareByDescending<PlanLimit> { it.state == PlanLimit.State.REACHED }
                                        .thenByDescending { it.usedPercent ?: -1.0 },
                                )
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                sortedLimits.forEach { limit ->
                                    if (integrated) PlanDivider()
                                    val pct = (limit.usedPercent ?: 0.0).coerceIn(0.0, 100.0)
                                    val barColor = if (integrated) when {
                                        pct >= 90 || limit.state == PlanLimit.State.REACHED -> colors.limitBad
                                        pct >= 70 -> colors.limitWarn
                                        else -> colors.limitOk
                                    } else when (limit.state) {
                                        PlanLimit.State.REACHED -> colors.dangerStrong
                                        PlanLimit.State.WARNING -> colors.warning
                                        PlanLimit.State.OK -> colors.control
                                    }
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = localizedPlanLimitLabel(limit),
                                                style = if (integrated) YuyuType.rowTitle else YuyuType.facts,
                                                color = colors.ink,
                                                maxLines = if (integrated) Int.MAX_VALUE else 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            Text(
                                                text = if (limit.usedPercent != null) "${pct.roundToInt()}%" else limit.state.rawValue,
                                                style = if (integrated) YuyuType.facts.copy(fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                                                    else YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                                color = if (integrated) colors.ink else if (limit.state == PlanLimit.State.OK) colors.ink2 else barColor,
                                            )
                                        }
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(6.dp)
                                                .clip(RoundedCornerShape(999.dp))
                                                .background(if (integrated) colors.ringTrack else colors.line),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxWidth((pct / 100.0).toFloat().coerceIn(0f, 1f))
                                                    .height(6.dp)
                                                    .clip(RoundedCornerShape(999.dp))
                                                    .background(barColor),
                                            )
                                        }
                                        limit.resetsAt?.let { resetsAt ->
                                            val diffMs = (resetsAt - System.currentTimeMillis()).toLong()
                                            if (diffMs > 0L) {
                                                val hours = diffMs / 3_600_000L
                                                val mins = (diffMs % 3_600_000L) / 60_000L
                                                val resetText = if (integrated) {
                                                    YuyuStrings.tf("Plan: Resets %@", formatResetShort(resetsAt, now, YuyuStrings.isChinese()))
                                                } else if (hours >= 24L) {
                                                    YuyuStrings.tf("Resets in %lldd %lldh", hours / 24L, hours % 24L)
                                                } else if (hours > 0L) {
                                                    YuyuStrings.tf("Resets in %lldh %lldm", hours, mins)
                                                } else {
                                                    YuyuStrings.tf("Resets in %lldm", mins.coerceAtLeast(1L))
                                                }
                                                Text(text = resetText, style = if (integrated) YuyuType.facts else YuyuType.tag, color = colors.ink3)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (subscriptionPlansEnabled && (plan != null || a.account?.kind == "account")) {
                            if (!integrated || limits.isNotEmpty() || supportsDeviceCode) Spacer(Modifier.height(10.dp))
                            if (integrated) PlanDivider() else HostCardDivider(startIndent = 0.dp)
                            if (integrated) PlanLinkRow(YuyuStrings.t("View usage for this account")) {
                                onNavigate(AppRoute.Usage(host.id, a.id, a.planKey(host.id)))
                            } else YuyuButton(
                                text = YuyuStrings.t("View usage for this account"),
                                style = YuyuButtonStyle.Subtle,
                                maxLines = 2,
                                onClick = { onNavigate(AppRoute.Usage(host.id, a.id, a.planKey(host.id))) },
                            )
                        }

                        // 单供应商 API Key 表单
                        if (a.apiKey != null) {
                            if (!integrated) Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(text = YuyuStrings.t("API key"), style = YuyuType.rowTitle, color = colors.ink)
                                YuyuTag(
                                    text = if (a.apiKey!!.set) YuyuStrings.t("Configured") else YuyuStrings.t("Not set"),
                                    color = if (a.apiKey!!.set) colors.success else colors.ink3,
                                    background = if (a.apiKey!!.set) colors.successTint else colors.subtle,
                                )
                            }
                            Spacer(Modifier.height(8.dp))
                            HostTextField(
                                value = apiKeyInput,
                                onValueChange = { apiKeyInput = it },
                                placeholder = YuyuStrings.t("Paste new API key"),
                                mono = true,
                                secret = true,
                            )
                            Spacer(Modifier.height(6.dp))
                            HostTextField(
                                value = apiBaseUrlInput,
                                onValueChange = { apiBaseUrlInput = it },
                                placeholder = YuyuStrings.t("Custom base URL (optional)"),
                                mono = true,
                            )
                            Spacer(Modifier.height(6.dp))
                            HostTextField(
                                value = apiModelInput,
                                onValueChange = { apiModelInput = it },
                                placeholder = YuyuStrings.t("Default model override (optional)"),
                                mono = true,
                            )
                            Spacer(Modifier.height(8.dp))
                            val keyActions: @Composable () -> Unit = {
                                YuyuButton(
                                    text = YuyuStrings.t("Save key"),
                                    compact = true,
                                    enabled = !busy && apiKeyInput.trim().isNotEmpty(),
                                    onClick = {
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                host.client.setApiKey(
                                                    agentId = a.id,
                                                    key = apiKeyInput.trim(),
                                                    baseUrl = apiBaseUrlInput.trim().ifBlank { null },
                                                    model = apiModelInput.trim().ifBlank { null },
                                                )
                                                apiKeyInput = ""
                                                app.showToast(YuyuStrings.t("API key saved"))
                                                reload()
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                                if (a.apiKey!!.set) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Clear key"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        enabled = !busy,
                                        onClick = {
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    host.client.clearApiKey(a.id)
                                                    reload()
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
                                        },
                                    )
                                }
                            }
                            if (integrated) {
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp)) { keyActions() }
                                Spacer(Modifier.height(12.dp))
                            } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { keyActions() }
                        }
                    }
                }

                if (subscriptionPlansEnabled) item { executablePath() }

                // 多供应商凭据列表（例如 OpenCode）
                val providers = a.providers.orEmpty()
                if (providers.isNotEmpty()) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Providers"), count = providers.size)
                        Spacer(Modifier.height(4.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            providers.forEach { provider ->
                                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        ProviderMark(name = provider.name, presetId = provider.id)
                                        Spacer(Modifier.width(10.dp))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(text = provider.name, style = YuyuType.rowTitle, color = colors.ink)
                                            provider.activeAccount?.let { active ->
                                                Text(text = active.label, style = YuyuType.facts, color = colors.success)
                                            }
                                        }
                                        if (provider.takesKey) {
                                            YuyuButton(
                                                text = YuyuStrings.t("Set API key"),
                                                icon = YuyuIcon.Key,
                                                style = YuyuButtonStyle.Subtle,
                                                compact = true,
                                                onClick = {
                                                    providerKeyDraft = ""
                                                    providerKeyTarget = provider
                                                },
                                            )
                                        }
                                    }
                                    provider.accounts.orEmpty().forEach { cred ->
                                        Spacer(Modifier.height(8.dp))
                                        HostCardDivider(startIndent = 0.dp)
                                        Spacer(Modifier.height(8.dp))
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(text = cred.label, style = YuyuType.facts, color = colors.ink)
                                                Text(text = localizedCredentialMethod(cred.method), style = YuyuType.tag, color = colors.ink3)
                                            }
                                            if (cred.active == true) {
                                                YuyuTag(text = YuyuStrings.t("Active"), color = colors.success, background = colors.successTint)
                                            } else if (cred.id != null) {
                                                YuyuButton(
                                                    text = YuyuStrings.t("Use"),
                                                    style = YuyuButtonStyle.Subtle,
                                                    compact = true,
                                                    onClick = {
                                                        scope.launch {
                                                            runCatching {
                                                                host.client.activateProvider(a.id, provider.id, cred.id!!)
                                                                reload()
                                                            }.onFailure { error = it.message }
                                                        }
                                                    },
                                                )
                                            }
                                            if (cred.id != null && cred.method != "env") {
                                                YuyuButton(
                                                    text = YuyuStrings.t("Log out"),
                                                    style = YuyuButtonStyle.Ghost,
                                                    compact = true,
                                                    onClick = {
                                                        scope.launch {
                                                            runCatching {
                                                                host.client.logOutProvider(a.id, provider.id, cred.id!!)
                                                                reload()
                                                            }.onFailure { error = it.message }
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

                // New sessions: default start mode & Kettu tools (1:1 parity with iOS AgentPage)
                val currentSettings = settings
                hostUi.limitPolicy?.takeIf { it.rules != null }?.let { policy ->
                    item { AgentLimitSettings(app, host, policy, listOf(a), detail = true) }
                }
                val modeHostVersion = hostUi.effectiveVersion?.takeIf { it.isNotBlank() } ?: fallbackHostVersion
                val modeEntry = hostUi.agentOptions.firstOrNull { it.agentId == a.id }
                val modeChoices: List<ConfigOption.Choice> =
                    if (currentSettings != null && modeEntry != null) {
                        currentSettings.startModeChoices(modeEntry, hostVersion = modeHostVersion)
                    } else {
                        emptyList()
                    }
                val rawModeChoices: List<ConfigOption.Choice> = modeEntry
                    ?.config
                    ?.firstOrNull { it.category == ConfigOption.Category.MODE && it.isSelect }
                    ?.choices
                    .orEmpty()
                val supportsStartMode = modeChoices.isNotEmpty()
                val storedStartMode = currentSettings?.startModes?.get(a.id)
                val kettuOffList = currentSettings?.mcp?.kettu?.off
                if (supportsStartMode || kettuOffList != null) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("New sessions"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            if (supportsStartMode) {
                                val modeLabel = if (storedStartMode.isNullOrEmpty()) {
                                    YuyuStrings.tf("Follow %@", a.harnessName ?: a.name)
                                } else {
                                    modeChoices.firstOrNull { it.value == storedStartMode }?.shownName
                                        ?: rawModeChoices.firstOrNull { it.value == storedStartMode }?.shownName
                                        ?: storedStartMode
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = host.isOnline && settings != null && !busy) {
                                            showModeSheet = true
                                        },
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = YuyuStrings.t("Mode for new sessions"),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = YuyuStrings.t("The permission mode a new session starts in, whatever a project's own settings say."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    Text(
                                        text = modeLabel,
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                }
                            }
                            if (kettuOffList != null) {
                                if (supportsStartMode) {
                                    Spacer(Modifier.height(10.dp))
                                    HostCardDivider(startIndent = 0.dp)
                                    Spacer(Modifier.height(10.dp))
                                }
                                HostSwitchRow(
                                    title = YuyuStrings.t("Kettu tools"),
                                    subtitle = YuyuStrings.t("Plans, artifacts and sessions in its new sessions"),
                                    checked = a.id !in kettuOffList,
                                    enabled = host.isOnline && !busy,
                                    onCheckedChange = { on ->
                                        val nextOff = if (on) kettuOffList.filter { it != a.id } else (kettuOffList + a.id).distinct()
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                settings = host.client.updateHostSettings(HostSettingsPatch().kettuServerOff(nextOff))
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                // 自动压缩设置（AutoCompactSettings）
                compact?.let { ac ->
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Auto-compact"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = YuyuStrings.tf("Unit: %@ (range %lld–%lld)", localizedCompactUnit(ac.unit), ac.min, ac.max),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                            Spacer(Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                HostTextField(
                                    value = compactAllDraft,
                                    onValueChange = { compactAllDraft = it.filter { ch -> ch.isDigit() } },
                                    placeholder = YuyuStrings.t("Default threshold (blank = agent default)"),
                                    mono = true,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Save"),
                                    compact = true,
                                    enabled = !busy,
                                    onClick = {
                                        val num = compactAllDraft.toIntOrNull()
                                        if (num != null && !ac.takes(num)) {
                                            error = YuyuStrings.tf("Value must be between %lld and %lld", ac.min, ac.max)
                                            return@YuyuButton
                                        }
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                host.client.setAutoCompact(a.id, model = null, value = num)
                                                app.showToast(YuyuStrings.t("Auto-compact saved"))
                                                reload()
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                            if (ac.all != null) {
                                Spacer(Modifier.height(6.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Reset to default"),
                                    style = YuyuButtonStyle.Ghost,
                                    compact = true,
                                    onClick = {
                                        scope.launch {
                                            runCatching {
                                                host.client.setAutoCompact(a.id, model = null, value = null)
                                                reload()
                                            }.onFailure { error = it.message }
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                // Post-turn threshold auto-compaction for Google Antigravity (stored in host settings).
                val isAntigravity = harnessId == "antigravity" || a.id.substringBefore('~') == "antigravity"
                val stored = settings?.agents?.get("antigravity")?.autoCompactThreshold
                if (compact == null && isAntigravity && HostSettings.Harness.AutoCompactThreshold.isSupportedByHost(
                        hostVersion = hostUi.effectiveVersion?.takeIf { it.isNotBlank() } ?: fallbackHostVersion,
                        currentValue = stored,
                        minimumVersion = WorkflowHostCapabilities.SINCE_KETTU_0_1_109,
                    )
                ) {
                    item {
                        val canEdit = host.isOnline && settings != null && !busy
                        val currentLabel = when (stored) {
                            null -> YuyuStrings.tf(
                                "%lld%% (default)",
                                HostSettings.Harness.AutoCompactThreshold.DEFAULT_PERCENT,
                            )
                            HostSettings.Harness.AutoCompactThreshold.Off -> YuyuStrings.t("Off")
                            is HostSettings.Harness.AutoCompactThreshold.Percent -> "${stored.percent}%"
                        }

                        fun saveAntigravityThreshold(next: HostSettings.Harness.AutoCompactThreshold?) {
                            if (!canEdit) return
                            busy = true
                            error = null
                            scope.launch {
                                runCatching {
                                    val updated = host.saveAntigravityThreshold(next)
                                    settings = updated
                                    val saved = updated.agents["antigravity"]?.autoCompactThreshold
                                    agyCompactDraft = when (saved) {
                                        is HostSettings.Harness.AutoCompactThreshold.Percent -> saved.percent.toString()
                                        else -> ""
                                    }
                                    app.showToast(YuyuStrings.t("Auto-compact saved"))
                                }.onFailure { err ->
                                    error = err.message ?: YuyuStrings.t("Could not save setting")
                                }
                                busy = false
                            }
                        }

                        YuyuSectionHeader(title = YuyuStrings.t("Auto-compact at"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = YuyuStrings.t("Current threshold"),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                                YuyuTag(
                                    text = currentLabel,
                                    color = if (stored == HostSettings.Harness.AutoCompactThreshold.Off) {
                                        colors.ink3
                                    } else {
                                        colors.primaryInk
                                    },
                                    background = if (stored == HostSettings.Harness.AutoCompactThreshold.Off) {
                                        colors.subtle
                                    } else {
                                        colors.primaryBg
                                    },
                                )
                            }
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.t(
                                    "Automatically compact Google Antigravity sessions after a turn once context usage reaches this percentage (default 85%; choose Off to disable). Independent of agy's built-in compaction and the Idle sessions switch.",
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )

                            Spacer(Modifier.height(10.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState())
                                    .alpha(if (canEdit) 1f else 0.5f),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                MemoryScopeChip(
                                    label = YuyuStrings.t("Off"),
                                    selected = stored == HostSettings.Harness.AutoCompactThreshold.Off,
                                    enabled = canEdit,
                                    onClick = {
                                        if (stored != HostSettings.Harness.AutoCompactThreshold.Off) {
                                            saveAntigravityThreshold(HostSettings.Harness.AutoCompactThreshold.Off)
                                        }
                                    },
                                )
                                HostSettings.Harness.AutoCompactThreshold.presetPercents.forEach { pct ->
                                    val selected = when (stored) {
                                        null -> pct == HostSettings.Harness.AutoCompactThreshold.DEFAULT_PERCENT
                                        is HostSettings.Harness.AutoCompactThreshold.Percent -> stored.percent == pct
                                        HostSettings.Harness.AutoCompactThreshold.Off -> false
                                    }
                                    MemoryScopeChip(
                                        label = "$pct%",
                                        selected = selected,
                                        enabled = canEdit,
                                        onClick = {
                                            if (!selected) {
                                                saveAntigravityThreshold(HostSettings.Harness.AutoCompactThreshold.Percent(pct))
                                            }
                                        },
                                    )
                                }
                            }

                            Spacer(Modifier.height(10.dp))
                            Text(
                                text = YuyuStrings.tf(
                                    "Unit: %@ (range %lld–%lld)",
                                    localizedCompactUnit("percent"),
                                    HostSettings.Harness.AutoCompactThreshold.MIN_PERCENT,
                                    HostSettings.Harness.AutoCompactThreshold.MAX_PERCENT,
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                            Spacer(Modifier.height(6.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .alpha(if (canEdit) 1f else 0.5f),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                HostTextField(
                                    value = agyCompactDraft,
                                    onValueChange = { agyCompactDraft = it.filter { ch -> ch.isDigit() } },
                                    placeholder = YuyuStrings.t("Custom percent (10–100, blank = 85% default)"),
                                    mono = true,
                                    enabled = canEdit,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Save"),
                                    compact = true,
                                    enabled = canEdit,
                                    onClick = {
                                        val trimmed = agyCompactDraft.trim()
                                        if (trimmed.isEmpty()) {
                                            saveAntigravityThreshold(null)
                                            return@YuyuButton
                                        }
                                        val num = trimmed.toIntOrNull()
                                        if (num == null ||
                                            num !in HostSettings.Harness.AutoCompactThreshold.MIN_PERCENT..HostSettings.Harness.AutoCompactThreshold.MAX_PERCENT
                                        ) {
                                            error = YuyuStrings.tf(
                                                "Value must be between %lld and %lld",
                                                HostSettings.Harness.AutoCompactThreshold.MIN_PERCENT,
                                                HostSettings.Harness.AutoCompactThreshold.MAX_PERCENT,
                                            )
                                            return@YuyuButton
                                        }
                                        saveAntigravityThreshold(HostSettings.Harness.AutoCompactThreshold.Percent(num))
                                    },
                                )
                            }

                            if (stored != null) {
                                Spacer(Modifier.height(6.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Reset to default"),
                                    style = YuyuButtonStyle.Ghost,
                                    compact = true,
                                    enabled = canEdit,
                                    onClick = { saveAntigravityThreshold(null) },
                                )
                            }
                        }
                    }
                }

                // Claude Code 专属设置
                claude?.let { cs ->
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Claude Code settings"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Prompt cache TTL"), style = YuyuType.facts, color = colors.ink2)
                            Spacer(Modifier.height(6.dp))
                            YuyuSegmentedControl(
                                options = listOf(
                                    "" to YuyuStrings.t("Default"),
                                    "5m" to YuyuStrings.t("5m"),
                                    "1h" to YuyuStrings.t("1h"),
                                ),
                                selected = cs.promptCacheTtl.orEmpty(),
                                onSelect = { ttl ->
                                    scope.launch {
                                        runCatching {
                                            host.client.setClaudeSetting(
                                                a.id,
                                                ClaudeSettingChange.PromptCacheTtl(ttl.ifBlank { null }),
                                            )
                                            reload()
                                        }.onFailure { error = it.message }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )

                            Spacer(Modifier.height(12.dp))
                            Text(text = YuyuStrings.t("Auto-compact window"), style = YuyuType.facts, color = colors.ink2)
                            Spacer(Modifier.height(6.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                val choices: List<Int?> = listOf(null) + ClaudeSettings.windowSteps
                                choices.forEach { step ->
                                    val selected = cs.defaultWindow == step
                                    val label = if (step == null) YuyuStrings.t("Auto") else "${step / 1000}K"
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(if (selected) colors.primaryBg else colors.subtle)
                                            .border(0.5.dp, if (selected) colors.control else colors.line, RoundedCornerShape(8.dp))
                                            .clickable {
                                                scope.launch {
                                                    runCatching {
                                                        host.client.setClaudeSetting(
                                                            a.id,
                                                            ClaudeSettingChange.AutoCompactWindow(model = null, tokens = step),
                                                        )
                                                        reload()
                                                    }.onFailure { error = it.message }
                                                }
                                            }
                                            .padding(horizontal = 10.dp, vertical = 6.dp),
                                    ) {
                                        Text(
                                            text = label,
                                            style = YuyuType.buttonSmall,
                                            color = if (selected) colors.primaryInk else colors.ink2,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                if (subscriptionPlansEnabled) item {
                    YuyuCard(Modifier.fillMaxWidth()) { removeAccount() }
                }
            }
        }
    }

    // Mode for new sessions picker sheet.
    if (showModeSheet && agent != null) {
        val a = agent!!
        val currentSettings = settings
        val modeHostVersion = hostUi.effectiveVersion?.takeIf { it.isNotBlank() } ?: fallbackHostVersion
        val modeChoices: List<ConfigOption.Choice> = hostUi.agentOptions
            .firstOrNull { it.agentId == a.id }
            ?.let { entry -> currentSettings?.startModeChoices(entry, hostVersion = modeHostVersion) }
            .orEmpty()
        val currentMode = currentSettings?.startModes?.get(a.id)
        AlertDialog(
            onDismissRequest = { showModeSheet = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Mode for new sessions"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val entries: List<Pair<String?, String>> = listOf(
                        null to YuyuStrings.tf("Follow %@", a.harnessName ?: a.name),
                    ) + modeChoices.map { it.value to it.shownName }
                    entries.forEach { (value, label) ->
                        val picked = currentMode == value
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (picked) colors.primaryBg else Color.Transparent)
                                .clickable {
                                    showModeSheet = false
                                    applyStartModeSelection(currentMode, value) {
                                        val save = {
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    settings = host.client.updateHostSettings(HostSettingsPatch().startMode(a.id, value))
                                                }.onFailure { error = it.message }
                                                busy = false
                                            }
                                            Unit
                                        }
                                        val choice = modeChoices.firstOrNull { it.value == value }
                                        if (choice == null) save() else scope.pickMode(app.lock, a.id, choice, currentMode, save)
                                    }
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = label,
                                style = YuyuType.rowTitle,
                                color = if (picked) colors.primaryInk else colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            if (picked) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showModeSheet = false }) {
                    Text(YuyuStrings.t("Close"), color = colors.ink2)
                }
            },
        )
    }

    // 供应商设置 API Key 弹窗
    providerKeyTarget?.let { prov ->
        AlertDialog(
            onDismissRequest = { providerKeyTarget = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Set API key for %@", prov.name), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                HostTextField(
                    value = providerKeyDraft,
                    onValueChange = { providerKeyDraft = it },
                    placeholder = YuyuStrings.t("Paste API key"),
                    mono = true,
                    secret = true,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = providerKeyDraft.trim().isNotEmpty(),
                    onClick = {
                        val key = providerKeyDraft.trim()
                        providerKeyTarget = null
                        scope.launch {
                            runCatching {
                                host.client.setProviderKey(agentId, prov.id, key)
                                app.showToast(YuyuStrings.t("Provider key saved"))
                                reload()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Save"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { providerKeyTarget = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (confirmLogout) {
        AlertDialog(
            onDismissRequest = { confirmLogout = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Log out of this agent?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("You will need to sign in again before starting new sessions with it."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmLogout = false
                        scope.launch {
                            runCatching {
                                host.client.logOut(agentId)
                                reload()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Log out"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmLogout = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    confirmation?.let { (action, target) ->
        val removing = action == AccountAction.Remove
        val label = "${target.account?.email ?: target.name} (${target.id})"
        AlertDialog(
            onDismissRequest = { confirmation = null },
            containerColor = colors.card,
            title = {
                Text(
                    if (removing) YuyuStrings.tf("Remove %@ from %@?", label, hostUi.name)
                    else YuyuStrings.tf("Disable %@ on %@?", label, hostUi.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    if (removing) YuyuStrings.t("Running sessions will stop. History, files and the program stay. This does not sign you out.")
                    else YuyuStrings.t("Running sessions will stop. Sign-in and settings stay."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            },
            confirmButton = {
                TextButton(enabled = canManage, onClick = {
                    confirmation = null
                    changeAccount(action, target)
                }) { Text(YuyuStrings.t("Confirm"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmation = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

// ============================================================================
// 3. HostSettingsScreen：主机端核心设置页（实时持久化修改）
// ============================================================================

@Composable
fun HostSettingsScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    HostSettingsScreen(
        app = app,
        initialHostId = host.id,
        onBack = onBack,
        onNavigate = onNavigate,
    )
}

@Composable
fun HostSettingsScreen(
    app: AppModel,
    initialHostId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val appState by app.state.collectAsState()
    val hostPairs = collectKeyedHostStates(appState.hosts)

    var activeHostId by rememberSaveable(initialHostId) { mutableStateOf(initialHostId) }
    var showHostPicker by remember { mutableStateOf(false) }
    val requestGuard = remember(initialHostId) { HostSettingsRequestGuard(activeHostId) }

    val activeHostPair = hostPairs.firstOrNull { (candidate, _) -> candidate.id == activeHostId }
    var lastKnownHostName by rememberSaveable(initialHostId) { mutableStateOf<String?>(null) }
    var lastKnownPlatform by rememberSaveable(initialHostId) { mutableStateOf<String?>(null) }
    LaunchedEffect(activeHostPair?.first?.id, activeHostPair?.second?.name, activeHostPair?.second?.platform) {
        if (activeHostPair != null) {
            lastKnownHostName = activeHostPair.second.name
            lastKnownPlatform = activeHostPair.second.platform
        }
    }

    val resolution = remember(activeHostId, hostPairs) {
        resolveHostSettingsTarget(
            activeHostId = activeHostId,
            hosts = hostPairs.map { (candidate, state) ->
                HostSettingsCandidate(
                    hostId = candidate.id,
                    name = state.name,
                    platform = state.platform,
                    linkVisual = state.effectiveLinkVisual(),
                )
            },
        )
    }

    fun selectHost(nextHostId: String) {
        showHostPicker = false
        if (nextHostId == activeHostId) return
        requestGuard.switchTo(nextHostId)
        activeHostId = nextHostId
    }

    if (activeHostPair == null) {
        HostSettingsRemovedState(
            subtitle = lastKnownHostName,
            subtitlePlatform = lastKnownPlatform,
            canSwitchHost = resolution.canSwitchHost,
            onOpenHostPicker = { showHostPicker = true },
            onBack = onBack,
        )
    } else {
        key(activeHostPair.first.id) {
            HostSettingsHostContent(
                app = app,
                host = activeHostPair.first,
                requestGuard = requestGuard,
                canSwitchHost = resolution.canSwitchHost,
                hasOtherOnlineHost = resolution.hasOtherOnlineHost,
                onOpenHostPicker = { showHostPicker = true },
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }
    }

    if (showHostPicker && resolution.choices.isNotEmpty()) {
        HostSettingsSwitchSheet(
            choices = resolution.choices,
            onSelect = ::selectHost,
            onDismiss = { showHostPicker = false },
        )
    }
}

@Composable
private fun HostSettingsRemovedState(
    subtitle: String?,
    subtitlePlatform: String?,
    canSwitchHost: Boolean,
    onOpenHostPicker: () -> Unit,
    onBack: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Host settings"),
            subtitle = subtitle,
            subtitlePlatform = subtitlePlatform,
            subtitleOnClick = if (canSwitchHost) onOpenHostPicker else null,
            onBack = onBack,
        )
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Laptop, size = 34.dp, tint = colors.ink3)
            Spacer(Modifier.height(12.dp))
            Text(
                text = YuyuStrings.t("This computer is no longer paired."),
                style = YuyuType.rowTitle,
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(16.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (canSwitchHost) {
                    YuyuButton(
                        text = YuyuStrings.t("Switch computer"),
                        onClick = onOpenHostPicker,
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("Back"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onBack,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostSettingsSwitchSheet(
    choices: List<HostSettingsChoice>,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = YuyuStrings.t("Switch computer"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t("Choose which computer's settings to view or edit."),
                style = YuyuType.facts,
                color = colors.ink3,
            )
            Spacer(Modifier.height(2.dp))
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    choices.forEachIndexed { idx, choice ->
                        if (idx > 0) HostCardDivider()
                        val reasonKey = choice.disabledReasonKey
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .alpha(if (choice.selectable) 1f else 0.55f)
                                .clickable(enabled = choice.selectable) {
                                    onSelect(choice.hostId)
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HostSystemIcon(
                                system = choice.platform,
                                size = 18.dp,
                                tint = if (choice.selectable) colors.ink2 else colors.ink3,
                            )
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = choice.name,
                                    style = YuyuType.rowTitle,
                                    color = if (choice.selectable) colors.ink else colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = if (reasonKey != null) {
                                            YuyuStrings.t(reasonKey)
                                        } else {
                                            YuyuStrings.t("Online")
                                        },
                                        style = YuyuType.tag,
                                        color = if (choice.online) colors.success else colors.ink3,
                                    )
                                }
                            }
                            if (choice.selected) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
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
private fun UsageReimportDialog(agent: String, computer: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = { Text(YuyuStrings.tf("Re-import %@’s logs?", agent), style = YuyuType.navTitle, color = colors.ink) },
        text = {
            Text(
                YuyuStrings.tf(
                    "This removes all imported history on %@ for this agent and other instances sharing its logs, then reads the logs again. Entries missing from the logs cannot be recovered.",
                    computer,
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )
        },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(YuyuStrings.t("Re-import"), color = colors.dangerStrong) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
        },
    )
}

@Composable
private fun HostSettingsHostContent(
    app: AppModel,
    host: HostModel,
    requestGuard: HostSettingsRequestGuard,
    canSwitchHost: Boolean,
    hasOtherOnlineHost: Boolean,
    onOpenHostPicker: () -> Unit,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val isOnline = hostUi.effectiveLinkVisual() == HostLinkVisual.Online
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var settingsState by remember(host.id) { mutableStateOf(OptimisticOverlayState<HostSettings?>(null)) }
    val settings = settingsState.effective
    var details by remember(host.id) { mutableStateOf<HostDetails?>(hostUi.hostDetails) }
    var diagnostics by remember(host.id) { mutableStateOf<HostDiagnosticsStatus?>(hostUi.diagnosticsStatus) }
    var lightAgents by remember(host.id) { mutableStateOf<List<LightAgent>>(emptyList()) }
    var workflowCfgState by remember(host.id) { mutableStateOf(OptimisticOverlayState<WorkflowSettings?>(null)) }
    val workflowCfg = workflowCfgState.effective
    var usageCfg by remember(host.id) { mutableStateOf<UsageStatus?>(null) }
    var gitTools by remember(host.id) { mutableStateOf<GitTools?>(null) }
    var memoryOvState by remember(host.id) { mutableStateOf(OptimisticOverlayState<MemoryOverview?>(null)) }
    val memoryOv = memoryOvState.effective
    var loading by remember(host.id) { mutableStateOf(isOnline) }
    var savingPinnedModel by remember(host.id) { mutableStateOf(false) }
    var savingShell by remember(host.id) { mutableStateOf(false) }
    var savingProxy by remember(host.id) { mutableStateOf(false) }
    var savingWorktreeRoot by remember(host.id) { mutableStateOf(false) }
    var deletingAllSessions by remember(host.id) { mutableStateOf(false) }
    val settingsMutex = remember(host.id) { Mutex() }
    val memoryMutex = remember(host.id) { Mutex() }
    val workflowMutex = remember(host.id) { Mutex() }
    var error by remember(host.id) { mutableStateOf<String?>(null) }

    // Editable text drafts scoped strictly to this computer.
    var shellDraft by remember(host.id) { mutableStateOf("") }
    var worktreeRootDraft by remember(host.id) { mutableStateOf("") }
    var proxyUrlDraft by remember(host.id) { mutableStateOf("") }
    var noProxyDraft by remember(host.id) { mutableStateOf("") }
    var pinnedLightModel by remember(host.id) { mutableStateOf(PinnedLightModelDraft()) }

    // Confirmation and picker dialogs scoped strictly to this computer.
    var reimport by remember(host, hostUi.onlineEpoch, usageCfg) { mutableStateOf<UsageReimport?>(null) }
    var confirmClearUsage by remember(host.id) { mutableStateOf(false) }
    var confirmRemoveAllSessions by remember(host.id) { mutableStateOf(false) }
    var showDefaultAgentDialog by remember(host, hostUi.connectionEpoch, hostUi.linkVisual) { mutableStateOf(false) }

    suspend fun reload() {
        val targetHost = host
        val ticket = requestGuard.beginLoad()
        if (!targetHost.isOnline) {
            if (requestGuard.isCurrentLoad(ticket)) {
                loading = false
            }
            return
        }
        loading = true
        error = null
        runCatchingActive {
            val cfg = targetHost.refreshHostSettings() ?: targetHost.client.hostSettings()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            settingsState = settingsState.reset(cfg)
            shellDraft = cfg.terminal.shellPath.orEmpty()
            worktreeRootDraft = cfg.git.worktreeRoot.orEmpty()
            (cfg.proxy as? HostSettings.Proxy.Custom)?.let {
                proxyUrlDraft = it.url
                noProxyDraft = it.noProxy
            }
            pinnedLightModel = pinnedLightModel.withHostLightModel(cfg.general.lightModel)
            val fetchedDetails = runCatchingActive { targetHost.client.hostDetails() }.getOrNull()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            if (fetchedDetails != null) details = fetchedDetails
            if (fetchedDetails?.diagnostics != false) {
                val st = runCatchingActive { targetHost.client.diagnosticsStatus() }.getOrNull()
                if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
                if (st != null) {
                    diagnostics = st
                    targetHost.applyDiagnosticsStatus(st)
                }
            }
            val fetchedLight = runCatchingActive { targetHost.client.lightAgents() }.getOrDefault(emptyList())
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            lightAgents = fetchedLight
            val fetchedWf = runCatchingActive { targetHost.client.workflowSettings() }.getOrNull()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            workflowCfgState = workflowCfgState.reset(fetchedWf)
            val fetchedUsage = runCatchingActive { targetHost.client.usageStatus() }.getOrNull()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            usageCfg = fetchedUsage
            val fetchedGit = runCatchingActive { targetHost.client.gitTools() }.getOrNull()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            gitTools = fetchedGit
            val fetchedMem = runCatchingActive { targetHost.client.memoryOverview() }.getOrNull()
            if (!requestGuard.isCurrentLoad(ticket)) return@runCatchingActive
            memoryOvState = memoryOvState.reset(fetchedMem)
        }.onFailure { err ->
            if (requestGuard.isCurrentLoad(ticket) && targetHost.isOnline) {
                error = err.message ?: YuyuStrings.t("Could not load host settings")
            }
        }
        if (requestGuard.isCurrentLoad(ticket)) {
            loading = false
        }
    }

    LaunchedEffect(host.id, isOnline) {
        if (isOnline) {
            reload()
        } else {
            loading = false
            showDefaultAgentDialog = false
            confirmClearUsage = false
            confirmRemoveAllSessions = false
        }
    }

    LaunchedEffect(host.id) {
        val targetHost = host
        targetHost.channel.events.collect { raw ->
            if (!requestGuard.isCurrentHost(targetHost.id)) return@collect
            val obj = raw.payload as? JsonObject ?: return@collect
            when (val ev = HostAdminEvent.fromJson(obj)) {
                is HostAdminEvent.SettingsChanged -> {
                    settingsState = settingsState.onServerSnapshot(ev.settings)
                    pinnedLightModel = pinnedLightModel.onSettingsChanged(ev.settings.general.lightModel, savingPinnedModel)
                }
                is HostAdminEvent.DiagnosticsChanged -> {
                    diagnostics = ev.status
                    targetHost.applyDiagnosticsStatus(ev.status)
                }
                else -> Unit
            }
        }
    }

    fun savePatch(
        key: String,
        patch: HostSettingsPatch,
        optimistic: ((HostSettings) -> HostSettings)? = null,
        toast: String? = null,
        onPendingChange: ((Boolean) -> Unit)? = null,
        onCommitted: ((HostSettings) -> Unit)? = null,
    ) {
        if (!isOnline) return
        val targetHost = host
        val ticket = requestGuard.beginSave()
        error = null
        val token = if (optimistic != null) {
            val (nextState, nextToken) = settingsState.begin(key) { current -> current?.let(optimistic) }
            settingsState = nextState
            nextToken
        } else {
            null
        }
        onPendingChange?.invoke(true)
        scope.launch {
            try {
                settingsMutex.withLock {
                    if (!requestGuard.isCurrentHost(ticket)) return@withLock
                    runCatchingActive {
                        val revision = targetHost.state.value.settingsRevision
                        val updated = targetHost.client.updateHostSettings(patch)
                        if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                        settingsState = if (token != null) {
                            settingsState.commit(key, token, updated)
                        } else {
                            settingsState.onServerSnapshot(updated)
                        }
                        targetHost.applyHostSettings(updated, revision)
                        onCommitted?.invoke(updated)
                        if (toast != null) app.showToast(toast)
                    }.onFailure { err ->
                        if (!requestGuard.isCurrentHost(ticket)) return@onFailure
                        if (token != null) {
                            settingsState = settingsState.rollback(key, token)
                        }
                        error = err.message ?: YuyuStrings.t("Could not save setting")
                    }
                }
            } finally {
                if (requestGuard.isCurrentHost(ticket)) {
                    onPendingChange?.invoke(false)
                }
            }
        }
    }

    val offlineMessage = if (hasOtherOnlineHost) {
        YuyuStrings.tf("%@ is offline. Connect it to load or save settings, or switch to another online computer.", hostUi.name)
    } else {
        YuyuStrings.tf("%@ is offline. Connect it to load or save settings.", hostUi.name)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Host settings"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            subtitleOnClick = if (canSwitchHost) onOpenHostPicker else null,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading && isOnline,
                    onClick = { scope.launch { reload() } },
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!isOnline && settings != null) {
                item {
                    HostBanner(
                        title = YuyuStrings.t("Computer is offline"),
                        text = offlineMessage,
                        tone = "warn",
                        actionLabel = if (hasOtherOnlineHost) YuyuStrings.t("Switch computer") else null,
                        onAction = if (hasOtherOnlineHost) onOpenHostPicker else null,
                    )
                }
            }

            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (!isOnline && settings == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Laptop, size = 30.dp, tint = colors.ink3)
                            Text(
                                text = YuyuStrings.t("Computer is offline"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                textAlign = TextAlign.Center,
                            )
                            Text(
                                text = offlineMessage,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                textAlign = TextAlign.Center,
                            )
                            if (hasOtherOnlineHost) {
                                Spacer(Modifier.height(2.dp))
                                YuyuButton(
                                    text = YuyuStrings.t("Switch computer"),
                                    onClick = onOpenHostPicker,
                                )
                            }
                        }
                    }
                }
            } else if (loading && settings == null) {
                item { HostLoadingCard(YuyuStrings.t("Loading host settings…")) }
            } else if (settings != null) {
                val cfg = settings!!

                // 1. 常规（默认智能体、会话标题、建议下一条、轻量模型、空闲释放）
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("General"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (hostUi.reportsDefaultAgent && hostUi.reportsDisabledAgents) {
                            val currentDefault = resolveDefaultAgentSetting(
                                defaultAgentId = hostUi.defaultAgentId,
                                defaultAgentUnset = hostUi.defaultAgentUnset,
                            )
                            val defaultAgentLabel = formatDefaultAgentSettingLabel(
                                setting = currentDefault,
                                agents = hostUi.agents,
                                lastUsedLabel = YuyuStrings.t("Last used"),
                                askLabel = YuyuStrings.t("Ask each time"),
                            )
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .alpha(if (isOnline && !hostUi.changingAccount) 1f else 0.5f)
                                    .clickable(enabled = isOnline && !hostUi.changingAccount) { showDefaultAgentDialog = true },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = YuyuStrings.t("Default agent"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.tf("Pre-selected when starting a new session on %@.", hostUi.name),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                Text(
                                    text = defaultAgentLabel,
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                            }
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                        }

                        HostSwitchRow(
                            title = YuyuStrings.t("Auto-generate session titles"),
                            subtitle = YuyuStrings.t("Use a fast background model to name new sessions"),
                            checked = cfg.general.sessionTitles,
                            enabled = isOnline,
                            onCheckedChange = { on ->
                                savePatch(
                                    key = "sessionTitles",
                                    patch = HostSettingsPatch().sessionTitles(on),
                                    optimistic = { cur -> cur.copy(general = cur.general.copy(sessionTitles = on)) },
                                )
                            },
                        )

                        cfg.general.promptSuggestions?.let { suggestOn ->
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Suggest the next message"),
                                subtitle = YuyuStrings.t(
                                    "After a turn, the empty box shows what you might say next. Tap the end button or swipe right to use it; press Tab on a hardware keyboard.",
                                ),
                                checked = suggestOn,
                                enabled = isOnline,
                                onCheckedChange = { on ->
                                    savePatch(
                                        key = "promptSuggestions",
                                        patch = HostSettingsPatch().promptSuggestions(on),
                                        optimistic = { cur -> cur.copy(general = cur.general.copy(promptSuggestions = on)) },
                                    )
                                },
                            )
                        }

                        cfg.general.lightModel?.let { lm ->
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            Text(text = YuyuStrings.t("Light tasks model"), style = YuyuType.facts, color = colors.ink2)
                            Spacer(Modifier.height(6.dp))
                            val lmMode = when (lm) {
                                HostSettings.LightModel.Small -> "small"
                                HostSettings.LightModel.Session -> "session"
                                is HostSettings.LightModel.Pinned -> "pinned"
                                is HostSettings.LightModel.Other -> lm.mode
                            }
                            YuyuSegmentedControl(
                                options = listOf(
                                    "small" to YuyuStrings.t("Small model"),
                                    "session" to YuyuStrings.t("Session"),
                                    "pinned" to YuyuStrings.t("Pinned model"),
                                ),
                                selected = lmMode,
                                onSelect = { picked ->
                                    if (!isOnline) return@YuyuSegmentedControl
                                    when (picked) {
                                        "small" -> savePatch(
                                            key = "lightModel",
                                            patch = HostSettingsPatch().lightModel(HostSettings.LightModel.Small),
                                            optimistic = { cur -> cur.copy(general = cur.general.copy(lightModel = HostSettings.LightModel.Small)) },
                                            onCommitted = { updated ->
                                                pinnedLightModel = pinnedLightModel.committed(updated.general.lightModel)
                                            },
                                        )
                                        "session" -> savePatch(
                                            key = "lightModel",
                                            patch = HostSettingsPatch().lightModel(HostSettings.LightModel.Session),
                                            optimistic = { cur -> cur.copy(general = cur.general.copy(lightModel = HostSettings.LightModel.Session)) },
                                            onCommitted = { updated ->
                                                pinnedLightModel = pinnedLightModel.committed(updated.general.lightModel)
                                            },
                                        )
                                        "pinned" -> {
                                            val defaultAgent = lightAgents.firstOrNull()?.agentId ?: "claude-code"
                                            val nextDraft = pinnedLightModel.selectDefaultAgent(defaultAgent)
                                            pinnedLightModel = nextDraft
                                            val effectiveModel = nextDraft.effectiveModelToSave
                                            val pinned = HostSettings.LightModel.Pinned(nextDraft.agentId, effectiveModel)
                                            if (pinned.model.isNotBlank()) {
                                                savePatch(
                                                    key = "lightModel",
                                                    patch = HostSettingsPatch().lightModel(pinned),
                                                    optimistic = { cur -> cur.copy(general = cur.general.copy(lightModel = pinned)) },
                                                    onPendingChange = { savingPinnedModel = it },
                                                    onCommitted = { updated ->
                                                        pinnedLightModel = pinnedLightModel.committed(updated.general.lightModel ?: pinned)
                                                    },
                                                )
                                            } else {
                                                settingsState = settingsState.begin("lightModel") { cur ->
                                                    cur?.copy(general = cur.general.copy(lightModel = HostSettings.LightModel.Pinned(nextDraft.agentId, "")))
                                                }.first
                                            }
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth().alpha(if (isOnline) 1f else 0.5f),
                            )
                            if (lmMode == "pinned") {
                                Spacer(Modifier.height(8.dp))
                                if (lightAgents.isNotEmpty()) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .horizontalScroll(rememberScrollState()),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        lightAgents.forEach { la ->
                                            MemoryScopeChip(
                                                label = la.name,
                                                selected = pinnedLightModel.agentId == la.agentId,
                                                onClick = { if (isOnline) pinnedLightModel = pinnedLightModel.selectAgent(la.agentId) },
                                            )
                                        }
                                    }
                                    Spacer(Modifier.height(6.dp))
                                }
                                val savedPinnedLabel = hostUi.formatModelChoiceLabel(
                                    pinnedLightModel.agentId,
                                    pinnedLightModel.savedModelForSelectedAgent,
                                )
                                if (savedPinnedLabel != null && savedPinnedLabel != pinnedLightModel.modelDraft.trim()) {
                                    Text(
                                        text = savedPinnedLabel,
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Spacer(Modifier.height(6.dp))
                                }
                                val effectiveModelToSave = pinnedLightModel.effectiveModelToSave
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    HostTextField(
                                        value = pinnedLightModel.modelDraft,
                                        onValueChange = { pinnedLightModel = pinnedLightModel.withDraft(it) },
                                        placeholder = YuyuStrings.t("Model ID (e.g. claude-haiku-4-5)"),
                                        mono = true,
                                        enabled = isOnline,
                                        modifier = Modifier.weight(1f),
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Save"),
                                        compact = true,
                                        enabled = isOnline && !savingPinnedModel && pinnedLightModel.canSave,
                                        onClick = {
                                            val pinned = HostSettings.LightModel.Pinned(pinnedLightModel.agentId, effectiveModelToSave)
                                            savePatch(
                                                key = "lightModel",
                                                patch = HostSettingsPatch().lightModel(pinned),
                                                optimistic = { cur -> cur.copy(general = cur.general.copy(lightModel = pinned)) },
                                                toast = YuyuStrings.t("Saved"),
                                                onPendingChange = { savingPinnedModel = it },
                                                onCommitted = { updated ->
                                                    pinnedLightModel = pinnedLightModel.committed(updated.general.lightModel ?: pinned)
                                                },
                                            )
                                        },
                                    )
                                }
                            }
                        }

                        // 空闲会话进程回收策略
                        cfg.idleSessions?.let { idle ->
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            Text(text = YuyuStrings.t("Release idle sessions"), style = YuyuType.facts, color = colors.ink2)
                            Spacer(Modifier.height(6.dp))
                            YuyuSegmentedControl(
                                options = listOf(
                                    "auto" to YuyuStrings.t("Auto"),
                                    "custom" to YuyuStrings.t("Custom"),
                                    "never" to YuyuStrings.t("Never"),
                                ),
                                selected = idle.release,
                                onSelect = { mode ->
                                    if (!isOnline) return@YuyuSegmentedControl
                                    val nextIdle = idle.copy(release = mode)
                                    savePatch(
                                        key = "idleSessions",
                                        patch = HostSettingsPatch().idleSessions(nextIdle, includeCompaction = false),
                                        optimistic = { cur -> cur.copy(idleSessions = nextIdle) },
                                    )
                                },
                                modifier = Modifier.fillMaxWidth().alpha(if (isOnline) 1f else 0.5f),
                            )
                            if (idle.release == "custom") {
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    text = YuyuStrings.tf("Out of view: %lldm · In view: %lldm", idle.outOfView, idle.inView),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                Spacer(Modifier.height(6.dp))
                                Row(
                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    HostSettings.IdleSessions.outOfViewMinutes.forEach { m ->
                                        MemoryScopeChip(
                                            label = YuyuStrings.tf("%lldm", m),
                                            selected = idle.outOfView == m,
                                            onClick = {
                                                if (!isOnline) return@MemoryScopeChip
                                                val nextIdle = idle.copy(outOfView = m)
                                                savePatch(
                                                    key = "idleSessions",
                                                    patch = HostSettingsPatch().idleSessions(nextIdle, includeCompaction = false),
                                                    optimistic = { cur -> cur.copy(idleSessions = nextIdle) },
                                                )
                                            },
                                        )
                                    }
                                }
                            }

                            // Idle session auto-compaction (gated on host support).
                            idle.compact?.takeIf { idle.supportsIdleCompaction }?.let { compactOn ->
                                Spacer(Modifier.height(12.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(12.dp))
                                HostSwitchRow(
                                    title = YuyuStrings.t("Compact context while idle"),
                                    subtitle = YuyuStrings.t(
                                        "Automatically compact idle sessions before their prompt cache expires to trim context without cold-cache resend costs.",
                                    ),
                                    checked = compactOn,
                                    enabled = isOnline,
                                    onCheckedChange = { on ->
                                        savePatch(
                                            key = "idleSessions.compact",
                                            patch = HostSettingsPatch().idleCompact(on),
                                            optimistic = { cur ->
                                                cur.copy(idleSessions = cur.idleSessions?.copy(compact = on))
                                            },
                                        )
                                    },
                                )
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = YuyuStrings.t(
                                        "Currently supported for Claude Code (1-hour prompt caches by default; 5-minute short caches are skipped unless enabled below). Google Antigravity threshold auto-compaction is configured on its own agent page and is unaffected.",
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )

                                if (compactOn) {
                                    idle.compactMinPercent?.let { minPercent ->
                                        Spacer(Modifier.height(12.dp))
                                        Text(
                                            text = YuyuStrings.t("Minimum context usage"),
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                        )
                                        Spacer(Modifier.height(2.dp))
                                        Text(
                                            text = YuyuStrings.t(
                                                "Only compact idle sessions once context usage reaches this percentage of the window.",
                                            ),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                        Spacer(Modifier.height(6.dp))
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .horizontalScroll(rememberScrollState())
                                                .alpha(if (isOnline) 1f else 0.5f),
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            HostSettings.IdleSessions.compactMinPercents.forEach { pct ->
                                                MemoryScopeChip(
                                                    label = "$pct%",
                                                    selected = minPercent == pct,
                                                    enabled = isOnline,
                                                    onClick = {
                                                        if (!isOnline || minPercent == pct) return@MemoryScopeChip
                                                        savePatch(
                                                            key = "idleSessions.compactMinPercent",
                                                            patch = HostSettingsPatch().idleCompactMinPercent(pct),
                                                            optimistic = { cur ->
                                                                cur.copy(idleSessions = cur.idleSessions?.copy(compactMinPercent = pct))
                                                            },
                                                        )
                                                    },
                                                )
                                            }
                                        }
                                    }

                                    idle.compactLeadMinutes?.let { leadMinutes ->
                                        Spacer(Modifier.height(12.dp))
                                        Text(
                                            text = YuyuStrings.t("Compact before cache expires"),
                                            style = YuyuType.facts,
                                            color = colors.ink2,
                                        )
                                        Spacer(Modifier.height(2.dp))
                                        Text(
                                            text = YuyuStrings.t(
                                                "How early before prompt cache expiration to run idle compaction.",
                                            ),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                        Spacer(Modifier.height(6.dp))
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .horizontalScroll(rememberScrollState())
                                                .alpha(if (isOnline) 1f else 0.5f),
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            HostSettings.IdleSessions.compactLeadMinutesOptions.forEach { mins ->
                                                MemoryScopeChip(
                                                    label = YuyuStrings.tf("%lld min", mins),
                                                    selected = leadMinutes == mins,
                                                    enabled = isOnline,
                                                    onClick = {
                                                        if (!isOnline || leadMinutes == mins) return@MemoryScopeChip
                                                        savePatch(
                                                            key = "idleSessions.compactLeadMinutes",
                                                            patch = HostSettingsPatch().idleCompactLeadMinutes(mins),
                                                            optimistic = { cur ->
                                                                cur.copy(idleSessions = cur.idleSessions?.copy(compactLeadMinutes = mins))
                                                            },
                                                        )
                                                    },
                                                )
                                            }
                                        }
                                    }

                                    idle.compactShortCache?.let { shortCache ->
                                        Spacer(Modifier.height(12.dp))
                                        HostSwitchRow(
                                            title = YuyuStrings.t("Include 5-minute short caches"),
                                            subtitle = YuyuStrings.t(
                                                "Also compact sessions using a 5-minute prompt cache. Off by default because short caches expire quickly.",
                                            ),
                                            checked = shortCache,
                                            enabled = isOnline,
                                            onCheckedChange = { on ->
                                                savePatch(
                                                    key = "idleSessions.compactShortCache",
                                                    patch = HostSettingsPatch().idleCompactShortCache(on),
                                                    optimistic = { cur ->
                                                        cur.copy(idleSessions = cur.idleSessions?.copy(compactShortCache = on))
                                                    },
                                                )
                                            },
                                        )
                                    }
                                }
                            }

                            // Independent Bot main chat idle compaction (shown only when host sends a boolean).
                            idle.compactBotMain?.let { compactBotMainOn ->
                                Spacer(Modifier.height(12.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(12.dp))
                                HostSwitchRow(
                                    title = YuyuStrings.t("Compact Bot main chat while idle"),
                                    subtitle = YuyuStrings.t(
                                        "Compacts once before the prompt cache expires so the next message uses less quota. Claude Code only.",
                                    ),
                                    checked = compactBotMainOn,
                                    enabled = isOnline,
                                    onCheckedChange = { on ->
                                        savePatch(
                                            key = "idleSessions.compactBotMain",
                                            patch = HostSettingsPatch().idleCompactBotMain(on),
                                            optimistic = { cur ->
                                                cur.copy(idleSessions = cur.idleSessions?.copy(compactBotMain = on))
                                            },
                                        )
                                    },
                                )
                            }
                        }

                        // The plan use that pauses the computer's routines, which is changed there.
                        cfg.general.routinePausePercent?.let { percent ->
                            val zh = YuyuStrings.isChinese()
                            Spacer(Modifier.height(12.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(12.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (zh) "定时任务用到多少就先停" else "Hold routines at",
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = if (zh) {
                                            "智能体的套餐额度用到这个数，它的定时任务就先停着，恢复后接着跑。请在 ${hostUi.name} 的设置中更改。"
                                        } else {
                                            "Once an agent has used this much of a plan limit, its routines go on hold until it resets. Change it in Settings on ${hostUi.name}."
                                        },
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                Text(text = "${percent.roundToInt()}%", style = YuyuType.facts, color = colors.ink2)
                            }
                        }
                    }
                }

                // 2. 终端 Shell 路径
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Terminal"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostTextField(
                            value = shellDraft,
                            onValueChange = { shellDraft = it },
                            placeholder = YuyuStrings.t("System default shell (e.g. /bin/zsh)"),
                            mono = true,
                            enabled = isOnline,
                        )
                        Spacer(Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Save shell"),
                                compact = true,
                                enabled = isOnline && !savingShell && shellDraft.trim().isNotEmpty(),
                                onClick = {
                                    if (!isOnline) return@YuyuButton
                                    val targetHost = host
                                    val ticket = requestGuard.beginSave()
                                    val nextShell = shellDraft.trim()
                                    val (nextState, token) = settingsState.begin("shell") { cur ->
                                        cur?.copy(terminal = cur.terminal.copy(shellPath = nextShell))
                                    }
                                    settingsState = nextState
                                    savingShell = true
                                    error = null
                                    scope.launch {
                                        try {
                                            settingsMutex.withLock {
                                                if (!requestGuard.isCurrentHost(ticket)) return@withLock
                                                runCatchingActive {
                                                    val updated = targetHost.client.setShellPath(nextShell)
                                                    if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                                    settingsState = settingsState.commit("shell", token, updated)
                                                    app.showToast(YuyuStrings.t("Shell path updated"))
                                                }.onFailure { err ->
                                                    if (!requestGuard.isCurrentHost(ticket)) return@onFailure
                                                    settingsState = settingsState.rollback("shell", token)
                                                    error = err.message
                                                }
                                            }
                                        } finally {
                                            if (requestGuard.isCurrentHost(ticket)) {
                                                savingShell = false
                                            }
                                        }
                                    }
                                },
                            )
                            if (!cfg.terminal.shellPath.isNullOrBlank()) {
                                YuyuButton(
                                    text = YuyuStrings.t("Use default"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = isOnline && !savingShell,
                                    onClick = {
                                        shellDraft = ""
                                        savePatch(
                                            key = "shell",
                                            patch = HostSettingsPatch().defaultShell(),
                                            optimistic = { cur -> cur.copy(terminal = cur.terminal.copy(shellPath = null)) },
                                            toast = YuyuStrings.t("Restored default shell"),
                                            onPendingChange = { savingShell = it },
                                        )
                                    },
                                )
                            }
                        }
                    }
                }

                // 3. 云、代理与远程
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Cloud, network & remote"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val proxyMode = when (cfg.proxy) {
                            HostSettings.Proxy.Environment -> "environment"
                            HostSettings.Proxy.Off -> "off"
                            is HostSettings.Proxy.Custom -> "custom"
                        }
                        val isCustomProxy = cfg.proxy is HostSettings.Proxy.Custom
                        Text(text = YuyuStrings.t("HTTP proxy"), style = YuyuType.facts, color = colors.ink2)
                        Spacer(Modifier.height(6.dp))
                        YuyuSegmentedControl(
                            options = listOf(
                                "environment" to YuyuStrings.t("Environment"),
                                "off" to YuyuStrings.t("No proxy"),
                                "custom" to YuyuStrings.t("Custom"),
                            ),
                            selected = proxyMode,
                            onSelect = { selectedMode ->
                                if (!isOnline) return@YuyuSegmentedControl
                                when (selectedMode) {
                                    "environment" -> {
                                        if (cfg.proxy !is HostSettings.Proxy.Environment) {
                                            savePatch(
                                                key = "proxy",
                                                patch = HostSettingsPatch().proxy(HostSettings.Proxy.Environment),
                                                optimistic = { cur -> cur.copy(proxy = HostSettings.Proxy.Environment) },
                                            )
                                        }
                                    }
                                    "off" -> {
                                        if (cfg.proxy !is HostSettings.Proxy.Off) {
                                            savePatch(
                                                key = "proxy",
                                                patch = HostSettingsPatch().proxy(HostSettings.Proxy.Off),
                                                optimistic = { cur -> cur.copy(proxy = HostSettings.Proxy.Off) },
                                            )
                                        }
                                    }
                                    "custom" -> {
                                        if (cfg.proxy !is HostSettings.Proxy.Custom) {
                                            settingsState = settingsState.begin("proxy") { cur ->
                                                val keepBrowser =
                                                    (cur?.proxy as? HostSettings.Proxy.Custom)?.applyToBrowser == true
                                                cur?.copy(
                                                    proxy = HostSettings.Proxy.Custom(
                                                        url = proxyUrlDraft,
                                                        noProxy = noProxyDraft,
                                                        applyToBrowser = keepBrowser,
                                                    ),
                                                )
                                            }.first
                                        }
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth().alpha(if (isOnline) 1f else 0.5f),
                        )
                        if (isCustomProxy) {
                            Spacer(Modifier.height(8.dp))
                            HostTextField(
                                value = proxyUrlDraft,
                                onValueChange = { proxyUrlDraft = it },
                                placeholder = "http://127.0.0.1:7890",
                                mono = true,
                                enabled = isOnline,
                            )
                            Spacer(Modifier.height(6.dp))
                            HostTextField(
                                value = noProxyDraft,
                                onValueChange = { noProxyDraft = it },
                                placeholder = YuyuStrings.t("NO_PROXY hosts (comma-separated)"),
                                mono = true,
                                enabled = isOnline,
                            )
                            Spacer(Modifier.height(8.dp))
                            YuyuButton(
                                text = YuyuStrings.t("Save proxy"),
                                compact = true,
                                enabled = isOnline && !savingProxy && proxyUrlDraft.trim().isNotEmpty(),
                                onClick = {
                                    val keepBrowser = (cfg.proxy as? HostSettings.Proxy.Custom)?.applyToBrowser == true
                                    val customProxy = HostSettings.Proxy.Custom(
                                        url = proxyUrlDraft.trim(),
                                        noProxy = noProxyDraft.trim(),
                                        applyToBrowser = keepBrowser,
                                    )
                                    savePatch(
                                        key = "proxy",
                                        patch = HostSettingsPatch().proxy(customProxy),
                                        optimistic = { cur -> cur.copy(proxy = customProxy) },
                                        toast = YuyuStrings.t("Proxy saved"),
                                        onPendingChange = { savingProxy = it },
                                    )
                                },
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        HostNavRow(
                            title = if (YuyuStrings.isChinese()) "远程与中继" else "Remote & Relay",
                            icon = YuyuIcon.Relay,
                            enabled = isOnline,
                            onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.RemoteAccess)) },
                        )
                        if (YuyuBrand.CLOUD_SYNC) {
                            HostCardDivider()
                            HostNavRow(
                                title = if (YuyuStrings.isChinese()) "云与同步" else "Cloud & Sync",
                                icon = YuyuIcon.Cloud,
                                enabled = isOnline,
                                onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.CloudSync)) },
                            )
                        }
                        HostCardDivider()
                        HostNavRow(
                            title = YuyuStrings.t("Sharing"),
                            icon = YuyuIcon.Share,
                            enabled = isOnline,
                            onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Sharing)) },
                        )
                        HostCardDivider()
                        HostNavRow(
                            title = YuyuStrings.t("Computer use"),
                            icon = YuyuIcon.Cursor,
                            value = if (cfg.effectiveComputerUse.enabled) YuyuStrings.t("On") else YuyuStrings.t("Off"),
                            enabled = isOnline,
                            onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.ComputerUse)) },
                        )
                    }
                }

                // 4. 记忆开关与入口
                memoryOv?.let { ov ->
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Memory"))
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            Box(modifier = Modifier.padding(14.dp)) {
                                HostSwitchRow(
                                    title = YuyuStrings.t("Enable host memory"),
                                    checked = ov.enabled,
                                    enabled = isOnline,
                                    onCheckedChange = { on ->
                                        if (!isOnline) return@HostSwitchRow
                                        val targetHost = host
                                        val ticket = requestGuard.beginSave()
                                        val (nextState, token) = memoryOvState.begin("memoryEnabled") { cur ->
                                            cur?.copy(enabled = on)
                                        }
                                        memoryOvState = nextState
                                        error = null
                                        scope.launch {
                                            memoryMutex.withLock {
                                                if (!requestGuard.isCurrentHost(ticket)) return@withLock
                                                runCatchingActive {
                                                    targetHost.client.setMemoryEnabled(on)
                                                    val updated = targetHost.client.memoryOverview()
                                                    if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                                    memoryOvState = memoryOvState.commit("memoryEnabled", token, updated)
                                                }.onFailure { err ->
                                                    if (!requestGuard.isCurrentHost(ticket)) return@onFailure
                                                    memoryOvState = memoryOvState.rollback("memoryEnabled", token)
                                                    error = err.message
                                                }
                                            }
                                        }
                                    },
                                )
                            }
                            HostCardDivider()
                            val allBuiltinCountsKnown = ov.layerStatus(MemoryLayer.GLOBAL).isBuiltin &&
                                ov.layerStatus(MemoryLayer.PROJECT).isBuiltin &&
                                ov.projects.none { it.countUnknown == true }
                            HostNavRow(
                                title = YuyuStrings.t("Browse & import memories"),
                                icon = YuyuIcon.Brain,
                                value = if (allBuiltinCountsKnown) {
                                    "${ov.global.size + ov.projects.sumOf { it.count }}"
                                } else null,
                                enabled = isOnline,
                                onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Memory)) },
                            )
                        }
                    }
                }

                // 5. 用量采集、同步、重导入与清空
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Usage tracking"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Read agent logs from computer"),
                            subtitle = YuyuStrings.t("Include terminal & external sessions in Usage stats"),
                            checked = cfg.usage.fromComputer,
                            enabled = isOnline,
                            onCheckedChange = { on ->
                                savePatch(
                                    key = "usageFromComputer",
                                    patch = HostSettingsPatch().usageFromComputer(on),
                                    optimistic = { cur -> cur.copy(usage = cur.usage.copy(fromComputer = on)) },
                                )
                            },
                        )
                        usageCfg?.let { st ->
                            Spacer(Modifier.height(8.dp))
                            val syncedText = st.syncedAt?.let { YuyuStrings.tf("Last synced %@", formatRelativeMs(it)) }
                                ?: YuyuStrings.t("Not synced yet")
                            Text(text = syncedText, style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuButton(
                                    text = YuyuStrings.t("Sync now"),
                                    icon = YuyuIcon.Refresh,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = isOnline,
                                    onClick = {
                                        if (!isOnline) return@YuyuButton
                                        val targetHost = host
                                        val ticket = requestGuard.beginSave()
                                        scope.launch {
                                            runCatchingActive {
                                                targetHost.client.syncUsage()
                                                if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                                app.showToast(YuyuStrings.t("Usage sync started"))
                                                val refreshed = runCatchingActive { targetHost.client.usageStatus() }.getOrNull()
                                                if (requestGuard.isCurrentHost(ticket)) {
                                                    usageCfg = refreshed
                                                }
                                            }.onFailure { err ->
                                                if (requestGuard.isCurrentHost(ticket)) error = err.message
                                            }
                                        }
                                    },
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Clear usage"),
                                    style = YuyuButtonStyle.Danger,
                                    compact = true,
                                    enabled = isOnline,
                                    onClick = { confirmClearUsage = true },
                                )
                            }
                            if (st.logs.isNotEmpty()) {
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(8.dp))
                                st.logs.forEach { log ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(vertical = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(text = log.agentId, style = YuyuType.facts, color = colors.ink)
                                            Text(
                                                text = YuyuStrings.tf("%lld records", log.rows),
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                            )
                                        }
                                        val request = hostUi.onlineEpoch?.let { UsageReimport(requestGuard.beginSave(), it, log) }
                                        YuyuButton(
                                            text = YuyuStrings.t("Re-import…"),
                                            style = YuyuButtonStyle.Ghost,
                                            compact = true,
                                            enabled = isOnline && request?.matches(requestGuard, hostUi.onlineEpoch, st) == true,
                                            onClick = { reimport = request },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // 6. Workflow 自动建议与并发上限
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Workflows"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        workflowCfg?.let { wf ->
                            HostSwitchRow(
                                title = YuyuStrings.t("Suggest workflows automatically"),
                                subtitle = YuyuStrings.t("Allow agents to propose multi-step workflows for large tasks"),
                                checked = wf.suggest,
                                enabled = isOnline,
                                onCheckedChange = { on ->
                                    if (!isOnline) return@HostSwitchRow
                                    val targetHost = host
                                    val ticket = requestGuard.beginSave()
                                    val (nextState, token) = workflowCfgState.begin("workflowSuggest") { cur ->
                                        cur?.copy(suggest = on)
                                    }
                                    workflowCfgState = nextState
                                    error = null
                                    scope.launch {
                                        workflowMutex.withLock {
                                            if (!requestGuard.isCurrentHost(ticket)) return@withLock
                                            runCatchingActive {
                                                val updated = targetHost.client.setWorkflowSettings(suggest = on)
                                                if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                                workflowCfgState = workflowCfgState.commit("workflowSuggest", token, updated)
                                            }.onFailure { err ->
                                                if (!requestGuard.isCurrentHost(ticket)) return@onFailure
                                                workflowCfgState = workflowCfgState.rollback("workflowSuggest", token)
                                                error = err.message
                                            }
                                        }
                                    }
                                },
                            )
                            if (wf.agents.isNotEmpty()) {
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(8.dp))
                                Text(text = YuyuStrings.t("Auto-pick eligible agents"), style = YuyuType.facts, color = colors.ink3)
                                Spacer(Modifier.height(6.dp))
                                wf.agents.forEach { ag ->
                                    val onToggleAutoPick: (Boolean) -> Unit = { on ->
                                        if (isOnline) {
                                            val targetHost = host
                                            val ticket = requestGuard.beginSave()
                                            val key = "workflowAutoPick:${ag.agentId}"
                                            val (nextState, token) = workflowCfgState.begin(key) { cur ->
                                                cur?.copy(
                                                    agents = cur.agents.map { item ->
                                                        if (item.agentId == ag.agentId) item.copy(allowed = on) else item
                                                    },
                                                )
                                            }
                                            workflowCfgState = nextState
                                            error = null
                                            scope.launch {
                                                workflowMutex.withLock {
                                                    if (!requestGuard.isCurrentHost(ticket)) return@withLock
                                                    runCatchingActive {
                                                        val updated = targetHost.client.setWorkflowSettings(
                                                            autoPick = mapOf(ag.agentId to on),
                                                        )
                                                        if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                                        workflowCfgState = workflowCfgState.commit(key, token, updated)
                                                    }.onFailure { err ->
                                                        if (!requestGuard.isCurrentHost(ticket)) return@onFailure
                                                        workflowCfgState = workflowCfgState.rollback(key, token)
                                                        error = err.message
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .kettuSwitchRow(
                                                checked = ag.allowed,
                                                enabled = isOnline,
                                                onCheckedChange = onToggleAutoPick,
                                            )
                                            .padding(vertical = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(text = ag.agentId, style = YuyuType.facts, color = colors.ink)
                                        YuyuSwitch(
                                            checked = ag.allowed,
                                            enabled = isOnline,
                                            onCheckedChange = onToggleAutoPick,
                                            decorative = true,
                                        )
                                    }
                                }
                            }
                        }
                        cfg.workflow?.let { wfLimit ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            Text(
                                text = YuyuStrings.tf("Max parallel working steps: %lld", wfLimit.maxWorkingSteps),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            Spacer(Modifier.height(6.dp))
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                HostSettings.Workflow.workingStepLimits.forEach { n ->
                                    MemoryScopeChip(
                                        label = n.toString(),
                                        selected = wfLimit.maxWorkingSteps == n,
                                        onClick = {
                                            if (!isOnline) return@MemoryScopeChip
                                            savePatch(
                                                key = "maxWorkingSteps",
                                                patch = HostSettingsPatch().maxWorkingSteps(n),
                                                optimistic = { cur ->
                                                    cur.copy(workflow = (cur.workflow ?: wfLimit).copy(maxWorkingSteps = n))
                                                },
                                            )
                                        },
                                    )
                                }
                            }
                        }
                    }
                }

                // 7. Git 与 Worktree
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Git & Worktrees"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Background git fetch"),
                            subtitle = YuyuStrings.t("Keep ahead/behind branch status up to date"),
                            checked = cfg.git.backgroundFetch,
                            enabled = isOnline,
                            onCheckedChange = { on ->
                                savePatch(
                                    key = "backgroundFetch",
                                    patch = HostSettingsPatch().backgroundFetch(on),
                                    optimistic = { cur -> cur.copy(git = cur.git.copy(backgroundFetch = on)) },
                                )
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostTextField(
                            value = worktreeRootDraft,
                            onValueChange = { worktreeRootDraft = it },
                            placeholder = YuyuStrings.t("Worktree root folder (blank = beside each project)"),
                            mono = true,
                            enabled = isOnline,
                        )
                        Spacer(Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Save worktree root"),
                                compact = true,
                                enabled = isOnline && !savingWorktreeRoot,
                                onClick = {
                                    val nextRoot = worktreeRootDraft.trim().ifBlank { null }
                                    savePatch(
                                        key = "worktreeRoot",
                                        patch = HostSettingsPatch().worktreeRoot(nextRoot),
                                        optimistic = { cur -> cur.copy(git = cur.git.copy(worktreeRoot = nextRoot)) },
                                        toast = YuyuStrings.t("Saved"),
                                        onPendingChange = { savingWorktreeRoot = it },
                                    )
                                },
                            )
                        }
                        gitTools?.let { gt ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = localizedGitToolsSummary(gt),
                                style = YuyuType.code,
                                color = colors.ink3,
                            )
                        }
                    }
                }

                // 7.5. Advanced Diagnostics & Debug Mode (1:1 parity with iOS HostDiagnosticsSections)
                item {
                    val targetHost = host
                    HostDiagnosticsSection(
                        app = app,
                        host = targetHost,
                        details = details ?: hostUi.hostDetails,
                        settings = cfg,
                        diagnostics = diagnostics ?: hostUi.diagnosticsStatus,
                        onSettingsUpdated = { updated ->
                            if (requestGuard.isCurrentHost(targetHost.id)) {
                                settingsState = settingsState.onServerSnapshot(updated)
                            }
                        },
                        onDiagnosticsUpdated = { updated ->
                            if (requestGuard.isCurrentHost(targetHost.id)) {
                                diagnostics = updated
                            }
                        },
                        onError = { msg ->
                            if (requestGuard.isCurrentHost(targetHost.id)) {
                                error = msg
                            }
                        },
                        onNavigate = onNavigate,
                        isOnline = isOnline,
                        isCurrentHost = { requestGuard.isCurrentHost(targetHost.id) },
                    )
                }

                // 8. 危险区：清空全部会话
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Danger zone"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                        SelectionContainer {
                            Text(
                                text = YuyuStrings.t("Permanently remove every Kettu session record from this computer. Project files on disk are not touched."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        YuyuButton(
                            text = YuyuStrings.t("Delete all sessions on this computer"),
                            icon = YuyuIcon.Trash,
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = isOnline && !deletingAllSessions,
                            onClick = { confirmRemoveAllSessions = true },
                        )
                    }
                }
            }
        }
    }

    if (showDefaultAgentDialog && settings != null) {
        val choices = hostUi.agents.filter { it.eligibleForDefault(hostUi.disabledAgentIds) }
        val currentDefault = resolveDefaultAgentSetting(
            defaultAgentId = hostUi.defaultAgentId,
            defaultAgentUnset = hostUi.defaultAgentUnset,
        )
        AlertDialog(
            onDismissRequest = { showDefaultAgentDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Default agent"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val entries: List<Pair<DefaultAgentSetting, String>> = listOfNotNull(
                        (DefaultAgentSetting.LastUsed to YuyuStrings.t("Last used"))
                            .takeIf { hostUi.defaultAgentUnset != null },
                        DefaultAgentSetting.Ask to YuyuStrings.t("Ask each time"),
                    ) + choices.map { DefaultAgentSetting.Agent(it.id) to ("${it.name} (${it.id})") }
                    entries.forEach { (option, label) ->
                        val picked = currentDefault == option
                        val agentId = (option as? DefaultAgentSetting.Agent)?.id
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (picked) colors.primaryBg else Color.Transparent)
                                .clickable {
                                    showDefaultAgentDialog = false
                                    val action = when (option) {
                                        DefaultAgentSetting.LastUsed -> AccountAction.LastUsed
                                        DefaultAgentSetting.Ask, is DefaultAgentSetting.Agent -> AccountAction.Default
                                    }
                                    val target = agentId?.let { id -> choices.firstOrNull { it.id == id } }
                                    if (agentId != null && target == null) return@clickable
                                    scope.launch {
                                        runCatching {
                                            host.changeAccount(action, target) {
                                                isActive && app.viewing(host, AppRoute.HostSettings(host.id))
                                            }
                                        }.onFailure {
                                            if (isActive) {
                                                host.refreshHostSettings()
                                                error = accountChangeError(it)
                                            }
                                        }
                                    }
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            if (agentId != null) {
                                AgentMark(agentId = agentId, size = 18.dp)
                            }
                            Text(
                                text = label,
                                style = YuyuType.rowTitle,
                                color = if (picked) colors.primaryInk else colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            if (picked) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showDefaultAgentDialog = false }) {
                    Text(YuyuStrings.t("Close"), color = colors.ink2)
                }
            },
        )
    }

    reimport?.let { request ->
        fun current(): Boolean = app.state.value.hosts.any { it === host } &&
            request.matches(requestGuard, host.state.value.onlineEpoch, usageCfg)

        UsageReimportDialog(
            agent = request.log.agentId,
            computer = hostUi.name,
            onDismiss = { reimport = null },
            onConfirm = {
                if (reimport === request && current()) {
                    reimport = null
                    scope.launch {
                        runCatchingActive {
                            if (!current()) return@runCatchingActive
                            val latest = host.client.usageStatus()
                            if (!current()) return@runCatchingActive
                            if (!request.matches(requestGuard, host.state.value.onlineEpoch, latest)) {
                                usageCfg = latest
                                app.showToast(YuyuStrings.t("The logs changed. Review them before re-importing."))
                                return@runCatchingActive
                            }
                            host.client.reimportUsage(request.log.agentId)
                            if (current()) app.showToast(YuyuStrings.t("Reimporting logs…"))
                        }.onFailure { err ->
                            if (current()) error = err.message
                        }
                    }
                }
            },
        )
    }

    if (confirmClearUsage) {
        AlertDialog(
            onDismissRequest = { confirmClearUsage = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Clear usage record?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("This clears Kettu's cached usage database on this computer."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClearUsage = false
                        if (!isOnline) return@TextButton
                        val targetHost = host
                        val ticket = requestGuard.beginSave()
                        scope.launch {
                            runCatchingActive {
                                targetHost.client.clearUsageRecord()
                                app.usageRecordCleared(targetHost)
                                if (!requestGuard.isCurrentHost(ticket)) return@runCatchingActive
                                app.showToast(YuyuStrings.t("Usage cleared"))
                                val refreshed = runCatchingActive { targetHost.client.usageStatus() }.getOrNull()
                                if (requestGuard.isCurrentHost(ticket)) {
                                    usageCfg = refreshed
                                }
                            }.onFailure { err ->
                                if (requestGuard.isCurrentHost(ticket)) error = err.message
                            }
                        }
                    },
                ) { Text(YuyuStrings.t("Clear"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearUsage = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (confirmRemoveAllSessions) {
        AlertDialog(
            onDismissRequest = { confirmRemoveAllSessions = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete all sessions?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("Every session on this computer will be deleted permanently. This cannot be undone."), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemoveAllSessions = false
                        if (!isOnline) return@TextButton
                        val targetHost = host
                        val ticket = requestGuard.beginSave()
                        deletingAllSessions = true
                        scope.launch {
                            try {
                                runCatchingActive {
                                    targetHost.client.removeAllSessions()
                                    targetHost.refreshAll()
                                    if (requestGuard.isCurrentHost(ticket)) {
                                        app.showToast(YuyuStrings.t("All sessions deleted"))
                                    }
                                }.onFailure { err ->
                                    if (requestGuard.isCurrentHost(ticket)) error = err.message
                                }
                            } finally {
                                if (requestGuard.isCurrentHost(ticket)) {
                                    deletingAllSessions = false
                                }
                            }
                        }
                    },
                ) { Text(YuyuStrings.t("Delete all"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemoveAllSessions = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

// ============================================================================
// 4. HostNotificationsScreen：主机端发往本机的推送通知偏好设置
// ============================================================================

internal fun formatDefaultAgentSettingLabel(
    setting: DefaultAgentSetting,
    agents: List<AgentStatus>,
    lastUsedLabel: String,
    askLabel: String,
): String = when (setting) {
    is DefaultAgentSetting.Agent ->
        agents.firstOrNull { it.id == setting.id }?.name?.takeIf { it.isNotBlank() } ?: setting.id
    DefaultAgentSetting.LastUsed -> lastUsedLabel
    DefaultAgentSetting.Ask -> askLabel
}

// Supported computers omit this choice until the device explicitly sets it.
internal fun NotificationChoices.planLimitsSwitch(hostVersion: String?): Boolean? =
    planLimits ?: if (isHostVersionKnownAtLeast(hostVersion, "0.2.14")) false else null

// 0.2.17 stored the preference with reminder scheduling disabled.
private val dormantExpiryVersion = Regex("""v?0\.2\.1[4-7](?:[-+][0-9A-Za-z.+-]+)?""")

internal fun NotificationChoices.subscriptionExpirySwitch(hostVersion: String?): Boolean? =
    subscriptionExpiry.takeUnless { dormantExpiryVersion.matches(hostVersion.orEmpty()) }

@Composable
fun HostNotificationsScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var state by remember(host.id) { mutableStateOf<NotificationsState?>(null) }
    var choicesState by remember(host.id) { mutableStateOf(OptimisticOverlayState(NotificationChoices())) }
    val choices = choicesState.effective
    var loading by remember(host.id) { mutableStateOf(true) }
    var unmutingSessionIds by remember(host.id) { mutableStateOf<Set<String>>(emptySet()) }
    val notificationsMutex = remember(host.id) { Mutex() }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var systemEnabled by remember { mutableStateOf(NotificationManagerCompat.from(context).areNotificationsEnabled()) }

    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        systemEnabled = granted || NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    suspend fun reload() {
        loading = true
        error = null
        val remote = host.remote
        if (remote == null) {
            loading = false
            return
        }
        runCatching {
            val loaded = if (subscriptionPlansEnabled) {
                notificationsMutex.withLock { remote.notifications() }
            } else remote.notifications()
            state = loaded
            choicesState = choicesState.reset(loaded.choices)
            host.rememberNotificationChoices(loaded.choices)
        }.onFailure { error = it.message ?: YuyuStrings.t("Notifications are not supported by this host") }
        loading = false
    }

    LaunchedEffect(host.id) { reload() }

    fun applyUpdate(
        key: String,
        update: NotificationsUpdate,
        applyOptimistic: (NotificationChoices) -> NotificationChoices,
        onPendingChange: ((Boolean) -> Unit)? = null,
    ) {
        val remote = host.remote
        if (remote == null) {
            choicesState = choicesState.reset(applyOptimistic(choicesState.effective))
            return
        }
        if (key == "subscriptionExpiry" && (loading || choicesState.isPending(key))) return
        val (nextState, token) = choicesState.begin(key, applyOptimistic)
        choicesState = nextState
        error = null
        onPendingChange?.invoke(true)
        scope.launch {
            try {
                notificationsMutex.withLock {
                    runCatching {
                        val updated = remote.setNotifications(update)
                        state = updated
                        choicesState = choicesState.commit(key, token, updated.choices)
                        host.rememberNotificationChoices(updated.choices)
                    }.onFailure { err ->
                        choicesState = choicesState.rollback(key, token)
                        error = if (key == "subscriptionExpiry") {
                            YuyuStrings.t("Could not save notification preferences")
                        } else err.message ?: YuyuStrings.t("Could not save notification preferences")
                    }
                }
            } finally {
                onPendingChange?.invoke(false)
            }
        }
    }

    val subscriptionExpiryVisible = subscriptionPlansEnabled &&
        choices.subscriptionExpirySwitch(hostUi.effectiveVersion) != null
    val masterOn = choices.isMasterAlertOn(subscriptionExpiryVisible)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Notifications"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading,
                    onClick = { scope.launch { reload() } },
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!systemEnabled) {
                item {
                    HostBanner(
                        text = YuyuStrings.t("Notifications are turned off for Kettu in Android system settings."),
                        icon = YuyuIcon.BellOff,
                        tone = "warn",
                        actionLabel = YuyuStrings.t("Enable"),
                        onAction = {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                            ) {
                                permLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else {
                                runCatching {
                                    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                                        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    }
                                    context.startActivity(intent)
                                }
                            }
                        },
                    )
                }
            }

            if (host.remote == null) {
                item {
                    HostBanner(
                        text = YuyuStrings.t("Demo host preview: notification toggles are local only."),
                        icon = YuyuIcon.Info,
                        tone = "neutral",
                    )
                }
            }

            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading && state == null && host.remote != null) {
                item { HostLoadingCard(YuyuStrings.t("Loading notification preferences…")) }
            } else {
                // 总开关
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Notifications from this computer"),
                            subtitle = if (state?.signedIn == false) {
                                YuyuStrings.t("Sign in to Kettu on this computer to receive push notifications.")
                            } else {
                                YuyuStrings.t("Deliver real-time alerts to this phone")
                            },
                            checked = masterOn,
                            onCheckedChange = { on ->
                                val prefsKey = "notifications.from.${host.id}"
                                val update = if (on) {
                                    val remembered = app.overviewPreferences
                                        .getStringSet(prefsKey, null)
                                        ?.toSet()
                                        .orEmpty()
                                    choices.masterOnUpdate(remembered)
                                } else {
                                    val remembered = choices.rememberedAlertKindsBeforeMasterOff()
                                    app.overviewPreferences
                                        .edit()
                                        .putStringSet(prefsKey, HashSet(remembered))
                                        .apply()
                                    choices.masterOffUpdate()
                                }
                                applyUpdate(
                                    key = "master",
                                    update = update,
                                    applyOptimistic = { cur -> cur.applying(update) },
                                )
                            },
                        )
                    }
                }

                // 通知事件分项开关
                item {
                    YuyuSectionHeader(title = YuyuStrings.t("Alert types"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        HostSwitchRow(
                            title = YuyuStrings.t("Permissions & questions"),
                            subtitle = YuyuStrings.t("When an agent pauses and needs your approval or answer"),
                            checked = choices.permission,
                            onCheckedChange = { on ->
                                applyUpdate(
                                    key = "permission",
                                    update = NotificationsUpdate(permission = on),
                                    applyOptimistic = { it.copy(permission = on) },
                                )
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Turn finished"),
                            subtitle = YuyuStrings.t("When an agent finishes replying"),
                            checked = choices.turnEnded,
                            onCheckedChange = { on ->
                                applyUpdate(
                                    key = "turnEnded",
                                    update = NotificationsUpdate(turnEnded = on),
                                    applyOptimistic = { it.copy(turnEnded = on) },
                                )
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Errors & failures"),
                            subtitle = YuyuStrings.t("When a turn fails or stops unexpectedly"),
                            checked = choices.errors,
                            onCheckedChange = { on ->
                                applyUpdate(
                                    key = "errors",
                                    update = NotificationsUpdate(errors = on),
                                    applyOptimistic = { it.copy(errors = on) },
                                )
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Routines"),
                            subtitle = YuyuStrings.t("Scheduled routine runs and reports"),
                            checked = choices.routines,
                            onCheckedChange = { on ->
                                applyUpdate(
                                    key = "routines",
                                    update = NotificationsUpdate(routines = on),
                                    applyOptimistic = { it.copy(routines = on) },
                                )
                            },
                        )

                        choices.tasks?.let { tasksOn ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Workflow tasks"),
                                subtitle = YuyuStrings.t("When a workflow step needs review or completes"),
                                checked = tasksOn,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "tasks",
                                        update = NotificationsUpdate(tasks = on),
                                        applyOptimistic = { it.copy(tasks = on) },
                                    )
                                },
                            )
                        }

                        choices.planLimitsSwitch(hostUi.effectiveVersion)?.let { limitsOn ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Plan limits"),
                                subtitle = YuyuStrings.t("When usage hits 90%, reaches limit, or resets"),
                                checked = limitsOn,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "planLimits",
                                        update = NotificationsUpdate(planLimits = on),
                                        applyOptimistic = { it.copy(planLimits = on) },
                                    )
                                },
                            )
                        }

                        if (subscriptionPlansEnabled) choices.subscriptionExpirySwitch(hostUi.effectiveVersion)?.let { enabled ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Subscription expiry"),
                                subtitle = YuyuStrings.t("When a plan stops or expires in 7 days or 1 day"),
                                checked = enabled,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "subscriptionExpiry",
                                        update = NotificationsUpdate(subscriptionExpiry = on),
                                        applyOptimistic = { it.copy(subscriptionExpiry = on) },
                                    )
                                },
                            )
                        }

                        choices.updates?.let { updatesOn ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Host updates"),
                                subtitle = YuyuStrings.t("When a new Kettu version is ready on this computer"),
                                checked = updatesOn,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "updates",
                                        update = NotificationsUpdate(updates = on),
                                        applyOptimistic = { it.copy(updates = on) },
                                    )
                                },
                            )
                        }

                        choices.device?.let { deviceOn ->
                            Spacer(Modifier.height(10.dp))
                            HostCardDivider(startIndent = 0.dp)
                            Spacer(Modifier.height(10.dp))
                            HostSwitchRow(
                                title = YuyuStrings.t("Devices"),
                                subtitle = YuyuStrings.t("A new device wants to connect"),
                                checked = deviceOn,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "device",
                                        update = NotificationsUpdate(device = on),
                                        applyOptimistic = { it.copy(device = on) },
                                    )
                                },
                            )
                        }
                    }
                }

                // 静音策略与预览细节
                item {
                    val screenless = hostUi.hostDetails?.remoteSwitch == false
                    YuyuSectionHeader(title = YuyuStrings.t("Delivery & privacy"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (screenless) {
                            Text(
                                text = YuyuStrings.tf(
                                    "%@ runs without a screen, so it can't tell when you're away from it. It sends what you pick as it happens.",
                                    hostUi.name,
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        } else {
                            HostSwitchRow(
                                title = YuyuStrings.t("Only when away from computer"),
                                subtitle = YuyuStrings.t("Stay quiet on this phone while you are actively using Kettu on the computer"),
                                checked = choices.onlyAway,
                                onCheckedChange = { on ->
                                    applyUpdate(
                                        key = "onlyAway",
                                        update = NotificationsUpdate(onlyAway = on),
                                        applyOptimistic = { it.copy(onlyAway = on) },
                                    )
                                },
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        HostCardDivider(startIndent = 0.dp)
                        Spacer(Modifier.height(10.dp))
                        HostSwitchRow(
                            title = YuyuStrings.t("Show message previews"),
                            subtitle = YuyuStrings.t("Include session title and request summary on the lock screen"),
                            checked = choices.details,
                            onCheckedChange = { on ->
                                applyUpdate(
                                    key = "details",
                                    update = NotificationsUpdate(details = on),
                                    applyOptimistic = { it.copy(details = on) },
                                )
                            },
                        )
                    }
                }

                // 已静音的会话管理（可见 Unmute 按钮，替代隐式滑动取消静音）
                if (choices.muted.isNotEmpty()) {
                    item {
                        YuyuSectionHeader(title = YuyuStrings.t("Muted sessions"), count = choices.muted.size)
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            choices.muted.forEachIndexed { idx, sid ->
                                if (idx > 0) {
                                    Spacer(Modifier.height(8.dp))
                                    HostCardDivider(startIndent = 0.dp)
                                    Spacer(Modifier.height(8.dp))
                                }
                                val summary = host.sessionSummary(sid)
                                val title = summary?.title?.takeIf { it.isNotBlank() } ?: sid
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    if (summary != null) {
                                        AgentMark(agentId = summary.agentId, size = 18.dp)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.BellOff, size = 16.dp, tint = colors.ink3)
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = title,
                                            style = YuyuType.facts,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        summary?.projectPath?.takeIf { it.isNotBlank() }?.let { path ->
                                            Text(
                                                text = path.substringAfterLast('/').substringAfterLast('\\').ifBlank { path },
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    YuyuButton(
                                        text = YuyuStrings.t("Unmute"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = sid !in unmutingSessionIds,
                                        onClick = {
                                            val next = choices.muted.filter { it != sid }
                                            applyUpdate(
                                                key = "muted:$sid",
                                                update = NotificationsUpdate(muted = next),
                                                applyOptimistic = { cur -> cur.copy(muted = cur.muted.filter { it != sid }) },
                                                onPendingChange = { pending ->
                                                    unmutingSessionIds = if (pending) {
                                                        unmutingSessionIds + sid
                                                    } else {
                                                        unmutingSessionIds - sid
                                                    }
                                                },
                                            )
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

// ============================================================================
// 共享辅助组件（仅本文件内部使用）
// ============================================================================

@Composable
internal fun HostSwitchRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    subtitle: String? = null,
    enabled: Boolean = true,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .kettuSwitchRow(
                checked = checked,
                enabled = enabled,
                onCheckedChange = onCheckedChange,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            if (!subtitle.isNullOrBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
            }
        }
        YuyuSwitch(checked = checked, onCheckedChange = onCheckedChange, enabled = enabled, decorative = true)
    }
}

/** Read-only On/Off indicator row for host-only remote access settings. */
@Composable
private fun HostReadOnlyStatusRow(
    title: String,
    on: Boolean,
    subtitle: String? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            if (!subtitle.isNullOrBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
            }
        }
        YuyuTag(
            text = if (on) YuyuStrings.t("On") else YuyuStrings.t("Off"),
            color = if (on) colors.success else colors.ink3,
            background = if (on) colors.successTint else colors.subtle,
        )
    }
}

/** Read-only label/value row for host-only configuration values such as port or relay mode. */
@Composable
internal fun HostReadOnlyValueRow(
    title: String,
    value: String,
    subtitle: String? = null,
    mono: Boolean = false,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            if (!subtitle.isNullOrBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
            }
        }
        Text(
            text = value,
            style = if (mono) YuyuType.code else YuyuType.facts,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun HostLoadingCard(text: String) {
    val colors = Palette.colors
    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            DotMatrix(size = 15.dp, color = colors.ink3)
            Text(text = text, style = YuyuType.facts, color = colors.ink2)
        }
    }
}

/** 将主机环境变量解析来源映射为双语文案。 */
private fun localizedEnvSource(source: String): String = when (source.lowercase(Locale.ROOT)) {
    "pending" -> YuyuStrings.t("Pending")
    "login-shell" -> YuyuStrings.t("Login shell")
    "inherited" -> YuyuStrings.t("Inherited")
    "fallback" -> YuyuStrings.t("Fallback")
    else -> source
}

/** 将远程访问状态码映射为双语标签。 */
private fun localizedRemoteState(state: String): String = when (state.lowercase(Locale.ROOT)) {
    "on" -> YuyuStrings.t("On")
    "off" -> YuyuStrings.t("Off")
    "starting" -> YuyuStrings.t("Starting")
    "failed" -> YuyuStrings.t("Failed")
    else -> state
}

/** 将中继连接状态码映射为双语文案。 */
private fun localizedRelayState(state: String): String = when (state.lowercase(Locale.ROOT)) {
    "connected" -> YuyuStrings.t("Connected")
    "connecting" -> YuyuStrings.t("Connecting…")
    "retrying" -> YuyuStrings.t("Retrying…")
    "conflict" -> YuyuStrings.t("Conflict")
    "refused" -> YuyuStrings.t("Refused")
    "failed" -> YuyuStrings.t("Failed")
    "off" -> YuyuStrings.t("Off")
    "signed_out" -> YuyuStrings.t("Signed out")
    else -> state
}

/** 将局域网直连监听失败原因映射为双语文案。 */
private fun localizedDirectFailReason(reason: String): String = when (reason.lowercase(Locale.ROOT)) {
    "port_in_use" -> YuyuStrings.t("port in use")
    "not_permitted" -> YuyuStrings.t("not permitted")
    "other" -> YuyuStrings.t("unknown error")
    else -> reason
}

/** 将自动更新不可用原因映射为双语文案。 */
private fun localizedUpdateOffReason(reason: String): String = when (reason.lowercase(Locale.ROOT)) {
    "unsupported" -> YuyuStrings.t("unsupported")
    "dev", "development" -> YuyuStrings.t("development build")
    "managed" -> YuyuStrings.t("managed install")
    "disabled" -> YuyuStrings.t("disabled")
    else -> reason
}

/** 将产物分享访问级别映射为双语标签。 */
private fun localizedShareAccess(access: ShareAccess): String = when (access) {
    ShareAccess.PUBLIC -> YuyuStrings.t("Public")
    ShareAccess.CODE -> YuyuStrings.t("Code")
    ShareAccess.PRIVATE -> YuyuStrings.t("Private")
}

/** 将智能体状态码映射为双语文案。 */
private fun localizedAgentState(state: String): String = when (state.lowercase(Locale.ROOT)) {
    "ready" -> YuyuStrings.t("Ready")
    "installed" -> YuyuStrings.t("Installed")
    "available" -> YuyuStrings.t("Available")
    "missing", "not_installed" -> YuyuStrings.t("Not installed")
    "disabled" -> YuyuStrings.t("Disabled")
    "error", "failed" -> YuyuStrings.t("Error")
    "installing" -> YuyuStrings.t("Installing…")
    "updating" -> YuyuStrings.t("Updating…")
    "running" -> YuyuStrings.t("Running")
    "idle" -> YuyuStrings.t("Idle")
    else -> state
}

/** 将多供应商凭据认证方式映射为双语文案。 */
private fun localizedCredentialMethod(method: String): String = when (method.lowercase(Locale.ROOT)) {
    "oauth" -> YuyuStrings.t("OAuth")
    "api-key", "api_key", "key" -> YuyuStrings.t("API key")
    "env" -> YuyuStrings.t("Environment")
    "keychain" -> YuyuStrings.t("Keychain")
    else -> method
}

/** 将自动压缩阈值单位映射为双语文案。 */
private fun localizedCompactUnit(unit: String): String = when (unit.lowercase(Locale.ROOT)) {
    "percent" -> YuyuStrings.t("percent")
    "tokens" -> YuyuStrings.t("tokens")
    "window" -> YuyuStrings.t("window")
    "trigger" -> YuyuStrings.t("trigger")
    "reserve" -> YuyuStrings.t("reserve")
    else -> unit
}

/** 将设备活动审计记录类型映射为双语文案。 */
private fun localizedDeviceActivityKind(kind: String): String = when (kind.lowercase(Locale.ROOT)) {
    "paired" -> YuyuStrings.t("Paired")
    "connected" -> YuyuStrings.t("Connected")
    "disconnected" -> YuyuStrings.t("Disconnected")
    "renamed" -> YuyuStrings.t("Renamed")
    "session", "session.start" -> YuyuStrings.t("Session")
    "terminal" -> YuyuStrings.t("Terminal")
    "permission" -> YuyuStrings.t("Permission")
    else -> kind
}

/** 将主机 Git 与 GitHub CLI 工具状态格式化为双语摘要。 */
private fun localizedGitToolsSummary(gt: GitTools): String {
    val gitState = if (gt.git.found) gt.git.version ?: YuyuStrings.t("Installed") else YuyuStrings.t("Not installed")
    val ghState = when (gt.gh.state) {
        GitTools.GitHub.State.NOT_INSTALLED -> YuyuStrings.t("Not installed")
        GitTools.GitHub.State.SIGNED_OUT -> YuyuStrings.t("Not signed in")
        GitTools.GitHub.State.READY -> YuyuStrings.t("Ready")
    }
    val ghAccount = gt.gh.account?.let { " ($it)" }.orEmpty()
    return "git: $gitState · gh: $ghState$ghAccount"
}

/** 主机远程访问页中「可被发现」只读行的展示信息。 */
internal data class HostDiscoverableStatusDisplay(
    val canDiscover: Boolean,
    val title: String,
    val subtitle: String,
)

/**
 * 根据主机中继模式（双中继 / 旧单中继）与开关状态，计算「可被发现」只读状态行的启用状态与准确说明文案。
 * 支持官方中继、自建中继以及双中继并行发现。
 */
internal fun resolveHostDiscoverableStatus(
    isDualRelay: Boolean,
    supportsOwnRelay: Boolean,
    officialOn: Boolean,
    ownOn: Boolean,
    currentChoice: HostSettings.RelayChoice,
): HostDiscoverableStatusDisplay {
    val officialActive = when {
        isDualRelay -> officialOn
        supportsOwnRelay -> currentChoice == HostSettings.RelayChoice.KETTU
        else -> officialOn
    }
    val ownActive = when {
        isDualRelay -> ownOn
        supportsOwnRelay -> currentChoice == HostSettings.RelayChoice.OWN
        else -> false
    }
    val canDiscover = officialActive || ownActive
    val (title, subtitle) = when {
        officialActive && ownActive -> YuyuStrings.t("Discoverable on relays") to
            YuyuStrings.t("Show this computer in Add a computer via your Kettu account or your own relay link.")
        ownActive -> YuyuStrings.t("Discoverable on your relay") to
            YuyuStrings.t("Show this computer in Add a computer on devices that have your relay link.")
        officialActive -> YuyuStrings.t("Discoverable on your account") to
            YuyuStrings.t("Show this computer in Add a computer on your other signed-in devices")
        else -> YuyuStrings.t("Discoverable on relays") to
            YuyuStrings.t("Turn on the Kettu relay or your own relay to make this computer discoverable.")
    }
    return HostDiscoverableStatusDisplay(
        canDiscover = canDiscover,
        title = title,
        subtitle = subtitle,
    )
}

/** Read-only guidance banner explaining that host-local remote access settings must be changed on the host. */
internal fun hostOnlyRemoteAccessGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "Remote access settings, device pairing, and device management can only be changed on %@ (for example with kettu pair).",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "Remote access settings, device pairing, and device management can only be changed on %@.",
        hostName,
    )
}

/** Read-only guidance banner for multi-relay, dual-relay, and legacy relay settings. */
internal fun hostOnlyRelayGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "Relay settings, routing policy, and self-hosted relays can only be changed on %@.",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "Relay settings, routing policy, and self-hosted relays can only be changed locally on %@ in Settings › Remote access.",
        hostName,
    )
}

/** Read-only guidance banner for direct LAN switches, port, and extra addresses. */
internal fun hostOnlyDirectGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "Direct connection switches, port, and extra addresses can only be changed on %@.",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "Direct connection switches, port, and extra addresses can only be changed locally on %@ in Settings › Remote access.",
        hostName,
    )
}

/** Read-only guidance banner below Paired devices explaining how to add or remove other devices on the host. */
internal fun hostOnlyDevicesGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "To add or remove other devices, run kettu pair or manage devices on %@.",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "To add or remove other devices, open Settings › Remote access on %@.",
        hostName,
    )
}

/** Read-only guidance banner shown in PairedDeviceSheet when viewing another paired device. */
internal fun hostOnlyRemoveOtherDeviceGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "Manage or remove other devices on %@ using the kettu CLI.",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "Other devices can only be removed on %@.",
        hostName,
    )
}

/** Read-only guidance banner explaining that resetting remote access must be performed on the host. */
internal fun hostOnlyResetGuidance(hostName: String, isDaemon: Boolean): String = if (isDaemon) {
    YuyuStrings.tf(
        "Resetting remote access can only be done directly on %@.",
        hostName,
    )
} else {
    YuyuStrings.tf(
        "Resetting remote access can only be done locally on %@ in Settings › Remote access.",
        hostName,
    )
}

/** Applies a start-mode pick only when it differs from [currentMode], avoiding redundant writes. */
internal fun applyStartModeSelection(
    currentMode: String?,
    chosenValue: String?,
    onApply: () -> Unit,
) {
    if (chosenValue == currentMode) return
    onApply()
}
