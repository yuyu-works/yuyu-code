// Instant English & Simplified Chinese localization table for Kettu for HarmonyOS.

export type AppLanguage = 'en' | 'zh-CN';

export interface YuyuStrings {
  language: AppLanguage;
  // Tabs & Navigation
  tabSessions: string;
  tabBots: string;
  tabArtifacts: string;
  tabRoutines: string;
  tabUsage: string;
  youWorkflows: string;
  navHosts: string;
  navSettings: string;
  newSession: string;
  back: string;

  // Welcome & Pairing
  welcomeTagline: string;
  welcomeSubtitle: string;
  pairComputer: string;
  pairTitle: string;
  pairScanQr: string;
  pairPasteLink: string;
  pairLinkPlaceholder: string;
  pairConnect: string;
  pairInvalidLink: string;
  pairCodeNotFound: string;
  pairRateLimited: string;
  pairVerifying: string;
  pairCodeHint: string;
  pairDone: string;
  connecting: string;
  pairFailed: string;
  chatFailed: string;
  sendFailed: string;
  pendingOnHost: string;
  retry: string;
  agent: string;
  projectPath: string;
  noAgents: string;
  noOnlineHost: string;

  // Onboarding (Kettu for Android WelcomeScreen)
  onbWelcomeTitle: string;
  onbWelcomeSubtitle: string;
  onbAnyNetwork: string;
  onbEncrypted: string;
  onbSignIn: string;
  onbContinueLocal: string;
  onbFooter: string;
  onbGreeting: string;
  languageSystem: string;
  onbRemoteAccess: string;
  onbPairTitle: string;
  onbPairBody: string;
  onbScanCode: string;
  onbPasteLink: string;
  onbPaste: string;
  onbPairComputer: string;
  onbSkip: string;
  onbLocalNoPush: string;
  onbInvalidCode: string;

  // Inbox
  searchPlaceholder: string;
  allComputers: string;
  sectionNeedsYou: string;
  sectionRunning: string;
  sectionRecent: string;

  // Session Thread & Composer
  approvalAllow: string;
  approvalDeny: string;
  approvalResolved: string;
  questionSubmit: string;
  questionSubmitted: string;
  composerPlaceholder: string;
  composerSend: string;
  composerQueue: string;
  composerStop: string;
  queuedLabel: string;
  contextLabel: string;

  // Hosts
  hostsTitle: string;
  addComputer: string;
  hostsOnline: string;
  hostsOffline: string;
  hostsAddRow: string;
  hostsDaemonFooter: string;
  hostsCantConnect: string;
  hostsReconnect: string;
  hostsDetails: string;
  hostsLanHost: string;
  hostsRelayRegion: string;
  hostsRelayLabel: string;
  hostsRunningSuffix: string;
  hostsNeedsYouSuffix: string;
  hostsNeedYouSuffix: string;
  hostsProjectOne: string;
  hostsProjectMany: string;
  hostsSessionOne: string;
  hostsSessionMany: string;
  hostsSavedOne: string;
  hostsSavedMany: string;
  hostsMemLabel: string;
  hostsSystemLabel: string;
  hostsVersionLabel: string;
  hostsRouteLabel: string;
  hostsAddressLabel: string;
  hostsLatencyLabel: string;
  hostsRemoveFromDevice: string;
  hostsRemoveConfirmTitle: string;
  hostsRemoveConfirmBody: string;
  hostsRemoveAction: string;
  hostsRemoveFooter: string;
  hostsPendingApprovalTitle: string;
  hostsPendingApprovalBody: string;
  hostsPendingReview: string;
  hostsRouteDirectBadge: string;
  hostsRouteOfficialBadge: string;
  hostsRouteOfficialRegionBadge: string;
  hostsRouteOwnBadge: string;
  hostsDualRelaySubtitle: string;
  hostRoutePrefHeader: string;
  hostRoutePrefAuto: string;
  hostRoutePrefOwn: string;
  hostRoutePrefOfficial: string;
  hostRoutePrefAutoDesc: string;
  hostRoutePrefOwnDesc: string;
  hostRoutePrefOfficialDesc: string;
  hostDetailsSection: string;
  hostChannelsLabel: string;
  hostChannelsDualPinned: string;
  hostChannelsDual: string;
  hostChannelsOfficial: string;
  hostChannelsOwnPinned: string;
  hostChannelsOwn: string;
  hostChannelsDirectOnly: string;
  hostDeviceNameLabel: string;
  hostRemoteAccessRow: string;
  hostRemoteAccessSub: string;
  hostUpdatePairing: string;
  hostOneWayNote: string;
  connectionDirect: string;
  connectionRelay: string;
  connectionOffline: string;
  unpairHost: string;

  // Preview Tabs
  botsSubtitle: string;
  artifactsSubtitle: string;
  usageSubtitle: string;
  planLimitsHeader: string;
  resetsInPrefix: string;

  // Settings
  settingsAppearance: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
  settingsLanguage: string;
  settingsTextSize: string;
  settingsConnection: string;
  settingsRelayUrl: string;
  settingsAbout: string;
  settingsEncryptionNote: string;

  // Appearance page (Kettu for iOS AppearanceView): text size header/footer and sample,
  // reduced motion, app icon and language rows.
  textSizeAsInSystem: string;
  textSizeUseSystem: string;
  textSizeFooter: string;
  textSizeSampleUser: string;
  textSizeSampleReply: string;
  reduceMotion: string;
  appIconUnsupported: string;
  languageFooter: string;

  // Home shell & You screen (Kettu for Android HomeScreen / YouScreen)
  greetMorning: string;
  greetAfternoon: string;
  greetEvening: string;
  greetLate: string;
  homeNeedYouOne: string;
  homeNeedYou: string;
  homeRunning: string;
  homeReady: string;
  homeNothing: string;
  homeNoSessions: string;
  homeNoComputers: string;
  homeAllCount: string;
  homeNoProject: string;
  homeConnectFirst: string;
  homeConnectFirstBody: string;
  homeNow: string;
  homeMinutes: string;
  homeDays: string;
  homeHoursAgo: string;
  homeYesterday: string;
  localeCode: string;
  taskStartedHere: string;
  taskRound: string;
  taskWaiting: string;
  taskFailed: string;
  taskYourReview: string;
  taskYourTurn: string;
  taskCantStart: string;
  taskNeedsYou: string;
  taskCancelled: string;
  taskExpand: string;
  taskCollapse: string;
  navOverview: string;
  navSearch: string;
  navAccount: string;

  // Overview screen (Kettu for Android OverviewScreen / iOS Overview): Inbox / Flow / Timeline modes
  ovModeInbox: string;
  ovModeFlow: string;
  ovModeTimeline: string;
  ovChipAll: string;
  ovNeedsYou: string;
  ovReady: string;
  ovRunning: string;
  ovStopped: string;
  ovAllDone: string;
  ovStepsSuffix: string;
  ovEarlierWindow: string;
  ovNow: string;
  ovHoursShort: string;
  ovMinutesShort: string;
  ovSecondsShort: string;
  ovCollapsedRunning: string;
  ovCollapsedStopped: string;
  ovCaughtUpTitle: string;
  ovCaughtUpBody: string;
  ovEmptyTitle: string;
  ovEmptyBody: string;
  ovMore: string;
  sessionListFailed: string;
  hostStorageFailed: string;
  youTitle: string;
  youSignInTitle: string;
  youSignInBody: string;
  youSignInButton: string;
  youLocalMode: string;
  accountTitle: string;
  accountChangeOnWeb: string;
  accountProfileFootnote: string;
  accountPlanHeader: string;
  accountDevicesLimit: string;
  accountCloudStorageLimit: string;
  accountPlanFooter: string;
  accountSignedInOn: string;
  accountDevicesFooter: string;
  accountDeleteAction: string;
  accountDeleteFooter: string;
  accountDevicesLoadFailed: string;
  accountTryAgain: string;
  accountDeviceSignOutFailed: string;
  accountDeviceSignOutFailedBody: string;
  accountSignOut: string;
  accountThisPhone: string;
  accountThisTablet: string;
  accountThisComputer: string;
  accountThisDevice: string;
  youStarLead: string;
  youStarAccent: string;
  youStarButton: string;
  youComputers: string;
  youAddComputer: string;
  youThisDevice: string;
  youName: string;
  youNotifications: string;
  youAppIcon: string;
  youSecurity: string;
  youStorage: string;
  youConnection: string;
  youRelay: string;
  youNeedsAccount: string;
  youAboutSupport: string;
  youReport: string;
  youHelp: string;
  youWhatsNew: string;
  youAbout: string;
  youColorMode: string;
  youOn: string;
  youOff: string;

  // Storage sub page (Kettu for iOS StorageView): total kept, one row per use with size and Clear
  storageKeptOnDevice: string;
  storageSessionCache: string;
  storageSessionCacheNote: string;
  storageArtifacts: string;
  storageArtifactsNote: string;
  storageLinkIcons: string;
  storageLinkIconsNote: string;
  storageClear: string;
  storageClearing: string;
  storageClearNote: string;
  storageClearFailed: string;

  // Device name dialog & About page (Kettu for Android EditDeviceNameDialog / AboutSettingsSubScreen)
  deviceNameDialogTitle: string;
  deviceNameDialogHint: string;
  deviceNameUpdated: string;
  actionSave: string;
  actionCancel: string;
  actionDone: string;
  actionCopied: string;
  aboutTitle: string;
  aboutAppLine: string;
  aboutSoftwareUpdate: string;
  aboutUpdateCheck: string;
  aboutUpdateCheckHint: string;
  aboutUpdateChecking: string;
  aboutUpdateCheckingHint: string;
  aboutUpdateAvailable: string;
  aboutUpdateAvailableHint: string;
  aboutUpdateDownloadHap: string;
  aboutUpdateOpenRelease: string;
  aboutUpdateRecheck: string;
  aboutUpdateFailed: string;
  aboutUpdateFailedNetwork: string;
  aboutUpdateFailedRateLimited: string;
  aboutUpdateFailedInvalid: string;
  aboutUpdateFailedHttp: string;
  aboutUpToDate: string;
  aboutUpToDateHint: string;
  aboutWebsite: string;
  aboutPrivacy: string;
  aboutLicenses: string;
  aboutTrademarkNote: string;
  aboutDiagnostics: string;
  aboutDiagnosticsNote: string;
  aboutCopyDiagnostics: string;

  // Help sub screen (Kettu for iOS HelpView): docs, what's new, report, GitHub star
  helpTitle: string;
  helpDocs: string;
  helpStarred: string;
  helpReportNote: string;

  // Account device list & quick-connect (Kettu for iOS "On your account")
  acctDevicesTitle: string;
  acctRefresh: string;
  acctOnlineRegionHint: string;
  acctConnect: string;
  acctAdded: string;
  acctRemoteOff: string;
  acctOffline: string;
  acctUnreachable: string;
  pairDiscoveryHint: string;
  pairDiscoveryDaemonHint: string;
  pfSignedOut: string;
  pfWrongAccount: string;
  pfHostOffline: string;
  pfUnreachable: string;
  pfRejected: string;
  pfBusy: string;
  pfCoolingDown: string;
  pfUpdateClient: string;
  pfUpdateHost: string;
  pfOtherAccount: string;
  pfUnknown: string;

  // Connection settings (Kettu for iOS ConnectionView)
  connOfficialTitle: string;
  connOfficialAccountNeeded: string;
  connOfficialOnNote: string;
  connOfficialOffNote: string;
  connNeedsAccountFooter: string;
  connRelayNodes: string;
  connTestSpeeds: string;
  connTesting: string;
  connAutomatic: string;
  connAutomaticNote: string;
  connAutomaticOwnNote: string;
  connOwnRelay: string;
  connOfficialOffOwnNote: string;
  connNeedsAccountOwnFooter: string;
  connInUse: string;
  connStandby: string;
  connEachComputer: string;
  connMoveNote: string;
  connRelaySees: string;
  connNeverSees: string;
  connSeesAccount: string;
  connSeesComputer: string;
  connSeesWhen: string;
  connSeesData: string;
  connNeverSessions: string;
  connNeverCode: string;
  connNeverSignIns: string;
  connNeverAnything: string;
  connE2eNote: string;
  connLan: string;
  connMainRelay: string;
  connStatusConnected: string;
  connStatusStandby: string;
  connStatusUnreachable: string;
  connReconnecting: string;
  connOfficialOffIsolationNote: string;
  connOfficialRegionRow: string;
  connChoose: string;
  connRecommended: string;
  connPickerTitle: string;
  connPickerAutoNote: string;
  connPickerFooter: string;
  connPerHostRouteNote: string;
  connPausedLanOnly: string;

  // Remote access management subpage for a connected computer
  raTitle: string;
  raStatusSection: string;
  raEnabledTitle: string;
  raAlwaysOn: string;
  raStatusRunning: string;
  raStatusStopped: string;
  raHostNameLabel: string;
  raHostNameEditTitle: string;
  raRelaysSection: string;
  raOfficialRelayTitle: string;
  raOfficialAutoNote: string;
  raProbeSpeed: string;
  raProbing: string;
  raRegionsExpand: string;
  raRegionsCollapse: string;
  raNoRegions: string;
  raRegionOnline: string;
  raRegionStandby: string;
  raOwnRelayTitle: string;
  raOwnNotConfigured: string;
  raOwnCertPinned: string;
  raOwnKeyLabel: string;
  raRetryRelay: string;
  raDirectSection: string;
  raDirectLabel: string;
  raDirectActive: string;
  raDirectInactive: string;
  raDevicesSection: string;
  raNoDevices: string;
  raDeviceThis: string;
  raDeviceOnline: string;
  raDeviceOffline: string;
  raDeviceRevoke: string;
  raRevokeConfirmTitle: string;
  raRevokeConfirmBody: string;
  raRevokeSelfBody: string;
  raOfflineWarnTitle: string;
  raOfflineWarnOfficialBody: string;
  raOfflineWarnOwnBody: string;
  raNoRelayWarnTitle: string;
  raNoRelayWarnBody: string;
  raWarnContinue: string;
  raHostReadOnlyNote: string;
  raLoadFailed: string;
  raActionFailed: string;

  // New session composer & menus (Kettu for iOS NewSessionView / ModelMenu / ModeMenu)
  nsDescribeTask: string;
  nsNoComputer: string;
  nsBrowseFolder: string;
  nsFolderNote: string;
  nsFolderHome: string;
  nsFolderDrives: string;
  nsFolderCount: string;
  nsFolderUp: string;
  nsFolderOpen: string;
  nsFolderTarget: string;
  nsFolderFailed: string;
  nsFolderClose: string;
  nsNoProject: string;
  nsLocal: string;
  nsPermissionMode: string;
  nsModel: string;
  nsSpeed: string;
  nsQuality: string;
  nsCost: string;
  nsMoreModels: string;
  nsSearchModels: string;
  nsNoModelsMatch: string;
  nsSwitchAgent: string;
  nsAgentsOn: string;
  nsVaries: string;
  nsStartSession: string;
  nsStartFailed: string;
  nsClose: string;
  nsGreetMorning: string;
  nsGreetAfternoon: string;
  nsGreetEvening: string;
  nsGreetLate: string;
  nsHiKettu: string;
  nsFrom: string;

  // Security & Biometric Lock (HarmonyOS @kit.UserAuthenticationKit + Window privacy mode)
  secAppLockTitle: string;
  secAppLockSubFace: string;
  secAppLockSubFingerprint: string;
  secAppLockSubBiometric: string;
  secAppLockSubPin: string;
  secAppLockSubUnavailable: string;
  secNoAuthBanner: string;
  secAutoLockHeader: string;
  secAutoLockImmediate: string;
  secAutoLock1Min: string;
  secAutoLock5Min: string;
  secAutoLock15Min: string;
  secAutoLockFooter: string;
  secMethodsHeader: string;
  secMethodFace: string;
  secMethodFingerprint: string;
  secMethodBiometric: string;
  secMethodPin: string;
  secStatusAvailable: string;
  secStatusNotEnrolled: string;
  secStatusUnsupported: string;
  secAllowPinTitle: string;
  secAllowPinSub: string;
  secLockNow: string;
  secPrivacyHeader: string;
  secHideRecentsTitle: string;
  secHideRecentsSub: string;
  secLocalOnlyFooter: string;
  secPromptEnable: string;
  secPromptDisable: string;
  secPromptUnlock: string;
  secLockedTitle: string;
  secLockedSubFace: string;
  secLockedSubFingerprint: string;
  secLockedSubBiometric: string;
  secLockedSubPin: string;
  secUnlockButton: string;
  secVerifying: string;
  secErrFailed: string;
  secErrTimeout: string;
  secErrLockedOut: string;
  secErrNotEnrolled: string;
  secErrUnsupported: string;
  secErrBusy: string;
  secErrPinExpired: string;
  secErrGeneric: string;

  // Remote same-account discovery approval sheet
  discTitleSingle: string;
  discTitleGroup: string;
  discCodeHintWaiting: string;
  discCodeHintSyncing: string;
  discCodeHintReady: string;
  discTargetComputer: string;
  discTargetComputers: string;
  discRequestingDevice: string;
  discOneWayNotice: string;
  discLater: string;
  discDeviceNameLabel: string;
  discDeviceNamePlaceholder: string;
  discKnownDevice: string;
  discDontAdd: string;
  discAllow: string;
  discAllowing: string;
  discDeclining: string;
  discAuthPrompt: string;
  discSendFailed: string;
  discExpiresInMinSec: string;
  discExpiresInSec: string;
  discExpired: string;
  // Input preferences (device-local), What's New, Plan limits display, Star, Host settings
  youInput: string;
  inputReturnToSend: string;
  inputReturnToSendNote: string;
  inputWhileRunningHeader: string;
  inputModeQueue: string;
  inputModeQueueSub: string;
  inputModeSteer: string;
  inputModeSteerSub: string;
  inputDeviceLocalFooter: string;
  youPlanLimitDisplay: string;
  planLimitUsed: string;
  planLimitLeft: string;
  whatsNewThisVersion: string;
  whatsNewEveryRelease: string;
  starViaAccount: string;
  starStarring: string;
  starThanks: string;
  starQuietPrompt: string;
  hostPromptSuggestions: string;
  hostPromptSuggestionsSub: string;
  hostCloudOffBadge: string;
  hostCloudOffNote: string;
  homeStyleProjectList: string;
  homeStyleExpandableTree: string;
  homeLayoutByComputer: string;
  homeLayoutFlatList: string;
  homeSortBy: string;
  homeSortCustom: string;
  homeSortRecentActivity: string;
  homeSortRecentShort: string;
  homeSortName: string;
  homeShowEmptyProjects: string;
  homeShowBots: string;
  homeCollapseAll: string;
  homeExpandAll: string;
  homeCollapseAllProjects: string;
  homeExpandAllProjects: string;
  homeTreeOpenProject: string;
  homeTreeAllCount: string;
  homeTreeEmpty: string;
  homeTreeWaiting: string;
  homeTreeLimit: string;
  homeTreeFailed: string;
  homeSessionPin: string;
  homeSessionUnpin: string;
  homeSessionMarkUnread: string;
  homeSessionArchive: string;
  homeEmptyHiddenPill: string;
  homeCollapseHost: string;
  homeExpandHost: string;
  homeShowOnlyHost: string;
  homeComputerSettings: string;
  homeWaitingCount: string;
  homeRunningCount: string;
  homeUpdateNeeded: string;
  homeUpdating: string;
  homeHeaderRelay: string;
  homeHeaderOfflineSince: string;
  homeNoProjectsYet: string;
  homeEmptyProjectsOne: string;
  homeEmptyProjectsMany: string;
  homeShowAction: string;
  homeProjectCountOne: string;
  homeProjectCountMany: string;
  homeSyncedWithDesktop: string;
  homeOrderTabProjects: string;
  homeOrderTabComputers: string;
  homeComputersOrderNote: string;
  homeFlatOrderNote: string;
  homeDoubleTapExpand: string;
  homeDoubleTapCollapse: string;
  homeProjectOptions: string;
  ownDiscSectionTitle: string;
  ownDiscOnlineHint: string;
  ownDiscEmpty: string;
  ownDiscKeyRefused: string;
  ownDiscUnsupported: string;
  ownDiscUnreachable: string;
  ownDiscConfigTitle: string;
  ownDiscConfigSubtitle: string;
  ownDiscLinkPlaceholder: string;
  ownDiscInvalidLink: string;
  ownDiscStorageFailed: string;
  ownDiscSave: string;
  ownDiscReplace: string;
  ownDiscClear: string;
  ownDiscKeyLabel: string;
  ownDiscConfiguredNote: string;
  ownDiscConfigureEntry: string;
  ownDiscConfigureHint: string;
  pairViaOwnRelay: string;
  pfOwnHostOffline: string;
  pfOwnUnreachable: string;
  raDiscoverableLabel: string;
  raDiscoverableOn: string;
  raDiscoverableOff: string;
  raDiscoverableInactive: string;
  raDiscoverableBothNote: string;
  raDiscoverableOfficialNote: string;
  raDiscoverableOwnNote: string;
  raDiscoverableOffNote: string;
  raDiscoverableDisabledNote: string;
}

const EN_STRINGS: YuyuStrings = {
  tabSessions: 'Sessions',
  tabBots: 'Bots',
  tabArtifacts: 'Artifacts',
  tabRoutines: 'Routines',
  tabUsage: 'Usage',
  youWorkflows: 'Workflows',
  navHosts: 'Computers',
  navSettings: 'Settings',
  newSession: 'New session',
  language: 'en',
  back: 'Back',

  welcomeTagline: 'Beauty is productivity.',
  welcomeSubtitle:
    'Reach Claude Code, Codex, OpenCode, Pi, and 44 more coding agents on your computers — end-to-end encrypted.',
  pairComputer: 'Pair a computer',
  pairTitle: 'Add computer',
  pairScanQr: 'Scan QR code',
  pairPasteLink: 'Or enter an 8-character code or paste a pairing link from Add device or `yuyu pair`',
  pairLinkPlaceholder: 'K7M9-P4X2 / https://code.anzhiyu.com/pair#...',
  pairConnect: 'Connect & verify',
  pairInvalidLink: 'Enter a valid 8-character code (such as K7M9-P4X2) or Yuyu Code pairing link.',
  pairCodeNotFound: 'This pairing code is invalid, expired, or already used. Run `yuyu pair` or open Add device for a new code.',
  pairRateLimited: 'Too many pairing code attempts. Wait a moment and try again.',
  pairVerifying: 'Confirm this 6-digit code on your computer',
  pairCodeHint: 'Noise IKpsk1 handshake verified. Approve this HarmonyOS device on your computer to finish pairing.',
  pairDone: 'Codes match',
  connecting: 'Connecting…',
  pairFailed: 'Pairing failed. Check the computer and try a fresh pairing link.',
  chatFailed: 'Couldn’t load the conversation from the computer.',
  sendFailed: 'Delivery was not confirmed. Check the conversation before retrying.',
  pendingOnHost: 'This session needs your attention on the computer.',
  retry: 'Retry',
  agent: 'Agent',
  projectPath: 'Project directory (optional)',
  noAgents: 'No agents are available on this computer.',
  noOnlineHost: 'Connect a computer to start a session.',
  onbWelcomeTitle: 'Welcome to Yuyu Code',
  onbWelcomeSubtitle: 'Claude Code, Codex and the other agents on your computers, wherever you are.',
  onbAnyNetwork: 'Any network',
  onbEncrypted: 'End-to-end encrypted',
  onbSignIn: 'Sign in',
  onbContinueLocal: 'Continue without an account',
  onbFooter: 'Free and open source. Your code stays with you.',
  onbGreeting: "Hi, I'm Yuyu Code",
  languageSystem: 'System',
  onbRemoteAccess: 'Settings › Remote access',
  onbPairTitle: 'Pair your computer',
  onbPairBody: 'Open Settings › Remote access › Add device on your computer (or run yuyu pair on a server), then scan the QR code or paste the link.',
  onbScanCode: 'Scan code',
  onbPasteLink: 'Enter pairing code or link',
  onbPaste: 'Paste',
  onbPairComputer: 'Pair computer',
  onbSkip: 'Skip for now',
  onbLocalNoPush: 'Without an account there are no push notifications; you see what needs you when you open Yuyu Code.',
  onbInvalidCode: 'Not a valid Yuyu Code pairing code',

  searchPlaceholder: 'Search sessions, projects, computers…',
  allComputers: 'All computers',
  sectionNeedsYou: 'Needs you',
  sectionRunning: 'Running',
  sectionRecent: 'Recent',

  approvalAllow: 'Allow',
  approvalDeny: 'Deny',
  approvalResolved: 'Responded',
  questionSubmit: 'Submit answer',
  questionSubmitted: 'Answered',
  composerPlaceholder: 'Message agent…',
  composerSend: 'Send',
  composerQueue: 'Queue',
  composerStop: 'Stop',
  queuedLabel: 'Queued',
  contextLabel: 'Context',

  hostsTitle: 'Computers',
  addComputer: 'Add computer',
  hostsOnline: 'Online',
  hostsOffline: 'Offline',
  hostsAddRow: 'Add a computer…',
  hostsDaemonFooter: 'Yuyu Code must be running on the computer, as the app or as the daemon.',
  hostsCantConnect: 'Can’t connect',
  hostsReconnect: 'Reconnect',
  hostsDetails: 'Details',
  hostsLanHost: 'LAN · %s',
  hostsRelayRegion: 'Official relay · %s',
  hostsRelayLabel: 'Official relay',
  hostsRunningSuffix: ' running',
  hostsNeedsYouSuffix: ' needs you',
  hostsNeedYouSuffix: ' need you',
  hostsProjectOne: ' project',
  hostsProjectMany: ' projects',
  hostsSessionOne: ' session',
  hostsSessionMany: ' sessions',
  hostsSavedOne: '1 session saved on this device',
  hostsSavedMany: '%d sessions saved on this device',
  hostsMemLabel: 'Mem',
  hostsSystemLabel: 'System',
  hostsVersionLabel: 'Yuyu Code',
  hostsRouteLabel: 'Connection',
  hostsAddressLabel: 'Address',
  hostsLatencyLabel: 'Latency',
  hostsRemoveFromDevice: 'Remove from this device',
  hostsRemoveConfirmTitle: 'Remove %s from this device?',
  hostsRemoveConfirmBody: 'Its saved sessions leave this device. Sessions and settings on the computer stay, and you can pair again any time.',
  hostsRemoveAction: 'Remove',
  hostsRemoveFooter: 'Its saved copy here goes too. Sessions and settings on the computer stay.',
  hostsPendingApprovalTitle: '{count} pending connection',
  hostsPendingApprovalBody: '{device} wants to connect to {host}',
  hostsPendingReview: 'Review',
  hostsRouteDirectBadge: 'Direct',
  hostsRouteOfficialBadge: 'Official relay',
  hostsRouteOfficialRegionBadge: 'Official · %s',
  hostsRouteOwnBadge: 'Own relay',
  hostsDualRelaySubtitle: 'Dual relay',
  hostRoutePrefHeader: 'Relay route preference',
  hostRoutePrefAuto: 'Auto',
  hostRoutePrefOwn: 'Prefer own',
  hostRoutePrefOfficial: 'Official only',
  hostRoutePrefAutoDesc: 'Measures official and own relays and picks the faster path automatically.',
  hostRoutePrefOwnDesc: 'Uses this computer’s own relay first, falling back to official relay when unreachable.',
  hostRoutePrefOfficialDesc: 'Routes through the official relay only and skips this computer’s own relay.',
  hostDetailsSection: 'Connection details',
  hostChannelsLabel: 'Available channels',
  hostChannelsDualPinned: 'Official + Own relay (cert pinned)',
  hostChannelsDual: 'Official + Own relay',
  hostChannelsOfficial: 'Official relay',
  hostChannelsOwnPinned: 'Own relay (cert pinned)',
  hostChannelsOwn: 'Own relay',
  hostChannelsDirectOnly: 'Local network only',
  hostDeviceNameLabel: 'This device name',
  hostRemoteAccessRow: 'Remote access & devices',
  hostRemoteAccessSub: 'Relays, paired devices, and host settings',
  hostUpdatePairing: 'Update pairing info',
  hostOneWayNote: 'One-way pairing: this device reaches {host} only; {host} never accesses this device in reverse.',
  connectionDirect: 'Direct LAN',
  connectionRelay: 'Encrypted Relay',
  connectionOffline: 'Offline',
  unpairHost: 'Unpair',

  botsSubtitle: 'Autonomous coordinators & external channels across your computers.',
  artifactsSubtitle: 'Sandboxed interactive pages, documents, and canvases from your sessions.',
  usageSubtitle: 'Live subscription plan limits and token activity across connected hosts.',
  planLimitsHeader: 'Plan limits',
  resetsInPrefix: 'Resets in ',

  settingsAppearance: 'Appearance',
  themeSystem: 'System',
  themeLight: 'Light',
  themeDark: 'Dark',
  settingsLanguage: 'Language',
  settingsTextSize: 'Text size',
  settingsConnection: 'Connection & Privacy',
  settingsRelayUrl: 'Relay server',
  settingsAbout: 'About Yuyu Code for HarmonyOS',
  settingsEncryptionNote: 'Noise_IK / IKpsk1 end-to-end encryption · AGPL-3.0 open source',
  textSizeAsInSystem: '%s, as in system',
  textSizeUseSystem: 'Use system size',
  textSizeFooter: 'Follows the text size in system settings until you move it. Replies, lists and menus scale together.',
  textSizeSampleUser: 'Add a `--json` flag to the report.',
  textSizeSampleReply: 'The report command now takes `--json`. It prints the same rows the table shows.',
  reduceMotion: 'Reduce motion',
  appIconUnsupported: 'The community preview uses a fixed app icon.',
  languageFooter: 'Agents keep answering in the language you write to them.',

  greetMorning: 'Good morning',
  greetAfternoon: 'Good afternoon',
  greetEvening: 'Good evening',
  greetLate: 'Up late',
  homeNeedYouOne: '1 needs you',
  homeNeedYou: '%d need you',
  homeRunning: '%d running',
  homeReady: '%d ready',
  homeNothing: 'Nothing needs you here',
  homeNoSessions: 'No sessions yet',
  homeNoComputers: 'No computers yet',
  homeAllCount: 'All %d',
  homeNoProject: 'No project',
  homeConnectFirst: 'Connect your first computer',
  homeConnectFirstBody: 'Pair a Mac, Windows or Linux computer running Yuyu Code.',
  homeNow: 'Now',
  homeMinutes: '%d min',
  homeDays: '%d d',
  homeHoursAgo: '%d h',
  homeYesterday: 'Yesterday',
  localeCode: 'en',
  taskStartedHere: 'Started here',
  taskRound: 'Round %d',
  taskWaiting: 'Waiting',
  taskFailed: 'Failed',
  taskYourReview: 'Your review',
  taskYourTurn: 'Your turn',
  taskCantStart: "Can't start",
  taskNeedsYou: 'Needs you',
  taskCancelled: 'Cancelled',
  taskExpand: 'Expand',
  taskCollapse: 'Collapse',
  navOverview: 'Overview',
  navSearch: 'Search',
  navAccount: 'Account',
  ovModeInbox: 'Inbox',
  ovModeFlow: 'Flow',
  ovModeTimeline: 'Timeline',
  ovChipAll: 'All',
  ovNeedsYou: 'Needs you',
  ovReady: 'Ready to deliver',
  ovRunning: 'Running',
  ovStopped: 'Stopped',
  ovAllDone: 'All steps done',
  ovStepsSuffix: 'steps',
  ovEarlierWindow: 'Earlier than this window',
  ovNow: 'Now',
  ovHoursShort: '%d h',
  ovMinutesShort: '%d min',
  ovSecondsShort: '%d s',
  ovCollapsedRunning: '%d running',
  ovCollapsedStopped: '%d stopped',
  ovCaughtUpTitle: 'All caught up',
  ovCaughtUpBody: 'No pending questions or deliveries waiting for review.',
  ovEmptyTitle: 'Nothing active across your computers',
  ovEmptyBody: 'Sessions and workflow tasks appear here as they run or finish.',
  ovMore: 'More',
  sessionListFailed: 'Could not load the session list.',
  hostStorageFailed: 'Could not access saved computers.',
  youTitle: 'You',
  youSignInTitle: 'Sign in to Yuyu Code',
  youSignInBody: 'Reach your computers from any network, and hear from them when an agent needs you.',
  youSignInButton: 'Sign in with Yuyu Code',
  youLocalMode: 'Local',
  accountTitle: 'Account',
  accountChangeOnWeb: 'Change on code.anzhiyu.com',
  accountProfileFootnote: 'Your name, photo and email are changed on code.anzhiyu.com.',
  accountPlanHeader: 'Account limits',
  accountDevicesLimit: 'Devices',
  accountCloudStorageLimit: 'Cloud storage',
  accountPlanFooter: 'Every app signed in to your account counts as a device, your computers included.',
  accountSignedInOn: 'Signed in on',
  accountDevicesFooter: 'Swipe a row to sign it out. A computer you sign out stays paired and still works on your own network.',
  accountDeleteAction: 'Delete account…',
  accountDeleteFooter: 'Opens code.anzhiyu.com, where you export your data or delete the account.',
  accountDevicesLoadFailed: "Couldn't load the devices.",
  accountTryAgain: 'Try again',
  accountDeviceSignOutFailed: "Couldn't sign out the device",
  accountDeviceSignOutFailedBody: 'Please check your connection and try again.',
  accountSignOut: 'Sign out',
  accountThisPhone: 'This phone',
  accountThisTablet: 'This tablet',
  accountThisComputer: 'This computer',
  accountThisDevice: 'This device',
  youStarLead: 'If you like Yuyu Code, ',
  youStarAccent: 'give it a star.',
  youStarButton: 'Star Yuyu Code on GitHub',
  youComputers: 'Computers',
  youAddComputer: 'Add a computer…',
  youThisDevice: 'This device',
  youName: 'Name',
  youNotifications: 'Notifications',
  youAppIcon: 'App icon',
  youSecurity: 'Security',
  youStorage: 'Storage',
  youConnection: 'Connection',
  youRelay: 'Relay',
  youNeedsAccount: 'Needs an account',
  youAboutSupport: 'About & Support',
  youReport: 'Report a problem',
  youHelp: 'Help',
  youWhatsNew: "What's new",
  youAbout: 'About Yuyu Code',
  youColorMode: 'Color mode',
  youOn: 'On',
  youOff: 'Off',

  storageKeptOnDevice: 'kept on this device',
  storageSessionCache: 'Session cache',
  storageSessionCacheNote: 'Lists and recent conversations',
  storageArtifacts: 'Artifacts and files',
  storageArtifactsNote: 'Lists and file trees',
  storageLinkIcons: 'Link icons',
  storageLinkIconsNote: 'Beside links in replies',
  storageClear: 'Clear',
  storageClearing: 'Clearing…',
  storageClearNote: 'Clearing removes only this device’s copy. Everything stays on your computers.',
  storageClearFailed: 'Couldn’t clear it',

  deviceNameDialogTitle: 'Device name',
  deviceNameDialogHint: 'Computers you pair with from now on will display this name.',
  deviceNameUpdated: 'Device name updated',
  actionSave: 'Save',
  actionCancel: 'Cancel',
  actionDone: 'Done',
  actionCopied: 'Copied',
  aboutTitle: 'About',
  aboutAppLine: 'Yuyu Code for HarmonyOS',
  aboutSoftwareUpdate: 'Software Update',
  aboutUpdateCheck: 'Check for updates',
  aboutUpdateCheckHint: 'Check for the latest HarmonyOS release',
  aboutUpdateChecking: 'Checking for updates…',
  aboutUpdateCheckingHint: 'Looking up the latest HarmonyOS release',
  aboutUpdateAvailable: 'Update available: %s',
  aboutUpdateAvailableHint: 'Installed %s. Sign the HAP locally and install in developer mode.',
  aboutUpdateDownloadHap: 'Download unsigned HAP',
  aboutUpdateOpenRelease: 'View release',
  aboutUpdateRecheck: 'Recheck',
  aboutUpdateFailed: 'Update check failed',
  aboutUpdateFailedNetwork: 'Network unavailable. Tap to retry.',
  aboutUpdateFailedRateLimited: 'Update service rate-limited. Tap to retry later.',
  aboutUpdateFailedInvalid: 'Invalid update metadata. Tap to retry.',
  aboutUpdateFailedHttp: 'Server returned %s. Tap to retry.',
  aboutUpToDate: 'Up to date',
  aboutUpToDateHint: '%s is the latest release. Tap to recheck.',
  aboutWebsite: 'Website',
  aboutPrivacy: 'Privacy',
  aboutLicenses: 'Open source licenses',
  aboutTrademarkNote: 'Agent names and marks are trademarks of their respective owners.',
  aboutDiagnostics: 'Diagnostics',
  aboutDiagnosticsNote: 'Includes app version, device model, and connection mode only—never keys or session contents.',
  aboutCopyDiagnostics: 'Copy diagnostic info',

  helpTitle: 'Help',
  helpDocs: 'Documentation',
  helpStarred: 'Starred',
  helpReportNote:
    'A report opens GitHub after you confirm what it includes. Starring opens yuyu-works/yuyu-code — sign in to GitHub to leave a star.',

  acctDevicesTitle: 'Other computers on your account',
  acctRefresh: 'Refresh',
  acctOnlineRegionHint: 'Online · Region discovered',
  acctConnect: 'Connect',
  acctAdded: 'Added',
  acctRemoteOff: 'Remote access is off on this computer',
  acctOffline: 'Offline',
  acctUnreachable: "The account's computers cannot be reached right now",
  pairDiscoveryHint: 'Check that the computer, or a paired Yuyu Code desktop or phone, shows this code, then approve this HarmonyOS device there.',
  pairDiscoveryDaemonHint: 'Headless server? Approve on a paired Yuyu Code desktop or phone, or run yuyu requests and yuyu requests add in its terminal.',
  pfSignedOut: 'Sign in again to connect to computers on your account.',
  pfWrongAccount: 'This computer is signed in to a different account.',
  pfHostOffline: 'This computer is not online. Start Yuyu Code on it and try again.',
  pfUnreachable: 'This computer could not be reached. Check the network and try again.',
  pfRejected: 'The owner did not approve this device on the computer.',
  pfBusy: 'This computer is busy with another pairing. Try again in a moment.',
  pfCoolingDown: 'Too many attempts. Wait a little and try again.',
  pfUpdateClient: 'Update Yuyu Code on this device to connect to this computer.',
  pfUpdateHost: 'Update Yuyu Code on the computer to connect to it.',
  pfOtherAccount: 'This computer is paired with another account already.',
  pfUnknown: 'The connection failed. Please try again.',

  connOfficialTitle: 'Use official relay',
  connOfficialAccountNeeded: 'Official relay',
  connOfficialOnNote: 'Used when not on your local network',
  connOfficialOffNote: 'Off: only local network or VPN',
  connNeedsAccountFooter: 'The official relay needs a Yuyu Code account. Without one this device reaches your computers on your local network or VPN only.',
  connRelayNodes: 'Relay nodes',
  connTestSpeeds: 'Test speeds',
  connTesting: 'Testing…',
  connAutomatic: 'Automatic',
  connAutomaticNote: 'Picks the fastest available path',
  connAutomaticOwnNote: 'Fastest across official and own relays',
  connOwnRelay: 'Own relay',
  connOfficialOffOwnNote: 'Off: only local network, VPN, or your own relay',
  connNeedsAccountOwnFooter: 'The official relay needs a Yuyu Code account. Computers on your own relay still connect without one.',
  connInUse: 'In use',
  connStandby: 'Standing by',
  connEachComputer: 'Each computer now',
  connMoveNote: 'Yuyu Code moves between direct and the relay by itself, without a drop.',
  connRelaySees: 'The relay sees',
  connNeverSees: 'It never sees',
  connSeesAccount: 'Your account',
  connSeesComputer: 'Which computer',
  connSeesWhen: 'When you connect',
  connSeesData: 'How much data',
  connNeverSessions: 'Sessions and prompts',
  connNeverCode: 'Code and files',
  connNeverSignIns: 'Sign-ins and keys',
  connNeverAnything: 'Anything you send',
  connE2eNote: 'Those are end-to-end encrypted between this device and each computer.',
  connLan: 'LAN',
  connMainRelay: 'Main relay',
  connStatusConnected: 'Connected',
  connStatusStandby: 'Not in use',
  connStatusUnreachable: "Can't reach the relay",
  connReconnecting: 'Connecting…',
  connOfficialOffIsolationNote:
    'Official relay is off. Computers on your own relay or local network stay connected and unaffected.',
  connOfficialRegionRow: 'Node preference',
  connChoose: 'Choose',
  connRecommended: 'Recommended',
  connPickerTitle: 'Node preference',
  connPickerAutoNote: 'Picks the fastest node automatically',
  connPickerFooter:
    'Applies to the official relay only. Per-computer own relay preferences live in each computer’s details.',
  connPerHostRouteNote:
    'Per-computer own relay preferences are managed in Computers › Computer Details.',
  connPausedLanOnly: 'LAN only (official off)',

  raTitle: 'Remote access',
  raStatusSection: 'Host status',
  raEnabledTitle: 'Allow remote access',
  raAlwaysOn: 'Always on (daemon)',
  raStatusRunning: 'Running',
  raStatusStopped: 'Off',
  raHostNameLabel: 'Computer name',
  raHostNameEditTitle: 'Rename computer',
  raRelaysSection: 'Relays',
  raOfficialRelayTitle: 'Official relay',
  raOfficialAutoNote: 'Automatic · connects to the closest official regions',
  raProbeSpeed: 'Probe',
  raProbing: 'Probing…',
  raRegionsExpand: 'Show region status (%d)',
  raRegionsCollapse: 'Hide region status',
  raNoRegions: 'No official region readings yet',
  raRegionOnline: 'Connected',
  raRegionStandby: 'Standby',
  raOwnRelayTitle: 'Own relay',
  raOwnNotConfigured: 'Not configured on this computer',
  raOwnCertPinned: 'Cert pinned',
  raOwnKeyLabel: 'Access key',
  raRetryRelay: 'Retry',
  raDirectSection: 'Local network',
  raDirectLabel: 'Direct access',
  raDirectActive: 'Available on LAN',
  raDirectInactive: 'Not listening',
  raDevicesSection: 'Paired devices',
  raNoDevices: 'No paired devices reported',
  raDeviceThis: 'This device',
  raDeviceOnline: 'Online',
  raDeviceOffline: 'Offline',
  raDeviceRevoke: 'Revoke',
  raRevokeConfirmTitle: 'Remove %s?',
  raRevokeConfirmBody: 'This device will lose remote access to this computer until paired again.',
  raRevokeSelfBody: 'You are removing this device itself. You will be disconnected from this computer until paired again.',
  raOfflineWarnTitle: 'Offline devices may lose connection',
  raOfflineWarnOfficialBody:
    '{count} paired device(s) are currently offline ({names}). Turning off the official relay means they will not receive this update and may fail to reconnect next time.',
  raOfflineWarnOwnBody:
    '{count} paired device(s) are currently offline ({names}). Turning off your own relay means they will not receive this update and may fail to reconnect next time.',
  raNoRelayWarnTitle: 'Disable all remote relays?',
  raNoRelayWarnBody:
    'Turning this off leaves no active relay for {count} paired device(s). They will only reach this computer over your local network or VPN.',
  raWarnContinue: 'Turn off anyway',
  raHostReadOnlyNote: 'This computer requires changing relay switches directly on the host.',
  raLoadFailed: 'Could not load remote access status from this computer.',
  raActionFailed: 'Could not update this setting on the computer.',

  nsDescribeTask: 'Describe a task…',
  nsNoComputer: 'No computer',
  nsBrowseFolder: 'Open a folder on {host}…',
  nsFolderNote: 'The project stays on {host}. The agent reads and writes it there.',
  nsFolderHome: 'Home',
  nsFolderDrives: 'This PC',
  nsFolderCount: 'Folders',
  nsFolderUp: 'Parent folder',
  nsFolderOpen: 'Open',
  nsFolderTarget: 'Will open',
  nsFolderFailed: 'Could not read this folder.',
  nsFolderClose: 'Close',
  nsNoProject: 'No project',
  nsLocal: 'Local',
  nsPermissionMode: 'Permission mode',
  nsModel: 'Model',
  nsSpeed: 'Speed',
  nsQuality: 'Quality',
  nsCost: 'Cost',
  nsMoreModels: 'More models',
  nsSearchModels: 'Search models',
  nsNoModelsMatch: 'No models match',
  nsSwitchAgent: 'Switch agent…',
  nsAgentsOn: 'Agents on {host}',
  nsVaries: 'Varies',
  nsStartSession: 'Start session',
  nsStartFailed: 'Couldn’t start the session',
  nsClose: 'Close',
  nsGreetMorning: 'Good morning',
  nsGreetAfternoon: 'Good afternoon',
  nsGreetEvening: 'Good evening',
  nsGreetLate: 'Up late',
  nsHiKettu: 'Hi, I’m Yuyu Code',
  nsFrom: 'From {agent}',

  secAppLockTitle: 'App Lock',
  secAppLockSubFace: 'Unlock with Face Recognition',
  secAppLockSubFingerprint: 'Unlock with Fingerprint',
  secAppLockSubBiometric: 'Unlock with Face or Fingerprint',
  secAppLockSubPin: 'Unlock with device lock screen passcode',
  secAppLockSubUnavailable: 'Set up biometrics or a lock screen passcode in System Settings first',
  secNoAuthBanner: 'No Face Recognition, Fingerprint, or lock screen passcode is set up on this device. Enroll one in HarmonyOS Settings > Biometrics & password to enable App Lock.',
  secAutoLockHeader: 'Auto-lock',
  secAutoLockImmediate: 'Immediately',
  secAutoLock1Min: 'After 1 minute',
  secAutoLock5Min: 'After 5 minutes',
  secAutoLock15Min: 'After 15 minutes',
  secAutoLockFooter: 'Require verification when returning to Yuyu Code after leaving the app for this long.',
  secMethodsHeader: 'System authentication',
  secMethodFace: 'Face Recognition',
  secMethodFingerprint: 'Fingerprint',
  secMethodBiometric: 'Biometrics',
  secMethodPin: 'Device passcode',
  secStatusAvailable: 'Available',
  secStatusNotEnrolled: 'Not set up',
  secStatusUnsupported: 'Not supported',
  secAllowPinTitle: 'Allow device passcode',
  secAllowPinSub: 'Fall back to the system lock screen passcode when biometrics are unavailable.',
  secLockNow: 'Lock Yuyu Code now',
  secPrivacyHeader: 'Privacy',
  secHideRecentsTitle: 'Hide content in app switcher',
  secHideRecentsSub: 'Uses HarmonyOS privacy window mode to mask multitasking previews and block screenshots.',
  secLocalOnlyFooter: 'Verification runs locally through HarmonyOS User Authentication Kit. Yuyu Code never accesses or uploads your biometric data.',
  secPromptEnable: 'Verify to enable App Lock',
  secPromptDisable: 'Verify to turn off App Lock',
  secPromptUnlock: 'Unlock Yuyu Code',
  secLockedTitle: 'Yuyu Code is locked',
  secLockedSubFace: 'Verify with Face Recognition to continue.',
  secLockedSubFingerprint: 'Verify with Fingerprint to continue.',
  secLockedSubBiometric: 'Verify with biometrics or device passcode to continue.',
  secLockedSubPin: 'Verify with your device passcode to continue.',
  secUnlockButton: 'Unlock',
  secVerifying: 'Verifying…',
  secErrFailed: 'Verification failed. Try again.',
  secErrTimeout: 'Verification timed out. Try again.',
  secErrLockedOut: 'Too many failed attempts. Wait a moment or use your device passcode.',
  secErrNotEnrolled: 'No biometric credential or lock screen passcode is set up on this device.',
  secErrUnsupported: 'This device does not support the requested authentication method.',
  secErrBusy: 'System authentication is busy. Try again in a moment.',
  secErrPinExpired: 'Your device lock screen passcode has expired. Update it in System Settings.',
  secErrGeneric: 'Verification could not be completed. Try again.',

  discTitleSingle: '{device} wants to connect to {host}',
  discTitleGroup: '{device} wants to connect to {count} computers',
  discCodeHintWaiting: 'Waiting for the other device to confirm this code…',
  discCodeHintSyncing: 'Syncing verification code across computers…',
  discCodeHintReady: 'Check that this 6-digit code matches the new device.',
  discTargetComputer: 'Computer',
  discTargetComputers: 'Computers',
  discRequestingDevice: 'Requesting device',
  discOneWayNotice: 'One-way access: approving only lets {device} control {host}; it never opens {device} in reverse.',
  discLater: 'Later',
  discDeviceNameLabel: 'Device name',
  discDeviceNamePlaceholder: 'Name shown on your computer',
  discKnownDevice: 'Known device',
  discDontAdd: "Don't add",
  discAllow: 'Allow',
  discAllowing: 'Allowing…',
  discDeclining: 'Declining…',
  discAuthPrompt: 'Verify to allow this device',
  discSendFailed: 'Could not reach the computer. Try again.',
  discExpiresInMinSec: '{min}m {sec}s left',
  discExpiresInSec: '{sec}s left',
  discExpired: 'Expired',
  youInput: 'Input',
  inputReturnToSend: 'Return sends',
  inputReturnToSendNote: 'Shift + Return inserts a new line on hardware keyboards.',
  inputWhileRunningHeader: 'While a turn is running',
  inputModeQueue: 'Queue',
  inputModeQueueSub: 'Holds your message until the current turn finishes.',
  inputModeSteer: 'Send now',
  inputModeSteerSub: 'Guides the running turn when the agent supports steering, or stops and sends.',
  inputDeviceLocalFooter: 'Saved on this device only. Long-press the Send button in a session to flip between Queue and Send now for one message.',
  youPlanLimitDisplay: 'Plan limits',
  planLimitUsed: 'Used',
  planLimitLeft: 'Left',
  whatsNewThisVersion: 'this version',
  whatsNewEveryRelease: 'Every release on GitHub',
  starViaAccount: 'via @{account}',
  starStarring: 'Starring…',
  starThanks: 'Starred — thank you!',
  starQuietPrompt: 'Enjoying Yuyu Code? Star it on GitHub',
  hostPromptSuggestions: 'Prompt suggestions',
  hostPromptSuggestionsSub: 'Suggest a likely follow-up in the empty composer after a turn.',
  hostCloudOffBadge: 'Cloud off',
  hostCloudOffNote: 'Yuyu Code Cloud is turned off on this computer. Reports save locally and cloud sharing is disabled.',
  homeStyleProjectList: 'Project list',
  homeStyleExpandableTree: 'Expandable tree',
  homeLayoutByComputer: 'By computer',
  homeLayoutFlatList: 'Flat list',
  homeSortBy: 'Sort by',
  homeSortCustom: 'Custom',
  homeSortRecentActivity: 'Recent activity',
  homeSortRecentShort: 'Recent',
  homeSortName: 'Name',
  homeShowEmptyProjects: 'Show empty projects',
  homeShowBots: 'Show Bots',
  homeCollapseAll: 'Collapse all',
  homeExpandAll: 'Expand all',
  homeCollapseAllProjects: 'Collapse all projects',
  homeExpandAllProjects: 'Expand all projects',
  homeTreeOpenProject: 'Open project',
  homeTreeAllCount: 'All {n}',
  homeTreeEmpty: 'Empty',
  homeTreeWaiting: 'Waiting',
  homeTreeLimit: 'Limit',
  homeTreeFailed: 'Failed',
  homeSessionPin: 'Pin',
  homeSessionUnpin: 'Unpin',
  homeSessionMarkUnread: 'Mark as unread',
  homeSessionArchive: 'Archive',
  homeEmptyHiddenPill: '{n} empty hidden',
  homeCollapseHost: 'Collapse {host}',
  homeExpandHost: 'Expand {host}',
  homeShowOnlyHost: 'Show only {host}',
  homeComputerSettings: 'Computer settings',
  homeWaitingCount: '{n} waiting',
  homeRunningCount: '{n} running',
  homeUpdateNeeded: 'Update needed',
  homeUpdating: 'Updating…',
  homeHeaderRelay: 'Relay',
  homeHeaderOfflineSince: 'Offline · {when}',
  homeNoProjectsYet: 'No projects yet',
  homeEmptyProjectsOne: '1 project with no sessions',
  homeEmptyProjectsMany: '{n} projects with no sessions',
  homeShowAction: 'Show',
  homeProjectCountOne: '1 project',
  homeProjectCountMany: '{n} projects',
  homeSyncedWithDesktop: 'Synced with desktop',
  homeOrderTabProjects: 'Projects',
  homeOrderTabComputers: 'Computers',
  homeComputersOrderNote: 'Applies to Home and the computer switcher on this device. Offline computers can still be reordered.',
  homeFlatOrderNote: 'Flat order is saved on this device across computers, without changing desktop project order.',
  homeDoubleTapExpand: 'Double-tap to expand',
  homeDoubleTapCollapse: 'Double-tap to collapse',
  homeProjectOptions: 'Project options',
  ownDiscSectionTitle: 'Computers on your own relay',
  ownDiscOnlineHint: 'Online · Own relay',
  ownDiscEmpty: 'No unpaired computers are online on this relay right now.',
  ownDiscKeyRefused: 'This relay refused the saved access key. It may have been rotated or revoked — update the link in Connection or Add computer.',
  ownDiscUnsupported: 'This relay does not support computer discovery yet. Update yuyu-relay on your server and try again.',
  ownDiscUnreachable: 'Cannot reach your own relay right now. Check the network or relay server.',
  ownDiscConfigTitle: 'Own relay discovery',
  ownDiscConfigSubtitle: 'Find and pair online computers through your self-hosted relay without a Yuyu Code account.',
  ownDiscLinkPlaceholder: 'https://relay.example.com#key=krk_...',
  ownDiscInvalidLink: 'Enter a valid own-relay link with an access key (https://host#key=krk_...). Official code.anzhiyu.com domains and remote plain HTTP are not allowed.',
  ownDiscStorageFailed: 'Could not store the access key securely on this device.',
  ownDiscSave: 'Save & discover',
  ownDiscReplace: 'Replace',
  ownDiscClear: 'Remove',
  ownDiscKeyLabel: 'Access key',
  ownDiscConfiguredNote: 'The access key is encrypted in HarmonyOS Asset Store and never sent to Yuyu Code servers.',
  ownDiscConfigureEntry: 'Discover via own relay',
  ownDiscConfigureHint: 'Paste your relay link (#key=krk_...) to find computers without signing in',
  pairViaOwnRelay: 'Via own relay · %s',
  pfOwnHostOffline: 'This computer is not connected to your own relay. Start Yuyu Code on it and check its own relay status.',
  pfOwnUnreachable: 'Could not reach your own relay. Check the network, relay address, and TLS pin.',
  raDiscoverableLabel: 'Discoverable',
  raDiscoverableOn: 'On',
  raDiscoverableOff: 'Off',
  raDiscoverableInactive: 'Inactive',
  raDiscoverableBothNote: 'Visible to devices signed in to your Yuyu Code account or holding your own relay access key. Pairing still requires approving the 6-digit code.',
  raDiscoverableOfficialNote: 'Visible to devices signed in to the same Yuyu Code account. Pairing still requires approving the 6-digit code.',
  raDiscoverableOwnNote: 'Visible to devices holding your own relay access key without signing in. Pairing still requires approving the 6-digit code.',
  raDiscoverableOffNote: 'Discovery is turned off on this computer. New devices must pair with a code or QR.',
  raDiscoverableDisabledNote: 'Turn on remote access and at least one relay on this computer to allow discovery.',
};

const ZH_STRINGS: YuyuStrings = {
  tabSessions: '会话',
  tabBots: 'Bots',
  tabArtifacts: '产物',
  tabRoutines: '定时任务',
  tabUsage: '用量',
  youWorkflows: '工作流',
  navHosts: '电脑',
  navSettings: '设置',
  newSession: '新建会话',
  language: 'zh-CN',
  back: '返回',

  welcomeTagline: '颜值也是生产力。',
  welcomeSubtitle:
    '随时随地连接你电脑上的 Claude Code、Codex、OpenCode、Pi 等 48 款编码 Agent，全程端到端加密。',
  pairComputer: '配对电脑',
  pairTitle: '添加电脑',
  pairScanQr: '扫描二维码',
  pairPasteLink: '或输入“添加设备” / `yuyu pair` 显示的 8 位配对码或粘贴配对链接',
  pairLinkPlaceholder: 'K7M9-P4X2 / https://code.anzhiyu.com/pair#...',
  pairConnect: '连接并校验',
  pairInvalidLink: '请输入有效的 8 位配对码（如 K7M9-P4X2）或鱼鱼 Code 配对链接。',
  pairCodeNotFound: '这个配对码无效、已过期或已被使用。请重新运行 `yuyu pair` 或打开“添加设备”获取新码。',
  pairRateLimited: '配对码尝试次数过多，请稍后再试。',
  pairVerifying: '请在电脑上核对 6 位校验码',
  pairCodeHint: '已完成 Noise IKpsk1 加密握手。请在电脑端确认放行这台鸿蒙设备。',
  pairDone: '校验码一致',
  connecting: '正在连接…',
  pairFailed: '配对失败。请检查电脑，并使用新的配对链接重试。',
  chatFailed: '无法从电脑加载会话。',
  sendFailed: '未收到发送确认，请先查看会话再重试。',
  pendingOnHost: '请在电脑上处理此会话的待办请求。',
  retry: '重试',
  agent: '智能体',
  projectPath: '项目目录（可选）',
  noAgents: '这台电脑上没有可用的智能体。',
  noOnlineHost: '请先连接电脑再新建会话。',
  onbWelcomeTitle: '欢迎使用鱼鱼 Code',
  onbWelcomeSubtitle: '你电脑上的 Claude Code、Codex 和别的智能体，在哪都能用。',
  onbAnyNetwork: '任何网络',
  onbEncrypted: '端到端加密',
  onbSignIn: '登录',
  onbContinueLocal: '不登录账号继续',
  onbFooter: '免费、开源，你的代码留在你那里。',
  onbGreeting: '你好，我是鱼鱼 Code',
  languageSystem: '跟随系统',
  onbRemoteAccess: '设置 › 远程访问',
  onbPairTitle: '配对你的电脑',
  onbPairBody: '在电脑上打开「设置 › 远程访问 › 添加设备」（或在服务器运行 yuyu pair），然后扫描二维码或粘贴链接。',
  onbScanCode: '扫码',
  onbPasteLink: '输入配对码或粘贴链接',
  onbPaste: '粘贴',
  onbPairComputer: '配对电脑',
  onbSkip: '以后再说',
  onbLocalNoPush: '不登录账号时无法收到推送通知，打开鱼鱼 Code 后可查看待处理事项。',
  onbInvalidCode: '不是有效的鱼鱼 Code 配对码',

  searchPlaceholder: '搜索会话、项目或电脑…',
  allComputers: '所有电脑',
  sectionNeedsYou: '待你处理',
  sectionRunning: '运行中',
  sectionRecent: '最近',

  approvalAllow: '允许',
  approvalDeny: '拒绝',
  approvalResolved: '已处理',
  questionSubmit: '提交回答',
  questionSubmitted: '已回答',
  composerPlaceholder: '给 Agent 发消息…',
  composerSend: '发送',
  composerQueue: '排队',
  composerStop: '停止',
  queuedLabel: '排队中',
  contextLabel: '上下文',

  hostsTitle: '电脑',
  addComputer: '添加电脑',
  hostsOnline: '在线',
  hostsOffline: '离线',
  hostsAddRow: '添加电脑…',
  hostsDaemonFooter: '电脑上需要运行着鱼鱼 Code，App 或 daemon 都可以。',
  hostsCantConnect: '无法连接',
  hostsReconnect: '重新连接',
  hostsDetails: '详情',
  hostsLanHost: '内网 · %s',
  hostsRelayRegion: '官方中继 · %s',
  hostsRelayLabel: '官方中继',
  hostsRunningSuffix: ' 个运行中',
  hostsNeedsYouSuffix: ' 个等你处理',
  hostsNeedYouSuffix: ' 个等你处理',
  hostsProjectOne: ' 个项目',
  hostsProjectMany: ' 个项目',
  hostsSessionOne: ' 个会话',
  hostsSessionMany: ' 个会话',
  hostsSavedOne: '此设备上保存了 1 个会话',
  hostsSavedMany: '此设备上保存了 %d 个会话',
  hostsMemLabel: '内存',
  hostsSystemLabel: '系统',
  hostsVersionLabel: '鱼鱼 Code 版本',
  hostsRouteLabel: '连接方式',
  hostsAddressLabel: '局域网地址',
  hostsLatencyLabel: '延迟',
  hostsRemoveFromDevice: '从此设备移除',
  hostsRemoveConfirmTitle: '从此设备移除 %s？',
  hostsRemoveConfirmBody: '保存在此设备上的会话副本会被清除，电脑上的会话和设置保持不变，随时可以重新配对。',
  hostsRemoveAction: '移除',
  hostsRemoveFooter: '此设备上的副本也会一并移除，电脑上的会话和设置保持不变。',
  hostsPendingApprovalTitle: '{count} 条待审批连接',
  hostsPendingApprovalBody: '{device} 请求连接到 {host}',
  hostsPendingReview: '去审核',
  hostsRouteDirectBadge: '直连',
  hostsRouteOfficialBadge: '官方中继',
  hostsRouteOfficialRegionBadge: '官方 · %s',
  hostsRouteOwnBadge: '自建中继',
  hostsDualRelaySubtitle: '双中继可用',
  hostRoutePrefHeader: '中继路由偏好',
  hostRoutePrefAuto: '自动择优',
  hostRoutePrefOwn: '优先自建',
  hostRoutePrefOfficial: '仅官方',
  hostRoutePrefAutoDesc: '同时评估官方中继与自建中继，自动选择延迟更低的路径。',
  hostRoutePrefOwnDesc: '优先通过这台电脑的自建中继连接，仅在不可达时回退官方中继。',
  hostRoutePrefOfficialDesc: '仅通过官方中继连接，不使用这台电脑的自建中继。',
  hostDetailsSection: '连接详情',
  hostChannelsLabel: '可用通道',
  hostChannelsDualPinned: '官方 + 自建中继（证书锁定）',
  hostChannelsDual: '官方 + 自建中继',
  hostChannelsOfficial: '仅官方中继',
  hostChannelsOwnPinned: '仅自建中继（证书锁定）',
  hostChannelsOwn: '仅自建中继',
  hostChannelsDirectOnly: '仅局域网直连',
  hostDeviceNameLabel: '本机设备名',
  hostRemoteAccessRow: '远程访问与设备',
  hostRemoteAccessSub: '管理中继状态、已配对设备与主机开关',
  hostUpdatePairing: '更新配对信息',
  hostOneWayNote: '单向配对：仅此设备可访问 {host}，{host} 不会反向访问此设备。',
  connectionDirect: '局域网直连',
  connectionRelay: '端到端加密中继',
  connectionOffline: '离线',
  unpairHost: '解除配对',

  botsSubtitle: '跨电脑统筹的鱼鱼 Code Bots 与外部消息渠道。',
  artifactsSubtitle: '会话生成的沙箱交互页面、文档与画布。',
  usageSubtitle: '已连接电脑的实时套餐额度与 Token 消耗概览。',
  planLimitsHeader: '套餐额度',
  resetsInPrefix: '重置倒计时 ',

  settingsAppearance: '外观',
  themeSystem: '跟随系统',
  themeLight: '浅色',
  themeDark: '深色',
  settingsLanguage: '语言',
  settingsTextSize: '字体大小',
  settingsConnection: '连接与隐私',
  settingsRelayUrl: '中继服务器',
  settingsAbout: '关于鱼鱼 Code 鸿蒙版',
  settingsEncryptionNote: 'Noise_IK / IKpsk1 端到端加密 · AGPL-3.0 开源',
  textSizeAsInSystem: '%s，跟随系统',
  textSizeUseSystem: '使用系统字号',
  textSizeFooter: '跟随系统设置里的文字大小，直到你拖动它。回复、列表和菜单一起缩放。',
  textSizeSampleUser: '给 report 加一个 `--json` 参数。',
  textSizeSampleReply: 'report 命令现在支持 `--json`，输出的行和表格里显示的一样。',
  reduceMotion: '减弱动态效果',
  appIconUnsupported: '社区预览版不支持更换应用图标。',
  languageFooter: '智能体仍会用你发消息的语言回复。',

  greetMorning: '早上好',
  greetAfternoon: '下午好',
  greetEvening: '晚上好',
  greetLate: '夜深了',
  homeNeedYouOne: '1 个等你',
  homeNeedYou: '%d 个等你',
  homeRunning: '%d 个运行中',
  homeReady: '%d 个已就绪',
  homeNothing: '这里没有需要你处理的',
  homeNoSessions: '还没有会话',
  homeNoComputers: '还没有电脑',
  homeAllCount: '全部 %d',
  homeNoProject: '无项目',
  homeConnectFirst: '连接你的第一台电脑',
  homeConnectFirstBody: '配对一台运行鱼鱼 Code 的 Mac、Windows 或 Linux 电脑。',
  homeNow: '刚刚',
  homeMinutes: '%d 分钟',
  homeDays: '%d 天',
  homeHoursAgo: '%d 小时',
  homeYesterday: '昨天',
  localeCode: 'zh-CN',
  taskStartedHere: '从这里开始',
  taskRound: '第 %d 轮',
  taskWaiting: '等待中',
  taskFailed: '失败',
  taskYourReview: '等你审阅',
  taskYourTurn: '轮到你',
  taskCantStart: '无法启动',
  taskNeedsYou: '需要你',
  taskCancelled: '已取消',
  taskExpand: '展开',
  taskCollapse: '折叠',
  navOverview: '总览',
  navSearch: '搜索',
  navAccount: '账号',
  ovModeInbox: '收件箱',
  ovModeFlow: '流程',
  ovModeTimeline: '时间线',
  ovChipAll: '全部',
  ovNeedsYou: '等你处理',
  ovReady: '可交付',
  ovRunning: '正在运行',
  ovStopped: '已停止',
  ovAllDone: '全部完成',
  ovStepsSuffix: '步',
  ovEarlierWindow: '早于这段时间',
  ovNow: '刚刚',
  ovHoursShort: '%d 小时',
  ovMinutesShort: '%d 分钟',
  ovSecondsShort: '%d 秒',
  ovCollapsedRunning: '%d 个运行中',
  ovCollapsedStopped: '%d 个已停止',
  ovCaughtUpTitle: '全部处理完毕',
  ovCaughtUpBody: '目前没有待回复的问题或待审阅的交付内容。',
  ovEmptyTitle: '你的所有电脑目前均无活跃任务',
  ovEmptyBody: '运行中或已完成的会话和工作流任务会显示在这里。',
  ovMore: '更多',
  sessionListFailed: '未能加载会话列表。',
  hostStorageFailed: '无法访问已保存的电脑。',
  youTitle: '你',
  youSignInTitle: '登录鱼鱼 Code 账号',
  youSignInBody: '从任何网络连到你的电脑，智能体需要你时也能收到通知。',
  youSignInButton: '使用鱼鱼 Code 账号登录',
  youLocalMode: '本地模式',
  accountTitle: '账号',
  accountChangeOnWeb: '在 code.anzhiyu.com 上修改',
  accountProfileFootnote: '你的名字、头像和邮箱在 code.anzhiyu.com 上修改。',
  accountPlanHeader: '账号额度',
  accountDevicesLimit: '设备',
  accountCloudStorageLimit: '云存储',
  accountPlanFooter: '登录你账号的每个 App 都算一台设备，你的电脑也算。',
  accountSignedInOn: '已登录的设备',
  accountDevicesFooter: '滑动一行即可让它退出登录。退出登录的电脑仍保持配对，在你自己的网络里照常可用。',
  accountDeleteAction: '删除账号…',
  accountDeleteFooter: '打开 code.anzhiyu.com，在那里导出你的数据或删除账号。',
  accountDevicesLoadFailed: '没能读到设备。',
  accountTryAgain: '重试',
  accountDeviceSignOutFailed: '没能登出这台设备',
  accountDeviceSignOutFailedBody: '请检查网络后重试。',
  accountSignOut: '退出登录',
  accountThisPhone: '这台手机',
  accountThisTablet: '这台平板',
  accountThisComputer: '这台电脑',
  accountThisDevice: '这台设备',
  youStarLead: '如果你喜欢鱼鱼 Code，欢迎在 GitHub 上 ',
  youStarAccent: '点一颗 Star。',
  youStarButton: '在 GitHub 上 Star 鱼鱼 Code',
  youComputers: '电脑',
  youAddComputer: '添加电脑…',
  youThisDevice: '这台设备',
  youName: '名称',
  youNotifications: '通知',
  youAppIcon: 'App 图标',
  youSecurity: '安全与生物锁',
  youStorage: '存储',
  youConnection: '连接',
  youRelay: '中继',
  youNeedsAccount: '需要账号',
  youAboutSupport: '支持与关于',
  youReport: '报告问题',
  youHelp: '帮助',
  youWhatsNew: '新功能',
  youAbout: '关于鱼鱼 Code',
  youColorMode: '颜色模式',
  youOn: '开启',
  youOff: '关闭',

  storageKeptOnDevice: '保存在这台设备上',
  storageSessionCache: '会话缓存',
  storageSessionCacheNote: '列表和最近的对话',
  storageArtifacts: '产物和文件',
  storageArtifactsNote: '列表和文件树',
  storageLinkIcons: '链接图标',
  storageLinkIconsNote: '回复里链接旁的图标',
  storageClear: '清除',
  storageClearing: '清除中…',
  storageClearNote: '清除只删掉这台设备上的副本，所有内容仍留在你的电脑上。',
  storageClearFailed: '无法清除',

  deviceNameDialogTitle: '修改设备名称',
  deviceNameDialogHint: '新配对的电脑将在设备列表中显示此名称。',
  deviceNameUpdated: '设备名称已更新',
  actionSave: '保存',
  actionCancel: '取消',
  actionDone: '完成',
  actionCopied: '已复制',
  aboutTitle: '关于',
  aboutAppLine: '鱼鱼 Code 鸿蒙版',
  aboutSoftwareUpdate: '软件更新',
  aboutUpdateCheck: '检查更新',
  aboutUpdateCheckHint: '检查鱼鱼 Code 鸿蒙版是否有新版本',
  aboutUpdateChecking: '正在检查更新…',
  aboutUpdateCheckingHint: '正在查询鸿蒙版最新版本',
  aboutUpdateAvailable: '发现新版本 %s',
  aboutUpdateAvailableHint: '当前版本 %s。请在本地签名后用开发者模式安装。',
  aboutUpdateDownloadHap: '下载未签名 HAP',
  aboutUpdateOpenRelease: '查看发布页',
  aboutUpdateRecheck: '重新检查',
  aboutUpdateFailed: '检查更新失败',
  aboutUpdateFailedNetwork: '网络连接异常，点击重试',
  aboutUpdateFailedRateLimited: '请求过于频繁，请稍后点击重试',
  aboutUpdateFailedInvalid: '更新信息格式无效，点击重试',
  aboutUpdateFailedHttp: '服务返回异常（%s），点击重试',
  aboutUpToDate: '已是最新版本',
  aboutUpToDateHint: '当前为最新正式版 %s，点击重新检查',
  aboutWebsite: '官方网站',
  aboutPrivacy: '隐私',
  aboutLicenses: '开源协议与致谢',
  aboutTrademarkNote: '各智能体品牌名称与商标归其各自所有者所有。',
  aboutDiagnostics: '诊断信息',
  aboutDiagnosticsNote: '仅包含应用版本、系统型号与连接模式摘要，不含任何密钥或聊天内容。',
  aboutCopyDiagnostics: '拷贝诊断信息',

  helpTitle: '帮助',
  helpDocs: '文档',
  helpStarred: '已 Star',
  helpReportNote:
    '你确认报告内容后，会打开 GitHub 提交问题。Star 会打开 yuyu-works/yuyu-code，登录 GitHub 后即可点亮。',

  acctDevicesTitle: '同账号下的其他电脑',
  acctRefresh: '刷新',
  acctOnlineRegionHint: '在线 · 区域节点已发现',
  acctConnect: '连接',
  acctAdded: '已添加',
  acctRemoteOff: '这台电脑未开启远程访问',
  acctOffline: '离线',
  acctUnreachable: '暂时无法获取账号下的设备',
  pairDiscoveryHint: '请确认该电脑或已配对的鱼鱼 Code 桌面端、手机上显示相同验证码，并在那里批准这台鸿蒙设备。',
  pairDiscoveryDaemonHint: '如果是无桌面服务器，请在已连接它的鱼鱼 Code 桌面端或手机上批准；若尚未配对其他设备，请在服务器终端运行 yuyu requests 和 yuyu requests add。',
  pfSignedOut: '请重新登录后再连接账号下的电脑。',
  pfWrongAccount: '这台电脑登录的是另一个账号。',
  pfHostOffline: '这台电脑不在线。请在电脑上启动鱼鱼 Code 后重试。',
  pfUnreachable: '无法连接这台电脑。请检查网络后重试。',
  pfRejected: '电脑主人没有在电脑上批准这台设备。',
  pfBusy: '这台电脑正在处理另一个配对。请稍后再试。',
  pfCoolingDown: '尝试次数过多。请稍等片刻再试。',
  pfUpdateClient: '请更新这台设备上的鱼鱼 Code 后再连接。',
  pfUpdateHost: '请更新电脑上的鱼鱼 Code 后再连接。',
  pfOtherAccount: '这台电脑已与另一个账号配对。',
  pfUnknown: '连接失败。请重试。',

  connOfficialTitle: '使用官方中继',
  connOfficialAccountNeeded: '官方中继',
  connOfficialOnNote: '不在局域网时通过它连接',
  connOfficialOffNote: '已关闭：仅局域网或 VPN',
  connNeedsAccountFooter: '官方中继需要鱼鱼 Code 账号。不登录账号时，这台设备只能通过局域网或 VPN 连接你的电脑。',
  connRelayNodes: '中继节点',
  connTestSpeeds: '测速',
  connTesting: '测速中…',
  connAutomatic: '自动',
  connAutomaticNote: '自动选择最快的可用路径',
  connAutomaticOwnNote: '自动选择官方和自建中继中最快的路径',
  connOwnRelay: '自建中继',
  connOfficialOffOwnNote: '已关闭：仅局域网、VPN 或自建中继',
  connNeedsAccountOwnFooter: '官方中继需要鱼鱼 Code 账号。使用自建中继的电脑无需登录也能连接。',
  connInUse: '使用中',
  connStandby: '待机',
  connEachComputer: '每台电脑',
  connMoveNote: '鱼鱼 Code 会在直连和中继之间自动切换，连接不会中断。',
  connRelaySees: '中继能看到',
  connNeverSees: '它看不到',
  connSeesAccount: '你的账号',
  connSeesComputer: '连接哪台电脑',
  connSeesWhen: '何时连接',
  connSeesData: '流量大小',
  connNeverSessions: '会话与提示词',
  connNeverCode: '代码与文件',
  connNeverSignIns: '登录与密钥',
  connNeverAnything: '一切内容',
  connE2eNote: '这些内容在这台设备与每台电脑之间端到端加密。',
  connLan: '局域网',
  connMainRelay: '主中继',
  connStatusConnected: '已连接',
  connStatusStandby: '未使用',
  connStatusUnreachable: '无法连接中继',
  connReconnecting: '连接中…',
  connOfficialOffIsolationNote: '官方中继已关闭，使用自建中继或局域网直连的电脑仍保持连接且不受影响。',
  connOfficialRegionRow: '节点偏好',
  connChoose: '选择',
  connRecommended: '推荐',
  connPickerTitle: '中继节点',
  connPickerAutoNote: '自动选择延迟最低的节点',
  connPickerFooter: '仅影响官方中继；每台电脑的自建中继偏好请在对应电脑详情中单独设置。',
  connPerHostRouteNote: '各电脑的自建中继路由偏好可在「电脑 › 电脑详情」中单独设置。',
  connPausedLanOnly: '仅局域网（官方已关）',

  raTitle: '远程访问',
  raStatusSection: '主机状态',
  raEnabledTitle: '允许远程访问',
  raAlwaysOn: '常驻开启（守护进程）',
  raStatusRunning: '运行中',
  raStatusStopped: '已关闭',
  raHostNameLabel: '电脑名称',
  raHostNameEditTitle: '修改电脑名称',
  raRelaysSection: '中继通道',
  raOfficialRelayTitle: '官方中继',
  raOfficialAutoNote: '自动连接最近的官方区域节点（只读）',
  raProbeSpeed: '测速',
  raProbing: '测速中…',
  raRegionsExpand: '展开区域状态（%d）',
  raRegionsCollapse: '收起区域状态',
  raNoRegions: '暂无官方区域节点状态',
  raRegionOnline: '已连接',
  raRegionStandby: '待机',
  raOwnRelayTitle: '自建中继',
  raOwnNotConfigured: '此电脑尚未配置自建中继',
  raOwnCertPinned: '证书锁定',
  raOwnKeyLabel: '访问密钥',
  raRetryRelay: '重试',
  raDirectSection: '局域网直连',
  raDirectLabel: '直连通道',
  raDirectActive: '局域网可达',
  raDirectInactive: '未开启',
  raDevicesSection: '已配对设备',
  raNoDevices: '暂无已配对设备',
  raDeviceThis: '本机',
  raDeviceOnline: '在线',
  raDeviceOffline: '离线',
  raDeviceRevoke: '移除',
  raRevokeConfirmTitle: '移除 %s？',
  raRevokeConfirmBody: '移除后该设备将失去远程访问此电脑的权限，需重新配对。',
  raRevokeSelfBody: '你正在移除当前这台鸿蒙设备本身，确认后将立即断开与此电脑的连接。',
  raOfflineWarnTitle: '离线设备可能失联',
  raOfflineWarnOfficialBody:
    '当前有 {count} 台已配对设备处于离线状态（{names}）。关闭官方中继后，它们无法收到路由更新，下次连接可能失败。',
  raOfflineWarnOwnBody:
    '当前有 {count} 台已配对设备处于离线状态（{names}）。关闭自建中继后，它们无法收到路由更新，下次连接可能失败。',
  raNoRelayWarnTitle: '关闭全部远程中继？',
  raNoRelayWarnBody:
    '关闭后此电脑将没有可用的中继通道，{count} 台已配对设备仅能通过局域网或 VPN 访问。',
  raWarnContinue: '仍然关闭',
  raHostReadOnlyNote: '出于安全策略，该电脑需要在电脑端直接切换此中继开关。',
  raLoadFailed: '无法从这台电脑加载远程访问状态。',
  raActionFailed: '未能更新电脑上的此项设置。',

  nsDescribeTask: '描述一个任务…',
  nsNoComputer: '无电脑',
  nsBrowseFolder: '打开 {host} 上的文件夹…',
  nsFolderNote: '项目保留在 {host} 上，智能体会在那里读写文件。',
  nsFolderHome: '首页',
  nsFolderDrives: '此电脑',
  nsFolderCount: '文件夹',
  nsFolderUp: '上一级文件夹',
  nsFolderOpen: '打开',
  nsFolderTarget: '将打开',
  nsFolderFailed: '无法读取此文件夹。',
  nsFolderClose: '关闭',
  nsNoProject: '无项目',
  nsLocal: '本地',
  nsPermissionMode: '权限模式',
  nsModel: '模型',
  nsSpeed: '速度',
  nsQuality: '质量',
  nsCost: '费用',
  nsMoreModels: '更多模型',
  nsSearchModels: '搜索模型',
  nsNoModelsMatch: '没有匹配的模型',
  nsSwitchAgent: '换智能体…',
  nsAgentsOn: '{host} 上的智能体',
  nsVaries: '不定',
  nsStartSession: '开始会话',
  nsStartFailed: '无法开始会话',
  nsClose: '关闭',
  nsGreetMorning: '早上好',
  nsGreetAfternoon: '下午好',
  nsGreetEvening: '晚上好',
  nsGreetLate: '夜深了',
  nsHiKettu: '你好，我是鱼鱼 Code',
  nsFrom: '来自 {agent}',

  secAppLockTitle: '应用锁',
  secAppLockSubFace: '使用人脸识别解锁鱼鱼 Code',
  secAppLockSubFingerprint: '使用指纹解锁鱼鱼 Code',
  secAppLockSubBiometric: '使用人脸或指纹解锁鱼鱼 Code',
  secAppLockSubPin: '使用设备锁屏密码解锁鱼鱼 Code',
  secAppLockSubUnavailable: '请先在系统设置中录入生物特征或设置锁屏密码',
  secNoAuthBanner: '当前设备尚未录入人脸、指纹或锁屏密码。请前往鸿蒙「设置 > 生物识别和密码」完成设置后再开启应用锁。',
  secAutoLockHeader: '自动锁定',
  secAutoLockImmediate: '立即',
  secAutoLock1Min: '1 分钟后',
  secAutoLock5Min: '5 分钟后',
  secAutoLock15Min: '15 分钟后',
  secAutoLockFooter: '离开鱼鱼 Code 达到设定时间后，再次返回需要验证身份。',
  secMethodsHeader: '系统验证方式',
  secMethodFace: '人脸识别',
  secMethodFingerprint: '指纹识别',
  secMethodBiometric: '生物识别',
  secMethodPin: '锁屏密码',
  secStatusAvailable: '可用',
  secStatusNotEnrolled: '未设置',
  secStatusUnsupported: '不支持',
  secAllowPinTitle: '允许使用锁屏密码',
  secAllowPinSub: '生物识别不可用时，允许在系统验证窗中改用设备锁屏密码解锁。',
  secLockNow: '立即锁定鱼鱼 Code',
  secPrivacyHeader: '隐私保护',
  secHideRecentsTitle: '在任务切换器中隐藏内容',
  secHideRecentsSub: '开启鸿蒙系统隐私窗口，在多任务视图中遮盖界面并防止截屏与录屏。',
  secLocalOnlyFooter: '身份验证由鸿蒙系统 User Authentication Kit 在本地完成，鱼鱼 Code 不会读取或上传你的生物特征数据。',
  secPromptEnable: '验证身份以开启应用锁',
  secPromptDisable: '验证身份以关闭应用锁',
  secPromptUnlock: '解锁鱼鱼 Code',
  secLockedTitle: '鱼鱼 Code 已锁定',
  secLockedSubFace: '请使用人脸识别验证身份以继续。',
  secLockedSubFingerprint: '请使用指纹验证身份以继续。',
  secLockedSubBiometric: '请使用生物识别或锁屏密码验证身份以继续。',
  secLockedSubPin: '请使用设备锁屏密码验证身份以继续。',
  secUnlockButton: '解锁',
  secVerifying: '正在验证…',
  secErrFailed: '验证未通过，请重试。',
  secErrTimeout: '验证超时，请重试。',
  secErrLockedOut: '尝试次数过多，请稍后再试或使用锁屏密码。',
  secErrNotEnrolled: '此设备尚未录入生物特征或设置锁屏密码。',
  secErrUnsupported: '当前设备不支持所选的系统验证方式。',
  secErrBusy: '系统验证服务繁忙，请稍后再试。',
  secErrPinExpired: '设备锁屏密码已过期，请前往系统设置更新。',
  secErrGeneric: '无法完成身份验证，请重试。',

  discTitleSingle: '{device} 想连接 {host}',
  discTitleGroup: '{device} 想连接 {count} 台电脑',
  discCodeHintWaiting: '等待对方设备确认此校验码…',
  discCodeHintSyncing: '正在同步多台电脑的校验码…',
  discCodeHintReady: '请核对这 6 位校验码与新设备屏幕一致。',
  discTargetComputer: '目标电脑',
  discTargetComputers: '目标电脑',
  discRequestingDevice: '发起设备',
  discOneWayNotice: '单向授权：允许后仅授权 {device} 控制 {host}，不会反向开放 {device}。',
  discLater: '暂不处理',
  discDeviceNameLabel: '设备名称',
  discDeviceNamePlaceholder: '电脑上显示的设备名称',
  discKnownDevice: '已知设备',
  discDontAdd: '不添加',
  discAllow: '允许',
  discAllowing: '正在允许…',
  discDeclining: '正在拒绝…',
  discAuthPrompt: '验证身份以允许此设备连接',
  discSendFailed: '未能联系到电脑，请重试。',
  discExpiresInMinSec: '剩余 {min} 分 {sec} 秒',
  discExpiresInSec: '剩余 {sec} 秒',
  discExpired: '已过期',
  youInput: '输入',
  inputReturnToSend: '按回车发送',
  inputReturnToSendNote: '连接外接键盘时，按 Shift + 回车换行。',
  inputWhileRunningHeader: '正在回复时发送',
  inputModeQueue: '加入队列',
  inputModeQueueSub: '先排队，等当前这轮回复完成后再发。',
  inputModeSteer: '立即发送',
  inputModeSteerSub: '智能体支持引导时直接并入本轮，否则停止当前轮次并发送。',
  inputDeviceLocalFooter: '仅保存在这台设备上。在会话中长按发送按钮，可临时切换本次的发送方式。',
  youPlanLimitDisplay: '套餐额度显示',
  planLimitUsed: '已用',
  planLimitLeft: '剩余',
  whatsNewThisVersion: '当前版本',
  whatsNewEveryRelease: '在 GitHub 查看全部版本',
  starViaAccount: '通过 @{account}',
  starStarring: '正在点 Star…',
  starThanks: '已点 Star，感谢支持！',
  starQuietPrompt: '喜欢鱼鱼 Code？在 GitHub 点一颗 Star',
  hostPromptSuggestions: '下一条消息建议',
  hostPromptSuggestionsSub: '每轮结束后，在空输入框里给出可能要发的下一条消息。',
  hostCloudOffBadge: '云服务已关闭',
  hostCloudOffNote: '这台电脑关闭了鱼鱼 Code 云服务：问题报告仅保存在本地，不启用云端分享。',
  homeStyleProjectList: '项目列表',
  homeStyleExpandableTree: '展开树',
  homeLayoutByComputer: '按电脑分组',
  homeLayoutFlatList: '平铺列表',
  homeSortBy: '排序方式',
  homeSortCustom: '自定义',
  homeSortRecentActivity: '最近活跃',
  homeSortRecentShort: '最近',
  homeSortName: '名称',
  homeShowEmptyProjects: '显示空项目',
  homeShowBots: '显示 Bots',
  homeCollapseAll: '全部折叠',
  homeExpandAll: '全部展开',
  homeCollapseAllProjects: '折叠全部项目',
  homeExpandAllProjects: '展开全部项目',
  homeTreeOpenProject: '打开项目',
  homeTreeAllCount: '全部 {n}',
  homeTreeEmpty: '空',
  homeTreeWaiting: '待处理',
  homeTreeLimit: '限额',
  homeTreeFailed: '失败',
  homeSessionPin: '置顶',
  homeSessionUnpin: '取消置顶',
  homeSessionMarkUnread: '标为未读',
  homeSessionArchive: '归档',
  homeEmptyHiddenPill: '已隐藏 {n} 个空项目',
  homeCollapseHost: '折叠 {host}',
  homeExpandHost: '展开 {host}',
  homeShowOnlyHost: '仅显示 {host}',
  homeComputerSettings: '电脑设置',
  homeWaitingCount: '{n} 项待处理',
  homeRunningCount: '{n} 运行中',
  homeUpdateNeeded: '需要更新',
  homeUpdating: '正在更新…',
  homeHeaderRelay: '中继',
  homeHeaderOfflineSince: '离线 · {when}',
  homeNoProjectsYet: '暂无项目',
  homeEmptyProjectsOne: '1 个项目暂无会话',
  homeEmptyProjectsMany: '{n} 个项目暂无会话',
  homeShowAction: '显示',
  homeProjectCountOne: '1 个项目',
  homeProjectCountMany: '{n} 个项目',
  homeSyncedWithDesktop: '与桌面同步',
  homeOrderTabProjects: '项目',
  homeOrderTabComputers: '电脑',
  homeComputersOrderNote: '应用于此设备的首页与电脑切换器。离线的电脑同样可以调整顺序。',
  homeFlatOrderNote: '平铺顺序仅保存在此设备上，支持跨电脑排列，不会改动各电脑桌面端的项目顺序。',
  homeDoubleTapExpand: '轻点两下以展开',
  homeDoubleTapCollapse: '轻点两下以折叠',
  homeProjectOptions: '项目选项',
  ownDiscSectionTitle: '自建中继上的电脑',
  ownDiscOnlineHint: '在线 · 自建中继',
  ownDiscEmpty: '此自建中继上暂无未配对的在线电脑。',
  ownDiscKeyRefused: '自建中继拒绝了已保存的访问密钥，密钥可能已失效或重置，请在「连接」或「添加电脑」中更新链接。',
  ownDiscUnsupported: '当前自建中继版本暂不支持免账号发现，请升级服务器上的 yuyu-relay 后重试。',
  ownDiscUnreachable: '暂时无法连接到自建中继，请检查网络或中继服务器状态。',
  ownDiscConfigTitle: '自建中继发现',
  ownDiscConfigSubtitle: '无需登录鱼鱼 Code 账号，通过你的自建中继发现并配对在线电脑。',
  ownDiscLinkPlaceholder: 'https://relay.example.com#key=krk_...',
  ownDiscInvalidLink: '请输入包含有效访问密钥的自建中继链接（https://host#key=krk_...），不支持官方 code.anzhiyu.com 域名或远程明文 HTTP。',
  ownDiscStorageFailed: '无法将访问密钥安全保存到本机系统存储。',
  ownDiscSave: '保存并发现',
  ownDiscReplace: '更换',
  ownDiscClear: '移除',
  ownDiscKeyLabel: '访问密钥',
  ownDiscConfiguredNote: '访问密钥仅加密保存在鸿蒙系统安全资产库中，绝不会发送至鱼鱼 Code 官方服务器。',
  ownDiscConfigureEntry: '通过自建中继发现',
  ownDiscConfigureHint: '粘贴自建中继链接（#key=krk_...），免账号发现电脑',
  pairViaOwnRelay: '通过自建中继 · %s',
  pfOwnHostOffline: '这台电脑尚未连接到你的自建中继，请确认电脑已启动鱼鱼 Code 且自建中继处于开启状态。',
  pfOwnUnreachable: '无法连接到你的自建中继，请检查网络、中继地址及证书锁定设置。',
  raDiscoverableLabel: '允许被发现',
  raDiscoverableOn: '已开启',
  raDiscoverableOff: '已关闭',
  raDiscoverableInactive: '未生效',
  raDiscoverableBothNote: '同账号设备与持有自建中继访问密钥的设备均可发现此电脑，配对仍需核对 6 位验证码。',
  raDiscoverableOfficialNote: '登录同一鱼鱼 Code 账号的设备可发现此电脑，配对仍需核对 6 位验证码。',
  raDiscoverableOwnNote: '持有相同自建中继访问密钥的设备可免账号发现此电脑，配对仍需核对 6 位验证码。',
  raDiscoverableOffNote: '此电脑已关闭发现，新设备只能通过配对码或二维码添加。',
  raDiscoverableDisabledNote: '需同时开启远程访问及至少一个中继通道，电脑才能被发现。',
};

export function stringsFor(lang: AppLanguage): YuyuStrings {
  return lang === 'zh-CN' ? ZH_STRINGS : EN_STRINGS;
}

// The seven text size steps named as iOS Settings names them, for the "follows the system" header.
const EN_SIZE_NAMES: string[] = ['Extra small', 'Small', 'Medium', 'Large', 'Extra large', 'Extra extra large', 'Largest'];
const ZH_SIZE_NAMES: string[] = ['最小', '较小', '标准', '较大', '大', '特大', '最大'];

export function textSizeStepName(lang: AppLanguage, stepIndex: number): string {
  const names = lang === 'zh-CN' ? ZH_SIZE_NAMES : EN_SIZE_NAMES;
  const clamped = Math.max(0, Math.min(names.length - 1, stepIndex));
  return names[clamped];
}
