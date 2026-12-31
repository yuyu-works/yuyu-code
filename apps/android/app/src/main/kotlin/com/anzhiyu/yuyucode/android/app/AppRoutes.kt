package com.anzhiyu.yuyucode.android.app

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import com.anzhiyu.yuyucode.android.ui.bots.BotPanelSection
import com.anzhiyu.yuyucode.android.ui.bots.BotSettingsTab
import com.anzhiyu.yuyucode.android.ui.bots.NewBotPrefill
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.PermissionScope

/** Top-level navigation tabs matching iOS AppSection order. */
enum class AppSection {
    Sessions,
    Artifacts,
    Routines,
    Usage,
    Overview,
    Library,
    Computers,
}

internal val AppSection.dockSection: AppSection
    get() = when (this) {
        AppSection.Artifacts, AppSection.Routines -> AppSection.Library
        AppSection.Usage -> AppSection.Computers
        else -> this
    }

/** 会话引用。 */
@Serializable
data class SessionRef(
    val hostId: String,
    val sessionId: String,
)

/** Reference to a routine run's session carrying banner metadata (matches iOS `RoutineRunRef`). */
@Serializable
data class RoutineRunRef(
    val hostId: String,
    val routineId: String,
    val sessionId: String,
    val routineName: String,
    val runTime: Double? = null,
    val level: PermissionScope.Level = PermissionScope.Level.READ,
)

/** Workflow 需求任务引用。 */
@Serializable
data class TaskRef(
    val hostId: String,
    val taskId: String,
)

/** Kept only between the share activity and the composer, outside intents and saved routes. */
class ShareLogin(val accountId: String?)

/** 新建会话目标参数（支持从项目、分享面板或主按钮带入预填信息）。 */
@Serializable
data class NewSessionTarget(
    val hostId: String? = null,
    val projectPath: String? = null,
    val agentId: String? = null,
    val draft: String = "",
    /** The user wrote [draft], as with a share's note, so it is kept like what they type on the page. */
    val draftIsTyped: Boolean = false,
    val sharedFiles: List<SharedFile> = emptyList(),
    val noProject: Boolean = false,
    /** The documents a workflow made, when the session goes on with what came out of it. */
    val carried: List<NewSessionDraftDocument>? = null,
    @kotlinx.serialization.Transient val shareLogin: ShareLogin? = null,
)

/** A file shared from another app, copied into the app's cache while the grant to read it lasted. */
@Serializable
data class SharedFile(
    val path: String,
    val name: String,
    val mimeType: String? = null,
)

/** 主机页内管理子页面枚举。 */
enum class HostManagePage {
    Agents,
    Harnesses,
    RemoteAccess,
    HostFiles,
    CloudSync,
    Updates,
    Memory,
    Sharing,
    ComputerUse,
    ReportProblem,
}

/** You（头像设置页）下的各子页面枚举。 */
enum class YouSubPage {
    Account,
    Name,
    Connection,
    Input,
    VoiceInput,
    Notifications,
    Appearance,
    AppIcon,
    Security,
    Storage,
    Help,
    WhatsNew,
    About,
    Acknowledgements,
}

/** 会话项目面板类型（对齐桌面与 iOS 统一面板菜单）。 */
enum class SessionPanelKind {
    Files,
    Changes,
    Terminal,
    Browser,
    Devices,
    Computer,
    Board,
    SubSessions,
    Requests,
    Artifacts,
    Swarm,
}

/** Top-level Marketplace spaces (Discover and Installed). */
enum class MarketTabKind {
    Discover,
    Installed,
}

private const val LEGACY_ROUTE_PREFIX = "sh.kettu.android.app.AppRoute."

/** 全应用导航路由密封类型，1:1 覆盖 iOS AppRoute 全部页面。 */
// Serializable, as each tab's pages are saved for a recreated activity or a process death.
@Serializable
sealed interface AppRoute {
    @SerialName(LEGACY_ROUTE_PREFIX + "Session")
    @Serializable data class Session(val ref: SessionRef) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "SessionPanel")
    @Serializable data class SessionPanel(
        val ref: SessionRef,
        val kind: SessionPanelKind,
        /** The terminal to show first, when [kind] is [SessionPanelKind.Terminal]. */
        val terminalId: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ProjectPanel")
    @Serializable data class ProjectPanel(
        val hostId: String,
        val projectPath: String,
        val kind: SessionPanelKind,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "PluginPanel")
    @Serializable data class PluginPanel(
        val hostId: String,
        val pluginId: String,
        val viewId: String,
        val sessionId: String? = null,
        val projectPath: String = "",
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "FileViewer")
    @Serializable data class FileViewer(
        val hostId: String,
        val projectPath: String,
        val filePath: String,
        val line: Int? = null,
        val startInEditMode: Boolean = false,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "DiffViewer")
    @Serializable data class DiffViewer(
        val hostId: String,
        val projectPath: String,
        val filePath: String,
        val oldPath: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Task")
    @Serializable data class Task(val ref: TaskRef) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "TaskDocument")
    @Serializable data class TaskDocument(val ref: TaskRef, val roundId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Search")
    @Serializable data object Search : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Overview")
    @Serializable data object Overview : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "OverviewDetail")
    @Serializable data class OverviewDetail(
        val hostId: String,
        val parentId: String,
        val sessionId: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "NewSession")
    @Serializable data class NewSession(val target: NewSessionTarget = NewSessionTarget()) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "NewSubSession")
    @Serializable data class NewSubSession(val parent: SessionRef) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "PhoneReport")
    @Serializable data class PhoneReport(val includeCrash: Boolean = false) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Hosts")
    @Serializable data object Hosts : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "CompanyServer")
    @Serializable data object CompanyServer : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Servers")
    @Serializable data object Servers : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "AddServer")
    @Serializable data class AddServer(val initialOrigin: String? = null) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "VerifyServerCertificate")
    @Serializable data class VerifyServerCertificate(val instanceKey: String) : AppRoute

    /** The invitation that is looked at there is kept in memory only, see [OpenInvitation]. */
    @SerialName(LEGACY_ROUTE_PREFIX + "JoinTeam")
    @Serializable data object JoinTeam : AppRoute

    // The pages of a team on the server in use.
    @SerialName(LEGACY_ROUTE_PREFIX + "TeamProject")
    @Serializable data class TeamProject(val team: String, val project: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "TeamMembers")
    @Serializable data class TeamMembers(val team: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "TeamResources")
    @Serializable data class TeamResources(val team: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "TeamResource")
    @Serializable data class TeamResource(
        val team: String,
        val resource: String,
        val version: Long,
        val fromProject: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "TeamDevices")
    @Serializable data class TeamDevices(val team: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "AddComputer")
    @Serializable data object AddComputer : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Pairing")
    @Serializable data object Pairing : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Host")
    @Serializable data class Host(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostProjects")
    @Serializable data class HostProjects(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostSessions")
    @Serializable data class HostSessions(val hostId: String, val filter: String = "all") : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostSettings")
    @Serializable data class HostSettings(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ArchivedSessions")
    @Serializable data class ArchivedSessions(
        val hostId: String,
        val projectPath: String? = null,
        val noProject: Boolean = false,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostManage")
    @Serializable data class HostManage(
        val hostId: String,
        val page: HostManagePage,
        val recordedFrom: Double? = null,
        val recordedTo: Double? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "AgentDetail")
    @Serializable data class AgentDetail(val hostId: String, val agentId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HarnessDetail")
    @Serializable data class HarnessDetail(val hostId: String, val harnessId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HarnessLog")
    @Serializable data class HarnessLog(val hostId: String, val harnessId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ModelProviders")
    @Serializable data class ModelProviders(val hostId: String, val providerId: String? = null) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "SshServers")
    @Serializable data class SshServers(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostNotifications")
    @Serializable data class HostNotifications(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "HostLoad")
    @Serializable data class HostLoad(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "RemoteDesktop")
    @Serializable data class RemoteDesktop(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Project")
    @Serializable data class Project(val hostId: String, val path: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "NoProject")
    @Serializable data class NoProject(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ProjectWorktreeSettings")
    @Serializable data class ProjectWorktreeSettings(val hostId: String, val path: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ProjectWorktrees")
    @Serializable data class ProjectWorktrees(val hostId: String, val path: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Routines")
    @Serializable data class Routines(val hostId: String? = null) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "RoutineDetail")
    @Serializable data class RoutineDetail(val hostId: String, val routineId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "RoutineRun")
    @Serializable data class RoutineRun(val runRef: RoutineRunRef) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "NewRoutine")
    @Serializable data class NewRoutine(val hostId: String? = null) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Usage")
    @Serializable data class Usage(
        val hostId: String? = null,
        val agentId: String? = null,
        val planKey: String? = null,
        val subscriptionTag: String? = null,
        val quota: Boolean? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "PlanLimits")
    @Serializable data class PlanLimits(val hostId: String, val cardKey: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Marketplace")
    @Serializable data class Marketplace(
        val hostId: String,
        val tab: MarketTabKind = MarketTabKind.Discover,
        val initialFilter: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketItem")
    @Serializable data class MarketItem(
        val hostId: String,
        val itemKind: String,
        val itemId: String,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketYou")
    @Serializable data class MarketYou(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketListing")
    @Serializable data class MarketListing(val hostId: String, val listingId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketPublisher")
    @Serializable data class MarketPublisher(val hostId: String, val handle: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "PluginHome")
    @Serializable data class PluginHome(val hostId: String, val pluginId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "InstalledThemeDetail")
    @Serializable data class InstalledThemeDetail(val hostId: String? = null, val themeId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "McpServerDetail")
    @Serializable data class McpServerDetail(val hostId: String, val serverId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketSkillDetail")
    @Serializable data class MarketSkillDetail(val hostId: String, val skillId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "MarketBuiltin")
    @Serializable data class MarketBuiltin(val hostId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "WorkflowDetail")
    @Serializable data class WorkflowDetail(val hostId: String, val workflowId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Artifact")
    @Serializable data class Artifact(
        val hostId: String,
        val artifactId: String,
        val initialSheet: String? = null,
        val initialPlace: String? = null,
        val sourceHostId: String? = null,
        val sourceSessionId: String? = null,
        val sourceBotId: String? = null,
        val sourceTitle: String? = null,
        val sourceArtifactType: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "You")
    @Serializable data object You : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "YouPage")
    @Serializable data class YouPage(val page: YouSubPage) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "ThemeLibrary")
    @Serializable data object ThemeLibrary : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Language")
    @Serializable data object Language : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "Bots")
    @Serializable data object Bots : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotPage")
    @Serializable data class BotPage(val hostId: String, val botId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotChat")
    @Serializable data class BotChat(
        val hostId: String,
        val botId: String,
        val chatId: String = "main",
        val draftQuote: String? = null,
        val focusRequestId: String? = null,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotPanel")
    @Serializable data class BotPanel(
        val hostId: String,
        val botId: String,
        val section: BotPanelSection = BotPanelSection.Tasks,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotWorkRecord")
    @Serializable data class BotWorkRecord(val hostId: String, val botId: String, val projectId: String? = null) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotDoneIssues")
    @Serializable data class BotDoneIssues(val hostId: String, val botId: String) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotTaskDetail")
    @Serializable data class BotTaskDetail(
        val hostId: String,
        val botId: String,
        val requestId: String,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotSettings")
    @Serializable data class BotSettings(
        val hostId: String,
        val botId: String,
        val tab: BotSettingsTab = BotSettingsTab.Brain,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotChannelEntry")
    @Serializable data class BotChannelEntry(
        val hostId: String,
        val botId: String,
        val channelKey: String,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "BotWebhookDetail")
    @Serializable data class BotWebhookDetail(
        val hostId: String,
        val botId: String,
        val webhookId: String,
    ) : AppRoute
    @SerialName(LEGACY_ROUTE_PREFIX + "NewBot")
    @Serializable data class NewBot(
        val hostId: String? = null,
        val prefill: NewBotPrefill? = null,
    ) : AppRoute
}
