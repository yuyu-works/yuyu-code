// Bilingual strings (English + Simplified Chinese) for the HM-6 Host Admin Suite:
// HostView, Diagnostics & Report, Computer Use, Fleet & Host Updates, Host Load,
// Memory, Agents/Harnesses/Providers, General/Sharing/OwnRelay/Plugins/Remote/Notifications,
// and External Volume Folder Browsing.

import type { RichAgentStatus } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface HostAdminStrings {
  // Common
  back: string;
  save: string;
  cancel: string;
  done: string;
  close: string;
  delete: string;
  remove: string;
  add: string;
  edit: string;
  refresh: string;
  retry: string;
  copy: string;
  copied: string;
  enabled: string;
  disabled: string;
  on: string;
  off: string;
  loading: string;
  offline: string;
  online: string;
  connected: string;
  reconnecting: string;
  unreachable: string;
  unknown: string;
  none: string;
  olderHostNotice: string;
  hostOfflineNotice: string;

  // HostView hub
  hostOverviewTitle: string;
  hostStatRunning: string;
  hostStatNeedsYou: string;
  hostStatAll: string;
  hostSectionLoad: string;
  hostSectionAgents: string;
  hostSectionProjects: string;
  hostSectionManage: string;
  hostSectionConnection: string;
  hostAddProject: string;
  hostNoProjects: string;
  hostNoAgents: string;
  hostManageGeneral: string;
  hostManageAgents: string;
  hostManageHarnesses: string;
  hostManageMemory: string;
  hostManageComputerUse: string;
  hostManageDiagnostics: string;
  hostManageSharing: string;
  hostManageRemote: string;
  hostManageUpdates: string;
  hostManagePlugins: string;
  hostManageNotifications: string;
  hostManageArchived: string;
  hostRelayPreference: string;
  hostRelayAuto: string;
  hostRelayOwn: string;
  hostRelayOfficial: string;
  hostRemoveComputer: string;
  hostRemoveConfirm: string;
  hostDeviceLabel: string;
  hostVersionLabel: string;
  hostSystemLabel: string;
  hostDirectRoute: string;
  hostRelayRoute: string;

  // Host Load & Power (iOS PR #1)
  loadTitle: string;
  loadCpu: string;
  loadMemory: string;
  loadDisk: string;
  loadDiskFree: string;
  loadIo: string;
  loadNetwork: string;
  loadPower: string;
  loadSystemPower: string;
  loadCpuPower: string;
  loadBattery: string;
  loadBatteryCharging: string;
  loadBatteryOnBattery: string;
  loadBatteryPlugged: string;
  loadHistoryTitle: string;
  loadUnsupported: string;
  loadWaiting: string;
  loadCores: string;
  loadContainerBadge: string;
  loadMemPlenty: string;
  loadMemTight: string;
  loadMemCritical: string;
  loadRead: string;
  loadWrite: string;
  loadDown: string;
  loadUp: string;

  // Diagnostics & Debug Mode (iOS PR #90) + Report
  diagnosticsTitle: string;
  diagnosticsSectionTitle: string;
  recordStepsTitle: string;
  recordStepsSubtitle: string;
  recordingBannerTitle: string;
  stopAndReport: string;
  stopRecording: string;
  detailedRecordsTitle: string;
  detailedRecordsSubtitle: string;
  detailedRecordsHoursLeft: string;
  deleteRecords: string;
  deleteRecordsConfirm: string;
  logsPathTitle: string;
  copyLogsPath: string;
  debugModeTitle: string;
  debugModeBanner: string;
  debugModePorts: string;
  debugModeOff: string;
  restartNormally: string;
  restartNormallyConfirm: string;
  proxySectionTitle: string;
  proxyModeLabel: string;
  proxySystem: string;
  proxyDirect: string;
  proxyCustom: string;
  proxyUrlPlaceholder: string;
  dangerZoneTitle: string;
  removeAllSessions: string;
  removeAllSessionsConfirm: string;

  reportTitle: string;
  reportDescriptionLabel: string;
  reportDescriptionPlaceholder: string;
  reportTimeRangeLabel: string;
  reportRangeHour: string;
  reportRangeToday: string;
  reportRangeTwoDays: string;
  reportRangeRecorded: string;
  reportExtrasLabel: string;
  reportExtraTitles: string;
  reportExtraMessages: string;
  reportExtraVerbose: string;
  reportExtraDumps: string;
  reportBuildAction: string;
  reportSendAction: string;
  reportSaveLocalAction: string;
  reportCloudDisabledNotice: string;
  reportBundleSummary: string;
  reportSentTitle: string;
  reportSentIdLabel: string;
  reportSavedLocalNotice: string;
  reportOpenForm: string;

  // Computer Use (iOS PR #89)
  computerUseTitle: string;
  computerUseReadOnlyFootnote: string;
  computerUseEnabledRow: string;
  computerUsePauseOnUseRow: string;
  computerUseStopShortcutRow: string;
  computerUsePermissionsTitle: string;
  computerUseAccessibility: string;
  computerUseScreenRecording: string;
  computerUsePermGranted: string;
  computerUsePermDenied: string;
  computerUsePermPending: string;
  computerUsePermUnknown: string;
  computerUseWindowsTitle: string;
  computerUseWindowsNote: string;
  computerUseLinuxTitle: string;
  computerUseLinuxX11: string;
  computerUseLinuxWaylandGnome: string;
  computerUseLinuxWaylandKde: string;
  computerUseLinuxWaylandOther: string;
  computerUseLinuxNoDisplay: string;
  computerUseDriverMissingTitle: string;
  computerUseDriverMissingBody: string;
  computerUseAllowedAppsTitle: string;
  computerUseNoAllowedApps: string;
  computerUseUnsupportedDaemon: string;
  computerUseOlderHost: string;
  computerUseControlsTitle: string;
  computerUseHandBack: string;
  computerUseEmergencyStop: string;

  // Fleet & Host Updates (iOS PR #46)
  updatesTitle: string;
  fleetBannerAvailable: string;
  fleetBannerRunning: string;
  fleetBannerAttention: string;
  fleetBannerDone: string;
  fleetSheetTitle: string;
  fleetCheckAll: string;
  fleetUpdateAll: string;
  fleetStrategyLabel: string;
  fleetStrategyWhenIdle: string;
  fleetStrategyNow: string;
  fleetStrategyDownloadOnly: string;
  fleetSkippedSection: string;
  fleetIncludeInBatch: string;
  fleetSkipInBatch: string;
  updateCurrentVersion: string;
  updateCheckNow: string;
  updateDownloadNow: string;
  updateRestartToInstall: string;
  updateRestartNow: string;
  updateRestartWhenIdle: string;
  updateCancel: string;
  updateDismiss: string;
  updateUpToDate: string;
  updateChecking: string;
  updateAvailableLabel: string;
  updateDownloading: string;
  updateReadyLabel: string;
  updateRestarting: string;
  updateRestartTimedOut: string;
  updateWaitingIdle: string;
  updateAwaitingConfirm: string;
  updateUnsavedWarning: string;
  updateAwaitingHostConfirm: string;
  updateHostConfirmWindows: string;
  updateHostConfirmMac: string;
  updateCompleted: string;
  updateOffDev: string;
  updateOffPkg: string;
  updateManualDaemon: string;
  updateLinkOnly: string;
  updateChannelLabel: string;
  updateReleaseNotes: string;

  // Memory Management
  memoryTitle: string;
  memoryEnabledToggle: string;
  memoryScopeGlobal: string;
  memoryScopeProjects: string;
  memoryScopeBots: string;
  memorySearchPlaceholder: string;
  memoryEmpty: string;
  memoryAddEntry: string;
  memoryEditEntry: string;
  memoryEntryTitle: string;
  memoryEntryDesc: string;
  memoryEntryBody: string;
  memoryMoveToGlobal: string;
  memoryMoveToGlobalConfirm: string;
  memoryImportAction: string;
  memoryImportTitle: string;
  memoryImportScanning: string;
  memoryImportNone: string;
  memoryImportButton: string;
  memoryImportDone: string;
  memoryViewAllOnHost: string;
  memoryProviderRowTitle: string;
  memoryProviderUsingBuiltin: string;
  memoryProviderBrowsePlugins: string;
  memoryProviderBuiltinOption: string;
  memoryProviderDefaultLabel: string;
  memoryProviderDefaultHint: string;
  memoryProviderConfigurePlugin: string;
  memoryProviderMorePlugins: string;
  memoryProviderPerLayerLabel: string;
  memoryProviderPerLayerHint: string;
  memoryProviderOverrideCountOne: string;
  memoryProviderOverrideCountMany: string;
  memoryProviderFollowDefault: string;
  memoryProviderLayerGlobal: string;
  memoryProviderLayerProject: string;
  memoryProviderLayerBot: string;
  memoryProviderLayerGlobalFull: string;
  memoryProviderLayerProjectFull: string;
  memoryProviderLayerBotFull: string;
  memoryProviderSupportsLayers: string;
  memoryProviderRoutedPartialToast: string;
  memoryProviderSyncBoundaryNote: string;
  memoryProviderSyncBoundaryShort: string;
  memoryProviderStateNeedsSetup: string;
  memoryProviderStateDisabled: string;
  memoryProviderStateError: string;
  memoryProviderStateMissing: string;
  memoryDegradedNeedsSetupTitle: string;
  memoryDegradedNeedsSetupBody: string;
  memoryDegradedDisabledTitle: string;
  memoryDegradedDisabledBody: string;
  memoryDegradedMissingTitle: string;
  memoryDegradedMissingBody: string;
  memoryDegradedErrorTitle: string;
  memoryDegradedErrorBody: string;
  memoryDegradedOpenPluginSettings: string;
  memoryDegradedSwitchToBuiltin: string;
  memoryDegradedSwitchedBuiltinToast: string;
  memorySemanticSearchPlaceholder: string;
  memorySemanticBadge: string;
  memoryLoadMore: string;
  memoryEntryReadOnly: string;
  memoryEntryOpenExternally: string;
  memoryEntryViewTitle: string;
  memoryImportTargetProviders: string;
  memoryImportTargetReadOnly: string;
  memoryImportTargetUnavailable: string;
  memoryPluginMemoryGuard: string;
  memoryPluginSettingsLink: string;

  // Agents, Harnesses & Providers
  agentsTitle: string;
  harnessesTitle: string;
  agentDetailTitle: string;
  agentEnabledLabel: string;
  agentDefaultMode: string;
  agentBinaryPath: string;
  agentColorLabel: string;
  agentRenameAction: string;
  agentRenamed: string;
  agentNameTooLong: string;
  agentRenameFailed: string;
  agentNotFound: string;
  agentAccountSection: string;
  agentEmail: string;
  agentSignedIn: string;
  agentNotSignedIn: string;
  agentSignOut: string;
  agentRefreshAccount: string;
  agentApiKeySection: string;
  agentApiKeySet: string;
  agentApiKeyUnset: string;
  agentSetApiKey: string;
  agentClearApiKey: string;
  agentKeyPlaceholder: string;
  agentProvidersSection: string;
  agentInstallAction: string;
  agentReinstallAction: string;
  agentUpdateAction: string;
  agentUpdateCliAction: string;
  agentSkipUpdate: string;
  agentUninstallAction: string;
  agentUninstallConfirm: string;
  agentCheckUpdates: string;
  agentCheckAll: string;
  agentViewTaskLog: string;
  agentTaskLogTitle: string;
  agentCancelTask: string;
  agentAddCustom: string;
  agentCustomName: string;
  agentRemoveCustom: string;
  agentEnvironmentTitle: string;
  agentReloadEnvironment: string;
  agentAutoCompact: string;
  agentAddHarness: string;
  agentAddFolder: string;
  agentAddFolderNote: string;
  agentAddOnComputer: string;
  agentAddFailed: string;
  agentBinaryNote: string;
  agentCompactAuto: string;
  agentCompactOff: string;
  agentCompactAutoLine: string;
  agentAgyCompactAtLine: string;
  agentAgyCompactOffLine: string;
  agentAgyCompactDesc: string;
  agentCompactOlderHost: string;
  agentCompactRange: string;
  agentCompactTypeTokens: string;
  agentCompactTypePercent: string;
  agentCompactOwn: string;
  changeFailed: string;
  agentCompactThreshold: string;
  agentInstalledBadge: string;
  agentMissingBadge: string;
  agentUpdateBadge: string;

  // General, Sharing, OwnRelay, Plugins, Remote, Notifications
  generalTitle: string;
  generalPromptSuggestions: string;
  generalPromptSuggestionsHint: string;
  generalDefaultAgent: string;
  generalShellPath: string;
  generalIdleRelease: string;
  generalIdleMinutes: string;
  generalGitSection: string;
  generalWorktreeDir: string;
  generalLastUsedAgent: string;
  generalIdleAuto: string;
  generalIdleCustom: string;
  generalIdleNever: string;
  generalIdleRule: string;
  generalIdleCompact: string;
  generalIdleCompactDesc: string;
  generalIdleCompactSupport: string;
  generalIdleCompactMinPercent: string;
  generalIdleCompactMinPercentDesc: string;
  generalIdleCompactLeadMinutes: string;
  generalIdleCompactLeadMinutesDesc: string;
  generalIdleCompactLeadOption: string;
  generalIdleCompactShortCache: string;
  generalIdleCompactShortCacheDesc: string;
  generalShellOwn: string;
  generalWorktreeBeside: string;
  generalShellHint: string;
  generalWorktreeHint: string;
  generalSaved: string;
  generalNotSaved: string;
  generalRefused: string;
  generalOnComputerOnly: string;
  generalOn: string;
  generalOff: string;
  updateAutomatic: string;
  updateAutomaticDownload: string;
  updateAutomaticRestart: string;
  updateAutomaticNotify: string;
  updateAutomaticOff: string;
  generalCloudEnabled: string;
  generalWorkflowsEnabled: string;

  sharingTitle: string;
  sharingKettuAccount: string;
  sharingSignedOut: string;
  sharingStorage: string;
  sharingAutoPublish: string;
  sharingAutoPublishHint: string;
  sharingCloudflareTitle: string;
  sharingCloudflareConnected: string;
  sharingCloudflareConnect: string;
  sharingCloudflareTokenPlaceholder: string;
  sharingCloudflareDisconnect: string;
  sharingCloudflareChooseAccount: string;
  sharingPublishedTitle: string;
  sharingNoPublished: string;
  sharingOpenLink: string;
  sharingUnpublish: string;
  sharingCloudDisabledNotice: string;


  pluginsTitle: string;
  pluginsCheckUpdates: string;
  pluginsEmpty: string;
  pluginsEnabledToggle: string;
  pluginsUpdateHeld: string;
  pluginsApplyUpdate: string;
  pluginsDeclineUpdate: string;
  pluginsRollBack: string;
  pluginsUninstall: string;
  pluginsUninstallConfirm: string;
  pluginsSettingsTitle: string;
  pluginsPermissionsTitle: string;
  pluginsSecretSet: string;
  pluginsSecretPlaceholder: string;
  pluginsScriptState: string;

  remoteActivityTitle: string;
  remoteDevicesTitle: string;
  remoteThisDevice: string;
  remoteRenameDevice: string;
  remoteActivityLogTitle: string;
  remoteActivityEmpty: string;
  remoteOnComputerNote: string;
  ownRelayOnComputer: string;
  remoteActivityFailed: string;
  activityUntitled: string;
  activityPaired: string;
  activityConnected: string;
  activityRenamed: string;
  activityRemoved: string;
  activitySessionCreated: string;
  activitySessionArchived: string;
  activitySessionDeleted: string;
  activityTerminalOpened: string;
  activityTerminalClosed: string;
  remoteRetryDirect: string;
  remoteRetryRelay: string;
  remoteMeasureRelays: string;

  notificationsTitle: string;
  notificationsSignedOutNotice: string;
  notificationsEventsSection: string;
  notificationsDeliverySection: string;
  notificationsMutedSection: string;
  notifPermission: string;
  notifTurnEnded: string;
  notifErrors: string;
  notifRoutines: string;
  notifTasks: string;
  notifPlanLimits: string;
  notifUpdates: string;
  notifDevice: string;
  notifOnlyAway: string;
  notifOnlyAwayHint: string;
  notifDetails: string;
  notifDetailsHint: string;
  notifUnmute: string;
  notifNoMuted: string;

  // Folder Browser external volumes (iOS PR #35)
  folderHome: string;
  folderVolumes: string;
  folderRoot: string;
  folderThisPc: string;
  folderMountedHint: string;
  folderNoDrives: string;
}

const EN: HostAdminStrings = {
  back: 'Back',
  save: 'Save',
  cancel: 'Cancel',
  done: 'Done',
  close: 'Close',
  delete: 'Delete',
  remove: 'Remove',
  add: 'Add',
  edit: 'Edit',
  refresh: 'Refresh',
  retry: 'Retry',
  copy: 'Copy',
  copied: 'Copied',
  enabled: 'Enabled',
  disabled: 'Disabled',
  on: 'On',
  off: 'Off',
  loading: 'Loading…',
  offline: 'Offline',
  online: 'Online',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  unreachable: 'Unreachable',
  unknown: 'Unknown',
  none: 'None',
  olderHostNotice: 'Update Yuyu Code on this computer to use this feature.',
  hostOfflineNotice: 'Connect to this computer to view or change settings.',

  hostOverviewTitle: 'Computer',
  hostStatRunning: 'Running',
  hostStatNeedsYou: 'Needs you',
  hostStatAll: 'All',
  hostSectionLoad: 'Load & Power',
  hostSectionAgents: 'Agents',
  hostSectionProjects: 'Projects',
  hostSectionManage: 'Manage',
  hostSectionConnection: 'Connection',
  hostAddProject: 'Add folder',
  hostNoProjects: 'No projects added yet',
  hostNoAgents: 'No agents detected',
  hostManageGeneral: 'General',
  hostManageAgents: 'Agents & Providers',
  hostManageHarnesses: 'Harnesses & Environment',
  hostManageMemory: 'Memory',
  hostManageComputerUse: 'Computer Use',
  hostManageDiagnostics: 'Advanced & Diagnostics',
  hostManageSharing: 'Sharing & Publishing',
  hostManageRemote: 'Remote Access & Activity',
  hostManageUpdates: 'Updates',
  hostManagePlugins: 'Plugins',
  hostManageNotifications: 'Notifications',
  hostManageArchived: 'Archived Sessions',
  hostRelayPreference: 'Relay route',
  hostRelayAuto: 'Auto',
  hostRelayOwn: 'Own relay',
  hostRelayOfficial: 'Official relay',
  hostRemoveComputer: 'Remove computer',
  hostRemoveConfirm: 'Its cached sessions leave this device, and you will need to pair again to reconnect. Sessions and settings stay safe on this computer.',
  hostDeviceLabel: 'This device',
  hostVersionLabel: 'Version',
  hostSystemLabel: 'System',
  hostDirectRoute: 'Direct LAN',
  hostRelayRoute: 'Relay',

  loadTitle: 'Load & Power',
  loadCpu: 'CPU',
  loadMemory: 'Memory',
  loadDisk: 'Disk',
  loadDiskFree: 'free',
  loadIo: 'Disk I/O',
  loadNetwork: 'Network',
  loadPower: 'Power',
  loadSystemPower: 'System draw',
  loadCpuPower: 'CPU package',
  loadBattery: 'Battery',
  loadBatteryCharging: 'Charging',
  loadBatteryOnBattery: 'On battery',
  loadBatteryPlugged: 'Plugged in',
  loadHistoryTitle: 'Recent activity',
  loadUnsupported: 'Live resource monitoring requires a newer version of Yuyu Code on this computer.',
  loadWaiting: 'Reading live metrics…',
  loadCores: 'cores',
  loadContainerBadge: 'Container',
  loadMemPlenty: 'Plenty',
  loadMemTight: 'Tight',
  loadMemCritical: 'Critical',
  loadRead: 'Read',
  loadWrite: 'Write',
  loadDown: 'Down',
  loadUp: 'Up',

  diagnosticsTitle: 'Advanced & Diagnostics',
  diagnosticsSectionTitle: 'Diagnostics',
  recordStepsTitle: 'Record steps to reproduce',
  recordStepsSubtitle: 'Captures detailed host logs while you reproduce an issue.',
  recordingBannerTitle: 'Recording diagnostics',
  stopAndReport: 'Stop and report',
  stopRecording: 'Stop',
  detailedRecordsTitle: 'Detailed records (24 h)',
  detailedRecordsSubtitle: 'Keeps verbose host logs for 24 hours.',
  detailedRecordsHoursLeft: 'h left',
  deleteRecords: 'Delete records',
  deleteRecordsConfirm: 'Delete all verbose diagnostic records on this computer?',
  logsPathTitle: 'Logs folder',
  copyLogsPath: 'Copy path',
  debugModeTitle: 'Debug Mode',
  debugModeBanner: 'This computer is running in Debug Mode.',
  debugModePorts: 'Open debug ports',
  debugModeOff: 'Off (normal mode)',
  restartNormally: 'Restart normally',
  restartNormallyConfirm: 'Restart Yuyu Code on this computer in normal mode without debug ports?',
  proxySectionTitle: 'Network proxy',
  proxyModeLabel: 'Proxy mode',
  proxySystem: 'System',
  proxyDirect: 'Direct',
  proxyCustom: 'Custom URL',
  proxyUrlPlaceholder: 'http://127.0.0.1:7890',
  dangerZoneTitle: 'Danger zone',
  removeAllSessions: 'Remove all sessions',
  removeAllSessionsConfirm: 'Permanently delete every session stored on this computer?',

  reportTitle: 'Report a problem',
  reportDescriptionLabel: 'What happened?',
  reportDescriptionPlaceholder: 'Describe what went wrong and how to reproduce it…',
  reportTimeRangeLabel: 'Log window',
  reportRangeHour: 'Last hour',
  reportRangeToday: 'Today',
  reportRangeTwoDays: 'Last 2 days',
  reportRangeRecorded: 'Recorded span',
  reportExtrasLabel: 'Include',
  reportExtraTitles: 'Session titles',
  reportExtraMessages: 'Recent messages',
  reportExtraVerbose: 'Detailed records',
  reportExtraDumps: 'Crash dumps',
  reportBuildAction: 'Prepare report bundle',
  reportSendAction: 'Send report',
  reportSaveLocalAction: 'Save local bundle',
  reportCloudDisabledNotice: 'Cloud features are off on this computer. Report bundles stay local and will not be uploaded.',
  reportBundleSummary: 'Bundle contents',
  reportSentTitle: 'Report sent',
  reportSentIdLabel: 'Reference ID',
  reportSavedLocalNotice: 'Bundle prepared locally on the host. Copy the reference or save from desktop.',
  reportOpenForm: 'Report a problem',

  computerUseTitle: 'Computer Use',
  computerUseReadOnlyFootnote: 'Computer Use can be turned on or off here. The rest, and the system permissions, are changed on the computer.',
  computerUseEnabledRow: 'Computer Use',
  computerUsePauseOnUseRow: 'Pause when you move mouse or type',
  computerUseStopShortcutRow: 'Emergency stop shortcut',
  computerUsePermissionsTitle: 'System permissions',
  computerUseAccessibility: 'Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override)',
  computerUseScreenRecording: 'Screen & System Audio Recording',
  computerUsePermGranted: 'Granted',
  computerUsePermDenied: 'Denied',
  computerUsePermPending: 'Not requested',
  computerUsePermUnknown: 'Unknown',
  computerUseWindowsTitle: 'Windows desktop control',
  computerUseWindowsNote: 'Uses native Windows input and screen capture APIs.',
  computerUseLinuxTitle: 'Linux display server',
  computerUseLinuxX11: 'X11 session',
  computerUseLinuxWaylandGnome: 'Wayland (GNOME)',
  computerUseLinuxWaylandKde: 'Wayland (KDE)',
  computerUseLinuxWaylandOther: 'Wayland',
  computerUseLinuxNoDisplay: 'No active graphical display detected',
  computerUseDriverMissingTitle: 'Cua Driver not installed',
  computerUseDriverMissingBody: 'Install the Cua Driver on this computer in Yuyu Code Desktop settings before agents can control the screen.',
  computerUseAllowedAppsTitle: 'Always-allowed apps',
  computerUseNoAllowedApps: 'No apps are always allowed',
  computerUseUnsupportedDaemon: 'Computer Use is only available on Yuyu Code Desktop, not headless daemon hosts.',
  computerUseOlderHost: 'Update Yuyu Code on this computer to view Computer Use status.',
  computerUseControlsTitle: 'Active session control',
  computerUseHandBack: 'Hand back control',
  computerUseEmergencyStop: 'Stop Computer Use',

  updatesTitle: 'Updates',
  fleetBannerAvailable: 'Update available',
  fleetBannerRunning: 'Updating computers…',
  fleetBannerAttention: 'Update needs attention',
  fleetBannerDone: 'All computers updated',
  fleetSheetTitle: 'Fleet Updates',
  fleetCheckAll: 'Check all',
  fleetUpdateAll: 'Update all',
  fleetStrategyLabel: 'When busy',
  fleetStrategyWhenIdle: 'When idle',
  fleetStrategyNow: 'Restart now',
  fleetStrategyDownloadOnly: 'Download only',
  fleetSkippedSection: 'Skipped / Up to date',
  fleetIncludeInBatch: 'Include',
  fleetSkipInBatch: 'Skip',
  updateCurrentVersion: 'Current version',
  updateCheckNow: 'Check for updates',
  updateDownloadNow: 'Download update',
  updateRestartToInstall: 'Restart to install',
  updateRestartNow: 'Restart now',
  updateRestartWhenIdle: 'Restart when idle',
  updateCancel: 'Cancel update',
  updateDismiss: 'Dismiss',
  updateUpToDate: 'Up to date',
  updateChecking: 'Checking…',
  updateAvailableLabel: 'Update available',
  updateDownloading: 'Downloading',
  updateReadyLabel: 'Ready to install',
  updateRestarting: 'Restarting…',
  updateRestartTimedOut: 'Taking longer than expected to reconnect',
  updateWaitingIdle: 'Waiting for sessions to finish',
  updateAwaitingConfirm: 'Confirm restart timing',
  updateUnsavedWarning: 'Unsaved editor files detected — confirm manually',
  updateAwaitingHostConfirm: 'Waiting for confirmation on computer',
  updateHostConfirmWindows: 'Approve the Windows UAC / SmartScreen prompt on the computer.',
  updateHostConfirmMac: 'Approve moving Yuyu Code into Applications on the Mac.',
  updateCompleted: 'Updated',
  updateOffDev: 'Development build',
  updateOffPkg: 'Managed by package manager',
  updateManualDaemon: 'Run `yuyu update` on this daemon',
  updateLinkOnly: 'Manual installer download',
  updateChannelLabel: 'Release channel',
  updateReleaseNotes: 'Release notes',

  memoryTitle: 'Memory',
  memoryEnabledToggle: 'Enable Yuyu Code Memory',
  memoryScopeGlobal: 'Global',
  memoryScopeProjects: 'Projects',
  memoryScopeBots: 'Bots',
  memorySearchPlaceholder: 'Search memories…',
  memoryEmpty: 'No memories in this scope yet.',
  memoryAddEntry: 'New memory',
  memoryEditEntry: 'Edit memory',
  memoryEntryTitle: 'Title',
  memoryEntryDesc: 'One-line summary',
  memoryEntryBody: 'Content (Markdown)',
  memoryMoveToGlobal: 'Move to Global',
  memoryMoveToGlobalConfirm: 'Move this project memory into Global memory so every project can use it?',
  memoryImportAction: 'Import',
  memoryImportTitle: 'Import memories',
  memoryImportScanning: 'Scanning local agent files…',
  memoryImportNone: 'No importable memory files found on this computer.',
  memoryImportButton: 'Import selected',
  memoryImportDone: 'Memories imported',
  memoryViewAllOnHost: 'Manage all host memories',
  memoryProviderRowTitle: 'Memory provider',
  memoryProviderUsingBuiltin: 'Using Yuyu Code built-in (Markdown)',
  memoryProviderBrowsePlugins: 'Browse memory plugins',
  memoryProviderBuiltinOption: 'Yuyu Code built-in (Markdown)',
  memoryProviderDefaultLabel: 'Default provider',
  memoryProviderDefaultHint: 'Used across memory layers unless overridden below.',
  memoryProviderConfigurePlugin: 'Configure plugin',
  memoryProviderMorePlugins: 'More plugins',
  memoryProviderPerLayerLabel: 'Per-layer provider',
  memoryProviderPerLayerHint: 'Route global, project, and Bot memory independently.',
  memoryProviderOverrideCountOne: '{n} override',
  memoryProviderOverrideCountMany: '{n} overrides',
  memoryProviderFollowDefault: 'Follow default ({name})',
  memoryProviderLayerGlobal: 'Global',
  memoryProviderLayerProject: 'Project',
  memoryProviderLayerBot: 'Bot',
  memoryProviderLayerGlobalFull: 'Global memory',
  memoryProviderLayerProjectFull: 'Project memory',
  memoryProviderLayerBotFull: 'Bot memory',
  memoryProviderSupportsLayers: 'Supports {layers}',
  memoryProviderRoutedPartialToast: '{name} only supports {layers} — applied as a per-layer override; other layers stay on {defaultName}.',
  memoryProviderSyncBoundaryNote: 'Managed by {provider}. This layer is excluded from Yuyu Code E2EE Cloud Sync.',
  memoryProviderSyncBoundaryShort: 'Managed by {provider}; excluded from Yuyu Code E2EE Cloud Sync.',
  memoryProviderStateNeedsSetup: 'Needs setup',
  memoryProviderStateDisabled: 'Disabled',
  memoryProviderStateError: 'Error',
  memoryProviderStateMissing: 'Not installed',
  memoryDegradedNeedsSetupTitle: '{provider} needs setup',
  memoryDegradedNeedsSetupBody: 'Finish configuring this plugin before Yuyu Code can read or write this memory layer. Your local Markdown files are untouched.',
  memoryDegradedDisabledTitle: '{provider} is disabled',
  memoryDegradedDisabledBody: 'Turn this plugin back on in Marketplace, or switch this layer back to Yuyu Code built-in. Your local Markdown files are untouched.',
  memoryDegradedMissingTitle: '{provider} is not installed',
  memoryDegradedMissingBody: 'Install this plugin to restore access to this layer, or switch back to Yuyu Code built-in. Your local Markdown files are untouched.',
  memoryDegradedErrorTitle: '{provider} is unavailable',
  memoryDegradedErrorBody: 'Check the plugin’s status and settings, or switch this layer back to Yuyu Code built-in. Your local Markdown files are untouched.',
  memoryDegradedOpenPluginSettings: 'Open plugin settings',
  memoryDegradedSwitchToBuiltin: 'Switch back to Yuyu Code built-in',
  memoryDegradedSwitchedBuiltinToast: 'Switched {layer} back to Yuyu Code built-in',
  memorySemanticSearchPlaceholder: 'Search memory semantically…',
  memorySemanticBadge: 'Semantic',
  memoryLoadMore: 'Load more',
  memoryEntryReadOnly: 'Read-only',
  memoryEntryOpenExternally: 'Open externally',
  memoryEntryViewTitle: 'Memory',
  memoryImportTargetProviders: 'Target providers',
  memoryImportTargetReadOnly: '{provider} is read-only and cannot accept imported entries.',
  memoryImportTargetUnavailable: '{provider} is unavailable ({state}). Configure it or switch back to built-in first.',
  memoryPluginMemoryGuard: 'Currently providing {layers} memory. Uninstalling will automatically switch those layers back to Yuyu Code built-in (Markdown) without deleting your local files or remote data.',
  memoryPluginSettingsLink: 'Settings › Memory',

  agentsTitle: 'Agents & Providers',
  harnessesTitle: 'Harnesses & Environment',
  agentDetailTitle: 'Agent',
  agentEnabledLabel: 'Enabled',
  agentDefaultMode: 'Default permission mode',
  agentBinaryPath: 'Program',
  agentColorLabel: 'Badge color',
  agentRenameAction: 'Display name',
  agentRenamed: 'Renamed',
  agentNameTooLong: 'At most 40 characters.',
  agentRenameFailed: "Couldn't rename agent.",
  agentNotFound: 'Agent not found on this computer.',
  agentAccountSection: 'Account',
  agentEmail: 'Email',
  agentSignedIn: 'Signed in',
  agentNotSignedIn: 'Not signed in',
  agentSignOut: 'Sign out',
  agentRefreshAccount: 'Refresh account',
  agentApiKeySection: 'API Key',
  agentApiKeySet: 'Configured',
  agentApiKeyUnset: 'Not set',
  agentSetApiKey: 'Set API key',
  agentClearApiKey: 'Clear key',
  agentKeyPlaceholder: 'Paste API key…',
  agentProvidersSection: 'Providers',
  agentInstallAction: 'Install',
  agentReinstallAction: 'Reinstall',
  agentUpdateAction: 'Update package',
  agentUpdateCliAction: 'Update CLI',
  agentSkipUpdate: 'Skip version',
  agentUninstallAction: 'Uninstall',
  agentUninstallConfirm: 'Uninstall this agent harness from the computer?',
  agentCheckUpdates: 'Check updates',
  agentCheckAll: 'Recheck environment',
  agentViewTaskLog: 'View install log',
  agentTaskLogTitle: 'Harness task log',
  agentCancelTask: 'Cancel task',
  agentAddCustom: 'Add agent',
  agentCustomName: 'Name',
  agentRemoveCustom: 'Remove agent',
  agentEnvironmentTitle: 'Host environment',
  agentReloadEnvironment: 'Reload shell PATH',
  agentAutoCompact: 'Auto-compact context',
  agentAddHarness: 'Harness',
  agentAddFolder: 'Folder on the computer (optional)',
  agentAddFolderNote: 'Its settings and sign-in are kept in this folder. Leave it empty for a new one.',
  agentAddOnComputer: 'To add an agent, open Settings on the computer.',
  agentAddFailed: "Couldn't add the agent.",
  agentBinaryNote: 'Every {harness} agent uses it. To go back to the default, change it on the computer.',
  agentCompactAuto: 'Auto',
  agentCompactOff: 'Off',
  agentCompactAutoLine: '{harness} decides when to compact.',
  agentAgyCompactAtLine: 'Auto-compacts at {percent} full',
  agentAgyCompactOffLine: 'Auto-compact is off.',
  agentAgyCompactDesc: 'How full the context window gets before Yuyu Code automatically sends /compact after a turn (85% by default); choose Off to disable. This is Yuyu Code’s threshold compaction, separate from agy’s own compaction and the Idle sessions switch.',
  agentCompactOlderHost: 'This computer needs Yuyu Code {version} or later to change this.',
  agentCompactRange: 'Enter a value from {min} to {max}.',
  agentCompactTypeTokens: 'Such as 272K',
  agentCompactTypePercent: 'Such as 85%',
  agentCompactOwn: '{count} models have a value of their own. Change those on the computer.',
  changeFailed: "Couldn't save the change.",
  agentCompactThreshold: 'Threshold (%)',
  agentInstalledBadge: 'Installed',
  agentMissingBadge: 'Not installed',
  agentUpdateBadge: 'Update',

  generalTitle: 'General',
  generalPromptSuggestions: 'Prompt suggestions',
  generalPromptSuggestionsHint: 'Suggest the next message after an agent reply.',
  generalDefaultAgent: 'Default agent',
  generalShellPath: 'Terminal shell',
  generalIdleRelease: 'Idle session release',
  generalIdleMinutes: 'Idle timeout (minutes)',
  generalGitSection: 'Git & Worktrees',
  generalWorktreeDir: 'Worktree folder',
  generalLastUsedAgent: 'Last used',
  generalIdleAuto: 'Automatic',
  generalIdleCustom: "Computer's own values",
  generalIdleNever: 'Never',
  generalIdleRule: 'After {out} min out of view, or {in} min idle in view',
  generalIdleCompact: 'Compact context while idle',
  generalIdleCompactDesc: 'Compacts an idle session once, shortly before its prompt cache expires, once its context reaches the configured threshold. It uses some of your quota, and early details become a summary. The full record stays viewable.',
  generalIdleCompactSupport: 'Works with Claude Code (long caches such as 1 hour by default; 5-minute caches stay skipped unless enabled below). Other agents do not report how long their cache lasts, so they are not supported. Google Antigravity’s post-turn threshold auto-compaction is configured on its own agent page and is unaffected by this switch.',
  generalIdleCompactMinPercent: 'Minimum context usage',
  generalIdleCompactMinPercentDesc: 'Only compact while idle once context usage reaches this share.',
  generalIdleCompactLeadMinutes: 'Compact before cache expires',
  generalIdleCompactLeadMinutesDesc: 'How long before a long prompt cache expires to trigger compaction.',
  generalIdleCompactLeadOption: '{minutes} minutes',
  generalIdleCompactShortCache: 'Include 5-minute short caches',
  generalIdleCompactShortCacheDesc: 'Also compact sessions with a 5-minute prompt cache (1 minute before expiry). Off by default so brief pauses are left alone.',
  generalShellOwn: "The computer's own shell",
  generalWorktreeBeside: 'Next to each project',
  generalShellHint: 'The program the terminal starts, such as /bin/zsh.',
  generalWorktreeHint: 'Where new worktrees go, such as /Users/me/worktrees.',
  generalSaved: 'Saved',
  generalNotSaved: 'Not saved: {fields}',
  generalRefused: 'The computer refused it without saying why.',
  generalOnComputerOnly: 'Change it on the computer.',
  generalOn: 'On',
  generalOff: 'Off',
  updateAutomatic: 'Automatic updates',
  updateAutomaticDownload: 'Download, install on quit',
  updateAutomaticRestart: 'Download, install when I restart',
  updateAutomaticNotify: 'Ask before downloading',
  updateAutomaticOff: 'Off',
  generalCloudEnabled: 'Yuyu Code Cloud features',
  generalWorkflowsEnabled: 'Enable Workflows',

  sharingTitle: 'Sharing & Publishing',
  sharingKettuAccount: 'Yuyu Code account',
  sharingSignedOut: 'Host is not signed in to Yuyu Code',
  sharingStorage: 'Cloud storage',
  sharingAutoPublish: 'Auto-publish artifacts',
  sharingAutoPublishHint: 'Automatically publish new artifacts privately to Yuyu Code and keep them updated.',
  sharingCloudflareTitle: 'Cloudflare Workers',
  sharingCloudflareConnected: 'Connected',
  sharingCloudflareConnect: 'Connect Cloudflare',
  sharingCloudflareTokenPlaceholder: 'Cloudflare API token',
  sharingCloudflareDisconnect: 'Disconnect Cloudflare',
  sharingCloudflareChooseAccount: 'Choose Cloudflare account',
  sharingPublishedTitle: 'Published pages',
  sharingNoPublished: 'No published artifacts on this computer.',
  sharingOpenLink: 'Copy private link',
  sharingUnpublish: 'Unpublish',
  sharingCloudDisabledNotice: 'Cloud features are turned off on this computer.',


  pluginsTitle: 'Plugins',
  pluginsCheckUpdates: 'Check updates',
  pluginsEmpty: 'No plugins installed on this computer.',
  pluginsEnabledToggle: 'Enabled',
  pluginsUpdateHeld: 'Update waiting for permission review',
  pluginsApplyUpdate: 'Approve & update',
  pluginsDeclineUpdate: 'Decline',
  pluginsRollBack: 'Roll back',
  pluginsUninstall: 'Uninstall plugin',
  pluginsUninstallConfirm: 'Uninstall this plugin from the computer?',
  pluginsSettingsTitle: 'Settings',
  pluginsPermissionsTitle: 'Script permissions',
  pluginsSecretSet: 'Secret stored on host',
  pluginsSecretPlaceholder: 'Enter new secret value…',
  pluginsScriptState: 'Script runtime',

  remoteActivityTitle: 'Remote Access & Activity',
  remoteDevicesTitle: 'Paired devices',
  remoteThisDevice: 'This device',
  remoteRenameDevice: 'Rename',
  remoteActivityLogTitle: 'Recent activity (30 days)',
  remoteActivityEmpty: 'No remote activity recorded in the last 30 days.',
  remoteOnComputerNote: 'Adding a device with a code, changing relays, removing another device and resetting remote access are done on the computer.',
  ownRelayOnComputer: 'Your own relay is set up on the computer.',
  remoteActivityFailed: 'Could not read this computer’s activity.',
  activityUntitled: 'Untitled session',
  activityPaired: 'Added to this computer',
  activityConnected: 'Connected',
  activityRenamed: 'Renamed from {from} to {to}',
  activityRemoved: 'Removed from this computer',
  activitySessionCreated: 'Started “{title}”',
  activitySessionArchived: 'Archived “{title}”',
  activitySessionDeleted: 'Deleted “{title}”',
  activityTerminalOpened: 'Opened a terminal',
  activityTerminalClosed: 'Closed a terminal',
  remoteRetryDirect: 'Retry LAN',
  remoteRetryRelay: 'Retry relay',
  remoteMeasureRelays: 'Measure relays',

  notificationsTitle: 'Notifications',
  notificationsSignedOutNotice: 'Sign in on this computer to deliver push notifications.',
  notificationsEventsSection: 'Notify me about',
  notificationsDeliverySection: 'Delivery',
  notificationsMutedSection: 'Muted sessions',
  notifPermission: 'Approvals & questions',
  notifTurnEnded: 'Turn finished',
  notifErrors: 'Errors & failures',
  notifRoutines: 'Routines',
  notifTasks: 'Workflow tasks',
  notifPlanLimits: 'Plan limits',
  notifUpdates: 'Host updates',
  notifDevice: 'Device pairing alerts',
  notifOnlyAway: 'Only when away from computer',
  notifOnlyAwayHint: 'Skip push alerts while you are actively using this computer.',
  notifDetails: 'Include titles and previews',
  notifDetailsHint: 'Hide details to show only which computer needs you.',
  notifUnmute: 'Unmute',
  notifNoMuted: 'No muted sessions on this computer.',

  folderHome: 'Home',
  folderVolumes: 'Volumes',
  folderRoot: 'Root',
  folderThisPc: 'This PC',
  folderMountedHint: 'External volume — ensure the drive stays mounted.',
  folderNoDrives: 'No ready drives reported by this computer.',
};

const ZH: HostAdminStrings = {
  back: '返回',
  save: '保存',
  cancel: '取消',
  done: '完成',
  close: '关闭',
  delete: '删除',
  remove: '移除',
  add: '添加',
  edit: '编辑',
  refresh: '刷新',
  retry: '重试',
  copy: '复制',
  copied: '已复制',
  enabled: '已开启',
  disabled: '已关闭',
  on: '开',
  off: '关',
  loading: '加载中…',
  offline: '离线',
  online: '在线',
  connected: '已连接',
  reconnecting: '正在重连',
  unreachable: '无法连接',
  unknown: '未知',
  none: '无',
  olderHostNotice: '请升级此电脑上的鱼鱼 Code 以使用该功能。',
  hostOfflineNotice: '连接到此电脑后可查看或修改设置。',

  hostOverviewTitle: '电脑',
  hostStatRunning: '运行中',
  hostStatNeedsYou: '待处理',
  hostStatAll: '全部',
  hostSectionLoad: '负载与功耗',
  hostSectionAgents: '智能体',
  hostSectionProjects: '项目',
  hostSectionManage: '管理',
  hostSectionConnection: '连接',
  hostAddProject: '添加文件夹',
  hostNoProjects: '尚未添加项目',
  hostNoAgents: '未检测到智能体',
  hostManageGeneral: '通用设置',
  hostManageAgents: '智能体与服务商',
  hostManageHarnesses: '运行时与环境',
  hostManageMemory: '记忆管理',
  hostManageComputerUse: '控制电脑',
  hostManageDiagnostics: '高级与诊断',
  hostManageSharing: '分享与发布',
  hostManageRemote: '远程访问与活动',
  hostManageUpdates: '更新',
  hostManagePlugins: '插件',
  hostManageNotifications: '通知',
  hostManageArchived: '已归档会话',
  hostRelayPreference: '中继路线',
  hostRelayAuto: '自动',
  hostRelayOwn: '自建中继',
  hostRelayOfficial: '官方中继',
  hostRemoveComputer: '移除电脑',
  hostRemoveConfirm: '本机缓存的会话将被清除，重新连接需要再次配对。这台电脑上的会话与设置均不受影响。',
  hostDeviceLabel: '当前设备',
  hostVersionLabel: '版本',
  hostSystemLabel: '系统',
  hostDirectRoute: '局域网直连',
  hostRelayRoute: '中继连接',

  loadTitle: '负载与功耗',
  loadCpu: 'CPU',
  loadMemory: '内存',
  loadDisk: '磁盘',
  loadDiskFree: '可用',
  loadIo: '磁盘读写',
  loadNetwork: '网络',
  loadPower: '功耗',
  loadSystemPower: '整机功耗',
  loadCpuPower: 'CPU 功耗',
  loadBattery: '电池',
  loadBatteryCharging: '充电中',
  loadBatteryOnBattery: '使用电池',
  loadBatteryPlugged: '已接电源',
  loadHistoryTitle: '近期负载趋势',
  loadUnsupported: '升级此电脑上的鱼鱼 Code 后可查看实时负载与功耗。',
  loadWaiting: '正在读取实时指标…',
  loadCores: '核心',
  loadContainerBadge: '容器',
  loadMemPlenty: '充裕',
  loadMemTight: '偏紧',
  loadMemCritical: '紧张',
  loadRead: '读取',
  loadWrite: '写入',
  loadDown: '下载',
  loadUp: '上传',

  diagnosticsTitle: '高级与诊断',
  diagnosticsSectionTitle: '诊断与排错',
  recordStepsTitle: '录制复现步骤',
  recordStepsSubtitle: '在复现问题期间采集电脑端详细日志。',
  recordingBannerTitle: '正在录制诊断日志',
  stopAndReport: '停止并提交报告',
  stopRecording: '停止录制',
  detailedRecordsTitle: '详细日志记录（24 小时）',
  detailedRecordsSubtitle: '保留 24 小时内的详细运行日志。',
  detailedRecordsHoursLeft: '小时剩余',
  deleteRecords: '清除详细日志',
  deleteRecordsConfirm: '确定清除此电脑上的全部详细诊断日志？',
  logsPathTitle: '日志目录',
  copyLogsPath: '复制路径',
  debugModeTitle: '调试模式',
  debugModeBanner: '此电脑当前正以调试模式运行。',
  debugModePorts: '已开启调试端口',
  debugModeOff: '关闭（正常模式）',
  restartNormally: '以正常模式重启',
  restartNormallyConfirm: '以正常模式重启此电脑上的鱼鱼 Code 并关闭调试端口？',
  proxySectionTitle: '网络代理',
  proxyModeLabel: '代理模式',
  proxySystem: '跟随系统',
  proxyDirect: '直连',
  proxyCustom: '自定义地址',
  proxyUrlPlaceholder: 'http://127.0.0.1:7890',
  dangerZoneTitle: '危险操作',
  removeAllSessions: '清除全部会话',
  removeAllSessionsConfirm: '确定永久删除此电脑上的所有会话记录？',

  reportTitle: '反馈问题',
  reportDescriptionLabel: '发生了什么？',
  reportDescriptionPlaceholder: '请描述异常现象以及复现步骤…',
  reportTimeRangeLabel: '日志时间范围',
  reportRangeHour: '最近 1 小时',
  reportRangeToday: '今天',
  reportRangeTwoDays: '最近 2 天',
  reportRangeRecorded: '已录制时段',
  reportExtrasLabel: '附加内容',
  reportExtraTitles: '会话标题',
  reportExtraMessages: '最近消息内容',
  reportExtraVerbose: '详细诊断日志',
  reportExtraDumps: '崩溃转储文件',
  reportBuildAction: '生成诊断包',
  reportSendAction: '发送问题报告',
  reportSaveLocalAction: '仅在本地生成',
  reportCloudDisabledNotice: '此电脑已关闭鱼鱼 Code 云端功能。诊断包仅保留在本地，不会上传。',
  reportBundleSummary: '诊断包内容',
  reportSentTitle: '问题报告已发送',
  reportSentIdLabel: '报告编号',
  reportSavedLocalNotice: '已在主机本地生成诊断包，可前往桌面端保存或发送。',
  reportOpenForm: '反馈问题',

  computerUseTitle: '控制电脑',
  computerUseReadOnlyFootnote: '可以在这里打开或关闭控制电脑；其余设置和系统权限只能在电脑上修改。',
  computerUseEnabledRow: '控制电脑',
  computerUsePauseOnUseRow: '键鼠操作时自动暂停',
  computerUseStopShortcutRow: '紧急停止快捷键',
  computerUsePermissionsTitle: '系统权限',
  computerUseAccessibility: '辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖）',
  computerUseScreenRecording: '录屏与系统录音',
  computerUsePermGranted: '已授权',
  computerUsePermDenied: '未授权',
  computerUsePermPending: '未申请',
  computerUsePermUnknown: '未知',
  computerUseWindowsTitle: 'Windows 桌面控制',
  computerUseWindowsNote: '使用原生 Windows 输入与截屏接口。',
  computerUseLinuxTitle: 'Linux 显示环境',
  computerUseLinuxX11: 'X11 会话',
  computerUseLinuxWaylandGnome: 'Wayland（GNOME）',
  computerUseLinuxWaylandKde: 'Wayland（KDE）',
  computerUseLinuxWaylandOther: 'Wayland',
  computerUseLinuxNoDisplay: '未检测到活动图形桌面',
  computerUseDriverMissingTitle: '未安装 Cua Driver',
  computerUseDriverMissingBody: '请先在桌面端鱼鱼 Code 设置中安装 Cua Driver，智能体才能控制屏幕。',
  computerUseAllowedAppsTitle: '始终允许的应用',
  computerUseNoAllowedApps: '暂无始终允许的应用',
  computerUseUnsupportedDaemon: '仅桌面版鱼鱼 Code 支持控制电脑，无头后台守护进程不支持。',
  computerUseOlderHost: '请升级此电脑上的鱼鱼 Code 以查看控制电脑状态。',
  computerUseControlsTitle: '当前控制状态',
  computerUseHandBack: '交还控制权',
  computerUseEmergencyStop: '立即停止控制',

  updatesTitle: '更新',
  fleetBannerAvailable: '有可用更新',
  fleetBannerRunning: '正在更新电脑…',
  fleetBannerAttention: '更新需要处理',
  fleetBannerDone: '所有电脑已更新',
  fleetSheetTitle: '批量更新电脑',
  fleetCheckAll: '全部检查',
  fleetUpdateAll: '一键全部更新',
  fleetStrategyLabel: '任务繁忙时',
  fleetStrategyWhenIdle: '空闲后重启',
  fleetStrategyNow: '立即重启',
  fleetStrategyDownloadOnly: '仅下载',
  fleetSkippedSection: '已跳过 / 已是最新',
  fleetIncludeInBatch: '加入批量',
  fleetSkipInBatch: '本次跳过',
  updateCurrentVersion: '当前版本',
  updateCheckNow: '检查更新',
  updateDownloadNow: '下载更新',
  updateRestartToInstall: '重启以安装更新',
  updateRestartNow: '立即重启',
  updateRestartWhenIdle: '空闲后自动重启',
  updateCancel: '取消更新',
  updateDismiss: '稍后再说',
  updateUpToDate: '已是最新版本',
  updateChecking: '正在检查更新…',
  updateAvailableLabel: '发现新版本',
  updateDownloading: '正在下载',
  updateReadyLabel: '已就绪，等待重启安装',
  updateRestarting: '正在重启…',
  updateRestartTimedOut: '重启等待时间较长，请检查电脑状态',
  updateWaitingIdle: '等待运行中会话结束',
  updateAwaitingConfirm: '需要确认重启时机',
  updateUnsavedWarning: '检测到未保存的编辑器文件，请手动确认',
  updateAwaitingHostConfirm: '等待电脑端系统弹窗确认',
  updateHostConfirmWindows: '请在电脑上允许 Windows UAC / SmartScreen 提示。',
  updateHostConfirmMac: '请在 Mac 上授权将鱼鱼 Code 移入“应用程序”。',
  updateCompleted: '更新完成',
  updateOffDev: '开发构建',
  updateOffPkg: '由包管理器维护',
  updateManualDaemon: '请在该主机终端运行 yuyu update',
  updateLinkOnly: '需手动下载安装包',
  updateChannelLabel: '更新通道',
  updateReleaseNotes: '更新日志',

  memoryTitle: '记忆管理',
  memoryEnabledToggle: '启用鱼鱼 Code 记忆',
  memoryScopeGlobal: '全局',
  memoryScopeProjects: '项目',
  memoryScopeBots: 'Bot',
  memorySearchPlaceholder: '搜索记忆…',
  memoryEmpty: '当前范围暂无记忆条目。',
  memoryAddEntry: '新建记忆',
  memoryEditEntry: '编辑记忆',
  memoryEntryTitle: '标题',
  memoryEntryDesc: '一句话摘要',
  memoryEntryBody: '正文（Markdown）',
  memoryMoveToGlobal: '移至全局',
  memoryMoveToGlobalConfirm: '将此项目记忆移动到全局记忆中，使其在所有项目中生效？',
  memoryImportAction: '导入',
  memoryImportTitle: '导入本地记忆',
  memoryImportScanning: '正在扫描本地智能体记忆文件…',
  memoryImportNone: '未在此电脑上找到可导入的记忆文件。',
  memoryImportButton: '导入所选',
  memoryImportDone: '记忆已导入',
  memoryViewAllOnHost: '管理此电脑全部记忆',
  memoryProviderRowTitle: '记忆提供方',
  memoryProviderUsingBuiltin: '当前使用鱼鱼 Code 内置（Markdown）',
  memoryProviderBrowsePlugins: '浏览记忆插件',
  memoryProviderBuiltinOption: '鱼鱼 Code 内置（Markdown）',
  memoryProviderDefaultLabel: '默认提供方',
  memoryProviderDefaultHint: '未单独覆盖时，所有记忆层默认使用该提供方。',
  memoryProviderConfigurePlugin: '配置插件',
  memoryProviderMorePlugins: '更多插件',
  memoryProviderPerLayerLabel: '按层指定提供方',
  memoryProviderPerLayerHint: '分别为全局、项目和 Bot 记忆指定不同后端。',
  memoryProviderOverrideCountOne: '已覆盖 {n} 层',
  memoryProviderOverrideCountMany: '已覆盖 {n} 层',
  memoryProviderFollowDefault: '跟随默认（{name}）',
  memoryProviderLayerGlobal: '全局',
  memoryProviderLayerProject: '项目',
  memoryProviderLayerBot: 'Bot',
  memoryProviderLayerGlobalFull: '全局记忆',
  memoryProviderLayerProjectFull: '项目记忆',
  memoryProviderLayerBotFull: 'Bot 记忆',
  memoryProviderSupportsLayers: '支持 {layers}',
  memoryProviderRoutedPartialToast: '{name} 仅支持{layers}，已自动设为按层覆盖；其余层继续使用 {defaultName}。',
  memoryProviderSyncBoundaryNote: '由 {provider} 托管。该记忆层不参与鱼鱼 Code 端到端加密云同步。',
  memoryProviderSyncBoundaryShort: '由 {provider} 托管，不参与鱼鱼 Code 端到端加密云同步。',
  memoryProviderStateNeedsSetup: '需要设置',
  memoryProviderStateDisabled: '已停用',
  memoryProviderStateError: '错误',
  memoryProviderStateMissing: '未安装',
  memoryDegradedNeedsSetupTitle: '{provider} 需要先完成设置',
  memoryDegradedNeedsSetupBody: '请先完成该插件的必填配置，鱼鱼 Code 才能读写这一层记忆。你的本地 Markdown 文件保持完好。',
  memoryDegradedDisabledTitle: '{provider} 已停用',
  memoryDegradedDisabledBody: '请在市场中重新启用该插件，或将这一层切回鱼鱼 Code 内置存储。你的本地 Markdown 文件保持完好。',
  memoryDegradedMissingTitle: '{provider} 尚未安装',
  memoryDegradedMissingBody: '安装该插件即可恢复访问这一层记忆，或将其切回鱼鱼 Code 内置存储。你的本地 Markdown 文件保持完好。',
  memoryDegradedErrorTitle: '{provider} 暂时不可用',
  memoryDegradedErrorBody: '请检查该插件的运行状态与配置，或将这一层切回鱼鱼 Code 内置存储。你的本地 Markdown 文件保持完好。',
  memoryDegradedOpenPluginSettings: '前往插件设置',
  memoryDegradedSwitchToBuiltin: '切回鱼鱼 Code 内置',
  memoryDegradedSwitchedBuiltinToast: '已将{layer}切回鱼鱼 Code 内置',
  memorySemanticSearchPlaceholder: '语义搜索记忆…',
  memorySemanticBadge: '语义检索',
  memoryLoadMore: '加载更多',
  memoryEntryReadOnly: '只读',
  memoryEntryOpenExternally: '在外部打开',
  memoryEntryViewTitle: '记忆详情',
  memoryImportTargetProviders: '写入目标',
  memoryImportTargetReadOnly: '{provider} 为只读提供方，无法写入导入的记忆。',
  memoryImportTargetUnavailable: '{provider} 当前不可用（{state}），请先完成配置或切回内置存储。',
  memoryPluginMemoryGuard: '当前正在提供{layers}记忆。卸载后将自动把这些层切回鱼鱼 Code 内置（Markdown），不会删除你的本地文件或远端数据。',
  memoryPluginSettingsLink: '设置 › 记忆',

  agentsTitle: '智能体与服务商',
  harnessesTitle: '运行时与环境',
  agentDetailTitle: '智能体设置',
  agentEnabledLabel: '启用',
  agentDefaultMode: '默认权限模式',
  agentBinaryPath: '程序',
  agentColorLabel: '标识颜色',
  agentRenameAction: '显示名称',
  agentRenamed: '已重命名',
  agentNameTooLong: '最多 40 个字符。',
  agentRenameFailed: '重命名智能体失败。',
  agentNotFound: '这台电脑上未找到该智能体。',
  agentAccountSection: '账号',
  agentEmail: '邮箱',
  agentSignedIn: '已登录',
  agentNotSignedIn: '未登录',
  agentSignOut: '退出登录',
  agentRefreshAccount: '刷新账号状态',
  agentApiKeySection: 'API 密钥',
  agentApiKeySet: '已配置',
  agentApiKeyUnset: '未设置',
  agentSetApiKey: '设置 API 密钥',
  agentClearApiKey: '清除密钥',
  agentKeyPlaceholder: '粘贴 API Key…',
  agentProvidersSection: '服务商',
  agentInstallAction: '安装',
  agentReinstallAction: '重新安装',
  agentUpdateAction: '更新内置包',
  agentUpdateCliAction: '更新 CLI',
  agentSkipUpdate: '跳过此版本',
  agentUninstallAction: '卸载',
  agentUninstallConfirm: '确定从此电脑卸载该智能体运行时？',
  agentCheckUpdates: '检查更新',
  agentCheckAll: '重新检测环境',
  agentViewTaskLog: '查看安装日志',
  agentTaskLogTitle: '运行时任务日志',
  agentCancelTask: '取消任务',
  agentAddCustom: '添加智能体',
  agentCustomName: '名称',
  agentRemoveCustom: '删除智能体',
  agentEnvironmentTitle: '主机环境',
  agentReloadEnvironment: '重载 Shell PATH',
  agentAutoCompact: '自动压缩上下文',
  agentAddHarness: 'Harness',
  agentAddFolder: '电脑上的文件夹（可不填）',
  agentAddFolderNote: '它的设置和登录保存在这个文件夹里。不填就新建一个。',
  agentAddOnComputer: '要添加智能体，请在电脑的设置里操作。',
  agentAddFailed: '没能添加智能体。',
  agentBinaryNote: '{harness} 的所有智能体都用它。要恢复默认，请在电脑上改。',
  agentCompactAuto: '自动',
  agentCompactOff: '关闭',
  agentCompactAutoLine: '由 {harness} 决定什么时候压缩。',
  agentAgyCompactAtLine: '用到 {percent} 时自动压缩',
  agentAgyCompactOffLine: '已关闭自动压缩。',
  agentAgyCompactDesc: '回合结束后，上下文窗口用到多少由鱼鱼 Code 自动发送 /compact（默认 85%）；选关闭则不再自动触发。这是鱼鱼 Code 按阈值发起的压缩，与 agy 自身的压缩及「空闲会话」开关无关。',
  agentCompactOlderHost: '这台电脑需要升级到鱼鱼 Code {version} 或更高版本才能修改此项。',
  agentCompactRange: '请输入 {min} 到 {max} 之间的数值。',
  agentCompactTypeTokens: '如 272K',
  agentCompactTypePercent: '如 85%',
  agentCompactOwn: '{count} 个模型另设了数值，请在电脑上改。',
  changeFailed: '没能保存改动。',
  agentCompactThreshold: '触发阈值（%）',
  agentInstalledBadge: '已安装',
  agentMissingBadge: '未安装',
  agentUpdateBadge: '可更新',

  generalTitle: '通用设置',
  generalPromptSuggestions: '下一条消息建议',
  generalPromptSuggestionsHint: '智能体回复后预测你可能要发送的下一条消息。',
  generalDefaultAgent: '默认智能体',
  generalShellPath: '终端 Shell',
  generalIdleRelease: '空闲会话自动释放',
  generalIdleMinutes: '空闲时长（分钟）',
  generalGitSection: 'Git 与 Worktree',
  generalWorktreeDir: 'Worktree 目录',
  generalLastUsedAgent: '上次用的',
  generalIdleAuto: '自动',
  generalIdleCustom: '按电脑上设的时间',
  generalIdleNever: '从不',
  generalIdleRule: '离开视图 {out} 分钟后，或在视图中空闲 {in} 分钟后',
  generalIdleCompact: '会话空闲时压缩上下文',
  generalIdleCompactDesc: '会话空闲、prompt cache 快要过期且上下文达到设定占比时，自动压缩一次。压缩会用掉一些额度，早期细节会变成摘要；完整记录仍然可以查看。',
  generalIdleCompactSupport: '支持 Claude Code（默认仅对 1 小时等长缓存生效，5 分钟短缓存默认跳过）。其他智能体不提供缓存时长，暂不支持。Google Antigravity 的达阈值自动压缩在其智能体页单独配置，不受这个开关影响。',
  generalIdleCompactMinPercent: '最低上下文占用',
  generalIdleCompactMinPercentDesc: '上下文至少用到这个比例时，才会在空闲时自动压缩。',
  generalIdleCompactLeadMinutes: '缓存过期前触发',
  generalIdleCompactLeadMinutesDesc: '在长缓存（如 1 小时）到期前提前多久触发压缩。',
  generalIdleCompactLeadOption: '{minutes} 分钟',
  generalIdleCompactShortCache: '对 5 分钟短缓存也生效',
  generalIdleCompactShortCacheDesc: '同时对 5 分钟 prompt cache 的会话生效（到期前 1 分钟触发）。默认关闭，避免短暂停顿被误压缩。',
  generalShellOwn: '电脑自己的 Shell',
  generalWorktreeBeside: '放在各项目旁边',
  generalShellHint: '终端启动的程序，例如 /bin/zsh。',
  generalWorktreeHint: '新的 Worktree 放在这里，例如 /Users/me/worktrees。',
  generalSaved: '已保存',
  generalNotSaved: '没有保存：{fields}',
  generalRefused: '电脑拒绝了，没有说明原因。',
  generalOnComputerOnly: '请在电脑上更改。',
  generalOn: '已开启',
  generalOff: '已关闭',
  updateAutomatic: '自动更新',
  updateAutomaticDownload: '自动下载，退出时安装',
  updateAutomaticRestart: '自动下载，重启时安装',
  updateAutomaticNotify: '下载前先问我',
  updateAutomaticOff: '关闭',
  generalCloudEnabled: '鱼鱼 Code 云端功能',
  generalWorkflowsEnabled: '启用工作流',

  sharingTitle: '分享与发布',
  sharingKettuAccount: '鱼鱼 Code 账号',
  sharingSignedOut: '此电脑尚未登录鱼鱼 Code 账号',
  sharingStorage: '云端存储',
  sharingAutoPublish: '自动发布产物',
  sharingAutoPublishHint: '自动将新建产物以私密链接发布至鱼鱼 Code，并随版本同步更新。',
  sharingCloudflareTitle: 'Cloudflare Workers',
  sharingCloudflareConnected: '已连接',
  sharingCloudflareConnect: '连接 Cloudflare',
  sharingCloudflareTokenPlaceholder: 'Cloudflare API Token',
  sharingCloudflareDisconnect: '断开 Cloudflare',
  sharingCloudflareChooseAccount: '选择 Cloudflare 账号',
  sharingPublishedTitle: '已发布页面',
  sharingNoPublished: '此电脑暂无已发布产物。',
  sharingOpenLink: '复制私密打开链接',
  sharingUnpublish: '取消发布',
  sharingCloudDisabledNotice: '此电脑已关闭鱼鱼 Code 云端功能。',


  pluginsTitle: '插件',
  pluginsCheckUpdates: '检查更新',
  pluginsEmpty: '此电脑尚未安装任何插件。',
  pluginsEnabledToggle: '启用',
  pluginsUpdateHeld: '有新版本等待权限审核',
  pluginsApplyUpdate: '允许并更新',
  pluginsDeclineUpdate: '忽略更新',
  pluginsRollBack: '回退版本',
  pluginsUninstall: '卸载插件',
  pluginsUninstallConfirm: '确定从此电脑卸载该插件？',
  pluginsSettingsTitle: '配置项',
  pluginsPermissionsTitle: '脚本权限',
  pluginsSecretSet: '密钥已加密保存在主机',
  pluginsSecretPlaceholder: '输入新密钥…',
  pluginsScriptState: '脚本运行状态',

  remoteActivityTitle: '远程访问与活动',
  remoteDevicesTitle: '已配对设备',
  remoteThisDevice: '当前设备',
  remoteRenameDevice: '重命名',
  remoteActivityLogTitle: '近期连接活动（30 天）',
  remoteActivityEmpty: '最近 30 天内无远程访问记录。',
  remoteOnComputerNote: '用配对码添加设备、更改中继、移除其他设备和重置远程访问，都要在电脑上操作。',
  ownRelayOnComputer: '自建中继要在电脑上设置。',
  remoteActivityFailed: '无法读取这台电脑的活动记录。',
  activityUntitled: '未命名会话',
  activityPaired: '已添加到此电脑',
  activityConnected: '已连接',
  activityRenamed: '名称由 {from} 改为 {to}',
  activityRemoved: '已从此电脑移除',
  activitySessionCreated: '新建了「{title}」',
  activitySessionArchived: '归档了「{title}」',
  activitySessionDeleted: '删除了「{title}」',
  activityTerminalOpened: '打开了终端',
  activityTerminalClosed: '关闭了终端',
  remoteRetryDirect: '重试局域网',
  remoteRetryRelay: '重试中继',
  remoteMeasureRelays: '测速中继节点',

  notificationsTitle: '通知设置',
  notificationsSignedOutNotice: '请先在此电脑上登录鱼鱼 Code 账号以接收推送通知。',
  notificationsEventsSection: '通知事件',
  notificationsDeliverySection: '送达策略',
  notificationsMutedSection: '已静音会话',
  notifPermission: '审批与提问',
  notifTurnEnded: '回复完成',
  notifErrors: '错误与失败',
  notifRoutines: '定时任务',
  notifTasks: '工作流任务',
  notifPlanLimits: '套餐限额提醒',
  notifUpdates: '电脑端更新',
  notifDevice: '新设备配对提醒',
  notifOnlyAway: '仅离开电脑时推送',
  notifOnlyAwayHint: '正在电脑前使用时暂不发送手机推送。',
  notifDetails: '显示标题与内容预览',
  notifDetailsHint: '关闭后仅提示哪台电脑需要你处理。',
  notifUnmute: '取消静音',
  notifNoMuted: '此电脑暂无已静音会话。',

  folderHome: '主目录',
  folderVolumes: '外置卷',
  folderRoot: '根目录',
  folderThisPc: '此电脑',
  folderMountedHint: '外置磁盘卷 — 请确保磁盘保持挂载状态。',
  folderNoDrives: '此电脑未返回可用磁盘驱动器。',
};

export function hostAdminStrings(language: AppLanguage): HostAdminStrings {
  return language === 'zh-CN' ? ZH : EN;
}

/** What the button that updates an agent says: which of the two programs it updates. */
export function agentUpdateLabel(agent: RichAgentStatus, language: AppLanguage): string {
  const s = hostAdminStrings(language);
  return agent.updateRoute === 'cli' ? s.agentUpdateCliAction : s.agentUpdateAction;
}
