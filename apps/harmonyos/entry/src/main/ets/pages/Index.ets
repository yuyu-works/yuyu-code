// Root ArkUI entry page matching Kettu for iOS MainView:
// - Welcome gate before pairing
// - 4-tab shell (Sessions, Artifacts, Routines, Usage) with unified TabTopBar + ComputerScopeCapsule
// - Multi-level NavRoute[] stack (ProjectPage, NoProjectPage, SessionDetailPage, BotChatPage,
//   BotsTabView, RoutinePage, NewRoutinePage, TaskScreen, TaskDocumentScreen, WorkflowLibraryPage,
//   WorkflowDetailPage, OverviewPage, OverviewDetailPage, ArchivedSessionsPage, WorktreeSettingsPage,
//   NewSessionPage, GlobalSearch, Hosts, Settings)
// - Global floating RequestBar + RequestSheet pager, RowDustOverlay, ToastOverlay, and LinkConfirmationOverlay

import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { systemShare } from '@kit.ShareKit';
import { KeyboardAvoidMode, window } from '@kit.ArkUI';
import {
  AccountViewState,
  ARTIFACT_LINK_PREFIX,
  closedShareSheet,
  COMPACT_SPLIT_MIN_VP,
  initialAccountState,
  asksForAccess,
  isDestructivePermission,
  isQuietTurnNotice,
  parseArtifactLink,
  botWorkEditMissing,
  permissionNotice,
  permissionRiskOf,
  planExternalSession,
  resolveAdaptiveLayout,
  resolveArtifactDeepLinkTarget,
  resolvedColorModeIsDark,
  ShareIntake,
  TEAM_INSTANCES,
  IOS_PARITY_UI,
  TeamDesk,
  TeamDeskState,
  TeamInvitation,
  teamInUse,
  SavedInstanceRecord,
  yuyuShownName,
  resolveThemeColorModePolicy,
} from '@yuyu/kit';
import type {
  AdaptiveLayoutMetrics,
  AdaptiveWidthTier,
  ArtifactSummary,
  ExternalDeepLink,
  ExternalNavRoute,
  ExternalNavTab,
  ExternalSessionContext,
  HostSummary,
  MarketplaceCategory,
  MarketplaceSpace,
  OpenRequest,
  PairingQueueNotificationSummary,
  PendingPairingCard,
  PermissionOption,
  RecordedSpan,
  Routine,
  RoutineExample,
  SessionSummary,
  PendingSystemShare,
  ShareArrival,
  TaskDeliverable,
  ShareEnding,
  ShareSheetView,
  SwarmPendingApproval,
  TeamUnsupportedTarget,
  ThemeMode,
  OverviewReviewFilter,
} from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession, signInAccount } from '../state/AccountState';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, instanceStore, InstanceViewSnapshot } from '../state/InstanceStore';
import { InstanceGatePage } from './InstanceGatePage';
import { handleActiveCertVerifyBackPress, InstanceCertVerifyPage, InstanceFlowEnd } from './InstanceServerVerifyPage';
import {
  BOTTOM_INSET_KEY,
  DEMO_LAUNCH_KEY,
  FOLD_STATUS_KEY,
  HOST_FOREGROUND_KEY,
  HOST_NETWORK_COST_KEY,
  HOST_NETWORK_KEY,
  MAIN_WINDOW_KEY,
  NAV_INDICATOR_INSET_KEY,
  PENDING_DEEP_LINK_KEY,
  PENDING_NOTIFICATION_ACTION_KEY,
  PENDING_PAIRING_LINK_KEY,
  PENDING_SYSTEM_SHARE_KEY,
  SYSTEM_BOTTOM_INSET_KEY,
  SYSTEM_DARK_MODE_KEY,
  SYSTEM_LANGUAGE_KEY,
  TOP_INSET_KEY,
  WINDOW_BREAKPOINT_KEY,
  WINDOW_HEIGHT_KEY,
  WINDOW_WIDTH_KEY,
} from '../entryability/EntryAbility';
import type {
  DemoLaunchConfig,
  FoldPostureName,
  PendingDeepLinkEnvelope,
} from '../entryability/EntryAbility';
import {
  DEMO_BOT_PRIMARY_ID,
  DEMO_HERO_SESSION_ID,
  DEMO_MAC_HOST_ID,
  DEMO_PROJECT_HARMONY,
  DEMO_SUBAGENT_GATEWAY_ID,
  DEMO_SUBAGENT_MANY_ID,
  DEMO_SUBAGENT_PARENT_ID,
  DEMO_SWARM_DONE_SESSION_ID,
  PIN_DEMO_LEGACY_SESSION_ID,
  PIN_DEMO_MAC_ID,
  PIN_DEMO_RELEASE_SESSION_ID,
} from '../state/DemoHostResponder';
import type { SessionCardLink } from '../form/SessionCardFeed';
import { cardEditor, cardOptions, chooseCard, readCardUsage, sessionCardFeed, updateSessionCard } from '../form/SessionWidget';
import type { CardEditor, CardOption } from '../form/SessionWidget';
import { sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { RevisionTarget } from '../state/ArtifactRevision';
import { AppStore, resolveLanguage } from '../state/AppStore';
import type { AppTurnCompletedEvent, HostEventUnsubscribe } from '../state/AppStore';
import { artifactTitles } from '../state/ArtifactTitles';
import { botAvatarImageStore } from '../state/BotAvatarImageStore';
import { deviceCache } from '../state/DeviceCacheStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { hasPhoneScreen } from '../state/MainWindow';
import { notificationPermissionOption } from '../state/NotificationActions';
import { notificationController } from '../state/NotificationController';
import type { NeedItem } from '../state/RequestStore';
import { backToMyComputers, openTeam, showComputers, takeTeamInvite, teamDesk, TEAM_INVITE_ARRIVAL_KEY, TEAM_STATE_KEY } from '../state/TeamState';
import { noticedRequest, noticeQuestionChoiceAnswer, resolvePendingPressEnvelope } from '../state/NotificationAnswers';
import type { NoticePress } from '../state/NotificationAnswers';
import { systemColorMode } from '../state/SystemColorMode';
import type { PublishedNotice, WaitingPlace } from '../state/PublishedNotices';
import { THEME_PINNED_MODE_KEY, THEME_REVISION_KEY, themeStore } from '../state/ThemeStore';
import { pairingText } from '../yuyu/YuyuPairingText';
import { MONO_FONT_FAMILY, scaledFont, SERIF_FONT_FAMILY } from '../theme/Typography';
import { resolvePalette, resolveProtectedPalette, ThemePalette } from '../theme/Palette';
import { YuyuStrings, stringsFor } from '../theme/Strings';
import type { BotPanelTab, BotSettingsTab, NewBotPrefill } from '../theme/BotV2Strings';
import { projectStrings } from '../theme/ProjectStrings';
import { systemTabletStrings } from '../theme/SystemTabletStrings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { HdsBarStyle, HdsTabs, HdsTabsController } from '@kit.UIDesignKit';
import { GLASS_MATERIAL, PageTitleBar } from '../components/PageTitleBar';
import {
  AdaptiveShellLayout,
  dispatchHardwareKeyShortcut,
  TabletWorkbenchColumn,
} from '../components/AdaptiveShellLayout';
import type {
  AdaptiveBotColumnTab,
  AdaptiveWorkbenchContextKind,
} from '../components/AdaptiveShellLayout';
import { BOT_AVATAR_ACTIVE_TAB_KEY } from '../components/BotAvatarView';
import { BotMemoryView } from '../components/BotMemoryView';
import { BotSpaceView } from '../components/BotSpaceView';
import { BotTasksView } from '../components/BotTasksView';
import {
  BOTTOM_DOCK_HEIGHT,
  computeDockContentClearance,
  computeHdsTabBarBottomMargin,
  computeRequestBarBottomOffset,
} from '../components/BottomNavDock';
import { ComputerPickerSheet } from '../components/ComputerPicker';
import { YuyuIcon } from '../components/YuyuIcon';
import { RequestBar } from '../components/RequestBar';
import { RequestSheet } from '../components/RequestSheet';
import { RowDustOverlay } from '../components/RowDustOverlay';
import { InlineMathHost } from '../components/InlineMathHost';
import type { SessionPanelKind } from '../components/SessionBarMenus';
import { SessionWorkbenchPane } from '../components/SessionWorkbenchPane';
import {
  SessionWorkbenchPanelContent,
  SessionWorkbenchSheet,
  workbenchPanelTitle,
} from '../components/SessionWorkbenchSheet';
import type {
  WorkbenchPanelKind,
  WorkbenchPanelTarget,
  WorkbenchSessionAction,
} from '../components/SessionWorkbenchSheet';
import { TabTopBar } from '../components/TabTopBar';
import { SystemShareSheet } from '../components/SystemShareSheet';
import {
  cleanupStagedShareFiles, nextShareSequence, pendingShares, removePendingShare, savePendingShare, shareOwner,
} from '../state/OfflineShareStore';
import { ThemeBackgroundLayer } from '../components/ThemeBackgroundLayer';
import { ToastOverlay } from '../components/ToastOverlay';
import { askLinkConfirmation, LinkConfirmationOverlay } from '../components/LinkConfirmationSheet';
import { WorktreeRemovalHost } from '../components/WorktreeRemovalSheet';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';
import { AppLockOverlay, PrivacyBlurVeil } from '../components/AppLockOverlay';
import { YuyuPartsGallery } from '../yuyu/parity/YuyuPartsGallery';
import { LaunchSplash } from '../components/LaunchSplash';
import { PairingRequestSheet } from '../components/PairingRequestSheet';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { appUpdateStore } from '../state/AppUpdateStore';
import { SettingsScroll } from '../state/SettingsScroll';
import {
  closeFromSettingsRoute,
  replaceAfterSettingsRoute,
  settingsBack,
  settingsRouteIndex,
  truncateToSettingsRoute,
} from '../state/SettingsTrail';
import { backSteps } from '../state/BackSteps';
import { ArchivedSessionsPage } from './ArchivedSessionsPage';
import { ArtifactsTabView } from './ArtifactsTabView';
import { ArtifactViewerPage } from './ArtifactViewerPage';
import { BotChannelEntryPage } from './BotChannelEntryPage';
import { BotChatPage } from './BotChatPage';
import { BotPage } from './BotPage';
import { BotPanelPage } from './BotPanelPage';
import { BotSettingsPage } from './BotSettingsPage';
import { BotsTabView } from './BotsTabView';
import { BotWebhookDetailPage } from './BotWebhookDetailPage';
import { BotWorkRecordPage } from './BotWorkRecordPage';
import { CloudSyncPage } from './CloudSyncPage';
import { HomeSessionsTab } from './HomeSessionsTab';
import { ComputerUsePage } from './ComputerUsePage';
import { HostAgentDetailPage } from './HostAgentDetailPage';
import { HostAgentsPage } from './HostAgentsPage';
import { HostDiagnosticsPage } from './HostDiagnosticsPage';
import { HostGeneralSettingsPage } from './HostGeneralSettingsPage';
import { HostHarnessesPage } from './HostHarnessesPage';
import { HostStoragePage } from './HostStoragePage';
import { HostImportSessionsPage } from './HostImportSessionsPage';
import { HostFilesPage } from './HostFilesPage';
import { HostLoadPage } from './HostLoadPage';
import { HostMemoryPage } from './HostMemoryPage';
import { HostRolesPage } from './HostRolesPage';
import { HostNotificationsSettingsPage } from './HostNotificationsSettingsPage';
import { HostPluginsSettingsPage } from './HostPluginsSettingsPage';
import { HostReportPage } from './HostReportPage';
import type { ReportRoute } from './HostReportPage';
import { HostSharingSettingsPage } from './HostSharingSettingsPage';
import { HostUpdatesPage } from './HostUpdatesPage';
import { HostArtifactsPermissionsPage } from './HostArtifactsPermissionsPage';
import { HostDevicesPage } from './HostDevicesPage';
import { SurfacesPage } from './SurfacesPage';
import { HostDevicesSettingsPage } from './HostDevicesSettingsPage';
import { HostManageDestination, HostViewPage } from './HostViewPage';
import { RemoteDesktopPage } from './RemoteDesktopPage';
import { MarketplacePluginPage } from './MarketplacePluginPage';
import { McpServerPage } from './McpServerPage';
import { HostAddedSetupSheet, HostsView } from './HostsView';
import { ModelProvidersPage } from './ModelProvidersPage';
import { NewBotPage } from './NewBotPage';
import { NewRoutinePage } from './NewRoutinePage';
import { SubSessionsPage } from '../components/SubagentViews';
import { SubagentsListOverlay } from '../components/SubagentRows';
import { NewSubSessionPage } from './NewSubSessionPage';
import { NewSessionPage } from './NewSessionPage';
import type { CarriedDocument, CarriedWork, SessionRoleDraft, SessionTrial } from '../state/SessionRoles';
import type { ReadingPlace } from '../state/ThreadPlace';
import { resolveThreadRefBotChat } from '../state/ThreadRefDirectory';
import { OverviewDetailPage } from './OverviewDetailPage';
import { OverviewPage } from './OverviewPage';
import { PairingSheet } from './PairingSheet';
import { ProjectPage } from './ProjectPage';
import { RemoteAccessPage } from './RemoteAccessPage';
import { RoutinePage } from './RoutinePage';
import BuildProfile from 'BuildProfile';
import { routineCardsEnabled } from '../yuyu/parity/YuyuRoutineCards';
import { YuyuRoutineCardPage } from '../yuyu/parity/YuyuRoutineCardPage';
import { RoutinesTabView } from './RoutinesTabView';
import { SessionDetailPage } from './SessionDetailPage';
import { SettingsPage, YouSubPage } from './SettingsPage';
import { SshServersPage } from './SshServersPage';
import { TaskDocumentScreen } from './TaskDocumentScreen';
import { taskDocumentOwner } from '../yuyu/YuyuDocumentComments';
import { TaskScreen } from './TaskScreen';
import { TeamMainView } from './TeamMainView';
import { TeamStepPage } from './TeamStepPage';
import { TeamFlowReading, TeamFlowServer, TeamStepView } from '../yuyu/YuyuTeamFlow';
import { TeamFlows } from '../yuyu/YuyuTeamFlows';
import { TeamInviteFlow } from '../yuyu/YuyuTeamInvite';
import { TeamJoinFlow } from '../yuyu/YuyuTeamJoin';
import { TeamLetInFlow } from '../yuyu/YuyuTeamLetIn';
import { TeamRevokeFlow } from '../yuyu/YuyuTeamRevoke';
import { canScanQr, scanRawQrDetailed } from '../state/PairingScanner';
import { copyPlainText } from '../components/BotV2Parts';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { TeamPage } from './TeamPage';
import { TeamUnsupportedPage } from './TeamUnsupportedPage';
import { SUBSCRIPTION_DATES } from '../state/UsageSubscriptions';
import { UsageTabView } from './UsageTabView';
import { GlobalSearchPage } from './GlobalSearchPage';
import { marketLinkNotice } from '../yuyu/YuyuMarketText';
import { SearchMarketplace } from './SearchMarketplace';
import { WelcomeView } from './WelcomeView';
import { WorkflowDetailPage } from './WorkflowDetailPage';
import { WorkflowLibraryPage } from './WorkflowLibraryPage';
import { WorktreeSettingsPage } from './WorktreeSettingsPage';
import { teamForPage, teamInFront, TeamPageKind } from '../yuyu/YuyuTeamPageText';
import { teamOverviewRows, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import { BackArrow, PanelCover } from '../components/BackStep';

type NavRouteKind =
  | 'project'
  | 'noProject'
  | 'project_panel'
  | 'terminal'
  | 'artifact_viewer'
  | 'session'
  | 'subSessions'
  | 'newSubSession'
  | 'bots_list'
  | 'bot'
  | 'bot_hub'
  | 'bot_chat'
  | 'bot_panel'
  | 'bot_work_record'
  | 'bot_settings'
  | 'bot_channel_entry'
  | 'bot_webhook'
  | 'new_bot'
  | 'routine_detail'
  | 'new_routine'
  | 'task_detail'
  | 'task_document'
  | 'workflow_library'
  | 'workflow_detail'
  | 'overview_detail'
  | 'archived'
  | 'worktreeSettings'
  | 'hosts'
  | 'host_view'
  | 'host_storage'
  | 'host_import_sessions'
  | 'host_files'
  | 'host_load'
  | 'host_desktop'
  | 'host_diagnostics'
  | 'host_report'
  | 'host_computer_use'
  | 'host_updates'
  | 'host_memory'
  | 'host_roles'
  | 'host_agents'
  | 'host_agent_detail'
  | 'host_agent_limits'
  | 'host_harnesses'
  | 'host_general'
  | 'host_sharing'
  | 'host_plugins'
  | 'host_notifications'
  | 'host_artifacts_permissions'
  | 'host_device_list'
  | 'host_device_session'
  | 'host_devices'
  | 'host_providers'
  | 'host_ssh'
  | 'host_sync'
  | 'host_remote_access'
  | 'mcp_server'
  | 'marketplace_plugin'
  | 'settings'
  | 'create'
  | 'overview'
  | 'search'
  | 'market'
  | 'team_page';

interface SharedSessionDestination {
  routeId: number;
  sessionId: string;
}

interface NavRoute extends ReportRoute {
  roleDraft?: SessionRoleDraft;
  /** Where the conversation was read that this workflow's page was opened from. */
  left?: ReadingPlace;
  id: number;
  kind: NavRouteKind;
  hostId?: string;
  projectPath?: string | null;
  projectName?: string;
  projectPanelKind?: 'files' | 'changes' | 'artifacts';
  artifact?: ArtifactSummary;
  artifactInitialSheet?: string;
  artifactInTrash?: boolean;
  artifactBotId?: string;
  artifactInitialPlace?: string;
  artifactOpenLatest?: boolean;
  deviceId?: string;
  sessionId?: string;
  entryId?: string;
  botId?: string;
  chatId?: string;
  draftQuote?: string;
  revealRequestId?: string;
  panelTab?: BotPanelTab;
  /** The job the Bot's tasks open on. */
  requestId?: string;
  settingsTab?: BotSettingsTab;
  channelKey?: string;
  webhookId?: string;
  newBotPrefill?: NewBotPrefill;
  setAsPersonal?: boolean;
  noProject?: boolean;
  routineId?: string;
  routineTemplate?: RoutineExample;
  duplicateRoutine?: Routine;
  taskId?: string;
  artifactId?: string;
  docVersion?: number;
  docOwner?: string;
  docTitle?: string;
  reviewRoundId?: string;
  workflowId?: string;
  overviewRowId?: string;
  /** On `overview` the filter picked there; on `overview_detail` the one its arrows keep to. */
  overviewFilter?: OverviewReviewFilter;
  agentId?: string;
  recordedFrom?: number;
  recordedTo?: number;
  computerLiveMode?: boolean;
  mcpServerId?: string;
  pluginId?: string;
  marketSpace?: MarketplaceSpace;
  marketCategory?: MarketplaceCategory;
  marketQuery?: string;
  marketplaceAddress?: string;
  shareId?: string;
  teamId?: string;
  teamPage?: TeamPageKind;
  /** The project, or the skill or prompt. */
  teamItemId?: string;
}

interface DockTab {
  index: number;
  icon: string;
  label: string;
}

// Floating dock geometry (capsule + round compose button).
const DOCK_HEIGHT: number = BOTTOM_DOCK_HEIGHT;
const TAB_TOP_BAR_HEIGHT: number = 54;

/** Later than this after a tap on a notification, nobody expects an answer to it any more. */
const NOTICE_ANSWER_MS: number = 60000;

@Entry
@Component
struct Index {
  @StorageLink(ACCOUNT_STATE_KEY) @Watch('syncHostAccount') account: AccountViewState = initialAccountState();
  @StorageLink(INSTANCE_STATE_KEY) @Watch('onInstanceStateChanged') instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(TEAM_STATE_KEY) @Watch('onTeamsChanged') teamState: TeamDeskState | null = null;
  @StorageLink(SYSTEM_DARK_MODE_KEY) @Watch('syncStatusBar') systemDark: boolean = false;
  @StorageLink(SYSTEM_LANGUAGE_KEY) @Watch('syncSystemLanguage') systemLanguage: string = 'zh-Hans';
  @StorageLink(THEME_REVISION_KEY) @Watch('syncStatusBar') themeRev: number = 0;
  @StorageLink(THEME_PINNED_MODE_KEY) @Watch('syncStatusBar') themePinnedMode: string = '';
  @StorageLink(TOP_INSET_KEY) topInset: number = 0;
  @StorageLink(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageLink(NAV_INDICATOR_INSET_KEY) navIndicatorInset: number = 0;
  @StorageLink(SYSTEM_BOTTOM_INSET_KEY) systemBottomInset: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) windowHeightVp: number = 840;
  @StorageProp(WINDOW_BREAKPOINT_KEY) windowBreakpoint: AdaptiveWidthTier = 'compact';
  @StorageProp(FOLD_STATUS_KEY) foldStatus: FoldPostureName = 'unknown';
  @StorageLink(HOST_FOREGROUND_KEY) @Watch('syncHostForeground') hostForeground: boolean = true;
  @StorageLink(HOST_NETWORK_KEY) @Watch('syncHostNetwork') hostNetwork: string = '';
  @StorageLink(HOST_NETWORK_COST_KEY) @Watch('syncHostNetworkCost') hostNetworkCost: string = 'unknown';
  @StorageLink(PENDING_PAIRING_LINK_KEY) @Watch('consumePairingLink') pendingPairingLink: string = '';
  @StorageLink(PENDING_DEEP_LINK_KEY) @Watch('consumeDeepLink') pendingDeepLink: string = '';
  /** The request a button of a notification was for, until it is known whether it still waits. */
  private noticeSessionId: string = '';
  private noticeRequestId: string = '';
  private noticeAt: number = 0;
  @StorageLink(PENDING_NOTIFICATION_ACTION_KEY) @Watch('consumeNotificationAction') pendingNotificationAction: string = '';
  @StorageLink(PENDING_SYSTEM_SHARE_KEY) @Watch('consumeSystemShare') pendingSystemShare: string = '';
  @StorageLink(DEMO_LAUNCH_KEY) @Watch('applyDemoLaunch') demoLaunchJson: string = '';
  @StorageLink(SECURITY_LOCK_STATE_KEY) @Watch('onSecurityChange') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State @Watch('syncStatusBar') store: AppStore = new AppStore();
  @State demoOnboardingStep: string = '';
  @State demoPinSessionId: string = '';
  @State demoParts: boolean = false;
  // Animated launch splash covering the live app beneath until it flies out.
  @State @Watch('syncActiveMainTab') splashActive: boolean = true;
  @State shellReady: boolean = false;
  private linkHostsReady: boolean = false;
  private switchingHosts: Promise<void> | null = null;
  private waitingCardLink: string = '';
  private editingLink: string = '';
  @State private editCard: CardEditor | null = null;
  private cardPickRevision: number = 0;
  @State private editOptions: CardOption[] = [];
  @State @Watch('onMainTabChanged') currentTab: number = 0;
  @State tabScrolled: boolean = false;
  /** Where waiting requests show now; empty on a page without them. */
  private requestPlace: string = 'home:0';
  @State computerPickerOpen: boolean = false;
  @State usageRefresh: number = 0;
  @State usageBusy: boolean = false;
  @State @Watch('onNavStackChanged') navStack: NavRoute[] = [];
  /** The workflow in front shows that the conversation it came from is gone. */
  @State private showsLostSource: boolean = false;
  private trialRoutes: Map<number, SessionTrial> = new Map();
  @State activeBotHostId: string = '';
  @State activeBotId: string = '';
  @State botCreateTrigger: number = 0;
  @State phoneScreen: boolean = false;
  @State viewportWidth: number = 0;
  @State viewportHeight: number = 0;
  @State sidebarOpenWide: boolean = true;
  @State sidebarOpenCompact: boolean = false;
  @State workbenchOpen: boolean = false;
  @State workbenchTarget: WorkbenchPanelTarget | null = null;
  @State phoneWorkbenchOpen: boolean = false;
  @State phoneWorkbenchTarget: WorkbenchPanelTarget | null = null;
  @State botColumnTab: AdaptiveBotColumnTab = 'tasks';
  @State overviewDetailRowId: string = '';
  @State overviewDetailHostId: string = '';
  @State showingShortcuts: boolean = false;
  @State sessionActionSignal: string = '';
  @State shareView: ShareSheetView = closedShareSheet();
  @State shareInbox: PendingSystemShare[] = [];
  private inboxOwner: string = '';
  private restoredInbox: boolean = false;
  private busyShareId: string = '';
  private pendingShareSession?: SharedSessionDestination;
  private shareIntake: ShareIntake = new ShareIntake(
    (uris: string[]): void => cleanupStagedShareFiles(uris),
    (view: ShareSheetView): void => {
      if (view.open && !this.shareView.open) backSteps.notifyCover();
      this.shareView = view;
    },
  );
  @State teamUnsupportedTarget: TeamUnsupportedTarget | null = null;
  @StorageLink(TEAM_INVITE_ARRIVAL_KEY) @Watch('consumeTeamInvite') teamInviteArrival: number = 0;
  @State teamStep: TeamStepView | null = null;
  private teamFlows: TeamFlows | null = null;
  private teamInviteDraft: string = '';
  private teamFlowServerId: string = '';
  private teamFlowAccountId: string = '';
  private lastPairingRequest: PendingPairingCard | null = null;
  private tabsController: HdsTabsController = new HdsTabsController();
  @State settingsSubPage: YouSubPage = 'none';
  @State settingsTrail: YouSubPage[] = [];
  @State settingsNotifHostId: string = '';
  private readonly settingsScroll: SettingsScroll<YouSubPage> = new SettingsScroll<YouSubPage>();
  /** Where each opened computer's page was left, by its route. */
  private readonly hostViewScroll: SettingsScroll<number> = new SettingsScroll<number>();
  @State hostsRemoteAccessHostId: string = '';
  @State private certOverlayOpen: boolean = false;
  @State private certOverlayOrigin: string = '';
  @State private certOverlayAutoProbe: boolean = false;
  @State private certOverlayReverify: boolean = false;
  // Folds to one glass circle while scrolling down; unfolds at the top or when tapped.
  @State dockExpanded: boolean = true;
  // When the workbench opened, in the order of `backSteps`: what opened inside it since closes before it does.
  private workbenchOpened: number = 0;
  private sessionActionSeq: number = 1;
  private themeEventUnsub: HostEventUnsubscribe | null = null;

  private pinnedMode(): ThemeMode | null {
    return this.themePinnedMode === 'light' || this.themePinnedMode === 'dark'
      ? this.themePinnedMode as ThemeMode
      : null;
  }

  private isDark(): boolean {
    return resolvedColorModeIsDark(this.store.themePreference, this.systemDark, this.pinnedMode());
  }

  private palette(): ThemePalette {
    // Read themeRev so dynamic theme switches repaint every tab & page immediately.
    if (this.themeRev < 0) return resolvePalette(this.isDark());
    return resolvePalette(this.isDark());
  }

  private protectedPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark());
  }

  private openMarketplace(
    space: MarketplaceSpace = 'discover',
    category: MarketplaceCategory = 'all',
    hostId?: string,
  ): void {
    const resolvedHostId = hostId !== undefined && hostId.length > 0
      ? hostId
      : (this.store.selectedHostId ?? this.store.hosts[0]?.id ?? '');
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'market',
      hostId: resolvedHostId,
      marketSpace: space,
      marketCategory: category,
    });
  }

  private strings(): YuyuStrings {
    return stringsFor(resolveLanguage(this.store.languagePreference, this.systemLanguage));
  }

  /** The team that takes the place of the computers, or ''. */
  private teamInFrontId(): string {
    return teamInFront(this.teamState, this.instanceState.activeId)?.team.teamId ?? '';
  }

  // A phone that a video or a desktop turned keeps one column. The split slots would rebuild the page showing it.
  // A team has one on every screen, since the list beside a page is that of the computers.
  private effectiveViewportWidth(): number {
    const width = this.viewportWidth > 0 ? this.viewportWidth : this.windowWidthVp;
    if (this.teamInFrontId().length > 0) return Math.min(width, COMPACT_SPLIT_MIN_VP - 1);
    return this.phoneScreen ? Math.min(width, this.effectiveViewportHeight()) : width;
  }

  private effectiveViewportHeight(): number {
    return this.viewportHeight > 0 ? this.viewportHeight : this.windowHeightVp;
  }

  private layoutMetrics(): AdaptiveLayoutMetrics {
    // Read breakpoint & fold posture so foldable transitions re-evaluate layout metrics.
    const _tier = this.windowBreakpoint;
    const _fold = this.foldStatus;
    void _tier;
    void _fold;
    return resolveAdaptiveLayout(this.effectiveViewportWidth(), this.effectiveViewportHeight());
  }

  private isSplitLayout(): boolean {
    return this.layoutMetrics().isSplit;
  }

  private showsDockedSidebarNow(): boolean {
    const m = this.layoutMetrics();
    if (!m.canDockSidebar || !this.sidebarOpenWide || this.topRoute()?.kind === 'artifact_viewer') {
      return false;
    }
    const dockedWorkbench = m.canDockSidebar && this.canOpenWorkbenchInSplit() && this.workbenchOpen;
    if (!m.canDockThreeColumns && dockedWorkbench) {
      return false;
    }
    return true;
  }

  private showsNarrowSplitHomeRoot(): boolean {
    return this.isSplitLayout() &&
      !this.showsDockedSidebarNow() &&
      this.topRoute() === undefined &&
      this.currentTab === 0 &&
      this.activeBotId.length === 0 &&
      this.store.activeSessionId === null;
  }

  private showsDetailSidebarToggleOverlay(): boolean {
    if (this.showsNarrowSplitHomeRoot()) {
      return false;
    }
    const top = this.topRoute();
    if (top === undefined) {
      return true;
    }
    if (top.kind === 'settings') {
      return this.showsDockedSidebarNow() &&
        this.settingsSubPage !== 'themeLibrary' &&
        this.settingsSubPage !== 'report' &&
        this.settingsSubPage !== 'hostNotifications' &&
        settingsBack<YouSubPage>(this.settingsTrail, true) === undefined;
    }
    return false;
  }

  private dismissDrawerIfCompactSplit(): void {
    if (!this.layoutMetrics().canDockSidebar) {
      this.sidebarOpenCompact = false;
    }
  }

  private selectSectionFromSidebar(idx: number): void {
    this.navStack = [];
    this.activeBotId = '';
    this.activeBotHostId = '';
    this.workbenchOpen = false;
    this.workbenchTarget = null;
    if (this.store.activeSessionId !== null) {
      this.store.closeSession();
    }
    this.switchToTab(idx);
    this.dismissDrawerIfCompactSplit();
  }

  private workbenchContextKind(): AdaptiveWorkbenchContextKind {
    const top = this.topRoute();
    if (top !== undefined) {
      if (top.kind === 'overview') return 'overview';
      if (top.kind === 'session' && this.store.activeSessionId !== null) return 'session';
      return 'none';
    }
    if (this.currentTab !== 0) return 'none';
    if (this.activeBotId.length > 0) return 'bot';
    if (this.store.activeSessionId !== null) return 'session';
    return 'none';
  }

  private canOpenWorkbenchInSplit(): boolean {
    return this.workbenchContextKind() !== 'none';
  }

  private showsSplitWorkbenchToggle(): boolean {
    return this.isSplitLayout() && this.canOpenWorkbenchInSplit();
  }

  private activeSessionHostId(): string {
    const sid = this.store.activeSessionId;
    if (sid === null || sid.length === 0) return '';
    const summaryHost = this.store.activeSummary?.hostId;
    if (summaryHost !== undefined && summaryHost.length > 0) return summaryHost;
    const slash = sid.indexOf('/');
    return slash > 0 ? sid.substring(0, slash) : '';
  }

  private activeSessionFolder(): string {
    const summary = this.store.activeSummary;
    const wt = summary?.worktree;
    if (wt !== undefined && wt.path.length > 0 && wt.state !== 'removed' && wt.state !== 'gone') {
      return wt.path;
    }
    if (summary !== undefined && summary.projectPath.length > 0) return summary.projectPath;
    return this.store.activeThread.projectPath ?? '';
  }

  private activeSessionTurnsCount(): number {
    const entries = this.store.activeThread.entries;
    let count = 0;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].kind === 'user') count++;
    }
    return count;
  }

  private workbenchHasAttention(): boolean {
    const sid = this.store.activeSessionId;
    if (sid === null) return false;
    const items = this.store.globalNeedItems();
    for (let i = 0; i < items.length; i++) {
      if (items[i].sessionId === sid) return true;
    }
    return false;
  }

  private mapSessionPanelToWorkbench(panel?: SessionPanelKind): WorkbenchPanelTarget | null {
    if (panel === undefined) return null;
    if (panel === 'surfaces') return { kind: 'terminal' };
    const kind: WorkbenchPanelKind = panel;
    return { kind };
  }

  private openSessionWorkbench(panel?: SessionPanelKind): void {
    this.openSessionWorkbenchTarget(this.mapSessionPanelToWorkbench(panel));
  }

  private openSessionWorkbenchTarget(target: WorkbenchPanelTarget | null): void {
    if (this.isSplitLayout()) {
      if (target === null && this.workbenchOpen && this.workbenchTarget === null) {
        this.workbenchOpen = false;
      } else {
        if (!this.workbenchOpen) this.workbenchOpened = backSteps.tick();
        this.workbenchTarget = target;
        this.workbenchOpen = true;
      }
      return;
    }
    if (!this.phoneWorkbenchOpen) this.workbenchOpened = backSteps.tick();
    this.phoneWorkbenchTarget = target;
    this.phoneWorkbenchOpen = true;
  }

  private openWorkbenchPlugins(hostId: string, pluginId?: string): void {
    if (!hostId || pluginId === '' || hostId !== this.activeSessionHostId() ||
      !this.store.activeSessionId?.startsWith(hostId + '/')) return;
    this.phoneWorkbenchOpen = false;
    if (pluginId === undefined) {
      this.openMarketplace('discover', 'plugin', hostId);
    } else {
      this.pushRoute({ id: this.nextRouteId(), kind: 'host_plugins', hostId, pluginId });
    }
  }

  private isSwarmPanelOpen(): boolean {
    if (this.isSplitLayout()) {
      return this.workbenchOpen && this.workbenchTarget?.kind === 'swarm';
    }
    return this.phoneWorkbenchOpen && this.phoneWorkbenchTarget?.kind === 'swarm';
  }

  private openSwarmWithApproval(approval: SwarmPendingApproval): void {
    const activeId = this.store.activeSessionId ?? '';
    const snap = this.store.swarmSnapshotFor(activeId);
    this.store.requestOpenSwarmApproval({
      swarmId: snap?.swarmId ?? this.store.swarmCoordinatorIdFor(activeId) ?? activeId,
      sessionId: approval.sessionId,
      entryId: approval.entryId,
      memberName: approval.memberName,
    });
    this.openSessionWorkbenchTarget({ kind: 'swarm' });
  }

  private triggerSessionAction(action: WorkbenchSessionAction | 'focusComposer' | 'commands' | 'addFiles'): void {
    this.sessionActionSeq += 1;
    this.sessionActionSignal = `${this.sessionActionSeq}:${action}`;
  }

  private handoffToActiveComposer(prompt: string): void {
    const sid = this.store.activeSessionId;
    const trimmed = prompt.trim();
    if (sid === null || sid.length === 0 || trimmed.length === 0) return;
    const existing = this.store.activeDraft.text;
    const nextText = existing.length > 0 ? `${existing}\n${trimmed}` : trimmed;
    this.store.setDraft(sid, nextText);
    this.triggerSessionAction('focusComposer');
  }

  private switchToTab(index: number): void {
    // The first one is home, which may be that of a team. The others are about computers.
    if (index > 0) showComputers();
    this.currentTab = index;
    backSteps.tab = index;
    this.tabScrolled = false;
    if (index === 1) {
      this.store.showArtifactLibrary(true);
    } else {
      this.store.showArtifactLibrary(false);
    }
    if (!this.isSplitLayout()) {
      this.tabsController.changeIndex(index);
    }
  }

  private topRoute(): NavRoute | undefined {
    if (this.navStack.length === 0) return undefined;
    return this.navStack[this.navStack.length - 1];
  }

  private nextRouteId(): number {
    return backSteps.tick();
  }

  private pushRoute(route: NavRoute): void {
    this.navStack = this.navStack.concat([route]);
  }

  private reportRoute(id: number): ReportRoute | undefined {
    return this.navStack.find((route: NavRoute): boolean => route.id === id &&
      (route.kind === 'host_report' || (route.kind === 'settings' && this.settingsSubPage === 'report')));
  }

  private replaceRoutes(routes: NavRoute[]): void {
    this.navStack = routes;
  }

  private clearRoutes(): void {
    this.navStack = [];
    this.hostViewScroll.clear();
    this.store.closeSession();
    this.activeBotHostId = '';
    this.activeBotId = '';
    this.settingsSubPage = 'none';
    this.settingsTrail = [];
    this.hostsRemoteAccessHostId = '';
    this.phoneWorkbenchOpen = false;
    this.phoneWorkbenchTarget = null;
    this.workbenchOpen = false;
    this.workbenchTarget = null;
    this.overviewDetailRowId = '';
    this.overviewDetailHostId = '';
  }

  private leftPlace?: ReadingPlace;

  private popRoute(): boolean {
    if (this.navStack.length === 0) return false;
    const popped = this.navStack[this.navStack.length - 1];
    this.leftPlace = popped.left;
    const nextStack = this.navStack.slice(0, this.navStack.length - 1);
    this.navStack = nextStack;
    const revealed = nextStack.length > 0 ? nextStack[nextStack.length - 1] : undefined;

    if (popped.kind === 'session') {
      if (revealed !== undefined && (revealed.kind === 'session' || revealed.kind === 'subSessions') && revealed.sessionId !== undefined) {
        void this.store.openSession(revealed.sessionId);
      } else if (revealed !== undefined && revealed.kind === 'bot_chat' &&
        revealed.hostId !== undefined && revealed.botId !== undefined) {
        this.activeBotHostId = revealed.hostId;
        this.activeBotId = revealed.botId;
      } else {
        this.store.closeSession();
      }
    } else if (popped.kind === 'bot' || popped.kind === 'bot_hub') {
      this.store.closeSession();
      this.activeBotHostId = '';
      this.activeBotId = '';
    } else if (popped.kind === 'bot_chat') {
      this.store.closeSession();
    } else if (popped.kind === 'task_detail' && revealed?.kind === 'session' && revealed.sessionId !== undefined &&
      revealed.sessionId !== this.store.activeSessionId) {
      // A step's conversation was read from the workflow's page, which closed the one under it.
      void this.store.openSession(revealed.sessionId);
    } else if (popped.kind === 'settings') {
      this.settingsSubPage = 'none';
      this.settingsTrail = [];
    } else if (popped.kind === 'hosts') {
      this.hostsRemoteAccessHostId = '';
    }
    return true;
  }

  // Light status-bar glyphs over dark grounds, dark ones over light grounds.
  private statusBarWindow?: window.Window;
  private statusBarDark?: boolean;
  private statusBarRevision: number = 0;

  syncStatusBar(): void {
    systemColorMode.show(resolveThemeColorModePolicy(this.store.themePreference, this.pinnedMode()).effectiveOverride);
    const win = AppStorage.get<window.Window>(MAIN_WINDOW_KEY);
    if (win === undefined) return;
    const dark = this.isDark();
    // The store watcher also fires for unrelated host traffic. Avoid redundant window IPC.
    if (this.statusBarWindow === win && this.statusBarDark === dark) return;
    this.statusBarWindow = win;
    this.statusBarDark = dark;
    const revision = ++this.statusBarRevision;
    void win.setWindowSystemBarProperties({
      statusBarContentColor: dark ? '#FFFFFF' : '#000000',
      navigationBarContentColor: dark ? '#FFFFFF' : '#000000',
    }).catch(() => {
      if (this.statusBarRevision === revision) this.statusBarWindow = undefined;
    });
  }

  onBackPress(): boolean {
    if (this.security.locked) {
      securityLock.cancelAuthentication();
      return true;
    }
    if (TEAM_INSTANCES && this.certOverlayOpen) {
      if (handleActiveCertVerifyBackPress()) {
        return true;
      }
      const alert = this.instanceState.certAlert;
      if (alert !== null) {
        this.dismissedCertAlertAtMs = alert.detectedAtMs;
      }
      this.certOverlayOpen = false;
      return true;
    }
    if (this.demoParts && IOS_PARITY_UI) return backSteps.back();
    if (this.shareView.open) {
      this.closeShare('paused', this.shareView.payload?.id ?? '');
      return true;
    }
    if (this.isGated()) {
      return false;
    }
    if (this.teamFlows?.isOpen === true && !this.teamBlocked()) {
      this.teamFlows.goBack();
      return true;
    }
    if (this.teamUnsupportedTarget !== null) {
      this.teamUnsupportedTarget = null;
      return true;
    }
    if (this.showingShortcuts) {
      this.showingShortcuts = false;
      return true;
    }
    if (this.editCard !== null) {
      this.closeCardEditor();
      return true;
    }
    if (this.computerPickerOpen) {
      this.computerPickerOpen = false;
      return true;
    }
    if (this.phoneWorkbenchOpen) {
      if (!backSteps.back(this.workbenchOpened)) this.phoneWorkbenchOpen = false;
      return true;
    }
    if (this.store.requestSheetOpen) {
      this.store.closeRequestSheet();
      return true;
    }
    if (this.store.newlyPairedHostId.length > 0) {
      this.store.dismissNewlyPairedSetup();
      return true;
    }
    if (this.store.frontPairingRequest !== null && !this.store.pairingRequestDismissed) {
      this.store.dismissPairingRequestSheet();
      return true;
    }
    if (this.store.pairing.active) {
      this.store.closePairingSheet();
      return true;
    }
    if (this.store.showsOnboarding && backSteps.back()) return true;
    if (this.store.showsOnboarding && this.store.onboardingStep === 'pair') {
      this.store.onboardingStep = 'welcome';
      return true;
    }
    if (this.sidebarOpenCompact) {
      this.sidebarOpenCompact = false;
      return true;
    }
    if (this.isSplitLayout() && !this.layoutMetrics().canDockSidebar && this.workbenchOpen) {
      if (!backSteps.back(this.workbenchOpened)) this.workbenchOpen = false;
      return true;
    }
    // The arrow of the page that shows, or what opened inside that page: back does what a tap on it does.
    if (backSteps.back(this.topRoute()?.id)) return true;
    const top = this.topRoute();
    if (top?.kind === 'hosts' && this.hostsRemoteAccessHostId.length > 0) {
      this.hostsRemoteAccessHostId = '';
      return true;
    }
    if (top?.kind === 'settings') {
      if (this.settingsSubPage === 'certVerify') {
        if (handleActiveCertVerifyBackPress()) {
          return true;
        }
      }
      const place = settingsBack<YouSubPage>(this.settingsTrail, this.showsDockedSidebarNow());
      if (place !== undefined) {
        this.settingsTrail = place.trail;
        this.settingsSubPage = place.page;
        return true;
      }
      if (this.settingsSubPage === 'certVerify') {
        this.settingsSubPage = 'server';
        return true;
      }
    }
    if (this.popRoute()) {
      return true;
    }
    if (this.isSplitLayout() && (this.activeBotId.length > 0 || this.store.activeSessionId !== null)) {
      this.activeBotId = '';
      this.activeBotHostId = '';
      this.workbenchOpen = false;
      this.workbenchTarget = null;
      this.store.closeSession();
      return true;
    }
    return false;
  }

  private setDockExpanded(expanded: boolean): void {
    if (this.dockExpanded === expanded) return;
    this.tabsController.applyMiniBarStyle(expanded ? HdsBarStyle.COLLAPSE : HdsBarStyle.EXPAND);
  }

  private handleDockScroll(delta: number, atTop: boolean): void {
    const nextScrolled = !atTop;
    if (nextScrolled !== this.tabScrolled) {
      this.tabScrolled = nextScrolled;
    }
    if (atTop) {
      this.setDockExpanded(true);
    } else if (delta > 2) {
      this.setDockExpanded(false);
    }
  }

  private handlePickComputer(hostId: string | null): void {
    showComputers();
    const needsUpdate = this.store.pickComputer(hostId);
    if (needsUpdate) {
      this.store.showToast(projectStrings(this.strings().language).needsKettuUpdate, '', undefined, 'alert');
    }
  }

  private isSettingsSplitActive(): boolean {
    return settingsRouteIndex(this.navStack) >= 0;
  }

  private openFromSettingsSidebar(route: NavRoute): void {
    const top = this.topRoute();
    if (route.kind === 'host_view' && top?.kind === 'host_view' && top.hostId === route.hostId) {
      return;
    }
    this.navStack = replaceAfterSettingsRoute(this.navStack, route);
  }

  private returnToSettingsSubPage(): void {
    if (this.topRoute()?.kind !== 'settings') {
      this.hostsRemoteAccessHostId = '';
      this.navStack = truncateToSettingsRoute(this.navStack);
    }
  }

  private closeSettingsFromSidebar(): void {
    this.settingsSubPage = 'none';
    this.settingsTrail = [];
    this.hostsRemoteAccessHostId = '';
    this.navStack = closeFromSettingsRoute(this.navStack);
  }

  private openSettings(subPage: YouSubPage = 'none'): void {
    this.settingsSubPage = subPage;
    this.settingsTrail = [];
    this.settingsScroll.clear();
    if (this.isSettingsSplitActive()) {
      this.navStack = truncateToSettingsRoute(this.navStack);
      return;
    }
    this.pushRoute({ id: this.nextRouteId(), kind: 'settings' });
  }

  /** No server may be used until the user, or IT, did something about it. */
  private isGated(): boolean {
    return TEAM_INSTANCES && this.instanceState.gate.length > 0;
  }

  /** Looks for a new version. From a company server this goes back to the official service first. */
  private openUpdates(): void {
    instanceStore.prepareUpdateCheck();
    this.store.finishOnboarding();
    this.openSettings('about');
    this.settingsTrail = ['none'];
    void appUpdateStore.checkForUpdates(true, true);
  }

  private openHosts(): void {
    this.hostsRemoteAccessHostId = '';
    this.pushRoute({ id: this.nextRouteId(), kind: 'hosts' });
  }

  private openProject(hostId: string, projectPath: string | null): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: projectPath === null ? 'noProject' : 'project',
      hostId,
      projectPath,
    });
  }

  private openArchived(hostId: string | null, projectPath: string | null = null): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'archived',
      hostId: hostId ?? undefined,
      projectPath,
    });
  }

  newSessionRoutesChanged(): void {
    this.cancelWaitingCard();
    // Covering a page or changing panes keeps its route. Only a removed route releases its files.
    this.trialRoutes.forEach((trial: SessionTrial, id: number): void => {
      if (this.navStack.some((route: NavRoute): boolean => route.id === id)) return;
      this.trialRoutes.delete(id);
      trial.closed = true;
      trial.changed = undefined;
      trial.text = '';
      const box = trial.box;
      trial.box = undefined;
      if (box) for (const item of box.items) box.remove(item.key);
    });
  }

  private openNewSession(
    hostId?: string,
    projectPath?: string | null,
    workflowId?: string,
    initialPrompt?: string,
    shareId?: string,
    carried?: CarriedWork,
  ): void {
    if (this.store.hosts.length === 0) {
      this.store.openPairingSheet();
      return;
    }
    const id = this.nextRouteId();
    const roleDraft: SessionRoleDraft = { owner: this.store.workflowOwner(), revision: this.store.newDraftRevision };
    // A folder launch must not pick up a draft or attachments meant for another project.
    const fromFolder = !!projectPath && this.topRoute()?.kind === 'host_files' && !shareId;
    if (fromFolder) roleDraft.options = { hostId, projectPath: projectPath ?? undefined };
    if ((initialPrompt || fromFolder) && !shareId) {
      roleDraft.trial = { id, text: initialPrompt ?? '', carried };
      this.trialRoutes.set(id, roleDraft.trial);
    }
    this.pushRoute({
      id,
      kind: 'create',
      roleDraft,
      hostId,
      projectPath: projectPath ?? undefined,
      noProject: projectPath === null,
      workflowId,
      shareId,
    });
  }

  /** Goes on in a new conversation with what a workflow made: written after the user's own draft, not sent. */
  private carryOn(hostId: string, projectPath: string, text: string, outputs: TaskDeliverable[]): void {
    const before = this.store.newSessionText().trim();
    const offered = before.length === 0 ? text : before.includes(text) ? before : before + '\n\n' + text;
    const documents: CarriedDocument[] = [];
    for (const output of outputs) {
      if (output.artifactId) documents.push({ link: ARTIFACT_LINK_PREFIX + output.artifactId, name: output.title ?? '' });
    }
    this.openNewSession(hostId, projectPath, undefined, offered, undefined, { hostId, documents, offered, before });
  }

  private openBotsList(): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'bots_list' });
  }

  private openRoutine(hostId: string, routineId: string): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'routine_detail', hostId, routineId });
  }

  private openNewRoutine(template?: RoutineExample, duplicateFrom?: Routine): void {
    if (!this.hasConnectedHost()) {
      this.store.openPairingSheet();
      return;
    }
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'new_routine',
      routineTemplate: template,
      duplicateRoutine: duplicateFrom,
    });
  }

  private openTask(hostId: string, taskId: string, left?: ReadingPlace): void {
    const top = this.topRoute()?.kind;
    const below = this.routeBelow();
    if ((top === 'session' || top === 'bot_chat') && below?.kind === 'task_detail' && below.hostId === hostId &&
      below.taskId === taskId) {
      below.left = left;
      this.popRoute();
      return;
    }
    this.pushRoute({ id: this.nextRouteId(), kind: 'task_detail', hostId, taskId, left });
  }

  private routeBelow(): NavRoute | undefined {
    return this.navStack.length > 1 ? this.navStack[this.navStack.length - 2] : undefined;
  }

  /**
   * From a workflow back to the conversation it came from, which is often the page under it. A Bot's
   * conversation is its chat.
   */
  private returnToSource(sessionId: string): void {
    const below = this.routeBelow();
    const session = this.store.findSession(sessionId);
    const chat = session === undefined ? undefined : resolveThreadRefBotChat(this.store, session);
    if (below !== undefined && (chat === undefined
      ? below.kind === 'session' && below.sessionId === sessionId
      : below.kind === 'bot_chat' && below.hostId === chat.hostId && below.botId === chat.botId &&
        below.chatId === chat.chatId)) {
      this.popRoute();
      return;
    }
    if (chat !== undefined) {
      this.openBotChat(chat.hostId, chat.botId, chat.chatId);
      return;
    }
    this.leftPlace = this.topRoute()?.left;
    this.openSessionInStack(sessionId);
  }

  /** Taken by the next conversation page, whichever it is, so that an old place never comes up later. */
  private takePlace(sessionId: string): ReadingPlace | undefined {
    const left = this.leftPlace;
    this.leftPlace = undefined;
    return left?.sessionId === sessionId ? left : undefined;
  }

  private openTaskDocument(
    hostId: string,
    taskId: string,
    artifactId: string,
    version: number,
    title: string,
    reviewRoundId: string = '',
  ): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'task_document',
      hostId,
      taskId,
      artifactId,
      docVersion: version,
      docOwner: taskDocumentOwner(this.store, hostId),
      docTitle: title,
      reviewRoundId,
    });
  }

  private activeTeamServer(): TeamFlowServer {
    const record = instanceStore.activeInstance();
    const isHosted = record.mode === 'hosted';
    const lang = this.strings().language;
    const name = isHosted ? yuyuInstanceCopy(lang).serverOfficialShort : record.name;
    return { name, inText: isHosted ? yuyuTeamCopy(lang).officialInText : name, isHosted };
  }

  private teamBlocked(): boolean {
    const accountId = accountSession.state.reading?.account.id ?? '';
    return this.security.locked || this.isGated() || this.certOverlayOpen ||
      this.instanceState.certAlert !== null || this.instanceState.activeId !== instanceStore.activeInstance().id ||
      (this.teamFlowAccountId.length > 0 && accountId.length > 0 && this.teamFlowAccountId !== accountId);
  }

  private async confirmTeamAction(title: string): Promise<'yes' | 'no' | 'no-lock'> {
    const result = await securityLock.confirmIdentity(title, false);
    if (result === 'success') return 'yes';
    return result === 'notEnrolled' || result === 'unsupported' ? 'no-lock' : 'no';
  }

  private async signInForTeam(): Promise<boolean> {
    const id = this.instanceState.activeId;
    await signInAccount(this.getUIContext().getHostContext(), this.strings().language, this.store.chosenDeviceName);
    while (instanceStore.activeInstance().id === id && accountSession.state.status === 'signingIn' && this.teamFlows?.isOpen === true) {
      await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 500); });
    }
    return instanceStore.activeInstance().id === id && accountSession.state.status === 'signedIn';
  }

  private async scanForTeam(): Promise<TeamFlowReading> {
    const reading = await scanRawQrDetailed(this.getUIContext().getHostContext());
    switch (reading.status) {
      case 'ok': return { result: 'read', text: reading.rawValue };
      case 'cancelled': return { result: 'left', text: '' };
      case 'permission_denied': return { result: 'not-allowed', text: '' };
      default: return { result: 'not-possible', text: '' };
    }
  }

  private async shareTeamText(text: string): Promise<boolean> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (context === undefined || !canIUse('SystemCapability.Collaboration.SystemShare')) return false;
    try {
      const record: systemShare.SharedRecord = { utd: 'general.plain-text', content: text };
      const data = new systemShare.SharedData(record);
      await new systemShare.ShareController(data).show(context, {
        previewMode: systemShare.SharePreviewMode.DEFAULT,
        selectionMode: systemShare.SelectionMode.SINGLE,
      });
      return true;
    } catch {
      return false;
    }
  }

  private flowsForTeams(): TeamFlows {
    if (this.teamFlows === null) {
      this.teamFlows = new TeamFlows({
        desk: (): TeamDesk | null => teamDesk(),
        server: (): TeamFlowServer => this.activeTeamServer(),
        language: (): string => this.strings().language,
        model: (): string => deviceInfo.marketName || deviceInfo.productModel,
        now: (): number => Date.now(),
        after: (delayMs: number, run: () => void): void => { setTimeout(run, delayMs); },
        show: (view: TeamStepView | null): void => {
          this.teamStep = view;
          if (view === null ? !this.teamFlows?.isOpen : view.id !== 'invite-entry') this.teamInviteDraft = '';
          if (view === null && this.teamFlows?.isOpen === false) {
            this.teamFlowServerId = '';
            this.teamFlowAccountId = '';
          }
        },
        isBlocked: (): boolean => this.teamBlocked(),
        confirm: (title: string): Promise<'yes' | 'no' | 'no-lock'> => this.confirmTeamAction(title),
        signIn: (): Promise<boolean> => this.signInForTeam(),
        canScan: (): boolean => canScanQr(),
        scan: (): Promise<TeamFlowReading> => this.scanForTeam(),
        share: (text: string): Promise<boolean> => this.shareTeamText(text),
        copy: (text: string): void => copyPlainText(text),
        openTeam: (id: string, page: '' | 'devices'): void => this.openFlowTeam(id, page),
        hasComputers: (): boolean => this.store.hosts.length > 0,
        showComputers: (): void => {
          this.clearRoutes();
          backToMyComputers();
        },
      });
      this.teamFlows.setInFront(this.hostForeground);
    }
    return this.teamFlows;
  }

  private openFlowTeam(teamId: string, page: '' | 'devices' = ''): void {
    this.clearRoutes();
    openTeam(this.instanceState.activeId, teamId);
    if (page === 'devices') this.openTeamPage(teamId, page);
  }

  private openWaitingDevice(teamId: string, requestId: string): void {
    if (!TEAM_INSTANCES || this.teamBlocked()) return;
    const open = teamInUse(teamDesk()?.state() ?? null, teamId);
    if (open === null) return;
    const stage = this.flowsForTeams();
    this.teamFlowServerId = open.server.serverId;
    this.teamFlowAccountId = open.server.accountId;
    stage.open(new TeamLetInFlow(stage, teamId, requestId));
  }

  private openDeviceRevoke(teamId: string, deviceId: string): void {
    if (!TEAM_INSTANCES || this.teamBlocked()) return;
    const open = teamInUse(teamDesk()?.state() ?? null, teamId);
    if (open === null) return;
    const stage = this.flowsForTeams();
    this.teamFlowServerId = open.server.serverId;
    this.teamFlowAccountId = open.server.accountId;
    stage.open(new TeamRevokeFlow(stage, teamId, deviceId));
  }

  private teamJoinAction(teamId: string, act: string): void {
    if (!TEAM_INSTANCES || this.teamBlocked()) return;
    const desk = teamDesk();
    const open = teamInUse(desk?.state() ?? null, teamId);
    if (open === null) return;
    const stage = this.flowsForTeams();
    switch (act) {
      case 'computers':
        stage.host.showComputers();
        break;
      case 'remove':
        void desk?.remove(teamId);
        break;
      case 'withdraw':
        void desk?.withdraw(teamId);
        break;
      default:
        this.teamFlowServerId = open.server.serverId;
        this.teamFlowAccountId = open.server.accountId;
        stage.open(new TeamJoinFlow(stage, teamId, act === 'again'));
        break;
    }
  }

  private openTeamInvite(invite: TeamInvitation | null): void {
    if (!TEAM_INSTANCES) return;
    const stage = this.flowsForTeams();
    stage.openAfter((): TeamInviteFlow => {
      this.teamFlowServerId = '';
      this.teamFlowAccountId = '';
      return new TeamInviteFlow(stage, {
        activeId: (): string => instanceStore.activeInstance().id,
        accountId: (): string => accountSession.state.status === 'signedIn' ?
          accountSession.state.reading?.account.id ?? '' : '',
        servers: (): SavedInstanceRecord[] => instanceStore.listInstances()
          .filter((server: SavedInstanceRecord): boolean => server.mode !== 'hosted' || instanceStore.isPersonalAllowed()),
        switchTo: (id: string): boolean => instanceStore.switchInstance(id).ok,
        checkServer: (origin: string): void => this.openCertVerifyOverlay(origin, false, false),
        joined: (teamId: string): void => {
          this.openFlowTeam(teamId);
          this.teamJoinAction(teamId, 'open');
        },
      }, invite);
    });
  }

  consumeTeamInvite(): void {
    if (!TEAM_INSTANCES || this.teamInviteArrival === 0 || this.teamBlocked()) return;
    const invite = takeTeamInvite();
    if (invite !== null) this.openTeamInvite(invite);
  }

  /** What waits for the user on the computers and in the teams. */
  private overviewCount(): number {
    return this.store.globalNeedItems().length + teamOverviewRows(this.teamState, this.strings().language).length;
  }

  private openTeamPage(teamId: string, teamPage: TeamPageKind, teamItemId: string = ''): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'team_page', teamId, teamPage, teamItemId });
  }

  private openWorkflowLibrary(hostId: string = ''): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'workflow_library', hostId });
  }

  private canBrowseWorkflowMarket(): boolean {
    return this.instanceState.initialized && this.instanceState.policy.allowPublicMarketplace;
  }

  private openWorkflowDetail(hostId: string, workflowId: string): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'workflow_detail', hostId, workflowId });
  }

  private openOverviewDetail(rowId: string, hostId: string, filter: OverviewReviewFilter): void {
    this.pushRoute({
      id: this.nextRouteId(), kind: 'overview_detail', overviewRowId: rowId, hostId, overviewFilter: filter,
    });
  }

  private openHostView(hostId: string): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'host_view', hostId });
  }

  private openArtifactViewer(
    art: ArtifactSummary,
    initialSheet?: string,
    inTrash: boolean = false,
    initialPlace: string = '',
    openLatest: boolean = false,
    botId: string = '',
  ): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'artifact_viewer',
      hostId: art.hostId,
      artifact: art,
      artifactInitialSheet: initialSheet ?? '',
      artifactInTrash: inTrash,
      artifactInitialPlace: initialPlace,
      artifactOpenLatest: openLatest,
      artifactBotId: botId,
    });
  }

  private openArtifactLink(rawUrl: string, hostId: string = ''): void {
    this.store.openArtifactLink(rawUrl, hostId, (art: ArtifactSummary, inTrash: boolean, placePath: string): void => {
      this.openArtifactViewer(art, '', inTrash, placePath, true);
    });
  }

  private handleLinkOrArtifact(url: string, hostId?: string): void {
    if (parseArtifactLink(url) !== null) {
      void this.openArtifactLink(url, hostId);
      return;
    }
    askLinkConfirmation(url);
  }

  private openWorktreeSettingsRoute(hostId: string, projectPath: string, projectName: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'worktreeSettings',
      hostId,
      projectPath,
      projectName,
    });
  }

  private roleConnection(hostId: string): number {
    return this.store.hostOnline(hostId) ? this.store.hostConnectionGeneration(hostId) : -1;
  }

  private openHostManage(hostId: string, dest: HostManageDestination, span?: RecordedSpan): void {
    if (dest === 'archived') {
      this.openArchived(hostId, null);
      return;
    }
    if (dest === 'report') {
      this.pushRoute({
        id: this.nextRouteId(),
        kind: 'host_report',
        hostId,
        recordedFrom: span?.from ?? 0,
        recordedTo: span?.to ?? 0,
      });
      return;
    }
    let kind: NavRouteKind = 'host_general';
    if (dest === 'files') kind = 'host_files';
    else if (dest === 'terminal') kind = 'terminal';
    else if (dest === 'load') kind = 'host_load';
    else if (dest === 'remoteDesktop') kind = 'host_desktop';
    else if (dest === 'diagnostics') kind = 'host_diagnostics';
    else if (dest === 'computerUse') kind = 'host_computer_use';
    else if (dest === 'storage') kind = 'host_storage';
    else if (dest === 'importSessions') kind = 'host_import_sessions';
    else if (dest === 'updates') kind = 'host_updates';
    else if (dest === 'memory') kind = 'host_memory';
    else if (dest === 'agents') kind = 'host_agents';
    else if (dest === 'harnesses') kind = 'host_harnesses';
    else if (dest === 'roles') kind = 'host_roles';
    else if (dest === 'sharing') kind = 'host_sharing';
    else if (dest === 'plugins') kind = 'host_plugins';
    else if (dest === 'notifications') kind = 'host_notifications';
    else if (dest === 'artifactsPermissions') kind = 'host_artifacts_permissions';
    else if (dest === 'devices') kind = 'host_device_list';
    else if (dest === 'mobileDevices') kind = 'host_devices';
    else if (dest === 'providers') kind = 'host_providers';
    else if (dest === 'ssh') kind = 'host_ssh';
    else if (dest === 'sync') kind = 'host_sync';
    else if (dest === 'remoteAccess') kind = 'host_remote_access';
    this.pushRoute({ id: this.nextRouteId(), kind, hostId });
  }

  private openMcpServer(hostId: string, serverId: string): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'mcp_server', hostId, mcpServerId: serverId });
  }

  private openMcpManage(hostId: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'market',
      hostId,
      marketSpace: 'installed',
      marketCategory: 'mcp',
    });
  }

  private openMemoryPluginsMarketplace(hostId: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'market',
      hostId,
      marketSpace: 'discover',
      marketCategory: 'plugin',
      marketQuery: 'memory',
    });
  }

  private openPluginHome(hostId: string, pluginId: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'marketplace_plugin',
      hostId,
      pluginId,
    });
  }

  private openHostAgentDetail(hostId: string, agentId: string): void {
    this.pushRoute({ id: this.nextRouteId(), kind: 'host_agent_detail', hostId, agentId });
  }

  /** Makes way for the open session or Bot. At a start, the team that was open last must not come over it. */
  private showBesideList(): void {
    showComputers();
    this.navStack = [];
    this.currentTab = 0;
    backSteps.tab = 0;
  }

  private openBot(hostId: string, botId: string): void {
    this.activeBotHostId = hostId;
    this.activeBotId = botId;
    this.sidebarOpenCompact = false;
    if (this.isSplitLayout()) {
      this.showBesideList();
    } else {
      this.pushRoute({ id: this.nextRouteId(), kind: 'bot_hub', hostId, botId });
    }
  }

  private openBotChat(hostId: string, botId: string, chatId: string = 'main', draftQuote: string = ''): void {
    this.activeBotHostId = hostId;
    this.activeBotId = botId;
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_chat',
      hostId,
      botId,
      chatId,
      draftQuote,
    });
  }

  /** Opens a Bot's chat at the result of a finished request, in place of that chat if it is open. */
  private openBotResult(hostId: string, botId: string, chatId: string, requestId: string): void {
    const top = this.topRoute();
    const shown = top?.kind === 'bot_chat' && top.hostId === hostId && top.botId === botId && top.chatId === chatId;
    const route: NavRoute = {
      id: this.nextRouteId(),
      kind: 'bot_chat',
      hostId,
      botId,
      chatId,
      revealRequestId: requestId,
    };
    this.activeBotHostId = hostId;
    this.activeBotId = botId;
    this.navStack = (shown ? this.navStack.slice(0, this.navStack.length - 1) : this.navStack).concat([route]);
  }

  private reviseArtifact(target: RevisionTarget, prompt: string, fromRequest: boolean = false): void {
    this.store.prependRevision(target.sessionId, prompt);
    if (fromRequest) this.store.closeRequestSheet();
    else this.popRoute();
    if (target.botId && target.chatId) {
      this.openBotChat(target.hostId, target.botId, target.chatId);
    } else {
      this.openSessionInStack(target.sessionId);
    }
  }

  private openBotPanel(hostId: string, botId: string, panelTab: BotPanelTab, requestId: string = ''): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_panel',
      hostId,
      botId,
      panelTab,
      requestId,
    });
  }

  private openBotWorkRecord(hostId: string, botId: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_work_record',
      hostId,
      botId,
    });
  }

  private openBotSettings(hostId: string, botId: string, settingsTab: BotSettingsTab = 'brain'): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_settings',
      hostId,
      botId,
      settingsTab,
    });
  }

  private openBotChannelEntry(hostId: string, botId: string, channelKey: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_channel_entry',
      hostId,
      botId,
      channelKey,
    });
  }

  private openBotWebhook(hostId: string, botId: string, webhookId: string): void {
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'bot_webhook',
      hostId,
      botId,
      webhookId,
    });
  }

  private openNewBotPage(hostId: string = '', prefill?: NewBotPrefill, setAsPersonal: boolean = false): void {
    if (!this.hasConnectedHost()) {
      this.store.openPairingSheet();
      return;
    }
    const targetHostId = hostId.length > 0
      ? hostId
      : (this.store.selectedHostId ?? this.store.hosts.find((h: HostSummary): boolean => this.store.isHostConnected(h.id))?.id ?? '');
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'new_bot',
      hostId: targetHostId,
      newBotPrefill: prefill,
      setAsPersonal: setAsPersonal ? true : undefined,
    });
  }

  private async handleHomeBotAction(hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): Promise<void> {
    if (action === 'tasks') {
      this.openBotPanel(hostId, botId, 'tasks');
      return;
    }
    if (action === 'settings') {
      this.openBotSettings(hostId, botId, 'brain');
      return;
    }
    if (this.store.isHostConnected(hostId)) {
      try {
        const res = await this.store.newBotChat(hostId, botId);
        this.openBotChat(hostId, botId, res.chatId);
        return;
      } catch { /* fall through to hub */ }
    }
    this.openBot(hostId, botId);
  }

  private openSubSessionPage(sessionId: string, kind: 'subSessions' | 'newSubSession'): void {
    this.pushRoute({ id: this.nextRouteId(), kind, sessionId });
  }

  private openSessionInStack(fullSessionId: string, entryId: string = ''): void {
    if (fullSessionId.length === 0) return;
    this.activeBotHostId = '';
    this.activeBotId = '';
    this.sidebarOpenCompact = false;
    this.phoneWorkbenchOpen = false;
    void this.store.openSession(fullSessionId);
    const source = this.topRoute()?.kind;
    if (!entryId && this.isSplitLayout() && source !== 'subSessions' && source !== 'host_files') {
      this.showBesideList();
    } else {
      this.pushRoute({ id: this.nextRouteId(), kind: 'session', sessionId: fullSessionId, entryId });
    }
  }

  private currentExternalTab(): ExternalNavTab {
    if (this.currentTab === 1) return 'artifacts';
    if (this.currentTab === 2) return 'routines';
    if (this.currentTab === 3) return 'usage';
    return 'sessions';
  }

  private currentExternalStack(): ExternalNavRoute[] {
    const out: ExternalNavRoute[] = [];
    for (let i = 0; i < this.navStack.length; i++) {
      const r = this.navStack[i];
      if (r.kind === 'project') {
        out.push({ kind: 'project', hostId: r.hostId, path: r.projectPath ?? undefined });
      } else if (r.kind === 'noProject') {
        out.push({ kind: 'no_project', hostId: r.hostId });
      } else if (r.kind === 'session') {
        out.push({ kind: 'session', hostId: r.hostId, sessionId: r.sessionId });
      } else if (r.kind === 'bot' || r.kind === 'bot_hub' || r.kind === 'bot_chat') {
        out.push({ kind: 'bot', hostId: r.hostId, botId: r.botId });
      } else {
        out.push({ kind: 'other' });
      }
    }
    return out;
  }

  private applyExternalRoutes(stack: ExternalNavRoute[], fallbackSessionId: string, entryId: string): void {
    const routes: NavRoute[] = [];
    for (let i = 0; i < stack.length; i++) {
      const r = stack[i];
      if (r.kind === 'project') {
        routes.push({ id: this.nextRouteId(), kind: 'project', hostId: r.hostId, projectPath: r.path ?? null });
      } else if (r.kind === 'no_project') {
        routes.push({ id: this.nextRouteId(), kind: 'noProject', hostId: r.hostId, projectPath: null });
      } else if (r.kind === 'bot' && r.hostId !== undefined && r.botId !== undefined) {
        routes.push({ id: this.nextRouteId(), kind: 'bot_hub', hostId: r.hostId, botId: r.botId });
      } else if (r.kind === 'session' || r.kind === 'routine_run') {
        routes.push({ id: this.nextRouteId(), kind: 'session', hostId: r.hostId, sessionId: r.sessionId ?? fallbackSessionId, entryId });
      }
    }
    if (routes.length === 0 && fallbackSessionId.length > 0) {
      routes.push({ id: this.nextRouteId(), kind: 'session', sessionId: fallbackSessionId, entryId });
    }
    this.replaceRoutes(routes);
  }

  /** Uses ExternalNavigationPlan so jumping to a session from Search/Overview/RequestSheet pushes its project below it. */
  private openSessionWithExternalPlan(fullSessionId: string, entryId: string = ''): void {
    const summary = this.store.findSession(fullSessionId);
    void this.store.openSession(fullSessionId);
    if (this.isSplitLayout()) {
      showComputers();
      this.navStack = [];
      return;
    }
    const tab = this.currentExternalTab();
    const stacks: Record<string, ExternalNavRoute[]> = {};
    stacks[tab] = this.currentExternalStack();
    const hostId = summary?.hostId ?? fullSessionId.split('/')[0];
    const resolvedBotHomeHostId = summary?.bot !== undefined
      ? this.store.resolveBotHomeHost(summary.hostId, summary.bot)
      : undefined;
    const ctx: ExternalSessionContext | undefined = summary !== undefined ? {
      hostId: summary.hostId,
      sessionId: fullSessionId,
      origin: summary.origin ?? 'user',
      projectPath: summary.projectPath.length > 0 ? summary.projectPath : undefined,
      scratch: summary.scratch === true,
      parentId: summary.parentId,
      botId: summary.bot?.botId,
      botHomeHostId: resolvedBotHomeHostId,
      projectKnown: summary.projectPath.length > 0 && this.store.projectFor(summary.hostId, summary.projectPath) !== undefined,
      botKnown: summary.bot?.botId !== undefined && resolvedBotHomeHostId !== undefined &&
        this.store.hasPairedHost(resolvedBotHomeHostId) &&
        this.store.botById(resolvedBotHomeHostId, summary.bot.botId) !== undefined,
    } : undefined;
    const action = planExternalSession(
      tab,
      stacks,
      hostId,
      fullSessionId,
      ctx,
      false,
      this.store.homeProjectStyle,
    );
    if (this.store.homeProjectStyle === 'tree' && summary !== undefined) {
      const origin = summary.origin ?? 'user';
      if (origin === 'user' || origin === 'subagent' || origin === 'task') {
        const targetPath: string | null =
          summary.scratch === true || summary.projectPath.length === 0 ? null : summary.projectPath;
        this.store.ensureHomeProjectExpanded(summary.hostId, targetPath);
      }
    }
    if (action.kind === 'replace') {
      this.applyExternalRoutes(action.stack, fullSessionId, entryId);
    }
  }

  private openNeedItem(item: NeedItem): void {
    if (item.kind === 'bot_work' && item.sessionId !== undefined) {
      this.openSessionWithExternalPlan(item.sessionId);
      return;
    }
    if (item.kind === 'bot_work' && item.botId !== undefined) {
      const homeId = item.botHomeHostId ?? item.hostId;
      if (this.store.hasPairedHost(homeId)) {
        this.openBot(homeId, item.botId);
      }
      return;
    }
    if (item.kind === 'task' && item.task !== undefined) {
      if (this.store.homeProjectStyle === 'tree') {
        const taskPath: string | null = item.task.projectPath.length > 0 ? item.task.projectPath : null;
        this.store.ensureHomeProjectExpanded(item.hostId, taskPath);
      }
      this.openTask(item.hostId, item.task.id);
      return;
    }
    if (item.kind === 'routine_run' && item.sessionId !== undefined) {
      this.openSessionWithExternalPlan(item.sessionId);
      return;
    }
    if (item.sessionId !== undefined) {
      this.openSessionWithExternalPlan(item.sessionId);
    }
  }

  private openProjectPanel(hostId: string, projectPath: string, panel: 'files' | 'terminal' | 'changes' | 'artifacts'): void {
    if (panel === 'terminal') {
      this.pushRoute({ id: this.nextRouteId(), kind: 'terminal', hostId, projectPath });
      return;
    }
    const project = this.store.projectFor(hostId, projectPath);
    const projectName = project?.name ?? (projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? projectPath);
    this.pushRoute({
      id: this.nextRouteId(),
      kind: 'project_panel',
      hostId,
      projectPath,
      projectName,
      projectPanelKind: panel,
    });
  }

  private switchToUsageForHost(hostId: string): void {
    this.clearRoutes();
    this.store.pickComputer(hostId);
    this.switchToTab(3);
  }

  private hasConnectedHost(): boolean {
    return this.store.hosts.some((h: HostSummary) => this.store.isHostConnected(h.id));
  }

  private dockTabs(): DockTab[] {
    return [
      { index: 0, icon: 'sessions', label: this.strings().tabSessions },
      { index: 1, icon: 'artifacts', label: this.strings().tabArtifacts },
      { index: 2, icon: 'routines', label: this.strings().tabRoutines },
      { index: 3, icon: 'usage', label: this.strings().tabUsage },
    ];
  }

  // Room the tab pages keep clear below their last row for the floating dock (single-applied inset).
  private dockSpace(includeRequestBar: boolean = false): number {
    return computeDockContentClearance(
      this.bottomInset,
      includeRequestBar ? this.store.requestBarHeight : 0,
      this.systemBottomInset,
      this.navIndicatorInset,
    );
  }

  private requestBarBottomMargin(): number {
    return computeRequestBarBottomOffset(
      this.bottomInset,
      this.systemBottomInset,
      this.navIndicatorInset,
    );
  }

  private hdsTabBarBottomMargin(): number {
    return computeHdsTabBarBottomMargin(this.bottomInset, this.systemBottomInset, this.navIndicatorInset);
  }

  private toastBottomOffset(): number {
    const top = this.topRoute();
    if (top?.kind === 'session' || top?.kind === 'bot' || top?.kind === 'bot_chat' || top?.kind === 'bot_hub') {
      return 116 + this.bottomInset;
    }
    if (top === undefined) return 90 + this.store.requestBarHeight + this.bottomInset;
    return 90 + this.bottomInset;
  }

  private accountId(): string {
    return this.account.status === 'signedIn' ? (this.account.reading?.account.id ?? '') : '';
  }

  private accountInitial(): string {
    const profile = this.account.reading?.account;
    return (profile?.name || profile?.email || '').trim().slice(0, 1).toUpperCase();
  }

  private accountAvatarUrl(): string {
    return this.account.reading?.account.avatarUrl ?? '';
  }

  private usageRefreshing(): boolean {
    return this.usageBusy || this.store.usageLimitsBusy || this.store.usage?.syncing === true;
  }

  aboutToAppear(): void {
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
    const font = this.getUIContext().getFont();
    font.registerFont({ familyName: SERIF_FONT_FAMILY, familySrc: $rawfile('fonts/frost_ui_serif.ttf') });
    font.registerFont({ familyName: MONO_FONT_FAMILY, familySrc: $rawfile('fonts/jetbrains_mono.ttf') });
    themeStore.attachUIContext(this.getUIContext());
    themeStore.initialize();
    this.store.deviceCache = deviceCache() ?? null;
    this.store.attachBotAvatarImages(botAvatarImageStore);
    this.store.attachArtifactTitles(artifactTitles);
    this.store.onHostConnected = (hostId: string): void => {
      void themeStore.refresh(this.store, hostId);
    };
    this.themeEventUnsub = this.store.onHostEvent((hostId: string, ev: HostWireEvent): void => {
      themeStore.handleHostWireEvent(this.store, hostId, ev.type, ev.raw);
      if (this.store.allowsHostSound(hostId, ev)) {
        notificationController.handleHostSoundEvent(ev.type, ev.raw, SUBSCRIPTION_DATES && ev.type === 'host:attention' ? {
          hostId, hostName: this.store.hostById(hostId)?.name ?? '', agents: this.store.hostRichAgents(hostId),
          choices: this.store.hostNotificationsByHost[hostId]?.choices,
          language: this.strings().language,
        } : undefined);
      }
    });
    this.store.onSessionCardChange = (freshHost?: string): void => {
      updateSessionCard(this.store, freshHost);
      if (this.editCard !== null) {
        if (sessionCardFeed.belongsTo(this.editCard.owner)) this.editOptions = cardOptions(this.store, this.editCard);
        else this.closeCardEditor();
      }
      if (this.linkHostsReady) this.consumeDeepLink();
    };
    this.store.cardOwner = (): number => sessionCardFeed.generation;
    this.store.onCardProjects = (id: string): void => {
      sessionCardFeed.receivedProjects(id);
      this.store.onSessionCardChange?.();
    };
    this.store.onCardBots = (id: string): void => {
      sessionCardFeed.receivedBots(id);
      this.store.onSessionCardChange?.();
    };
    this.store.onCardUsage = (): void => { void readCardUsage(this.store); };
    this.store.onCardRead = (id: string, method: string, params: Object | null) =>
      sessionCardFeed.pageRead(id, method, params);
    notificationController.onDetailsChanged = (): void => this.store.onSessionCardChange?.();
    this.store.onNotificationStateChanged = (
      items: NeedItem[],
      pendingPairingCount: number,
      pairingSummary: PairingQueueNotificationSummary | null,
      foreground: boolean,
      activeSessionId: string | null,
    ): void => {
      const lang = resolveLanguage(this.store.languagePreference, this.systemLanguage);
      void notificationController.syncWaitingItems(items, pendingPairingCount, foreground, lang, activeSessionId,
        (notice: PublishedNotice): boolean => this.store.waitsKnown(notice, items));
      this.tellGoneRequest();
      void notificationController.syncPairingRequestNotification(pairingSummary, foreground, lang);
    };
    this.store.onTurnCompleted = (
      ev: AppTurnCompletedEvent,
      foreground: boolean,
      activeSessionId: string | null,
    ): void => {
      const quiet = ev.notice !== undefined && isQuietTurnNotice(ev.notice);
      if (!quiet && foreground && activeSessionId !== null && ev.sessionId === activeSessionId) {
        return;
      }
      const lang = resolveLanguage(this.store.languagePreference, this.systemLanguage);
      void notificationController.publishTurnEvent({
        hostId: ev.hostId,
        botHomeHostId: ev.botHomeHostId,
        hostName: ev.hostName,
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle,
        agentName: ev.agentName,
        summaryText: ev.summaryText,
        isError: ev.isError,
        notice: ev.notice,
        backgroundTasks: ev.backgroundTasks,
        isRoutine: ev.isRoutine,
        isSubtask: ev.isSubtask,
        isBot: ev.isBot,
        botId: ev.botId,
        botName: ev.botName,
        chatId: ev.chatId,
        requestId: ev.requestId,
        deliverableCount: ev.deliverableCount,
        primaryDeliverable: ev.primaryDeliverable,
        supportsPersonalAgent: ev.supportsPersonalAgent,
        sessionOrigin: ev.sessionOrigin,
        parentId: ev.parentId,
        soundScenario: ev.soundScenario,
        routineId: ev.routineId,
      }, lang);
    };
    this.store.loadAppearance();
    this.store.onServerChosen = (): void => {
      instanceStore.markServerChosen();
    };
    this.store.isOfficialRelayAllowedByPolicy = (): boolean => {
      return instanceStore.activePolicy().allowOfficialRelay;
    };
    // Computers belong to the user's own service. From a company server, show the way back to it.
    this.store.onAddComputerRefused = (): boolean => {
      if (this.isGated()) {
        return true;
      }
      if (!instanceStore.activePolicy().isPrivateInstance) {
        return false;
      }
      this.computerPickerOpen = true;
      return true;
    };
    instanceStore.onInstanceSwitched = (): void => {
      // The next server may have no computers, which must not bring the first run back.
      if (!this.store.showsOnboarding) {
        this.store.finishOnboarding();
      }
      // Clear stale host/session/bot routes belonging to the previous server instance.
      const keepSettings = this.topRoute()?.kind === 'settings';
      this.navStack = keepSettings ? this.navStack.filter((r: NavRoute): boolean => r.kind === 'settings') : [];
      this.activeBotId = '';
      this.activeBotHostId = '';
      this.workbenchOpen = false;
      this.workbenchTarget = null;
      this.hostsRemoteAccessHostId = '';
      const restoring = this.store.handleInstanceSwitched(deviceCache() ?? null);
      this.switchingHosts = restoring;
      void restoring.then((): void => {
        if (this.switchingHosts !== restoring) return;
        this.switchingHosts = null;
        this.resumeShortcut();
      });
      this.consumePairingLink();
      this.consumeSystemShare();
    };
    if (instanceStore.activePolicy().isPrivateInstance) {
      this.store.finishOnboarding();
    }
    this.onInstanceStateChanged();
    this.onTeamsChanged();
    this.syncStatusBar();
    this.store.setDesktopLocked(this.security.locked);
    this.syncHostForeground();
    this.syncActiveMainTab();
    this.syncHostNetwork();
    this.syncHostAccount();
    if (this.hasActiveDemoLaunch()) {
      this.applyDemoLaunch();
      return;
    }
    // Before the computers connect, or the first to come online would find nothing to send.
    this.store.loadOfflineBotShares();
    void this.restoreHostsForLinks();
    this.consumePairingLink();
    this.consumeDeepLink();
    this.consumeTeamInvite();
    this.consumeNotificationAction();
    this.consumeSystemShare();
    this.store.syncNotificationsNow();
    if (this.demoLaunchJson.length === 0 &&
      (!TEAM_INSTANCES || (!this.store.showsOnboarding && instanceStore.activePolicy().allowPublicUpdateCheck))) {
      void appUpdateStore.checkForUpdates(false, false);
    }
    setTimeout(() => {
      this.shellReady = true;
    }, 80);
  }

  private hasActiveDemoLaunch(): boolean {
    if (this.demoLaunchJson.length === 0) return false;
    try {
      const cfg = JSON.parse(this.demoLaunchJson) as DemoLaunchConfig;
      return cfg !== null && cfg.enabled === true;
    } catch {
      return false;
    }
  }

  private switchToDetachedDemoStore(): AppStore {
    if (this.themeEventUnsub !== null) {
      this.themeEventUnsub();
      this.themeEventUnsub = null;
    }
    this.store.onHostConnected = null;
    this.store.onNotificationStateChanged = null;
    this.store.onTurnCompleted = null;
    this.store.closeConnections();
    const demoStore = new AppStore();
    demoStore.demoOnly = true;
    demoStore.deviceCache = null;
    this.store = demoStore;
    return demoStore;
  }

  aboutToDisappear(): void {
    this.teamFlows?.close();
    if (this.themeEventUnsub !== null) {
      this.themeEventUnsub();
      this.themeEventUnsub = null;
    }
    this.store.onHostConnected = null;
    this.store.onSessionCardChange = null;
    this.store.cardOwner = null;
    this.store.onCardProjects = null;
    this.store.onCardBots = null;
    this.store.onCardUsage = null;
    this.store.onCardRead = null;
    notificationController.onDetailsChanged = null;
    this.store.onNotificationStateChanged = null;
    this.store.onTurnCompleted = null;
    this.store.onServerChosen = null;
    this.store.isOfficialRelayAllowedByPolicy = null;
    this.store.onAddComputerRefused = null;
    instanceStore.onInstanceSwitched = null;
    this.store.closeConnections();
  }

  private async restoreHostsForLinks(): Promise<void> {
    await this.store.restoreHosts();
    this.linkHostsReady = true;
    this.consumeDeepLink();
  }

  syncHostForeground(): void {
    this.store.setForeground(this.hostForeground);
    this.teamFlows?.setInFront(this.hostForeground);
    if (this.hostForeground) this.resumeShortcut();
  }

  onMainTabChanged(): void {
    this.cancelWaitingCard();
    this.syncActiveMainTab();
  }

  onNavStackChanged(): void {
    this.newSessionRoutesChanged();
    this.syncRequestPlace();
  }

  cancelWaitingCard(): void {
    if (this.waitingCardLink && this.pendingDeepLink === this.waitingCardLink) this.pendingDeepLink = '';
    this.waitingCardLink = '';
  }

  syncActiveMainTab(): void {
    const active = (!this.splashActive && !this.security.locked) ? this.currentTab : -1;
    AppStorage.setOrCreate<number>(BOT_AVATAR_ACTIVE_TAB_KEY, active);
    this.syncRequestPlace();
  }

  /** Home, a project, Overview or an item of it came up, also on the way back: what waits is read again. */
  syncRequestPlace(): void {
    const top = this.topRoute();
    const kind: string = top !== undefined ? top.kind : (this.currentTab === 0 ? 'home' : '');
    const shows = kind === 'home' || kind === 'project' || kind === 'overview' || kind === 'overview_detail';
    const place = shows ? `${kind}:${top?.id ?? 0}` : '';
    if (place === this.requestPlace) return;
    this.requestPlace = place;
    if (place.length > 0) this.store.requestsCameUp();
  }

  syncHostNetwork(): void {
    this.store.setNetworkCost(this.hostNetworkCost);
    const known = this.hostNetwork.length > 0 && !this.hostNetwork.endsWith(':');
    this.store.networkChanged(known ? this.hostNetwork.endsWith(':cellular') : null);
  }

  syncHostNetworkCost(): void {
    this.store.setNetworkCost(this.hostNetworkCost);
  }

  syncHostAccount(): void {
    if (this.editCard && !sessionCardFeed.belongsTo(this.editCard.owner)) this.closeCardEditor();
    for (const route of this.navStack) {
      const owner = route.reportDraft?.owner ?? route.reportReceipt?.owner;
      if (owner && (owner.generation !== accountSession.sessionGeneration || owner.scope !== accountScopeKey())) {
        route.reportDraft = undefined;
        route.reportReceipt = undefined;
      }
    }
    const draftRevision = this.store.newDraftRevision;
    this.store.accountChanged();
    if (draftRevision !== this.store.newDraftRevision) {
      this.navStack = this.navStack.filter((route: NavRoute): boolean => route.kind !== 'create' || !!route.shareId);
    }
    this.consumeSystemShare();
    if (this.linkHostsReady) this.consumeDeepLink();
    const accountId = accountSession.state.reading?.account.id ?? '';
    if (this.teamFlowAccountId.length > 0 && accountId.length > 0 && this.teamFlowAccountId !== accountId) {
      this.teamFlows?.close();
    }
  }

  syncSystemLanguage(): void {
    this.store.onSystemLanguageChanged();
  }

  private lockReadWarningShown: boolean = false;

  onSecurityChange(): void {
    this.store.setDesktopLocked(this.security.locked);
    if (this.security.locked || !this.security.readFailed) {
      this.lockReadWarningShown = false;
    } else if (!this.lockReadWarningShown) {
      this.lockReadWarningShown = true;
      this.store.showToast(yuyuSecurityText(this.strings().language).lockReadFailed, '', undefined, 'alert');
    }
    this.store.onSessionCardChange?.();
    if (this.security.locked) this.shareInbox = [];
    this.syncActiveMainTab();
    this.teamFlows?.update();
    if (!this.security.locked) {
      this.consumePairingLink();
      this.consumeDeepLink();
      this.consumeTeamInvite();
      this.consumeNotificationAction();
      this.consumeSystemShare();
    }
  }

  private lastDemoSeq: number = 0;
  private dismissedCertAlertAtMs: number = 0;

  private openCertVerifyOverlay(origin: string, autoProbe: boolean, isReverify: boolean): void {
    this.certOverlayOrigin = origin;
    this.certOverlayAutoProbe = autoProbe;
    this.certOverlayReverify = isReverify;
    this.certOverlayOpen = true;
    this.teamFlows?.update();
  }

  onInstanceStateChanged(): void {
    if (!TEAM_INSTANCES) {
      return;
    }
    if (this.teamFlowServerId.length > 0 && this.teamFlowServerId !== this.instanceState.activeId) {
      this.teamFlowServerId = '';
      this.teamFlows?.close();
    }
    if (this.isGated()) {
      // Whatever server comes next, the first run is not what this device was in.
      this.store.finishOnboarding();
    }
    if (!this.isGated() && this.linkHostsReady) this.consumeDeepLink();
    this.consumeSystemShare();
    const alert = this.instanceState.certAlert;
    if (alert === null) {
      this.dismissedCertAlertAtMs = 0;
      this.teamFlows?.update();
      this.consumeTeamInvite();
      return;
    }
    if (!this.certOverlayOpen && alert.detectedAtMs !== this.dismissedCertAlertAtMs) {
      this.openCertVerifyOverlay(alert.origin, true, true);
    }
  }

  onTeamsChanged(): void {
    this.teamFlows?.update();
    if (this.teamInFrontId().length > 0 && this.store.showsOnboarding) {
      // Whoever is in a team is not new here, also without a computer.
      this.store.finishOnboarding();
    }
    const isGone = (route: NavRoute): boolean =>
      route.kind === 'team_page' && teamForPage(this.teamState, route.teamId ?? '') === null;
    if (this.navStack.some(isGone)) {
      this.navStack = this.navStack.filter((route: NavRoute): boolean => !isGone(route));
    }
  }

  applyDemoLaunch(): void {
    if (this.demoLaunchJson.length === 0) return;
    let cfg: DemoLaunchConfig | null = null;
    try {
      cfg = JSON.parse(this.demoLaunchJson) as DemoLaunchConfig;
    } catch {
      return;
    }
    if (cfg === null || !cfg.enabled || cfg.seq === this.lastDemoSeq) return;
    this.lastDemoSeq = cfg.seq;
    this.splashActive = false;
    this.shellReady = true;

    const demoStore = this.switchToDetachedDemoStore();
    if (cfg.lang === 'zh-CN' || cfg.lang === 'en') {
      demoStore.setLanguagePreference(cfg.lang);
    }
    if (cfg.theme === 'light' || cfg.theme === 'dark') {
      demoStore.setThemePreference(cfg.theme);
    }
    if (cfg.textSize !== undefined && cfg.textSize >= 0 && cfg.textSize <= 6) {
      demoStore.pinTextSize(cfg.textSize);
    }
    if (cfg.onboarding !== undefined && cfg.onboarding.length > 0) {
      this.clearRoutes();
      demoStore.resetForDemoOnboarding();
      this.demoOnboardingStep = cfg.onboarding;
      this.syncStatusBar();
      return;
    }

    this.demoOnboardingStep = '';
    this.demoPinSessionId = '';
    const targetRoute = cfg.route ?? '';
    const targetThemeId = cfg.themeId ?? '';

    if (targetRoute.startsWith('pin_')) {
      demoStore.loadGlobalPinDemoHosts();
      if (targetThemeId.length > 0) {
        setTimeout((): void => {
          themeStore.selectTheme(targetThemeId);
          this.syncStatusBar();
        }, 150);
      }
      setTimeout((): void => {
        this.navigateToDemoRoute(targetRoute);
      }, 320);
      this.syncStatusBar();
      return;
    }

    demoStore.loadDemoHosts();

    if (targetThemeId.length > 0) {
      setTimeout((): void => {
        themeStore.selectTheme(targetThemeId);
        this.syncStatusBar();
      }, 150);
    }
    if (targetRoute.length > 0) {
      setTimeout((): void => {
        this.navigateToDemoRoute(targetRoute);
      }, 220);
    }
    this.syncStatusBar();
  }

  private navigateToDemoRoute(route: string): void {
    this.clearRoutes();
    if (IOS_PARITY_UI) {
      this.demoParts = route === 'parity-parts';
      if (this.demoParts) return;
    }
    if (route === 'pin_by_computer') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('drilldown');
      this.demoPinSessionId = '';
      this.switchToTab(0);
      return;
    }
    if (route === 'pin_flat') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('flat');
      this.store.setHomeProjectStyle('drilldown');
      this.demoPinSessionId = '';
      this.switchToTab(0);
      return;
    }
    if (route === 'pin_one') {
      this.store.pickComputer(PIN_DEMO_MAC_ID);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('drilldown');
      this.demoPinSessionId = '';
      this.switchToTab(0);
      return;
    }
    if (route === 'pin_tree') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('tree');
      this.demoPinSessionId = '';
      this.switchToTab(0);
      return;
    }
    if (route === 'pin_menu_modern') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('drilldown');
      this.switchToTab(0);
      setTimeout((): void => { this.demoPinSessionId = PIN_DEMO_RELEASE_SESSION_ID; }, 160);
      return;
    }
    if (route === 'pin_menu_legacy') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('drilldown');
      this.switchToTab(0);
      setTimeout((): void => { this.demoPinSessionId = PIN_DEMO_LEGACY_SESSION_ID; }, 160);
      return;
    }
    if (route === 'pin_session') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.openSessionInStack(PIN_DEMO_RELEASE_SESSION_ID);
      return;
    }
    if (route === 'home') {
      this.switchToTab(0);
      return;
    }
    if (route === 'project') {
      this.openProject(DEMO_MAC_HOST_ID, DEMO_PROJECT_HARMONY);
      return;
    }
    if (route === 'artifacts') {
      this.switchToTab(1);
      return;
    }
    if (route === 'routines') {
      this.switchToTab(2);
      return;
    }
    if (route === 'usage') {
      this.switchToTab(3);
      return;
    }
    if (route === 'new_session') {
      this.openNewSession(DEMO_MAC_HOST_ID, DEMO_PROJECT_HARMONY);
      return;
    }
    if (route === 'session') {
      this.openSessionInStack(DEMO_HERO_SESSION_ID);
      return;
    }
    if (route === 'session_reply') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sess-usage-ranges`);
      return;
    }
    if (route === 'workbench') {
      this.openSessionInStack(DEMO_HERO_SESSION_ID);
      setTimeout((): void => this.openSessionWorkbenchTarget(null), 260);
      return;
    }
    if (route === 'swarm') {
      this.openSessionInStack(DEMO_HERO_SESSION_ID);
      setTimeout((): void => this.openSessionWorkbenchTarget({ kind: 'swarm' }), 260);
      return;
    }
    if (route === 'swarm_done') {
      this.openSessionInStack(DEMO_SWARM_DONE_SESSION_ID);
      setTimeout((): void => this.openSessionWorkbenchTarget({ kind: 'swarm' }), 260);
      return;
    }
    if (route === 'swarm_done_closed') {
      this.openSessionInStack(DEMO_SWARM_DONE_SESSION_ID);
      return;
    }
    if (route === 'files') {
      this.openSessionInStack(DEMO_HERO_SESSION_ID);
      setTimeout((): void => this.openSessionWorkbenchTarget({ kind: 'files' }), 260);
      return;
    }
    if (route === 'bot') {
      this.openBot(DEMO_MAC_HOST_ID, DEMO_BOT_PRIMARY_ID);
      return;
    }
    if (route === 'bot_panel') {
      this.openBotPanel(DEMO_MAC_HOST_ID, DEMO_BOT_PRIMARY_ID, 'tasks');
      return;
    }
    if (route === 'bot_settings') {
      this.openBotSettings(DEMO_MAC_HOST_ID, DEMO_BOT_PRIMARY_ID, 'brain');
      return;
    }
    if (route === 'market') {
      this.pushRoute({ id: this.nextRouteId(), kind: 'market', hostId: DEMO_MAC_HOST_ID });
      return;
    }
    if (route === 'hosts') {
      this.openHosts();
      return;
    }
    if (route === 'host_view') {
      this.openHostView(DEMO_MAC_HOST_ID);
      return;
    }
    if (route === 'remote_access') {
      this.openHostManage(DEMO_MAC_HOST_ID, 'remoteAccess');
      return;
    }
    if (route === 'providers') {
      this.openHostManage(DEMO_MAC_HOST_ID, 'providers');
      return;
    }
    if (route === 'ssh') {
      this.openHostManage(DEMO_MAC_HOST_ID, 'ssh');
      return;
    }
    if (route === 'sync') {
      this.openHostManage(DEMO_MAC_HOST_ID, 'sync');
      return;
    }
    if (route === 'settings') {
      this.openSettings('none');
      return;
    }
    if (route === 'appearance') {
      this.openSettings('appearance');
      return;
    }
    if (route === 'theme_library') {
      this.openSettings('themeLibrary');
      return;
    }
    if (route === 'overview') {
      this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
      return;
    }
    if (route === 'sub_home_tree') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('tree');
      this.store.ensureHomeProjectExpanded(DEMO_MAC_HOST_ID, DEMO_PROJECT_HARMONY);
      this.switchToTab(0);
      return;
    }
    if (route === 'sub_home_list') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('tree');
      this.store.ensureHomeProjectExpanded(DEMO_MAC_HOST_ID, DEMO_PROJECT_HARMONY);
      this.switchToTab(0);
      setTimeout((): void => { this.store.openSubagentList(DEMO_SUBAGENT_PARENT_ID); }, 280);
      return;
    }
    if (route === 'sub_home_list_finished') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('tree');
      this.store.ensureHomeProjectExpanded(DEMO_MAC_HOST_ID, DEMO_PROJECT_HARMONY);
      this.store.setShowFinishedSubagents(true);
      this.switchToTab(0);
      setTimeout((): void => { this.store.openSubagentList(DEMO_SUBAGENT_PARENT_ID); }, 280);
      return;
    }
    if (route === 'sub_home_list_40') {
      this.store.pickComputer(null);
      this.store.setHomeProjectLayout('computer');
      this.store.setHomeProjectStyle('tree');
      this.store.setShowFinishedSubagents(true);
      this.switchToTab(0);
      setTimeout((): void => { this.store.openSubagentList(DEMO_SUBAGENT_MANY_ID); }, 280);
      return;
    }
    if (route === 'sub_thread') {
      this.openSessionInStack(DEMO_SUBAGENT_PARENT_ID);
      return;
    }
    if (route === 'sub_page') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-plan-search`);
      return;
    }
    if (route === 'sub_page_info') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-plan-search`);
      setTimeout((): void => this.triggerSessionAction('sessionInfo'), 320);
      return;
    }
    if (route === 'sub_page_waiting') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-check-readme`);
      return;
    }
    if (route === 'sub_page_done') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-compare-api`);
      return;
    }
    if (route === 'sub_page_first_reply') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-just-started`);
      return;
    }
    if (route === 'sub_page_no_model') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-no-model`);
      return;
    }
    if (route === 'sub_page_full') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-review-utils`);
      return;
    }
    if (route === 'sub_page_gateway') {
      this.openSessionInStack(`${DEMO_MAC_HOST_ID}/sub-gw-opencode`);
      return;
    }
    if (route === 'sub_gateway_thread') {
      this.openSessionInStack(DEMO_SUBAGENT_GATEWAY_ID);
      return;
    }
    if (route === 'sub_subs') {
      this.openSessionInStack(DEMO_SUBAGENT_PARENT_ID);
      setTimeout((): void => this.openSubSessionPage(DEMO_SUBAGENT_PARENT_ID, 'subSessions'), 260);
      return;
    }
    if (route === 'sub_board') {
      this.openSessionInStack(DEMO_SUBAGENT_PARENT_ID);
      setTimeout((): void => this.openSessionWorkbenchTarget({ kind: 'board' }), 260);
      return;
    }
    if (route === 'team_unsupported') {
      this.teamUnsupportedTarget = 'team';
      return;
    }
  }

  consumePairingLink(): void {
    if (this.security.locked) return;
    // A link opened while in a company server waits until the user is back in the official service.
    if (this.isGated() || instanceStore.activePolicy().isPrivateInstance) return;
    if (this.pendingPairingLink.length > 0) {
      const link = this.pendingPairingLink;
      this.pendingPairingLink = '';
      this.store.openPairingSheet();
      void this.store.submitPairingLink(link);
    }
  }

  private qualifyDeepLinkSessionId(hostId?: string, sessionId?: string): string {
    if (sessionId === undefined || sessionId.length === 0) return '';
    if (sessionId.includes('/')) return sessionId;
    if (hostId !== undefined && hostId.length > 0) return `${hostId}/${sessionId}`;
    return sessionId;
  }

  private parsePendingEnvelope(raw: string): SessionCardLink | null {
    if (raw.length === 0) return null;
    try {
      const parsed = JSON.parse(raw) as PendingDeepLinkEnvelope;
      return parsed !== undefined && parsed !== null && parsed.link !== undefined ? parsed.link : null;
    } catch {
      return null;
    }
  }

  private resumeShortcut(): void {
    if (this.parsePendingEnvelope(this.pendingDeepLink)?.fromShortcut) this.consumeDeepLink();
  }

  private closeCardEditor(): void {
    this.cardPickRevision++;
    this.editCard = null;
    this.editOptions = [];
  }

  private async openCardEditor(formId: string, owner: number, raw: string): Promise<void> {
    if (this.editingLink === raw) return;
    this.editingLink = raw;
    const editor = await cardEditor(formId, owner);
    if (this.editingLink !== raw) return;
    this.editingLink = '';
    if (this.pendingDeepLink !== raw || this.security.locked || this.isGated()) return;
    this.waitingCardLink = '';
    this.pendingDeepLink = '';
    if (!editor || !sessionCardFeed.belongsTo(owner)) return;
    this.editOptions = cardOptions(this.store, editor);
    this.cardPickRevision++;
    this.editCard = editor;
  }

  private async pickCardOption(id: string): Promise<void> {
    const editor = this.editCard;
    if (!editor || this.security.locked) return;
    const revision = ++this.cardPickRevision;
    const current = (): boolean => revision === this.cardPickRevision && !this.security.locked;
    const saved = await chooseCard(editor, id, current);
    if (!current()) return;
    if (saved) this.closeCardEditor();
    else this.store.showToast(sessionCardText(this.strings().language === 'zh-CN').saveFailed);
  }

  consumeDeepLink(): void {
    if (this.security.locked || this.pendingDeepLink.length === 0) return;
    const link = this.parsePendingEnvelope(this.pendingDeepLink);
    this.waitingCardLink = link?.cardOwner !== undefined ? this.pendingDeepLink : '';
    if (link?.fromShortcut && (!this.hostForeground || securityLock.isLocked || this.switchingHosts !== null)) return;
    if ((link?.kind === 'marketplace' || link?.fromShortcut || link?.cardOwner !== undefined) &&
      (!this.linkHostsReady || this.account.status === 'loading' ||
      this.splashActive || this.isGated())) return;
    if (link?.fromShortcut && instanceStore.activePolicy().isPrivateInstance) {
      this.pendingDeepLink = '';
      this.store.showToast(yuyuInstanceCopy(this.strings().language).shortcutOfficialOnly);
      return;
    }
    if (link?.cardOwner !== undefined) {
      const target = sessionCardFeed.destination(link, this.store.sessionCardHosts(), this.store.sessions,
        this.strings().language);
      if (target === null) return;
      if (target.editFormId) {
        void this.openCardEditor(target.editFormId, link.cardOwner, this.pendingDeepLink);
        return;
      }
      this.waitingCardLink = '';
      this.pendingDeepLink = '';
      this.store.dropArtifactLink();
      this.clearRoutes();
      this.switchToTab(0);
      const retryHost = target.retryHostId;
      if (retryHost) {
        const owner = link.cardOwner;
        const retry = (): void => {
          if (sessionCardFeed.belongsTo(owner) && !this.security.locked && !securityLock.isLocked) {
            this.store.retryCardList(retryHost);
          }
        };
        if (target.notice) this.store.showToast(target.notice, sessionCardText(this.strings().language === 'zh-CN').retry, retry);
        else retry();
      } else if (target.usage && target.hostId) this.switchToUsageForHost(target.hostId);
      else if (target.usage) this.switchToTab(3);
      else if (target.overview) this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
      else if (target.projectPath && target.hostId) this.openProject(target.hostId, target.projectPath);
      else if (target.botId && target.hostId) this.openBotChat(target.hostId, target.botId);
      else if (target.sessionId) this.openSessionWithExternalPlan(target.sessionId);
      else if (target.notice) this.store.showToast(target.notice);
      return;
    }
    this.pendingDeepLink = '';
    if (link === null) return;
    this.routeExternalDeepLink(link);
  }

  consumeNotificationAction(): void {
    if (this.security.locked || this.pendingNotificationAction.length === 0) return;
    const raw = this.pendingNotificationAction;
    this.pendingNotificationAction = '';
    const press = resolvePendingPressEnvelope(raw, securityLock.nowMs());
    if (press !== undefined) {
      void this.handleNoticePress(press);
      return;
    }
    // Pre-upgrade envelopes without a NoticeSubjects press only open the session.
    const link = this.parsePendingEnvelope(raw);
    if (link !== null) {
      const fullId = this.qualifyDeepLinkSessionId(link.hostId, link.sessionId);
      if (fullId.length > 0) this.openSessionWithExternalPlan(fullId, link.entryId ?? '');
      else this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
    }
  }

  private sessionCreated(route: NavRoute, id: string): void {
    if (route.shareId) {
      if (this.topRoute()?.id !== route.id || this.isGated() || this.inboxOwner !== shareOwner()) return;
      if (this.security.locked || securityLock.isLocked) {
        this.pendingShareSession = { routeId: route.id, sessionId: id };
        return;
      }
      this.shareInbox = pendingShares();
    }
    this.navStack = this.navStack.slice(0, -1);
    this.openSessionInStack(id);
  }

  consumeSystemShare(): void {
    const owner = shareOwner();
    if (this.inboxOwner !== owner) {
      this.inboxOwner = owner;
      this.restoredInbox = false;
      this.busyShareId = '';
      this.pendingShareSession = undefined;
      if (this.shareView.error !== 'login') this.shareIntake.reset();
      if (this.navStack.some((r: NavRoute): boolean => !!r.shareId)) {
        this.navStack = this.navStack.filter((r: NavRoute): boolean => !r.shareId);
      }
    }
    if (this.security.locked || securityLock.isLocked || this.isGated()) {
      this.shareInbox = [];
      return;
    }
    this.shareInbox = owner ? pendingShares() : [];
    const raw = this.pendingSystemShare;
    let arrival: ShareArrival | undefined;
    if (raw) {
      try { arrival = JSON.parse(raw) as ShareArrival; } catch { /* Nothing to show. */ }
    }
    // Only an empty sign-in notice can cross an account boundary.
    const loginNotice = arrival?.error === 'login' && !arrival.owner && arrival.payload === null;
    if (!owner && !loginNotice) return;
    const destination = this.pendingShareSession;
    if (destination) {
      this.pendingShareSession = undefined;
      const route = this.topRoute();
      if (route?.shareId && route.id === destination.routeId) this.sessionCreated(route, destination.sessionId);
    }
    if (raw) {
      this.restoredInbox = true;
      this.pendingSystemShare = '';
      if (arrival && (loginNotice || arrival.owner === owner)) this.shareIntake.arrived(arrival);
    } else if (!this.restoredInbox) {
      this.restoredInbox = true;
      if (this.shareInbox.length) this.resumeShare(this.shareInbox[this.shareInbox.length - 1].payload.id);
    }
  }

  private savedShare(id: string): PendingSystemShare | undefined {
    return pendingShares().find((item: PendingSystemShare): boolean => item.payload.id === id);
  }

  private changeShareAgent(route: NavRoute, agentId: string): boolean {
    if (!route.shareId || this.topRoute()?.id !== route.id || this.shareView.open ||
      this.security.locked || securityLock.isLocked || this.isGated()) return false;
    const item = this.store.shareTarget(route.shareId, route.hostId ?? '', route.projectPath ?? '');
    if (!item || item.owner !== shareOwner()) return false;
    const agentAccountId = this.store.sessionLoginId(item.hostId, agentId);
    return (item.agentId === agentId && item.agentAccountId === agentAccountId) ||
      savePendingShare({ owner: item.owner, payload: item.payload, note: item.note, newSession: true,
        hostId: item.hostId, projectPath: item.projectPath, agentId, agentAccountId });
  }

  private resumeShare(id: string, hostId?: string, path?: string): void {
    const item = this.savedShare(id);
    if (!item || this.shareView.open || this.security.locked || securityLock.isLocked || this.isGated()) return;
    if (hostId !== undefined) {
      if (this.topRoute()?.shareId !== id || !savePendingShare({ owner: item.owner, payload: item.payload,
        note: item.note, newSession: true, hostId, projectPath: path ?? '',
        agentId: hostId === item.hostId ? item.agentId : undefined,
        agentAccountId: hostId === item.hostId ? item.agentAccountId : undefined })) return;
      this.popRoute();
    }
    this.shareIntake.arrived({ seq: nextShareSequence(), owner: item.owner, loading: false, payload: item.payload });
  }

  private closeShare(ending: ShareEnding, id: string): void {
    if (id !== (this.shareView.payload?.id ?? '')) return;
    if (!this.shareIntake.close(ending)) return;
    if (id && ending === 'handed_over') {
      this.store.finishBotShare(id);
    } else if (id && (ending === 'drafted' || ending === 'discarded')) {
      if (removePendingShare(id, true) && ending === 'discarded') this.store.discardSharedDraft(id);
    }
    this.shareInbox = this.security.locked || this.isGated() ? [] : pendingShares();
  }

  private async openArtifactDeepLink(link: ExternalDeepLink): Promise<void> {
    if (link.hostId === undefined || link.artifactId === undefined) return;
    const homeId = link.hostId;
    const hostNameFor = (hId: string): string => this.store.hostById(hId)?.name ??
      (this.store.botTargetsByHost[homeId] ?? []).find((target): boolean => target.hostId === hId)?.name ?? '';
    let resolved = resolveArtifactDeepLinkTarget(
      link,
      this.store.artifacts,
      this.store.botRequests,
      this.store.bots,
      hostNameFor,
    );
    if (
      resolved !== null &&
      link.deliverableSourceHostId === undefined &&
      !resolved.foundDeliverableMetadata &&
      (link.requestId !== undefined || link.botId !== undefined) &&
      this.store.isHostConnected(link.hostId)
    ) {
      try {
        await this.store.refreshBots(link.hostId);
      } catch { /* proceed with available metadata */ }
      resolved = resolveArtifactDeepLinkTarget(
        link,
        this.store.artifacts,
        this.store.botRequests,
        this.store.bots,
        hostNameFor,
      );
    }
    if (resolved === null) return;
    this.openArtifactViewer(resolved.summary, '', false, '', resolved.openLatest, link.botId ?? '');
  }

  private routeExternalDeepLink(link: ExternalDeepLink): void {
    if (this.security.locked) return;
    if (link.fromShortcut) {
      if (link.kind === 'scan_pair') {
        if (!this.store.pairing.active) this.store.openPairingSheet();
        if (this.store.pairing.active && this.store.pairing.step === 'input') this.store.pairingScanRequested = true;
        return;
      }
      const top = this.topRoute();
      if (link.kind === 'new_session' && (top?.kind === 'create' ||
        (this.store.hosts.length === 0 && this.store.pairing.active))) return;
      if (link.kind === 'overview' && top?.kind === 'overview') return;
      // Show the empty page without persisting a server choice on behalf of an external caller.
      if ((link.kind === 'overview' || link.kind === 'usage') && this.store.showsOnboarding) {
        this.store.onboardingFinished = true;
      }
    }
    if (link.kind === 'marketplace') {
      if (!link.marketplaceAddress) {
        this.store.showToast(marketLinkNotice('invalid', this.strings().language));
        return;
      }
      const top = this.topRoute();
      if (top?.kind === 'market' && top.marketplaceAddress === link.marketplaceAddress) return;
      this.store.dropArtifactLink();
      const route: NavRoute = {
        id: this.nextRouteId(),
        kind: 'market',
        hostId: (top?.kind === 'market' ? top.hostId : undefined) ?? this.store.selectedHostId ?? '',
        marketplaceAddress: link.marketplaceAddress,
      };
      if (top?.kind === 'market') this.navStack = this.navStack.slice(0, -1).concat([route]);
      else this.pushRoute(route);
      if (this.store.showsOnboarding) this.store.showToast(marketLinkNotice('offline', this.strings().language));
      return;
    }
    this.store.dropArtifactLink();
    if (link.kind === 'notification_action') {
      const fullId = this.qualifyDeepLinkSessionId(link.hostId, link.sessionId);
      if (fullId.length > 0) this.openSessionWithExternalPlan(fullId, link.entryId ?? '');
      else this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
      return;
    }
    if (link.kind === 'team_unsupported') {
      this.teamUnsupportedTarget = link.teamTarget ?? 'team';
      return;
    }
    if (link.kind === 'artifact' && link.hostId !== undefined && link.artifactId !== undefined) {
      void this.openArtifactDeepLink(link);
      return;
    }
    if (link.kind === 'artifact' && link.rawUri !== undefined && link.rawUri.length > 0) {
      void this.openArtifactLink(link.rawUri);
      return;
    }
    if (link.kind === 'session') {
      const fullId = this.qualifyDeepLinkSessionId(link.hostId, link.sessionId);
      if (fullId.length > 0) {
        this.openSessionWithExternalPlan(fullId, link.entryId ?? '');
      }
      return;
    }
    if (link.kind === 'task' && link.hostId !== undefined && link.taskId !== undefined) {
      this.openTask(link.hostId, link.taskId);
      return;
    }
    if (link.kind === 'bot' && link.hostId !== undefined && link.botId !== undefined) {
      if (link.requestId !== undefined && link.requestId.length > 0) {
        const chatId = link.chatId ?? this.store.botDefaultChatId(link.hostId, link.botId);
        this.openBotResult(link.hostId, link.botId, chatId, link.requestId);
      } else if (link.chatId !== undefined && link.chatId.length > 0) {
        this.openBotChat(link.hostId, link.botId, link.chatId);
      } else {
        this.openBot(link.hostId, link.botId);
      }
      return;
    }
    if (link.kind === 'routine') {
      if (link.hostId !== undefined && link.routineId !== undefined) {
        this.openRoutine(link.hostId, link.routineId);
      } else {
        const fullId = this.qualifyDeepLinkSessionId(link.hostId, link.sessionId);
        if (fullId.length > 0) this.openSessionWithExternalPlan(fullId);
      }
      return;
    }
    if (link.kind === 'usage') {
      if (SUBSCRIPTION_DATES && link.hostId && link.agentId && this.store.hostById(link.hostId)) {
        this.openHostAgentDetail(link.hostId, link.agentId);
        return;
      }
      if (link.hostId !== undefined && link.hostId.length > 0) {
        this.switchToUsageForHost(link.hostId);
      } else {
        this.clearRoutes();
        this.switchToTab(3);
      }
      return;
    }
    if (link.kind === 'overview') {
      this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
      return;
    }
    if (link.kind === 'new_session') {
      this.openNewSession(link.hostId);
      return;
    }
    if (link.kind === 'pairing_requests') {
      if (this.store.frontPairingRequest !== null) {
        this.store.reopenPairingRequestSheet();
      } else {
        this.openHosts();
      }
    }
  }

  /** Does what a button of a notification says to the request it shows; otherwise its session opens. */
  private async handleNoticePress(press: NoticePress): Promise<void> {
    if (this.security.locked) return;
    const sessionId = press.sessionId;
    if (sessionId.length === 0) {
      this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
      return;
    }
    if (press.action === 'mute') {
      if (this.store.isHostConnected(sessionId.split('/')[0]) &&
        await this.store.toggleSessionMutedAction(sessionId, true, this.strings().language)) {
        return;
      }
      this.openSessionWithExternalPlan(sessionId, press.entryId);
      return;
    }
    const items = this.store.globalNeedItems();
    const target = noticedRequest(items, sessionId, press.requestId);
    if (target === undefined && (press.action === 'allow' || press.action === 'deny' || press.action === 'reply')) {
      this.tellIfGone(sessionId, press.requestId);
    }
    const asked = target?.hostOnline === true ? (target.request?.asks ?? target.request) : undefined;
    const entry = asked?.entry;
    if (press.action === 'allow' || press.action === 'deny') {
      const perm = asked?.kind === 'permission' ? entry?.permission : undefined;
      const prefs = notificationController.snapshot().prefs;
      // The request may have changed since the notification was posted, so recheck both rules here.
      const chosen = perm !== undefined ? notificationPermissionOption(perm, press.action, prefs) : undefined;
      const noticeAllows = perm !== undefined && (press.action === 'deny' || (
        !isDestructivePermission(perm) &&
        !botWorkEditMissing(target?.request, target?.kind === 'bot_work') &&
        permissionNotice(perm, target?.folder ?? '', this.strings().language === 'zh-CN').allowOnce
      ));
      if (perm !== undefined && chosen !== undefined && noticeAllows) {
        try {
          const result = await this.store.resolvePermissionOutcome(sessionId, perm.requestId, chosen.optionId);
          if (result.status === 'answered' || result.status === 'already_answered') return;
          if (result.error) this.store.showToast(result.error, '', undefined, 'alert', 4.5);
        } catch {
          // Fall through to open the session so the user can retry interactively.
        }
      }
    }
    if (press.action === 'reply' && press.optionIndex !== undefined && asked !== undefined &&
      (asked.kind !== 'questions' || entry?.question === undefined)) {
      this.store.showToast(systemTabletStrings(this.strings().language).notifChoiceChanged, '', undefined, 'alert');
    }
    if (press.action === 'reply' && asked?.kind === 'questions' && entry?.question !== undefined) {
      if (press.replyText.length > 0) {
        try {
          if (await this.store.submitTypedReply(sessionId, entry.question.requestId, press.replyText)) {
            return;
          }
        } catch {
          // Fall through to open the session with the reply preserved.
        }
      } else if (press.optionIndex !== undefined) {
        const choiceAnswer = noticeQuestionChoiceAnswer(press, entry.question);
        if (choiceAnswer !== undefined) {
          try {
            if (await this.store.submitNoticeAnswer(sessionId, entry.question.requestId, [choiceAnswer])) return;
          } catch {
            // Fall through to open the session so the user can retry interactively.
          }
        } else {
          this.store.showToast(systemTabletStrings(this.strings().language).notifChoiceChanged, '', undefined, 'alert');
        }
      }
    }
    this.openSessionWithExternalPlan(sessionId, press.entryId);
    if (press.replyText.length > 0) {
      const draft = this.store.draftText(sessionId);
      this.store.setDraft(sessionId, draft.length > 0 ? `${draft}\n${press.replyText}` : press.replyText);
    }
  }

  /** A button of a notification found its request gone, or the app has only just started and does not know yet. */
  private tellIfGone(sessionId: string, requestId: string): void {
    if (requestId.length === 0) return;
    this.noticeSessionId = sessionId;
    this.noticeRequestId = requestId;
    this.noticeAt = Date.now();
    this.tellGoneRequest();
  }

  private tellGoneRequest(): void {
    if (this.noticeRequestId.length === 0 || this.security.locked) return;
    const items = this.store.globalNeedItems();
    const waits = noticedRequest(items, this.noticeSessionId, this.noticeRequestId) !== undefined;
    if (!waits && Date.now() - this.noticeAt < NOTICE_ANSWER_MS) {
      const place: WaitingPlace = {
        hostIds: [this.noticeSessionId.substring(0, this.noticeSessionId.indexOf('/'))],
        sessionId: this.noticeSessionId,
      };
      if (!this.store.waitsKnown(place, items)) return;
      const lang = resolveLanguage(this.store.languagePreference, this.systemLanguage);
      this.store.showToast(systemTabletStrings(lang).notifRequestGone, '', undefined, 'alert');
    }
    this.noticeRequestId = '';
  }

  private stepAdjacentSession(delta: number): void {
    const list = this.store.sessions.filter((s: SessionSummary): boolean => s.archivedAt === undefined);
    if (list.length === 0) return;
    const currentId = this.store.activeSessionId;
    const idx = currentId !== null ? list.findIndex((s: SessionSummary): boolean => s.id === currentId) : -1;
    const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    this.openSessionInStack(list[nextIdx].id);
  }

  private handleHardwareKeyEvent(event: KeyEvent): boolean {
    if (this.security.locked || this.store.showsOnboarding) return false;
    if (this.demoParts && IOS_PARITY_UI) {
      const back = (): void => { this.onBackPress(); };
      return dispatchHardwareKeyShortcut(event, { onGoBack: back, onStopSession: back, onCloseOrLeave: back });
    }
    return dispatchHardwareKeyShortcut(event, {
      onNewSession: (): void => this.openNewSession(),
      onSearch: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'search' }),
      onOpenYou: (): void => this.openSettings(),
      onToggleSidebar: (): void => {
        if (!this.isSplitLayout()) return;
        if (this.layoutMetrics().canDockSidebar) {
          this.sidebarOpenWide = !this.sidebarOpenWide;
        } else {
          this.sidebarOpenCompact = !this.sidebarOpenCompact;
        }
      },
      onGoBack: (): void => { this.onBackPress(); },
      onToggleHelp: (): void => { this.showingShortcuts = !this.showingShortcuts; },
      onCloseOrLeave: (): void => {
        if (this.showingShortcuts) {
          this.showingShortcuts = false;
        } else if (this.phoneWorkbenchOpen) {
          this.phoneWorkbenchOpen = false;
        } else if (this.workbenchOpen) {
          this.workbenchOpen = false;
        } else {
          this.onBackPress();
        }
      },
      onPreviousSession: (): void => this.stepAdjacentSession(-1),
      onNextSession: (): void => this.stepAdjacentSession(1),
      onStopSession: (): void => {
        if (this.store.activeSessionId !== null) {
          void this.store.sessionAction(this.store.activeSessionId, 'cancel');
        }
      },
      onToggleFind: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('findInSession');
      },
      onJumpToMessage: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('outline');
      },
      onFocusComposer: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('focusComposer');
      },
      onToggleSideChat: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('sideChat');
      },
      onAddFiles: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('addFiles');
      },
      onOpenAttachMenu: (): void => {
        if (this.store.activeSessionId !== null) this.triggerSessionAction('commands');
      },
      onToggleTerminal: (): void => {
        if (this.store.activeSessionId !== null) this.openSessionWorkbenchTarget({ kind: 'terminal' });
      },
      onNewTerminal: (): void => {
        if (this.store.activeSessionId !== null) this.openSessionWorkbenchTarget({ kind: 'terminal' });
      },
      onAnswerRequest: (_digit: number): void => {
        if (!this.store.requestSheetOpen && this.store.globalNeedItems().length > 0) {
          this.store.openRequestSheet();
        }
      },
    });
  }

  @Builder
  private ActiveNavRoute(route: NavRoute) {
    if (route.kind === 'project' || route.kind === 'noProject') {
      ProjectPage({
        store: this.store,
        hostId: route.hostId ?? '',
        initialPath: route.kind === 'noProject' ? null : (route.projectPath ?? null),
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onSelectSession: (sid: string): void => this.openSessionInStack(sid),
        onNewSession: (hId: string, pPath: string | null): void => this.openNewSession(hId, pPath),
        onOpenPanel: (hId: string, pPath: string, panel: 'files' | 'terminal' | 'changes' | 'artifacts'): void =>
          this.openProjectPanel(hId, pPath, panel),
        onOpenWorktreeSettings: (hId: string, pPath: string, pName: string): void => {
          this.pushRoute({
            id: this.nextRouteId(),
            kind: 'worktreeSettings',
            hostId: hId,
            projectPath: pPath,
            projectName: pName,
          });
        },
        onOpenArchived: (hId: string, pPath: string | null): void => this.openArchived(hId, pPath),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenTask: (hId: string, tId: string): void => this.openTask(hId, tId),
        onOpenNewSubSession: (parentId: string): void => this.openSubSessionPage(parentId, 'newSubSession'),
      });
    } else if (route.kind === 'terminal') {
      SurfacesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        projectPath: route.projectPath ?? '',
        terminalOnly: true,
        initialFocus: 'terminal',
        palette: this.palette(),
        language: this.strings().language,
        isDark: this.isDark(),
        onClose: (): void => { this.popRoute(); },
        onRemoteAccess: (): void => this.openHostManage(route.hostId ?? '', 'remoteAccess'),
      });
    } else if (route.kind === 'project_panel') {
      Column() {
        PageTitleBar({
          title: `${route.projectName ?? ''} · ${workbenchPanelTitle({ kind: route.projectPanelKind ?? 'files' }, workbenchSwarmCopy(this.strings().language))}`,
          backLabel: this.strings().back,
          palette: this.palette(),
          isDark: this.isDark(),
          textStep: this.store.textSizeIndex,
          onBack: (): void => { this.popRoute(); },
        });
        Column() {
          SessionWorkbenchPanelContent({
            store: this.store,
            target: { kind: route.projectPanelKind ?? 'files' },
            hostId: route.hostId ?? '',
            sessionId: '',
            projectPath: route.projectPath ?? '',
            palette: this.palette(),
            strings: this.strings(),
            isDark: this.isDark(),
            onClose: (): void => { this.popRoute(); },
            onOpenSession: (fullId: string): void => this.openSessionInStack(fullId),
          });
        }
        .layoutWeight(1)
        .width('100%');
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette().app);
    } else if (route.kind === 'artifact_viewer' && route.artifact !== undefined) {
      ArtifactViewerPage({
        store: this.store,
        art: route.artifact,
        inTrash: route.artifactInTrash === true,
        associatedBotId: route.artifactBotId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        isDark: this.isDark(),
        ownToasts: false,
        initialSheet: route.artifactInitialSheet ?? '',
        initialPlace: route.artifactInitialPlace ?? '',
        openLatest: route.artifactOpenLatest === true,
        onClose: (): void => { this.popRoute(); },
        onOpenSession: (sid: string): void => {
          this.popRoute();
          this.openSessionWithExternalPlan(sid);
        },
        onRevise: (target: RevisionTarget, prompt: string): void => this.reviseArtifact(target, prompt),
        onOpenArtifactLink: (rawUrl: string): void => {
          void this.openArtifactLink(rawUrl, route.artifact?.hostId ?? route.hostId);
        },
      });
    } else if (route.kind === 'archived') {
      ArchivedSessionsPage({
        store: this.store,
        initialHostId: route.hostId ?? null,
        initialProjectPath: route.projectPath ?? null,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (sid: string): void => this.openSessionInStack(sid),
      });
    } else if (route.kind === 'worktreeSettings') {
      WorktreeSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        projectPath: route.projectPath ?? '',
        projectName: route.projectName ?? '',
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'search') {
      GlobalSearchPage({
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        dark: this.isDark(),
        onCancel: (): void => { this.popRoute(); },
        onSession: (id: string, entryId: string): void => this.openSessionWithExternalPlan(id, entryId),
        onCreate: (): void => this.openNewSession(),
        onMarket: (hostId: string): void => {
          this.pushRoute({ id: this.nextRouteId(), kind: 'market', hostId });
        },
        onSettings: (sub: YouSubPage): void => this.openSettings(sub),
        onOpenArtifact: (art: ArtifactSummary): void => this.openArtifactViewer(art),
        onOpenRoutine: (hId: string, rId: string): void => this.openRoutine(hId, rId),
      });
    } else if (route.kind === 'market') {
      SearchMarketplace({
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        hostId: route.hostId ?? '',
        initialSpace: route.marketSpace ?? 'discover',
        initialCategory: route.marketCategory ?? 'all',
        initialQuery: route.marketQuery ?? '',
        initialAddress: route.marketplaceAddress ?? '',
        locked: this.security.locked,
        onLinkState: (address: string, hostId: string): void => {
          route.marketplaceAddress = address;
          route.hostId = hostId;
        },
        onBack: (): void => { this.popRoute(); },
        onOpenMcpServer: (hId: string, srvId: string): void => this.openMcpServer(hId, srvId),
        onOpenWorkflow: (hId: string, wfId: string): void => this.openWorkflowDetail(hId, wfId),
        onStartNewSession: (hId: string, prompt: string, projectPath?: string): void => {
          this.openNewSession(hId, projectPath, undefined, prompt);
        },
        onOpenSignIn: (): void => this.openSettings('none'),
        onOpenHostMemory: (hId: string): void => this.openHostManage(hId, 'memory'),
        onOpenServerSettings: (): void => this.openSettings('server'),
      });
    } else if (route.kind === 'marketplace_plugin') {
      MarketplacePluginPage({
        store: this.store,
        hostId: route.hostId ?? '',
        hostName: this.store.hostById(route.hostId ?? '')?.name ?? (route.hostId ?? ''),
        pluginId: route.pluginId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        textSizeIndex: this.store.textSizeIndex,
        onBack: (): void => { this.popRoute(); },
        onChanged: (): void => {
          void this.store.refreshHostPlugins(route.hostId ?? '');
        },
        onOpenHostMemory: (hId: string): void => this.openHostManage(hId, 'memory'),
      });
    } else if (route.kind === 'mcp_server') {
      McpServerPage({
        store: this.store,
        hostId: route.hostId ?? '',
        locked: this.security.locked,
        serverId: route.mcpServerId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        onOpenSession: (fullId: string): void => this.openSessionInStack(fullId),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'subSessions') {
      SubSessionsPage({
        store: this.store, sessionId: route.sessionId!, palette: this.palette(),
        strings: this.strings(), isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onCreate: (): void => this.openSubSessionPage(route.sessionId!, 'newSubSession'),
        onSelectSession: (id: string): void => this.openSessionInStack(id),
      });
    } else if (route.kind === 'newSubSession') {
      NewSubSessionPage({
        store: this.store, parentId: route.sessionId!, palette: this.palette(),
        strings: this.strings(), isDark: this.isDark(), topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onCreated: (id: string): void => {
          this.popRoute();
          this.openSessionInStack(id);
        },
      });
    } else if (route.kind === 'create') {
      NewSessionPage({
        roleDraft: route.roleDraft,
        hosts: this.store.hosts,
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        bottomInset: this.bottomInset,
        initialHostId: route.hostId ?? '',
        initialProjectPath: route.projectPath ?? '',
        initialNoProject: route.noProject === true,
        initialWorkflowId: route.workflowId ?? '',
        shareId: route.shareId ?? '',
        onShareAgentChange: (agentId: string): boolean => this.changeShareAgent(route, agentId),
        inbox: this.shareInbox,
        onResumeShare: (id: string, hId?: string, path?: string): void => this.resumeShare(id, hId, path),
        onBack: (): void => { this.popRoute(); },
        onCreated: (id: string): void => this.sessionCreated(route, id),
        onCreatedTask: (hId: string, tId: string): void => {
          const trimmed = this.navStack.slice(0, Math.max(0, this.navStack.length - 1));
          this.navStack = trimmed;
          this.openTask(hId, tId);
        },
        onOpenWorkflowLibrary: (hId: string): void => this.openWorkflowLibrary(hId),
        onOpenSession: (sid: string): void => {
          const trimmed = this.navStack.slice(0, Math.max(0, this.navStack.length - 1));
          this.navStack = trimmed;
          this.openSessionInStack(sid);
        },
        onOpenWorktreeSettings: (hId: string, pPath: string, pName: string): void =>
          this.openWorktreeSettingsRoute(hId, pPath, pName),
        onOpenManageAgents: (hId: string, agentId?: string): void => {
          if (agentId !== undefined && agentId.length > 0) {
            this.openHostAgentDetail(hId, agentId);
          } else {
            this.openHostManage(hId, 'agents');
          }
        },
        onOpenArtifact: (art: ArtifactSummary): void => this.openArtifactViewer(art),
        onOpenArtifactsTab: (): void => {
          this.clearRoutes();
          this.switchToTab(1);
        },
        onAddComputer: (): void => { this.store.openPairingSheet(); },
      });
    } else if (route.kind === 'hosts') {
      HostsView({
        isDark: this.isDark(),
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        remoteAccessHostId: $hostsRemoteAccessHostId,
        onBack: (): void => {
          this.hostsRemoteAccessHostId = '';
          this.popRoute();
        },
        onOpenHost: (hId: string): void => this.openHostView(hId),
      });
    } else if (route.kind === 'host_view') {
      HostViewPage({
        store: this.store,
        roleConnection: this.roleConnection(route.hostId ?? ''),
        hostId: route.hostId ?? '',
        routeId: route.id,
        scroll: this.hostViewScroll,
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onNavigate: (dest: HostManageDestination, span?: RecordedSpan): void =>
          this.openHostManage(route.hostId ?? '', dest, span),
        onOpenAgent: (agentId: string): void => this.openHostAgentDetail(route.hostId ?? '', agentId),
      });
    } else if (route.kind === 'host_storage') {
      HostStoragePage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onImport: (): void => this.openHostManage(route.hostId ?? '', 'importSessions'),
      });
    } else if (route.kind === 'host_import_sessions') {
      HostImportSessionsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_files') {
      HostFilesPage({
        onNewSession: (hostId: string, path: string): void => {
          if (this.topRoute()?.id === route.id) this.openNewSession(hostId, path);
        },
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_load') {
      HostLoadPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_diagnostics') {
      HostDiagnosticsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onOpenReport: (span?: RecordedSpan): void => this.openHostManage(route.hostId ?? '', 'report', span),
      });
    } else if (route.kind === 'host_report') {
      HostReportPage({
        reportRoute: (): ReportRoute | undefined => this.reportRoute(route.id),
        store: this.store,
        hostId: route.hostId ?? '',
        recordedFrom: route.recordedFrom ?? 0,
        recordedTo: route.recordedTo ?? 0,
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_computer_use') {
      ComputerUsePage({
        store: this.store,
        hostId: route.hostId ?? '',
        sessionId: route.sessionId ?? '',
        liveMode: route.computerLiveMode === true,
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_updates') {
      HostUpdatesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_roles') {
      HostRolesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        roleConnection: this.roleConnection(route.hostId ?? ''),
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_memory') {
      HostMemoryPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onBrowseMemoryPlugins: (hId: string): void => this.openMemoryPluginsMarketplace(hId),
        onOpenPlugin: (hId: string, pId: string): void => this.openPluginHome(hId, pId),
      });
    } else if (route.kind === 'host_agents') {
      HostAgentsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onOpenAgent: (agentId: string): void => this.openHostAgentDetail(route.hostId ?? '', agentId),
        onOpenHarnesses: (): void => this.openHostManage(route.hostId ?? '', 'harnesses'),
      });
    } else if (route.kind === 'host_agent_detail') {
      HostAgentDetailPage({
        onOpenLimits: (hostId: string, agentId: string): void =>
          this.pushRoute({ id: this.nextRouteId(), kind: 'host_agent_limits', hostId, agentId }),
        onOpenAgent: (agentId: string): void => this.openHostAgentDetail(route.hostId ?? '', agentId),
        store: this.store,
        hostId: route.hostId ?? '',
        agentId: route.agentId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_agent_limits') {
      UsageTabView({
        store: this.store, palette: this.palette(), strings: this.strings(),
        originHost: route.hostId ?? '', originAgent: route.agentId ?? '',
        onBack: (): void => { this.popRoute(); },
        onOpenAgent: (hostId: string, agentId: string): void => this.openHostAgentDetail(hostId, agentId),
        onShowUsage: (hostId: string): void => this.switchToUsageForHost(hostId),
      });
    } else if (route.kind === 'host_harnesses') {
      HostHarnessesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_general') {
      HostGeneralSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_sharing') {
      HostSharingSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_plugins') {
      HostPluginsSettingsPage({
        store: this.store,
        pluginId: route.pluginId ?? '',
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
        onOpenHostMemory: (hId: string): void => this.openHostManage(hId, 'memory'),
      });
    } else if (route.kind === 'host_notifications') {
      HostNotificationsSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_artifacts_permissions') {
      HostArtifactsPermissionsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_device_list') {
      HostDevicesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        onBack: (): void => { this.popRoute(); },
        onOpen: (sessionId: string, deviceId: string): void => {
          const session = this.store.findSession(sessionId);
          if (session && session.hostId === route.hostId) {
            this.pushRoute({ id: this.nextRouteId(), kind: 'host_device_session',
              hostId: session.hostId, sessionId, deviceId, projectPath: session.projectPath });
          }
        },
      });
    } else if (route.kind === 'host_device_session') {
      SurfacesPage({
        store: this.store,
        hostId: route.hostId ?? '',
        sessionId: route.sessionId ?? '',
        projectPath: route.projectPath ?? '',
        initialFocus: 'device',
        initialDeviceId: route.deviceId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        isDark: this.isDark(),
        onClose: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_devices') {
      HostDevicesSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_providers') {
      ModelProvidersPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_ssh') {
      SshServersPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_sync') {
      CloudSyncPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'host_remote_access') {
      RemoteAccessPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        isDark: this.isDark(),
        strings: this.strings(),
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'overview') {
      OverviewPage({
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        isWide: this.isSplitLayout(),
        onBack: (): void => {
          this.overviewDetailRowId = '';
          this.overviewDetailHostId = '';
          this.popRoute();
        },
        onOpenSession: (sessionId: string): void => this.openSessionInStack(sessionId),
        onReturn: (sessionId: string): void => this.returnToSource(sessionId),
        onOpenTask: (hId: string, tId: string): void => this.openTask(hId, tId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenArtifact: (art: ArtifactSummary): void => this.openArtifactViewer(art),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
        onOpenDocument: (hId: string, artId: string, title: string, ver?: number): void =>
          this.openTaskDocument(hId, '', artId, ver ?? 1, title, ''),
        reviewFilter: route.overviewFilter ?? 'all',
        onPickFilter: (filter: OverviewReviewFilter): void => { route.overviewFilter = filter; },
        onOpenDetail: (rowId: string, hId: string, filter: OverviewReviewFilter): void => {
          this.openOverviewDetail(rowId, hId, filter);
        },
        onOpenTeam: (teamId: string): void => this.openTeamPage(teamId, 'members'),
        onOpenWaiting: (teamId: string, requestId: string): void => this.openWaitingDevice(teamId, requestId),
        onOpenUsage: (): void => {
          this.popRoute();
          this.switchToTab(3);
        },
        onOpenComputers: (): void => this.openHosts(),
        onOpenHostAgents: (hId: string): void => this.openHostManage(hId, 'agents'),
        onOpenRoutines: (): void => {
          this.popRoute();
          this.switchToTab(2);
        },
        onOpenUpdates: (): void => this.openSettings('about'),
        onNewSession: (): void => this.openNewSession(),
        onOpenLink: (url: string): void => { this.handleLinkOrArtifact(url); },
      });
    } else if (route.kind === 'overview_detail') {
      OverviewDetailPage({
        store: this.store,
        rowId: route.overviewRowId ?? '',
        hostId: route.hostId ?? '',
        filter: route.overviewFilter ?? 'all',
        hostScope: this.store.selectedHostId,
        topInset: 0,
        bottomInset: this.bottomInset,
        embedded: false,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (sessionId: string): void => this.openSessionInStack(sessionId),
        onOpenTask: (hId: string, tId: string): void => this.openTask(hId, tId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenDocument: (hId: string, artId: string, title: string, ver?: number): void =>
          this.openTaskDocument(hId, '', artId, ver ?? 1, title, ''),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
        onOpenLink: (url: string): void => { this.handleLinkOrArtifact(url, route.hostId); },
      });
    } else if (route.kind === 'bots_list') {
      Column() {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette().ink, onBack: (): void => { this.popRoute(); } });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette().subtle)
          .onClick((): void => { this.popRoute(); });

          Text(this.strings().tabBots)
            .fontSize(17)
            .fontWeight(600)
            .fontColor(this.palette().ink)
            .layoutWeight(1);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette().ink2 });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette().subtle)
          .onClick((): void => this.openNewBotPage());
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 10 })
        .backgroundColor(this.palette().app)
        .border({ width: { bottom: 0.5 }, color: this.palette().lineSubtle })
        .alignItems(VerticalAlign.Center);

        BotsTabView({
          store: this.store,
          palette: this.palette(),
          strings: this.strings(),
          isDark: this.isDark(),
          bottomSpace: this.bottomInset + 24,
          createTrigger: this.botCreateTrigger,
          onOpenBot: (hostId: string, botId: string): void => this.openBot(hostId, botId),
          onOpenBotSettings: (hostId: string, botId: string, tab: BotSettingsTab): void =>
            this.openBotSettings(hostId, botId, tab),
          onNewBot: (hostId: string, prefill?: NewBotPrefill, setAsPersonal?: boolean): void =>
            this.openNewBotPage(hostId, prefill, setAsPersonal === true),
          onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
          onOpenMarketplace: (hostId: string): void => this.openMarketplace('discover', 'plugin', hostId),
          onOpenHostPlugins: (hostId: string): void => this.openHostManage(hostId, 'plugins'),
          onDockScroll: (): void => {},
        })
        .layoutWeight(1);
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette().app);
    } else if (route.kind === 'routine_detail') {
      if (BuildProfile.DEBUG &&
        routineCardsEnabled(AppStorage.get<string>('kettu_demo_launch'))) {
        YuyuRoutineCardPage({
          store: this.store,
          hostId: route.hostId ?? '',
          routineId: route.routineId ?? '',
          topInset: 0,
          bottomInset: this.bottomInset,
          palette: this.palette(),
          lang: this.strings().language,
          isDark: this.isDark(),
          onBack: (): void => { this.popRoute(); },
          onOpenSession: (sid: string): void => this.openSessionInStack(sid),
          onDuplicate: (rt: Routine): void => this.openNewRoutine(undefined, rt),
          onOpenArtifact: (art: ArtifactSummary): void => this.openArtifactViewer(art),
          onOpenBot: (host: string, bot: string): void => this.openBot(host, bot),
        });
      } else {
        RoutinePage({
          store: this.store,
          hostId: route.hostId ?? '',
          routineId: route.routineId ?? '',
          topInset: 0,
          bottomInset: this.bottomInset,
          palette: this.palette(),
          lang: this.strings().language,
          isDark: this.isDark(),
          onBack: (): void => { this.popRoute(); },
          onOpenSession: (sid: string): void => this.openSessionInStack(sid),
          onDuplicate: (rt: Routine): void => this.openNewRoutine(undefined, rt),
        });
      }
    } else if (route.kind === 'new_routine') {
      NewRoutinePage({
        store: this.store,
        template: route.routineTemplate,
        duplicateFrom: route.duplicateRoutine,
        topInset: 0,
        bottomInset: this.bottomInset,
        palette: this.palette(),
        lang: this.strings().language,
        onClose: (): void => { this.popRoute(); },
        onCreated: (rt: Routine): void => {
          const trimmed = this.navStack.slice(0, Math.max(0, this.navStack.length - 1));
          this.navStack = trimmed;
          this.openRoutine(rt.hostId, rt.id);
        },
      });
    } else if (route.kind === 'task_detail') {
      TaskScreen({
        store: this.store,
        hostId: route.hostId ?? '',
        taskId: route.taskId ?? '',
        topInset: 0,
        bottomInset: this.bottomInset,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (sid: string): void => this.openSessionInStack(sid),
        onReturn: (sid: string): void => this.returnToSource(sid),
        onOpenFolder: (hId: string, path: string, panel: 'files' | 'changes'): void =>
          this.openProjectPanel(hId, path, panel),
        onNewSession: (hId: string, path: string): void => this.openNewSession(hId, path),
        onLost: (shown: boolean): void => { this.showsLostSource = shown; },
        onCarry: (hId: string, path: string, text: string, documents: TaskDeliverable[]): void =>
          this.carryOn(hId, path, text, documents),
        onOpenDocument: (hId: string, tId: string, artId: string, ver: number, title: string, revId: string): void =>
          this.openTaskDocument(hId, tId, artId, ver, title, revId),
        onOpenLink: (url: string): void => { this.handleLinkOrArtifact(url, route.hostId); },
      });
    } else if (route.kind === 'task_document') {
      TaskDocumentScreen({
        store: this.store,
        hostId: route.hostId ?? '',
        taskId: route.taskId ?? '',
        artifactId: route.artifactId ?? '',
        version: route.docVersion ?? 1,
        ownerAtOpen: route.docOwner ?? '',
        docTitle: route.docTitle ?? '',
        reviewRoundId: route.reviewRoundId ?? '',
        topInset: 0,
        bottomInset: this.bottomInset,
        textSizeIndex: this.store.textSizeIndex,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl, route.hostId); },
      });
    } else if (route.kind === 'workflow_library') {
      WorkflowLibraryPage({
        store: this.store,
        initialHostId: route.hostId ?? '',
        allowPublicMarketplace: this.canBrowseWorkflowMarket(),
        onOpenMarketplace: (hostId: string): void => {
          if (this.topRoute()?.id !== route.id || this.security.locked || !this.canBrowseWorkflowMarket()) return;
          route.hostId = hostId;
          this.openMarketplace('discover', 'workflow', hostId);
        },
        topInset: 0,
        bottomInset: this.bottomInset,
        palette: this.palette(),
        lang: this.strings().language,
        onBack: (): void => { this.popRoute(); },
        onOpenWorkflow: (hId: string, wfId: string): void => this.openWorkflowDetail(hId, wfId),
      });
    } else if (route.kind === 'workflow_detail') {
      WorkflowDetailPage({
        store: this.store,
        hostId: route.hostId ?? '',
        workflowId: route.workflowId ?? '',
        topInset: 0,
        bottomInset: this.bottomInset,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onStartTask: (hId: string, wfId: string): void => this.openNewSession(hId, undefined, wfId),
      });
    } else if (route.kind === 'team_page') {
      TeamPage({
        store: this.store,
        kind: route.teamPage ?? 'members',
        teamId: route.teamId ?? '',
        itemId: route.teamItemId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        onBack: (): void => { this.popRoute(); },
        onOpenHome: (): void => {
          this.clearRoutes();
          openTeam(this.instanceState.activeId, route.teamId ?? '');
        },
        onOpenPage: (page: TeamPageKind, id: string): void => this.openTeamPage(route.teamId ?? '', page, id),
        onOpenWaiting: (id: string): void => this.openWaitingDevice(route.teamId ?? '', id),
        onRevoke: (id: string): void => this.openDeviceRevoke(route.teamId ?? '', id),
      });
    } else if (route.kind === 'settings') {
      SettingsPage({
        reportRoute: (): ReportRoute | undefined => this.reportRoute(route.id),
        isDark: this.isDark(),
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        subPage: $settingsSubPage,
        trail: $settingsTrail,
        notifHostId: $settingsNotifHostId,
        scroll: this.settingsScroll,
        splitRole: this.showsDockedSidebarNow() ? 'detail' : 'full',
        onBack: (): void => { this.popRoute(); },
        onOpenHosts: (): void => this.openHosts(),
        onOpenHost: (hId: string): void => this.openHostView(hId),
        onAddComputer: (): void => { this.store.openPairingSheet(); },
        onOpenHome: (): void => this.selectSectionFromSidebar(0),
        onOpenUpdates: (): void => this.openUpdates(),
        onOpenBots: (): void => this.openBotsList(),
        onOpenWorkflows: (): void => this.openWorkflowLibrary(),
        onOpenMarketplace: (space: MarketplaceSpace, category: MarketplaceCategory): void =>
          this.openMarketplace(space, category),
      });
    } else if ((route.kind === 'bot' || route.kind === 'bot_hub') && route.botId !== undefined && route.botId.length > 0) {
      BotPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        palette: this.palette(),
        strings: this.strings(),
        showBackButton: true,
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenChat: (hId: string, bId: string, cId: string, quote?: string): void =>
          this.openBotChat(hId, bId, cId, quote ?? ''),
        onOpenPanel: (hId: string, bId: string, tab: BotPanelTab): void => this.openBotPanel(hId, bId, tab),
        onOpenSettings: (hId: string, bId: string, tab: BotSettingsTab): void => this.openBotSettings(hId, bId, tab),
        onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
        onOpenPlugin: (hId: string, pId: string): void => this.openPluginHome(hId, pId),
        onBrowseMemoryPlugins: (hId: string): void => this.openMemoryPluginsMarketplace(hId),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
      });
    } else if (route.kind === 'bot_chat' && route.botId !== undefined && route.botId.length > 0) {
      BotChatPage({
        store: this.store,
        onOpenVoiceSettings: (): void => this.openSettings('voice'),
        hostId: route.hostId ?? '',
        botId: route.botId,
        chatId: route.chatId ?? 'main',
        draftQuote: route.draftQuote ?? '',
        revealRequestId: route.revealRequestId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        showBackButton: true,
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
        onOpenTask: (hId: string, tId: string): void => this.openTask(hId, tId),
        onOpenTaskDocument: (hId: string, artId: string, ver: number, title: string): void =>
          this.openTaskDocument(hId, '', artId, ver, title, ''),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenBotChat: (hId: string, bId: string, cId: string, quote?: string): void =>
          this.openBotChat(hId, bId, cId, quote ?? ''),
        onOpenPanel: (hId: string, bId: string, tab: BotPanelTab, reqId?: string): void =>
          this.openBotPanel(hId, bId, tab, reqId),
        onOpenSettings: (hId: string, bId: string, tab: BotSettingsTab): void => this.openBotSettings(hId, bId, tab),
        onOpenNewBot: (hId: string, prefill: NewBotPrefill): void => this.openNewBotPage(hId, prefill),
        onOpenUsage: (hId: string): void => this.switchToUsageForHost(hId),
      });
    } else if (route.kind === 'bot_panel' && route.botId !== undefined && route.botId.length > 0) {
      BotPanelPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        tab: route.panelTab ?? 'tasks',
        requestId: route.requestId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (fid: string, entryId?: string): void => this.openSessionInStack(fid, entryId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenChat: (hId: string, bId: string, cId: string): void => this.openBotChat(hId, bId, cId),
        onOpenWorkRecord: (hId: string, bId: string): void => this.openBotWorkRecord(hId, bId),
        onOpenSettings: (hId: string, bId: string, tab: BotSettingsTab): void => this.openBotSettings(hId, bId, tab),
        onOpenHostMemory: (hId: string): void => this.openHostManage(hId, 'memory'),
        onOpenPlugin: (hId: string, pId: string): void => this.openPluginHome(hId, pId),
        onBrowseMemoryPlugins: (hId: string): void => this.openMemoryPluginsMarketplace(hId),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
      });
    } else if (route.kind === 'bot_work_record' && route.botId !== undefined && route.botId.length > 0) {
      BotWorkRecordPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onOpenSession: (fid: string): void => this.openSessionInStack(fid),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
      });
    } else if (route.kind === 'bot_settings' && route.botId !== undefined && route.botId.length > 0) {
      BotSettingsPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        initialTab: route.settingsTab ?? 'brain',
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onDeleted: (): void => {
          // Pop back past the deleted Bot's routes
          const bid = route.botId;
          this.navStack = this.navStack.filter((r: NavRoute): boolean => r.botId !== bid);
          if (this.activeBotId === bid) {
            this.activeBotId = '';
            this.activeBotHostId = '';
          }
          this.store.closeSession();
        },
        onOpenChannel: (hId: string, bId: string, cKey: string): void => this.openBotChannelEntry(hId, bId, cKey),
        onOpenWebhook: (hId: string, bId: string, wId: string): void => this.openBotWebhook(hId, bId, wId),
        onOpenPanel: (hId: string, bId: string, tab: BotPanelTab): void => this.openBotPanel(hId, bId, tab),
        onOpenChat: (hId: string, bId: string, cId: string): void => this.openBotChat(hId, bId, cId),
        onOpenSession: (fid: string): void => this.openSessionInStack(fid),
        onOpenRoutine: (hId: string, rId: string): void => this.openRoutine(hId, rId),
        onOpenMarketplace: (hId: string): void => this.openMarketplace('discover', 'plugin', hId),
      });
    } else if (route.kind === 'bot_channel_entry' && route.botId !== undefined && route.channelKey !== undefined) {
      BotChannelEntryPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        channelKey: route.channelKey,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'bot_webhook' && route.botId !== undefined && route.webhookId !== undefined) {
      BotWebhookDetailPage({
        store: this.store,
        hostId: route.hostId ?? '',
        botId: route.botId,
        webhookId: route.webhookId,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
      });
    } else if (route.kind === 'new_bot') {
      NewBotPage({
        store: this.store,
        initialHostId: route.hostId ?? '',
        prefill: route.newBotPrefill ?? null,
        setAsPersonal: route.setAsPersonal === true,
        palette: this.palette(),
        strings: this.strings(),
        isDark: this.isDark(),
        topInset: 0,
        onBack: (): void => { this.popRoute(); },
        onCreated: (hId: string, bId: string): void => {
          const trimmed = this.navStack.slice(0, Math.max(0, this.navStack.length - 1));
          this.navStack = trimmed;
          this.openBot(hId, bId);
        },
      });
    } else if (route.kind === 'session' && this.store.activeSessionId !== null) {
      SessionDetailPage({
        onOpenVoiceSettings: (): void => this.openSettings('voice'),
        onSubSessions: (id: string, page: 'subSessions' | 'newSubSession'): void => this.openSubSessionPage(id, page),
        store: this.store,
        sessionId: this.store.activeSessionId,
        searchEntryId: route.entryId ?? '',
        palette: this.palette(),
        strings: this.strings(),
        showBackButton: true,
        showPanelButton: !this.showsSplitWorkbenchToggle(),
        swarmPanelOpen: this.isSwarmPanelOpen(),
        externalActionSignal: this.sessionActionSignal,
        isDark: this.isDark(),
        topInset: this.topInset,
        onBack: (): void => { this.popRoute(); },
        onOpenWorkbench: (panel?: SessionPanelKind): void => this.openSessionWorkbench(panel),
        onOpenSwarm: (): void => this.openSessionWorkbenchTarget({ kind: 'swarm' }),
        onOpenSwarmApproval: (approval: SwarmPendingApproval): void => this.openSwarmWithApproval(approval),
        onOpenComputerPanel: (): void => this.openSessionWorkbenchTarget({ kind: 'computer' }),
        onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenBotChat: (hId: string, bId: string, cId: string, quote?: string): void =>
          this.openBotChat(hId, bId, cId, quote ?? ''),
        onOpenBotTasks: (hId: string, bId: string, reqId?: string): void =>
          this.openBotPanel(hId, bId, 'tasks', reqId),
        onOpenNewBot: (hId: string, prefill: NewBotPrefill): void => this.openNewBotPage(hId, prefill),
        onOpenRoutine: (hId: string, rId: string): void => this.openRoutine(hId, rId),
        onOpenTask: (hId: string, tId: string, left?: ReadingPlace): void => this.openTask(hId, tId, left),
        takePlace: (id: string): ReadingPlace | undefined => this.takePlace(id),
        onOpenTaskDocument: (hId: string, artId: string, ver: number, title: string): void =>
          this.openTaskDocument(hId, '', artId, ver, title, ''),
        onOpenUsage: (hId: string): void => this.switchToUsageForHost(hId),
        onOpenMcpServer: (hId: string, srvId: string): void => this.openMcpServer(hId, srvId),
        onManageMcp: (hId: string): void => this.openMcpManage(hId),
      });
    }
  }

  private coversVoiceInput(): boolean {
    const layout = this.layoutMetrics();
    return this.editCard !== null || this.computerPickerOpen || this.showingShortcuts || this.shareView.open || this.certOverlayOpen ||
      this.teamUnsupportedTarget !== null || (this.teamStep !== null && !this.teamBlocked()) ||
      this.store.requestSheetOpen || this.store.pairing.active || this.store.pairingReviews.length > 0 ||
      this.store.newlyPairedHostId.length > 0 ||
      (this.store.frontPairingRequest !== null && !this.store.pairingRequestDismissed) ||
      (!layout.isSplit && this.phoneWorkbenchOpen && this.store.activeSessionId !== null) ||
      (layout.isSplit && !layout.canDockSidebar && (this.sidebarOpenCompact ||
        (this.workbenchOpen && this.canOpenWorkbenchInSplit())));
  }

  build() {
    // Outer edge-to-edge layer: the launch splash and dust canvas ignore content insets.
    Stack({ alignContent: Alignment.Center }) {
      PanelCover({ covered: this.coversVoiceInput(), current: (): boolean => this.coversVoiceInput() });
      Stack({ alignContent: Alignment.Bottom }) {
        if (this.isGated()) {
          InstanceGatePage({
            store: this.store,
            isDark: this.isDark(),
            strings: this.strings(),
            topInset: this.topInset,
            bottomInset: this.bottomInset,
            onOpenServer: (origin: string): void => this.openCertVerifyOverlay(origin, origin.length > 0, false),
          });
        } else if (this.store.showsOnboarding) {
          WelcomeView({
            store: this.store,
            palette: this.protectedPalette(),
            strings: this.strings(),
            isDark: this.isDark(),
            topInset: this.topInset,
            bottomInset: this.bottomInset,
            initialStep: this.demoOnboardingStep,
            onOpenAddCompanyServer: (): void => this.openCertVerifyOverlay('', false, false),
            onTeamInvite: (): void => this.openTeamInvite(null),
          });
        } else if (!this.shellReady) {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(this.palette().app);
        } else {
          ThemeBackgroundLayer({
            region: 'window',
            isDark: this.isDark(),
            reduceMotion: this.store.reduceMotion,
          });
          AdaptiveShellLayout({
            viewportWidth: this.effectiveViewportWidth(),
            viewportHeight: this.effectiveViewportHeight(),
            showingYou: this.isSettingsSplitActive(),
            sidebarOpenWide: this.sidebarOpenWide,
            sidebarOpenCompact: this.sidebarOpenCompact,
            workbenchOpen: this.workbenchOpen,
            canOpenWorkbench: this.canOpenWorkbenchInSplit(),
            workbenchHasAttention: this.workbenchHasAttention(),
            artifactFullScreen: this.topRoute()?.kind === 'artifact_viewer' || this.topRoute()?.kind === 'host_desktop',
            showNavigationRail: false,
            showDetailSidebarToggle: this.showsDetailSidebarToggleOverlay(),
            currentTab: this.currentTab,
            bottomInset: this.bottomInset,
            palette: this.palette(),
            strings: this.strings(),
            isDark: this.isDark(),
            textSizeIndex: this.store.textSizeIndex,
            reduceMotion: this.store.reduceMotion,
            showingShortcuts: this.showingShortcuts,
            compactContent: (): void => { this.CompactShellSlot(); },
            sidebarContent: (): void => { this.SplitSidebarSlot(); },
            detailContent: (): void => { this.SplitDetailSlot(); },
            workbenchContent: (): void => { this.SplitWorkbenchSlot(); },
            fullScreenContent: (): void => { this.FullScreenSlot(); },
            onToggleSidebar: (): void => {
              if (this.layoutMetrics().canDockSidebar) {
                this.sidebarOpenWide = !this.sidebarOpenWide;
              } else {
                this.sidebarOpenCompact = !this.sidebarOpenCompact;
              }
            },
            onDismissDrawerSidebar: (): void => { this.sidebarOpenCompact = false; },
            onToggleWorkbench: (): void => {
              this.workbenchOpen = !this.workbenchOpen;
              if (this.workbenchOpen) this.workbenchOpened = backSteps.tick();
            },
            onSelectTab: (idx: number): void => {
              if (this.navStack.length > 0 && idx !== this.currentTab) {
                this.navStack = [];
              }
              this.switchToTab(idx);
            },
            onNewSession: (): void => this.openNewSession(),
            onToggleShortcuts: (): void => { this.showingShortcuts = !this.showingShortcuts; },
            onDismissShortcuts: (): void => { this.showingShortcuts = false; },
          });
        }

        // Phone Session Workbench modal sheet (13-tile grid + live panels)
        if (this.phoneWorkbenchOpen && !this.isSplitLayout() && this.store.activeSessionId !== null) {
          Stack({ alignContent: Alignment.Bottom }) {
            Column()
              .width('100%')
              .height('100%')
              .backgroundColor(this.palette().scrim)
              .onClick((): void => { this.phoneWorkbenchOpen = false; });

            Column() {
              ForEach([this.activeSessionHostId()], (hostId: string) => {
                SessionWorkbenchSheet({
                  store: this.store,
                  hostId: hostId,
                  sessionId: this.store.activeSessionId ?? '',
                  projectPath: this.activeSessionFolder(),
                  sessionTitle: this.store.activeSummary?.title ?? this.store.activeThread.title ?? '',
                  turnsCount: this.activeSessionTurnsCount(),
                  initialTarget: this.phoneWorkbenchTarget,
                  palette: this.palette(),
                  strings: this.strings(),
                  isDark: this.isDark(),
                  onClose: (): void => { this.phoneWorkbenchOpen = false; },
                  onSessionAction: (action: WorkbenchSessionAction): void => {
                    this.phoneWorkbenchOpen = false;
                    this.triggerSessionAction(action);
                  },
                  onOpenSession: (fullId: string): void => {
                    this.phoneWorkbenchOpen = false;
                    this.openSessionInStack(fullId);
                  },
                  onHandoffToComposer: (prompt: string): void => {
                    this.phoneWorkbenchOpen = false;
                    this.handoffToActiveComposer(prompt);
                  },
                  onOpenPluginSettings: (pluginId: string): void => this.openWorkbenchPlugins(hostId, pluginId),
                  onOpenMarketplace: (): void => this.openWorkbenchPlugins(hostId),
                });
              }, (hostId: string): string => hostId);
            }
            .width('100%')
            .height('90%')
            .borderRadius({ topLeft: 22, topRight: 22 })
            .clip(true)
            .backgroundColor(this.palette().desk);
          }
          .width('100%')
          .height('100%');
        }

        // Computer Picker modal sheet
        if (this.computerPickerOpen) {
          ComputerPickerSheet({
            store: this.store,
            palette: this.palette(),
            lang: this.strings().language,
            textSizeIndex: this.store.textSizeIndex,
            onDismiss: (): void => { this.computerPickerOpen = false; },
            onPickHost: (id: string | null): void => this.handlePickComputer(id),
            onPickTeam: (): void => this.clearRoutes(),
            onTeamInvite: (): void => this.openTeamInvite(null),
            onOpenHost: (hId: string): void => this.openHostView(hId),
            onAddComputer: (): void => this.store.openPairingSheet(),
            onManageComputers: (): void => this.openHosts(),
            onOpenServerSwitcher: (): void => this.openSettings('server'),
            onOpenAddCompanyServer: (): void => this.openCertVerifyOverlay('', false, false),
            onOpenVerifyCert: (origin: string): void => this.openCertVerifyOverlay(origin, true, true),
          });
        }

        // Global RequestSheet swipeable pager modal
        if (this.store.requestSheetOpen) {
          RequestSheet({
            store: this.store,
            palette: this.palette(),
            lang: this.strings().language,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark(),
            initialItemId: this.store.requestSheetStartId,
            scopeHostId: this.store.requestSheetScopeHostId,
            inboxFilter: this.store.requestSheetFilter,
            onDismiss: (): void => { this.store.closeRequestSheet(); },
            onOpenItem: (item: NeedItem): void => this.openNeedItem(item),
            onOpenSession: (fullSessionId: string): void => this.openSessionWithExternalPlan(fullSessionId),
            onRevise: (target: RevisionTarget, prompt: string): void => this.reviseArtifact(target, prompt, true),
          });
        }

        // Floating sub-agents list behind any Home/Project sub-agent count badge
        if (this.store.subagentListSessionId.length > 0) {
          SubagentsListOverlay({
            store: this.store,
            palette: this.palette(),
            strings: this.strings(),
            isDark: this.isDark(),
            onOpenSession: (fullSessionId: string): void => {
              this.openSessionInStack(fullSessionId);
              this.dismissDrawerIfCompactSplit();
            },
          });
        }

        // Modal Pairing Sheet scrim + drawer (protected surface: always built-in Kettu palette)
        if (this.store.pairing.active) {
          Stack({ alignContent: Alignment.Bottom }) {
            Column()
              .width('100%')
              .height('100%')
              .backgroundColor(this.protectedPalette().scrim)
              .onClick(() => {
                this.store.closePairingSheet();
              });

            PairingSheet({
              store: this.store,
              scanRequested: this.store.pairingScanRequested,
              palette: this.protectedPalette(),
              strings: this.strings(),
              bottomInset: this.bottomInset,
            });
          }
          .width('100%')
          .height('100%');
        }

        // Post-pairing "Name this computer & notifications" setup sheet
        if (this.store.newlyPairedHostId.length > 0 && !this.store.showsOnboarding && !this.store.pairing.active) {
          Stack({ alignContent: Alignment.Bottom }) {
            Column()
              .width('100%')
              .height('100%')
              .backgroundColor(this.palette().scrim)
              .onClick((): void => { this.store.dismissNewlyPairedSetup(); });

            Column() {
              HostAddedSetupSheet({
                store: this.store,
                hostId: this.store.newlyPairedHostId,
                palette: this.palette(),
                strings: this.strings(),
                onDismiss: (): void => { this.store.dismissNewlyPairedSetup(); },
              });
            }
            .width('100%')
            .constraintSize({ maxWidth: 520 })
            .borderRadius({ topLeft: 22, topRight: 22 })
            .clip(true)
            .padding({ bottom: this.bottomInset })
            .backgroundColor(this.palette().desk);
          }
          .width('100%')
          .height('100%');
        }

        // A private copy survives dismissal and locking. Never send from a restore.
        if (this.shareView.open && !this.isGated() && !this.security.locked) {
          SystemShareSheet({
            store: this.store,
            loading: this.shareView.loading,
            payload: this.shareView.payload,
            loadError: this.shareView.error,
            palette: this.palette(),
            lang: this.strings().language,
            isDark: this.isDark(),
            saved: (id: string): PendingSystemShare | undefined => this.savedShare(id),
            save: (item: PendingSystemShare): boolean => !this.security.locked && !securityLock.isLocked &&
              !this.isGated() && item.owner === shareOwner() &&
              item.payload.id === this.shareView.payload?.id && savePendingShare(item),
            onClose: (ending: ShareEnding, id: string): void => this.closeShare(ending, id),
            onBusyChange: (busy: boolean, id: string): void => {
              if (id !== (busy ? this.shareView.payload?.id : this.busyShareId)) return;
              this.busyShareId = busy ? id : '';
              this.shareIntake.setBusy(busy);
            },
            onNewSession: (host: string, path: string, id: string): void => {
              if (this.security.locked || securityLock.isLocked || this.isGated() || this.shareView.payload?.id !== id ||
                !this.store.shareTarget(id, host, path) || !this.store.isHostConnected(host)) return;
              this.closeShare('editing', id);
              this.openNewSession(host, path, undefined, undefined, id);
            },
            onPairComputer: (): void => {
              this.store.openPairingSheet();
            },
            onOpenBot: (hId: string, bId: string): void => {
              this.openBotChat(hId, bId, this.store.botDefaultChatId(hId, bId));
            },
            onOpenSession: (fullSessionId: string): void => {
              this.openSessionWithExternalPlan(fullSessionId);
            },
          });
        }

        ToastOverlay({
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
          bottomOffset: this.toastBottomOffset(),
          language: this.strings().language,
        });

        WorktreeRemovalHost({
          store: this.store,
          palette: this.protectedPalette(),
          lang: this.strings().language,
        });

        LinkConfirmationOverlay({
          palette: this.protectedPalette(),
          language: this.strings().language,
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%')
      .height('100%')
      .padding(this.store.showsOnboarding || this.isGated() || this.topRoute()?.kind === 'host_desktop' ? 0 : { top: this.topInset })
      // The strip under the status bar goes on with the page below it.
      .backgroundColor(this.topRoute()?.kind === 'task_detail' && !this.showsLostSource && !this.isSplitLayout()
        ? this.palette().desk : this.palette().app)
      .onAreaChange((_oldArea, newArea) => {
        this.phoneScreen = hasPhoneScreen();
        if (typeof newArea.width === 'number' && newArea.width > 0) {
          this.viewportWidth = newArea.width;
        }
        if (typeof newArea.height === 'number' && newArea.height > 0) {
          this.viewportHeight = newArea.height;
        }
      });

      // Full-screen Dust-Dissolve particle canvas overlay (HitTestMode.None)
      RowDustOverlay();

      InlineMathHost();

      if (this.store.frontPairingRequest !== null && !this.store.pairingRequestDismissed) {
        this.PairingRequestOverlay();
      }

      if (this.teamUnsupportedTarget !== null) {
        TeamUnsupportedPage({
          target: this.teamUnsupportedTarget,
          palette: this.store.showsOnboarding ? this.protectedPalette() : this.palette(),
          isDark: this.isDark(),
          language: this.strings().language,
          textScaleIndex: this.store.textSizeIndex,
          topInset: this.topInset,
          bottomInset: this.bottomInset,
          onDismiss: (): void => {
            this.teamUnsupportedTarget = null;
          },
        });
      }

      if (this.teamStep !== null && !this.teamBlocked()) {
        TeamStepPage({
          view: this.teamStep as TeamStepView,
          palette: this.protectedPalette(),
          language: this.strings().language,
          isDark: this.isDark(),
          textSizeIndex: this.store.textSizeIndex,
          topInset: this.topInset,
          bottomInset: this.bottomInset,
          inviteText: this.teamInviteDraft,
          onInviteText: (text: string): void => { this.teamInviteDraft = text; },
          code: (): string => this.teamFlows?.code() ?? '',
          onPress: (act: string, id: string): void => { this.teamFlows?.press(act, id); },
          onType: (text: string): void => { this.teamFlows?.type(text); },
          onErase: (): void => { this.teamFlows?.erase(); },
          onGroup: (index: number): void => { this.teamFlows?.goToGroup(index); },
          onBack: (): void => { this.teamFlows?.goBack(); },
        });
      }

      if (this.demoParts && IOS_PARITY_UI) {
        YuyuPartsGallery({
          palette: this.protectedPalette(), isDark: this.isDark(), language: this.strings().language,
          textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
          topInset: this.topInset, bottomInset: this.bottomInset, onLeave: (): void => { this.demoParts = false; },
        })
          .enabled(!this.security.locked)
          .accessibilityLevel(this.security.locked ? 'no-hide-descendants' : 'auto');
      }

      // Multitasking privacy blur veil while inactive/backgrounded (protected surface)
      PrivacyBlurVeil({
        palette: this.protectedPalette(),
        isDark: this.isDark(),
        lang: this.strings().language,
        textSizeIndex: this.store.textSizeIndex,
      });

      if (TEAM_INSTANCES && this.certOverlayOpen) {
        Column() {
          InstanceCertVerifyPage({
            store: this.store,
            isDark: this.isDark(),
            strings: this.strings(),
            initialOrigin: this.certOverlayOrigin,
            autoProbe: this.certOverlayAutoProbe,
            isReverify: this.certOverlayReverify,
            applyTopInset: true,
            onBack: (): void => {
              const alert = this.instanceState.certAlert;
              if (alert !== null) {
                this.dismissedCertAlertAtMs = alert.detectedAtMs;
              }
              this.certOverlayOpen = false;
            },
            onOpenUpdates: (): void => {
              this.certOverlayOpen = false;
              this.openUpdates();
            },
            onFinished: (end: InstanceFlowEnd): void => {
              this.dismissedCertAlertAtMs = 0;
              this.certOverlayOpen = false;
              // Otherwise the first run goes on at the step it was left at.
              if (end === 'server') {
                this.store.finishOnboarding();
              }
            },
          });
        }
        .width('100%')
        .height('100%')
        .transition(
          this.store.reduceMotion
            ? TransitionEffect.IDENTITY
            : TransitionEffect.move(TransitionEdge.END).animation({ duration: 240, curve: Curve.FastOutSlowIn }),
        );
      }

      if (!this.security.locked && !this.store.pairing.active && this.store.pairingReviews.length > 0) {
        Column({ space: 12 }) {
          Text(pairingText(this.strings().language).review.replace('%d', String(this.store.pairingReviews.length)))
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.protectedPalette().ink);
          Button(pairingText(this.strings().language).reviewed)
            .fontColor(this.protectedPalette().primaryInk)
            .backgroundColor(this.protectedPalette().primaryBg)
            .onClick((): void => { void this.store.reviewedPairings(); });
        }
        .padding(18)
        .width('90%')
        .constraintSize({ maxWidth: 440 })
        .backgroundColor(this.protectedPalette().subtle)
        .borderRadius(18);
      }

      if (this.editCard && !this.security.locked) {
        this.CardChoicePage()
      }

      if (this.security.locked) {
        AppLockOverlay({
          primary: true,
          palette: this.protectedPalette(),
          isDark: this.isDark(),
          strings: this.strings(),
          textSizeIndex: this.store.textSizeIndex,
          topInset: this.topInset,
          bottomInset: this.bottomInset,
          canAutoPrompt: !this.splashActive && this.hostForeground,
          reduceMotion: this.store.reduceMotion,
        });
      }

      if (this.splashActive) {
        LaunchSplash({
          wordmark: yuyuShownName(this.strings().language === 'zh-CN'),
          tagline: this.strings().welcomeTagline,
          dark: this.isDark(),
          landsInSnow: this.store.showsOnboarding,
          reduceMotion: this.store.reduceMotion,
          onDone: () => {
            this.splashActive = false;
            this.consumeDeepLink();
          },
        });
      }
    }
    .width('100%')
    .height('100%')
    .onKeyEvent((event: KeyEvent): boolean => this.handleHardwareKeyEvent(event));
  }

  @Builder
  private CompactShellSlot() {
    if (this.topRoute() !== undefined) {
      ForEach(this.navStack.slice(this.navStack.length - 1), (route: NavRoute) => {
        this.ActiveNavRoute(route);
      }, (route: NavRoute): string => `${route.id}:${route.kind}`);
    } else if (this.teamInFrontId().length > 0) {
      // Every team has a home of its own, which begins at its top.
      ForEach([this.teamInFrontId()], (_teamId: string) => {
        this.TeamMain();
      }, (teamId: string): string => teamId);
    } else {
      this.MainTabs();
    }
  }

  @Builder
  private TeamMain() {
    TeamMainView({
      store: this.store,
      palette: this.palette(),
      strings: this.strings(),
      isDark: this.isDark(),
      bottomInset: this.bottomInset,
      accountId: this.accountId(),
      accountInitial: this.accountInitial(),
      accountAvatarUrl: this.accountAvatarUrl(),
      overviewCount: this.overviewCount(),
      onOpenPage: (page: TeamPageKind, id: string): void => this.openTeamPage(this.teamInFrontId(), page, id),
      onJoinAction: (teamId: string, act: string): void => this.teamJoinAction(teamId, act),
      onOpenWaiting: (teamId: string, requestId: string): void => this.openWaitingDevice(teamId, requestId),
      onOpenVerifyCert: (origin: string): void => this.openCertVerifyOverlay(origin, true, true),
      onOpenUpdates: (): void => this.openUpdates(),
      onOpenSettings: (): void => this.openSettings(),
      onOpenSwitcher: (): void => { this.computerPickerOpen = true; },
      onPickHost: (id: string | null): void => this.handlePickComputer(id),
      onAddComputer: (): void => this.store.openPairingSheet(),
      onManageComputers: (): void => this.openHosts(),
      onOpenOverview: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'overview' }),
    });
  }

  // Turning a phone swaps the compact and split slots. A page in one of them is rebuilt, which ends its desktop session.
  @Builder
  private FullScreenSlot() {
    ForEach(this.navStack.slice(this.navStack.length - 1)
      .filter((route: NavRoute): boolean => route.kind === 'host_desktop'), (route: NavRoute) => {
      RemoteDesktopPage({
        store: this.store,
        hostId: route.hostId ?? '',
        palette: this.palette(),
        language: this.strings().language,
        onBack: (): void => { this.popRoute(); },
      });
    }, (route: NavRoute): string => `${route.id}:${route.kind}`);
  }

  @Builder
  private SplitSidebarSlot() {
    if (this.isSettingsSplitActive() && this.showsDockedSidebarNow()) {
      SettingsPage({
        isDark: this.isDark(),
        store: this.store,
        palette: this.palette(),
        strings: this.strings(),
        subPage: $settingsSubPage,
        trail: $settingsTrail,
        notifHostId: $settingsNotifHostId,
        scroll: this.settingsScroll,
        splitRole: 'sidebar',
        onBack: (): void => { this.closeSettingsFromSidebar(); },
        onSelectSubPage: (): void => { this.returnToSettingsSubPage(); },
        onOpenHosts: (): void => {
          this.hostsRemoteAccessHostId = '';
          this.openFromSettingsSidebar({ id: this.nextRouteId(), kind: 'hosts' });
        },
        onOpenHost: (hId: string): void => {
          this.openFromSettingsSidebar({ id: this.nextRouteId(), kind: 'host_view', hostId: hId });
        },
        onAddComputer: (): void => { this.store.openPairingSheet(); },
        onOpenHome: (): void => this.selectSectionFromSidebar(0),
        onOpenUpdates: (): void => this.openUpdates(),
        onOpenBots: (): void => {
          this.openFromSettingsSidebar({ id: this.nextRouteId(), kind: 'bots_list' });
        },
        onOpenWorkflows: (): void => {
          this.openFromSettingsSidebar({ id: this.nextRouteId(), kind: 'workflow_library', hostId: '' });
        },
        onOpenMarketplace: (space: MarketplaceSpace, category: MarketplaceCategory): void => {
          const resolvedHostId = this.store.selectedHostId ?? this.store.hosts[0]?.id ?? '';
          this.openFromSettingsSidebar({
            id: this.nextRouteId(),
            kind: 'market',
            hostId: resolvedHostId,
            marketSpace: space,
            marketCategory: category,
          });
        },
      });
    } else {
      Stack({ alignContent: Alignment.Top }) {
        Stack({ alignContent: Alignment.Bottom }) {
          HomeSessionsTab({
            store: this.store,
            palette: this.palette(),
            strings: this.strings(),
            isDark: this.isDark(),
            topSpace: TAB_TOP_BAR_HEIGHT,
            bottomSpace: Math.max(24, this.bottomInset + 20) + this.store.requestBarHeight,
            scopeHostId: this.store.selectedHostId ?? '',
            hideGreeting: true,
            transparentBackground: true,
            sidebarSectionIndex: this.currentTab,
            onSelectSidebarSection: (idx: number): void => this.selectSectionFromSidebar(idx),
            onSelectSession: (sessionId: string): void => {
              this.openSessionInStack(sessionId);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenTask: (hostId: string, taskId: string): void => {
              this.openTask(hostId, taskId);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenProject: (hostId: string, projectPath: string | null): void => {
              this.openProject(hostId, projectPath);
              this.dismissDrawerIfCompactSplit();
            },
            onNewSessionInProject: (hostId: string, projectPath: string | null): void => {
              this.openNewSession(hostId, projectPath);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenProjectPanel: (hostId: string, projectPath: string, panel: 'files' | 'changes' | 'artifacts'): void => {
              this.openProjectPanel(hostId, projectPath, panel);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenWorktreeSettings: (hostId: string, projectPath: string, projectName: string): void => {
              this.openWorktreeSettingsRoute(hostId, projectPath, projectName);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenNewSubSession: (parentId: string): void => {
              this.openSubSessionPage(parentId, 'newSubSession');
              this.dismissDrawerIfCompactSplit();
            },
            onOpenArchived: (hostId: string | null): void => {
              this.openArchived(hostId, null);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenHost: (hostId: string): void => {
              this.openHostView(hostId);
              this.dismissDrawerIfCompactSplit();
            },
            onAddComputer: (): void => {
              this.store.openPairingSheet();
              this.dismissDrawerIfCompactSplit();
            },
            onOpenBots: (): void => {
              this.openBotsList();
              this.dismissDrawerIfCompactSplit();
            },
            onOpenBot: (hostId: string, botId: string): void => {
              this.openBot(hostId, botId);
              this.dismissDrawerIfCompactSplit();
            },
            onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): void => {
              void this.handleHomeBotAction(hostId, botId, action);
              this.dismissDrawerIfCompactSplit();
            },
            onCreateBot: (hostId: string): void => {
              this.openNewBotPage(hostId);
              this.dismissDrawerIfCompactSplit();
            },
            onDockScroll: (_delta: number, _atTop: boolean): void => {},
            onScrollStateChange: (scrolled: boolean): void => {
              this.tabScrolled = scrolled;
            },
          });

          Row() {
            RequestBar({
              store: this.store,
              palette: this.palette(),
              lang: this.strings().language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark(),
              onOpenSheet: (): void => {
                this.store.openRequestSheet();
              },
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, bottom: Math.max(12, this.bottomInset + 8) })
          .hitTestBehavior(HitTestMode.Transparent);
        }
        .width('100%')
        .height('100%');

        TabTopBar({
          store: this.store,
          currentTab: 0,
          scrolled: this.tabScrolled,
          accountId: this.accountId(),
          accountInitial: this.accountInitial(),
          accountAvatarUrl: this.accountAvatarUrl(),
          overviewCount: this.overviewCount(),
          overviewReadyCount: this.store.overviewReadyCount(),
          usageBusy: this.usageRefreshing(),
          topInset: 0,
          palette: this.palette(),
          lang: this.strings().language,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark(),
          compact: true,
          showSidebarToggle: false,
          showNewSessionButton: true,
          onOpenSettings: (): void => {
            this.openSettings();
            this.dismissDrawerIfCompactSplit();
          },
          onOpenComputerSheet: (): void => { this.computerPickerOpen = true; },
          onPickHost: (id: string | null): void => this.handlePickComputer(id),
          onAddComputer: (): void => {
            this.store.openPairingSheet();
            this.dismissDrawerIfCompactSplit();
          },
          onManageComputers: (): void => {
            this.openHosts();
            this.dismissDrawerIfCompactSplit();
          },
          onOpenOverview: (): void => {
            this.pushRoute({ id: this.nextRouteId(), kind: 'overview' });
            this.dismissDrawerIfCompactSplit();
          },
          onOpenSearch: (): void => {
            this.pushRoute({ id: this.nextRouteId(), kind: 'search' });
            this.dismissDrawerIfCompactSplit();
          },
          onNewBot: (): void => {
            this.openNewBotPage();
            this.dismissDrawerIfCompactSplit();
          },
          onNewRoutine: (): void => {
            this.openNewRoutine();
            this.dismissDrawerIfCompactSplit();
          },
          onRefreshUsage: (): void => {
            if (!this.usageRefreshing()) this.usageRefresh++;
          },
          onNewSession: (): void => {
            this.openNewSession();
            this.dismissDrawerIfCompactSplit();
          },
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(Color.Transparent);
    }
  }

  @Builder
  private SplitEmptyDetailState() {
    Column({ space: 14 }) {
      Image($r('app.media.onboarding_fox'))
        .width(52)
        .height(52)
        .objectFit(ImageFit.Contain)
        .margin({ bottom: 2 });

      Column({ space: 6 }) {
        Text(systemTabletStrings(this.strings().language).shellSelectSessionTitle)
          .fontSize(scaledFont(20, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette().ink)
          .textAlign(TextAlign.Center);

        Text(systemTabletStrings(this.strings().language).shellSelectSessionEmpty)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontColor(this.palette().ink3)
          .textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 340 });
      }
      .alignItems(HorizontalAlign.Center);

      Button({ type: ButtonType.Normal }) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette().primaryInk });
          Text(this.strings().newSession)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette().primaryInk);
        }
        .padding({ left: 18, right: 20 });
      }
      .height(42)
      .backgroundColor(this.palette().primaryBg)
      .border({
        width: 0.5,
        color: this.palette().controlTint,
        radius: this.palette().radii.control,
      })
      .borderRadius(this.palette().radii.control)
      .clip(true)
      .margin({ top: 4 })
      .onClick((): void => this.openNewSession());

      Row({ space: 6 }) {
        YuyuIcon({ icon: 'keyboard', iconSize: 14, tint: this.palette().ink3 });
        Text(systemTabletStrings(this.strings().language).shortcutsTitle)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette().ink3);
        Text('Ctrl')
          .fontSize(11)
          .fontColor(this.palette().ink2)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(6)
          .backgroundColor(this.palette().subtle)
          .border({ width: 0.5, color: this.palette().line });
        Text('+')
          .fontSize(11)
          .fontColor(this.palette().faint);
        Text('/')
          .fontSize(11)
          .fontColor(this.palette().ink2)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(6)
          .backgroundColor(this.palette().subtle)
          .border({ width: 0.5, color: this.palette().line });
      }
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(10)
      .onClick((): void => { this.showingShortcuts = true; });
    }
    .width('100%')
    .height('100%')
    .padding(32)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .backgroundColor(this.palette().app);
  }

  @Builder
  private NarrowSplitHomeDetail() {
    Stack({ alignContent: Alignment.Top }) {
      Stack({ alignContent: Alignment.Bottom }) {
        HomeSessionsTab({
          store: this.store,
          palette: this.palette(),
          strings: this.strings(),
          isDark: this.isDark(),
          topSpace: TAB_TOP_BAR_HEIGHT,
          bottomSpace: Math.max(24, this.bottomInset + 20) + this.store.requestBarHeight,
          scopeHostId: this.store.selectedHostId ?? '',
          hideGreeting: false,
          onSelectSession: (sessionId: string): void => this.openSessionInStack(sessionId),
          onOpenTask: (hostId: string, taskId: string): void => this.openTask(hostId, taskId),
          onOpenProject: (hostId: string, projectPath: string | null): void => this.openProject(hostId, projectPath),
          onNewSessionInProject: (hostId: string, projectPath: string | null): void =>
            this.openNewSession(hostId, projectPath),
          onOpenProjectPanel: (hostId: string, projectPath: string, panel: 'files' | 'changes' | 'artifacts'): void =>
            this.openProjectPanel(hostId, projectPath, panel),
          onOpenWorktreeSettings: (hostId: string, projectPath: string, projectName: string): void =>
            this.openWorktreeSettingsRoute(hostId, projectPath, projectName),
          onOpenNewSubSession: (parentId: string): void => this.openSubSessionPage(parentId, 'newSubSession'),
          onOpenArchived: (hostId: string | null): void => this.openArchived(hostId, null),
          onOpenHost: (hostId: string): void => this.openHostView(hostId),
          onAddComputer: (): void => this.store.openPairingSheet(),
          onOpenBots: (): void => this.openBotsList(),
          onOpenBot: (hostId: string, botId: string): void => this.openBot(hostId, botId),
          onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): void => {
            void this.handleHomeBotAction(hostId, botId, action);
          },
          onCreateBot: (hostId: string): void => this.openNewBotPage(hostId),
          onOpenVerifyCert: (origin: string): void => this.openCertVerifyOverlay(origin, true, true),
          onOpenUpdates: (): void => this.openUpdates(),
          onDockScroll: (_delta: number, _atTop: boolean): void => {},
          onScrollStateChange: (scrolled: boolean): void => {
            this.tabScrolled = scrolled;
          },
        });

        Row() {
          RequestBar({
            store: this.store,
            palette: this.palette(),
            lang: this.strings().language,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark(),
            onOpenSheet: (): void => {
              this.store.openRequestSheet();
            },
          });
        }
        .width('100%')
        .constraintSize({ maxWidth: 560 })
        .padding({ left: 16, right: 16, bottom: Math.max(12, this.bottomInset + 8) })
        .hitTestBehavior(HitTestMode.Transparent);
      }
      .width('100%')
      .height('100%');

      TabTopBar({
        store: this.store,
        currentTab: 0,
        scrolled: this.tabScrolled,
        accountId: this.accountId(),
        accountInitial: this.accountInitial(),
        accountAvatarUrl: this.accountAvatarUrl(),
        overviewCount: this.overviewCount(),
        overviewReadyCount: this.store.overviewReadyCount(),
        usageBusy: this.usageRefreshing(),
        topInset: 0,
        palette: this.palette(),
        lang: this.strings().language,
        textSizeIndex: this.store.textSizeIndex,
        isDark: this.isDark(),
        compact: false,
        showSidebarToggle: true,
        showNewSessionButton: true,
        onToggleSidebar: (): void => {
          if (this.layoutMetrics().canDockSidebar) {
            this.sidebarOpenWide = !this.sidebarOpenWide;
          } else {
            this.sidebarOpenCompact = !this.sidebarOpenCompact;
          }
        },
        onOpenSettings: (): void => this.openSettings(),
        onOpenComputerSheet: (): void => { this.computerPickerOpen = true; },
        onPickHost: (id: string | null): void => this.handlePickComputer(id),
        onAddComputer: (): void => this.store.openPairingSheet(),
        onManageComputers: (): void => this.openHosts(),
        onOpenOverview: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'overview' }),
        onOpenSearch: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'search' }),
        onNewBot: (): void => this.openNewBotPage(),
        onNewRoutine: (): void => this.openNewRoutine(),
        onRefreshUsage: (): void => {
          if (!this.usageRefreshing()) this.usageRefresh++;
        },
        onNewSession: (): void => this.openNewSession(),
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette().app);
  }

  @Builder
  private SplitDetailSlot() {
    if (this.topRoute() !== undefined) {
      ForEach(this.navStack.slice(this.navStack.length - 1), (route: NavRoute) => {
        this.ActiveNavRoute(route);
      }, (route: NavRoute): string => `${route.id}:${route.kind}`);
    } else if (this.currentTab === 1) {
      Column() {
        ArtifactsTabView({
          dark: this.isDark(),
          store: this.store,
          palette: this.palette(),
          strings: this.strings(),
          bottomSpace: Math.max(24, this.bottomInset + 16),
          onDockScroll: (): void => {},
          onOpenArtifact: (art: ArtifactSummary, initialSheet?: string): void =>
            this.openArtifactViewer(art, initialSheet),
          onOpenSession: (sid: string): void => this.openSessionWithExternalPlan(sid),
        });
      }
      .width('100%')
      .height('100%')
      .padding({ top: 52 });
    } else if (this.currentTab === 2) {
      Stack({ alignContent: Alignment.TopEnd }) {
        RoutinesTabView({
          store: this.store,
          palette: this.palette(),
          lang: this.strings().language,
          topSpace: 52,
          bottomSpace: Math.max(24, this.bottomInset + 16),
          onDockScroll: (): void => {},
          onOpenRoutine: (rt: Routine): void => this.openRoutine(rt.hostId, rt.id),
          onOpenSession: (sid: string): void => this.openSessionInStack(sid),
          onNewRoutine: (tpl?: RoutineExample): void => this.openNewRoutine(tpl),
        });

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'plus', iconSize: 17, tint: this.palette().ink });
        }
        .width(36)
        .height(36)
        .borderRadius(18)
        .margin({ top: 8, right: 16 })
        .backgroundColor(this.palette().subtle)
        .border({ width: 0.5, color: this.palette().line })
        .onClick((): void => this.openNewRoutine());
      }
      .width('100%')
      .height('100%');
    } else if (this.currentTab === 3) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Column() {
          UsageTabView({
            store: this.store,
            palette: this.palette(),
            strings: this.strings(),
            bottomSpace: Math.max(24, this.bottomInset + 16),
            refreshRequest: this.usageRefresh,
            onBusy: (busy: boolean) => { this.usageBusy = busy; },
            onDockScroll: (): void => {},
            onOpenAgent: (hostId: string, agentId: string): void => this.openHostAgentDetail(hostId, agentId),
          });
        }
        .width('100%')
        .height('100%')
        .padding({ top: 52 });

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette().ink2 });
        }
        .width(36)
        .height(36)
        .borderRadius(18)
        .margin({ top: 8, right: 16 })
        .backgroundColor(this.palette().subtle)
        .border({ width: 0.5, color: this.palette().line })
        .onClick((): void => {
          if (!this.usageRefreshing()) this.usageRefresh++;
        });
      }
      .width('100%')
      .height('100%');
    } else if (this.activeBotId.length > 0) {
      BotPage({
        store: this.store,
        hostId: this.activeBotHostId,
        botId: this.activeBotId,
        palette: this.palette(),
        strings: this.strings(),
        showBackButton: false,
        isDark: this.isDark(),
        topInset: 0,
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenChat: (hId: string, bId: string, cId: string, quote?: string): void =>
          this.openBotChat(hId, bId, cId, quote ?? ''),
        onOpenPanel: (hId: string, bId: string, tab: BotPanelTab): void => this.openBotPanel(hId, bId, tab),
        onOpenSettings: (hId: string, bId: string, tab: BotSettingsTab): void => this.openBotSettings(hId, bId, tab),
        onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
        onOpenPlugin: (hId: string, pId: string): void => this.openPluginHome(hId, pId),
        onBrowseMemoryPlugins: (hId: string): void => this.openMemoryPluginsMarketplace(hId),
      });
    } else if (this.store.activeSessionId !== null) {
      SessionDetailPage({
        onOpenVoiceSettings: (): void => this.openSettings('voice'),
        onSubSessions: (id: string, page: 'subSessions' | 'newSubSession'): void => this.openSubSessionPage(id, page),
        store: this.store,
        sessionId: this.store.activeSessionId,
        searchEntryId: '',
        palette: this.palette(),
        strings: this.strings(),
        splitDetail: true,
        showBackButton: false,
        showPanelButton: !this.showsSplitWorkbenchToggle(),
        swarmPanelOpen: this.isSwarmPanelOpen(),
        externalActionSignal: this.sessionActionSignal,
        isDark: this.isDark(),
        topInset: this.topInset,
        onBack: (): void => { this.popRoute(); },
        onOpenWorkbench: (panel?: SessionPanelKind): void => this.openSessionWorkbench(panel),
        onOpenSwarm: (): void => this.openSessionWorkbenchTarget({ kind: 'swarm' }),
        onOpenSwarmApproval: (approval: SwarmPendingApproval): void => this.openSwarmWithApproval(approval),
        onOpenComputerPanel: (): void => this.openSessionWorkbenchTarget({ kind: 'computer' }),
        onOpenSession: (fullSessionId: string): void => this.openSessionInStack(fullSessionId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenBotChat: (hId: string, bId: string, cId: string, quote?: string): void =>
          this.openBotChat(hId, bId, cId, quote ?? ''),
        onOpenBotTasks: (hId: string, bId: string, reqId?: string): void =>
          this.openBotPanel(hId, bId, 'tasks', reqId),
        onOpenNewBot: (hId: string, prefill: NewBotPrefill): void => this.openNewBotPage(hId, prefill),
        onOpenRoutine: (hId: string, rId: string): void => this.openRoutine(hId, rId),
        onOpenTask: (hId: string, tId: string, left?: ReadingPlace): void => this.openTask(hId, tId, left),
        takePlace: (id: string): ReadingPlace | undefined => this.takePlace(id),
        onOpenTaskDocument: (hId: string, artId: string, ver: number, title: string): void =>
          this.openTaskDocument(hId, '', artId, ver, title, ''),
        onOpenUsage: (hId: string): void => this.switchToUsageForHost(hId),
        onOpenMcpServer: (hId: string, srvId: string): void => this.openMcpServer(hId, srvId),
        onManageMcp: (hId: string): void => this.openMcpManage(hId),
      });
    } else if (this.showsNarrowSplitHomeRoot()) {
      this.NarrowSplitHomeDetail();
    } else {
      this.SplitEmptyDetailState();
    }
  }

  @Builder
  private SplitBotColumnContent() {
    if (this.store.botById(this.activeBotHostId, this.activeBotId) !== undefined) {
      if (this.botColumnTab === 'tasks') {
        BotTasksView({
          store: this.store,
          hostId: this.activeBotHostId,
          bot: this.store.botById(this.activeBotHostId, this.activeBotId)!,
          palette: this.palette(),
          lang: this.strings().language,
          isDark: this.isDark(),
          onOpenSession: (fid: string): void => this.openSessionInStack(fid),
          onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
          onOpenChat: (hId: string, bId: string, cId: string): void => this.openBotChat(hId, bId, cId),
          onOpenWorkRecord: (hId: string, bId: string): void => this.openBotWorkRecord(hId, bId),
          onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl, this.activeBotHostId); },
        });
      } else if (this.botColumnTab === 'memory') {
        BotMemoryView({
          store: this.store,
          hostId: this.activeBotHostId,
          bot: this.store.botById(this.activeBotHostId, this.activeBotId)!,
          palette: this.palette(),
          lang: this.strings().language,
          isDark: this.isDark(),
          onOpenSession: (fid: string, entryId: string): void => this.openSessionInStack(fid, entryId),
          onOpenHostMemory: (hId: string): void => this.openHostManage(hId, 'memory'),
          onOpenPlugin: (hId: string, pId: string): void => this.openPluginHome(hId, pId),
          onBrowseMemoryPlugins: (hId: string): void => this.openMemoryPluginsMarketplace(hId),
          onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl, this.activeBotHostId); },
        });
      } else {
        BotSpaceView({
          store: this.store,
          hostId: this.activeBotHostId,
          bot: this.store.botById(this.activeBotHostId, this.activeBotId)!,
          palette: this.palette(),
          lang: this.strings().language,
          isDark: this.isDark(),
          onOpenArtifactLink: (rawUrl: string): void => { void this.openArtifactLink(rawUrl, this.activeBotHostId); },
        });
      }
    }
  }

  @Builder
  private SplitOverviewColumnContent() {
    if (this.overviewDetailRowId.length > 0) {
      OverviewDetailPage({
        store: this.store,
        rowId: this.overviewDetailRowId,
        hostId: this.overviewDetailHostId,
        hostScope: this.store.selectedHostId,
        topInset: 0,
        bottomInset: this.bottomInset,
        embedded: true,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        onBack: (): void => {
          this.overviewDetailRowId = '';
          this.overviewDetailHostId = '';
        },
        onOpenSession: (sessionId: string): void => this.openSessionInStack(sessionId),
        onOpenTask: (hId: string, tId: string): void => this.openTask(hId, tId),
        onOpenBot: (hId: string, bId: string): void => this.openBot(hId, bId),
        onOpenDocument: (hId: string, artId: string, title: string, ver?: number): void =>
          this.openTaskDocument(hId, '', artId, ver ?? 1, title, ''),
        onOpenArtifactLink: (rawUrl: string, hId: string): void => { void this.openArtifactLink(rawUrl, hId); },
        onOpenLink: (url: string): void => { this.handleLinkOrArtifact(url, this.overviewDetailHostId); },
      });
    }
  }

  @Builder
  private SplitWorkbenchSlot() {
    if (this.workbenchContextKind() === 'session' && this.store.activeSessionId !== null) {
      ForEach([this.activeSessionHostId()], (hostId: string) => {
        SessionWorkbenchPane({
          store: this.store,
          hostId: hostId,
          sessionId: this.store.activeSessionId ?? '',
          projectPath: this.activeSessionFolder(),
          turnsCount: this.activeSessionTurnsCount(),
          initialTarget: this.workbenchTarget,
          palette: this.palette(),
          strings: this.strings(),
          isDark: this.isDark(),
          onCollapsePane: (): void => { this.workbenchOpen = false; },
          onSessionAction: (action: WorkbenchSessionAction): void => this.triggerSessionAction(action),
          onOpenSession: (fullId: string): void => this.openSessionInStack(fullId),
          onHandoffToComposer: (prompt: string): void => this.handoffToActiveComposer(prompt),
          onOpenPluginSettings: (pluginId: string): void => this.openWorkbenchPlugins(hostId, pluginId),
          onOpenMarketplace: (): void => this.openWorkbenchPlugins(hostId),
        });
      }, (hostId: string): string => hostId);
    } else if (this.workbenchContextKind() === 'bot') {
      TabletWorkbenchColumn({
        contextKind: 'bot',
        title: this.store.botById(this.activeBotHostId, this.activeBotId)?.name ?? '',
        selectedBotTab: this.botColumnTab,
        floating: !this.layoutMetrics().canDockSidebar,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        textSizeIndex: this.store.textSizeIndex,
        hasCustomPanelContent: this.store.botById(this.activeBotHostId, this.activeBotId) !== undefined,
        customPanelContent: (): void => { this.SplitBotColumnContent(); },
        onClose: (): void => { this.workbenchOpen = false; },
        onSelectBotTab: (tab: AdaptiveBotColumnTab): void => { this.botColumnTab = tab; },
      });
    } else if (this.workbenchContextKind() === 'overview') {
      TabletWorkbenchColumn({
        contextKind: 'overview',
        floating: !this.layoutMetrics().canDockSidebar,
        palette: this.palette(),
        lang: this.strings().language,
        isDark: this.isDark(),
        textSizeIndex: this.store.textSizeIndex,
        hasCustomPanelContent: this.overviewDetailRowId.length > 0,
        customPanelContent: (): void => { this.SplitOverviewColumnContent(); },
        onClose: (): void => { this.workbenchOpen = false; },
      });
    }
  }

  /**
   * The request the sheet shows, or the last one once none waits: a theme change draws the sheet again
   * before the `if` around it is checked (#267).
   */
  private shownPairingRequest(): PendingPairingCard {
    if (this.store.frontPairingRequest !== null) this.lastPairingRequest = this.store.frontPairingRequest;
    return this.lastPairingRequest!;
  }

  /** Reads the request itself: handed over, it would stay the first one after that was answered. */
  @Builder
  private PairingRequestOverlay() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.protectedPalette().scrim)
        .onClick((): void => {
          this.store.dismissPairingRequestSheet();
        });

      PairingRequestSheet({
        store: this.store,
        request: this.shownPairingRequest(),
        palette: this.protectedPalette(),
        strings: this.strings(),
        bottomInset: this.bottomInset,
        queueCount: this.store.pendingPairingCount,
        onDismiss: () => {
          this.store.dismissPairingRequestSheet();
        },
      });
    }
    .width('100%')
    .height('100%')
    .enabled(!this.security.locked)
    .visibility(this.security.locked ? Visibility.Hidden : Visibility.Visible);
  }

  @Builder
  private MainTabs() {
    WithTheme({ colorMode: this.isDark() ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      Stack({ alignContent: Alignment.Top }) {
        Stack({ alignContent: Alignment.Bottom }) {
          HdsTabs({ barPosition: BarPosition.End, index: this.currentTab, controller: this.tabsController }) {
            TabContent() {
              HomeSessionsTab({
                store: this.store,
                palette: this.palette(),
                strings: this.strings(),
                isDark: this.isDark(),
                topSpace: TAB_TOP_BAR_HEIGHT,
                bottomSpace: this.dockSpace(true),
                scopeHostId: this.store.selectedHostId ?? '',
                demoPinSessionId: this.demoPinSessionId,
                onSelectSession: (sessionId: string): void => this.openSessionInStack(sessionId),
                onOpenTask: (hostId: string, taskId: string): void => this.openTask(hostId, taskId),
                onOpenProject: (hostId: string, projectPath: string | null): void => this.openProject(hostId, projectPath),
                onNewSessionInProject: (hostId: string, projectPath: string | null): void =>
                  this.openNewSession(hostId, projectPath),
                onOpenProjectPanel: (hostId: string, projectPath: string, panel: 'files' | 'changes' | 'artifacts'): void =>
                  this.openProjectPanel(hostId, projectPath, panel),
                onOpenWorktreeSettings: (hostId: string, projectPath: string, projectName: string): void =>
                  this.openWorktreeSettingsRoute(hostId, projectPath, projectName),
                onOpenNewSubSession: (parentId: string): void => this.openSubSessionPage(parentId, 'newSubSession'),
                onOpenArchived: (hostId: string | null): void => this.openArchived(hostId, null),
                onOpenHost: (hostId: string): void => this.openHostView(hostId),
                onAddComputer: (): void => this.store.openPairingSheet(),
                onOpenBots: (): void => this.openBotsList(),
                onOpenBot: (hostId: string, botId: string): void => this.openBot(hostId, botId),
                onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): void => {
                  void this.handleHomeBotAction(hostId, botId, action);
                },
                onCreateBot: (hostId: string): void => this.openNewBotPage(hostId),
                onOpenVerifyCert: (origin: string): void => this.openCertVerifyOverlay(origin, true, true),
                onOpenUpdates: (): void => this.openUpdates(),
                onDockScroll: (delta: number, atTop: boolean): void => this.handleDockScroll(delta, atTop),
                onScrollStateChange: (scrolled: boolean): void => {
                  if (this.currentTab === 0) this.tabScrolled = scrolled;
                },
              });
            }
            .tabBar(this.DockItem(this.dockTabs()[0]))

            TabContent() {
              Column() {
                ArtifactsTabView({
                  dark: this.isDark(),
                  store: this.store,
                  palette: this.palette(),
                  strings: this.strings(),
                  bottomSpace: this.dockSpace(true),
                  onDockScroll: (delta: number, atTop: boolean): void => this.handleDockScroll(delta, atTop),
                  onOpenArtifact: (art: ArtifactSummary, initialSheet?: string): void =>
                    this.openArtifactViewer(art, initialSheet),
                  onOpenSession: (sid: string): void => this.openSessionWithExternalPlan(sid),
                });
              }
              .width('100%')
              .height('100%')
              .padding({ top: TAB_TOP_BAR_HEIGHT });
            }
            .onWillShow(() => this.store.showArtifactLibrary(true))
            .onWillHide(() => this.store.showArtifactLibrary(false))
            .tabBar(this.DockItem(this.dockTabs()[1]))

            TabContent() {
              RoutinesTabView({
                store: this.store,
                palette: this.palette(),
                lang: this.strings().language,
                topSpace: TAB_TOP_BAR_HEIGHT + 10,
                bottomSpace: this.dockSpace(true),
                onDockScroll: (delta: number, atTop: boolean): void => this.handleDockScroll(delta, atTop),
                onOpenRoutine: (rt: Routine): void => this.openRoutine(rt.hostId, rt.id),
                onOpenSession: (sid: string): void => this.openSessionInStack(sid),
                onNewRoutine: (tpl?: RoutineExample): void => this.openNewRoutine(tpl),
              });
            }
            .tabBar(this.DockItem(this.dockTabs()[2]))

            TabContent() {
              if (this.currentTab === 3) {
                Column() {
                  UsageTabView({
                    store: this.store,
                    palette: this.palette(),
                    strings: this.strings(),
                    bottomSpace: this.dockSpace(true),
                    refreshRequest: this.usageRefresh,
                    onBusy: (busy: boolean) => { this.usageBusy = busy; },
                    onDockScroll: (delta: number, atTop: boolean): void => this.handleDockScroll(delta, atTop),
                    onOpenAgent: (hostId: string, agentId: string): void => this.openHostAgentDetail(hostId, agentId),
                  });
                }
                .width('100%')
                .height('100%')
                .padding({ top: TAB_TOP_BAR_HEIGHT });
              }
            }
            .tabBar(this.DockItem(this.dockTabs()[3]))
          }
          .barOverlap(true)
          .barHeight(DOCK_HEIGHT)
          .barFloatingStyle({
            barBottomMargin: `${this.hdsTabBarBottomMargin()}vp`,
            gradientMask: { maskColor: this.palette().app },
            systemMaterialEffect: GLASS_MATERIAL,
            miniBar: {
              miniBarBuilder: (): void => this.ComposeButton(),
              miniBarWidth: { smallWidth: `${DOCK_HEIGHT}vp`, mediumWidth: `${DOCK_HEIGHT}vp`, largeWidth: `${DOCK_HEIGHT}vp` },
              onBarStyleChange: (_miniStyle: HdsBarStyle, tabStyle: HdsBarStyle) => {
                this.dockExpanded = tabStyle === HdsBarStyle.EXPAND;
              },
            },
          })
          .scrollable(false)
          .animationDuration(0)
          .onChange((index: number) => {
            this.currentTab = index;
            backSteps.tab = index;
            this.tabScrolled = false;
          })
          .width('100%')
          .height('100%');

          // Global floating Liquid Glass RequestBar directly above the bottom tab bar across every tab root
          Row() {
            RequestBar({
              store: this.store,
              palette: this.palette(),
              lang: this.strings().language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark(),
              onOpenSheet: (): void => {
                this.store.openRequestSheet();
              },
            });
          }
          .width('100%')
          .padding({ left: 14, right: 14, bottom: this.requestBarBottomMargin() })
          .hitTestBehavior(HitTestMode.Transparent);
        }
        .width('100%')
        .height('100%');

        // Unified scroll-reactive TabTopBar across all 4 tab roots
        TabTopBar({
          store: this.store,
          currentTab: this.currentTab,
          scrolled: this.tabScrolled,
          accountId: this.accountId(),
          accountInitial: this.accountInitial(),
          accountAvatarUrl: this.accountAvatarUrl(),
          overviewCount: this.overviewCount(),
          overviewReadyCount: this.store.overviewReadyCount(),
          usageBusy: this.usageRefreshing(),
          topInset: 0,
          palette: this.palette(),
          lang: this.strings().language,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark(),
          onOpenSettings: (): void => this.openSettings(),
          onOpenComputerSheet: (): void => { this.computerPickerOpen = true; },
          onPickHost: (id: string | null): void => this.handlePickComputer(id),
          onAddComputer: (): void => this.store.openPairingSheet(),
          onManageComputers: (): void => this.openHosts(),
          onOpenOverview: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'overview' }),
          onOpenSearch: (): void => this.pushRoute({ id: this.nextRouteId(), kind: 'search' }),
          onNewBot: (): void => this.openNewBotPage(),
          onNewRoutine: (): void => this.openNewRoutine(),
          onRefreshUsage: (): void => {
            if (!this.usageRefreshing()) this.usageRefresh++;
          },
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette().app);
    }
  }

  private cardEditorTitle(): string {
    const words = sessionCardText(this.strings().language === 'zh-CN');
    return this.editCard?.name === 'Bot' ? words.chooseBot :
      this.editCard?.name === 'Project' ? words.chooseProject : words.chooseComputer;
  }

  @Builder
  private CardChoicePage() {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Text(this.cardEditorTitle())
          .layoutWeight(1)
          .fontSize(scaledFont(20, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
        Button(sessionCardText(this.strings().language === 'zh-CN').cancel)
          .backgroundColor(this.palette().subtle)
          .fontColor(this.palette().ink)
          .onClick(() => this.closeCardEditor())
      }
      .width('100%')
      Scroll() {
        Column({ space: 8 }) {
          Button(this.editCard?.name === 'Overview' ? sessionCardText(this.strings().language === 'zh-CN').all :
            sessionCardText(this.strings().language === 'zh-CN').automatic)
            .width('100%')
            .backgroundColor(!this.editCard?.selected ? this.palette().primaryBg : this.palette().subtle)
            .fontColor(!this.editCard?.selected ? this.palette().primaryInk : this.palette().ink)
            .onClick(() => { void this.pickCardOption(''); })
          ForEach(this.editOptions, (option: CardOption) => {
            Column({ space: 4 }) {
              Text(option.title)
                .fontSize(scaledFont(16, this.store.textSizeIndex))
                .fontColor(this.editCard?.selected === option.id ? this.palette().primaryInk : this.palette().ink)
              if (option.computer) {
                Text(option.computer)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.editCard?.selected === option.id ? this.palette().primaryInk : this.palette().ink3)
              }
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
            .padding(14)
            .backgroundColor(this.editCard?.selected === option.id ? this.palette().primaryBg : this.palette().subtle)
            .borderRadius(14)
            .onClick(() => { void this.pickCardOption(option.id); })
          }, (option: CardOption): string => JSON.stringify(option))
        }
        .width('100%')
      }
      .layoutWeight(1)
      .align(Alignment.Top)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 18, right: 18, top: this.topInset + 16, bottom: this.bottomInset + 16 })
    .backgroundColor(this.palette().app)
  }

  @Builder
  private ComposeButton() {
    Stack() {
      YuyuIcon({ icon: 'edit', iconSize: 24, tint: this.palette().ink });
    }
    .width('100%')
    .height('100%')
    .accessibilityText(this.strings().newSession)
    .onClick(() => {
      this.openNewSession();
    });
  }

  @Builder
  private DockItem(tab: DockTab) {
    // Pending request counts live on the global floating RequestBar rather than bottom tab bar dots.
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({
        icon: tab.icon,
        iconSize: 23,
        tint: this.currentTab === tab.index ? this.palette().ink : this.palette().ink3,
      });
    }
    .width('100%')
    .height('100%')
    .accessibilityText(tab.label);
  }
}
