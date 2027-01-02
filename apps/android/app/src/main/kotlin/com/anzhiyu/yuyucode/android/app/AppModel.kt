package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateMapOf
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.PendingBotShareDeliveryResult
import com.anzhiyu.yuyucode.android.share.PendingBotShareDispatcher
import com.anzhiyu.yuyucode.android.share.PendingBotShareStore
import com.anzhiyu.yuyucode.android.share.SubmitBotShareOutcome
import com.anzhiyu.yuyucode.android.share.discard
import com.anzhiyu.yuyucode.android.share.isAmbiguousPostSendError
import com.anzhiyu.yuyucode.android.share.isTransientShareError
import com.anzhiyu.yuyucode.android.share.promoteToPersistentShareCopy
import com.anzhiyu.yuyucode.android.share.readPrepared
import com.anzhiyu.yuyucode.android.ui.session.createImageThumbnailDataUrl
import com.anzhiyu.yuyucode.android.ui.session.sessionBlobCache
import com.anzhiyu.yuyucode.kit.client.addAttachment
import com.anzhiyu.yuyucode.kit.client.genUiSaveState
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiSaveResult
import com.anzhiyu.yuyucode.kit.model.GenUiState
import com.anzhiyu.yuyucode.kit.model.GenUiStateDraftStore
import com.anzhiyu.yuyucode.kit.model.classifyGenUiSaveFailure
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost
import com.anzhiyu.yuyucode.kit.model.ThreadReadAhead
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.android.system.AndroidSecureStore
import com.anzhiyu.yuyucode.android.system.ApkInstallController
import com.anzhiyu.yuyucode.android.system.AppIconSwitcher
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.AppUpdateController
import com.anzhiyu.yuyucode.android.system.BackgroundTaskHold
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.system.BotReplyCatchUpTracker
import com.anzhiyu.yuyucode.android.system.BotWorkKeepAliveCounts
import com.anzhiyu.yuyucode.android.system.CachedPendingApproval
import com.anzhiyu.yuyucode.android.system.CrashReports
import com.anzhiyu.yuyucode.android.system.KeepAlivePolicy
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import com.anzhiyu.yuyucode.android.system.YuyuKeepAliveService
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import com.anzhiyu.yuyucode.android.system.LivePendingApproval
import com.anzhiyu.yuyucode.android.system.loadedPermissions
import com.anzhiyu.yuyucode.android.system.LiveSessionDigest
import com.anzhiyu.yuyucode.android.system.LiveSessionSnapshot
import com.anzhiyu.yuyucode.android.system.LiveUpdateMarkdown
import com.anzhiyu.yuyucode.android.system.LiveUpdateReducer
import com.anzhiyu.yuyucode.android.system.LiveUpdateState
import com.anzhiyu.yuyucode.android.system.LiveUpdatesController
import com.anzhiyu.yuyucode.android.system.NoticeWords
import com.anzhiyu.yuyucode.android.system.NotificationActionReceiver
import com.anzhiyu.yuyucode.android.system.NotificationReplySupport
import com.anzhiyu.yuyucode.android.system.PendingWidgetApprovalCache
import com.anzhiyu.yuyucode.android.system.SharedPreferencesBotReplyCatchUpStore
import com.anzhiyu.yuyucode.android.system.WebRtcPeerSystem
import com.anzhiyu.yuyucode.android.theme.AppearanceMode
import com.anzhiyu.yuyucode.android.theme.TextSizeStep
import com.anzhiyu.yuyucode.android.theme.ThemeSoundManager
import com.anzhiyu.yuyucode.android.theme.ThemeStore
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatarRegistry
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarRegistry
import com.anzhiyu.yuyucode.android.ui.common.YuyuToast
import com.anzhiyu.yuyucode.android.ui.common.SiteIconRegistry
import com.anzhiyu.yuyucode.android.ui.common.isDecodableAvatarImage
import com.anzhiyu.yuyucode.android.ui.files.FilePreviewKind
import com.anzhiyu.yuyucode.android.ui.files.FilePreviewPreferencesBackend
import com.anzhiyu.yuyucode.android.ui.files.FilePreviewPreferencesStore
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.tasks.TaskScreenStateBackend
import com.anzhiyu.yuyucode.android.ui.tasks.TaskScreenStateStore
import com.anzhiyu.yuyucode.kit.model.planUnavailable
import com.anzhiyu.yuyucode.kit.model.subscriptionPlansEnabled
import com.anzhiyu.yuyucode.android.widget.WidgetPlanHostInput
import com.anzhiyu.yuyucode.android.widget.WidgetRequest
import com.anzhiyu.yuyucode.android.widget.WidgetSessionItem
import com.anzhiyu.yuyucode.android.widget.WidgetSessionsSnapshot
import com.anzhiyu.yuyucode.android.widget.WidgetSnapshotStore
import com.anzhiyu.yuyucode.android.widget.buildWidgetPlanHostInput
import com.anzhiyu.yuyucode.android.ui.bots.BotRenameStore
import com.anzhiyu.yuyucode.android.ui.files.FileEditorDraftStore
import com.anzhiyu.yuyucode.android.ui.newsession.AndroidNewSessionAttachmentStorage
import com.anzhiyu.yuyucode.android.ui.session.ThreadMediaCache
import com.anzhiyu.yuyucode.android.widget.carryInvalidations
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionDrafts
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineCreation
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineTextDrafts
import com.anzhiyu.yuyucode.android.widget.resolveWidgetRequest
import com.anzhiyu.yuyucode.kit.account.AccountAvatarStore
import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.AccountNotSignedInException
import com.anzhiyu.yuyucode.kit.account.DaemonReapproval
import com.anzhiyu.yuyucode.kit.remote.PairingException.Handoff
import com.anzhiyu.yuyucode.kit.remote.PairingException.Handoff.Problem
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.AccountNetworkException
import com.anzhiyu.yuyucode.kit.account.DaemonApproval
import com.anzhiyu.yuyucode.kit.account.DaemonDelegationMode
import com.anzhiyu.yuyucode.kit.account.RenewalTrouble
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.account.SignInBrowser
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.CertificateProbeResult
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressGuard
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.InstanceCertificateProbe
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator
import com.anzhiyu.yuyucode.kit.instance.ManagedInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.client.AccountAttachResult
import com.anzhiyu.yuyucode.kit.client.BenchThread
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.accountAttach
import com.anzhiyu.yuyucode.kit.client.outline
import com.anzhiyu.yuyucode.kit.client.sessionOutputs
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.CachedLists
import com.anzhiyu.yuyucode.kit.model.ComposerPreferences
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.NoProject
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftStore
import com.anzhiyu.yuyucode.kit.model.ExternalNavRoute
import com.anzhiyu.yuyucode.kit.model.ExternalNavTab
import com.anzhiyu.yuyucode.kit.model.ExternalNavigationAction
import com.anzhiyu.yuyucode.kit.model.ExternalNavigationPlanner
import com.anzhiyu.yuyucode.kit.model.ExternalSessionContext
import com.anzhiyu.yuyucode.kit.model.ExternalShortcutDestination
import com.anzhiyu.yuyucode.kit.model.ExternalShortcutPlan
import com.anzhiyu.yuyucode.kit.model.HomeDisplayStorageKeys
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort
import com.anzhiyu.yuyucode.kit.model.HomeProjectStyle
import com.anzhiyu.yuyucode.kit.model.HomeSequenceOrder
import com.anzhiyu.yuyucode.kit.model.homeProjectFoldKey
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostThemes
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.ProviderImportLink
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.PlanLimitDisplayMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopImageFiles
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RunningSendMode
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.SiteIconStore
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import com.anzhiyu.yuyucode.kit.model.waitsForTasks
import com.anzhiyu.yuyucode.kit.model.work
import com.anzhiyu.yuyucode.kit.push.AgentAttention
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.TaskAttention
import com.anzhiyu.yuyucode.kit.remote.ACCOUNT_ATTACH_FEATURE
import com.anzhiyu.yuyucode.kit.remote.AccountComputer
import com.anzhiyu.yuyucode.kit.remote.AccountHosts
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.DeviceKeyStore
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.Discovery
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.ListedRegion
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.OkHttpRelaySocket
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.OwnRelayHosts
import com.anzhiyu.yuyucode.kit.remote.P2PPeerSystem
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.ShortPairingCode
import com.anzhiyu.yuyucode.kit.remote.PairingDevice
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.PairingRollbackOutcome
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.remote.Welcome
import com.anzhiyu.yuyucode.kit.teams.HostedTeamGate
import com.anzhiyu.yuyucode.kit.teams.TeamInvitation
import com.anzhiyu.yuyucode.kit.teams.ScannedDevice
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.voice.VoiceInputSecretStore
import com.anzhiyu.yuyucode.kit.voice.VolcenginePolishOptions
import com.anzhiyu.yuyucode.kit.push.PushHosts
import com.anzhiyu.yuyucode.kit.push.PushNotice
import com.anzhiyu.yuyucode.kit.push.PushPresentation
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import java.io.File
import java.util.Locale

/** 应用顶层阶段：首次引导或主界面。 */
enum class AppPhase { Welcome, Main }

/** Home 分组方式（按状态或按项目）。 */
enum class HomeGroupMode { Status, Project }

/** 跨应用全局状态快照。 */
@Immutable
data class AppUiState(
    val phase: AppPhase = AppPhase.Welcome,
    val section: AppSection = AppSection.Sessions,
    val hostFilter: String? = null,
    val computerMenuOpen: Boolean = false,
    val homeGroupMode: HomeGroupMode = HomeGroupMode.Status,
    val showFinishedSubAgents: Boolean = false,
    val foldedParents: Set<String> = emptySet(),
    /** 首页分组等折叠状态映射（主机组键为 `host:$hostId`，展开树项目键为 `project:$hostId/$path`）。 */
    val homeFolds: Map<String, Boolean> = emptyMap(),
    /** 本机保存的主机自定义顺序（仅影响当前设备上的展示顺序，不回写远端主机）。 */
    val hostOrder: List<String> = emptyList(),
    /** 首页项目布局偏好：按电脑分组（默认）或平铺列表。 */
    val homeProjectLayout: HomeProjectLayout = HomeProjectLayout.COMPUTER,
    /** 首页项目浏览样式偏好：两层项目列表（默认）或桌面同款展开树。 */
    val homeProjectStyle: HomeProjectStyle = HomeProjectStyle.DRILLDOWN,
    /** 首页项目排序偏好：自定义拖拽（默认）、最近活跃或按名称。 */
    val homeProjectSort: HomeProjectSort = HomeProjectSort.CUSTOM,
    /** 首页是否显示尚无任何会话的空项目（默认开启）。 */
    val homeShowEmptyProjects: Boolean = true,
    /** 首页是否显示顶部 Bots 区块的显式偏好：`null` 为默认自动态（有 Bot 显示、0 个 Bot 不占位）。 */
    val homeShowBots: Boolean? = null,
    /** 平铺模式下本机保存的跨主机项目自定义拖拽顺序（key 为 `hostId/projectPath` 或 `hostId/:none`）。 */
    val homeFlatProjectOrder: List<String> = emptyList(),
    val pinnedBots: Set<String> = emptySet(),
    val botSortMode: BotSortMode = BotSortMode.LastConversation,
    /**
     * Bot keys (`"$hostId/$botId"`) in this device's own order, which says how several computers' Bots
     * mix on Home. Each computer keeps the order of its own; this is all there is for one that does not.
     */
    val homeBotOrder: List<String> = emptyList(),
    /** Per-device manual Bot chat orders keyed by `"$hostId/$botId"`. */
    val botChatOrders: Map<String, BotChatOrder> = emptyMap(),
    val localMode: Boolean = false,
    val relayEnabled: Boolean = true,
    val preferredRelay: RelayPreference = RelayPreference.Automatic,
    val officialNodesOnly: Boolean = false,
    /** 本机加密保存的自建中继发现配置非敏感摘要（免登录可用，绝不含完整密钥）。 */
    val ownRelayDiscovery: OwnRelayDiscoverySummary? = null,
    /** All saved independent self-hosted relay discovery summaries (0..8). */
    val ownRelayDiscoveries: List<OwnRelayDiscoverySummary> = listOfNotNull(ownRelayDiscovery),
    val appearance: AppearanceMode = AppearanceMode.System,
    val textSizeStep: TextSizeStep? = null,
    val showTabBarLabels: Boolean = false,
    val language: String = "system",
    val languageVersion: Int = 0,
    val appIcon: YuyuAppIcon = YuyuAppIcon.Default,
    val chosenDeviceName: String? = null,
    val planLimitDisplayMode: PlanLimitDisplayMode = PlanLimitDisplayMode.USED,
    val returnToSend: Boolean = false,
    val runningSendMode: RunningSendMode = RunningSendMode.QUEUE,
    val toast: YuyuToast? = null,
    val starDismissed: Boolean = false,
    val pendingAuthConfirmUrl: String? = null,
    /** Opens the scanner over onboarding without carrying pairing material. */
    val scannerRequest: Long? = null,
    val hosts: List<HostModel> = emptyList(),
    val visibleHostsInitialized: Boolean = false,
    val otherAccountHostCount: Int = 0,
    val activeInstance: ServerInstance = ServerInstance.official(),
    val instances: List<ServerInstance> = listOf(ServerInstance.official()),
    val instancePolicy: EffectiveInstancePolicy = InstancePolicyEvaluator.evaluate(
        instance = ServerInstance.official(),
        clientVersion = InstanceManager.effectiveClientVersion(),
        nowMs = 0L,
    ),
    val pendingCertificateChange: PendingCertificateChange? = null,
    /** This device's management settings, or null when nobody manages it. */
    val managedPolicy: ManagedInstancePolicy? = null,
) {
    /** 查询首页指定折叠键当前是否处于展开状态（未记录时采用 [defaultOpen]）。 */
    fun isHomeFoldOpen(key: String, defaultOpen: Boolean = true): Boolean = homeFolds[key] ?: defaultOpen
}

/** Contextual navigation replacement dispatched by [ExternalNavigationPlanner]. */
data class ExternalNavCommand(
    val id: Long = System.nanoTime(),
    val section: AppSection,
    val stack: List<AppRoute>,
    val needsBackfill: Boolean = false,
)

/** The account's computers with their state, and what the relay said of them. */
data class AccountComputerList(val rows: List<AccountComputer>, val relay: AccountHosts)

internal fun readAheadForegroundEligible(
    inForeground: Boolean,
    locked: Boolean,
    obscured: Boolean,
): Boolean = inForeground && !locked && !obscured

internal fun readAheadNetworkState(
    hasNotMetered: Boolean?,
    hasNotRoaming: Boolean = true,
    restrictBackgroundStatus: Int = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
    networkHandle: Long,
): ThreadReadAhead.Network? {
    if (hasNotMetered == null) return null
    val isExpensive = !hasNotMetered || !hasNotRoaming
    val isConstrained = isExpensive &&
        restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
    return ThreadReadAhead.Network(
        isExpensive = isExpensive,
        isConstrained = isConstrained,
        identity = networkHandle.toString(),
    )
}

/**
 * Caches the computed read-ahead network policy and deduplicates noisy capability callbacks
 * (such as Wi-Fi RSSI or bandwidth fluctuations) so hosts are notified only when the policy
 * actually changes or a real network transition occurs.
 */
internal class ReadAheadNetworkTracker(initial: ThreadReadAhead.Network? = null) {
    @Volatile
    var current: ThreadReadAhead.Network? = initial
        private set

    enum class Action {
        NONE,
        UPDATE_ELIGIBILITY,
        NETWORK_CHANGED,
    }

    @Synchronized
    fun onNetworkTransition(
        next: ThreadReadAhead.Network?,
        transition: NetworkTransitionFilter.Transition,
    ): Action {
        val changed = next != current
        current = next
        return when {
            transition != NetworkTransitionFilter.Transition.NONE -> Action.NETWORK_CHANGED
            changed -> Action.UPDATE_ELIGIBILITY
            else -> Action.NONE
        }
    }

    @Synchronized
    fun onDataSaverChanged(next: ThreadReadAhead.Network?): Action {
        if (next == current) return Action.NONE
        current = next
        return Action.UPDATE_ELIGIBILITY
    }
}

/**
 * Kettu Android 全局根状态管理器（1:1 复刻 iOS AppModel.swift）。
 * 统一管理多台主机连接、账号与中继、本地离线缓存、生物识别锁、通知/小组件联动与所有持久化设置。
 */
@Stable
class AppModel(val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal val genUiDrafts = GenUiStateDraftStore(
        scope = scope,
        isHostOnline = { hostId -> hostModels[hostId]?.isOnline == true },
        saveState = { key, state -> saveGenUiDraftState(key, state) },
    )
    internal val botRename = BotRenameStore()
    /** Session-only "Show all" toggles for Home sections and dispatched batches (cleared on app restart). */
    internal val homeShowAllKeys = mutableStateMapOf<String, Boolean>()
    private val prefs = context.getSharedPreferences("kettu_app_prefs", Context.MODE_PRIVATE)
        .also(ReadingStore::bind)
    internal val newSessionWorkspaces = NewSessionWorkspaces(
        read = { prefs.getStringSet(KEY_NEW_SESSION_WORKSPACES, emptySet())?.toSet() ?: emptySet() },
        write = { keys -> prefs.edit().putStringSet(KEY_NEW_SESSION_WORKSPACES, HashSet(keys)).apply() },
    )
    private val botPrefsStore = BotPreferencesStore(
        object : BotPreferencesBackend {
            override fun readPinnedBots(): Set<String> =
                prefs.getStringSet(KEY_PINNED_BOTS, emptySet())?.toSet() ?: emptySet()

            override fun writePinnedBots(keys: Set<String>) {
                prefs.edit().putStringSet(KEY_PINNED_BOTS, HashSet(keys)).apply()
            }

            override fun readSortMode(): String? = prefs.getString(KEY_BOT_SORT_MODE, null)

            override fun writeSortMode(rawValue: String) {
                prefs.edit().putString(KEY_BOT_SORT_MODE, rawValue).apply()
            }
        },
    )
    private val filePreviewPrefs = FilePreviewPreferencesStore(
        object : FilePreviewPreferencesBackend {
            override fun readBoolean(key: String, defaultValue: Boolean): Boolean =
                prefs.getBoolean(key, defaultValue)

            override fun writeBoolean(key: String, value: Boolean) {
                prefs.edit().putBoolean(key, value).apply()
            }
        },
    )
    val taskScreenState = TaskScreenStateStore(
        object : TaskScreenStateBackend {
            override fun readDefaultViewMode(): String? = prefs.getString(KEY_TASK_DEFAULT_VIEW_MODE, null)

            override fun writeDefaultViewMode(rawValue: String) {
                prefs.edit().putString(KEY_TASK_DEFAULT_VIEW_MODE, rawValue).apply()
            }

            override fun readTaskViewModes(): Map<String, String> {
                val raw = prefs.getString(KEY_TASK_VIEW_MODES, null) ?: return emptyMap()
                return runCatching { YuyuJson.decodeFromString<Map<String, String>>(raw) }
                    .getOrDefault(emptyMap())
            }

            override fun writeTaskViewModes(modes: Map<String, String>) {
                prefs.edit().putString(KEY_TASK_VIEW_MODES, YuyuJson.encodeToString(modes)).apply()
            }
        },
    )
    val crashReports = CrashReports(context)
    val instanceManager = InstanceManager(
        context = context,
        scope = scope,
        chosenDeviceNameProvider = { prefs.getString("chosenDeviceName", null) },
        initialRelayPreferenceProvider = {
            RelayPreference.fromRawValue(prefs.getString("preferredRelay", null)).normalizeOfficialOnly()
        },
        initialOfficialOnlyProvider = { prefs.getBoolean("officialNodesOnly", false) },
        resetVoiceEngine = { prefs.edit(commit = true) { remove(KEY_VOICE_VOLCENGINE) } },
        onCertificateChanged = { change -> reportCertificateChange(change) },
        onSignInPolicy = ::onSignInPolicy,
        log = { line -> crashReports.log("account", line) },
    )

    @Volatile
    private var activeScope: InstanceScope = instanceManager.createScope(instanceManager.initialActiveInstance())

    internal val teams = AppTeams(scope = scope, prefs = prefs, inUse = { activeScope.teams ?: instanceManager.hostedTeams?.active })
    internal val hostedTeams = HostedTeams(scope, prefs, instanceManager, teams).also { instanceManager.hostedTeams = it }
    internal val teamsVisible get() = YuyuBrand.TEAM_INSTANCES || hostedTeams.visible
    internal val acceptsTeamInvite get() = YuyuBrand.TEAM_INSTANCES ||
        HostedTeamGate.acceptsInvite(account.status.value is AccountStatus.SignedIn, teams.invitation.isLink)

    private val acceptsTeamLink get() = YuyuBrand.TEAM_INSTANCES || YuyuBrand.HOSTED_TEAMS

    val secureStore: AndroidSecureStore get() = activeScope.secureStore
    /** Device-only Volcengine credentials. This value is never part of AppUiState or sync. */
    val voiceSecrets: VoiceInputSecretStore get() = activeScope.voiceSecrets
    val ownRelayDiscoveryStore: OwnRelayDiscoveryStore get() = activeScope.ownRelayDiscoveryStore
    val deviceKeyStore: DeviceKeyStore get() = activeScope.deviceKeyStore
    val knownHostStore: KnownHostStore get() = activeScope.knownHostStore

    // Cost can change without a handoff. Active desktop viewers read the latest policy on receipt.
    private val desktopCostSignals = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    internal val desktopCostChanges = desktopCostSignals.asSharedFlow()

    private val readAheadNetworkTracker = ReadAheadNetworkTracker()

    internal val readAheadNetwork: ThreadReadAhead.Network?
        get() = readAheadNetworkTracker.current

    internal fun hasAwaitedHostRequest(): Boolean = hostModels.values.any { it.hasAwaitedUserRequest() }

    internal fun isAppInForegroundForReadAhead(): Boolean = readAheadForegroundEligible(
        inForeground = foregroundState.isInForeground(),
        locked = lock.locked.value,
        obscured = lock.obscured.value,
    )

    internal fun updateReadAheadEligibility() {
        hostModels.values.toList().forEach { it.updateReadAheadEligibility() }
    }

    internal fun notifyReadAheadNetworkChanged() {
        hostModels.values.toList().forEach { it.onNetworkChanged() }
    }

    internal val fileEditorDrafts: FileEditorDraftStore get() = activeScope.fileEditorDrafts
    val deviceCache: DeviceCache get() = activeScope.deviceCache
    internal val usageCache get() = activeScope.usageCache

    internal fun usageRecordCleared(host: HostModel) {
        if (hostModels[host.id] !== host) return
        deviceCache.clearUsage(host.id)
        activeScope.resetUsage(host.id)
    }

    val drafts: DraftStore get() = activeScope.drafts
    internal val routineDrafts: RoutineTextDrafts get() = activeScope.routineDrafts

    /** Sends a new routine, which goes on when its page is left. [state] is what the page showed. */
    internal fun createRoutine(host: HostModel, draft: RoutineDraft, state: HostUiState, last: RoutineCreation?) =
        RoutineCreation.start(
            scope, routineDrafts, host.client, draft, state,
            known = requests.state.value.routinesByHost[host.id]?.mapTo(HashSet()) { it.id }, last = last,
        )
    internal val newSessionDrafts: NewSessionDrafts get() = activeScope.newSessionDrafts
    /** What waits for a Bot on the server in use. It stays with that server when another takes its place. */
    val pendingBotShares: PendingBotShareStore get() = activeScope.pendingBotShares
    private var pendingBotShareDispatcher: PendingBotShareDispatcher = shareDispatcherFor(activeScope)
    val siteIcons: SiteIconStore get() = activeScope.siteIcons
    val accountAvatars: AccountAvatarStore get() = activeScope.accountAvatars
    val lock = AppLockController(context)
    val themeStore = ThemeStore.getInstance(context)
    val notifications = YuyuNotificationManager(context, soundManager = themeStore.soundManager)
    private fun answerInbox(target: InstanceScope) = TypedAnswerInbox(
        context.getSharedPreferences(target.layout.prefsName, Context.MODE_PRIVATE), notifications,
    ) { id -> if (target === activeScope) typedAnswerOwner(id) else null }

    internal var typedAnswers = answerInbox(activeScope)
        private set

    private fun replyTracker(owner: InstanceScope) = BotReplyCatchUpTracker(
        SharedPreferencesBotReplyCatchUpStore(context.getSharedPreferences(owner.layout.prefsName, Context.MODE_PRIVATE)),
    )

    private var botReplyCatchUp = replyTracker(activeScope)
    var stoppedWorkflowBanners = workflowBanners(activeScope)
        private set

    private fun workflowBanners(owner: InstanceScope): StoppedWorkflowBannerStore {
        val storage = context.getSharedPreferences(owner.layout.prefsName, Context.MODE_PRIVATE)
        return StoppedWorkflowBannerStore(
            object : StoppedWorkflowBannerBackend {
                override fun readDismissedKeys(): Set<String> =
                    storage.getStringSet(KEY_DISMISSED_STOPPED_WORKFLOWS, emptySet())?.toSet() ?: emptySet()

                override fun writeDismissedKeys(keys: Set<String>) {
                    storage.edit().putStringSet(KEY_DISMISSED_STOPPED_WORKFLOWS, HashSet(keys)).apply()
                }
            },
        )
    }

    private val botCatchUpJobs = HashMap<String, Job>()
    internal val subscriptionAlerts = if (subscriptionPlansEnabled) SubscriptionAlerts(
        load = {
            val saved = prefs.all
            SavedSubscriptionAlerts(
                (saved["subscriptionAlertTags"] as? Set<*>)?.filterIsInstance<String>()?.toSet().orEmpty(),
                saved["subscriptionAlertShown"] as? String,
                saved["subscriptionAlertReceipts"] as? String,
            )
        },
        pairedHostIds = { previous ->
            if (previous.server == activeScope.instance.key) knownHostStore.hostsForAccount(previous.account).map { it.id }
            else emptyList()
        },
        save = { snapshot ->
            check(prefs.edit()
                .putStringSet("subscriptionAlertTags", snapshot.tags)
                .putString("subscriptionAlertShown", snapshot.shown)
                .putString("subscriptionAlertReceipts", snapshot.receipts)
                .commit())
        },
        update = notifications::updateSubscription,
    ) else null
    val liveUpdates = LiveUpdatesController(
        context = context,
        scope = scope,
        onTransientExpired = { syncWidgetsAndLiveNotifications() },
        onActiveHeartbeatCheck = { refreshActiveHostsForLiveUpdates() },
    )
    private val foregroundState = AppForegroundState(
        processLifecycleInForeground = ::isProcessLifecycleForeground,
    )
    val updater = AppUpdateController(
        context = context,
        isAppInForeground = { foregroundState.isInForeground() },
        updatesAllowed = { currentInstancePolicy().allowUpdateChecks },
    )
    val apkInstaller = ApkInstallController(
        context = context,
        scope = scope,
    )
    val fleetUpdates = FleetUpdateController(this)
    val requests = RequestStore(
        scope, hostById = ::hostById, onAsksRead = ::dropGoneApproval,
        onRoutineRemoved = { host, id ->
            if (hostById(host.id) === host) routineDrafts.remove(host.id, id)
        },
    )
    internal val overviewPreferences
        get() = context.getSharedPreferences(activeScope.layout.prefsName, Context.MODE_PRIVATE)

    val agentInbox = AgentInboxStore(scope)
    internal val overviewWorkflowAnswers = com.anzhiyu.yuyucode.kit.model.DeferredWorkflowAnswerCoordinator(scope)
    val pairingRequests: PairingRequestsController = PairingRequestsController(
        scope = scope,
        hostsProvider = { hostModels.values.map { HostModelPairingHandle(it) } },
        onToast = { message -> showToast(message) },
        onNotifyDiscovery = { host, requestId, deviceName ->
            if (!foregroundState.isInForeground() &&
                hostModels[host.id]?.cachedNotificationChoices?.device != false
            ) {
                notifications.showDiscoveryRequestNotification(
                    hostId = host.id,
                    hostName = host.displayName,
                    requestId = requestId,
                    deviceName = deviceName,
                )
            }
        },
        onCancelDiscoveryNotice = { hostId, requestId ->
            notifications.cancelDiscoveryRequest(hostId, requestId)
        },
    )

    val accountService: AccountService get() = activeScope.accountService
    val account: YuyuAccount get() = activeScope.account
    val regions: RelayRegionService get() = activeScope.regions
    @Volatile
    private var lastCellularOnly: Boolean? = null
        set(value) {
            field = value
            regions.cellularOnly = value
        }
    private val peerSystem: P2PPeerSystem = WebRtcPeerSystem(context.applicationContext) {
        if (currentInstancePolicy().allowPublicStun) regions.stunServers() else emptyList()
    }

    val clientInfo: ClientInfo
        get() = ClientInfo(
            kind = "android",
            version = BuildConfig.VERSION_NAME,
            platform = "android ${Build.VERSION.RELEASE}",
            account = (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id,
        )

    /** Persisted last signed-in account ID that owned `botChatOrders`; null while anonymous. */
    private var botChatOrdersOwnerAccountId: String? =
        prefs.getString(KEY_BOT_CHAT_ORDERS_ACCOUNT, null)?.takeIf { it.isNotBlank() }

    private val _state = MutableStateFlow(loadInitialState())
    val state: StateFlow<AppUiState> = _state.asStateFlow()

    internal val externalPairing: ExternalPairing = ExternalPairing(
        scope = scope,
        unlocked = {
            foregroundState.isInForeground() && !pairingPaused && !lock.locked.value && !lock.obscured.value &&
                context.getSystemService(android.os.PowerManager::class.java)?.isInteractive == true &&
                context.getSystemService(android.app.KeyguardManager::class.java)?.isDeviceLocked == false
        },
        accountLabel = {
            (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.email
                ?.filter { it.isLetterOrDigit() || it in "@._+-" }?.take(100)
        },
        session = { account.sessionGeneration },
        companyOwner = {
            activeScope.instance.takeIf { it.isSelfHosted }?.let {
                ExternalPairing.CompanyOwner(it.key, currentSignedInAccountId(), account.profileIdentities.value)
            }
        },
        redeem = ::redeemShortCode,
        reviewDaemon = { host, generation -> account.reviewDaemon(host, generation) },
        pair = { code, confirming, work ->
            pairComputer(code, confirming, work.session, work) { work.rollback.value = it }
        },
        onPaired = { host ->
            if (_state.value.phase == AppPhase.Welcome) finishWelcome()
            showToast(YuyuStrings.t("Paired"))
            navigateTo(AppRoute.Host(host.id))
        },
    )

    private val _regionSnapshot = MutableStateFlow(RelayRegionService.Snapshot())
    val regionSnapshot: StateFlow<RelayRegionService.Snapshot> = _regionSnapshot.asStateFlow()

    private val _navigationQueue = MutableStateFlow<AppRoute?>(null)
    val pendingRoute: StateFlow<AppRoute?> = _navigationQueue.asStateFlow()

    private val _externalNavQueue = MutableStateFlow<ExternalNavCommand?>(null)
    val pendingExternalNav: StateFlow<ExternalNavCommand?> = _externalNavQueue.asStateFlow()

    /** Latest tab stacks reported by the active Compose navigation host for warm-launch preservation. */
    @Volatile
    private var activeTabStacks: Map<AppSection, List<AppRoute>> = emptyMap()
    private var hasNavigationSnapshot = false

    /** Monotonic counter incremented whenever the visible tab or route stack changes. */
    @Volatile
    private var navigationEpoch: Long = 0L

    /** Session awaiting silent parent backfill after a cold-start external launch. */
    @Volatile
    private var pendingBackfillSession: Pair<String, String>? = null

    /** 等待系统浏览器 OAuth 重定向回调的挂起点。 */
    private val signInBrowser = SignInBrowser(scope)
    private var incomingLinkJob: Job? = null
    private val hostModels = LinkedHashMap<String, HostModel>()
    // Main-thread ownership only. A provisional channel must never be adopted from hostsFlow.
    private val pairingOwners = mutableMapOf<String, RemoteChannel>()
    // Only track backfill RPCs that may already have installed their credential on the daemon.
    private val backfillAttaches = mutableMapOf<RemoteChannel, CompletableDeferred<Unit>>()
    private var publishingPairing = false

    /** The open question about removing a worktree, wherever it was asked. */
    val worktreeQuestions = WorktreeQuestions(hostById = { hostModels[it] })
    private val demoHostIds = LinkedHashSet<String>()
    private var demoChannel: FixtureChannel? = null
    internal val isDemoMode: Boolean get() = demoChannel != null
    private var pairingPaused = false
    private val liveUpdateReducer = LiveUpdateReducer()
    private val liveDigestsByKey = LinkedHashMap<String, LiveSessionDigest>()
    private val liveOutlineFetchedTurnByKey = LinkedHashMap<String, String>()
    private val liveOutputsFetchedPlanByKey = LinkedHashMap<String, String>()
    private val liveOutputsFetchedTerminalByKey = LinkedHashMap<String, String>()
    private val liveDigestInFlightKeys = LinkedHashSet<String>()
    /** 记录各会话最新待审批请求的快捷操作载荷与可读摘要，供流体云展开卡片挂载快捷审批按钮。 */
    private val livePendingApprovalsByKey = java.util.concurrent.ConcurrentHashMap<String, LivePendingApproval>()
    private var lastEffectiveLanguageKey: String = ""
    @Volatile
    private var keepAliveManuallyStoppedInBackground: Boolean = false
    private var keepAliveGraceTimerJob: Job? = null
    private val backgroundTaskHold = BackgroundTaskHold()
    private var backgroundHoldTimerJob: Job? = null
    /** True once visible host models have been populated from [knownHostStore] or demo fixtures. */
    private val visibleHostsInitialized: Boolean get() = _state.value.visibleHostsInitialized
    private var visibleHostsAccountId: String? = null

    private data class PendingWidgetSync(
        val sessionsSnapshot: WidgetSessionsSnapshot,
        val visibleHostsInitialized: Boolean,
        val planHosts: List<WidgetPlanHostInput>,
        val planDisplayMode: String,
        val forcePlanWidgetRefresh: Boolean = false,
    )

    private val widgetSyncLock = Any()
    private var pendingWidgetSync: PendingWidgetSync? = null
    private var widgetSyncJob: Job? = null

    private var scopeObserversJob: Job? = null

    private val companyServerMonitor = CompanyServerMonitor(
        scope = scope,
        isDeviceOnline = ::isDeviceOnline,
        discover = { server -> InstanceDiscoveryClient.fetch(server.origin, activeScope.accountFetcher) },
        probe = ::probeServerCertificate,
        record = { server, discovery ->
            withContext(Dispatchers.IO) {
                instanceManager.registry.recordAnswer(server.key, discovery, System.currentTimeMillis())
            }
        },
        onCertificateChanged = ::reportCertificateChange,
        renewSignIn = { isAskedFor ->
            // A renewal waits longer after each failure, but not once the server answers again or the user asks.
            if (isAskedFor || account.renewal.value.trouble == RenewalTrouble.Unreachable) account.wake()
        },
        onAnswered = ::onCompanyServerAnswered,
        teams = teams.reads,
    )

    /** How the company server in use answers, kept up to date while the app is in front. */
    internal val companyServerWatch: StateFlow<CompanyServerWatch> get() = companyServerMonitor.watch

    init {
        YuyuStrings.currentLocale = _state.value.language
        HostMessage.showsChinese = YuyuStrings::isChinese
        if (subscriptionPlansEnabled) PushPresentation.translate = YuyuStrings::t
        lastEffectiveLanguageKey = resolveEffectiveLanguageKey(_state.value.language, Locale.getDefault())
        syncExternalLinkPolicy()
        SiteIconRegistry.attach(siteIcons)
        AccountAvatarRegistry.attach(accountAvatars)
        BotAvatarRegistry.attach(activeScope.layout.cacheRoot)
        ServerCache.attach(activeScope.layout.cacheRoot)
        // 启动阶段异步预热会话草稿到内存，避免点击会话转场首帧在主线程同步读盘
        drafts.warmUpAsync()
        newSessionDrafts.store.warmUpAsync()
        scope.launch(Dispatchers.IO) {
            ThreadMediaCache.forCacheDir(activeScope.layout.cacheRoot).prune()
        }
        scope.launch(Dispatchers.IO) { RemoteDesktopImageFiles(activeScope.layout.cacheRoot).sweep() }
        scope.launch(Dispatchers.IO) { sweepFileCopies(activeScope.layout.cacheRoot) }
        crashReports.install()
        notifications.ensureChannels()
        wireNotificationQuickAnswer()
        wireLiveUpdatesHooks()
        observeNetworkChanges()
        attachScopeObservers(activeScope)
        followActiveServer(hasJustAnswered = false)
        observeManagedSettings()
        // 冷启动后延迟 2.5 秒静默检查 Android 新版本（6 小时内自动节流，不拖慢首屏绘制；私有实例严禁发官方更新请求）
        scope.launch {
            // A bench build never asks, so no update dialog covers what the benches tap.
            if (BuildConfig.BENCH) return@launch
            if (!currentInstancePolicy().allowUpdateChecks) return@launch
            delay(2_500L)
            if (!currentInstancePolicy().allowUpdateChecks) return@launch
            updater.checkForUpdates(manual = false)
        }
    }

    private fun loadInitialState(): AppUiState {
        val welcomeDone = prefs.getBoolean("welcomeFinished", false) ||
            knownHostStore.hosts.isNotEmpty() ||
            // There were computers, so this is no first start; Home says what became of them.
            !knownHostStore.readout.value.complete ||
            // An onboarding left midway after signing in comes back to its step.
            (account.status.value is AccountStatus.SignedIn && !prefs.contains(ONBOARDING_STEPS))
        val savedComputerFilter = prefs.getString(KEY_COMPUTER_FILTER, null)
            ?.takeIf { id -> knownHostStore.hosts.any { it.id == id } }
        val savedBotOrder = prefs.getString(KEY_HOME_BOT_ORDER, null)
            ?.split('\n')
            ?.filter { it.isNotBlank() }
            .orEmpty()
        val savedOwnRelays = ownRelayDiscoveryStore.summaries()
        return AppUiState(
            phase = if (welcomeDone) AppPhase.Main else AppPhase.Welcome,
            hostFilter = savedComputerFilter,
            homeGroupMode = if (prefs.getString("homeGroupMode", "status") == "project") HomeGroupMode.Project else HomeGroupMode.Status,
            showFinishedSubAgents = prefs.getBoolean("showFinishedSubAgents", false),
            foldedParents = prefs.getStringSet("foldedParents", emptySet())?.toSet() ?: emptySet(),
            homeFolds = readBooleanMapPref(KEY_HOME_FOLDS),
            hostOrder = readStringListPref(HomeDisplayStorageKeys.HOST_ORDER),
            homeProjectLayout = HomeProjectLayout.fromRawValue(
                prefs.getString(HomeDisplayStorageKeys.PROJECT_LAYOUT, null),
            ),
            homeProjectStyle = HomeProjectStyle.fromRawValue(
                prefs.getString(HomeDisplayStorageKeys.PROJECT_STYLE, null),
            ),
            homeProjectSort = HomeProjectSort.fromRawValue(
                prefs.getString(HomeDisplayStorageKeys.PROJECT_SORT, null),
            ),
            homeShowEmptyProjects = prefs.getBoolean(HomeDisplayStorageKeys.SHOW_EMPTY_PROJECTS, true),
            homeShowBots = if (prefs.contains(HomeDisplayStorageKeys.SHOW_BOTS)) {
                prefs.getBoolean(HomeDisplayStorageKeys.SHOW_BOTS, false)
            } else {
                null
            },
            homeFlatProjectOrder = readStringListPref(HomeDisplayStorageKeys.FLAT_PROJECT_ORDER),
            pinnedBots = botPrefsStore.pinnedBots(),
            botSortMode = botPrefsStore.sortMode(),
            homeBotOrder = savedBotOrder,
            botChatOrders = readBotChatOrdersPref(),
            localMode = prefs.getBoolean("localMode", false),
            relayEnabled = prefs.getBoolean("relayEnabled", true),
            preferredRelay = loadNormalizedOfficialPreference(),
            officialNodesOnly = prefs.getBoolean("officialNodesOnly", false),
            ownRelayDiscovery = savedOwnRelays.firstOrNull(),
            ownRelayDiscoveries = savedOwnRelays,
            appearance = AppearanceMode.fromKey(prefs.getString("appearance", "system")),
            textSizeStep = if (prefs.contains("textSizeStep")) TextSizeStep.fromIndex(prefs.getInt("textSizeStep", 3)) else null,
            showTabBarLabels = prefs.getBoolean(KEY_SHOW_TAB_BAR_LABELS, false),
            language = prefs.getString("language", "system") ?: "system",
            appIcon = AppIconSwitcher.current(context),
            chosenDeviceName = prefs.getString("chosenDeviceName", null),
            planLimitDisplayMode = PlanLimitDisplayMode.resolve(
                prefs.getString(PlanLimitDisplayMode.STORAGE_KEY, null),
            ),
            returnToSend = prefs.getBoolean(ComposerPreferences.RETURN_TO_SEND_KEY, false),
            runningSendMode = RunningSendMode.resolve(
                prefs.getString(RunningSendMode.STORAGE_KEY, null),
            ),
            starDismissed = prefs.getBoolean("starDismissed", false),
            activeInstance = activeScope.instance,
            instances = instanceManager.registry.currentState.instances,
            instancePolicy = currentInstancePolicy(),
            managedPolicy = instanceManager.managedPolicy,
        )
    }

    private fun wireNotificationQuickAnswer() {
        NotificationActionReceiver.onQuickAnswer = { hostId, sessionId, requestId, optionId, allow, onAccepted ->
            hostModels[hostId]?.answerFromNotification(
                sessionId = sessionId,
                requestId = requestId,
                allowOptionId = optionId,
                allow = allow,
                onAccepted = onAccepted,
            )
        }
        NotificationActionReceiver.onQuestionAnswer = { hostId, sessionId, requestId, answer, onAccepted ->
            val host = hostModels[hostId]
            if (host != null) {
                host.answerQuestionFromNotification(
                    sessionId = sessionId,
                    requestId = requestId,
                    answer = answer,
                    onAccepted = onAccepted,
                )
            } else {
                // The pairing can already be available before its live model on cold start.
                answer.text?.let { text ->
                    val keep = typedAnswers.capture(hostId, sessionId, requestId)
                    onAccepted()
                    keep?.invoke(TypedAnswer(text))
                }
            }
        }
    }

    private fun wireLiveUpdatesHooks() {
        // 冷启动先撤销上一已终止进程可能遗留在系统通知栏的孤儿流体云与旧版等待通知，
        // 待拿到远端在线权威快照后再按真实活跃任务重建，杜绝已结束任务继续挂卡计时。
        liveUpdates.cancel()
        notifications.cancelLegacyLiveWaiting()
        typedAnswers.sync()
        notifications.onCancelLiveUpdates = {
            liveUpdateReducer.reset()
            clearAllLiveDigests()
            liveUpdates.cancel()
        }
        notifications.onKeepAlivePreferenceChanged = {
            if (notifications.keepAliveInBackgroundEnabled) {
                keepAliveManuallyStoppedInBackground = false
            }
            syncWidgetsAndLiveNotifications()
        }
        YuyuKeepAliveService.liveUpdateProvider = {
            liveUpdates.currentActiveNotification()
        }
        NotificationActionReceiver.onLiveUpdateDismissed = { dismissedKey ->
            scope.launch {
                liveUpdateReducer.dismissTransient(dismissedKey)
                syncWidgetsAndLiveNotifications()
            }
        }
        NotificationActionReceiver.onKeepAliveStoppedByUser = {
            scope.launch {
                onKeepAliveStoppedByUser()
            }
        }
        // Refresh widgets and Live Updates whenever app lock or approval verification changes.
        lock.onAuthFailure = { failure -> showToast(failure.message) }
        scope.launch {
            lock.confirmApprovals.drop(1).collect {
                syncWidgetsAndLiveNotifications()
            }
        }
        scope.launch {
            lock.lockApp.drop(1).collect {
                syncWidgetsAndLiveNotifications()
            }
        }
        scope.launch {
            lock.locked.drop(1).collect {
                resumeSessionNotice()
                updateReadAheadEligibility()
            }
        }
        scope.launch {
            lock.obscured.drop(1).collect {
                updateReadAheadEligibility()
            }
        }
    }

    private fun subscriptionLogin() =
        SubscriptionLogin(activeScope.instance.key, currentSignedInAccountId(), account.sessionGeneration)

    private fun subscriptionHosts(): PushHosts {
        val owner = currentSignedInAccountId()
        return PushHosts.fromKnownHosts(hostModels.values.filterNot { it.isDeviceForgotten }
            .map { it.currentKnownHost }.filter { it.accountId == null || it.accountId == owner })
    }

    internal fun onSubscriptionAttention(host: HostModel, event: JsonElement?) {
        val alerts = subscriptionAlerts ?: return
        val epoch = host.state.value.onlineEpoch ?: return
        if (account.status.value is AccountStatus.SigningIn) return
        val login = subscriptionLogin()
        val owner = host.currentKnownHost.accountId
        fun current() = hostModels[host.id] === host && !host.isDeviceForgotten &&
            host.state.value.onlineEpoch == epoch && subscriptionLogin() == login &&
            host.currentKnownHost.accountId == owner && (owner == null || owner == currentSignedInAccountId())
        if (!current()) return
        alerts.syncLogin(login)
        scope.launch {
            alerts.receive(host.id, event, host::subscriptionChoices) {
                // Reading preferences can suspend and may also supply a new signing key.
                if (!current()) return@receive null
                subscriptionHosts()
            }
        }
    }

    internal fun onAgentAttention(host: HostModel, attention: AgentAttention) {
        if (!notifications.enabled || !notifications.hasPermission()) return
        scope.launch {
            val choices = host.notificationChoices()
            if (hostModels[host.id] !== host || host.isDeviceForgotten) return@launch
            notifications.showAgentNotification(host.id, host.state.value.name, attention, choices)
        }
    }

    internal fun onTaskAttention(host: HostModel, attention: TaskAttention) {
        scope.launch {
            notifications.tasks.receive(
                hostId = host.id,
                hostName = host.state.value.name,
                attention = attention,
                currentTask = { host.tasksById()[attention.taskId] },
                inForeground = { foregroundState.isInForeground() },
                viewing = { viewing(host, AppRoute.Task(it)) },
            ) {
                host.knownNotificationChoices()?.takeIf { hostModels[host.id] === host && !host.isDeviceForgotten }
            }
        }
    }

    /**
     * Shows what a computer says needs the user, as its own window would, while this process
     * lives: by this device's choices for that computer, never for the session on screen, and a
     * finished turn only when no one saw it end.
     */
    fun onAttention(host: HostModel, attention: HostAttention) {
        if (attention.kind == HostAttention.Kind.PERMISSION) requests.rereadSession(host, attention.sessionId)
        if (!notifications.enabled || !notifications.hasPermission()) return
        scope.launch {
            val choices = host.notificationChoices()
            if (hostModels[host.id] !== host) return@launch
            val wanted = when (attention.kind) {
                HostAttention.Kind.PERMISSION -> choices.permission
                HostAttention.Kind.TURN_ENDED -> choices.turnEnded
                HostAttention.Kind.ERROR -> choices.errors
                HostAttention.Kind.ROUTINE_ENDED -> choices.routines
            }
            if (!wanted || attention.sessionId in choices.muted) return@launch
            val summary = host.sessionSummary(attention.sessionId)
            val isReplyAttention = attention.kind == HostAttention.Kind.TURN_ENDED ||
                attention.kind == HostAttention.Kind.ERROR
            if (foregroundState.isInForeground() && host.isShowing(attention.sessionId)) {
                if (isReplyAttention) botReplyCatchUp.markLiveNotified(host.id, attention.sessionId, summary)
                return@launch
            }
            if (attention.kind == HostAttention.Kind.TURN_ENDED &&
                summary != null && summary.attention != SessionAttention.UNREAD
            ) {
                botReplyCatchUp.markLiveNotified(host.id, attention.sessionId, summary)
                return@launch
            }
            val hostName = host.state.value.name
            val agentName = summary?.let { host.state.value.agentName(it.agentId) }
            val soundScenario = ThemeSoundManager.scenarioFor(attention, summary)
            val words = NoticeWords.of(attention)
            if (attention.kind == HostAttention.Kind.PERMISSION) {
                val waitingReqs = requests.state.value
                    .waitingRequestsFor(host.id, attention.sessionId, host.answers.of(attention.sessionId))
                val cleanBody = words.body.trim().takeIf { it.isNotEmpty() }
                val questionNotice = if (NotificationReplySupport.canMatchQuestion(attention)) {
                    YuyuNotificationManager.PendingQuestionNotice(
                        attention = attention,
                        hostName = hostName,
                        sessionTitle = words.title,
                        summary = cleanBody.orEmpty(),
                        details = choices.details,
                        agentName = agentName,
                        soundScenario = soundScenario,
                    )
                } else {
                    null
                }
                val cachedQuestionReq = questionNotice?.match(waitingReqs)
                val isQuestionNotice = cachedQuestionReq != null || NotificationReplySupport.isQuestionAttention(attention)
                val cachedDestructiveReq = if (isQuestionNotice) {
                    null
                } else {
                    waitingReqs
                        .filterIsInstance<ThreadRequest.Permission>()
                        .firstOrNull {
                            (questionNotice == null || it.permission.requestId == attention.denyRequestId) &&
                                resolvePermissionRisk(it.permission, it.tool.toolKind) == PermissionRisk.DESTRUCTIVE
                        }
                }
                val questionSpec = cachedQuestionReq?.let {
                    NotificationReplySupport.fromPendingQuestions(it.permission.requestId, it.questions)
                }
                val isDestructive = attention.isDestructive || cachedDestructiveReq != null
                val denyRequestId = attention.denyRequestId
                    ?: attention.allowOnce?.requestId
                    ?: cachedDestructiveReq?.permission?.requestId
                    ?: cachedQuestionReq?.permission?.requestId
                val asksAccess = loadedPermissions(waitingReqs).any { perm ->
                    perm.tool.asksForAccess &&
                        (denyRequestId == null || perm.permission.requestId == denyRequestId)
                }
                val effectiveAllowOnce = if (isDestructive || asksAccess) null else attention.allowOnce
                val approvalKey = "${host.id}:${attention.sessionId}"
                val rawApproval = LivePendingApproval(
                    allowOnce = effectiveAllowOnce,
                    summary = cleanBody,
                    summaryTemplate = attention.bodyTemplate,
                    isDestructive = isDestructive,
                    denyRequestId = denyRequestId,
                )
                val requestLoaded = rawApproval.matchedPermission(waitingReqs) != null
                val approval = rawApproval.heldTo(waitingReqs)
                if (effectiveAllowOnce != null || isDestructive || cleanBody != null) {
                    livePendingApprovalsByKey[approvalKey] = rawApproval
                    syncWidgetsAndLiveNotifications()
                }
                val pendingQuestion = questionNotice?.takeIf {
                    questionSpec == null && (attention.denyRequestId == null || !requestLoaded)
                }
                notifications.showApprovalNotification(
                    hostId = host.id,
                    hostName = hostName,
                    sessionId = attention.sessionId,
                    sessionTitle = words.title,
                    summary = cleanBody.orEmpty(),
                    sentText = attention.body.trim(),
                    allowOnce = effectiveAllowOnce,
                    details = choices.details,
                    requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                    isDestructive = isDestructive,
                    denyRequestId = denyRequestId,
                    agentName = agentName,
                    questionSpec = questionSpec,
                    soundScenario = soundScenario,
                    kept = approval,
                    pendingQuestion = pendingQuestion,
                    requestLoaded = requestLoaded,
                    appLockEnabled = lock.lockApp.value,
                )
            } else if (
                attention.kind == HostAttention.Kind.TURN_ENDED &&
                (attention.botId != null ||
                    attention.requestId != null ||
                    attention.deliverableCount != null ||
                    attention.primaryDeliverable != null)
            ) {
                notifications.showBotDeliveryNotification(
                    hostId = host.id,
                    hostName = hostName,
                    sessionId = attention.sessionId,
                    title = attention.title,
                    body = attention.body,
                    botId = attention.botId,
                    botName = attention.botName,
                    requestId = attention.requestId,
                    deliverableCount = attention.deliverableCount,
                    primaryDeliverable = attention.primaryDeliverable,
                    details = choices.details,
                    agentName = agentName,
                    soundScenario = soundScenario,
                )
            } else {
                notifications.showSessionNotification(
                    hostId = host.id,
                    hostName = hostName,
                    sessionId = attention.sessionId,
                    title = words.title,
                    body = words.body,
                    kind = attention.kind,
                    details = choices.details,
                    agentName = agentName,
                    soundScenario = soundScenario,
                    backgroundTasks = BackgroundWords.left(attention, summary),
                )
                if (isReplyAttention) {
                    botReplyCatchUp.markLiveNotified(host.id, attention.sessionId, summary)
                }
            }
            if (summary != null) notifications.sessionChanged(host.id, summary)
        }
    }

    /** Records a live session update already seen elsewhere so reconnect catch-up skips it. */
    internal fun onLiveSessionSummary(host: HostModel, summary: SessionSummary) {
        if (hostModels[host.id] !== host) return
        botReplyCatchUp.markSeenOrHandledOnline(host.id, summary)
    }

    /** Marks a locally opened session as seen for Bot reply catch-up deduplication. */
    internal fun onSessionSeenForCatchUp(host: HostModel, sessionId: String) {
        if (hostModels[host.id] !== host) return
        botReplyCatchUp.markSessionSeen(host.id, sessionId, host.sessionSummary(sessionId))
    }

    /** Marks a locally opened Bot chat as seen for Bot reply catch-up deduplication. */
    internal fun onBotChatSeen(host: HostModel, botId: String, chatSessionId: String?) {
        if (hostModels[host.id] !== host) return
        val resolvedSessionId = chatSessionId?.takeIf { it.isNotBlank() }
            ?: host.state.value.bot(botId)?.let { it.defaultChat?.sessionId ?: it.mainSessionId }
            ?: return
        botReplyCatchUp.markSessionSeen(host.id, resolvedSessionId, host.sessionSummary(resolvedSessionId))
    }

    /** Clears persisted Bot reply catch-up state when a host is removed or forgotten. */
    internal fun onHostForgottenForCatchUp(hostId: String) {
        botCatchUpJobs.remove(hostId)?.cancel()
        botReplyCatchUp.forgetHost(hostId)
    }

    /**
     * Reconciles Bot replies after a host connects or reconnects, posting a one-time single or
     * grouped notification for unseen replies that arrived while disconnected.
     */
    internal fun onHostBotRepliesSynced(host: HostModel) {
        if (hostModels[host.id] !== host) return
        botCatchUpJobs.remove(host.id)?.cancel()
        botCatchUpJobs[host.id] = scope.launch {
            val choices = host.notificationChoices()
            if (hostModels[host.id] !== host) return@launch
            val hostState = host.state.value
            val snapshots = BotReplyCatchUpTracker.collectSnapshots(
                sessions = hostState.sessions,
                bots = hostState.bots,
                mutedSessionIds = choices.muted.toSet(),
                shownSessionIds = host.shownSessionIdsSnapshot(),
                shownBotIds = host.botScreens.shownBotIds,
                appInForeground = foregroundState.isInForeground(),
            )
            val caughtUp = botReplyCatchUp.reconcileOnReconnect(
                hostId = host.id,
                snapshots = snapshots,
                notificationsAllowed = notifications.enabled && notifications.hasPermission(),
                hostTurnEndedAllowed = choices.turnEnded,
            )
            if (caughtUp.isEmpty()) return@launch

            val showsDetails = choices.details && notifications.showLockScreenDetails
            val fetchedBodies = HashMap<String, String>()
            if (showsDetails) {
                for (reply in caughtUp.take(5)) {
                    val cachedReply = host.sessionOutputs.value[reply.sessionId]?.reply
                    val text = if (!cachedReply.isNullOrBlank()) {
                        cachedReply
                    } else if (host.isOnline) {
                        kotlinx.coroutines.withTimeoutOrNull(2_000L) {
                            runCatching { host.client.sessionOutputs(reply.sessionId).reply }.getOrNull()
                        }
                    } else {
                        null
                    }
                    if (!text.isNullOrBlank()) {
                        fetchedBodies[reply.sessionId] = text
                    }
                }
            }

            if (hostModels[host.id] !== host || !notifications.enabled || !notifications.hasPermission()) return@launch
            val current = host.cachedNotificationChoices
            if (!current.turnEnded) return@launch
            val plan = BotReplyCatchUpTracker.buildNotificationPlan(
                hostId = host.id,
                hostName = hostState.name,
                replies = caughtUp,
                fetchedBodiesBySession = fetchedBodies,
                showsDetails = showsDetails && current.details && notifications.showLockScreenDetails,
            ) ?: return@launch

            val agentNamesBySession = caughtUp.associate { it.sessionId to hostState.agentName(it.agentId) }
            notifications.showCaughtUpBotReplies(
                hostId = host.id,
                hostName = hostState.name,
                plan = plan,
                details = choices.details && current.details,
                agentNamesBySession = agentNamesBySession,
            )
        }
    }

    /** An answer went to a request that no longer waits: says so, and reads what waits now. */
    internal fun onRequestGone(host: HostModel, sessionId: String, requestId: String) {
        requests.rereadSession(host, sessionId)
        val words = YuyuStrings.t("This request is no longer waiting, so your answer wasn't used.")
        if (foregroundState.isInForeground()) {
            showToast(words)
        } else {
            notifications.showAnswerNotSent(host.id, sessionId, words, requestId)
        }
    }

    private fun typedAnswerOwner(hostId: String): TypedAnswerOwner? {
        val status = account.status.value
        if (status is AccountStatus.SigningIn || currentInstancePolicy().isLockedDown) return null
        val accountId = status.accountOrNull?.profile?.id
        val host = knownHostStore.find(hostId) ?: return null
        if (host.wasRemoved || host.belongsToOtherAccount(accountId)) return null
        return TypedAnswerOwner(activeScope.instance.key, accountId, HexCodec.encode(host.publicKey), host.signingId)
    }

    private var pendingSessionNotice: (() -> Unit)? = null
    private var restoredTypedAnswerToken: String? = null
    internal val waitingForSessionNotice: Boolean get() = pendingSessionNotice != null

    // A limit opens the affected session even when a separate request is waiting in its inbox.
    internal fun openLimitSession(hostId: String, sessionId: String) = whenSessionReady {
        openExternalSession(hostId, sessionId)
    }

    // The session screen remembers its first host lookup, including a missing computer.
    fun openSessionNotice(hostId: String, sessionId: String) {
        whenSessionReady {
            val request = notifications.shownRequestId(hostId, sessionId)
            when {
                request != null -> openInbox(hostId, "request:$request", sessionId)
                hostModels[hostId]?.sessionSummary(sessionId)?.isWaitingUser == true ->
                    openInbox(hostId, "session:$sessionId")
                else -> openExternalSession(hostId, sessionId)
            }
        }
    }

    /** Signed notices and deep links only select an item. The live request owns the answer. */
    fun openInbox(hostId: String = "", target: String = "", sessionId: String? = null) {
        whenSessionReady {
            if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) finishWelcome()
            if (hostId.isNotEmpty() && hostId !in hostModels) {
                showToast(YuyuStrings.t("Target computer is not paired on this device."))
            } else {
                _externalNavQueue.value = ExternalNavCommand(
                    section = AppSection.Overview,
                    stack = listOf(AppRoute.OverviewDetail(hostId, target, sessionId)),
                )
            }
        }
    }

    fun openRoutines() {
        navigateTo(AppRoute.Routines())
    }

    fun openTypedAnswer(hostId: String, sessionId: String, requestId: String, token: String) {
        if (restoredTypedAnswerToken == token) return
        // Keep just the tap across recreation. Read the text and check its owner at delivery.
        whenSessionReady {
            val host = hostModels[hostId]
            val opened = host != null && typedAnswers.open(hostId, sessionId, requestId, token) { text ->
                openExternalSession(hostId, sessionId)
                val filled = host.sessionModel(sessionId).fillEmptyDraft(text)
                if (filled) restoredTypedAnswerToken = token
                filled
            }
            if (!opened) {
                // Reconcile by token: another reply may now use the same notification ID.
                typedAnswers.sync()
                showToast(YuyuStrings.t("This item is no longer available."))
            }
        }
    }

    private fun whenSessionReady(open: () -> Unit) {
        pendingExpiry = null
        pendingBackfillSession = null
        consumePendingRoute()
        consumePendingExternalNav()
        pendingSessionNotice = open
        resumeSessionNotice()
    }

    private fun resumeSessionNotice() {
        val open = pendingSessionNotice ?: return
        val status = account.status.value
        if (!visibleHostsInitialized || status is AccountStatus.SigningIn ||
            visibleHostsAccountId != status.accountOrNull?.profile?.id ||
            lock.locked.value || lock.obscured.value
        ) return
        pendingSessionNotice = null
        open()
    }

    /**
     * Once a session's requests were read, takes a request that is not among them off the widgets
     * and notifications, which then show one that waits.
     */
    private fun dropGoneApproval(hostId: String, sessionId: String) {
        val host = hostModels[hostId] ?: return
        val waiting = requests.state.value.waitingRequestsFor(hostId, sessionId, host.answers.of(sessionId))
        val key = "$hostId:$sessionId"
        livePendingApprovalsByKey[key]?.let {
            if (isRequestGone(it.denyRequestId ?: it.allowOnce?.requestId, waiting)) livePendingApprovalsByKey.remove(key, it)
        }
        PendingWidgetApprovalCache.get(hostId, sessionId)?.let {
            if (isRequestGone(it.requestId, waiting)) PendingWidgetApprovalCache.remove(hostId, sessionId)
        }
        val pendingQuestion = notifications.pendingQuestionNotice(hostId, sessionId)
        if (pendingQuestion != null) {
            val matched = pendingQuestion.match(waiting)
            // A notice without structured parts may instead be a permission. Restore its own
            // actions once the matching request arrives, without guessing from another row.
            val permission = pendingQuestion.attention.denyRequestId?.let { id ->
                loadedPermissions(waiting).singleOrNull { it.permission.requestId == id }
            }
            val requestId = matched?.permission?.requestId ?: permission?.permission?.requestId
            if (requestId != null) {
                val questionSpec = matched?.let { NotificationReplySupport.fromPendingQuestions(requestId, it.questions) }
                val destructive = permission?.let {
                    resolvePermissionRisk(it.permission, it.tool.toolKind) == PermissionRisk.DESTRUCTIVE
                } == true
                val cleanSummary = pendingQuestion.summary.trim().takeIf { it.isNotEmpty() }
                val approval = LivePendingApproval(
                    allowOnce = null,
                    summary = cleanSummary,
                    isDestructive = destructive,
                    denyRequestId = requestId,
                ).heldTo(waiting)
                livePendingApprovalsByKey[key] = approval
                notifications.showApprovalNotification(
                    hostId = hostId,
                    hostName = pendingQuestion.hostName,
                    sessionId = sessionId,
                    sessionTitle = pendingQuestion.sessionTitle,
                    summary = pendingQuestion.summary,
                    sentText = pendingQuestion.attention.body.trim(),
                    allowOnce = null,
                    details = pendingQuestion.details,
                    requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                    isDestructive = destructive,
                    denyRequestId = requestId,
                    requestLoaded = permission != null,
                    agentName = pendingQuestion.agentName,
                    questionSpec = questionSpec,
                    soundScenario = pendingQuestion.soundScenario,
                    silent = true,
                    kept = approval,
                    appLockEnabled = lock.lockApp.value,
                )
                host.sessionSummary(sessionId)?.let { notifications.sessionChanged(hostId, it) }
            }
        }
        // Until the first match, an unrelated request in an earlier read is not a replacement.
        if (pendingQuestion == null && isRequestGone(notifications.shownRequestId(hostId, sessionId), waiting)) {
            val summary = host.sessionSummary(sessionId)
            val next = waiting.last()
            val nextQuestion = next as? ThreadRequest.Questions
            val nextQuestionSpec = nextQuestion?.let {
                NotificationReplySupport.fromPendingQuestions(it.permission.requestId, it.questions)
            }
            val nextSummary = nextQuestion?.let {
                NotificationReplySupport.questionPromptSummary(it)?.let { q -> YuyuStrings.tf("Asks: %@", q) }
            } ?: requestHeadline(next)
            val nextDenyId = when (next) {
                is ThreadRequest.Permission -> next.permission.requestId
                is ThreadRequest.Questions -> next.permission.requestId
                else -> null
            }
            notifications.showApprovalNotification(
                hostId = hostId,
                hostName = host.state.value.name,
                sessionId = sessionId,
                sessionTitle = summary?.title.orEmpty(),
                summary = nextSummary,
                // Allow is offered by the computer's own notice, or once the request is open.
                allowOnce = null,
                details = host.cachedNotificationChoices.details,
                requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                denyRequestId = nextDenyId,
                agentName = summary?.let { host.state.value.agentName(it.agentId) },
                questionSpec = nextQuestionSpec,
                silent = true,
                appLockEnabled = lock.lockApp.value,
            )
            if (summary != null) notifications.sessionChanged(hostId, summary)
        }
        syncWidgetsAndLiveNotifications()
    }

    private fun attachScopeObservers(targetScope: InstanceScope) {
        scopeObserversJob?.cancel()
        scopeObserversJob = scope.launch {
            launch {
                _regionSnapshot.value = targetScope.regions.snapshot()
                targetScope.regions.changes().collect {
                    if (activeScope === targetScope) {
                        _regionSnapshot.value = targetScope.regions.snapshot()
                    }
                }
            }
            subscriptionAlerts?.let { alerts ->
                launch {
                    targetScope.account.sessions.collect {
                        if (activeScope === targetScope) alerts.syncLogin(subscriptionLogin())
                    }
                }
            }
            // Status alone can conflate a quick switch away from and back to the same profile.
            if (targetScope.instance.isSelfHosted) launch {
                targetScope.account.profileIdentities.collect {
                    if (activeScope === targetScope) externalPairing.invalidateSession()
                }
            }
            val initialRegionsReady = CompletableDeferred<Unit>()
            launch {
                var lastSettledAccountId: String? = (targetScope.account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id
                var initialized = false
                targetScope.account.status.collect { status ->
                    if (activeScope !== targetScope) return@collect
                    typedAnswers.sync()
                    subscriptionAlerts?.syncLogin(subscriptionLogin())
                    externalPairing.invalidateSession()
                    val transition = PreSignInLocalState.evaluateAccountTransition(status, lastSettledAccountId)
                    targetScope.newSessionDrafts.selectAccount(transition, targetScope.knownHostStore)
                    if (transition.ignoreTransitional) {
                        if (!initialized) {
                            applyRegionsActive()
                            initialRegionsReady.complete(Unit)
                            rebuildVisibleHosts()
                            initialized = true
                        }
                        return@collect
                    }
                    if (transition.notifyAccountChanged) {
                        targetScope.clearRoutineDrafts()
                        botRename.clearAll()
                        homeShowAllKeys.clear()
                    }
                    reconcileBotChatOrdersForAccount(status)
                    val signedIn = status is AccountStatus.SignedIn
                    val clearBotAvatars = shouldClearBotAvatarsOnAccountChange(
                        previousAccountId = lastSettledAccountId,
                        nextStatus = status,
                    )
                    if (transition.refreshLocalStateOnSignIn) {
                        // Keep the name and relays set before the sign-in, and read them before the
                        // account is told about this device.
                        ensurePreSignInDeviceNamePreserved()
                        refreshOwnRelayDiscoveries()
                    }
                    if (signedIn && _state.value.localMode) {
                        prefs.edit().putBoolean("localMode", false).apply()
                        _state.update { it.copy(localMode = false) }
                    }
                    val signedOutReason = (status as? AccountStatus.SignedOut)?.reason
                    if (signedOutReason != null) {
                        crashReports.log("account", "signed_out reason=${signedOutReason.rawValue}")
                    }
                    applyRegionsActive()
                    initialRegionsReady.complete(Unit)
                    rebuildVisibleHosts(clearBotAvatars = clearBotAvatars)
                    // Leaves the official relays of the account before, keeps LAN and self-hosted
                    // connections, and lets disconnected computers dial with the new account.
                    if (transition.notifyAccountChanged) {
                        hostModels.values.toList().forEach { it.remote?.accountChanged() }
                    }
                    if (signedIn) scope.launch { targetScope.account.syncClientMetadata() }
                    lastSettledAccountId = transition.nextSettledAccountId
                    initialized = true
                }
            }
            launch {
                targetScope.account.status
                    .map { status ->
                        val profile = (status as? AccountStatus.SignedIn)?.account?.profile
                        profile?.id to profile?.avatarUrl
                    }
                    .distinctUntilChanged()
                    .collectLatest { (accountId, avatarUrl) ->
                        if (activeScope === targetScope) {
                            AccountAvatarRegistry.syncForAccount(accountId = accountId, rawUrl = avatarUrl)
                        }
                    }
            }
            launch {
                initialRegionsReady.await()
                targetScope.knownHostStore.readout.collect { readout ->
                    if (activeScope === targetScope && readout.complete) {
                        val drafts = targetScope.newSessionDrafts
                        val transition = PreSignInLocalState.evaluateAccountTransition(targetScope.account.status.value, drafts.accountId)
                        if (!transition.notifyAccountChanged) drafts.selectAccount(transition, targetScope.knownHostStore)
                    }
                }
            }
            launch {
                initialRegionsReady.await()
                targetScope.knownHostStore.hostsFlow.collect {
                    if (activeScope === targetScope && !publishingPairing) rebuildVisibleHosts()
                }
            }
            launch {
                targetScope.followTeams { directory ->
                    // A company server triggers further reads whenever it answers.
                    if (targetScope.instance.isOfficial) teams.reads.poll(TEAMS_PAUSE_MS)
                    else teams.reads.whileActive { directory.refresh() }
                }
            }
            if (YuyuBrand.HOSTED_TEAMS && !YuyuBrand.TEAM_INSTANCES && targetScope.instance.isOfficial) {
                launch { hostedTeams.observe(targetScope) }
            }
            targetScope.teams?.let { launch { teams.follow(it) } }
        }
    }

    /** Evaluates the effective security & egress policy for the active server instance. */
    fun currentInstancePolicy(): EffectiveInstancePolicy = activeScope.policyProvider()

    /**
     * Sends what waits for Bots on [owner]'s computers, only while that server is in use: the same computer
     * can be paired on two servers, and neither may send what waits on the other.
     */
    private fun shareDispatcherFor(owner: InstanceScope) = PendingBotShareDispatcher(
        store = owner.pendingBotShares,
        isHostOnline = { hostId -> activeScope === owner && hostById(hostId)?.isOnline == true },
        deliver = { item -> deliverPendingBotShare(item, owner.layout.filesRoot) },
        discardFiles = { files ->
            scope.launch(Dispatchers.IO) {
                files.forEach { it.discard(context, owner.layout.filesRoot) }
            }
        },
        onDelivered = { item, _ ->
            showToast(YuyuStrings.tf("Handed over to %@", item.botName))
        },
        onFailed = { item, reason ->
            showToast(YuyuStrings.tf("Couldn't send to %@: %@", item.botName, reason))
        },
        uncertainDeliveryMessage = YuyuStrings.t("May have already been sent. Check the conversation before retrying."),
    )

    /** True when opening [url] in an external browser is allowed under the active server policy. */
    fun canOpenExternalUrl(url: String): Boolean =
        InstanceEgressGuard.canOpenLink(url, activeScope.instance, currentInstancePolicy())

    private fun syncExternalLinkPolicy() {
        InstanceExternalLinkPolicy.isAllowed = { url -> canOpenExternalUrl(url) }
    }

    /** Probes a server's TLS leaf certificate without sending any HTTP request or credentials. */
    suspend fun probeServerCertificate(origin: String): CertificateProbeResult =
        InstanceCertificateProbe.probe(origin)

    /** Fetches and validates `GET /api/v1/instance` using a verified certificate trust record. */
    suspend fun fetchServerDiscovery(
        origin: String,
        trust: CertificateTrustRecord,
    ): InstanceDiscoveryResult = instanceManager.fetchDiscovery(origin, trust)

    /**
     * Saves a company server the user has checked and trusts. It is not in use before a sign-in there
     * has worked, see [startCompanySignIn].
     */
    fun saveCompanyServer(
        origin: String,
        discovery: InstanceDiscovery,
        trust: CertificateTrustRecord,
    ): ServerInstance {
        require(instanceManager.isOriginAllowedByManagedPolicy(origin)) {
            "Server origin is blocked by managed device policy"
        }
        val saved = instanceManager.save(companyServer(origin, discovery, trust))
        syncInstanceRegistryState()
        return saved
    }

    /** The entry a server that answers with [discovery] at [origin] would get. */
    internal fun companyServer(
        origin: String,
        discovery: InstanceDiscovery,
        trust: CertificateTrustRecord,
    ): ServerInstance {
        val now = System.currentTimeMillis()
        return ServerInstance(
            key = ServerInstance.deriveCompanyKey(origin, discovery.instanceId),
            instanceId = discovery.instanceId,
            origin = origin,
            mode = discovery.mode,
            name = discovery.name,
            discovery = discovery,
            certificateTrust = trust,
            addedAtMs = now,
            lastVerifiedAtMs = now,
            lastPolicyVersion = discovery.policy?.version ?: 0L,
        )
    }

    /** Records an updated user-confirmed certificate for an existing server and rebuilds its TLS scope. */
    fun confirmUpdatedCertificate(
        instanceKey: String,
        trust: CertificateTrustRecord,
    ): ServerInstance? {
        val updated = instanceManager.registry.updateCertificateTrust(instanceKey, trust) ?: return null
        if (_state.value.pendingCertificateChange?.instanceKey == instanceKey) {
            _state.update { it.copy(pendingCertificateChange = null) }
        }
        if (activeScope.instance.key == instanceKey) {
            activateInstance(updated)
        } else {
            syncInstanceRegistryState()
        }
        return updated
    }

    /** Switches the active server instance, clearing in-memory state and isolating all storage. */
    fun switchInstance(instanceKey: String): Boolean {
        if (!YuyuBrand.TEAM_INSTANCES && instanceKey != ServerInstance.OFFICIAL_KEY) return false
        if (instanceKey == ServerInstance.OFFICIAL_KEY && !currentInstancePolicy().allowPersonalOfficialInstance) {
            return false
        }
        val target = instanceManager.registry.select(instanceKey) ?: return false
        cancelCompanySignIn()
        if (activeScope.instance.key == target.key) {
            syncInstanceRegistryState()
            return true
        }
        activateInstance(target)
        return true
    }

    private val _serverBeingRemoved = MutableStateFlow<String?>(null)

    /** The key of the company server that goes once this phone has left the teams there. */
    val serverBeingRemoved: StateFlow<String?> = _serverBeingRemoved.asStateFlow()

    /**
     * Removes a company server and destroys its isolated Keystore key, prefs, and caches. This phone leaves the
     * teams there first, as far as the server is in use and answers within a few seconds.
     */
    fun removeCompanyServer(instanceKey: String, onRemoved: () -> Unit) {
        if (_serverBeingRemoved.value != null) return
        _serverBeingRemoved.value = instanceKey
        scope.launch {
            if (activeScope.instance.key == instanceKey) teams.leaveAll()
            forgetCompanyServer(instanceKey)
            _serverBeingRemoved.value = null
            onRemoved()
        }
    }

    private fun forgetCompanyServer(instanceKey: String) {
        val wasActive = activeScope.instance.key == instanceKey
        val removed = instanceManager.registry.remove(instanceKey) ?: return
        if (companySignIn.value?.instanceKey == instanceKey) cancelCompanySignIn()
        teams.forgetServer(instanceKey)
        if (wasActive) {
            // Its data goes once the outgoing scope has let go of the sign-in, before the server is told.
            activateInstance(
                target = instanceManager.registry.activeInstance,
                onPreviousSignedOut = { instanceManager.destroyCompanyInstanceStorage(removed.key) },
            )
        } else {
            syncInstanceRegistryState()
            instanceManager.destroyCompanyInstanceStorage(removed.key)
        }
        if (_state.value.pendingCertificateChange?.instanceKey == instanceKey) {
            _state.update { it.copy(pendingCertificateChange = null) }
        }
    }

    fun reportCertificateChange(change: PendingCertificateChange) {
        _state.update { it.copy(pendingCertificateChange = change) }
    }

    fun clearPendingCertificateChange() {
        _state.update { it.copy(pendingCertificateChange = null) }
    }

    private fun syncInstanceRegistryState() {
        val registry = instanceManager.registry
        val policy = currentInstancePolicy()
        syncExternalLinkPolicy()
        _state.update { cur ->
            cur.copy(
                activeInstance = registry.findByKey(activeScope.instance.key) ?: activeScope.instance,
                instances = registry.currentState.instances,
                instancePolicy = policy,
                managedPolicy = instanceManager.managedPolicy,
            )
        }
    }

    /** Looks at this device's management settings now, and again whenever the system says they changed. */
    private fun observeManagedSettings() {
        if (!YuyuBrand.TEAM_INSTANCES) return
        ContextCompat.registerReceiver(
            context,
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) = refreshManagedPolicy()
            },
            IntentFilter(Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    /** Reads this device's management settings again and follows them. */
    internal fun refreshManagedPolicy() {
        if (!YuyuBrand.TEAM_INSTANCES) return
        scope.launch {
            withContext(Dispatchers.IO) { instanceManager.refreshManagedPolicy() }
            applyCurrentPolicy()
        }
    }

    /**
     * Brings the server in use, what is shown and what is connected in line with the policy in force
     * now, which changes with the management settings, with what the server answers and with time.
     */
    private fun applyCurrentPolicy() {
        val target = instanceManager.registry.activeInstance
        val inUse = activeScope.instance
        if (target.key != inUse.key || !target.hasSameAccountRoutesAs(inUse)) {
            if (target.key != inUse.key) cancelCompanySignIn()
            activateInstance(target)
            return
        }
        val previous = _state.value.instancePolicy
        val current = currentInstancePolicy()
        val isPolicyNew = previous != current
        syncInstanceRegistryState()
        if (isPolicyNew) {
            if (previous.allowOfficialWebLinks && !current.allowOfficialWebLinks) {
                activeScope.account.voiceSessions.value.recheckCloudVoicePolicy()
            }
            rebuildVisibleHosts()
            val relayChanged = previous.allowedRelayOrigins != current.allowedRelayOrigins ||
                previous.hasServerRelayList != current.hasServerRelayList || previous.blocks != current.blocks
            if (relayChanged && activeScope.instance.isSelfHosted) {
                externalPairing.relayPolicyChanged()
                pairingOwners.values.toList().forEach { it.recheckPairingRelay() }
                hostModels.values.toList().forEach { it.remote?.relayPolicyChanged() }
            }
            syncRegionsActive()
        }
    }

    private suspend fun onSignInPolicy(key: String) = withContext(Dispatchers.Main.immediate) {
        if (activeScope.instance.key == key) applyCurrentPolicy()
    }

    private fun followActiveServer(hasJustAnswered: Boolean) {
        companyServerMonitor.follow(
            activeScope.instance.takeIf { it.isSelfHosted && !it.isRecoveryBlocked },
            hasJustAnswered = hasJustAnswered,
        )
    }

    /** The certificate of a saved server is the trusted one after all, so nothing is left to settle. */
    internal fun onCertificateFoundUnchanged(instanceKey: String) {
        if (_state.value.pendingCertificateChange?.instanceKey != instanceKey) return
        clearPendingCertificateChange()
        if (activeScope.instance.key == instanceKey) companyServerMonitor.checkNow()
    }

    /** Looks again now at how the company server in use answers. */
    internal fun recheckActiveCompanyServer() {
        refreshManagedPolicy()
        companyServerMonitor.checkNow(isAskedFor = true)
    }

    /** Follows what the company server in use said about itself, and returns how long its sign-in still lasts. */
    private suspend fun onCompanyServerAnswered(): Long? {
        val answering = activeScope
        if (_state.value.pendingCertificateChange?.instanceKey == answering.instance.key) clearPendingCertificateChange()
        applyCurrentPolicy()
        if (activeScope !== answering) return null
        val signedIn = answering.account.check() as? AccountStatus.SignedIn
        return signedIn?.account?.accessExpiresAtMs?.let { it - System.currentTimeMillis() }
    }

    internal fun isDeviceOnline(): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return true
        return runCatching { cm.activeNetwork != null }.getOrDefault(true)
    }

    private fun activateInstance(
        target: ServerInstance,
        prepared: InstanceScope? = null,
        onPreviousSignedOut: () -> Unit = {},
    ) {
        val previousScope = activeScope
        val staysInvited = isAtInvitation && previousScope.instance.key != target.key
        cancelPendingOAuth()
        externalPairing.clear()
        incomingLinkJob?.cancel()
        regionsSyncJob?.cancel()
        scopeObserversJob?.cancel()
        teams.reads.setActive(false)
        offlineAutoHealJob?.cancel()

        // Disconnect and purge every in-memory host, request, notification digest, and avatar from the previous instance.
        botCatchUpJobs.values.forEach { it.cancel() }
        botCatchUpJobs.clear()
        subscriptionAlerts?.clear(hostModels.keys)
        pendingExpiry = null
        pendingSessionNotice = null
        _state.update { it.copy(visibleHostsInitialized = false) }
        val previousHostIds = hostModels.keys.toList()
        for (id in previousHostIds) {
            pairingRequests.onHostDropped(id)
            agentInbox.removeHost(id)
            clearLiveUpdateStateForHost(id)
            notifications.removeHost(id)
            taskScreenState.clearInMemoryForHost(id)
            hostModels.remove(id)?.stop()
        }
        demoHostIds.clear()
        demoChannel = null
        clearAllLiveDigests()
        liveUpdateReducer.reset()
        liveUpdates.cancel()

        val nextScope = prepared ?: instanceManager.createScope(target)
        if (previousScope.instance.key == target.key && prepared == null) {
            // Rebuilding the same server after a certificate change keeps the sign-in.
            nextScope.routineDrafts = previousScope.routineDrafts
        } else {
            previousScope.clearRoutineDrafts()
            genUiDrafts.clearAll()
            botRename.clearAll()
            homeShowAllKeys.clear()
            clearAllBotChatOrders(clearOwner = true)
        }
        notifications.retainTypedAnswers(emptySet())
        previousScope.account.endVoice()
        activeScope = nextScope
        typedAnswers = answerInbox(nextScope)
        botReplyCatchUp = replyTracker(nextScope)
        stoppedWorkflowBanners = workflowBanners(nextScope)
        nextScope.regions.cellularOnly = lastCellularOnly
        nextScope.account.setForeground(foregroundState.isInForeground())
        pendingBotShareDispatcher = shareDispatcherFor(nextScope)
        // Leaving a company server also signs out of it, unseen here, so another account may be the one back on it.
        if (prepared != null) currentSignedInAccountId()?.let(pendingBotShareDispatcher::pruneForAccountChange)
        syncExternalLinkPolicy()
        SiteIconRegistry.attach(nextScope.siteIcons)
        AccountAvatarRegistry.attach(nextScope.accountAvatars)
        BotAvatarRegistry.clear()
        BotAvatarRegistry.attach(nextScope.layout.cacheRoot)
        ServerCache.attach(nextScope.layout.cacheRoot)
        nextScope.drafts.warmUpAsync()
        nextScope.newSessionDrafts.store.warmUpAsync()

        scope.launch {
            previousScope.deactivateForSwitch(
                keepSignIn = previousScope.instance.key == target.key,
                onSignedOut = onPreviousSignedOut,
            )
            AccountAvatarRegistry.clear()
            SiteIconRegistry.clear()
            val profile = (nextScope.account.status.value as? AccountStatus.SignedIn)?.account?.profile
            AccountAvatarRegistry.syncForAccount(accountId = profile?.id, rawUrl = profile?.avatarUrl)
        }

        val regState = instanceManager.registry.currentState
        val policy = currentInstancePolicy()
        _state.update { cur ->
            cur.copy(
                activeInstance = target,
                instances = regState.instances,
                instancePolicy = policy,
                managedPolicy = instanceManager.managedPolicy,
                hosts = emptyList(),
                hostFilter = null,
                otherAccountHostCount = 0,
                ownRelayDiscovery = nextScope.ownRelayDiscoveryStore.summary(),
                ownRelayDiscoveries = nextScope.ownRelayDiscoveryStore.summaries(),
                pendingCertificateChange = cur.pendingCertificateChange?.takeIf { it.instanceKey == target.key },
            )
        }
        attachScopeObservers(nextScope)
        rebuildVisibleHosts(removedHostIds = previousHostIds)
        followActiveServer(hasJustAnswered = prepared != null)
        if (staysInvited) showInvitation()
    }

    /** Whether the user looks at an invitation, or at a page that was opened from there. */
    private val isAtInvitation: Boolean
        get() = teams.invitation.isOverWelcome ||
            AppRoute.JoinTeam in activeTabStacks[_state.value.section].orEmpty()

    /** Shows the page of the invitation, also once more when another server was taken into use for it. */
    private fun showInvitation() {
        teams.invitation.isOverWelcome = false
        navigateTo(AppRoute.JoinTeam)
    }

    /** Opens an invitation once the user is through with what they do about a team. */
    private var nextInvitation: Job? = null

    /** Shows what an invitation in a link is to. It is up to the user whether anything comes of that. */
    private fun openInvitation(link: String) {
        nextInvitation?.cancel()
        if (teams.errand.value == null) {
            openInvitationNow(link)
        } else {
            nextInvitation = scope.launch {
                teams.awaitNoErrand()
                openInvitationNow(link)
            }
        }
    }

    private fun openInvitationNow(link: String) {
        teams.closeInvitation()
        teams.invitation.open(link)
        if (_state.value.phase == AppPhase.Welcome) {
            teams.invitation.isOverWelcome = true
        } else {
            navigateTo(AppRoute.JoinTeam)
        }
    }

    /** The user leaves the invitation, so its page does not come back either for a server that was just changed. */
    internal fun leaveInvitation() {
        if (_navigationQueue.value == AppRoute.JoinTeam) consumePendingRoute()
    }

    /** Forgets the invitation once nothing leads back to its page. */
    internal fun closeLeftInvitation() {
        val isOpen = teams.invitation.isOverWelcome || _navigationQueue.value == AppRoute.JoinTeam ||
            activeTabStacks.values.any { AppRoute.JoinTeam in it }
        if (!isOpen && teams.invitation.pages == 0) {
            teams.closeInvitation()
            hostedTeams.closeInvitation()
        }
    }

    /** Opens [team], which the user just joined, and goes on with getting this phone in. */
    internal fun openJoinedTeam(team: String) {
        if (_state.value.phase == AppPhase.Welcome) finishWelcome()
        openTeam(activeScope.instance.key, team)
        teams.enter(team)
    }

    private var regionsSyncJob: Job? = null

    private suspend fun applyRegionsActive() {
        val policy = currentInstancePolicy()
        val signedIn = account.status.value is AccountStatus.SignedIn
        val active = policy.allowOfficialRelay && signedIn && !_state.value.localMode && _state.value.relayEnabled
        regions.setActive(active)
        hostModels.values.forEach {
            it.refreshRelayPolicy()
            it.maybeBackfillDaemonAccount()
        }
    }

    private fun syncRegionsActive(notifyChannels: Boolean = false) {
        regionsSyncJob?.cancel()
        regionsSyncJob = scope.launch {
            applyRegionsActive()
            if (notifyChannels) {
                hostModels.values.toList().forEach { it.remote?.relayChanged() }
            }
        }
    }

    private fun rebuildVisibleHosts(
        removedHostIds: Collection<String> = emptyList(),
        clearBotAvatars: Boolean = false,
    ) {
        val currentAccountId = (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id
        val groups = knownHostStore.accountGroups(currentAccountId)
        // Locked down, no saved computer is reached either, however it would be.
        val visible = if (currentInstancePolicy().isLockedDown) emptyList() else groups.current
        val desiredIds = visible.map { it.id }.toSet()

        // Stop host channels that are no longer visible under the active account.
        val toRemove = hostModels.keys.filter { it !in desiredIds && it !in demoHostIds }
        for (id in toRemove) {
            val forgotten = knownHostStore.hosts.none { it.id == id }
            pairingRequests.onHostDropped(id)
            agentInbox.removeHost(id)
            clearLiveUpdateStateForHost(id)
            notifications.removeHost(id)
            taskScreenState.clearInMemoryForHost(id)
            // Locked down or signed out, a computer is out of reach but still paired, and so is what waits for it.
            botCatchUpJobs.remove(id)?.cancel()
            if (forgotten) {
                subscriptionAlerts?.removeHost(id)
                pendingBotShareDispatcher.removeHost(id)
                botReplyCatchUp.forgetHost(id)
                genUiDrafts.removeHost(id)
                clearHomeShowAllForHost(id)
                removeBotChatOrdersForHost(id)
            }
            hostModels.remove(id)?.let {
                botRename.clearHost(it)
                it.stopSavingCache()
                it.stop()
            }
            if (forgotten) {
                deviceCache.remove(id)
                activeScope.resetUsage(id)
            }
            BotAvatarRegistry.evictHost(id)
        }
        if (toRemove.isNotEmpty()) updateReadAheadEligibility()
        if (clearBotAvatars) {
            deviceCache.clearUsage()
            activeScope.resetUsage()
            BotAvatarRegistry.clear()
            if (!isCompanySignInExpired(activeScope.instance, account.status.value)) {
                pendingBotShareDispatcher.pruneForAccountChange(currentAccountId)
            }
        }

        // Freshly paired channels are already installed by pairComputer.
        for (known in visible) {
            if (known.id !in hostModels) {
                val ch = RemoteChannel(
                    host = known,
                    clientProvider = { clientInfo },
                    deviceKey = { deviceKeyStore.key() },
                    store = knownHostStore,
                    relay = buildRelayAccess(),
                    // Use elapsedRealtime() so Doze sleep counts toward host silence detection.
                    nowMonotonicMs = { SystemClock.elapsedRealtime() },
                    peers = peerSystem,
                )
                hostModels[known.id] = HostModel(known, ch, deviceCache, this, drafts = drafts, pictures = activeScope.pictures.of(known.id))
                hostModels.getValue(known.id).observeSubscriptionAlerts(::onSubscriptionAttention)
                // After the model listens: a computer on the same network is online within milliseconds.
                ch.start()
            }
        }

        val otherCount = groups.otherAccounts.values.sumOf { it.size }
        _state.update { cur ->
            val validFilter = cur.hostFilter?.takeIf { id -> hostModels.containsKey(id) }
            if (validFilter != cur.hostFilter) {
                prefs.edit().remove(KEY_COMPUTER_FILTER).apply()
            }
            cur.copy(
                hosts = orderedVisibleHosts(cur.hostOrder),
                visibleHostsInitialized = true,
                hostFilter = validFilter,
                otherAccountHostCount = otherCount,
            )
        }
        visibleHostsAccountId = currentAccountId
        typedAnswers.syncIfNeeded()
        resumeSessionNotice()
        subscriptionAlerts?.reconcile(subscriptionHosts())
        pendingExpiry?.let { notice ->
            pendingExpiry = null
            openSubscriptionNotice(notice)
        }
        syncOwnRelays((toRemove + removedHostIds).distinct())
        syncWidgetsAndLiveNotifications()
    }

    fun buildRelayAccess(): RemoteChannel.RelayAccess =
        activeScope.relayAccess { !_state.value.localMode && _state.value.relayEnabled }

    /** 根据当前默认网络能力判断是否处于仅蜂窝移动网络（无 Wi-Fi / 以太网 / VPN）。 */
    private fun isCellularOnlyCapabilities(caps: NetworkCapabilities?): Boolean? {
        if (caps == null) return null
        val hasCellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
        val hasLocalOrVpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        return when {
            hasLocalOrVpn -> false
            hasCellular -> true
            else -> null
        }
    }

    private fun linkPropertiesFingerprint(lp: LinkProperties): String {
        val iface = lp.interfaceName.orEmpty()
        val addrs = lp.linkAddresses.map { it.toString() }.sorted().joinToString(",")
        val dns = lp.dnsServers.mapNotNull { it.hostAddress }.sorted().joinToString(",")
        return "$iface|$addrs|$dns"
    }

    private fun snapshotReadAheadNetwork(
        cm: ConnectivityManager,
        network: Network?,
        capabilities: NetworkCapabilities?,
    ): ThreadReadAhead.Network? {
        if (network == null || capabilities == null) return null
        return runCatching {
            val hasNotMetered = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            val hasNotRoaming = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING)
            } else {
                true
            }
            readAheadNetworkState(
                hasNotMetered = hasNotMetered,
                hasNotRoaming = hasNotRoaming,
                restrictBackgroundStatus = cm.restrictBackgroundStatus,
                networkHandle = network.networkHandle,
            )
        }.getOrNull()
    }

    private fun queryReadAheadNetwork(cm: ConnectivityManager): ThreadReadAhead.Network? {
        val active = runCatching { cm.activeNetwork }.getOrNull() ?: return null
        val capabilities = runCatching { cm.getNetworkCapabilities(active) }.getOrNull() ?: return null
        return snapshotReadAheadNetwork(cm, active, capabilities)
    }

    private fun handleNetworkTransition(
        filter: NetworkTransitionFilter,
        decision: NetworkTransitionFilter.Decision,
        nextReadAheadNetwork: ThreadReadAhead.Network?,
    ) {
        if (decision.stale) return
        val previous = lastCellularOnly
        lastCellularOnly = decision.cellularOnly
        val transitioned = decision.transition != NetworkTransitionFilter.Transition.NONE
        // A handoff can supersede a queued pairing update even when the type stays the same.
        if (transitioned || previous != decision.cellularOnly) scope.launch {
            val current = filter.forDelivery(decision) ?: return@launch
            pairingOwners.values.forEach { it.setCellularOnly(current.cellularOnly) }
            if (!transitioned) {
                hostModels.values.forEach { it.remote?.setCellularOnly(current.cellularOnly) }
            }
        }
        when (readAheadNetworkTracker.onNetworkTransition(nextReadAheadNetwork, decision.transition)) {
            ReadAheadNetworkTracker.Action.NONE -> Unit
            ReadAheadNetworkTracker.Action.UPDATE_ELIGIBILITY -> scope.launch { updateReadAheadEligibility() }
            ReadAheadNetworkTracker.Action.NETWORK_CHANGED -> scope.launch { notifyReadAheadNetworkChanged() }
        }
        if (!transitioned) return
        val recoveredOrChanged = decision.transition == NetworkTransitionFilter.Transition.RECOVERED ||
            decision.transition == NetworkTransitionFilter.Transition.CHANGED
        // ConnectivityManager 回调运行在 binder 线程，需切回主线程读取 hostModels，并在 IO 线程清理旧连接池
        scope.launch(Dispatchers.IO) {
            runCatching { OkHttpRelaySocket.evictConnections() }
            runCatching { AccountService.evictConnections() }
            runCatching { activeScope.evictConnections() }
            runCatching { AccountAvatarStore.evictConnections() }
            runCatching { RelayRegionService.evictConnections() }
            runCatching { Discovery.evictConnections() }
            if (recoveredOrChanged) {
                runCatching { regions.onNetworkRecovered() }
                runCatching { refreshAccountAvatar(force = false, resetRetry = true, cancelInFlight = true) }
            }
        }
        scope.launch {
            filter.forDelivery(decision)?.let { current ->
                companyServerMonitor.checkNow()
                hostModels.values.toList().forEach { it.remote?.networkChanged(cellularOnly = current.cellularOnly) }
            }
            if (recoveredOrChanged) {
                if (foregroundState.isInForeground()) scope.launch { account.wake() }
                lastAutoHealAtMs = 0L
                lastAutoHealCooldownMs = OFFLINE_AUTO_HEAL_COOLDOWN_MS
                healOfflineHostsIfNeeded()
            }
        }
    }

    private fun observeNetworkChanges() {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        val initialNetwork = runCatching { cm.activeNetwork }.getOrNull()
        val initialCapabilities = runCatching {
            initialNetwork?.let { cm.getNetworkCapabilities(it) }
        }.getOrNull()
        val initialCellular = isCellularOnlyCapabilities(initialCapabilities)
        lastCellularOnly = initialCellular
        readAheadNetworkTracker.onNetworkTransition(
            next = snapshotReadAheadNetwork(cm, initialNetwork, initialCapabilities),
            transition = NetworkTransitionFilter.Transition.NONE,
        )
        runCatching {
            ContextCompat.registerReceiver(
                context,
                object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        desktopCostSignals.tryEmit(Unit)
                        val next = queryReadAheadNetwork(cm)
                        if (readAheadNetworkTracker.onDataSaverChanged(next) ==
                            ReadAheadNetworkTracker.Action.UPDATE_ELIGIBILITY
                        ) {
                            scope.launch { updateReadAheadEligibility() }
                        }
                    }
                },
                IntentFilter(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
        }
        val filter = NetworkTransitionFilter(
            initialNetworkHandle = initialNetwork?.networkHandle,
            initialCellularOnly = initialCellular,
        )
        val coordinator = NetworkTransitionCoordinator(
            filter = filter,
            scope = scope,
            clockMs = { SystemClock.elapsedRealtime() },
            onDecision = { decision ->
                val network = if (decision.transition == NetworkTransitionFilter.Transition.LOST) {
                    null
                } else {
                    queryReadAheadNetwork(cm)
                }
                if (!decision.stale && decision.transition == NetworkTransitionFilter.Transition.NONE) {
                    desktopCostSignals.tryEmit(Unit)
                }
                handleNetworkTransition(filter, decision, network)
            },
        )
        runCatching {
            cm.registerDefaultNetworkCallback(
                object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull()
                        coordinator.onAvailable(
                            networkHandle = network.networkHandle,
                            cellularOnly = isCellularOnlyCapabilities(caps),
                        )
                    }

                    override fun onLost(network: Network) {
                        coordinator.onLost(network.networkHandle)
                    }

                    override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                        // 仅当「是否仅蜂窝」状态发生翻转时触发切网通知，避免信号强弱波动引起无意义重探
                        val cellular = isCellularOnlyCapabilities(networkCapabilities)
                        coordinator.onCapabilitiesChanged(
                            networkHandle = network.networkHandle,
                            cellularOnly = cellular,
                        )
                    }

                    override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                        val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull()
                        val fingerprint = runCatching { linkPropertiesFingerprint(linkProperties) }.getOrNull()
                        coordinator.onLinkPropertiesChanged(
                            networkHandle = network.networkHandle,
                            linkFingerprint = fingerprint,
                            cellularOnly = isCellularOnlyCapabilities(caps),
                        )
                    }
                },
            )
        }
    }

    /** Loads offline demo host(s) in debug/benchmark builds without touching real paired hosts. */
    fun loadDemoHostIfEmpty(
        bench: Boolean = false,
        benchLists: Boolean = false,
        benchBots: Boolean = false,
    ) {
        if (hostModels.isNotEmpty()) return
        val nowMs = System.currentTimeMillis().toDouble()
        val demoChannel = FixtureChannel.demo(
            nowMs = nowMs,
            bench = bench,
            benchLists = bench && benchLists,
            benchBots = bench && benchBots,
            includeInboxSamples = !bench,
            chinese = YuyuStrings.isChinese(),
        )
        this.demoChannel = demoChannel
        val demoKnown = KnownHost(
            name = "MacBook Pro",
            publicKey = ByteArray(32) { (it + 1).toByte() },
            addresses = listOf(DirectAddress("192.168.1.42", 42420)),
            platform = "macOS",
            version = "0.1.22",
            deviceName = Build.MODEL ?: "Pixel 8",
        )
        val model = HostModel(demoKnown, demoChannel, null, this, drafts = drafts)
        demoHostIds += model.id
        hostModels[model.id] = model

        if (!bench) {
            val linuxChannel = FixtureChannel.demoLinux(nowMs = nowMs)
            val linuxKnown = KnownHost(
                name = "Ubuntu Workstation",
                publicKey = ByteArray(32) { (it + 33).toByte() },
                addresses = listOf(DirectAddress("192.168.1.88", 42420)),
                platform = "linux",
                version = "0.1.20",
                deviceName = Build.MODEL ?: "Pixel 8",
            )
            val linuxModel = HostModel(linuxKnown, linuxChannel, null, this, drafts = drafts)
            demoHostIds += linuxModel.id
            hostModels[linuxModel.id] = linuxModel

            val offlineChannel = FixtureChannel(
                fallback = { _, _ -> throw HostRpcException("offline", "Computer is offline") },
            )
            val offlineKnown = KnownHost(
                name = "build-01",
                publicKey = ByteArray(32) { (it + 65).toByte() },
                addresses = listOf(DirectAddress("192.168.1.99", 42420)),
                platform = "linux",
                version = "0.1.22",
                deviceName = Build.MODEL ?: "Pixel 8",
            )
            val offlineModel = HostModel(offlineKnown, offlineChannel, null, this, drafts = drafts)
            offlineModel.loadOfflineDemoLists(
                cached = CachedLists(
                    savedAt = (nowMs - 1_800_000.0).toLong(),
                    projects = listOf(
                        Project(
                            path = "/srv/release-pipeline",
                            name = "release-pipeline",
                            missing = false,
                            lastOpenedAt = nowMs - 2_000_000.0,
                            pinnedAt = nowMs - 2_000_000.0,
                            pinScope = PinScope.SIDEBAR,
                        ),
                        Project(
                            path = "/srv/worker-scripts",
                            name = "worker-scripts",
                            missing = false,
                            lastOpenedAt = nowMs - 5_400_000.0,
                        ),
                    ),
                    noProject = NoProject(sidebarPins = true),
                    sessions = listOf(
                        SessionSummary(
                            id = "sess-offline-1",
                            agentId = "codex",
                            projectPath = "/srv/release-pipeline",
                            scratch = false,
                            title = "Package nightly release",
                            status = SessionStatus.READY,
                            attention = SessionAttention.NONE,
                            permissionCount = 0,
                            createdAt = nowMs - 7_200_000.0,
                            updatedAt = nowMs - 1_900_000.0,
                            origin = SessionOrigin.USER,
                            branch = "release/0.1",
                            pinnedAt = nowMs - 600_000.0,
                            pinScope = PinScope.SIDEBAR,
                        ),
                        SessionSummary(
                            id = "sess-offline-2",
                            agentId = "codex",
                            projectPath = "/srv/worker-scripts",
                            scratch = false,
                            title = "Prune stale container layers",
                            status = SessionStatus.READY,
                            attention = SessionAttention.NONE,
                            permissionCount = 0,
                            createdAt = nowMs - 10_800_000.0,
                            updatedAt = nowMs - 5_400_000.0,
                            origin = SessionOrigin.USER,
                            branch = "main",
                        ),
                    ),
                ),
                lastOnlineAtMs = (nowMs - 1_800_000.0).toLong(),
            )
            demoHostIds += offlineModel.id
            hostModels[offlineModel.id] = offlineModel
        }

        _state.update {
            it.copy(
                phase = AppPhase.Main,
                hosts = orderedVisibleHosts(it.hostOrder),
                visibleHostsInitialized = true,
            )
        }
    }

    /** Plays the rest of the bench session's running turn on the demo computer, at an agent's pace. */
    fun playBenchTurn() {
        val channel = demoChannel ?: return
        scope.launch(Dispatchers.Default) { BenchThread.play(channel, System.currentTimeMillis().toDouble()) }
    }

    fun hostById(id: String): HostModel? = hostModels[id]

    fun pairedBotHomeHostById(id: String): HostModel? =
        hostModels[id]?.takeIf { it.isPairedBotHomeHost }

    fun finishWelcome() {
        _state.update { it.copy(phase = AppPhase.Main, scannerRequest = null) }
        if (teams.invitation.isOverWelcome) showInvitation()
        scope.launch(Dispatchers.IO) {
            prefs.edit().putBoolean("welcomeFinished", true).remove(ONBOARDING_STEPS).commit()
        }
    }

    /** The onboarding's steps as last left, so a launch after Android ended the app comes back to them. */
    fun savedOnboardingSteps(): List<String> =
        prefs.getString(ONBOARDING_STEPS, null)?.split(',')?.filter { it.isNotEmpty() }.orEmpty()

    fun saveOnboardingSteps(steps: List<String>) {
        if (_state.value.phase != AppPhase.Welcome) return
        prefs.edit().putString(ONBOARDING_STEPS, steps.joinToString(",")).apply()
    }

    fun setSection(section: AppSection) {
        // The other tabs are about the computers, so a team is not open beside them.
        if (section != AppSection.Sessions) teams.open(activeScope.instance.key, AppTeams.COMPUTERS)
        val previous = _state.value.section
        _state.update { it.copy(section = section, computerMenuOpen = false) }
        if (previous != section) {
            pendingSessionNotice = null
            navigationEpoch += 1L
        }
    }

    fun setHostFilter(hostId: String?) {
        val valid = hostId?.takeIf { it.isNotBlank() && hostModels.containsKey(it) }
        val editor = prefs.edit()
        if (valid == null) editor.remove(KEY_COMPUTER_FILTER) else editor.putString(KEY_COMPUTER_FILTER, valid)
        editor.apply()
        _state.update { it.copy(hostFilter = valid, computerMenuOpen = false) }
    }

    /**
     * Picks a computer (or null for All) from [ComputerPickerSheet] or quick menu:
     * persists the filter across launches, and opens the host page immediately when that computer
     * requires a Kettu desktop update.
     */
    fun pickComputer(hostId: String?) {
        teams.open(activeScope.instance.key, AppTeams.COMPUTERS)
        setHostFilter(hostId)
        val picked = hostId?.let { hostModels[it] } ?: return
        if (picked.state.value.needsYuyuUpdate) {
            navigateTo(AppRoute.Host(picked.id))
        }
    }

    /** Opens a team of any saved server, and takes that server into use when another one is. */
    internal fun openTeam(serverKey: String, team: String): Boolean {
        if (activeScope.instance.key != serverKey && !switchInstance(serverKey)) return false
        teams.open(serverKey, team)
        setSection(AppSection.Sessions)
        return true
    }

    /** A team that is not over for the user, whether its server is in use or not, or null when there is no such team. */
    internal suspend fun findTeam(id: String): FoundTeam? {
        for (server in _state.value.instances) {
            val teams = instanceManager.teamsOf(server) ?: continue
            teams.load()
            val view = teams.directory.value?.state?.value?.teams?.firstOrNull { it.id == id } ?: continue
            if (view.ending?.isOver != true) return FoundTeam(server, view)
        }
        return null
    }

    /** Opens the team that another device waits in, which showed its code to this phone, and goes on with that. */
    internal fun openScanned(device: ScannedDevice) {
        scope.launch {
            val found = findTeam(device.team)
            if (found == null) {
                showToast(YuyuTeamStrings.t("That’s not an approval code"))
            } else if (openTeam(found.server.key, device.team) && found.view.standing == TeamStanding.APPROVED) {
                teams.begin(TeamErrand.Scanned(device.team, device))
            }
        }
    }

    /** Goes on with a code that any of the app's scanners read, when it is that of a device that waits in a team. */
    internal fun openApprovalCode(text: String): Boolean {
        if (isInviteLink(text)) {
            openInvitation(text)
            return true
        }
        val device = approvalCode(text) ?: return false
        openScanned(device)
        return true
    }

    private fun isInviteLink(text: String) = "://" in text && acceptsTeamLink && TeamInvitation.of(text) != null

    internal fun isApprovalCode(text: String): Boolean = approvalCode(text) != null || isInviteLink(text)

    private fun approvalCode(text: String): ScannedDevice? = if (teamsVisible) ScannedDevice.of(text) else null

    /** Reads the teams because the user asked for it, and looks whether their server answers again. */
    internal suspend fun readTeams() {
        if (activeScope.instance.isSelfHosted) refreshManagedPolicy()
        companyServerMonitor.pullTeams()
    }

    /** Goes back to the user's own computers, or to those on this server where the company allows no other. */
    internal fun backToMyComputers() {
        if (!activeScope.instance.isOfficial) switchInstance(ServerInstance.OFFICIAL_KEY)
        teams.open(activeScope.instance.key, AppTeams.COMPUTERS)
    }

    /** Persists this device's own order for Home's horizontal Bots strip. */
    fun setHomeBotOrder(keys: List<String>) {
        val cleaned = keys.filter { it.isNotBlank() }.distinct()
        prefs.edit().putString(KEY_HOME_BOT_ORDER, cleaned.joinToString("\n")).apply()
        _state.update { it.copy(homeBotOrder = cleaned) }
    }

    /** Whether [hostId] has yet to take the last move of its Bots made here. */
    internal fun isBotOrderUnsent(hostId: String): Boolean =
        hostId in prefs.getStringSet(KEY_HOME_BOT_ORDER_UNSENT, null).orEmpty()

    internal fun setBotOrderUnsent(hostId: String, unsent: Boolean) {
        val saved = prefs.getStringSet(KEY_HOME_BOT_ORDER_UNSENT, null).orEmpty()
        val next = if (unsent) saved + hostId else saved - hostId
        prefs.edit().putStringSet(KEY_HOME_BOT_ORDER_UNSENT, next).apply()
    }

    /** Moves [key] immediately before [beforeKey] (or to end when null) in Home's Bots strip. */
    fun moveHomeBot(key: String, beforeKey: String?, currentVisibleKeys: List<String>) {
        if (key == beforeKey) return
        val base = currentVisibleKeys.toMutableList()
        val from = base.indexOf(key)
        if (from < 0) return
        val moved = base.removeAt(from)
        val insertAt = if (beforeKey != null) base.indexOf(beforeKey).takeIf { it >= 0 } ?: base.size else base.size
        base.add(insertAt, moved)
        // Preserve any keys from temporarily hidden/offline hosts at the tail.
        val tail = _state.value.homeBotOrder.filterNot { it in base }
        setHomeBotOrder(base + tail)
    }

    fun setComputerMenuOpen(open: Boolean) {
        _state.update { it.copy(computerMenuOpen = open) }
    }

    fun setHomeGroupMode(mode: HomeGroupMode) {
        prefs.edit().putString("homeGroupMode", if (mode == HomeGroupMode.Project) "project" else "status").apply()
        _state.update { it.copy(homeGroupMode = mode) }
    }

    fun toggleFoldParent(parentKey: String) {
        val next = _state.value.foldedParents.toMutableSet()
        if (!next.add(parentKey)) next.remove(parentKey)
        prefs.edit().putStringSet("foldedParents", HashSet(next)).apply()
        _state.update { it.copy(foldedParents = next) }
    }

    /** 按本机自定义主机顺序排列当前可见主机列表，一处修改同时联动首页、顶栏选择器与电脑管理页。 */
    private fun orderedVisibleHosts(savedOrder: List<String> = _state.value.hostOrder): List<HostModel> =
        HomeSequenceOrder.ordered(
            items = hostModels.values.toList(),
            savedOrder = savedOrder,
            id = { it.id },
        )

    /** 持久化并更新首页项目布局偏好（按电脑分组 / 平铺列表）。 */
    fun setHomeProjectLayout(layout: HomeProjectLayout) {
        if (_state.value.homeProjectLayout == layout) return
        prefs.edit().putString(HomeDisplayStorageKeys.PROJECT_LAYOUT, layout.rawValue).apply()
        _state.update { it.copy(homeProjectLayout = layout) }
    }

    /** 持久化并更新首页项目浏览样式偏好（两层项目列表 / 展开树）。 */
    fun setHomeProjectStyle(style: HomeProjectStyle) {
        if (_state.value.homeProjectStyle == style) return
        prefs.edit().putString(HomeDisplayStorageKeys.PROJECT_STYLE, style.rawValue).apply()
        _state.update { it.copy(homeProjectStyle = style) }
    }

    /** 持久化并更新首页项目排序偏好（自定义 / 最近活跃 / 按名称）。 */
    fun setHomeProjectSort(sort: HomeProjectSort) {
        if (_state.value.homeProjectSort == sort) return
        prefs.edit().putString(HomeDisplayStorageKeys.PROJECT_SORT, sort.rawValue).apply()
        _state.update { it.copy(homeProjectSort = sort) }
    }

    /** 持久化并更新首页是否展示无会话空项目开关。 */
    fun setHomeShowEmptyProjects(show: Boolean) {
        if (_state.value.homeShowEmptyProjects == show) return
        prefs.edit().putBoolean(HomeDisplayStorageKeys.SHOW_EMPTY_PROJECTS, show).apply()
        _state.update { it.copy(homeShowEmptyProjects = show) }
    }

    /** 持久化并更新首页是否显示顶部 Bots 区块开关。 */
    fun setHomeShowBots(show: Boolean) {
        if (_state.value.homeShowBots == show) return
        prefs.edit().putBoolean(HomeDisplayStorageKeys.SHOW_BOTS, show).apply()
        _state.update { it.copy(homeShowBots = show) }
    }

    /** 在首页编辑电脑顺序时重排当前可见主机，保留隐藏或其他账号主机的原槽位并同步联动全 App。 */
    fun moveHost(fromIndex: Int, toIndex: Int) {
        val current = _state.value
        val shownIds = current.hosts.map { it.id }
        val nextOrder = HomeSequenceOrder.move(
            fromIndex = fromIndex,
            toIndex = toIndex,
            shownIds = shownIds,
            savedOrder = current.hostOrder,
        )
        if (nextOrder == current.hostOrder) return
        writeStringListPref(HomeDisplayStorageKeys.HOST_ORDER, nextOrder)
        _state.update { cur ->
            cur.copy(
                hostOrder = nextOrder,
                hosts = orderedVisibleHosts(nextOrder),
            )
        }
    }

    /** 在首页平铺模式编辑顺序时跨主机重排项目并写入本机持久化顺序。 */
    fun moveFlatProject(shownIds: List<String>, fromIndex: Int, toIndex: Int) {
        val current = _state.value
        val nextOrder = HomeSequenceOrder.move(
            fromIndex = fromIndex,
            toIndex = toIndex,
            shownIds = shownIds,
            savedOrder = current.homeFlatProjectOrder,
        )
        if (nextOrder == current.homeFlatProjectOrder) return
        writeStringListPref(HomeDisplayStorageKeys.FLAT_PROJECT_ORDER, nextOrder)
        _state.update { it.copy(homeFlatProjectOrder = nextOrder) }
    }

    /** Persists a Bot's manual chat order on this device, keyed by `"$hostId/$botId"`. */
    fun setBotChatOrder(hostId: String, botId: String, order: BotChatOrder) {
        val key = "$hostId/$botId"
        val current = _state.value.botChatOrders
        if (current[key] == order) return
        val next = LinkedHashMap(current).apply { put(key, order) }
        writeBotChatOrdersPref(next)
        _state.update { it.copy(botChatOrders = next) }
    }

    internal fun removeBotChatOrder(hostId: String, botId: String) {
        val key = "$hostId/$botId"
        val current = _state.value.botChatOrders
        if (key !in current) return
        val next = current - key
        writeBotChatOrdersPref(next)
        _state.update { it.copy(botChatOrders = next) }
    }

    internal fun removeBotChatOrdersForHost(hostId: String) {
        val prefix = "$hostId/"
        val current = _state.value.botChatOrders
        if (current.keys.none { it.startsWith(prefix) }) return
        val next = current.filterKeys { !it.startsWith(prefix) }
        writeBotChatOrdersPref(next)
        _state.update { it.copy(botChatOrders = next) }
    }

    internal fun pruneBotChatOrdersForHost(hostId: String, validBotIds: Set<String>) {
        val current = _state.value.botChatOrders
        val next = pruneBotChatOrdersForHostMap(current, hostId, validBotIds)
        if (next === current) return
        writeBotChatOrdersPref(next)
        _state.update { it.copy(botChatOrders = next) }
    }

    internal fun reconcileBotChatOrdersForAccount(status: AccountStatus) {
        val decision = evaluateBotChatOrderAccountChange(botChatOrdersOwnerAccountId, status)
        if (decision.clearOrders) {
            clearAllBotChatOrders(clearOwner = false)
        }
        if (decision.nextOwnerAccountId != botChatOrdersOwnerAccountId) {
            botChatOrdersOwnerAccountId = decision.nextOwnerAccountId
            val editor = prefs.edit()
            if (decision.nextOwnerAccountId == null) {
                editor.remove(KEY_BOT_CHAT_ORDERS_ACCOUNT)
            } else {
                editor.putString(KEY_BOT_CHAT_ORDERS_ACCOUNT, decision.nextOwnerAccountId)
            }
            editor.apply()
        }
    }

    internal fun clearAllBotChatOrders(clearOwner: Boolean = false) {
        val hasOrders = _state.value.botChatOrders.isNotEmpty() || prefs.contains(KEY_BOT_CHAT_ORDERS)
        val shouldClearOwner = clearOwner && (botChatOrdersOwnerAccountId != null || prefs.contains(KEY_BOT_CHAT_ORDERS_ACCOUNT))
        if (!hasOrders && !shouldClearOwner) return
        val editor = prefs.edit()
        if (hasOrders) editor.remove(KEY_BOT_CHAT_ORDERS)
        if (shouldClearOwner) {
            botChatOrdersOwnerAccountId = null
            editor.remove(KEY_BOT_CHAT_ORDERS_ACCOUNT)
        }
        editor.apply()
        if (hasOrders) _state.update { it.copy(botChatOrders = emptyMap()) }
    }

    private fun readBotChatOrdersPref(): Map<String, BotChatOrder> {
        val raw = prefs.getString(KEY_BOT_CHAT_ORDERS, null) ?: return emptyMap()
        return runCatching { YuyuJson.decodeFromString<Map<String, BotChatOrder>>(raw) }.getOrDefault(emptyMap())
    }

    private fun writeBotChatOrdersPref(orders: Map<String, BotChatOrder>) {
        if (orders.isEmpty()) {
            prefs.edit().remove(KEY_BOT_CHAT_ORDERS).apply()
        } else {
            prefs.edit().putString(KEY_BOT_CHAT_ORDERS, YuyuJson.encodeToString(orders)).apply()
        }
    }

    /** 将当前可见的平铺顺序写入本机自定义序列，避免从最近活跃或名称排序切入拖拽时列表跳变。 */
    fun seedFlatProjectOrder(shownIds: List<String>) {
        val current = _state.value
        val nextOrder = HomeSequenceOrder.seed(shownIds = shownIds, savedOrder = current.homeFlatProjectOrder)
        if (nextOrder == current.homeFlatProjectOrder) return
        writeStringListPref(HomeDisplayStorageKeys.FLAT_PROJECT_ORDER, nextOrder)
        _state.update { it.copy(homeFlatProjectOrder = nextOrder) }
    }

    /** 设置单个首页分组折叠状态并持久化（如主机分组键 `host:$hostId`）。 */
    fun setHomeFold(key: String, open: Boolean) {
        val current = _state.value.homeFolds
        if (current[key] == open) return
        val next = HashMap(current).apply { put(key, open) }
        writeBooleanMapPref(KEY_HOME_FOLDS, next)
        _state.update { it.copy(homeFolds = next) }
    }

    /** 批量更新首页多个分组的折叠状态（用于菜单内「全部折叠 / 全部展开」）。 */
    fun setHomeFolds(updates: Map<String, Boolean>) {
        if (updates.isEmpty()) return
        val next = HashMap(_state.value.homeFolds).apply { putAll(updates) }
        if (next == _state.value.homeFolds) return
        writeBooleanMapPref(KEY_HOME_FOLDS, next)
        _state.update { it.copy(homeFolds = next) }
    }

    /** 从 SharedPreferences 安全读取字符串序列（JSON 数组格式，兼容空值与异常数据）。 */
    private fun readStringListPref(key: String): List<String> {
        val raw = prefs.getString(key, null) ?: return emptyList()
        return runCatching { YuyuJson.decodeFromString<List<String>>(raw) }
            .getOrElse { raw.split('\n').filter { it.isNotBlank() } }
    }

    /** 将字符串序列以 JSON 数组格式写入 SharedPreferences。 */
    private fun writeStringListPref(key: String, value: List<String>) {
        prefs.edit().putString(key, YuyuJson.encodeToString(value)).apply()
    }

    /** 从 SharedPreferences 安全读取布尔映射（用于持久化 `homeFolds`）。 */
    private fun readBooleanMapPref(key: String): Map<String, Boolean> {
        val raw = prefs.getString(key, null) ?: return emptyMap()
        return runCatching { YuyuJson.decodeFromString<Map<String, Boolean>>(raw) }.getOrDefault(emptyMap())
    }

    /** 将布尔映射以 JSON 对象格式写入 SharedPreferences。 */
    private fun writeBooleanMapPref(key: String, value: Map<String, Boolean>) {
        prefs.edit().putString(key, YuyuJson.encodeToString(value)).apply()
    }

    /** Returns true when a Bot has a legacy phone-only pin mark in device preferences. */
    fun isBotLocallyPinned(hostId: String, botId: String): Boolean =
        botPrefsStore.isPinned(hostId, botId)

    /** Toggles whether a Bot is pinned at the top of Bot lists on this device. */
    fun togglePinBot(hostId: String, botId: String) {
        val next = botPrefsStore.togglePin(hostId, botId)
        _state.update { it.copy(pinnedBots = next) }
    }

    /** Explicitly pins or unpins a Bot on this device. */
    fun setBotPinned(hostId: String, botId: String, pinned: Boolean) {
        val next = botPrefsStore.setPinned(hostId, botId, pinned)
        _state.update { it.copy(pinnedBots = next) }
    }

    /** Updates the Bot list sort order across Home and Bots screens. */
    fun setBotSortMode(mode: BotSortMode) {
        if (_state.value.botSortMode == mode) return
        val saved = botPrefsStore.setSortMode(mode)
        _state.update { it.copy(botSortMode = saved) }
    }

    fun setShowFinishedSubAgents(on: Boolean) {
        prefs.edit().putBoolean("showFinishedSubAgents", on).apply()
        _state.update { it.copy(showFinishedSubAgents = on) }
    }

    fun setLocalMode(on: Boolean) {
        prefs.edit().putBoolean("localMode", on).apply()
        _state.update { it.copy(localMode = on) }
        syncRegionsActive(notifyChannels = true)
    }

    fun setRelayEnabled(on: Boolean) {
        prefs.edit().putBoolean("relayEnabled", on).apply()
        _state.update { it.copy(relayEnabled = on) }
        syncRegionsActive(notifyChannels = true)
    }

    /** Persists the user's global official relay preference, normalizing any legacy own selection. */
    fun setPreferredRelay(preference: RelayPreference) {
        val normalized = RelayDisplay.normalizeGlobalOfficialPreference(preference)
        if (_state.value.preferredRelay == normalized &&
            prefs.getString("preferredRelay", null) == normalized.rawValue
        ) {
            return
        }
        prefs.edit().putString("preferredRelay", normalized.rawValue).apply()
        _state.update { it.copy(preferredRelay = normalized) }
        scope.launch { regions.setPreference(normalized) }
    }

    /** Whether relay nodes other people share are left out, kept on this device. */
    fun setOfficialNodesOnly(on: Boolean) {
        prefs.edit().putBoolean("officialNodesOnly", on).apply()
        _state.update { it.copy(officialNodesOnly = on) }
        scope.launch { regions.setOfficialOnly(on) }
    }

    /** Loads and normalizes the global official relay preference, migrating legacy own entries. */
    private fun loadNormalizedOfficialPreference(): RelayPreference {
        val stored = RelayPreference.fromRawValue(prefs.getString("preferredRelay", null))
        val normalized = RelayDisplay.normalizeGlobalOfficialPreference(stored)
        if (stored != normalized) {
            prefs.edit().putString("preferredRelay", normalized.rawValue).apply()
        }
        return normalized
    }

    /** Clears removed hosts and registers all active paired host own-relay endpoints with the region service. */
    fun syncOwnRelays(removedHostIds: Collection<String> = emptyList()) {
        val server = activeScope
        val endpoints = hostModels.values.flatMap { it.ownRelayEndpoints }
        val removed = removedHostIds.toList()
        scope.launch {
            for (id in removed) {
                server.regions.removeHost(id)
            }
            server.regions.registerOwnRelays(endpoints.filter { server.allowsOwnRelay(it.url) })
        }
    }

    /** Refreshes latency measurements across all official regions and known own relays. */
    suspend fun refreshRelaySpeeds() {
        val policy = currentInstancePolicy()
        val endpoints = hostModels.values
            .flatMap { it.ownRelayEndpoints }
            .filter { activeScope.allowsOwnRelay(it.url) }
        regions.registerOwnRelays(endpoints)
        syncRegionsActive()
        regions.setForeground(policy.allowOfficialRelay)
        regions.failed()
        regions.measureAll()
    }

    fun setAppearance(mode: AppearanceMode) {
        prefs.edit().putString("appearance", mode.key).apply()
        _state.update { it.copy(appearance = mode) }
    }

    fun setTextSizeStep(step: TextSizeStep?) {
        val editor = prefs.edit()
        if (step == null) editor.remove("textSizeStep") else editor.putInt("textSizeStep", step.index)
        editor.apply()
        _state.update { it.copy(textSizeStep = step) }
    }

    /** Controls whether the phone floating bottom tab bar shows text labels beneath icons (defaults to icon-only). */
    fun setShowTabBarLabels(show: Boolean) {
        prefs.edit().putBoolean(KEY_SHOW_TAB_BAR_LABELS, show).apply()
        _state.update { it.copy(showTabBarLabels = show) }
    }

    /** Switches the display language without restarting the Activity and refreshes dependent surfaces. */
    fun setLanguage(localeCode: String) {
        val previousLocale = _state.value.language
        if (previousLocale == localeCode && YuyuStrings.currentLocale == localeCode) return
        val systemLocale = Locale.getDefault()
        val nextKey = resolveEffectiveLanguageKey(localeCode, systemLocale)
        val displayChanged = nextKey != lastEffectiveLanguageKey ||
            effectiveLanguageChanged(previousLocale, localeCode, systemLocale)
        YuyuStrings.currentLocale = localeCode
        lastEffectiveLanguageKey = nextKey
        prefs.edit().putString("language", localeCode).apply()
        _state.update {
            it.copy(
                language = localeCode,
                languageVersion = if (displayChanged) it.languageVersion + 1 else it.languageVersion,
            )
        }
        if (displayChanged) {
            onEffectiveLanguageChanged()
        }
    }

    /** Refreshes localized UI, notification channels, widgets, and account copy when system locale changes. */
    fun onSystemLocaleChanged(systemLocale: Locale = Locale.getDefault()) {
        val pref = _state.value.language
        val nextKey = resolveEffectiveLanguageKey(pref, systemLocale)
        if (!shouldRefreshOnSystemLocaleChange(pref, lastEffectiveLanguageKey, systemLocale)) return
        lastEffectiveLanguageKey = nextKey
        _state.update { it.copy(languageVersion = it.languageVersion + 1) }
        onEffectiveLanguageChanged()
    }

    private fun onEffectiveLanguageChanged() {
        notifications.ensureChannels()
        syncWidgetsAndLiveNotifications(forcePlanWidgetRefresh = true)
        if (account.status.value is AccountStatus.SignedIn) {
            scope.launch { runCatching { account.check() } }
        }
    }

    fun setAppIcon(icon: YuyuAppIcon) {
        AppIconSwitcher.apply(context, icon)
        _state.update { it.copy(appIcon = icon) }
        syncWidgetsAndLiveNotifications()
        showToast(YuyuStrings.t("App icon updated"))
    }

    fun setChosenDeviceName(name: String?) {
        val trimmed = name?.let { com.anzhiyu.yuyucode.kit.remote.normalizedDeviceName(it) }
        prefs.edit().apply {
            if (trimmed != null) {
                putString("chosenDeviceName", trimmed)
                putBoolean(KEY_CHOSEN_DEVICE_NAME_RESET, false)
            } else {
                remove("chosenDeviceName")
                putBoolean(KEY_CHOSEN_DEVICE_NAME_RESET, true)
            }
        }.commit()
        _state.update { it.copy(chosenDeviceName = trimmed) }
        if (account.status.value is AccountStatus.SignedIn) {
            scope.launch { account.syncClientMetadata() }
        }
    }

    /**
     * Adopts a custom device name chosen on a paired computer (e.g. post-pairing sheet or device
     * rename) into `chosenDeviceName` when no global device name has been set yet, so first sign-in
     * retains the user's chosen phone name.
     */
    fun adoptDeviceNameIfUnset(name: String?) {
        val adopted = PreSignInLocalState.resolveAdoptedDeviceName(
            currentChosen = _state.value.chosenDeviceName,
            renamedTo = name,
            defaultModel = Build.MODEL,
        ) ?: return
        setChosenDeviceName(adopted)
    }

    /**
     * Preserves any existing `chosenDeviceName`, or adopts an unambiguous custom device name from
     * anonymous (`accountId == null`) paired hosts when unset and not explicitly reset.
     */
    private fun ensurePreSignInDeviceNamePreserved() {
        val existing = prefs.getString("chosenDeviceName", null)
        val explicitlyReset = prefs.getBoolean(KEY_CHOSEN_DEVICE_NAME_RESET, false)
        val resolved = PreSignInLocalState.inferDeviceNameForSignIn(
            chosenDeviceName = existing,
            explicitlyReset = explicitlyReset,
            hosts = knownHostStore.hosts,
            defaultModel = Build.MODEL,
        )
        if (resolved != null && existing != resolved) {
            prefs.edit()
                .putString("chosenDeviceName", resolved)
                .putBoolean(KEY_CHOSEN_DEVICE_NAME_RESET, false)
                .commit()
            _state.update { it.copy(chosenDeviceName = resolved) }
        } else if (existing != null && _state.value.chosenDeviceName != existing) {
            _state.update { it.copy(chosenDeviceName = existing) }
        }
    }

    /** Renames [host] on the computer, or only here when it is not connected. Throws when the computer refuses. */
    suspend fun renameComputer(host: HostModel, name: String): ComputerRename =
        host.renameComputer(name).also { syncWidgetsAndLiveNotifications() }

    /** Persists whether plan limit percentages and rings show Used or Left across app and widgets. */
    fun setPlanLimitDisplayMode(mode: PlanLimitDisplayMode) {
        if (_state.value.planLimitDisplayMode == mode &&
            prefs.getString(PlanLimitDisplayMode.STORAGE_KEY, null) == mode.rawValue
        ) {
            return
        }
        prefs.edit().putString(PlanLimitDisplayMode.STORAGE_KEY, mode.rawValue).apply()
        _state.update { it.copy(planLimitDisplayMode = mode) }
        syncWidgetsAndLiveNotifications(forcePlanWidgetRefresh = true)
    }

    /** Persists device-local Return-key send behavior for message composers. */
    fun setReturnToSend(enabled: Boolean) {
        prefs.edit().putBoolean(ComposerPreferences.RETURN_TO_SEND_KEY, enabled).apply()
        _state.update { it.copy(returnToSend = enabled) }
    }

    /** Persists device-local default action when sending while a turn is already running. */
    fun setRunningSendMode(mode: RunningSendMode) {
        prefs.edit().putString(RunningSendMode.STORAGE_KEY, mode.rawValue).apply()
        _state.update { it.copy(runningSendMode = mode) }
    }

    fun voiceInputUsesVolcengine(): Boolean = !isDemoMode && prefs.getBoolean(KEY_VOICE_VOLCENGINE, false)

    fun setVoiceInputUsesVolcengine(enabled: Boolean) {
        if (isDemoMode) return
        prefs.edit().putBoolean(KEY_VOICE_VOLCENGINE, enabled).apply()
    }

    fun voicePolish(): VolcenginePolishOptions = VolcenginePolishOptions(
        enablePunctuation = prefs.getBoolean("voicePunctuation", true),
        enableItn = prefs.getBoolean("voiceItn", true),
        enableDisfluencyCorrection = prefs.getBoolean("voiceDdc", true),
        enableTwoPass = prefs.getBoolean("voiceTwoPass", true),
    )

    fun setVoicePolish(options: VolcenginePolishOptions) {
        if (isDemoMode) return
        prefs.edit()
            .putBoolean("voicePunctuation", options.enablePunctuation)
            .putBoolean("voiceItn", options.enableItn)
            .putBoolean("voiceDdc", options.enableDisfluencyCorrection)
            .putBoolean("voiceTwoPass", options.enableTwoPass)
            .apply()
    }

    fun dismissStar() {
        prefs.edit().putBoolean("starDismissed", true).apply()
        _state.update { it.copy(starDismissed = true) }
    }

    internal fun preferFilePreview(kind: FilePreviewKind): Boolean =
        filePreviewPrefs.preferPreview(kind)

    internal fun setPreferFilePreview(kind: FilePreviewKind, preferPreview: Boolean) {
        filePreviewPrefs.setPreferPreview(kind, preferPreview)
    }

    fun showToast(
        message: String,
        actionLabel: String? = null,
        actsOnTap: Boolean = false,
        onAction: (() -> Unit)? = null,
    ) {
        _state.update {
            it.copy(
                toast = YuyuToast(
                    message = message,
                    actionLabel = actionLabel,
                    onAction = onAction,
                    actsOnTap = actsOnTap,
                ),
            )
        }
    }

    /**
     * Runs a user-triggered action (such as Undo or an optimistic inbox decision) on [AppModel]'s
     * long-lived [SupervisorJob] scope so closing a detail sheet or leaving a screen cannot cancel
     * the in-flight RPC.
     */
    internal fun launchPersistentAction(block: suspend () -> Unit): Job = scope.launch { block() }

    /**
     * Shows a global toast whose action runs on [AppModel]'s long-lived scope so Undo and similar
     * actions still execute after the originating screen or dialog leaves composition.
     */
    fun showAsyncToast(
        message: String,
        actionLabel: String,
        onAction: suspend () -> Unit,
    ) {
        showToast(
            message = message,
            actionLabel = actionLabel,
            onAction = {
                launchPersistentAction(onAction)
            },
        )
    }

    /** The workflow coordinator owns the undo window and commits on backgrounding. */
    internal fun showOverviewUndo(message: String, onUndo: () -> Unit): Long {
        val toast = YuyuToast(
            message = message,
            actionLabel = YuyuStrings.t("Undo"),
            onAction = onUndo,
            staysUp = true,
        )
        _state.update { it.copy(toast = toast) }
        return toast.id
    }

    fun dismissToast() {
        _state.update { it.copy(toast = null) }
    }

    fun navigateTo(route: AppRoute) {
        pendingSessionNotice = null
        _navigationQueue.value = route
    }

    fun consumePendingRoute() {
        _navigationQueue.value = null
    }

    fun consumePendingExternalNav() {
        _externalNavQueue.value = null
    }

    internal fun viewing(host: HostModel, page: AppRoute): Boolean =
        _state.value.hosts.any { it === host } && activeTabStacks[_state.value.section]?.lastOrNull() == page

    /** Keeps [AppModel] informed of the active Compose back stacks for warm-launch preservation. */
    fun updateActiveNavigationSnapshot(stacks: Map<AppSection, List<AppRoute>>) {
        val next = stacks.mapValues { it.value.toList() }
        openShareCopies.updateRoutes(next)
        if (next != activeTabStacks) {
            // The first snapshot can restore pages saved before the notification was tapped.
            if (hasNavigationSnapshot) pendingSessionNotice = null
            activeTabStacks = next
            navigationEpoch += 1L
        }
        hasNavigationSnapshot = true
        closeLeftInvitation()
    }

    /** Captures the active tab, top route, and navigation epoch so deferred callbacks stay scoped. */
    fun currentNavigationPlace(): NavigationPlace {
        val section = _state.value.section
        return NavigationPlace(
            section = section,
            topRoute = activeTabStacks[section]?.lastOrNull(),
            epoch = navigationEpoch,
        )
    }

    /** Whether going back from the open page leads to [route], which then need not open a second time. */
    fun isBelowCurrent(route: AppRoute): Boolean {
        val stack = activeTabStacks[_state.value.section].orEmpty()
        return stack.getOrNull(stack.size - 2) == route
    }

    /** Goes to a page that leads back to the open one, so that the two do not pile up on the way. */
    fun goBetween(route: AppRoute, onBack: () -> Unit, onNavigate: (AppRoute) -> Unit) =
        if (isBelowCurrent(route)) onBack() else onNavigate(route)

    /**
     * Opens a Bot delivery card (or directly its primary artifact when invoked from the notification
     * quick action), degrading gracefully to [openExternalSession] on legacy hosts or unknown Bots.
     */
    fun openExternalBotDelivery(
        hostId: String,
        botId: String?,
        sessionId: String?,
        requestId: String?,
        artifactId: String? = null,
        deliverableHostId: String? = null,
        openArtifactDirectly: Boolean = false,
    ) {
        whenSessionReady {
            openExternalBotDeliveryNow(
                hostId = hostId,
                botId = botId,
                sessionId = sessionId,
                requestId = requestId,
                artifactId = artifactId,
                deliverableHostId = deliverableHostId,
                openArtifactDirectly = openArtifactDirectly,
            )
        }
    }

    private fun openExternalBotDeliveryNow(
        hostId: String,
        botId: String?,
        sessionId: String?,
        requestId: String?,
        artifactId: String? = null,
        deliverableHostId: String? = null,
        openArtifactDirectly: Boolean = false,
    ) {
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        val hostStatesById = hostModels.mapValues { it.value.state.value }
        val onlineHostIds = hostModels.filterValues { it.isOnline }.keys
        when (
            val target = resolveBotDeliveryDeepLinkTarget(
                hostId = hostId,
                botId = botId,
                sessionId = sessionId,
                requestId = requestId,
                artifactId = artifactId,
                deliverableHostId = deliverableHostId,
                openArtifactDirectly = openArtifactDirectly,
                hostStatesById = hostStatesById,
                onlineHostIds = onlineHostIds,
            )
        ) {
            is BotDeliveryDeepLinkTarget.OpenArtifact -> {
                navigateTo(
                    AppRoute.Artifact(
                        hostId = target.viewerHostId,
                        artifactId = target.artifactId,
                        sourceHostId = target.proxySourceHostId,
                        sourceSessionId = sessionId?.takeIf { it.isNotBlank() },
                        sourceBotId = target.sourceBotId,
                    ),
                )
            }
            is BotDeliveryDeepLinkTarget.OpenBotChat -> {
                navigateTo(
                    AppRoute.BotChat(
                        hostId = target.hostId,
                        botId = target.botId,
                        chatId = target.chatId,
                        focusRequestId = target.focusRequestId,
                    ),
                )
            }
            is BotDeliveryDeepLinkTarget.OpenSessionFallback -> {
                openExternalSession(target.hostId, target.sessionId)
            }
            BotDeliveryDeepLinkTarget.None -> Unit
        }
    }

    /**
     * Opens a session from an external entry point (notification, Live Update, widget, deep link)
     * with contextual back-stack synthesis via [ExternalNavigationPlanner].
     */
    fun openExternalSession(
        hostId: String,
        sessionId: String,
        hintRoutine: Boolean = false,
        routineIdHint: String? = null,
        routineNameHint: String? = null,
    ) {
        pendingSessionNotice = null
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        val context = buildExternalSessionContext(hostId, sessionId, routineIdHint = routineIdHint)
        val projectStyle = _state.value.homeProjectStyle
        val currentSection = _state.value.section
        val currentTab = currentSection.toExternalTab()
        val hostStatesById = hostModels.mapValues { it.value.state.value }
        val currentStacks = activeTabStacks.entries.associate { (sec, list) ->
            sec.toExternalTab() to list.map { it.toExternalRoute(hostStatesById) }
        }
        when (
            val action = ExternalNavigationPlanner.planSession(
                currentTab = currentTab,
                currentStacks = currentStacks,
                hostId = hostId,
                sessionId = sessionId,
                context = context,
                hintRoutine = hintRoutine,
                projectStyle = projectStyle,
            )
        ) {
            ExternalNavigationAction.KeepCurrent -> {
                ensureTreeProjectExpandedForExternal(context)
                val currentRoutes = activeTabStacks[currentSection].orEmpty()
                if (currentRoutes.lastOrNull() is AppRoute.BotChat) {
                    _externalNavQueue.value = ExternalNavCommand(
                        section = currentSection,
                        stack = currentRoutes,
                        needsBackfill = false,
                    )
                }
            }
            is ExternalNavigationAction.Replace -> {
                ensureTreeProjectExpandedForExternal(context)
                pendingBackfillSession = if (action.needsBackfill) hostId to sessionId else null
                val section = action.tab.toAppSection()
                val routinesByHost = requests.state.value.routinesByHost
                val routes = action.stack.map {
                    it.toAppRoute(
                        routinesByHost = routinesByHost,
                        routineNameFallback = routineNameHint,
                    )
                }
                _externalNavQueue.value = ExternalNavCommand(
                    section = section,
                    stack = routes,
                    needsBackfill = action.needsBackfill,
                )
            }
        }
    }

    /** Opens a workflow task from an external entry point with contextual project parent stack. */
    fun openExternalTask(hostId: String, taskId: String) {
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        val hostState = hostModels[hostId]?.state?.value
        val task = hostState?.tasks?.firstOrNull { it.id == taskId }
        val projectPath = task?.projectPath
        val projectKnown = !projectPath.isNullOrEmpty() &&
            hostState.projects.any { it.path == projectPath && it.archivedAt == null }
        val projectStyle = _state.value.homeProjectStyle
        val currentTab = _state.value.section.toExternalTab()
        val hostStatesById = hostModels.mapValues { it.value.state.value }
        val currentStacks = activeTabStacks.entries.associate { (sec, list) ->
            sec.toExternalTab() to list.map { it.toExternalRoute(hostStatesById) }
        }
        when (
            val action = ExternalNavigationPlanner.planTask(
                currentTab = currentTab,
                currentStacks = currentStacks,
                hostId = hostId,
                taskId = taskId,
                projectPath = projectPath,
                projectKnown = projectKnown,
                projectStyle = projectStyle,
            )
        ) {
            ExternalNavigationAction.KeepCurrent -> {
                if (projectStyle == HomeProjectStyle.TREE && !projectPath.isNullOrEmpty() && projectKnown) {
                    setHomeFold(homeProjectFoldKey(hostId, projectPath), true)
                }
            }
            is ExternalNavigationAction.Replace -> {
                if (projectStyle == HomeProjectStyle.TREE && !projectPath.isNullOrEmpty() && projectKnown) {
                    setHomeFold(homeProjectFoldKey(hostId, projectPath), true)
                }
                pendingBackfillSession = null
                val routinesByHost = requests.state.value.routinesByHost
                _externalNavQueue.value = ExternalNavCommand(
                    section = action.tab.toAppSection(),
                    stack = action.stack.map { it.toAppRoute(routinesByHost = routinesByHost) },
                    needsBackfill = false,
                )
            }
        }
    }

    private var pendingExpiry: PushNotice? = null

    fun openSubscriptionNotice(notice: PushNotice) {
        val alerts = subscriptionAlerts ?: return
        if (notice.kind != PushNotice.Kind.SUBSCRIPTION_EXPIRY) return
        if (!visibleHostsInitialized) {
            pendingExpiry = notice
            return
        }
        if (!alerts.isCurrent(subscriptionLogin())) return
        val hostId = alerts.target(notice, subscriptionHosts()) ?: return
        val route = AppRoute.Usage(hostId, subscriptionTag = notice.tag, quota = true)
        _externalNavQueue.value = ExternalNavCommand(section = AppSection.Computers, stack = listOf(route))
    }

    // A tap can wait behind the app lock or come back in a restored navigation stack.
    internal fun canOpenUsage(route: AppRoute.Usage): Boolean {
        val tag = route.subscriptionTag ?: return true
        val alerts = subscriptionAlerts ?: return false
        return alerts.isCurrent(subscriptionLogin()) &&
            alerts.matches(route.hostId ?: return false, tag, subscriptionHosts())
    }

    internal fun openLimitNotice(sender: String) {
        val id = subscriptionHosts().hosts.singleOrNull { it.id == sender }?.appId
        openExternalUsage(id, quota = true)
    }

    /** Open a single usage page over Computers so Back returns there. */
    fun openExternalUsage(hostId: String? = null, quota: Boolean? = null) {
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        _externalNavQueue.value = ExternalNavCommand(
            section = AppSection.Computers,
            stack = listOf(AppRoute.Usage(hostId, quota = quota)),
        )
    }

    /** Opens Routines tab (pushing a host-scoped page when the active computer filter points elsewhere). */
    fun openExternalRoutines(hostId: String? = null) {
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        _externalNavQueue.value = ExternalNavCommand(
            section = AppSection.Library,
            stack = listOf(AppRoute.Routines(hostId)),
        )
    }

    /**
     * Silently inserts the resolved parent (Project, NoProject, Bot, Task, or Routine) behind a
     * cold-start session once its [SessionView] or summary finishes loading.
     */
    fun backfillExternalSessionIfNeeded(
        hostId: String,
        sessionId: String,
        view: SessionView? = null,
        routineIdHint: String? = null,
    ) {
        val pending = pendingBackfillSession ?: return
        if (pending.first != hostId || pending.second != sessionId) return
        val context = buildExternalSessionContext(
            hostId = hostId,
            sessionId = sessionId,
            view = view,
            routineIdHint = routineIdHint,
        ) ?: return
        val section = _state.value.section
        val projectStyle = _state.value.homeProjectStyle
        ensureTreeProjectExpandedForExternal(context)
        val currentStack = activeTabStacks[section].orEmpty()
        val hostStatesById = hostModels.mapValues { it.value.state.value }
        val backfilled = ExternalNavigationPlanner.backfillSession(
            tab = section.toExternalTab(),
            currentStack = currentStack.map { it.toExternalRoute(hostStatesById) },
            context = context,
            projectStyle = projectStyle,
        )
        pendingBackfillSession = null
        if (backfilled != null) {
            val routinesByHost = requests.state.value.routinesByHost
            _externalNavQueue.value = ExternalNavCommand(
                section = section,
                stack = backfilled.map { it.toAppRoute(routinesByHost = routinesByHost) },
                needsBackfill = false,
            )
        }
    }

    /** 展开树模式下从外部入口打开普通项目/无项目会话时，自动展开对应项目以便返回首页即见上下文。 */
    private fun ensureTreeProjectExpandedForExternal(context: ExternalSessionContext?) {
        if (_state.value.homeProjectStyle != HomeProjectStyle.TREE || context == null) return
        when (context.origin) {
            SessionOrigin.USER, SessionOrigin.SUBAGENT, SessionOrigin.UNKNOWN, SessionOrigin.TASK -> {
                if (context.scratch) {
                    setHomeFold(homeProjectFoldKey(context.hostId, null), true)
                } else if (context.projectPath.isNotEmpty() && context.projectKnown) {
                    setHomeFold(homeProjectFoldKey(context.hostId, context.projectPath), true)
                }
            }
            else -> Unit
        }
    }

    private fun buildExternalSessionContext(
        hostId: String,
        sessionId: String,
        view: SessionView? = null,
        routineIdHint: String? = null,
    ): ExternalSessionContext? = resolveExternalSessionContext(
        hostId = hostId,
        sessionId = sessionId,
        hostStatesById = hostModels.mapValues { it.value.state.value },
        routinesByHost = requests.state.value.routinesByHost,
        view = view,
        routineIdHint = routineIdHint,
    )

    /** Total waiting permissions across all paired hosts, minus any [excludedCount] for the current scope. */
    fun waitingPermissionCountElsewhere(excludedCount: Int): Int {
        val total = hostModels.values.sumOf { it.state.value.cachedPermissionCount() }
        return ExternalNavigationPlanner.waitingPermissionCountElsewhere(total, excludedCount)
    }

    /** Notifies the pairing controller when a host comes online so it can fetch pending discovery requests. */
    fun onHostConnectedForPairing(host: HostModel) {
        pairingRequests.onHostConnected(HostModelPairingHandle(host))
    }

    /** Refreshes device-cached themes from the active/newly connected host. */
    fun onHostConnectedForThemes(host: HostModel) {
        scope.launch {
            val target = themeStore.targetHost(this@AppModel) ?: host
            if (target.id == host.id || themeStore.state.value.sourceHostId == null) {
                themeStore.refresh(target)
            }
        }
    }

    private fun currentSignedInAccountId(): String? =
        (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id

    /** Drains locally queued shares addressed to Bots on [host] as soon as it reconnects. */
    fun onHostConnectedForPendingShares(host: HostModel) {
        scope.launch {
            pendingBotShareDispatcher.flushHost(host.id)
        }
    }

    private suspend fun saveGenUiDraftState(key: GenUiCardKey, state: GenUiState): GenUiSaveResult {
        val host = hostModels[key.hostId] ?: return GenUiSaveResult.RETRYABLE_FAILURE
        if (!host.isOnline) return GenUiSaveResult.RETRYABLE_FAILURE
        return try {
            host.client.genUiSaveState(sessionId = key.sessionId, entryId = key.entryId, state = state)
            GenUiSaveResult.SAVED
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            classifyGenUiSaveFailure(e)
        }
    }

    /** Clears pending shares and inbox state when a host forgets this device. */
    fun onHostForgotten(hostId: String) {
        notifications.removeHost(hostId)
        activeScope.resetUsage(hostId)
        agentInbox.removeHost(hostId)
        subscriptionAlerts?.removeHost(hostId)
        pendingBotShareDispatcher.removeHost(hostId)
        genUiDrafts.removeHost(hostId)
        clearHomeShowAllForHost(hostId)
        removeBotChatOrdersForHost(hostId)
        hostModels[hostId]?.let(botRename::clearHost)
    }

    /** Clears pending shares targeting a deleted or migrated Bot. */
    fun onHostBotRemoved(hostId: String, botId: String) {
        pendingBotShareDispatcher.removeBot(hostId, botId)
        clearHomeShowAllForBot(hostId, botId)
        removeBotChatOrder(hostId, botId)
        hostModels[hostId]?.let { botRename.clearBot(it, botId) }
    }

    internal fun clearHomeShowAllForHost(hostId: String) {
        val botPrefix = "card-bot:$hostId/"
        val projectPrefix = "project:$hostId/"
        val batchPrefix = "batch:$hostId/"
        val iterator = homeShowAllKeys.keys.iterator()
        while (iterator.hasNext()) {
            val key = iterator.next()
            if (key.startsWith(botPrefix) || key.startsWith(projectPrefix) || key.startsWith(batchPrefix)) {
                iterator.remove()
            }
        }
    }

    internal fun clearHomeShowAllForBot(hostId: String, botId: String) {
        homeShowAllKeys.remove("card-bot:$hostId/$botId")
        val batchSuffix = "/$hostId/$botId"
        val iterator = homeShowAllKeys.keys.iterator()
        while (iterator.hasNext()) {
            val key = iterator.next()
            if (key.startsWith("batch:") && key.endsWith(batchSuffix)) {
                iterator.remove()
            }
        }
    }

    /** Prunes pending shares for Bots no longer present after a full Bot sync. */
    fun onHostBotsSynced(hostId: String, validBotIds: Set<String>) {
        pendingBotShareDispatcher.pruneMissingBots(hostId, validBotIds)
        pruneBotChatOrdersForHost(hostId, validBotIds)
    }

    /**
     * Submits a share directly to a Bot (Personal Agent or persistent Bot). When the host is
     * offline or drops mid-send, persists the payload and files locally until the computer is back.
     */
    suspend fun submitShareToBot(
        hostId: String,
        botId: String,
        text: String,
        sharedFiles: List<SharedFile>,
    ): SubmitBotShareOutcome {
        val host = hostById(hostId)
        val hostName = host?.state?.value?.name ?: hostId
        val botName = host?.state?.value?.bot(botId)?.name ?: YuyuStrings.t("Assistant")
        // Copying takes a while, and the share goes on with the server it was meant for.
        val filesRoot = activeScope.layout.filesRoot
        val dispatcher = pendingBotShareDispatcher
        val accountId = currentSignedInAccountId()
        val persistentFiles = withContext(Dispatchers.IO) {
            sharedFiles.map { it.promoteToPersistentShareCopy(context, filesRoot) }
        }
        val outcome = dispatcher.submit(
            hostId = hostId,
            hostName = hostName,
            botId = botId,
            botName = botName,
            text = text,
            sharedFiles = persistentFiles,
            accountId = accountId,
        )
        // Once sent or persisted in the outbox, discard the temporary cacheDir copies (keeping them
        // intact on immediate failure so ShareActivity can retry or switch destination safely).
        if (outcome !is SubmitBotShareOutcome.Failed && sharedFiles.isNotEmpty()) {
            withContext(Dispatchers.IO) {
                sharedFiles.forEachIndexed { idx, src ->
                    if (persistentFiles.getOrNull(idx)?.path != src.path) {
                        src.discard(context)
                    }
                }
            }
        }
        return outcome
    }

    /** Retries a queued or failed locally stored Bot share on demand. */
    fun retryPendingBotShare(shareId: String) {
        scope.launch {
            when (val res = pendingBotShareDispatcher.retry(shareId)) {
                is SubmitBotShareOutcome.QueuedOffline -> {
                    showToast(
                        YuyuStrings.t(
                            "Computers are offline. It will send next time you open Yuyu Code when a computer is online.",
                        ),
                    )
                }
                is SubmitBotShareOutcome.Failed -> {
                    showToast(res.reason)
                }
                is SubmitBotShareOutcome.Sent, null -> Unit
            }
        }
    }

    /** Cancels a queued or failed locally stored Bot share and deletes its copied files. */
    fun cancelPendingBotShare(shareId: String) {
        if (pendingBotShareDispatcher.cancel(shareId)) {
            showToast(YuyuStrings.t("Removed from outbox"))
        }
    }

    /** Takes a share that could not be sent out of the outbox again, as the share page still holds it. */
    internal fun takeBackBotShare(shareId: String, stillNeeded: List<SharedFile>) {
        pendingBotShareDispatcher.cancel(shareId, keep = stillNeeded)
    }

    /** Saves shared text and files for a Bot's draft. They wait on the device until its chat has taken them. */
    fun saveBotDraft(hostId: String, botId: String, text: String, sharedFiles: List<SharedFile>) {
        if (text.isBlank() && sharedFiles.isEmpty()) return
        val host = hostById(hostId)
        val filesRoot = activeScope.layout.filesRoot
        val dispatcher = pendingBotShareDispatcher
        val accountId = currentSignedInAccountId()
        launchPersistentAction {
            try {
                val kept = withContext(Dispatchers.IO) {
                    sharedFiles.map { it.promoteToPersistentShareCopy(context, filesRoot) }
                }
                dispatcher.saveForDraft(
                    PendingBotShare(
                        accountId = accountId,
                        hostId = hostId,
                        hostName = host?.state?.value?.name ?: hostId,
                        botId = botId,
                        botName = host?.state?.value?.bot(botId)?.name ?: YuyuStrings.t("Assistant"),
                        text = text,
                        sharedFiles = kept,
                        createdAtMs = System.currentTimeMillis(),
                    ),
                )
                withContext(Dispatchers.IO) { (sharedFiles - kept.toSet()).forEach { it.discard(context) } }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                showToast(YuyuStrings.t("Couldn't save this to the draft. Check the free space on this phone."))
            }
        }
    }

    /** See [PendingBotShareDispatcher.moveDrafts]. A chat left on screen as its server was left takes nothing. */
    internal suspend fun moveBotDrafts(
        host: HostModel,
        botId: String,
        addText: (String) -> Unit,
        attach: suspend (load: suspend () -> Triple<ByteArray, String, String>) -> String?,
    ) {
        if (hostById(host.id) !== host) return
        val filesRoot = activeScope.layout.filesRoot
        pendingBotShareDispatcher.moveDrafts(host.id, botId, addText) { file ->
            attach { withContext(Dispatchers.IO) { file.readPrepared(context, filesRoot) } }
        }
    }

    private suspend fun deliverPendingBotShare(item: PendingBotShare, filesRoot: File): PendingBotShareDeliveryResult {
        val activeAccountId = currentSignedInAccountId()
        // With no account signed in, a computer that is still paired is reached without one.
        if (item.accountId != null && activeAccountId != null && item.accountId != activeAccountId) {
            return PendingBotShareDeliveryResult.PermanentFailure(YuyuStrings.t("Computer is no longer paired"))
        }
        val host = hostById(item.hostId)
            ?: return PendingBotShareDeliveryResult.PermanentFailure(YuyuStrings.t("Computer is no longer paired"))
        if (!host.isOnline) {
            return PendingBotShareDeliveryResult.RetryWhenOnline()
        }
        if (host.hasSyncedBotList && host.state.value.bot(item.botId) == null) {
            onHostBotRemoved(item.hostId, item.botId)
            return PendingBotShareDeliveryResult.PermanentFailure(YuyuStrings.t("Bot not found"))
        }
        var sendMainDispatched = false
        return try {
            val uploaded = mutableListOf<com.anzhiyu.yuyucode.kit.model.Attachment>()
            for (file in item.sharedFiles) {
                val (bytes, mime, name) = withContext(Dispatchers.IO) { file.readPrepared(context, filesRoot) }
                val thumb = withContext(Dispatchers.Default) { createImageThumbnailDataUrl(bytes, mime) }
                uploaded += host.client.addAttachment(bytes = bytes, mimeType = mime, name = name, thumb = thumb)
            }
            val trimmed = item.text.trim()
            val content = buildList<UserContent> {
                if (trimmed.isNotEmpty()) add(UserContent.Text(trimmed))
                uploaded.forEach { add(UserContent.Ref(ContentRef.AttachmentRef(it))) }
            }
            sendMainDispatched = true
            val result = host.sendBotMain(
                botId = item.botId,
                text = trimmed,
                content = content.takeIf { it.isNotEmpty() },
            ).getOrThrow()
            PendingBotShareDeliveryResult.Sent(result.sessionId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (!sendMainDispatched && isTransientShareError(e, host.isOnline)) {
                PendingBotShareDeliveryResult.RetryWhenOnline(
                    com.anzhiyu.yuyucode.android.ui.bots.localizePersonalAgentError(
                        e,
                        YuyuStrings.t("The computer did not respond. Check its connection and try again."),
                    ),
                )
            } else if (sendMainDispatched && isAmbiguousPostSendError(e, host.isOnline)) {
                PendingBotShareDeliveryResult.PermanentFailure(
                    YuyuStrings.t("May have already been sent. Check the conversation before retrying."),
                )
            } else {
                PendingBotShareDeliveryResult.PermanentFailure(
                    com.anzhiyu.yuyucode.android.ui.bots.localizePersonalAgentError(
                        e,
                        YuyuStrings.t("Failed to send message"),
                    ),
                )
            }
        }
    }

    /** Applies live `themes.changed` push updates from a connected computer. */
    fun onHostThemesChanged(host: HostModel, themes: HostThemes) {
        themeStore.receive(themes = themes, host = host)
    }

    /** Clears pending discovery requests when a host disconnects or is removed. */
    fun onHostDisconnectedForPairing(hostId: String) {
        pairingRequests.onHostDropped(hostId)
    }

    /** Routes `remote.discovery` and `remote.deviceJoined` admin events to [pairingRequests]. */
    fun onHostAdminPairingEvent(host: HostModel, event: HostAdminEvent) {
        pairingRequests.receive(event, HostModelPairingHandle(host))
    }

    /**
     * Brings the pending discovery request for [hostRef] to the front of the approval queue.
     * Accepts a known host ID, Ed25519 push signing ID, or relay host ID.
     */
    fun openDiscoveryRequest(hostRef: String) {
        if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
            finishWelcome()
        }
        val matched = hostModels.values.firstOrNull { host ->
            host.id == hostRef ||
                host.currentKnownHost.signingId == hostRef ||
                host.relayId == hostRef
        }
        pairingRequests.bringForward(matched?.id ?: hostRef)
    }

    /** 通过系统 Chrome Custom Tabs 发起 Kettu 账号 OAuth PKCE 登录。 */
    suspend fun signInWithBrowser(activityContext: Context): AccountStatus {
        // The sign-in address carries this device's name, so save the one set before the sign-in first.
        ensurePreSignInDeviceNamePreserved()
        return account.signIn { authUrl -> signInBrowser.await(authUrl) { openSignInPage(activityContext, it) } }
    }

    private fun openSignInPage(activityContext: Context, address: String) {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activityContext, Uri.parse(address))
    }

    private val companySignIns = CompanySignIns(scope, signInBrowser, use = ::useCompanyServer)

    /** See [CompanySignIns.latest]. */
    internal val companySignIn: StateFlow<CompanySignIn?> get() = companySignIns.latest

    /**
     * Signs in to the saved company server behind [instanceKey] in the browser. A server that is not in
     * use becomes it only once that has worked, so the user's own computers stay connected until then.
     */
    internal fun startCompanySignIn(activityContext: Context, instanceKey: String) {
        val instance = instanceManager.registry.findByKey(instanceKey)?.takeIf { it.isSelfHosted } ?: return
        cancelCompanySignIn()
        companySignIns.start(scopeOf(instance)) { openSignInPage(activityContext, it) }
    }

    /** Shows the browser again for the sign-in under way, or starts over after one that failed. */
    internal fun retryCompanySignIn(activityContext: Context) {
        val signIn = companySignIn.value ?: return
        if (!companySignIns.showAgain { openSignInPage(activityContext, it) }) {
            startCompanySignIn(activityContext, signIn.instanceKey)
        }
    }

    internal fun cancelCompanySignIn() = companySignIns.cancel()

    /** Ends a sign-in to [instance] whose page is gone, as after Android ended the app behind the browser. */
    private suspend fun resumeCompanySignIn(instance: ServerInstance, callback: String) {
        val target = scopeOf(instance)
        companySignIns.resume(target, callback) {
            if (target !== activeScope && _state.value.phase == AppPhase.Main) navigateTo(AppRoute.AddServer())
        }
    }

    private fun scopeOf(instance: ServerInstance): InstanceScope =
        activeScope.takeIf { it.instance.key == instance.key } ?: instanceManager.createScope(instance)

    /** Makes the server that [signedIn] belongs to the one in use. False when this device may not use it. */
    private fun useCompanyServer(signedIn: InstanceScope): Boolean {
        if (activeScope !== signedIn) {
            val chosen = instanceManager.registry.select(signedIn.instance.key) ?: return false
            activateInstance(chosen, prepared = signedIn)
        }
        if (_state.value.phase == AppPhase.Welcome) finishWelcome()
        return true
    }

    private val _resumedSignIn = MutableStateFlow<AccountStatus?>(null)

    /** How a sign-in ended whose callback came with no page waiting for it, as after Android ended the app. */
    val resumedSignIn: StateFlow<AccountStatus?> = _resumedSignIn.asStateFlow()

    fun consumeResumedSignIn() {
        _resumedSignIn.value = null
    }

    /**
     * Resolves an App Shortcut or widget quick-entry URI/ID via [ExternalNavigationPlanner.planShortcutUri]
     * and dispatches its navigation command. Returns `true` when matched.
     */
    fun handleShortcutUri(raw: String?): Boolean {
        val plan = ExternalNavigationPlanner.planShortcutUri(raw, _state.value.hostFilter) ?: return false
        applyExternalShortcutPlan(plan)
        return true
    }

    /** Dispatches a structured [ExternalShortcutDestination] via [ExternalNavigationPlanner.planShortcut]. */
    fun openExternalShortcut(destination: ExternalShortcutDestination) {
        val plan = ExternalNavigationPlanner.planShortcut(destination, _state.value.hostFilter)
        applyExternalShortcutPlan(plan)
    }

    private fun applyExternalShortcutPlan(plan: ExternalShortcutPlan) {
        when (val dest = plan.destination) {
            is ExternalShortcutDestination.Usage -> {
                openExternalUsage(dest.hostId, dest.quota)
            }
            ExternalShortcutDestination.ScanPairingCode -> {
                if (_state.value.phase == AppPhase.Welcome) {
                    _state.update { it.copy(scannerRequest = System.nanoTime()) }
                } else {
                    _externalNavQueue.value = ExternalNavCommand(
                        section = plan.tab.toAppSection(),
                        stack = listOf(AppRoute.Pairing),
                    )
                }
            }
            is ExternalShortcutDestination.NewSession -> {
                if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
                    finishWelcome()
                }
                val preferredHost = dest.hostId?.takeIf { it.isNotBlank() } ?: _state.value.hostFilter
                _externalNavQueue.value = ExternalNavCommand(
                    section = plan.tab.toAppSection(),
                    stack = listOf(AppRoute.NewSession(NewSessionTarget(hostId = preferredHost))),
                )
            }
            ExternalShortcutDestination.Requests -> openInbox()
            is ExternalShortcutDestination.Inbox -> openInbox(dest.hostId, dest.target, dest.sessionId)
            ExternalShortcutDestination.Overview -> {
                if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
                    finishWelcome()
                }
                _externalNavQueue.value = ExternalNavCommand(
                    section = plan.tab.toAppSection(),
                    stack = emptyList(),
                )
            }
            is ExternalShortcutDestination.Search -> {
                if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
                    finishWelcome()
                }
                _externalNavQueue.value = ExternalNavCommand(
                    section = plan.tab.toAppSection(),
                    stack = listOf(AppRoute.Search),
                )
            }
            ExternalShortcutDestination.Home -> {
                if (_state.value.phase == AppPhase.Welcome && hostModels.isNotEmpty()) {
                    finishWelcome()
                }
                _externalNavQueue.value = ExternalNavCommand(
                    section = AppSection.Sessions,
                    stack = emptyList(),
                )
            }
        }
    }

    /**
     * Handles incoming external deep links and in-app `kettu://` links (OAuth callbacks,
     * `https://app.kettu.sh/pair#...` pairing links, `kettu://artifact/<id>[/<place>]`,
     * App Shortcut URIs, and `kettu://session/...`).
     */
    fun handleIncomingUri(uri: Uri, preferredHostId: String? = null, fromHistory: Boolean = false) {
        signInBrowser.cover()
        // A Marketplace link cannot be a callback, even if a slug says "callback" or a query carries a code.
        if (YuyuLink.isMarketplaceUri(uri.toString())) {
            if (!fromHistory) handleYuyuDeepLink(uri.toString(), preferredHostId)
            return
        }
        val isInvitation = uri.scheme.equals(YuyuBrand.URL_SCHEME, ignoreCase = true) && uri.host == "team" &&
            uri.pathSegments.firstOrNull() == "invite"
        if (acceptsTeamLink && ((isInvitation && YuyuBrand.TEAM_INSTANCES) || isInviteLink(uri.toString()))) {
            // Opened from the recent apps, the same link comes once more.
            if (!fromHistory) openInvitation(uri.toString())
            return
        }
        when (externalPairing.open(uri.scheme, uri.host, uri.path, uri.encodedFragment, fromHistory)) {
            ExternalPairing.Route.Handled -> return
            ExternalPairing.Route.Scan -> {
                if (_state.value.phase == AppPhase.Welcome) {
                    _state.update { it.copy(scannerRequest = System.nanoTime()) }
                } else {
                    navigateTo(AppRoute.Pairing)
                }
                return
            }
            ExternalPairing.Route.Other -> Unit
        }
        // Other Yuyu Code links retain the upstream shortcut, OAuth and content handlers.
        val ownScheme = uri.scheme.equals(YuyuBrand.URL_SCHEME, ignoreCase = true)
        val scheme = if (ownScheme) "kettu" else uri.scheme?.lowercase()
        val str = if (ownScheme) "kettu:" + uri.toString().substringAfter(':') else uri.toString()
        val address = uri.toString()
        if (account.isCallbackAddress(address)) {
            if (!fromHistory) completeOAuthCallbackUri(address)
            return
        }
        if (scheme == "kettu") {
            if (handleShortcutUri(str)) return
            handleYuyuDeepLink(str, preferredHostId)
            return
        }
    }

    private fun completeOAuthCallbackUri(rawUri: String) {
        if (!signInBrowser.take(rawUri)) {
            scope.launch {
                val companyServer = withContext(Dispatchers.IO) { instanceManager.instanceAwaitingCallback(rawUri) }
                if (companyServer != null) {
                    resumeCompanySignIn(companyServer, rawUri)
                } else {
                    account.completeSignIn(rawUri)?.let { _resumedSignIn.value = it }
                }
            }
        }
    }

    private fun handleYuyuDeepLink(rawUri: String, preferredHostId: String?) {
        incomingLinkJob?.cancel()
        val parsed = YuyuLink.parse(rawUri)
        incomingLinkJob = scope.launch {
            val instance = activeScope
            val hosts = { hostModels.values.map(::HostModelLinkHandle) }
            var opening: YuyuToast? = null
            val onWait: () -> Unit = wait@{
                if (opening != null) return@wait
                val toast = YuyuToast(
                    message = when (parsed) {
                        is YuyuLink.Artifact -> YuyuStrings.t("Opening artifact…")
                        is YuyuLink.Session -> YuyuStrings.t("Opening session…")
                        is YuyuLink.Marketplace -> YuyuStrings.t("Opening Marketplace listing…")
                        else -> YuyuStrings.t("Connecting…")
                    },
                    actionLabel = YuyuStrings.t("Cancel"),
                    onAction = ::cancelIncomingLink,
                    staysUp = true,
                )
                opening = toast
                _state.update { it.copy(toast = toast) }
            }
            val resolution = try {
                awaitLinkHosts(parsed, hosts, hostsInitialized = { visibleHostsInitialized }, onWait = onWait)
                if (parsed is YuyuLink.Marketplace) {
                    if (activeScope !== instance) return@launch
                    if (!currentInstancePolicy().allowPublicMarketplace) {
                        showToast(YuyuInstanceStrings.t("Marketplace isn’t available here"))
                        return@launch
                    }
                }
                resolveYuyuLink(
                    rawUri = rawUri,
                    hosts = hosts,
                    preferredHostId = preferredHostId,
                    hostFilter = _state.value.hostFilter,
                    otherAccountHostCount = _state.value.otherAccountHostCount,
                    onWait = onWait,
                )
            } finally {
                // Another notice may have taken its place.
                if (opening != null && _state.value.toast == opening) dismissToast()
            }
            currentCoroutineContext().ensureActive()
            if (parsed is YuyuLink.Marketplace && (activeScope !== instance || !currentInstancePolicy().allowPublicMarketplace)) {
                return@launch
            }
            when (resolution) {
                is YuyuLinkResolution.OpenRoute -> {
                    val notice = resolution.noticeKey?.let { key ->
                        val arg = resolution.noticeArg
                        if (arg != null) YuyuStrings.tf(key, arg) else YuyuStrings.t(key)
                    }
                    if (notice != null) showToast(notice)
                    when (val target = resolution.route) {
                        is AppRoute.Session -> openExternalSession(target.ref.hostId, target.ref.sessionId)
                        is AppRoute.Task -> openExternalTask(target.ref.hostId, target.ref.taskId)
                        else -> navigateTo(target)
                    }
                }
                is YuyuLinkResolution.OpenProviderImport -> {
                    val notice = resolution.noticeKey?.let { key ->
                        val arg = resolution.noticeArg
                        if (arg != null) YuyuStrings.tf(key, arg) else YuyuStrings.t(key)
                    }
                    if (notice != null) showToast(notice)
                    _pendingProviderImport.value = resolution.hostId to resolution.draft
                    navigateTo(AppRoute.ModelProviders(resolution.hostId))
                }
                is YuyuLinkResolution.Notice -> {
                    val msg = resolution.arg?.let { YuyuStrings.tf(resolution.messageKey, it) }
                        ?: YuyuStrings.t(resolution.messageKey)
                    if (resolution.canRetry) {
                        showToast(msg, YuyuStrings.t("Try again")) {
                            // By itself the app waits longer each time before it dials a computer again.
                            hostModels.values.filter { !it.isOnline && !it.isConnecting }.forEach { it.remote?.retry() }
                            handleYuyuDeepLink(rawUri, preferredHostId)
                        }
                    } else {
                        showToast(msg)
                    }
                }
            }
        }
    }

    /** Drops a link that is still waiting for its computer, for the user or for what is opened after it. */
    fun cancelIncomingLink() {
        pendingSessionNotice = null
        incomingLinkJob?.cancel()
    }

    /** Transient in-memory holder for `kettu://provider/import` drafts (never persisted to disk). */
    private val _pendingProviderImport = MutableStateFlow<Pair<String, ProviderImportLink>?>(null)
    val pendingProviderImport: StateFlow<Pair<String, ProviderImportLink>?> = _pendingProviderImport.asStateFlow()

    fun consumePendingProviderImport(hostId: String): ProviderImportLink? {
        val current = _pendingProviderImport.value ?: return null
        if (current.first != hostId) return null
        _pendingProviderImport.value = null
        return current.second
    }

    fun consumeScannerRequest(request: Long): Boolean {
        if (_state.value.scannerRequest != request) return false
        _state.update { it.copy(scannerRequest = null) }
        return true
    }

    /** Activity 回到可见态时调用：立即退出后台态并停止按需保活服务。 */
    fun onActivityStarted() {
        keepAliveManuallyStoppedInBackground = false
        keepAliveGraceTimerJob?.cancel()
        keepAliveGraceTimerJob = null
        foregroundState.onActivityStarted()
        updateReadAheadEligibility()
        onSystemLocaleChanged()
        YuyuKeepAliveService.stop(context)
        syncWidgetsAndLiveNotifications()
    }

    /** Activity 回到前台时调用：确保保活已停、自动续装已获权的更新包，并复位手动关闭授权浏览器后挂起的登录态。 */
    fun onActivityResumed() {
        pairingPaused = false
        keepAliveManuallyStoppedInBackground = false
        keepAliveGraceTimerJob?.cancel()
        keepAliveGraceTimerJob = null
        foregroundState.onActivityResumed()
        hostedTeams.setForeground(true)
        companyServerMonitor.setInFront(true)
        updateReadAheadEligibility()
        YuyuKeepAliveService.stop(context)
        syncWidgetsAndLiveNotifications()
        updater.onActivityResumed()
        apkInstaller.onActivityResumed()
        // Without a browser of its own the user goes back and forth to open the address elsewhere.
        if ((companySignIn.value?.phase as? CompanySignIn.Phase.Waiting)?.hasBrowser == false) return
        signInBrowser.onReturn()
    }

    /** Handles taps on in-app update progress or completion notifications. */
    fun openAppUpdateFromNotification(autoLaunchInstaller: Boolean = false) {
        foregroundState.onOpeningFromNotification()
        updater.onNotificationOpened(autoLaunchInstaller = autoLaunchInstaller)
    }

    /**
     * Activity 即将离开前台时调用（`onUserLeaveHint` / 非配置变更的 `onStop`）：
     * 趁进程仍处于前台退出窗口内评估并按需启动保活服务，避免等到 `ProcessLifecycleOwner.onStop`（约 700ms 后）进入深后台。
     */
    fun pausePairing() {
        pairingPaused = true
        externalPairing.clear()
    }

    internal var linkForegroundEpoch = 0L
        private set

    fun onActivityLeavingForeground() {
        linkForegroundEpoch++
        pausePairing()
        foregroundState.onActivityLeavingForeground()
        hostedTeams.setForeground(false)
        companyServerMonitor.setInFront(false)
        genUiDrafts.flushAllScheduled()
        updateReadAheadEligibility()
        syncWidgetsAndLiveNotifications(allowKeepAliveStart = true)
    }

    fun cancelPendingOAuth() = signInBrowser.cancel()

    /** 为未登录 daemon 代签发并挂载账号凭证的执行结果。 */
    internal sealed class DaemonAttachOutcome {
        data object NotNeeded : DaemonAttachOutcome()
        data class Attached(val accountId: String) : DaemonAttachOutcome()
        data class DeviceLimit(val devices: Int?, val maxDevices: Int?) : DaemonAttachOutcome()
        data object OtherAccount : DaemonAttachOutcome()
        data class Failed(val cause: Throwable, val retryable: Boolean = false) : DaemonAttachOutcome()
    }

    /** 判断当前已登录客户端是否需要为目标未登录 daemon 代签发账号并纳入设备额度（纯自建中继豁免）。 */
    internal fun needsDaemonAccountAttach(welcome: Welcome?): Boolean {
        if (_state.value.localMode) return false
        if (account.status.value !is AccountStatus.SignedIn) return false
        if (welcome == null || welcome.account != null) return false
        if (ACCOUNT_ATTACH_FEATURE !in welcome.features) return false
        val daemon = welcome.daemon ?: return false
        return !daemon.ownRelayOnly
    }

    /** Delivery may already have succeeded even if the encrypted attach never replies. */
    internal suspend fun attachDaemonAccount(
        channel: RemoteChannel,
        welcome: Welcome,
        mode: DaemonDelegationMode,
        backfill: Boolean = false,
        approval: DaemonApproval? = null,
        reapprove: suspend (DaemonReapproval) -> Boolean = { false },
        validate: () -> Unit = {},
    ): DaemonAttachOutcome {
        // Only a reviewed target carries a one-use approval. Reconnect and login must
        // never open a daemon request, even when a previous request is still on disk.
        if (approval == null || !needsDaemonAccountAttach(welcome)) return DaemonAttachOutcome.NotNeeded
        val clientInfo = welcome.daemon?.clientInfo ?: return DaemonAttachOutcome.Failed(PairingException.Dropped())
        val session = account.sessionGeneration
        val caller = currentCoroutineContext()
        fun checkApproval() {
            caller.ensureActive()
            validate()
            if (account.sessionGeneration != session) throw PairingException.WrongAccount()
            if (!needsDaemonAccountAttach(welcome)) throw PairingException.Dropped()
        }
        val connection = channel.daemonConnection(welcome, ::checkApproval)
            ?: return DaemonAttachOutcome.Failed(PairingException.Dropped())
        fun checkRequest() {
            checkApproval()
            if (!connection.isCurrent()) throw PairingException.Dropped()
        }

        var delivering = false
        val delegated = try {
            account.delegateDaemon(
                clientInfo, mode, approval, onDeliver = { delivering = true },
                reapprove = reapprove, beforeIssue = ::checkRequest,
            )
        } catch (e: AccountServiceException) {
            if (e.code == "device_limit") return DaemonAttachOutcome.DeviceLimit(e.devices, e.maxDevices)
            val problem = when {
                e.status == 401 || e.status == 403 -> Problem.LOGIN_REQUIRED
                e.status == 404 || e.status == 405 -> Problem.SERVICE_OUTDATED
                e.code == "request_expired" -> Problem.EXPIRED
                e.status == 409 && e.code == "device_conflict" && e.reason == "request_revoked" &&
                    !delivering -> Problem.REVOKED
                e.status == 409 -> Problem.CONFLICT
                delivering -> Problem.DELIVERY_UNKNOWN
                else -> null
            }
            return DaemonAttachOutcome.Failed(
                problem?.let { Handoff(it) } ?: e,
                retryable = !delivering && e.status in setOf(500, 502, 503, 504),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            val failure = when {
                e is AccountNotSignedInException -> Handoff(Problem.LOGIN_REQUIRED)
                delivering -> Handoff(Problem.DELIVERY_UNKNOWN)
                else -> e
            }
            return DaemonAttachOutcome.Failed(failure, retryable = !delivering && e is AccountNetworkException)
        }

        val pending = if (backfill) CompletableDeferred<Unit>() else null
        return try {
            checkRequest()
            if (pending != null) backfillAttaches[channel] = pending
            val result = withTimeoutOrNull(15_000) { HostClient(connection).accountAttach(delegated) }
                ?: return DaemonAttachOutcome.Failed(Handoff(Problem.ATTACH_UNKNOWN))
            account.commitIfCurrent(session) {
                checkRequest()
                when (result.status) {
                    AccountAttachResult.Status.ATTACHED, AccountAttachResult.Status.ALREADY_SIGNED_IN -> {
                        if (result.accountId != null && result.accountId != delegated.account.id) {
                            return@commitIfCurrent DaemonAttachOutcome.OtherAccount
                        }
                        if (result.accountId == null || (result.clientId != null && result.clientId != delegated.familyId)) {
                            return@commitIfCurrent DaemonAttachOutcome.Failed(Handoff(Problem.ATTACH_UNKNOWN))
                        }
                        connection.recordAttach(delegated.account.id)
                        if (result.status == AccountAttachResult.Status.ALREADY_SIGNED_IN) {
                            DaemonAttachOutcome.NotNeeded
                        } else {
                            if (backfill) scope.launch { runCatching { account.check() } }
                            DaemonAttachOutcome.Attached(delegated.account.id)
                        }
                    }
                    AccountAttachResult.Status.OTHER_ACCOUNT -> DaemonAttachOutcome.OtherAccount
                    AccountAttachResult.Status.UNSUPPORTED -> DaemonAttachOutcome.Failed(Handoff(Problem.UNSUPPORTED))
                }
            } ?: DaemonAttachOutcome.Failed(PairingException.WrongAccount())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            DaemonAttachOutcome.Failed(Handoff(Problem.ATTACH_UNKNOWN))
        } finally {
            if (pending != null) {
                backfillAttaches.remove(channel, pending)
                pending.complete(Unit)
            }
        }
    }

    /** Scans, form submissions and links share a single target approval. */
    suspend fun pairWithCode(
        rawCode: String,
        onConfirming: (String) -> Unit = {},
        onRollback: (PairingRollbackOutcome) -> Unit = {},
        deviceName: String? = null,
    ): Result<KnownHost> = externalPairing.submit(rawCode, deviceName, onConfirming, onRollback)

    internal suspend fun saveDiscovered(request: ExternalPairing.Discovery, host: KnownHost): Boolean =
        account.commitIfCurrent(request.session) {
            if (!externalPairing.isCurrent(request) || !request.includes(host, activeScope::allowsOwnRelay)) {
                return@commitIfCurrent false
            }
            runCatching { knownHostStore.save(host) }.isSuccess
        } == true

    private suspend fun redeemShortCode(shortCode: String): Result<PairingCode> {
        if (!currentInstancePolicy().allowShortPairingCodes) {
            return Result.failure(
                IllegalStateException(
                    YuyuInstanceStrings.t(
                        "Short pairing codes aren’t used on company servers. Scan the QR code or paste a pairing link instead.",
                    ),
                ),
            )
        }
        return when (
            val redeemed = ShortPairingCode.redeem(
                rawCode = shortCode,
                baseUrl = accountService.baseUrl,
                fetcher = activeScope.accountFetcher,
            )
        ) {
            is ShortPairingCode.RedeemResult.Ok -> Result.success(redeemed.code)
            is ShortPairingCode.RedeemResult.Failed -> Result.failure(
                when (redeemed.reason) {
                    ShortPairingCode.RedeemFailure.INVALID ->
                        IllegalArgumentException(YuyuStrings.t("Not a valid Kettu pairing code"))
                    ShortPairingCode.RedeemFailure.NOT_FOUND -> PairingException.CodeNotValid()
                    ShortPairingCode.RedeemFailure.RATE_LIMITED,
                    ShortPairingCode.RedeemFailure.UNREACHABLE,
                    -> PairingException.Unreachable()
                },
            )
        }
    }

    private suspend fun pairComputer(
        parsed: PairingCode,
        onConfirming: (verificationCode: String) -> Unit,
        session: Long,
        request: ExternalPairing.Working,
        onRollback: (PairingRollbackOutcome) -> Unit,
    ): Result<KnownHost> {
        fun accountId() = (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id
        if (currentInstancePolicy().isLockedDown) return Result.failure(PairingException.NotAllowed())
        val owner = accountId()
        if (account.sessionGeneration != session) return Result.failure(PairingException.WrongAccount())
        if (parsed.needsAccount(regions.main) && owner == null) return Result.failure(PairingException.SignedOut())
        if (!externalPairing.isCurrent(request)) return Result.failure(PairingException.Dropped())
        // A pairing this device cannot store would only leave the computer with a device too many.
        if (!knownHostStore.open()) return Result.failure(PairingException.Storage())
        val model = Build.MODEL ?: "Android"
        // No store until commit: welcomes, renames, reconnects and account updates remain private.
        val ch = RemoteChannel(
            pairingCode = parsed,
            device = PairingDevice(name = request.deviceName ?: _state.value.chosenDeviceName ?: model, model = model),
            clientProvider = { clientInfo },
            deviceKey = { deviceKeyStore.key() },
            relay = buildRelayAccess(),
            nowMonotonicMs = { SystemClock.elapsedRealtime() },
            peers = peerSystem,
        )
        val id = ch.host.id
        val prior = knownHostStore.hosts.firstOrNull { it.id == id }
        val caller = currentCoroutineContext()
        fun validate() {
            caller.ensureActive()
            if (pairingOwners[id] !== ch || !externalPairing.isCurrent(request)) {
                throw PairingException.Dropped()
            }
            if (account.sessionGeneration != session || accountId() != owner) throw PairingException.WrongAccount()
        }

        var attached = false
        var committed = false
        request.abort = { ch.abortPairing() }
        pairingOwners.put(id, ch)?.abortPairing()
        return try {
            validate()
            ch.pair(confirming = onConfirming)
            validate()
            val welcome = ch.welcomeState.value ?: throw PairingException.Dropped()
            if (needsDaemonAccountAttach(welcome)) {
                val mode = if (prior == null) DaemonDelegationMode.NEW else DaemonDelegationMode.EXISTING
                val outcome = attachDaemonAccount(
                    ch, welcome, mode, approval = request.approval,
                    reapprove = { externalPairing.askAgain(request, it) }, validate = ::validate,
                )
                attached = outcome is DaemonAttachOutcome.Attached
                validate()
                val failure = when (outcome) {
                    is DaemonAttachOutcome.DeviceLimit -> PairingException.DeviceLimit(outcome.devices, outcome.maxDevices)
                    is DaemonAttachOutcome.OtherAccount -> PairingException.Closing(ClosingReason.OTHER_ACCOUNT)
                    is DaemonAttachOutcome.Failed -> outcome.cause as? PairingException ?: PairingException.Unreachable()
                    is DaemonAttachOutcome.Attached, DaemonAttachOutcome.NotNeeded -> null
                }
                if (failure != null) throw failure
            }

            // Keep the previous channel alive until its in-flight attach resolves.
            // If its reply stalls, fail the repair and leave the original connection alone.
            if (!attached) {
                hostModels[id]?.remote?.let { backfillAttaches[it] }?.let { pending ->
                    withTimeoutOrNull(3_000) { pending.await() } ?: throw PairingException.Unreachable()
                }
            }

            // Recheck ownership after acquiring the login mutex, before the first durable write.
            val paired = account.commitIfCurrent(session) {
                validate()
                val previous = hostModels[id]
                publishingPairing = true
                val paired = try {
                    ch.commitPairing(knownHostStore, previous?.remote)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: PairingException) {
                    throw e
                } catch (_: Throwable) {
                    throw PairingException.Storage()
                } finally {
                    publishingPairing = false
                }
                committed = true
                notifications.removeHost(id)
                subscriptionAlerts?.removeHost(id)
                request.abort = null
                request.deviceName?.takeIf { it != _state.value.chosenDeviceName }?.let(::setChosenDeviceName)
                previous?.let {
                    it.stopSavingCache()
                    it.stop()
                }
                hostModels[id] = HostModel(paired, ch, deviceCache, this, drafts = drafts, pictures = activeScope.pictures.of(id))
                hostModels.getValue(id).observeSubscriptionAlerts(::onSubscriptionAttention)
                if (previous != null) updateReadAheadEligibility()
                paired
            } ?: throw PairingException.WrongAccount()
            rebuildVisibleHosts()
            if (attached) scope.launch { runCatching { account.check() } }
            Result.success(paired)
        } catch (e: Throwable) {
            if (e is CancellationException) throw e
            Result.failure(e)
        } finally {
            pairingOwners.remove(id, ch)
            request.abort = null
            if (!committed) {
                val rollback = ch.abortPairing()
                if (rollback != null) withContext(NonCancellable) { onRollback(rollback.await()) }
            }
        }
    }

    /**
     * Every computer of the account with its state: the relay's list and the account's clients read
     * at once; null when the account's clients could not be read.
     */
    suspend fun accountComputers(): AccountComputerList? = coroutineScope {
        val server = activeScope
        if (accountService.isSelfHosted || !currentInstancePolicy().allowOfficialRelay) {
            return@coroutineScope null
        }
        val listing = async { accountHosts() }
        val reading = async {
            try {
                account.clients()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                null
            }
        }
        val relay = listing.await()
        val clients = reading.await() ?: return@coroutineScope null
        // Another server is in use by now, and these are none of its computers.
        if (activeScope !== server) return@coroutineScope null
        val accountId = (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id
        AccountComputerList(
            rows = AccountComputer.merge(
                listed = (relay as? AccountHosts.Listed)?.hosts,
                clients = clients,
                known = knownHostStore.hosts,
                accountId = accountId,
            ),
            relay = relay,
        )
    }

    private var lastAutoHealAtMs: Long = 0L
    private var lastAutoHealCooldownMs: Long = OFFLINE_AUTO_HEAL_COOLDOWN_MS
    private var offlineAutoHealJob: Job? = null

    /** The account's computers the relay lists, the ones this device has among them. */
    private suspend fun accountHosts(): AccountHosts {
        if (_state.value.localMode || !_state.value.relayEnabled) return AccountHosts.Unavailable
        return listAccountHosts(
            serverInUse = { activeScope },
            channelFor = { hostId ->
                val model = hostModels[hostId]
                model?.remote?.let { remote -> OfflineRelayAutoHeal.handle(remote) { model.isOnline } }
            },
        )
    }

    /**
     * 解析并加密持久化自建中继发现链接（免登录可用）；
     * 访问密钥通过 [AndroidSecureStore] 硬件加密落盘，UI 状态仅更新非敏感摘要。
     */
    fun saveOwnRelayDiscovery(rawLink: String): SaveOwnRelayDiscoveryResult {
        val result = ownRelayDiscoveryStore.save(rawLink)
        if (result is SaveOwnRelayDiscoveryResult.Saved) {
            refreshOwnRelayDiscoveries()
        }
        return result
    }

    /** Adds or updates one independent self-hosted relay discovery link (up to 8 entries). */
    fun addOwnRelayDiscovery(rawLink: String): SaveOwnRelayDiscoveryResult {
        val result = ownRelayDiscoveryStore.addOrUpdate(rawLink)
        if (result is SaveOwnRelayDiscoveryResult.Saved) {
            refreshOwnRelayDiscoveries()
        }
        return result
    }

    /** Removes a single saved self-hosted relay discovery entry by ID or URL. */
    fun removeOwnRelayDiscovery(idOrUrl: String) {
        if (ownRelayDiscoveryStore.remove(idOrUrl)) {
            refreshOwnRelayDiscoveries()
        }
    }

    /**
     * Reloads saved self-hosted relay discovery summaries from secure storage, leaving existing
     * in-memory summaries intact if AndroidKeyStore experiences a transient read error.
     */
    fun refreshOwnRelayDiscoveries() {
        val fresh = ownRelayDiscoveryStore.summariesOrNull() ?: return
        _state.update { cur ->
            if (cur.ownRelayDiscoveries == fresh && cur.ownRelayDiscovery == fresh.firstOrNull()) {
                cur
            } else {
                cur.copy(ownRelayDiscovery = fresh.firstOrNull(), ownRelayDiscoveries = fresh)
            }
        }
    }

    /** 清除本机保存的全部自建中继发现配置。 */
    fun clearOwnRelayDiscovery() {
        ownRelayDiscoveryStore.clear()
        _state.update { it.copy(ownRelayDiscovery = null, ownRelayDiscoveries = emptyList()) }
    }

    /**
     * Queries all saved self-hosted discovery relays concurrently (each using its own isolated key),
     * deduplicates discovered computers by `relayId`, filters paired hosts, and NEVER touches
     * [OfflineRelayAutoHeal].
     */
    suspend fun ownRelayDiscoveryHosts(): OwnRelayHosts? {
        val server = activeScope
        val saved = ownRelayDiscoveryStore.readAll()
        if (saved.isEmpty()) return null
        val links = saved.filter { server.allowsOwnRelay(it.url) }
        if (links.isEmpty()) return if (server.instance.isSelfHosted && server.policyProvider().canOperate) {
            OwnRelayHosts.CompanyRelayDenied
        } else null
        val pairedPublicKeys = knownHostStore.hosts.mapTo(HashSet()) { HexCodec.encode(it.publicKey) }
        return Discovery.ownRelayHostsMany(
            links = links,
            pairedPublicKeys = pairedPublicKeys,
            allowsOwnRelay = { activeScope === server && server.allowsOwnRelay(it) },
        )
    }

    /** Triggers offline relay auto-heal when a host enters Offline or a recoverable Failed state. */
    internal fun onHostNeedsOfflineAutoHeal(host: HostModel) {
        if (!host.needsOfflineAutoHeal()) return
        healOfflineHostsIfNeeded()
    }

    private fun healOfflineHostsIfNeeded() {
        if (account.status.value !is AccountStatus.SignedIn) return
        if (_state.value.localMode || !_state.value.relayEnabled) return
        if (offlineAutoHealJob?.isActive == true) return
        val hasOfflineKnown = hostModels.values.any { it.needsOfflineAutoHeal() }
        if (!hasOfflineKnown) return
        val now = SystemClock.elapsedRealtime()
        if (lastAutoHealAtMs != 0L && (now - lastAutoHealAtMs) < lastAutoHealCooldownMs) return
        offlineAutoHealJob = scope.launch {
            val outcome = try {
                accountHosts()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                null
            }
            val finishedAt = SystemClock.elapsedRealtime()
            when (outcome) {
                is AccountHosts.Listed -> {
                    lastAutoHealAtMs = finishedAt
                    lastAutoHealCooldownMs = OFFLINE_AUTO_HEAL_COOLDOWN_MS
                }
                AccountHosts.Unavailable, null -> {
                    lastAutoHealAtMs = finishedAt
                    lastAutoHealCooldownMs = OFFLINE_AUTO_HEAL_RETRY_COOLDOWN_MS
                }
                AccountHosts.SignedOut -> Unit
            }
        }
    }

    /** Removes a paired host, clears its offline caches, and unregisters its own relay from probing. */
    fun removeHost(hostId: String) {
        onHostForgottenForCatchUp(hostId)
        subscriptionAlerts?.removeHost(hostId)
        pairingRequests.onHostDropped(hostId)
        requests.removeHost(hostId)
        agentInbox.removeHost(hostId)
        pendingBotShareDispatcher.removeHost(hostId)
        genUiDrafts.removeHost(hostId)
        newSessionWorkspaces.removeHost(hostId)
        clearLiveUpdateStateForHost(hostId)
        notifications.removeHost(hostId)
        hostModels.remove(hostId)?.let {
            botRename.clearHost(it)
            it.stopSavingCache()
            it.stopSavingDrafts()
            it.stop()
        }
        updateReadAheadEligibility()
        activeScope.pictures.remove(hostId)
        sessionBlobCache.clear()
        BotAvatarRegistry.evictHost(hostId)
        purgeHostLocalDraftsAndCache(
            hostId = hostId,
            knownHostStore = knownHostStore,
            deviceCache = deviceCache,
            drafts = drafts,
            newSessionDraftStore = newSessionDrafts.store,
            fileEditorDrafts = fileEditorDrafts,
        )
        activeScope.resetUsage(hostId)
        val remainingPinnedBots = botPrefsStore.removeHost(hostId)
        setBotOrderUnsent(hostId, false)
        clearHomeShowAllForHost(hostId)
        removeBotChatOrdersForHost(hostId)
        taskScreenState.removeHost(hostId)
        val curState = _state.value
        val nextHostOrder = HomeSequenceOrder.removing(hostId, curState.hostOrder)
        if (nextHostOrder != curState.hostOrder) {
            writeStringListPref(HomeDisplayStorageKeys.HOST_ORDER, nextHostOrder)
        }
        val nextFlatOrder = HomeSequenceOrder.removingPrefix("$hostId/", curState.homeFlatProjectOrder)
        if (nextFlatOrder != curState.homeFlatProjectOrder) {
            writeStringListPref(HomeDisplayStorageKeys.FLAT_PROJECT_ORDER, nextFlatOrder)
        }
        val hostFoldKey = "host:$hostId"
        val projectFoldPrefix = "project:$hostId/"
        val nextHomeFolds = curState.homeFolds.filterKeys { key ->
            key != hostFoldKey && !key.startsWith(projectFoldPrefix)
        }
        if (nextHomeFolds != curState.homeFolds) {
            writeBooleanMapPref(KEY_HOME_FOLDS, nextHomeFolds)
        }
        _state.update {
            it.copy(
                pinnedBots = remainingPinnedBots,
                hostOrder = nextHostOrder,
                homeFlatProjectOrder = nextFlatOrder,
                homeFolds = nextHomeFolds,
            )
        }
        rebuildVisibleHosts(removedHostIds = listOf(hostId))
    }

    fun onEnterForeground() {
        keepAliveManuallyStoppedInBackground = false
        keepAliveGraceTimerJob?.cancel()
        keepAliveGraceTimerJob = null
        foregroundState.onEnterForeground()
        account.setForeground(true)
        YuyuKeepAliveService.stop(context)
        lock.onEnterForeground()
        refreshManagedPolicy()
        hostedTeams.setForeground(true)
        companyServerMonitor.setInFront(true)
        knownHostStore.open()
        resumeSessionNotice()
        pairingRequests.expire()
        refreshOwnRelayDiscoveries()
        syncOwnRelays()
        val regionsForegroundJob = scope.launch { regions.setForeground(true) }
        // 若当前挂有活跃流体云卡片或跟踪中的运行会话，回到前台强制拉取增量列表以立即核销已结束任务
        val shouldReconcileLive = liveUpdates.hasActiveNotification() ||
            liveUpdateReducer.hasActiveTracking ||
            hostModels.values.any { h ->
                val hostState = h.state.value
                hostState.sessions.any { it.status.isRunning || it.permissionCount > 0 || it.waitsForTasks } ||
                    KeepAlivePolicy.hasActiveBotWork(hostState.bots, hostState.botRequests)
            }
        hostModels.values.forEach { it.onEnterForeground(forceRefresh = shouldReconcileLive) }
        val hosts = hostModels.values.toList()
        requests.rereadSessionAsks(requests.collectAskTargets(hosts, hosts.associate { it.id to it.state.value }))
        syncWidgetsAndLiveNotifications()
        if (account.status.value is AccountStatus.SignedIn) {
            scope.launch {
                val current = account.status.value as? AccountStatus.SignedIn
                val currentUrl = current?.account?.profile?.avatarUrl
                if (!currentUrl.isNullOrBlank()) {
                    AccountAvatarRegistry.load(
                        rawUrl = currentUrl,
                        accountId = current.account.profile.id,
                    )
                }
            }
            scope.launch {
                account.check()
                refreshAccountAvatar(force = false, resetRetry = true)
            }
            scope.launch {
                regionsForegroundJob.join()
                healOfflineHostsIfNeeded()
            }
        }
    }

    /**
     * Retries or force-revalidates the signed-in account's avatar without discarding any valid
     * durable cached image when the remote host is unreachable or rate-limited.
     */
    suspend fun refreshAccountAvatar(
        force: Boolean = false,
        resetRetry: Boolean = false,
        cancelInFlight: Boolean = false,
    ) {
        val avatarUrl = (account.status.value as? AccountStatus.SignedIn)?.account?.profile?.avatarUrl
        if (avatarUrl.isNullOrBlank()) return
        AccountAvatarRegistry.refresh(
            rawUrl = avatarUrl,
            force = force,
            resetRetry = resetRetry,
            cancelInFlight = cancelInFlight,
        )
    }

    fun onEnterBackground() {
        linkForegroundEpoch++
        foregroundState.onEnterBackground()
        account.setForeground(false)
        hostedTeams.setForeground(false)
        companyServerMonitor.setInFront(false)
        lock.onEnterBackground()
        externalPairing.clear()
        scope.launch { regions.setForeground(false) }
        hostModels.values.forEach { it.onEnterBackground() }
        // 退入后台前立即将防抖队列中的最新项目/会话变更刷入磁盘，防止进程被系统回收后复活旧缓存
        genUiDrafts.flushAllScheduled()
        deviceCache.flush()
        drafts.flush()
        newSessionDrafts.store.flush()
        // ProcessLifecycleOwner.onStop 约延迟 700ms 才回调，此时已处深后台：仅维持/更新已启动的保活，不再新起服务
        syncWidgetsAndLiveNotifications(allowKeepAliveStart = false)
        AppIconSwitcher.onLeftScreen(context)
    }

    /** Releases non-essential in-memory host caches when Android asks to trim memory. */
    fun trimMemory() {
        hostModels.values.toList().forEach { it.remote?.trimListCache() }
    }

    /** Invoked when the user taps Stop on the background keep-alive notification. */
    internal fun onKeepAliveStoppedByUser() {
        keepAliveManuallyStoppedInBackground = true
        keepAliveGraceTimerJob?.cancel()
        keepAliveGraceTimerJob = null
        YuyuKeepAliveService.stop(context)
        syncWidgetsAndLiveNotifications(allowKeepAliveStart = false)
    }

    /** Lets go of the connection held for background tasks once its time is up. */
    private fun scheduleBackgroundHoldEnd() {
        backgroundHoldTimerJob?.cancel()
        val remainingMs = backgroundTaskHold.remainingMs
        backgroundHoldTimerJob = if (remainingMs == null) {
            null
        } else {
            val endsAtMs = SystemClock.elapsedRealtime() + remainingMs
            scope.launch {
                // A delay stands still while the device sleeps, so look at the clock every minute.
                while (true) {
                    val leftMs = endsAtMs - SystemClock.elapsedRealtime()
                    if (leftMs <= 0L) break
                    delay(leftMs.coerceAtMost(60_000L))
                }
                backgroundHoldTimerJob = null
                syncWidgetsAndLiveNotifications(allowKeepAliveStart = false)
            }
        }
    }

    /** Resolves what widgets and the live notification show for a session, and keeps it for them. */
    private fun keepWidgetRequest(h: HostModel, s: SessionSummary): WidgetRequest {
        val waitingReqs = if (s.permissionCount > 0) {
            requests.state.value.waitingRequestsFor(h.id, s.id, h.answers.of(s.id))
        } else {
            emptyList()
        }
        val rawShown = resolveWidgetRequest(
            live = livePendingApprovalsByKey["${h.id}:${s.id}"],
            waiting = waitingReqs,
            cached = PendingWidgetApprovalCache.get(h.id, s.id),
            fallbackSummary = s.description.orEmpty(),
        )
        val asksAccess = loadedPermissions(waitingReqs).any { perm ->
            perm.tool.asksForAccess &&
                (rawShown.requestId == null || perm.permission.requestId == rawShown.requestId)
        }
        val shown = if (asksAccess) rawShown.copy(allowOptionId = null) else rawShown
        val requestId = shown.requestId
        if (s.permissionCount > 0 && !requestId.isNullOrBlank()) {
            PendingWidgetApprovalCache.put(
                CachedPendingApproval(
                    hostId = h.id,
                    sessionId = s.id,
                    requestId = requestId,
                    allowOptionId = shown.allowOptionId,
                    summary = shown.summary,
                    isDestructive = shown.isDestructive,
                    requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                    appLockEnabled = lock.lockApp.value,
                ),
            )
        } else if (s.permissionCount == 0) {
            PendingWidgetApprovalCache.remove(h.id, s.id)
        }
        return shown
    }

    /** Synchronizes Android Live Updates, on-demand keep-alive service, and Glance widgets. */
    fun syncWidgetsAndLiveNotifications(
        allowKeepAliveStart: Boolean = false,
        forcePlanWidgetRefresh: Boolean = false,
    ) {
        val nowMs = System.currentTimeMillis()
        val allHosts = hostModels.values.toList()
        val appInForeground = foregroundState.isInForeground()
        val keepAliveEnabled = notifications.keepAliveInBackgroundEnabled
        val manuallyStopped = keepAliveManuallyStoppedInBackground

        // A question a Bot's chat asks for its work is one question, so the work itself counts as running.
        val askedInChats = allHosts.flatMapTo(HashSet()) { it.state.value.workAskedInChats }
        fun sessionsOf(h: HostModel): List<SessionSummary> = h.state.value.sessions.map { s ->
            if ("${h.id}/${s.id}" !in askedInChats) s else s.copy(status = SessionStatus.RUNNING, permissionCount = 0)
        }

        val waitingSessions = allHosts.flatMap { h ->
            val hostState = h.state.value
            val archivedTaskIds = hostState.tasks.filter { it.archivedAt != null }.mapTo(HashSet()) { it.id }
            sessionsOf(h)
                .filter {
                    it.permissionCount > 0 &&
                        it.prepared == null &&
                        !hostState.isSessionArchived(it.id) &&
                        it.task?.taskId !in archivedTaskIds
                }
                .map { h to it }
        }
        val runningSessions = allHosts.flatMap { h ->
            val hostState = h.state.value
            val archivedTaskIds = hostState.tasks.filter { it.archivedAt != null }.mapTo(HashSet()) { it.id }
            sessionsOf(h)
                .filter {
                    it.work == SessionWork.Running &&
                        it.prepared == null &&
                        !hostState.isSessionArchived(it.id) &&
                        it.task?.taskId !in archivedTaskIds
                }
                .map { h to it }
        }
        val keepAliveRunningSessions = allHosts.flatMap { h ->
            val hostState = h.state.value
            val archivedTaskIds = hostState.tasks.filter { it.archivedAt != null }.mapTo(HashSet()) { it.id }
            sessionsOf(h)
                .filter {
                    (it.status.isRunning || it.status == SessionStatus.STARTING) && !it.waitsForTasks &&
                        it.prepared == null &&
                        !hostState.isSessionArchived(it.id) &&
                        it.task?.taskId !in archivedTaskIds
                }
                .map { h to it }
        }
        val totalWaiting = waitingSessions.sumOf { it.second.permissionCount }

        // 仅允许已完成在线实时同步且未超断线宽限期的主机驱动后台保活与旧版等待横幅，防止冷启动离线缓存复活僵尸通知
        fun isHostEligibleForLiveBackground(h: HostModel): Boolean =
            KeepAlivePolicy.isHostEligibleForBackgroundKeepAlive(
                hasLiveListsSnapshot = h.hasLiveListsSnapshot,
                isOnline = h.isOnline,
                disconnectedAtMs = h.state.value.disconnectedAtMs,
                nowMs = nowMs,
            )

        val liveEligibleWaitingSessions = waitingSessions.filter { (h, _) -> isHostEligibleForLiveBackground(h) }
        val liveEligibleKeepAliveRunningSessions = keepAliveRunningSessions.filter { (h, _) -> isHostEligibleForLiveBackground(h) }
        val liveEligibleTotalWaiting = liveEligibleWaitingSessions.sumOf { it.second.permissionCount }

        val keepAliveRunningCountByHost = liveEligibleKeepAliveRunningSessions.groupingBy { it.first.id }.eachCount()
        val keepAliveWaitingCountByHost = HashMap<String, Int>()
        for ((h, s) in liveEligibleWaitingSessions) {
            keepAliveWaitingCountByHost[h.id] = (keepAliveWaitingCountByHost[h.id] ?: 0) + s.permissionCount
        }
        val keepAliveBotWorkByHost = HashMap<String, BotWorkKeepAliveCounts>()
        val offlineGraceTimestamps = ArrayList<Long>()
        for (h in allHosts) {
            if (!isHostEligibleForLiveBackground(h) || !h.botListEligibleForKeepAlive(nowMs)) continue
            val hostState = h.state.value
            val localRunningIds = liveEligibleKeepAliveRunningSessions
                .asSequence()
                .filter { it.first.id == h.id }
                .mapTo(HashSet()) { it.second.id }
            val localWaitingIds = liveEligibleWaitingSessions
                .asSequence()
                .filter { it.first.id == h.id }
                .mapTo(HashSet()) { it.second.id }
            val localBotOwners = hostState.sessions
                .asSequence()
                .mapNotNull { s -> s.bot?.botId?.let { botId -> s.id to botId } }
                .toMap()
            val counts = KeepAlivePolicy.countActiveBotWork(
                bots = hostState.bots,
                botRequests = hostState.botRequests,
                localRunningSessionIds = localRunningIds,
                localWaitingSessionIds = localWaitingIds,
                localBotSessionOwners = localBotOwners,
            )
            if (counts.total > 0) {
                keepAliveBotWorkByHost[h.id] = counts
                h.botListStaleSinceMs?.let { offlineGraceTimestamps.add(it) }
            }
        }
        val liveEligibleTotalBotWork = keepAliveBotWorkByHost.values.sumOf { it.total }
        val snapshots = ArrayList<LiveSessionSnapshot>()
        val presentKeys = LinkedHashSet<String>()
        val waitingKeys = LinkedHashSet<String>()
        for (h in allHosts) {
            val hostState = h.state.value
            val choices = h.cachedNotificationChoices
            val agentNames = hostState.agents.associate { it.id to it.name }
            val archivedTaskIds = hostState.tasks.filter { it.archivedAt != null }.mapTo(HashSet()) { it.id }
            val hostHasLive = h.hasLiveListsSnapshot
            val hostDisconnectedAt = hostState.disconnectedAtMs
            val hostLastSyncAt = h.lastLiveSyncTimestampMs
            for (s in sessionsOf(h)) {
                val key = "${h.id}:${s.id}"
                val isSessionWaiting = s.permissionCount > 0 || s.status == SessionStatus.AWAITING_PERMISSION
                if (isSessionWaiting) {
                    waitingKeys.add(key)
                } else {
                    livePendingApprovalsByKey.remove(key)
                }
                val isTaskArchived = s.task?.taskId?.let { it in archivedTaskIds } == true
                val pendingApproval = if (isSessionWaiting) {
                    val waitingReqs = requests.state.value.waitingRequestsFor(h.id, s.id, h.answers.of(s.id))
                    val base = livePendingApprovalsByKey[key]?.heldTo(waitingReqs)
                    val cachedDestructive = waitingReqs
                        .filterIsInstance<ThreadRequest.Permission>()
                        .firstOrNull { resolvePermissionRisk(it.permission, it.tool.toolKind) == PermissionRisk.DESTRUCTIVE }
                    if (cachedDestructive != null) {
                        LivePendingApproval(
                            allowOnce = null,
                            summary = base?.summary,
                            summaryTemplate = base?.summaryTemplate,
                            isDestructive = true,
                            denyRequestId = base?.denyRequestId ?: cachedDestructive.permission.requestId,
                        ).apply { if (base?.fromLoadedRequest == true) markFromLoadedRequest() }
                    } else {
                        base
                    }
                } else {
                    null
                }
                val snap = LiveSessionSnapshot(
                    hostId = h.id,
                    hostName = hostState.name,
                    sessionId = s.id,
                    agentId = s.agentId,
                    agentName = agentNames[s.agentId] ?: s.agentId.substringBefore("~"),
                    title = s.title,
                    description = s.description,
                    status = s.status,
                    attention = s.attention,
                    permissionCount = s.permissionCount,
                    origin = s.origin,
                    missing = s.missing,
                    archived = hostState.isSessionArchived(s.id) || isTaskArchived,
                    prepared = s.prepared != null,
                    updatedAtMs = s.updatedAt.toLong(),
                    turnStartedAtMs = s.turnStartedAt?.toLong(),
                    clockOffsetMs = hostState.clockOffsetMs,
                    plan = s.plan,
                    lastTurn = s.lastTurn,
                    isShowingInForeground = h.isShowing(s.id),
                    choices = choices,
                    hostOnline = h.isOnline,
                    pendingApproval = pendingApproval,
                    hasLiveSnapshot = hostHasLive,
                    hostDisconnectedAtMs = hostDisconnectedAt,
                    hostLastSyncAtMs = hostLastSyncAt,
                    work = s.work,
                )
                snapshots.add(snap)
                presentKeys.add(snap.key)
            }
        }
        livePendingApprovalsByKey.keys.retainAll(waitingKeys)

        pruneLiveDigests(presentKeys)
        val liveFeatureEnabled = notifications.enabled && notifications.liveUpdatesEnabled && notifications.hasPermission()

        // Tasks an agent left running may never end, so the connection is held for them only so long.
        val cardsShown = liveFeatureEnabled && notifications.supportsPromotedLiveUpdates()
        val eligibleHostIds = allHosts.filter(::isHostEligibleForLiveBackground).mapTo(HashSet()) { it.id }
        val backgroundHoldHosts = backgroundTaskHold.hosts(
            waiting = snapshots
                .filter {
                    it.work is SessionWork.Background && it.hostId in eligibleHostIds && !it.archived && !it.prepared
                }
                .map {
                    BackgroundTaskHold.Waiting(
                        hostId = it.hostId,
                        turnOpen = it.status.isRunning,
                        hasCard = cardsShown && liveUpdateReducer.hasBackgroundCard(it),
                    )
                },
            allowed = keepAliveEnabled && !manuallyStopped && notifications.enabled && notifications.hasPermission(),
            inBackground = !appInForeground,
            nowMs = SystemClock.elapsedRealtime(),
        )
        scheduleBackgroundHoldEnd()

        val releasedHosts = HashSet<String>()
        for (h in allHosts) {
            val hostEligible = isHostEligibleForLiveBackground(h)
            val hostKeepAlive = KeepAlivePolicy.shouldKeepHostConnectedInBackground(
                featureEnabled = keepAliveEnabled,
                hostRunningSessions = keepAliveRunningCountByHost[h.id] ?: 0,
                hostWaitingRequests = keepAliveWaitingCountByHost[h.id] ?: 0,
                hostEligible = hostEligible,
                manuallyStopped = manuallyStopped,
                holdsForBackgroundTasks = h.id in backgroundHoldHosts,
                hostActiveBotWork = keepAliveBotWorkByHost[h.id]?.total ?: 0,
            )
            if (!hostKeepAlive && !appInForeground) releasedHosts += h.id
            h.setBackgroundKeepAlive(hostKeepAlive)
            if (hostKeepAlive && !h.isOnline) {
                h.state.value.disconnectedAtMs?.let { offlineGraceTimestamps.add(it) }
            }
        }
        val nextGraceDelayMs = KeepAlivePolicy.nextOfflineGraceExpiryDelayMs(
            featureEnabled = keepAliveEnabled,
            manuallyStopped = manuallyStopped,
            inBackground = !appInForeground,
            offlineDisconnectedAtMs = offlineGraceTimestamps,
            nowMs = nowMs,
        )
        keepAliveGraceTimerJob?.cancel()
        keepAliveGraceTimerJob = if (nextGraceDelayMs != null) {
            scope.launch {
                delay(nextGraceDelayMs)
                keepAliveGraceTimerJob = null
                syncWidgetsAndLiveNotifications(allowKeepAliveStart = false)
            }
        } else {
            null
        }

        if (notifications.supportsPromotedLiveUpdates()) {
            notifications.cancelLegacyLiveWaiting()
            val reduced = if (liveFeatureEnabled) {
                liveUpdateReducer.reduce(
                    sessions = snapshots,
                    digests = liveDigestsByKey,
                    appInForeground = appInForeground,
                    showLockScreenDetails = notifications.showLockScreenDetails,
                    nowMs = nowMs,
                    requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                    appLockEnabled = lock.lockApp.value,
                    releasedHosts = releasedHosts,
                )
            } else {
                liveUpdateReducer.reset()
                clearAllLiveDigests()
                LiveUpdateState.Idle
            }
            liveUpdates.render(
                state = reduced,
                enabled = notifications.enabled && notifications.liveUpdatesEnabled,
                hasPermission = notifications.hasPermission(),
                appIcon = _state.value.appIcon,
                nowMs = nowMs,
            )
            if (liveFeatureEnabled && reduced.canFetchDigest && notifications.canPostPromotedNotifications()) {
                maybeFetchLeadDigest(reduced)
            }
        } else {
            val eligibleWaiting = liveEligibleWaitingSessions.filter { (h, s) ->
                val choices = h.cachedNotificationChoices
                choices.permission &&
                    s.id !in choices.muted &&
                    !s.missing &&
                    s.origin != SessionOrigin.SUBAGENT &&
                    !(appInForeground && h.isShowing(s.id))
            }
            val eligibleWaitingCount = eligibleWaiting.sumOf { it.second.permissionCount }
            val firstWaiting = eligibleWaiting.firstOrNull()
            // The loaded request decides over what a notice left behind.
            firstWaiting?.let { (h, s) -> keepWidgetRequest(h, s) }
            notifications.updateLiveWaiting(
                waitingCount = eligibleWaitingCount,
                latestHostId = firstWaiting?.first?.id,
                latestHostName = firstWaiting?.first?.state?.value?.name,
                latestSessionId = firstWaiting?.second?.id,
                latestSessionTitle = firstWaiting?.second?.title,
                latestSummary = firstWaiting?.second?.description,
                details = firstWaiting?.first?.cachedNotificationChoices?.details ?: true,
                requireBiometricForAllow = lock.requiresUnlockToAllowExternally,
                appLockEnabled = lock.lockApp.value,
            )
        }

        // Sync keep-alive AFTER LiveUpdatesController.render() so API 36+ backgrounding can attach
        // startForeground() directly to the promoted Live Update notification without duplicates.
        YuyuKeepAliveService.sync(
            context = context,
            notificationsEnabled = notifications.enabled,
            featureEnabled = keepAliveEnabled,
            hasNotificationPermission = notifications.hasPermission(),
            inBackground = !appInForeground,
            allowStart = allowKeepAliveStart,
            runningSessions = liveEligibleKeepAliveRunningSessions.size,
            holdsForBackgroundTasks = backgroundHoldHosts.isNotEmpty(),
            waitingRequests = liveEligibleTotalWaiting,
            manuallyStopped = manuallyStopped,
            activeBotWork = liveEligibleTotalBotWork,
        )

        val waitingTasks = allHosts.flatMap { h ->
            val hostState = h.state.value
            hostState.tasks
                .filter { it.needsYou && it.archivedAt == null }
                .map { h to it }
        }
        val runningTasks = allHosts.flatMap { h ->
            val hostState = h.state.value
            hostState.tasks
                .filter { it.running && !it.needsYou && it.archivedAt == null }
                .map { h to it }
        }
        val requireUnlockToAllow = lock.requiresUnlockToAllowExternally
        val showLockScreenDetails = notifications.showLockScreenDetails
        val sessionWidgetItems = (waitingSessions + runningSessions)
            .distinctBy { "${it.first.id}:${it.second.id}" }
            .map { (h, s) ->
                val planSummary = s.plan
                val shown = keepWidgetRequest(h, s)
                val isWaiting = s.permissionCount > 0
                val showsDetails = h.cachedNotificationChoices.details && showLockScreenDetails
                val redacted = isWaiting && !showsDetails
                val reqId = shown.requestId
                val allowOptId = if (redacted || requireUnlockToAllow) null else shown.allowOptionId
                val summaryText = if (redacted) "" else shown.summary
                val isDestructive = shown.isDestructive
                WidgetSessionItem(
                    title = if (redacted) YuyuStrings.t("Waiting for your answer") else s.title.orEmpty().ifBlank { YuyuStrings.t("Untitled session") },
                    hostName = if (redacted) "" else h.state.value.name,
                    waiting = isWaiting,
                    running = s.work == SessionWork.Running,
                    hostId = h.id,
                    sessionId = s.id,
                    isTask = false,
                    agentId = s.agentId,
                    planDone = planSummary?.done ?: 0,
                    planTotal = planSummary?.total ?: 0,
                    summary = summaryText,
                    requestId = reqId,
                    allowOptionId = allowOptId,
                    isDestructive = isDestructive,
                    requireBiometricForAllow = requireUnlockToAllow,
                    redacted = redacted,
                    appLockEnabled = lock.lockApp.value,
                )
            }
        val taskWidgetItems = (waitingTasks + runningTasks)
            .distinctBy { "${it.first.id}:${it.second.id}" }
            .map { (h, t) ->
                val redacted = t.needsYou && (!h.cachedNotificationChoices.details || !showLockScreenDetails)
                WidgetSessionItem(
                    title = if (redacted) YuyuStrings.t("Waiting for your answer") else t.title.ifBlank { t.workflowName.ifBlank { YuyuStrings.t("Task") } },
                    hostName = if (redacted) "" else h.state.value.name,
                    redacted = redacted,
                    waiting = t.needsYou,
                    running = t.running,
                    hostId = h.id,
                    sessionId = t.id,
                    isTask = true,
                    planDone = t.steps.count { it.state == com.anzhiyu.yuyucode.kit.model.StepState.DONE },
                    planTotal = t.steps.size,
                )
            }
        val topItems = (
            sessionWidgetItems.filter { it.waiting } +
                taskWidgetItems.filter { it.waiting } +
                sessionWidgetItems.filterNot { it.waiting } +
                taskWidgetItems.filterNot { it.waiting }
            ).take(3)

        val unavailableAccounts = if (!subscriptionPlansEnabled) emptySet() else allHosts
            .flatMap { it.state.value.agents }
            .filter { it.isListed && it.planUnavailable }
            .mapNotNull { it.accountKey }.toSet()
        val planHostInputs = allHosts.map { h ->
            buildWidgetPlanHostInput(
                hostId = h.id,
                agents = h.state.value.agents,
                authoritative = h.hasAuthoritativeAgents || h.isDeviceForgotten,
                nowMs = nowMs,
                formatResetCountdown = ::formatResetCountdown,
                unavailableAccounts = unavailableAccounts,
            )
        }
        val planDisplayMode = _state.value.planLimitDisplayMode.rawValue
        val hasPairedHosts = allHosts.isNotEmpty()
        val startOfTodayMs = java.util.Calendar.getInstance().apply {
            set(java.util.Calendar.HOUR_OF_DAY, 0)
            set(java.util.Calendar.MINUTE, 0)
            set(java.util.Calendar.SECOND, 0)
            set(java.util.Calendar.MILLISECOND, 0)
        }.timeInMillis
        val finishedToday = allHosts.sumOf { h ->
            val hs = h.state.value
            hs.sessions.count { s ->
                s.prepared == null &&
                    !hs.isSessionArchived(s.id) &&
                    s.work == SessionWork.Ended &&
                    s.permissionCount == 0 &&
                    s.updatedAt.toLong() >= startOfTodayMs
            }
        }
        val combinedWaitingCount = totalWaiting + waitingTasks.size
        enqueueWidgetSync(
            PendingWidgetSync(
                sessionsSnapshot = WidgetSessionsSnapshot(
                    waitingCount = combinedWaitingCount,
                    runningCount = runningSessions.size + runningTasks.size,
                    topSessions = topItems,
                    hasPairedHosts = hasPairedHosts,
                    finishedToday = finishedToday,
                ),
                visibleHostsInitialized = visibleHostsInitialized,
                planHosts = planHostInputs,
                planDisplayMode = planDisplayMode,
                forcePlanWidgetRefresh = forcePlanWidgetRefresh,
            ),
        )
    }

    /** Serializes widget snapshot writes on IO with latest-wins conflation so rapid syncs cannot reorder. */
    private fun enqueueWidgetSync(pending: PendingWidgetSync) {
        synchronized(widgetSyncLock) {
            val previous = pendingWidgetSync
            val inputs = if (subscriptionPlansEnabled && previous != null) {
                val byHost = previous.planHosts.associateBy { it.hostId }
                pending.planHosts.map { it.carryInvalidations(byHost[it.hostId]) }
            } else pending.planHosts
            pendingWidgetSync = pending.copy(
                forcePlanWidgetRefresh = pending.forcePlanWidgetRefresh || previous?.forcePlanWidgetRefresh == true,
                planHosts = inputs,
            )
            if (widgetSyncJob?.isActive == true) return
            widgetSyncJob = scope.launch(Dispatchers.IO) {
                try {
                    while (true) {
                        val next = synchronized(widgetSyncLock) {
                            val current = pendingWidgetSync
                            pendingWidgetSync = null
                            if (current == null) {
                                widgetSyncJob = null
                            }
                            current
                        } ?: break
                        WidgetSnapshotStore.syncSnapshots(
                            context = context,
                            sessions = next.sessionsSnapshot,
                            visibleHostsInitialized = next.visibleHostsInitialized,
                            planHosts = next.planHosts,
                            planDisplayMode = next.planDisplayMode,
                            forcePlanWidgetRefresh = next.forcePlanWidgetRefresh,
                        )
                    }
                } finally {
                    synchronized(widgetSyncLock) {
                        if (widgetSyncJob === coroutineContext[Job]) {
                            widgetSyncJob = null
                        }
                    }
                }
            }
        }
    }

    /**
     * Event-driven, on-demand digest fetcher for the single current lead session.
     * Runs only when promoted notifications are allowed, details are unredacted, and the host is
     * online: fetches `sessions.outline` at most once per turn start, and `sessions.outputs` only
     * when the plan signature changes or on terminal DONE/ERROR transitions.
     */
    private fun maybeFetchLeadDigest(state: LiveUpdateState) {
        val leadKey = state.leadKey ?: return
        val hostId = state.leadHostId ?: return
        val sessionId = state.leadSessionId ?: return
        val host = hostModels[hostId] ?: return
        if (!host.isOnline) return

        val turnKey = state.digestTurnKey
        if (turnKey != null && liveOutlineFetchedTurnByKey[leadKey] != turnKey) {
            val inflightId = "outline:$turnKey"
            if (liveDigestInFlightKeys.add(inflightId)) {
                liveOutlineFetchedTurnByKey[leadKey] = turnKey
                scope.launch {
                    try {
                        val entries = runCatching { host.client.outline(sessionId) }.getOrNull()
                        if (entries != null && hostModels[hostId] === host) {
                            val latestPrompt = entries.lastOrNull { it.text.isNotBlank() }?.text
                            val cleaned = LiveUpdateMarkdown.summarize(latestPrompt, 140).takeIf { it.isNotBlank() }
                            val prev = liveDigestsByKey[leadKey] ?: LiveSessionDigest()
                            liveDigestsByKey[leadKey] = prev.copy(
                                userPrompt = cleaned,
                                promptTurnKey = turnKey,
                            )
                            syncWidgetsAndLiveNotifications()
                        }
                    } finally {
                        liveDigestInFlightKeys.remove(inflightId)
                    }
                }
            }
        }

        val planSigKey = state.digestPlanSignature
        if (planSigKey != null && liveOutputsFetchedPlanByKey[leadKey] != planSigKey) {
            val inflightId = "outputs_plan:$planSigKey"
            if (liveDigestInFlightKeys.add(inflightId)) {
                liveOutputsFetchedPlanByKey[leadKey] = planSigKey
                val expectedPlanSig = LiveUpdateReducer.planSignature(state.leadPlan)
                scope.launch {
                    try {
                        val outputs = runCatching { host.client.sessionOutputs(sessionId) }.getOrNull()
                        if (outputs != null && hostModels[hostId] === host) {
                            host.recordSessionOutputs(sessionId, outputs)
                            val prev = liveDigestsByKey[leadKey] ?: LiveSessionDigest()
                            liveDigestsByKey[leadKey] = prev.copy(
                                planItems = outputs.plan.orEmpty(),
                                planSignature = expectedPlanSig,
                            )
                            syncWidgetsAndLiveNotifications()
                        }
                    } finally {
                        liveDigestInFlightKeys.remove(inflightId)
                    }
                }
            }
        }

        val terminalKey = state.digestTerminalKey
        if (terminalKey != null && liveOutputsFetchedTerminalByKey[leadKey] != terminalKey) {
            val inflightId = "outputs_terminal:$terminalKey"
            if (liveDigestInFlightKeys.add(inflightId)) {
                liveOutputsFetchedTerminalByKey[leadKey] = terminalKey
                scope.launch {
                    try {
                        val outputs = runCatching { host.client.sessionOutputs(sessionId) }.getOrNull()
                        if (outputs != null && hostModels[hostId] === host) {
                            host.recordSessionOutputs(sessionId, outputs)
                            val summary = LiveUpdateMarkdown.summarize(outputs.reply, 200).takeIf { it.isNotBlank() }
                            val prev = liveDigestsByKey[leadKey] ?: LiveSessionDigest()
                            liveDigestsByKey[leadKey] = prev.copy(
                                replySummary = summary,
                                replyTurnKey = terminalKey,
                                planItems = outputs.plan ?: prev.planItems,
                            )
                            syncWidgetsAndLiveNotifications()
                        }
                    } finally {
                        liveDigestInFlightKeys.remove(inflightId)
                    }
                }
            }
        }
    }

    private fun pruneLiveDigests(presentKeys: Set<String>) {
        liveDigestsByKey.keys.retainAll(presentKeys)
        liveOutlineFetchedTurnByKey.keys.retainAll(presentKeys)
        liveOutputsFetchedPlanByKey.keys.retainAll(presentKeys)
        liveOutputsFetchedTerminalByKey.keys.retainAll(presentKeys)
    }

    /** 用户在本机主动删除会话或任务时静默遗忘对应流体云跟踪态，避免误弹完成态卡片。 */
    internal fun onLiveSessionForgotten(hostId: String, sessionId: String) {
        val key = "$hostId:$sessionId"
        liveUpdateReducer.forgetSession(key)
        liveDigestsByKey.remove(key)
        liveOutlineFetchedTurnByKey.remove(key)
        liveOutputsFetchedPlanByKey.remove(key)
        liveOutputsFetchedTerminalByKey.remove(key)
        livePendingApprovalsByKey.remove(key)
    }

    /**
     * 活跃态流体云心跳续约核验：对当前在线且仍持有运行/待审批会话的主机触发增量列表刷新以确认真实存活；
     * 若全部主机均离线或刷新后已无活跃任务，则立即同步评估退场。
     */
    private fun refreshActiveHostsForLiveUpdates() {
        val activeOnlineHosts = hostModels.values.filter { host ->
            host.isOnline && host.state.value.sessions.any {
                it.status.isRunning || it.permissionCount > 0 || it.waitsForTasks
            }
        }
        activeOnlineHosts.forEach { it.scheduleRefresh() }
        // 无论异步刷新是否成功返回，立即同步重算并衔接下一阶段过期检查，防止刷新失败导致定时器悬空
        syncWidgetsAndLiveNotifications()
    }

    private fun clearLiveUpdateStateForHost(hostId: String) {
        val prefix = "$hostId:"
        liveUpdateReducer.removeHost(hostId)
        liveDigestsByKey.keys.removeAll { it.startsWith(prefix) }
        liveOutlineFetchedTurnByKey.keys.removeAll { it.startsWith(prefix) }
        liveOutputsFetchedPlanByKey.keys.removeAll { it.startsWith(prefix) }
        liveOutputsFetchedTerminalByKey.keys.removeAll { it.startsWith(prefix) }
        liveDigestInFlightKeys.removeAll { it.contains(prefix) }
        livePendingApprovalsByKey.keys.removeAll { it.startsWith(prefix) }
    }

    private fun clearAllLiveDigests() {
        liveDigestsByKey.clear()
        liveOutlineFetchedTurnByKey.clear()
        liveOutputsFetchedPlanByKey.clear()
        liveOutputsFetchedTerminalByKey.clear()
        liveDigestInFlightKeys.clear()
        livePendingApprovalsByKey.clear()
    }

    private fun formatResetCountdown(resetsAtMs: Double): String {
        val remainSec = ((resetsAtMs - System.currentTimeMillis()) / 1000.0).toLong()
        if (remainSec <= 0L) return ""
        val hours = remainSec / 3600L
        val mins = (remainSec % 3600L) / 60L
        val isZh = YuyuStrings.isChinese()
        return when {
            hours >= 24L -> {
                val days = hours / 24L
                val remHours = hours % 24L
                if (isZh) {
                    if (remHours > 0L) "${days} 天 ${remHours} 小时" else "${days} 天"
                } else {
                    "${days}d ${remHours}h"
                }
            }
            hours > 0L -> if (isZh) {
                if (mins > 0L) "${hours} 小时 ${mins} 分钟" else "${hours} 小时"
            } else {
                "${hours}h ${mins}m"
            }
            else -> {
                val m = mins.coerceAtLeast(1L)
                if (isZh) "${m} 分钟" else "${m}m"
            }
        }
    }

    /** Clears a local cache bucket on Dispatchers.IO without touching remote sessions or active files. */
    suspend fun clearCache(kind: String): LocalCacheClearResult {
        val owner = activeScope
        val result = withContext(Dispatchers.IO) {
            val protectedPaths = when (kind) {
                CACHE_BUCKET_DOWNLOADS, CACHE_BUCKET_TEMP, "all" -> collectDraftProtectedCachePaths(owner)
                    ?: return@withContext LocalCacheClearResult(keptInUseFiles = true)
                else -> emptySet()
            }
            clearLocalCaches(
                kind = kind,
                cacheDir = owner.layout.cacheRoot,
                deviceCache = owner.deviceCache,
                fileEditorDrafts = owner.fileEditorDrafts,
                onClearSiteIcons = {
                    owner.pictures.clearAllAndWait()
                    File(owner.layout.cacheRoot, BotAvatarRegistry.CACHE_DIR).deleteRecursively()
                },
                protectedPaths = protectedPaths,
            )
        }
        if (owner === activeScope) {
            if (kind == CACHE_BUCKET_SESSIONS || kind == "all") {
                owner.resetUsage()
                updateReadAheadEligibility()
            }
            if (kind == CACHE_BUCKET_FAVICONS || kind == "all") {
                sessionBlobCache.clear()
                BotAvatarRegistry.clear()
                SiteIconRegistry.clear()
            }
            showToast(clearCacheToastMessage(result))
        }
        return result
    }

    /** Measures one cache bucket under `cacheDir` (call off the main thread). */
    fun cacheSizeBytes(kind: String): Long = cacheSizeBytes(activeScope, kind)

    private fun cacheSizeBytes(owner: InstanceScope, kind: String): Long {
        val layout = owner.layout
        return when (kind) {
            CACHE_BUCKET_SESSIONS -> safeDirectoryBytes(layout.deviceCacheDir)
            CACHE_BUCKET_FAVICONS -> measureLocalCacheBucketBytes(kind, layout.cacheRoot) +
                safeDirectoryBytes(layout.picturesDir) +
                safeDirectoryBytes(File(layout.cacheRoot, BotAvatarRegistry.CACHE_DIR))
            else -> measureLocalCacheBucketBytes(kind, layout.cacheRoot)
        }
    }

    suspend fun measureStorageBuckets(): Map<String, Long> {
        val owner = activeScope
        return withContext(Dispatchers.IO) {
            measureAllLocalStorageBytes(owner.layout.cacheRoot).toMutableMap().apply {
                this[CACHE_BUCKET_SESSIONS] = safeDirectoryBytes(owner.layout.deviceCacheDir)
                this[CACHE_BUCKET_FAVICONS] = cacheSizeBytes(owner, CACHE_BUCKET_FAVICONS)
            }
        }
    }

    suspend fun totalStorageBytes(): Long = measureStorageBuckets().values.sum()

    internal val openShareCopies = OpenShareCopies()

    private fun collectDraftProtectedCachePaths(owner: InstanceScope) = openShareCopies.protectedPaths(
        owner.newSessionDrafts.store, owner.drafts, owner.pendingBotShares.items, pendingRoute,
    )

    internal fun protectedShareCopyPaths(): Set<String>? {
        val owner = activeScope
        val held = collectDraftProtectedCachePaths(owner) ?: return null
        val saved = owner.pendingBotShares.savedCopyPaths() ?: return null
        return (held + saved).takeIf { owner === activeScope }
    }

    internal fun discardUnusedShareCopies(files: List<SharedFile>) {
        if (files.isEmpty()) return
        val owner = activeScope
        scope.launch(Dispatchers.IO) {
            val kept = collectDraftProtectedCachePaths(owner) ?: return@launch
            val canonical = runCatching { kept.mapTo(HashSet()) { File(it).canonicalPath } }.getOrNull() ?: return@launch
            files.forEach { file ->
                runCatching { if (File(file.path).canonicalPath !in canonical) file.discard(context) }
            }
        }
    }

    companion object {
        const val DEMO_HOST_ID = "demo-local-host"
        private const val ONBOARDING_STEPS = "onboardingSteps"
        private const val KEY_CHOSEN_DEVICE_NAME_RESET = "chosenDeviceNameExplicitlyReset"
        private const val KEY_COMPUTER_FILTER = "computerFilter"
        private const val KEY_HOME_BOT_ORDER = "homeBotOrder"
        private const val KEY_HOME_BOT_ORDER_UNSENT = "homeBotOrderUnsent"
        private const val KEY_BOT_CHAT_ORDERS = "botChatOrders"
        private const val KEY_BOT_CHAT_ORDERS_ACCOUNT = "botChatOrdersAccount"
        private const val KEY_HOME_FOLDS = "homeFolds"
        private const val KEY_PINNED_BOTS = "pinnedBots"
        private const val KEY_NEW_SESSION_WORKSPACES = "newSessionWorkspaces"
        private const val KEY_BOT_SORT_MODE = "botSortMode"
        private const val KEY_SHOW_TAB_BAR_LABELS = "showTabBarLabelsV2"
        private const val KEY_TASK_DEFAULT_VIEW_MODE = "taskDefaultViewMode"
        private const val KEY_TASK_VIEW_MODES = "taskViewModes"
        private const val KEY_VOICE_VOLCENGINE = "voiceInputVolcengine"
        private const val TEAMS_PAUSE_MS = 60_000L
        private const val KEY_DISMISSED_STOPPED_WORKFLOWS = "dismissedStoppedWorkflows"
        private const val OFFLINE_AUTO_HEAL_COOLDOWN_MS = 60_000L
        private const val OFFLINE_AUTO_HEAL_RETRY_COOLDOWN_MS = 15_000L
    }
}

/** Removes all per-host offline caches and persisted drafts when a computer is removed. */
internal fun purgeHostLocalDraftsAndCache(
    hostId: String,
    knownHostStore: KnownHostStore,
    deviceCache: DeviceCache,
    drafts: DraftStore,
    newSessionDraftStore: NewSessionDraftStore,
    fileEditorDrafts: FileEditorDraftStore,
) {
    knownHostStore.remove(hostId)
    deviceCache.remove(hostId)
    drafts.remove(hostId)
    newSessionDraftStore.removeHost(hostId)
    fileEditorDrafts.removeHost(hostId)
}

private fun AppSection.toExternalTab(): ExternalNavTab = when (this) {
    AppSection.Sessions -> ExternalNavTab.SESSIONS
    AppSection.Artifacts -> ExternalNavTab.ARTIFACTS
    AppSection.Routines -> ExternalNavTab.ROUTINES
    AppSection.Overview -> ExternalNavTab.OVERVIEW
    AppSection.Library -> ExternalNavTab.LIBRARY
    AppSection.Computers -> ExternalNavTab.COMPUTERS
    AppSection.Usage -> ExternalNavTab.USAGE
}

private fun ExternalNavTab.toAppSection(): AppSection = when (this) {
    ExternalNavTab.SESSIONS -> AppSection.Sessions
    ExternalNavTab.ARTIFACTS -> AppSection.Artifacts
    ExternalNavTab.ROUTINES -> AppSection.Routines
    ExternalNavTab.OVERVIEW -> AppSection.Overview
    ExternalNavTab.LIBRARY -> AppSection.Library
    ExternalNavTab.COMPUTERS -> AppSection.Computers
    ExternalNavTab.USAGE -> AppSection.Usage
}

/** Resolved navigation target for a tapped delivery completion notification. */
internal sealed class BotDeliveryDeepLinkTarget {
    data class OpenArtifact(
        val viewerHostId: String,
        val artifactId: String,
        val proxySourceHostId: String? = null,
        val sourceBotId: String? = null,
    ) : BotDeliveryDeepLinkTarget()

    data class OpenBotChat(
        val hostId: String,
        val botId: String,
        val chatId: String,
        val focusRequestId: String? = null,
    ) : BotDeliveryDeepLinkTarget()

    data class OpenSessionFallback(
        val hostId: String,
        val sessionId: String,
    ) : BotDeliveryDeepLinkTarget()

    data object None : BotDeliveryDeepLinkTarget()
}

/**
 * Pure deep-link resolver for delivery completion notifications:
 * - Quick-action "View deliverable" opens the primary artifact directly (preferring a paired
 *   online computer, otherwise proxying via the Home Host with `sourceHostId`).
 * - Tapping the notification opens the Bot's conversation scrolled to [requestId].
 * - Missing Bot metadata falls back to [OpenSessionFallback].
 */
internal fun resolveBotDeliveryDeepLinkTarget(
    hostId: String,
    botId: String?,
    sessionId: String?,
    requestId: String?,
    artifactId: String?,
    deliverableHostId: String?,
    openArtifactDirectly: Boolean,
    hostStatesById: Map<String, HostUiState>,
    onlineHostIds: Set<String>,
): BotDeliveryDeepLinkTarget {
    val cleanHostId = hostId.trim()
    if (cleanHostId.isEmpty()) return BotDeliveryDeepLinkTarget.None

    val hostState = hostStatesById[cleanHostId]
    val resolvedBot = botId?.takeIf { it.isNotBlank() }?.let { id -> hostState?.bot(id) }
        ?: sessionId?.takeIf { it.isNotBlank() }?.let { sid ->
            hostState?.bots?.firstOrNull { bot ->
                bot.chatForSessionId(sid) != null || bot.mainSessionId == sid
            }
        }
    val resolvedBotId = resolvedBot?.id ?: botId?.takeIf { it.isNotBlank() && hostState?.isBotConfirmedMissing(it) != true }

    if (openArtifactDirectly && !artifactId.isNullOrBlank()) {
        val inferredHostId = deliverableHostId?.trim()?.takeIf { it.isNotEmpty() }
            ?: run {
                val matchingReq = requestId?.takeIf { it.isNotBlank() }?.let { rid ->
                    hostState?.botRequests?.firstOrNull { it.id == rid || it.source?.handoffId == rid }
                }
                val fromReq = matchingReq?.let { req ->
                    req.deliverables.orEmpty()
                        .filterIsInstance<com.anzhiyu.yuyucode.kit.model.BotDeliverable.Artifact>()
                        .firstOrNull { it.artifactId == artifactId }
                        ?.hostId?.trim()?.takeIf { it.isNotEmpty() }
                        ?: req.targetHostId?.trim()?.takeIf { it.isNotEmpty() }
                }
                val fromAnyReq = fromReq ?: hostState?.botRequests.orEmpty().firstNotNullOfOrNull { req ->
                    val art = req.deliverables.orEmpty()
                        .filterIsInstance<com.anzhiyu.yuyucode.kit.model.BotDeliverable.Artifact>()
                        .firstOrNull { it.artifactId == artifactId }
                        ?: return@firstNotNullOfOrNull null
                    art.hostId?.trim()?.takeIf { it.isNotEmpty() }
                        ?: req.targetHostId?.trim()?.takeIf { it.isNotEmpty() }
                }
                val handoffsToSearch = resolvedBot?.handoffs
                    ?: hostState?.bots.orEmpty().flatMap { it.handoffs.orEmpty() }
                fromAnyReq ?: handoffsToSearch.firstNotNullOfOrNull { ho ->
                    val art = ho.deliverables.orEmpty()
                        .filterIsInstance<com.anzhiyu.yuyucode.kit.model.BotDeliverable.Artifact>()
                        .firstOrNull { it.artifactId == artifactId }
                        ?: return@firstNotNullOfOrNull null
                    art.hostId?.trim()?.takeIf { it.isNotEmpty() }
                        ?: ho.targetHostId?.trim()?.takeIf { it.isNotEmpty() }
                }
            }
        val remoteHost = inferredHostId?.takeIf { it != cleanHostId }
        return if (remoteHost != null && remoteHost in onlineHostIds) {
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = remoteHost,
                artifactId = artifactId,
                proxySourceHostId = null,
                sourceBotId = resolvedBotId,
            )
        } else {
            BotDeliveryDeepLinkTarget.OpenArtifact(
                viewerHostId = cleanHostId,
                artifactId = artifactId,
                proxySourceHostId = remoteHost,
                sourceBotId = resolvedBotId,
            )
        }
    }

    if (resolvedBotId != null) {
        val chatId = sessionId?.let { sid -> resolvedBot?.chatForSessionId(sid)?.id }
            ?: resolvedBot?.defaultChat?.id
            ?: "main"
        return BotDeliveryDeepLinkTarget.OpenBotChat(
            hostId = cleanHostId,
            botId = resolvedBotId,
            chatId = chatId,
            focusRequestId = requestId?.takeIf { it.isNotBlank() },
        )
    }

    val cleanSessionId = sessionId?.trim()?.takeIf { it.isNotEmpty() }
    return if (cleanSessionId != null) {
        BotDeliveryDeepLinkTarget.OpenSessionFallback(cleanHostId, cleanSessionId)
    } else {
        BotDeliveryDeepLinkTarget.None
    }
}

internal fun resolveExternalSessionContext(
    hostId: String,
    sessionId: String,
    hostStatesById: Map<String, HostUiState>,
    routinesByHost: Map<String, List<com.anzhiyu.yuyucode.kit.model.Routine>> = emptyMap(),
    view: SessionView? = null,
    routineIdHint: String? = null,
): ExternalSessionContext? {
    val hostState = hostStatesById[hostId]
    val summary = hostState?.sessions?.firstOrNull { it.id == sessionId }
    val routineMatch = routinesByHost[hostId].orEmpty().firstOrNull { r ->
        r.activeRun?.sessionId == sessionId || r.lastRun?.sessionId == sessionId
    }
    val matchedBotBySession = hostState?.bots?.firstOrNull { bot ->
        bot.chatForSessionId(sessionId) != null || bot.mainSessionId == sessionId
    }
    if (
        summary == null &&
        view == null &&
        routineMatch == null &&
        routineIdHint == null &&
        matchedBotBySession == null
    ) {
        return null
    }

    val origin = summary?.origin ?: view?.origin ?: when {
        routineMatch != null || routineIdHint != null -> SessionOrigin.ROUTINE
        matchedBotBySession != null -> SessionOrigin.BOT_MAIN
        else -> SessionOrigin.USER
    }
    val projectPath = summary?.projectPath ?: view?.projectPath ?: routineMatch?.projectPath.orEmpty()
    val scratch = summary?.scratch ?: (
        projectPath.isEmpty() &&
            origin != SessionOrigin.ROUTINE &&
            origin != SessionOrigin.BOT_WORK &&
            origin != SessionOrigin.BOT_MAIN
        )
    val parentId = summary?.parentId ?: view?.parentId
    val taskId = summary?.task?.taskId
    val botRef = summary?.bot ?: view?.bot
    val requestedBotHomeId = resolveBotHomeHostId(hostId, botRef, hostStatesById)
    val requestedBotId = botRef?.botId
    val (resolvedBotHomeId, resolvedBot) = when {
        !requestedBotId.isNullOrEmpty() -> {
            val onHome = hostStatesById[requestedBotHomeId]
                ?.takeIf { it.isPairedBotHomeHost }
                ?.bot(requestedBotId)
            requestedBotHomeId to onHome
        }
        origin == SessionOrigin.BOT_MAIN && matchedBotBySession != null -> hostId to matchedBotBySession
        else -> requestedBotHomeId to null
    }
    val botId = requestedBotId ?: resolvedBot?.id
    val botKnown = resolvedBot != null
    val botChatId = if (origin == SessionOrigin.BOT_MAIN && resolvedBot != null) {
        resolvedBot.chatForSessionId(sessionId)?.id
            ?: if (resolvedBot.mainSessionId == sessionId) {
                resolvedBot.defaultChat?.id ?: "main"
            } else {
                null
            }
    } else {
        null
    }
    val projectKnown = !scratch && projectPath.isNotEmpty() &&
        hostState?.projects?.any { it.path == projectPath && it.archivedAt == null } == true

    return ExternalSessionContext(
        hostId = hostId,
        sessionId = sessionId,
        origin = origin,
        projectPath = projectPath,
        scratch = scratch,
        parentId = parentId,
        taskId = taskId,
        botId = botId,
        botHomeHostId = resolvedBotHomeId,
        botChatId = botChatId,
        routineId = routineIdHint ?: routineMatch?.id,
        projectKnown = projectKnown,
        botKnown = botKnown,
    )
}

internal fun buildBotHomeHostSnapshots(
    hostStatesById: Map<String, HostUiState>,
): List<BotHomeHostSnapshot> = hostStatesById.mapNotNull { (id, st) ->
    if (!st.isPairedBotHomeHost) return@mapNotNull null
    BotHomeHostSnapshot(
        hostId = id,
        pairedDeviceHostIds = st.pairedDeviceHostIds,
        botIds = st.bots.mapTo(HashSet()) { it.id },
        botRequestIds = st.botRequests.mapTo(HashSet()) { it.id },
        workBotRefs = st.sessions.mapNotNull { s -> s.bot?.takeIf { s.isBotWork } },
    )
}

internal fun resolveBotHomeHostId(
    sessionHostId: String,
    botRef: BotSessionRef?,
    hostStatesById: Map<String, HostUiState>,
    snapshots: List<BotHomeHostSnapshot>? = null,
): String = resolveBotHomeHost(
    sessionHostId = sessionHostId,
    bot = botRef,
) {
    snapshots ?: buildBotHomeHostSnapshots(hostStatesById)
}

internal fun AppRoute.toExternalRoute(
    hostStatesById: Map<String, HostUiState> = emptyMap(),
): ExternalNavRoute = when (this) {
    is AppRoute.Project -> ExternalNavRoute.Project(hostId, path)
    is AppRoute.NoProject -> ExternalNavRoute.NoProject(hostId)
    is AppRoute.Session -> ExternalNavRoute.Session(ref.hostId, ref.sessionId)
    is AppRoute.Task -> ExternalNavRoute.Task(ref.hostId, ref.taskId)
    is AppRoute.BotPage -> ExternalNavRoute.Bot(hostId, botId)
    is AppRoute.BotChat -> {
        val bot = hostStatesById[hostId]?.bot(botId)
        val backingSessionId = bot?.chat(chatId)?.sessionId
            ?: if (bot != null && (bot.chats.isNullOrEmpty() || bot.isDefaultChat(chatId))) {
                bot.mainSessionId
            } else {
                null
            }
        ExternalNavRoute.BotChat(
            hostId = hostId,
            botId = botId,
            chatId = chatId,
            sessionId = backingSessionId,
        )
    }
    is AppRoute.RoutineDetail -> ExternalNavRoute.Routine(hostId, routineId)
    is AppRoute.RoutineRun -> ExternalNavRoute.RoutineRun(runRef.hostId, runRef.sessionId)
    else -> ExternalNavRoute.Other
}

internal fun ExternalNavRoute.toAppRoute(
    routinesByHost: Map<String, List<com.anzhiyu.yuyucode.kit.model.Routine>> = emptyMap(),
    routineNameFallback: String? = null,
): AppRoute = when (this) {
    is ExternalNavRoute.Project -> AppRoute.Project(hostId, path)
    is ExternalNavRoute.NoProject -> AppRoute.NoProject(hostId)
    is ExternalNavRoute.Session -> AppRoute.Session(SessionRef(hostId, sessionId))
    is ExternalNavRoute.Task -> AppRoute.Task(TaskRef(hostId, taskId))
    is ExternalNavRoute.Bot -> AppRoute.BotPage(hostId, botId)
    is ExternalNavRoute.BotChat -> AppRoute.BotChat(hostId = hostId, botId = botId, chatId = chatId)
    is ExternalNavRoute.Routine -> AppRoute.RoutineDetail(hostId, routineId)
    is ExternalNavRoute.RoutineRun -> {
        val routines = routinesByHost[hostId].orEmpty()
        val matched = routines.firstOrNull {
            it.activeRun?.sessionId == sessionId || it.lastRun?.sessionId == sessionId
        }
        AppRoute.RoutineRun(
            RoutineRunRef(
                hostId = hostId,
                routineId = matched?.id.orEmpty(),
                sessionId = sessionId,
                routineName = matched?.name ?: routineNameFallback ?: YuyuStrings.t("Routine"),
                runTime = matched?.activeRun?.time ?: matched?.lastRun?.time,
            ),
        )
    }
    ExternalNavRoute.Other -> AppRoute.Overview
}

/** Returns the active in-app display Locale matching [YuyuStrings.isChinese]. */
fun YuyuStrings.activeLocale(): Locale =
    if (isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US

/** Returns whether a system locale configuration update changes the active UI language. */
internal fun shouldRefreshOnSystemLocaleChange(
    languagePreference: String,
    previousEffectiveKey: String,
    newSystemLocale: Locale,
): Boolean {
    if (languagePreference != "system") return false
    return resolveEffectiveLanguageKey("system", newSystemLocale) != previousEffectiveKey
}

/** 判断切换语言偏好后，界面实际生效的展示语言或区域标签是否发生变化。 */
internal fun effectiveLanguageChanged(
    previousLocale: String,
    nextLocale: String,
    systemLocale: Locale = Locale.getDefault(),
): Boolean = resolveEffectiveLanguageKey(previousLocale, systemLocale) !=
    resolveEffectiveLanguageKey(nextLocale, systemLocale)

/** 将语言偏好归一化为实际生效的展示语言键，避免中文系统下 system 与 zh-CN 互相误判为语言切换。 */
internal fun resolveEffectiveLanguageKey(
    localeCode: String,
    systemLocale: Locale,
): String = when (localeCode) {
    "en" -> "en"
    "zh-CN", "zh-Hans", "zh" -> "zh-Hans"
    "zh-TW", "zh-HK", "zh-MO", "zh-Hant" -> "zh-Hant"
    else -> {
        if (!systemLocale.language.startsWith("zh")) {
            "en"
        } else {
            val tag = systemLocale.toLanguageTag().lowercase(Locale.US)
            val isTraditional = tag.contains("hant") ||
                systemLocale.country.equals("TW", ignoreCase = true) ||
                systemLocale.country.equals("HK", ignoreCase = true) ||
                systemLocale.country.equals("MO", ignoreCase = true)
            if (isTraditional) "zh-Hant" else "zh-Hans"
        }
    }
}

/** 获取当前设备对外展示的有效名称：优先用户自定义名称，否则回退至设备型号或 `"Android"`。 */
internal fun effectiveDeviceName(
    chosen: String?,
    deviceModel: String? = Build.MODEL,
): String = chosen?.trim()?.takeIf { it.isNotEmpty() }
    ?: (deviceModel?.trim()?.takeIf { it.isNotEmpty() } ?: "Android")

/** Local client metadata for sign-in and updates to the current account device. */
internal fun buildAccountClientInfo(
    chosenDeviceName: String?,
    deviceId: String,
    deviceModel: String? = Build.MODEL,
    androidRelease: String? = Build.VERSION.RELEASE,
    supportedAbis: Array<String>? = Build.SUPPORTED_ABIS,
    versionName: String? = BuildConfig.VERSION_NAME,
): AccountClientInfo = AccountClientInfo(
    name = effectiveDeviceName(chosenDeviceName, deviceModel),
    deviceId = deviceId,
    os = androidRelease?.trim()?.takeIf { it.isNotEmpty() }?.let { "Android $it" } ?: "Android",
    arch = supportedAbis?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() } ?: "arm64-v8a",
    version = versionName?.trim()?.takeIf { it.isNotEmpty() },
)

/**
 * Builds the deduplicated official relay endpoints queried during same-account host discovery:
 * main relay first, then active local regions, then active verified regions from `knownRegions`
 * (requiring a valid SPKI pin for bare-IP origins).
 */
internal fun buildAccountDiscoveryEndpoints(
    snapshot: RelayRegionService.Snapshot,
    main: String = Relay.MAIN,
): List<RelayEndpoint> {
    val mainOrigin = Relay.origin(main) ?: main
    val endpointsByOrigin = LinkedHashMap<String, RelayEndpoint>()
    val mainRegion = snapshot.findRegionByOrigin(mainOrigin)
    endpointsByOrigin[mainOrigin] = RelayEndpoint(origin = mainOrigin, pin = mainRegion?.pin)
    for (region in snapshot.regions) {
        if (region.state != ListedRegion.State.ACTIVE || region.isSponsor) continue
        val origin = Relay.origin(region.origin) ?: region.origin
        val validPin = region.pin?.takeIf { RelayRegions.isPin(it) }
        if (Relay.isTrusted(origin, mainOrigin) || validPin != null) {
            endpointsByOrigin.putIfAbsent(origin, RelayEndpoint(origin = origin, pin = validPin))
        }
    }
    for (region in snapshot.knownRegions) {
        if (region.state != ListedRegion.State.ACTIVE || region.isSponsor) continue
        val origin = Relay.origin(region.origin) ?: region.origin
        val validPin = region.pin?.takeIf { RelayRegions.isPin(it) }
        if (Relay.isTrusted(origin, mainOrigin) || validPin != null) {
            endpointsByOrigin.putIfAbsent(origin, RelayEndpoint(origin = origin, pin = validPin))
        }
    }
    return endpointsByOrigin.values.toList()
}

private fun isProcessLifecycleForeground(): Boolean =
    runCatching {
        ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    }.getOrDefault(false)

/**
 * Tracks whether the app currently has a visible foreground Activity.
 *
 * Defaults to background for headless cold starts (notification-action broadcasts, push delivery,
 * or widget refreshes) where no Activity is started, while still recognizing early Activity launch
 * callbacks (`MainActivity.onCreate()` notification opens and `MainActivity.onStart()` before
 * `ProcessLifecycleOwner` catches up) and immediate foreground-exit hints (`onUserLeaveHint` /
 * `onStop`) ahead of `ProcessLifecycleOwner.onStop()`'s ~700ms debounce.
 */
internal class AppForegroundState(
    private val processLifecycleInForeground: () -> Boolean,
) {
    @Volatile
    private var hasForegroundActivity: Boolean = false

    @Volatile
    private var leavingForeground: Boolean = false

    fun isInForeground(): Boolean {
        if (leavingForeground) return false
        return hasForegroundActivity || processLifecycleInForeground()
    }

    val isInBackground: Boolean
        get() = !isInForeground()

    fun onOpeningFromNotification() {
        leavingForeground = false
        hasForegroundActivity = true
    }

    fun onActivityStarted() {
        leavingForeground = false
        hasForegroundActivity = true
    }

    fun onActivityResumed() {
        leavingForeground = false
        hasForegroundActivity = true
    }

    fun onEnterForeground() {
        leavingForeground = false
        hasForegroundActivity = true
    }

    fun onActivityLeavingForeground() {
        leavingForeground = true
        hasForegroundActivity = false
    }

    fun onEnterBackground() {
        leavingForeground = true
        hasForegroundActivity = false
    }
}

/**
 * Pure pruning helper invoked when a host finishes syncing its Bot list (never from Home
 * composition). Returns the exact same map instance when no stored Bot key was removed.
 */
internal fun pruneBotChatOrdersForHostMap(
    orders: Map<String, BotChatOrder>,
    hostId: String,
    validBotIds: Set<String>,
): Map<String, BotChatOrder> {
    val prefix = "$hostId/"
    val next = orders.filterKeys { key ->
        !key.startsWith(prefix) || key.removePrefix(prefix) in validBotIds
    }
    return if (next.size == orders.size) orders else next
}

/** Result of evaluating an account status update for per-device Bot chat order ownership. */
internal data class BotChatOrderAccountDecision(
    val clearOrders: Boolean,
    val nextOwnerAccountId: String?,
)

/**
 * Anonymous -> signed-in, cold-start unread login state, and sign-out/re-sign-in to the same
 * account do not count as an account switch and keep existing Bot chat orders. Only moving from
 * one signed-in account to a different signed-in account clears them.
 */
internal fun evaluateBotChatOrderAccountChange(
    ownerAccountId: String?,
    nextStatus: AccountStatus,
): BotChatOrderAccountDecision {
    val nextAccountId = (nextStatus as? AccountStatus.SignedIn)
        ?.account
        ?.profile
        ?.id
        ?.takeIf { it.isNotBlank() }
        ?: return BotChatOrderAccountDecision(clearOrders = false, nextOwnerAccountId = ownerAccountId)
    val switched = ownerAccountId != null && ownerAccountId != nextAccountId
    return BotChatOrderAccountDecision(
        clearOrders = switched,
        nextOwnerAccountId = nextAccountId,
    )
}

/**
 * Returns true when an account status transition should clear [BotAvatarRegistry] memory and disk
 * caches (sign-out or switching to another account, while preserving disk caches across cold
 * starts under the same account and across cancelled OAuth attempts).
 */
internal fun shouldClearBotAvatarsOnAccountChange(
    previousAccountId: String?,
    nextStatus: AccountStatus,
): Boolean {
    if (nextStatus is AccountStatus.SigningIn) return false
    val nextAccountId = (nextStatus as? AccountStatus.SignedIn)?.account?.profile?.id
    if (previousAccountId != nextAccountId) return true
    return nextStatus is AccountStatus.SignedOut && nextStatus.reason != null
}

/**
 * Whether a sign-in to a company server ran out by itself, or ended there to be safe after a connection that broke.
 * The user is asked to sign in again, so what the account left waiting stays, unlike when someone ends the sign-in.
 */
internal fun isCompanySignInExpired(instance: ServerInstance, status: AccountStatus): Boolean =
    instance.isSelfHosted && (status as? AccountStatus.SignedOut)?.reason in
        setOf(SignedOutReason.EXPIRED, SignedOutReason.INVALID, SignedOutReason.REUSED)

/** Snapshot of the currently showing tab, top route, and navigation generation. */
data class NavigationPlace(
    val section: AppSection,
    val topRoute: AppRoute?,
    val epoch: Long = 0L,
)

/**
 * Returns true only when an async action started from [origin] is still looking at that exact
 * place (same tab, same top route, no intervening navigation) and its originating page or sheet
 * is still active ([originStillShowing]).
 */
internal fun shouldApplyDeferredNavigation(
    origin: NavigationPlace,
    current: NavigationPlace,
    originStillShowing: Boolean = true,
): Boolean = originStillShowing && origin == current
