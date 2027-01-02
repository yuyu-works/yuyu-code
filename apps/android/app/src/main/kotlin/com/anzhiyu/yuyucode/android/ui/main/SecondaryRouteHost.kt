package com.anzhiyu.yuyucode.android.ui.main
import com.anzhiyu.yuyucode.android.ui.common.ProvideThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.overview.OverviewScreen
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactViewerScreen
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactsTabScreen
import com.anzhiyu.yuyucode.android.ui.board.BoardPanelScreen
import com.anzhiyu.yuyucode.android.ui.board.ModelRequestsPanelScreen
import com.anzhiyu.yuyucode.android.ui.board.NewSubSessionScreen
import com.anzhiyu.yuyucode.android.ui.board.SubSessionsPanelScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotChannelEntryScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotChatScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotDoneIssuesScreen
import com.anzhiyu.yuyucode.android.ui.home.cards.BotListRoute
import com.anzhiyu.yuyucode.android.ui.bots.BotPanelScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotSettingsScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotTaskDetailScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotWebhookDetailScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotsListScreen
import com.anzhiyu.yuyucode.android.ui.bots.NewBotScreen
import com.anzhiyu.yuyucode.android.ui.changes.ChangesPanelScreen
import com.anzhiyu.yuyucode.android.ui.changes.DiffViewerScreen
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.files.FileViewerScreen
import com.anzhiyu.yuyucode.android.ui.files.FilesPanelScreen
import com.anzhiyu.yuyucode.android.ui.home.HomeScreen
import com.anzhiyu.yuyucode.android.ui.hosts.AddComputerScreen
import com.anzhiyu.yuyucode.android.ui.hosts.AgentDetailScreen
import com.anzhiyu.yuyucode.android.ui.hosts.ArchivedSessionsRedesignScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HarnessDetailScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HarnessLogScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostDashboardScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostLoadScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostManageScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostNotificationsScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostProjectsScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostSessionsScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostSettingsScreen
import com.anzhiyu.yuyucode.android.ui.hosts.HostsListScreen
import com.anzhiyu.yuyucode.android.ui.hosts.ModelProvidersScreen
import com.anzhiyu.yuyucode.android.ui.hosts.PairingScreen
import com.anzhiyu.yuyucode.android.ui.hosts.SshServersScreen
import com.anzhiyu.yuyucode.android.ui.instances.AddCompanyServerScreen
import com.anzhiyu.yuyucode.android.ui.instances.CompanyServerScreen
import com.anzhiyu.yuyucode.android.ui.instances.ServersScreen
import com.anzhiyu.yuyucode.android.ui.instances.VerifyServerCertificateScreen
import com.anzhiyu.yuyucode.android.ui.teams.JoinTeamScreen
import com.anzhiyu.yuyucode.android.ui.teams.TeamRoute
import com.anzhiyu.yuyucode.android.ui.live.BrowserLiveScreen
import com.anzhiyu.yuyucode.android.ui.live.ComputerLiveScreen
import com.anzhiyu.yuyucode.android.ui.live.SurfaceInitialFocus
import com.anzhiyu.yuyucode.android.ui.live.SurfacesPanelScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketBuiltinScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketItemScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketListingScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketPublisherScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketSkillDetailScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketYouScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketplaceScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.McpServerDetailScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.ThemeHomeScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.PluginHomeScreen
import com.anzhiyu.yuyucode.android.ui.marketplace.WorkflowDetailScreen
import com.anzhiyu.yuyucode.android.ui.plugins.PluginPanelScreen
import com.anzhiyu.yuyucode.android.ui.home.cards.ProjectListRoute
import com.anzhiyu.yuyucode.android.ui.projects.ProjectWorktreeSettingsScreen
import com.anzhiyu.yuyucode.android.ui.projects.ProjectWorktreesScreen
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopScreen
import com.anzhiyu.yuyucode.android.ui.routines.NewRoutineScreen
import com.anzhiyu.yuyucode.android.ui.routines.RoutineDetailScreen
import com.anzhiyu.yuyucode.android.ui.routines.RoutinesTabScreen
import com.anzhiyu.yuyucode.android.ui.settings.LanguageScreen
import com.anzhiyu.yuyucode.android.ui.settings.PhoneReportScreen
import com.anzhiyu.yuyucode.android.ui.settings.ThemeLibraryScreen
import com.anzhiyu.yuyucode.android.ui.settings.YouScreen
import com.anzhiyu.yuyucode.android.ui.settings.YouSubPageScreen
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmPanelScreen
import com.anzhiyu.yuyucode.android.ui.tasks.TaskDocumentScreen
import com.anzhiyu.yuyucode.android.ui.tasks.TaskScreen
import com.anzhiyu.yuyucode.android.ui.usage.PlanLimitsDetailScreen
import com.anzhiyu.yuyucode.android.ui.usage.UsageTabScreen
import com.anzhiyu.yuyucode.android.ui.workbench.SessionWorkbenchArtifactsPane
import com.anzhiyu.yuyucode.kit.model.PluginPanelId
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/**
 * 全量主 Tab 内容分发入口（Sessions / Artifacts / Routines / Usage 全部已真实接线）。
 */
@Composable
fun SecondaryTabPlaceholder(
    section: AppSection,
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
) {
    // 监听语言版本号确保语言切换时即时重组
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current

    when (section) {
        AppSection.Sessions -> HomeScreen(app = app, onNavigate = onNavigate)
        AppSection.Overview, AppSection.Library, AppSection.Computers -> {
            val requests = app.requests.state.collectAsState().value
            val dock = if (LocalTabletWorkbenchState.current == null) 72.dp else 0.dp
            val bar = if (section == AppSection.Overview) 0.dp else requests.barHeightDp.dp
            val bottom = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp)
            Box(
                Modifier.fillMaxSize().padding(
                    top = if (section == AppSection.Computers) 0.dp else LocalTopBarOverlayPadding.current,
                    bottom = dock + bar + if (section == AppSection.Computers) 0.dp else bottom,
                ),
            ) {
                when (section) {
                    AppSection.Overview -> OverviewScreen(app = app, onNavigate = onNavigate)
                    AppSection.Computers -> HostsListScreen(app = app, onBack = null, onNavigate = onNavigate)
                    else -> LibraryView(app, onNavigate)
                }
            }
        }
        AppSection.Artifacts -> ArtifactsTabScreen(app = app, onNavigate = onNavigate)
        AppSection.Routines -> if (com.anzhiyu.yuyucode.android.ui.routines.cards.routineCardsEnabled()) {
            com.anzhiyu.yuyucode.android.ui.routines.RoutineCardList(app = app, onNavigate = onNavigate)
        } else RoutinesTabScreen(app = app, onNavigate = onNavigate)
        AppSection.Usage -> UsageTabScreen(app = app, onNavigate = onNavigate)
    }
}

/**
 * 全应用二级与功能路由统一分发容器（1:1 覆盖所有 `AppRoute` 真实页面，零占位页面）。
 */
@Composable
fun SecondaryRouteHost(
    app: AppModel,
    route: AppRoute,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val appState by app.state.collectAsState()

    fun resolveHost(hostId: String) = appState.hosts.firstOrNull { it.id == hostId } ?: app.hostById(hostId)

    when (route) {
        is AppRoute.SessionPanel -> {
            val host = resolveHost(route.ref.hostId)
            if (host == null) {
                HostMissingFallback(onBack = onBack)
            } else {
                val summary = host.sessionSummary(route.ref.sessionId)
                val sessionModel = host.sessionModel(route.ref.sessionId)
                val sessionUi by sessionModel.state.collectAsState()
                val hostUi by host.state.collectAsState()
                val projectPath = summary?.folder
                    ?: sessionUi.sessionView?.projectPath
                    ?: hostUi.projects.firstOrNull()?.path
                    ?: ""
                when (route.kind) {
                    SessionPanelKind.Files -> FilesPanelScreen(
                        app = app,
                        host = host,
                        projectPath = projectPath,
                        onBack = onBack,
                        onNavigate = onNavigate,
                        sessionRef = route.ref,
                    )
                    SessionPanelKind.Changes -> ChangesPanelScreen(
                        app = app,
                        host = host,
                        projectPath = projectPath,
                        onBack = onBack,
                        onNavigate = onNavigate,
                        sessionRef = route.ref,
                    )
                    SessionPanelKind.Terminal -> SurfacesPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                        initialFocus = SurfaceInitialFocus.Terminal,
                        initialTerminalId = route.terminalId,
                    )
                    SessionPanelKind.Browser -> BrowserLiveScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                    )
                    SessionPanelKind.Devices -> SurfacesPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                        initialFocus = SurfaceInitialFocus.Device,
                    )
                    SessionPanelKind.Computer -> ComputerLiveScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                    )
                    SessionPanelKind.Board -> BoardPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                    SessionPanelKind.SubSessions -> SubSessionsPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                    SessionPanelKind.Requests -> ModelRequestsPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                    )
                    SessionPanelKind.Artifacts -> SessionWorkbenchArtifactsPane(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        projectPath = projectPath,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                    SessionPanelKind.Swarm -> SwarmPanelScreen(
                        app = app,
                        host = host,
                        sessionRef = route.ref,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                }
            }
        }

        is AppRoute.ProjectPanel -> {
            val host = resolveHost(route.hostId)
            if (host == null) {
                HostMissingFallback(onBack = onBack)
            } else {
                when (route.kind) {
                    SessionPanelKind.Changes -> ChangesPanelScreen(
                        app = app,
                        host = host,
                        projectPath = route.projectPath,
                        onBack = onBack,
                        onNavigate = onNavigate,
                        sessionRef = null,
                    )
                    else -> FilesPanelScreen(
                        app = app,
                        host = host,
                        projectPath = route.projectPath,
                        onBack = onBack,
                        onNavigate = onNavigate,
                        sessionRef = null,
                    )
                }
            }
        }

        is AppRoute.PluginPanel -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                PluginPanelScreen(
                    app = app,
                    host = host,
                    panelId = PluginPanelId(route.pluginId, route.viewId),
                    onBack = onBack,
                    sessionRef = route.sessionId?.let { SessionRef(route.hostId, it) },
                    projectPath = route.projectPath,
                    onOpenPluginSettings = { pid -> onNavigate(AppRoute.PluginHome(route.hostId, pid)) },
                    onRemovedFromWorkbench = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.FileViewer -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                FileViewerScreen(
                    app = app,
                    host = host,
                    projectPath = route.projectPath,
                    filePath = route.filePath,
                    initialLine = route.line,
                    onBack = onBack,
                    onNavigate = onNavigate,
                    startInEditMode = route.startInEditMode,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.DiffViewer -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                DiffViewerScreen(
                    app = app,
                    host = host,
                    projectPath = route.projectPath,
                    filePath = route.filePath,
                    oldPath = route.oldPath,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.Task -> {
            val host = resolveHost(route.ref.hostId)
            // A request under way, a question and a place in the page stay with the workflow they are about.
            if (host != null) key(route.ref) {
                TaskScreen(
                    app = app,
                    host = host,
                    taskRef = route.ref,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.TaskDocument -> {
            val host = resolveHost(route.ref.hostId)
            if (host != null) {
                TaskDocumentScreen(
                    app = app,
                    host = host,
                    taskRef = route.ref,
                    roundId = route.roundId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.NewSubSession -> {
            val host = resolveHost(route.parent.hostId)
            if (host != null) {
                NewSubSessionScreen(
                    app = app,
                    host = host,
                    parentRef = route.parent,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.PhoneReport -> PhoneReportScreen(
            app = app,
            includeCrash = route.includeCrash,
            onBack = onBack,
        )

        is AppRoute.Hosts -> HostsListScreen(
            app = app,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.AddComputer -> YuyuProtectedSurface {
            AddComputerScreen(
                app = app,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }

        is AppRoute.Pairing -> YuyuProtectedSurface {
            PairingScreen(
                app = app,
                activity = activity,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }

        is AppRoute.CompanyServer -> if (YuyuBrand.TEAM_INSTANCES) {
            CompanyServerScreen(app = app, onBack = onBack, onNavigate = onNavigate)
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.Servers -> if (YuyuBrand.TEAM_INSTANCES) {
            ServersScreen(
                app = app,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.AddServer -> if (YuyuBrand.TEAM_INSTANCES) {
            AddCompanyServerScreen(app = app, onBack = onBack, initialOrigin = route.initialOrigin)
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.JoinTeam -> if (app.acceptsTeamInvite) {
            JoinTeamScreen(app = app, activity = activity, onBack = onBack, onNavigate = onNavigate)
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.VerifyServerCertificate -> if (YuyuBrand.TEAM_INSTANCES) {
            VerifyServerCertificateScreen(app = app, instanceKey = route.instanceKey, onBack = onBack)
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.TeamProject,
        is AppRoute.TeamMembers,
        is AppRoute.TeamResources,
        is AppRoute.TeamResource,
        is AppRoute.TeamDevices,
        -> if (app.teamsVisible) {
            TeamRoute(app = app, activity = activity, route = route, onBack = onBack, onNavigate = onNavigate)
        } else {
            HostMissingFallback(onBack = onBack)
        }

        is AppRoute.Host -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HostDashboardScreen(
                    app = app,
                    host = host,
                    onBack = onBack,
                    onNavigate = onNavigate,
                    onOpenProviders = { onNavigate(AppRoute.ModelProviders(host.id)) },
                    onOpenSshServers = { onNavigate(AppRoute.SshServers(host.id)) },
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostProjects -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HostProjectsScreen(app = app, host = host, onBack = onBack, onNavigate = onNavigate)
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostSessions -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HostSessionsScreen(
                    app = app,
                    host = host,
                    filter = route.filter,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostSettings -> {
            HostSettingsScreen(
                app = app,
                initialHostId = route.hostId,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }

        is AppRoute.ArchivedSessions -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ArchivedSessionsRedesignScreen(
                    app = app,
                    host = host,
                    initialProjectPath = route.projectPath,
                    initialNoProject = route.noProject,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostManage -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HostManageScreen(
                    app = app,
                    host = host,
                    page = route.page,
                    recordedFrom = route.recordedFrom,
                    recordedTo = route.recordedTo,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.AgentDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                androidx.compose.runtime.key(host, route.agentId) {
                    AgentDetailScreen(app = app, host = host, agentId = route.agentId,
                        onBack = onBack, onNavigate = onNavigate)
                }
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HarnessDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HarnessDetailScreen(
                    app = app,
                    host = host,
                    harnessId = route.harnessId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                    onOpenLog = { onNavigate(AppRoute.HarnessLog(host.id, route.harnessId)) },
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HarnessLog -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HarnessLogScreen(
                    app = app,
                    host = host,
                    harnessId = route.harnessId,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.ModelProviders -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ModelProvidersScreen(
                    initialProviderId = route.providerId,
                    app = app,
                    host = host,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.SshServers -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                SshServersScreen(
                    app = app,
                    host = host,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostNotifications -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                androidx.compose.runtime.key(host) {
                    HostNotificationsScreen(app = app, host = host, onBack = onBack)
                }
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.HostLoad -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                HostLoadScreen(app = app, host = host, onBack = onBack)
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.Project -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ProjectListRoute(
                    app = app,
                    host = host,
                    initialPath = route.path,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.NoProject -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ProjectListRoute(
                    app = app,
                    host = host,
                    initialPath = null,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.ProjectWorktreeSettings -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ProjectWorktreeSettingsScreen(
                    host = host,
                    projectPath = route.path,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.ProjectWorktrees -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ProjectWorktreesScreen(
                    host = host,
                    projectPath = route.path,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.Routines -> if (com.anzhiyu.yuyucode.android.ui.routines.cards.routineCardsEnabled()) {
            com.anzhiyu.yuyucode.android.ui.routines.RoutineCardList(
                app = app, hostIdFilter = route.hostId, onBack = onBack, onNavigate = onNavigate,
            )
        } else RoutinesTabScreen(
            app = app,
            hostIdFilter = route.hostId,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.RoutineDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                if (com.anzhiyu.yuyucode.android.ui.routines.cards.routineCardsEnabled()) {
                    com.anzhiyu.yuyucode.android.ui.routines.RoutineCardPage(
                        app = app, host = host, routineId = route.routineId, onBack = onBack, onNavigate = onNavigate,
                    )
                } else RoutineDetailScreen(
                    app = app,
                    host = host,
                    routineId = route.routineId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.NewRoutine -> NewRoutineScreen(
            app = app,
            initialHostId = route.hostId,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.Usage -> {
            if (!app.canOpenUsage(route)) {
                HostMissingFallback(onBack = onBack)
            } else {
                androidx.compose.runtime.key(route.subscriptionTag) {
                    UsageTabScreen(
                        app = app,
                        initialQuota = route.quota,
                        accountAgentId = route.agentId,
                        accountPlanKey = route.planKey,
                        hostIdFilter = route.hostId,
                        fromSubscription = route.subscriptionTag != null,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                }
            }
        }

        is AppRoute.PlanLimits -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                androidx.compose.runtime.key(host, route.cardKey) {
                    PlanLimitsDetailScreen(
                        app = app,
                        host = host,
                        cardKey = route.cardKey,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                }
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.Marketplace -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketplaceScreen(
                    app = app,
                    host = host,
                    initialTab = route.tab,
                    initialFilter = route.initialFilter,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketItem -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketItemScreen(
                    app = app,
                    host = host,
                    itemKind = route.itemKind,
                    itemId = route.itemId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketYou -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketYouScreen(
                    app = app,
                    host = host,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketListing -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketListingScreen(
                    app = app,
                    host = host,
                    listingId = route.listingId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketPublisher -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketPublisherScreen(
                    app = app,
                    host = host,
                    handle = route.handle,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.PluginHome -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                PluginHomeScreen(
                    app = app,
                    host = host,
                    pluginId = route.pluginId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.InstalledThemeDetail -> {
            val host = route.hostId?.let(::resolveHost)
                ?: app.state.value.hosts.firstOrNull { it.isOnline }
                ?: app.state.value.hosts.firstOrNull()
            ThemeHomeScreen(
                app = app,
                host = host,
                themeId = route.themeId,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }

        is AppRoute.McpServerDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                McpServerDetailScreen(
                    app = app,
                    host = host,
                    serverId = route.serverId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketSkillDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketSkillDetailScreen(
                    app = app,
                    host = host,
                    skillId = route.skillId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.MarketBuiltin -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                MarketBuiltinScreen(
                    app = app,
                    host = host,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.WorkflowDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                WorkflowDetailScreen(
                    app = app,
                    host = host,
                    workflowId = route.workflowId,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.Artifact -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                ArtifactViewerScreen(
                    app = app,
                    host = host,
                    artifactId = route.artifactId,
                    initialSheet = route.initialSheet,
                    initialPlace = route.initialPlace,
                    sourceHostId = route.sourceHostId,
                    sourceSessionId = route.sourceSessionId,
                    sourceBotId = route.sourceBotId,
                    sourceTitle = route.sourceTitle,
                    sourceArtifactType = route.sourceArtifactType,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.RemoteDesktop -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                RemoteDesktopScreen(
                    app = app,
                    host = host,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.You -> YouScreen(
            app = app,
            activity = activity,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.YouPage -> YouSubPageScreen(
            app = app,
            activity = activity,
            page = route.page,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.ThemeLibrary -> ThemeLibraryScreen(
            app = app,
            themeStore = app.themeStore,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.Language -> LanguageScreen(
            app = app,
            onBack = onBack,
        )

        is AppRoute.Bots -> BotsListScreen(
            app = app,
            onBack = onBack,
            onNavigate = onNavigate,
        )

        is AppRoute.BotPage -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotListRoute(
                    app = app,
                    host = host,
                    botId = route.botId,
                    onNavigate = onNavigate,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotChat -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotChatRouteContent(
                    app = app,
                    host = host,
                    route = route,
                    onBack = onBack,
                    onNavigate = onNavigate,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotPanel -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotPanelScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    section = route.section,
                    onNavigate = onNavigate,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotWorkRecord -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotListRoute(
                    dispatched = true,
                    projectId = route.projectId,
                    app = app,
                    host = host,
                    botId = route.botId,
                    onNavigate = onNavigate,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotDoneIssues -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotDoneIssuesScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    onNavigate = onNavigate,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotTaskDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotTaskDetailScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    requestId = route.requestId,
                    onNavigate = onNavigate,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotSettings -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotSettingsScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    initialTab = route.tab,
                    onNavigate = onNavigate,
                    onBack = onBack,
                    onDeleted = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotChannelEntry -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotChannelEntryScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    channelKey = route.channelKey,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.BotWebhookDetail -> {
            val host = resolveHost(route.hostId)
            if (host != null) {
                BotWebhookDetailScreen(
                    app = app,
                    host = host,
                    botId = route.botId,
                    webhookId = route.webhookId,
                    onBack = onBack,
                )
            } else {
                HostMissingFallback(onBack = onBack)
            }
        }

        is AppRoute.NewBot -> NewBotScreen(
            app = app,
            initialHostId = route.hostId,
            prefill = route.prefill,
            onCreated = { hostId, botId ->
                onBack()
                onNavigate(AppRoute.BotPage(hostId, botId))
            },
            onBack = onBack,
        )

        // 以下主路由已由 YuyuAppRoot.RouteDispatcher 优先处理，此处保底返回
        is AppRoute.Session,
        is AppRoute.RoutineRun,
        is AppRoute.Search,
        is AppRoute.Overview,
        is AppRoute.OverviewDetail,
        is AppRoute.NewSession,
        -> HostMissingFallback(onBack = onBack)
    }
}

/** Shared secondary navigation top bar with symmetric 48dp leading/trailing slots for exact title centering. */
@Composable
internal fun SecondaryTopBar(
    title: String,
    subtitle: String? = null,
    onBack: () -> Unit,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val tabletSidebarToggle = LocalTabletSidebarToggle.current
    val tabletSidebarOpen = LocalTabletSidebarOpen.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (tabletSidebarToggle != null) {
                    TabletSidebarToggleButton(
                        isOpen = tabletSidebarOpen,
                        onClick = tabletSidebarToggle,
                    )
                }
                YuyuGlassIconButton(
                    icon = YuyuIcon.Back,
                    contentDescription = YuyuStrings.t("Back"),
                    onClick = onBack,
                    hazeState = null,
                )
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = title,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (trailing != null) {
                Box(
                    modifier = Modifier.widthIn(min = 48.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    trailing()
                }
            } else {
                Spacer(Modifier.size(48.dp))
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

/** 当目标电脑已移除或不可用时的安全回退页。 */
@Composable
private fun HostMissingFallback(onBack: () -> Unit) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        SecondaryTopBar(title = YuyuStrings.t("Computer"), onBack = onBack)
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
            )
            Spacer(Modifier.height(16.dp))
            YuyuButton(
                text = YuyuStrings.t("Back"),
                style = YuyuButtonStyle.Subtle,
                onClick = onBack,
            )
        }
    }
}

@Composable
internal fun BotChatRouteContent(
    app: AppModel,
    host: HostModel,
    route: AppRoute.BotChat,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val selectionStore = LocalBotChatSelectionStore.current
    var localSelectionEpoch by rememberSaveable(route.hostId, route.botId, route.chatId) { mutableIntStateOf(0) }
    val effectiveNavigate: (AppRoute) -> Unit = remember(route, onNavigate, selectionStore) {
        { next ->
            if (shouldResetBotChatSelection(route, next)) {
                selectionStore?.reset(route.hostId, route.botId)
                localSelectionEpoch += 1
            } else {
                onNavigate(next)
            }
        }
    }
    ProvideThreadRefs(app = app, host = host, onNavigate = effectiveNavigate) {
        BotChatScreen(
            app = app,
            host = host,
            botId = route.botId,
            chatId = route.chatId,
            chatSelectionEpoch = if (selectionStore != null) {
                LocalBotChatSelectionEpoch.current
            } else {
                LocalBotChatSelectionEpoch.current + localSelectionEpoch
            },
            draftQuote = route.draftQuote,
            focusRequestId = route.focusRequestId,
            onBack = onBack,
            onNavigate = effectiveNavigate,
        )
    }
}
