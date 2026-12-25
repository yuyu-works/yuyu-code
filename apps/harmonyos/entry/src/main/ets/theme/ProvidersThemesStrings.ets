// Bilingual EN / ZH-CN strings for Workstream H5 surfaces:
// Model Providers, Managed SSH Vault, Cloud Sync, Dynamic Themes & Theme Library,
// Owner-editable Remote Access (D2), and You/Settings parity.

import type { AppLanguage } from './Strings';

export interface ProvidersThemesCopy {
  // Common
  loading: string;
  retry: string;
  cancel: string;
  save: string;
  done: string;
  add: string;
  remove: string;
  deleteLabel: string;
  refresh: string;
  copy: string;
  copied: string;
  search: string;
  close: string;
  offlineHint: string;
  on: string;
  off: string;
  active: string;
  enabled: string;
  disabled: string;
  optional: string;
  defaultLabel: string;

  // Model Providers
  providersTitle: string;
  providersEmptyTitle: string;
  providersEmptyBody: string;
  providersAdd: string;
  providersDiscoveredTitle: string;
  providersDiscoveredFooter: string;
  providersImport: string;
  providersImporting: string;
  providersImported: string;
  providersEnabledModels: string;
  providersKeySet: string;
  providersKeyMissing: string;
  providersKeyNotUsed: string;
  providersKeyUnconfirmed: string;
  providersKeyUnconfirmedBody: string;
  providersKeyUseSaved: string;
  providersTestConnection: string;
  providersTesting: string;
  providersTestOk: string;
  providersTestFailed: string;
  providersApiKeySection: string;
  providersApiKeyPlaceholder: string;
  providersReplaceKey: string;
  providersSetKey: string;
  providersClearKey: string;
  providersEndpointsSection: string;
  providersAnthropicEndpoint: string;
  providersChatEndpoint: string;
  providersResponsesEndpoint: string;
  providersFollowPreset: string;
  providersFollowPresetSub: string;
  providersBalanceSection: string;
  providersBalanceRefresh: string;
  providersModelsSection: string;
  providersSyncModels: string;
  providersSyncDiffTitle: string;
  providersSyncApply: string;
  providersSyncNone: string;
  providersSyncNew: string;
  providersSyncGone: string;
  providersSyncGoneHint: string;
  providersSyncByHand: string;
  providersAddModel: string;
  providersModelIdPlaceholder: string;
  providersModelNamePlaceholder: string;
  providersContextTitle: string;
  providersSaveUnread: string;
  providersSaveFailed: string;
  providersSaveModelGone: string;
  providersSaveModelExists: string;
  providersSaveProviderGone: string;
  providersSaveAddressesChanged: string;
  providersUsedInSection: string;
  providersUsedInFooter: string;
  providersTurnOnAll: string;
  providersTurnOffAll: string;
  providersTurnOnFailed: string;
  providersTurnOffFailed: string;
  providersNeedsAddress: string;
  providersAgentsUnread: string;
  providersTryAgain: string;
  providersSelectAll: string;
  providersSelectNone: string;
  providersPicksFooter: string;
  providersRemoveConfirmTitle: string;
  providersRemoveConfirmBody: string;
  providersWizardTitle: string;
  providersWizardStep1: string;
  providersWizardStep2: string;
  providersWizardStep3: string;
  providersCategoryBuiltin: string;
  providersCategoryAggregator: string;
  providersCategoryLocal: string;
  providersCategoryCustom: string;
  providersNext: string;
  providersBack: string;
  providersFinish: string;
  providersNamePlaceholder: string;
  providersOfficialGroup: string;
  providersOfficialDisabledPill: string;
  providersNoModelSourcesTitle: string;
  providersNoModelSourcesDesc: string;
  providersNoModelSourcesBadge: string;
  providersStatusNotRunning: string;
  providersStatusAuthError: string;
  providersSwitchNextTurn: string;
  providersSwitchHandoff: string;

  // Managed SSH Vault
  sshTitle: string;
  sshEnableTitle: string;
  sshEnableSub: string;
  sshMismatchBannerTitle: string;
  sshMismatchBannerBody: string;
  sshTierAll: string;
  sshTierStandard: string;
  sshTierProduction: string;
  sshServersSection: string;
  sshAddServer: string;
  sshEmptyServers: string;
  sshVerifiedBadge: string;
  sshUnverifiedBadge: string;
  sshMismatchBadge: string;
  sshLeasedBadge: string;
  sshActiveLeasesSection: string;
  sshRevoke: string;
  sshRevokeAll: string;
  sshActiveForwardsSection: string;
  sshDisconnectForward: string;
  sshCredentialsRow: string;
  sshAuditRow: string;
  sshServerDetailTitle: string;
  sshProbeVerify: string;
  sshProbing: string;
  sshAliasLabel: string;
  sshHostLabel: string;
  sshPortLabel: string;
  sshUsernameLabel: string;
  sshTierLabel: string;
  sshCredentialLabel: string;
  sshNoCredential: string;
  sshGroupLabel: string;
  sshNoteLabel: string;
  sshHostKeySection: string;
  sshHostKeyPinned: string;
  sshHostKeyUnpinned: string;
  sshDeleteServerConfirm: string;
  sshVerifySheetTitle: string;
  sshVerifyExpected: string;
  sshVerifyReceived: string;
  sshVerifyMismatchWarn: string;
  sshVerifyReplaceToggle: string;
  sshVerifyTrustBtn: string;
  sshVerifyMatched: string;
  sshCredentialsTitle: string;
  sshAddCredential: string;
  sshEditCredential: string;
  sshCredLabel: string;
  sshCredAuthType: string;
  sshCredPassword: string;
  sshCredKey: string;
  sshCredAgent: string;
  sshCredSecretPlaceholder: string;
  sshCredPassphrasePlaceholder: string;
  sshCredRotateHint: string;
  sshAuditTitle: string;
  sshAuditSearchPlaceholder: string;
  sshAuditExport: string;
  sshAuditExported: string;
  sshAuditEmpty: string;
  sshAuditFilterAll: string;

  // Cloud Sync
  syncTitle: string;
  syncStatusCardTitle: string;
  syncStatusSynced: string;
  syncStatusSyncing: string;
  syncStatusDisabled: string;
  syncStatusError: string;
  syncStatusUninitialized: string;
  syncNowBtn: string;
  syncKeyTransferCta: string;
  syncKeyTransferHint: string;
  syncPendingSection: string;
  syncExecutableReviewTitle: string;
  syncExecutableReviewBody: string;
  syncApproveSelected: string;
  syncRejectSelected: string;
  syncSasTitle: string;
  syncSasBody: string;
  syncSasApprove: string;
  syncSasReject: string;
  syncConflictsTitle: string;
  syncConflictsBody: string;
  syncVaultSection: string;
  syncBackendLabel: string;
  syncFingerprintLabel: string;
  syncStorageLabel: string;
  syncObjectsLabel: string;
  syncDomainsSection: string;
  syncCoreDomainsLabel: string;
  syncOptionalDomainsLabel: string;
  syncManageOnDesktopFooter: string;
  syncLocalOnlyHint: string;

  // Dynamic Themes & Theme Library
  themesSectionTitle: string;
  themeBuiltinName: string;
  themeMoreButton: string;
  themeResetDefault: string;
  themeResetDone: string;
  themeLibraryTitle: string;
  themeSearchPlaceholder: string;
  themeImportJson: string;
  themeImportTitle: string;
  themeImportPastePlaceholder: string;
  themeImportFileBtn: string;
  themeImportSubmit: string;
  themeConflictTitle: string;
  themeConflictBody: string;
  themeConflictReplace: string;
  themeInstall: string;
  themeUpdate: string;
  themeUse: string;
  themeActiveBadge: string;
  themePreviewTitle: string;
  themeLightLabel: string;
  themeDarkLabel: string;
  themeRemoveTitle: string;
  themeRemoveBody: string;
  themeOfflineTitle: string;
  themeOfflineBody: string;
  themeSourceComputer: string;
  themeEmptyCatalog: string;

  // Reading font & App Icon Catalog
  readingFontSection: string;
  readingFontSystem: string;
  readingFontSerif: string;
  readingFontMono: string;
  readingFontFooter: string;
  appIconTitle: string;
  appIconClassicSection: string;
  appIconOrigamiSection: string;
  appIconCurrentBadge: string;
  appIconHarmonyNote: string;

  // Owner-editable Remote Access (D2)
  remoteAccessTitle: string;
  remoteEnabledTitle: string;
  remoteEnabledSub: string;
  remoteHostNameLabel: string;
  remoteAllowTerminal: string;
  remoteAllowTerminalSub: string;
  remoteDiscoverable: string;
  remoteDiscoverableSub: string;
  remotePreventSleep: string;
  remotePreventSleepSub: string;
  remoteOfficialRelay: string;
  remoteOwnRelay: string;
  remoteUsedByThisDevice: string;
  remoteDirectSection: string;
  remoteDirectToggle: string;
  remoteLanWebToggle: string;
  remoteDirectPortLabel: string;
  remoteDirectPortInvalid: string;
  remoteDirectAddressesLabel: string;
  remoteForwardsSection: string;
  remoteAllowForwards: string;
  remoteAllowLanForwards: string;
  remoteScanPorts: string;
  remoteDisconnectAll: string;
  remoteInboxSection: string;
  remoteInboxRequireConfirm: string;
  remoteDangerSection: string;
  remoteResetBtn: string;
  remoteGuardTitle: string;
  remoteGuardConfirmBtn: string;
  remoteGuardDisableRemote: string;
  remoteGuardDisableRelay: string;
  remoteGuardDisableOwnRelay: string;
  remoteGuardDisableDirect: string;
  remoteGuardChangePort: string;
  remoteGuardReset: string;
  remoteGuardRemoveThisDevice: string;

  // Computers & You Parity
  localNetworkLabel: string;
  liveBadge: string;
  openProjectLabel: string;
  filterProjectsPlaceholder: string;
  onThisComputerSection: string;
  defaultAgentLabel: string;
  askEachTimeLabel: string;
  defaultAgentFooter: string;
  sessionTitlesLabel: string;
  sessionTitlesSub: string;
  hostAddedTitle: string;
  hostAddedNamePlaceholder: string;
  hostAddedNotifySection: string;
  hostAddedDone: string;
  agentExpiredBanner: string;
  agentModePickerLabel: string;
  harnessCopyLog: string;
  harnessRetryInstall: string;
  memoryCloudSyncFooter: string;
  unmuteBtn: string;
  youNotificationsTitle: string;
  youNotificationsDeviceSection: string;
  youNotificationsComputersSection: string;
  accountSignOutDevice: string;
  accountSignOutDeviceConfirm: string;
  accountSwitchAccount: string;
  accountSwitchConfirmTitle: string;
  accountSwitchConfirmBody: string;
  terminalLockSection: string;
  terminalLockAlwaysOn: string;
  terminalLockFooter: string;
  helpFaqSection: string;
  helpDocsSection: string;
  helpSupportSection: string;
  reportProblemRow: string;
  reportScreenshotsSection: string;
  reportAddScreenshot: string;
  reportScreenshotLimit: string;
  reportReviewBtn: string;
  reportShareSummary: string;
  aboutThemeDiagLabel: string;
}

const EN: ProvidersThemesCopy = {
  loading: 'Loading…',
  retry: 'Retry',
  cancel: 'Cancel',
  save: 'Save',
  done: 'Done',
  add: 'Add',
  remove: 'Remove',
  deleteLabel: 'Delete',
  refresh: 'Refresh',
  copy: 'Copy',
  copied: 'Copied',
  search: 'Search',
  close: 'Close',
  offlineHint: 'This computer is offline. Reconnect to view or change these settings.',
  on: 'On',
  off: 'Off',
  active: 'Active',
  enabled: 'Enabled',
  disabled: 'Disabled',
  optional: 'Optional',
  defaultLabel: 'Default',

  providersTitle: 'Model Providers',
  providersEmptyTitle: 'No model providers yet',
  providersEmptyBody: 'Add an API provider on this computer, then choose it from any agent’s settings.',
  providersAdd: 'Add provider',
  providersDiscoveredTitle: 'Found in local config files',
  providersDiscoveredFooter: 'Detected on this computer. Import to manage keys and models here.',
  providersImport: 'Import',
  providersImporting: 'Importing…',
  providersImported: 'Imported provider',
  providersEnabledModels: '{n} enabled',
  providersKeySet: 'API key saved',
  providersKeyMissing: 'No API key',
  providersKeyNotUsed: 'Saved key not used',
  providersKeyUnconfirmed: 'The address changed, so the saved key is not used',
  providersKeyUnconfirmedBody: 'Use it only if the key belongs to the addresses below. Otherwise enter another key.',
  providersKeyUseSaved: 'Use saved key',
  providersTestConnection: 'Test connection',
  providersTesting: 'Testing…',
  providersTestOk: 'Connected ({ms} ms)',
  providersTestFailed: 'Connection failed',
  providersApiKeySection: 'API Key',
  providersApiKeyPlaceholder: 'Paste API key…',
  providersReplaceKey: 'Replace key',
  providersSetKey: 'Save key',
  providersClearKey: 'Clear key',
  providersEndpointsSection: 'Endpoints',
  providersAnthropicEndpoint: 'Anthropic Messages URL',
  providersChatEndpoint: 'OpenAI Chat Completions URL',
  providersResponsesEndpoint: 'OpenAI Responses URL',
  providersFollowPreset: 'Follow preset updates',
  providersFollowPresetSub: 'Automatically pick up updated default models and URLs from Yuyu Code presets.',
  providersBalanceSection: 'Account Balance',
  providersBalanceRefresh: 'Refresh balance',
  providersModelsSection: 'Models',
  providersSyncModels: 'Sync models',
  providersSyncDiffTitle: 'Model Catalog Diff',
  providersSyncApply: 'Apply changes',
  providersSyncNone: 'Models are already up to date.',
  providersSyncNew: 'New',
  providersSyncGone: 'No longer listed',
  providersSyncGoneHint: 'Pick the ones to remove.',
  providersSyncByHand: 'Added by hand',
  providersAddModel: 'Add model',
  providersModelIdPlaceholder: 'Model ID (e.g. gpt-5.2)',
  providersModelNamePlaceholder: 'Display name (optional)',
  providersContextTitle: 'Context window',
  providersSaveUnread: 'Nothing was saved, because the provider couldn’t be read from the computer: {error}',
  providersSaveFailed: 'Couldn’t save the change: {error}',
  providersSaveModelGone: 'Nothing was saved. {model} is no longer on this provider.',
  providersSaveModelExists: 'Nothing was added. {model} is already on this provider.',
  providersSaveProviderGone: 'Nothing was saved. {name} is no longer on this computer.',
  providersSaveAddressesChanged: 'The saved key is still not used, because the addresses changed on the computer. Check them first.',
  providersUsedInSection: 'Agents that use it',
  providersUsedInFooter: 'Turned on, its models join that agent’s model menu.',
  providersTurnOnAll: 'Turn on for all',
  providersTurnOffAll: 'Turn off for all',
  providersTurnOnFailed: 'Couldn’t turn it on for {agents}: {error}',
  providersTurnOffFailed: 'Couldn’t turn it off for {agents}: {error}',
  providersNeedsAddress: 'Needs an address for {protocol}',
  providersAgentsUnread: 'Couldn’t read which agents use it.',
  providersTryAgain: 'Try again',
  providersSelectAll: 'Select all',
  providersSelectNone: 'Select none',
  providersPicksFooter: 'Optional. You can change it any time on the provider’s page.',
  providersRemoveConfirmTitle: 'Remove model provider?',
  providersRemoveConfirmBody: 'Removes {name} and its saved API key from this computer.',
  providersWizardTitle: 'Add Model Provider',
  providersWizardStep1: 'Choose preset',
  providersWizardStep2: 'Endpoint & API key',
  providersWizardStep3: 'Agents and models',
  providersCategoryBuiltin: 'Official',
  providersCategoryAggregator: 'Gateways & Aggregators',
  providersCategoryLocal: 'Local & Self-Hosted',
  providersCategoryCustom: 'Custom',
  providersNext: 'Next',
  providersBack: 'Back',
  providersFinish: 'Create provider',
  providersNamePlaceholder: 'Provider name',
  providersOfficialGroup: 'Official',
  providersOfficialDisabledPill: 'Disabled',
  providersNoModelSourcesTitle: '{agent} has no model sources enabled',
  providersNoModelSourcesDesc: 'The official source is disabled and no usable model provider is turned on. Open Agent Settings to re-enable the official source or enable a model provider.',
  providersNoModelSourcesBadge: 'No sources',
  providersStatusNotRunning: 'Not running',
  providersStatusAuthError: 'Auth error',
  providersSwitchNextTurn: 'Next turn',
  providersSwitchHandoff: 'Handoff',

  sshTitle: 'SSH Servers',
  sshEnableTitle: 'Managed SSH Vault',
  sshEnableSub: 'Allow agents to request time-limited, audited SSH access to servers saved on this computer.',
  sshMismatchBannerTitle: 'Host key changed',
  sshMismatchBannerBody: '{n} server(s) reported a different SSH host key fingerprint. Review before trusting.',
  sshTierAll: 'All tiers',
  sshTierStandard: 'Standard',
  sshTierProduction: 'Production',
  sshServersSection: 'Servers',
  sshAddServer: 'Add server',
  sshEmptyServers: 'No managed SSH servers yet.',
  sshVerifiedBadge: 'Verified',
  sshUnverifiedBadge: 'Unverified',
  sshMismatchBadge: 'Mismatch',
  sshLeasedBadge: 'Leased',
  sshActiveLeasesSection: 'Active Access Leases',
  sshRevoke: 'Revoke',
  sshRevokeAll: 'Revoke all',
  sshActiveForwardsSection: 'Active SSH Port Forwards',
  sshDisconnectForward: 'Disconnect',
  sshCredentialsRow: 'Credentials',
  sshAuditRow: 'Audit Log',
  sshServerDetailTitle: 'SSH Server',
  sshProbeVerify: 'Probe & verify host key',
  sshProbing: 'Probing…',
  sshAliasLabel: 'Alias',
  sshHostLabel: 'Host',
  sshPortLabel: 'Port',
  sshUsernameLabel: 'Username',
  sshTierLabel: 'Tier',
  sshCredentialLabel: 'Credential',
  sshNoCredential: 'None',
  sshGroupLabel: 'Group',
  sshNoteLabel: 'Notes',
  sshHostKeySection: 'Pinned Host Key (SHA256)',
  sshHostKeyPinned: 'Verified fingerprint pinned on host',
  sshHostKeyUnpinned: 'Not verified yet. Probe to fetch and pin its SHA256 fingerprint.',
  sshDeleteServerConfirm: 'Delete SSH server "{name}" from this computer?',
  sshVerifySheetTitle: 'Verify Host Key',
  sshVerifyExpected: 'Expected (pinned)',
  sshVerifyReceived: 'Received from server',
  sshVerifyMismatchWarn: 'WARNING: The server’s host key changed. Confirm only if the server was intentionally rebuilt or rekeyed.',
  sshVerifyReplaceToggle: 'I understand — replace the pinned host key',
  sshVerifyTrustBtn: 'Trust fingerprint',
  sshVerifyMatched: 'Host key matches the pinned SHA256 fingerprint.',
  sshCredentialsTitle: 'SSH Credentials',
  sshAddCredential: 'Add credential',
  sshEditCredential: 'Edit credential',
  sshCredLabel: 'Label',
  sshCredAuthType: 'Auth type',
  sshCredPassword: 'Password',
  sshCredKey: 'Private key',
  sshCredAgent: 'SSH agent',
  sshCredSecretPlaceholder: 'Paste private key or password…',
  sshCredPassphrasePlaceholder: 'Key passphrase (optional)',
  sshCredRotateHint: 'Leave secret empty to keep the existing encrypted credential.',
  sshAuditTitle: 'SSH Audit Log',
  sshAuditSearchPlaceholder: 'Filter by server, command, or agent…',
  sshAuditExport: 'Copy JSONL',
  sshAuditExported: 'Copied audit log JSONL',
  sshAuditEmpty: 'No SSH audit records match this filter.',
  sshAuditFilterAll: 'All',

  syncTitle: 'Cloud Sync',
  syncStatusCardTitle: 'End-to-End Encrypted Sync',
  syncStatusSynced: 'Synced',
  syncStatusSyncing: 'Syncing…',
  syncStatusDisabled: 'Sync is off',
  syncStatusError: 'Sync error',
  syncStatusUninitialized: 'Sync key not set up',
  syncNowBtn: 'Sync now',
  syncKeyTransferCta: 'Request key transfer from another computer',
  syncKeyTransferHint: 'Transfers your encrypted sync key from another signed-in Yuyu Code computer after verifying a 6-digit code.',
  syncPendingSection: 'Waiting for local approval',
  syncExecutableReviewTitle: 'Executable config changes',
  syncExecutableReviewBody: 'Review command lines synced from other devices before this computer runs them.',
  syncApproveSelected: 'Approve selected',
  syncRejectSelected: 'Reject selected',
  syncSasTitle: 'Verify 6-digit sync code',
  syncSasBody: 'Confirm this code matches the code shown on {device} before approving key transfer.',
  syncSasApprove: 'Approve transfer',
  syncSasReject: 'Reject',
  syncConflictsTitle: 'Text conflicts',
  syncConflictsBody: '{n} item(s) changed on two computers at once. Review or resolve on desktop.',
  syncVaultSection: 'Encrypted Vault',
  syncBackendLabel: 'Storage backend',
  syncFingerprintLabel: 'Key fingerprint',
  syncStorageLabel: 'Vault storage',
  syncObjectsLabel: 'Synced objects',
  syncDomainsSection: 'Synced Domains',
  syncCoreDomainsLabel: 'Core domains',
  syncOptionalDomainsLabel: 'Optional domains',
  syncManageOnDesktopFooter: 'Sync domains, recovery keys, and backend switches are managed from Yuyu Code on this computer (Settings › Cloud sync).',
  syncLocalOnlyHint: 'This action requires confirmation directly on the desktop computer in Settings › Cloud sync.',

  themesSectionTitle: 'Theme',
  themeBuiltinName: 'Yuyu Code',
  themeMoreButton: 'More themes',
  themeResetDefault: 'Reset to default',
  themeResetDone: 'Reset to default Yuyu Code theme',
  themeLibraryTitle: 'Theme Library',
  themeSearchPlaceholder: 'Search themes…',
  themeImportJson: 'Import JSON',
  themeImportTitle: 'Import Theme JSON',
  themeImportPastePlaceholder: 'Paste Yuyu Code theme JSON…',
  themeImportFileBtn: 'Choose .json file',
  themeImportSubmit: 'Install theme',
  themeConflictTitle: 'Replace existing theme?',
  themeConflictBody: 'A theme named "{name}" is already installed on this computer. Replace it?',
  themeConflictReplace: 'Replace',
  themeInstall: 'Install',
  themeUpdate: 'Update',
  themeUse: 'Use',
  themeActiveBadge: 'Active',
  themePreviewTitle: 'Theme Preview',
  themeLightLabel: 'Light',
  themeDarkLabel: 'Dark',
  themeRemoveTitle: 'Remove theme?',
  themeRemoveBody: 'Remove "{name}" from this computer?',
  themeOfflineTitle: 'No connected computer',
  themeOfflineBody: 'Connect to one of your Yuyu Code computers to browse, install, or sync custom themes.',
  themeSourceComputer: 'Themes from {host}',
  themeEmptyCatalog: 'No matching themes found.',

  readingFontSection: 'Reading font',
  readingFontSystem: 'System',
  readingFontSerif: 'Serif',
  readingFontMono: 'Monospace',
  readingFontFooter: 'Used for assistant replies and long-form reading across sessions.',
  appIconTitle: 'App icon',
  appIconClassicSection: 'Classic',
  appIconOrigamiSection: 'Origami',
  appIconCurrentBadge: 'Current',
  appIconHarmonyNote: 'Preview the full Yuyu Code icon collection. Dynamic launcher icon switching on HarmonyOS uses your selected preference when supported by the system.',

  remoteAccessTitle: 'Remote Access',
  remoteEnabledTitle: 'Remote access',
  remoteEnabledSub: 'Allow paired phones and browsers to connect to this computer.',
  remoteHostNameLabel: 'Computer name',
  remoteAllowTerminal: 'Allow remote terminals',
  remoteAllowTerminalSub: 'Let paired devices open interactive shell terminals on this computer.',
  remoteDiscoverable: 'Discoverable on account',
  remoteDiscoverableSub: 'Let your other signed-in devices find this computer automatically.',
  remotePreventSleep: 'Prevent idle sleep',
  remotePreventSleepSub: 'Keep this computer awake while remote sessions are active.',
  remoteOfficialRelay: 'Official relay',
  remoteOwnRelay: 'Own relay',
  remoteUsedByThisDevice: 'Used by this device',
  remoteDirectSection: 'Direct Connections',
  remoteDirectToggle: 'Direct connections',
  remoteLanWebToggle: 'Local network web client',
  remoteDirectPortLabel: 'TCP port (1024–65535)',
  remoteDirectPortInvalid: 'Port must be between 1024 and 65535 (or 0 for automatic).',
  remoteDirectAddressesLabel: 'Advertised addresses',
  remoteForwardsSection: 'Port Tunnels',
  remoteAllowForwards: 'Allow port tunnels',
  remoteAllowLanForwards: 'Allow LAN targets',
  remoteScanPorts: 'Scan local ports',
  remoteDisconnectAll: 'Disconnect all',
  remoteInboxSection: 'File Inbox',
  remoteInboxRequireConfirm: 'Confirm before saving files',
  remoteDangerSection: 'Reset',
  remoteResetBtn: 'Reset remote access…',
  remoteGuardTitle: 'This change may disconnect this phone',
  remoteGuardConfirmBtn: 'Continue anyway',
  remoteGuardDisableRemote: 'Turning off remote access will immediately disconnect this phone. You will need physical access to the computer to turn it back on.',
  remoteGuardDisableRelay: 'This phone is currently connected through the official relay (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardDisableOwnRelay: 'This phone is currently connected through your own relay (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardDisableDirect: 'This phone is currently connected directly over the local network (or has no other enabled transport). Turning it off may disconnect you.',
  remoteGuardChangePort: 'You are currently connected over a direct port. Changing the TCP port will drop this connection while the host rebinds.',
  remoteGuardReset: 'Resetting remote access regenerates this computer’s identity key and unpairs every device, including this phone.',
  remoteGuardRemoveThisDevice: 'Removing this phone revokes its pairing immediately. You will need to pair again from the computer.',

  localNetworkLabel: 'Local network',
  liveBadge: 'Live',
  openProjectLabel: 'Open a project…',
  filterProjectsPlaceholder: 'Filter projects…',
  onThisComputerSection: 'On this computer',
  defaultAgentLabel: 'Default agent',
  askEachTimeLabel: 'Ask each time',
  defaultAgentFooter: 'Used when starting a new session on this computer unless you pick another agent.',
  sessionTitlesLabel: 'Generate session titles',
  sessionTitlesSub: 'Automatically summarize new sessions with a short title.',
  hostAddedTitle: 'Name this computer',
  hostAddedNamePlaceholder: 'e.g. Studio Mac',
  hostAddedNotifySection: 'Notifications from this computer',
  hostAddedDone: 'Finish setup',
  agentExpiredBanner: 'Sign-in expired. Re-authenticate on this computer or sign in again below.',
  agentModePickerLabel: 'New-session permission mode',
  harnessCopyLog: 'Copy log',
  harnessRetryInstall: 'Retry',
  memoryCloudSyncFooter: 'Memories are stored on this computer and automatically included when Cloud Sync is enabled.',
  unmuteBtn: 'Unmute',
  youNotificationsTitle: 'Notifications',
  youNotificationsDeviceSection: 'This device',
  youNotificationsComputersSection: 'By computer',
  accountSignOutDevice: 'Sign out',
  accountSignOutDeviceConfirm: 'Sign out "{name}" from your Yuyu Code account?',
  accountSwitchAccount: 'Switch account…',
  accountSwitchConfirmTitle: 'Switch account?',
  accountSwitchConfirmBody: 'Signing into a different account will sign out {email} on this phone. Paired computers stay saved until removed.',
  terminalLockSection: 'Terminal lock',
  terminalLockAlwaysOn: 'Always on',
  terminalLockFooter: 'Interactive remote terminals automatically lock after 5 minutes in the background for security.',
  helpFaqSection: 'Frequently asked questions',
  helpDocsSection: 'Documentation',
  helpSupportSection: 'Support',
  reportProblemRow: 'Report a problem',
  reportScreenshotsSection: 'Screenshots (up to 4)',
  reportAddScreenshot: 'Add screenshot',
  reportScreenshotLimit: '{n} / 4 attached',
  reportReviewBtn: 'Review report',
  reportShareSummary: 'Copy diagnostic summary',
  aboutThemeDiagLabel: 'Theme',
};

const ZH: ProvidersThemesCopy = {
  loading: '加载中…',
  retry: '重试',
  cancel: '取消',
  save: '保存',
  done: '完成',
  add: '添加',
  remove: '移除',
  deleteLabel: '删除',
  refresh: '刷新',
  copy: '复制',
  copied: '已复制',
  search: '搜索',
  close: '关闭',
  offlineHint: '此电脑当前离线，重新连接后即可查看或修改这些设置。',
  on: '开启',
  off: '关闭',
  active: '当前使用',
  enabled: '已启用',
  disabled: '已停用',
  optional: '可选',
  defaultLabel: '默认',

  providersTitle: '模型服务商',
  providersEmptyTitle: '尚未添加模型服务商',
  providersEmptyBody: '先在这台电脑上添加模型服务商，再前往各智能体设置中选择要使用的服务商。',
  providersAdd: '添加服务商',
  providersDiscoveredTitle: '在本地配置文件中发现',
  providersDiscoveredFooter: '已在这台电脑的本地配置中检测到，可一键导入统一管理密钥与模型。',
  providersImport: '导入',
  providersImporting: '导入中…',
  providersImported: '已导入模型服务商',
  providersEnabledModels: '已启用 {n} 个模型',
  providersKeySet: '已保存 API 密钥',
  providersKeyMissing: '未配置密钥',
  providersKeyNotUsed: '已保存的密钥未使用',
  providersKeyUnconfirmed: '地址变了，已保存的密钥暂不使用',
  providersKeyUnconfirmedBody: '确认这个密钥属于下面的地址再使用，否则请重新输入密钥。',
  providersKeyUseSaved: '使用已保存的密钥',
  providersTestConnection: '测试连接',
  providersTesting: '测试中…',
  providersTestOk: '连接正常（{ms} ms）',
  providersTestFailed: '连接失败',
  providersApiKeySection: 'API 密钥',
  providersApiKeyPlaceholder: '粘贴 API 密钥…',
  providersReplaceKey: '更换密钥',
  providersSetKey: '保存密钥',
  providersClearKey: '清除密钥',
  providersEndpointsSection: '接口端点',
  providersAnthropicEndpoint: 'Anthropic Messages 地址',
  providersChatEndpoint: 'OpenAI Chat Completions 地址',
  providersResponsesEndpoint: 'OpenAI Responses 地址',
  providersFollowPreset: '跟随预设更新',
  providersFollowPresetSub: '自动同步鱼鱼 Code 官方预设中的默认模型列表与端点更新。',
  providersBalanceSection: '账户余额',
  providersBalanceRefresh: '刷新余额',
  providersModelsSection: '模型列表',
  providersSyncModels: '同步模型',
  providersSyncDiffTitle: '模型目录差异',
  providersSyncApply: '应用变更',
  providersSyncNone: '模型列表已是最新。',
  providersSyncNew: '新增',
  providersSyncGone: '已不在列表中',
  providersSyncGoneHint: '选择要移除的模型。',
  providersSyncByHand: '手动添加',
  providersAddModel: '添加模型',
  providersModelIdPlaceholder: '模型 ID（如 gpt-5.2）',
  providersModelNamePlaceholder: '显示名称（可选）',
  providersContextTitle: '上下文窗口',
  providersSaveUnread: '没有保存：没能从电脑上读到这个服务商（{error}）',
  providersSaveFailed: '没能保存这次修改：{error}',
  providersSaveModelGone: '没有保存：这个服务商里已经没有 {model}。',
  providersSaveModelExists: '没有添加：这个服务商里已经有 {model}。',
  providersSaveProviderGone: '没有保存：这台电脑上已经没有「{name}」。',
  providersSaveAddressesChanged: '仍未使用已保存的密钥：电脑上的地址又变了，请先核对。',
  providersUsedInSection: '正在使用此服务商的智能体',
  providersUsedInFooter: '打开后，它的模型会加入该智能体的模型菜单。',
  providersTurnOnAll: '全部打开',
  providersTurnOffAll: '全部关闭',
  providersTurnOnFailed: '没能在 {agents} 里打开：{error}',
  providersTurnOffFailed: '没能在 {agents} 里关闭：{error}',
  providersNeedsAddress: '需要 {protocol} 格式的地址',
  providersAgentsUnread: '没能读到哪些智能体在用它。',
  providersTryAgain: '重试',
  providersSelectAll: '全选',
  providersSelectNone: '全不选',
  providersPicksFooter: '可以不选，之后随时能在它的页面上改。',
  providersRemoveConfirmTitle: '移除模型服务商？',
  providersRemoveConfirmBody: '将从此电脑移除「{name}」及其保存的 API 密钥。',
  providersWizardTitle: '添加模型服务商',
  providersWizardStep1: '选择预设',
  providersWizardStep2: '端点与密钥',
  providersWizardStep3: '智能体与模型',
  providersCategoryBuiltin: '官方直连',
  providersCategoryAggregator: '网关与聚合',
  providersCategoryLocal: '本地与自建',
  providersCategoryCustom: '自定义',
  providersNext: '下一步',
  providersBack: '上一步',
  providersFinish: '创建服务商',
  providersNamePlaceholder: '服务商名称',
  providersOfficialGroup: '官方',
  providersOfficialDisabledPill: '已停用',
  providersNoModelSourcesTitle: '{agent} 未启用任何模型来源',
  providersNoModelSourcesDesc: '已停用官方来源且尚未开启任何可用模型服务商。前往智能体设置重新启用官方来源，或打开至少一个模型服务商。',
  providersNoModelSourcesBadge: '无模型来源',
  providersStatusNotRunning: '未运行',
  providersStatusAuthError: '认证错误',
  providersSwitchNextTurn: '下轮生效',
  providersSwitchHandoff: '交接新会话',

  sshTitle: 'SSH 服务器',
  sshEnableTitle: '托管 SSH 保险库',
  sshEnableSub: '允许智能体按需申请限时、可审计的 SSH 权限来访问保存在此电脑上的服务器。',
  sshMismatchBannerTitle: '主机公钥指纹已变更',
  sshMismatchBannerBody: '有 {n} 台服务器返回的 SSH 主机公钥与已固定指纹不一致，请核对后再信任。',
  sshTierAll: '全部等级',
  sshTierStandard: '普通节点',
  sshTierProduction: '生产环境',
  sshServersSection: '服务器列表',
  sshAddServer: '添加服务器',
  sshEmptyServers: '尚未添加托管 SSH 服务器。',
  sshVerifiedBadge: '已验证',
  sshUnverifiedBadge: '未验证',
  sshMismatchBadge: '指纹异常',
  sshLeasedBadge: '已授权',
  sshActiveLeasesSection: '活跃访问租约',
  sshRevoke: '撤销',
  sshRevokeAll: '全部撤销',
  sshActiveForwardsSection: '活跃 SSH 端口转发',
  sshDisconnectForward: '断开',
  sshCredentialsRow: '凭据管理',
  sshAuditRow: '审计日志',
  sshServerDetailTitle: 'SSH 服务器',
  sshProbeVerify: '探测并验证主机指纹',
  sshProbing: '探测中…',
  sshAliasLabel: '别名',
  sshHostLabel: '主机地址',
  sshPortLabel: '端口',
  sshUsernameLabel: '用户名',
  sshTierLabel: '环境等级',
  sshCredentialLabel: '认证凭据',
  sshNoCredential: '无',
  sshGroupLabel: '分组',
  sshNoteLabel: '备注',
  sshHostKeySection: '已固定主机公钥（SHA256）',
  sshHostKeyPinned: '指纹已验证并固定在此电脑',
  sshHostKeyUnpinned: '尚未验证，点击探测以获取并固定 SHA256 指纹。',
  sshDeleteServerConfirm: '确定要从此电脑删除 SSH 服务器「{name}」吗？',
  sshVerifySheetTitle: '验证主机公钥指纹',
  sshVerifyExpected: '预期（已固定）',
  sshVerifyReceived: '服务器返回',
  sshVerifyMismatchWarn: '警告：服务器主机密钥已发生变化！仅在确认服务器重装或主动轮换密钥时才允许替换。',
  sshVerifyReplaceToggle: '我已核实并确认替换已固定的主机密钥',
  sshVerifyTrustBtn: '信任指纹',
  sshVerifyMatched: '服务器公钥与已固定的 SHA256 指纹完全一致。',
  sshCredentialsTitle: 'SSH 凭据',
  sshAddCredential: '添加凭据',
  sshEditCredential: '编辑凭据',
  sshCredLabel: '凭据名称',
  sshCredAuthType: '认证方式',
  sshCredPassword: '密码',
  sshCredKey: '私钥',
  sshCredAgent: 'SSH Agent',
  sshCredSecretPlaceholder: '粘贴私钥内容或密码…',
  sshCredPassphrasePlaceholder: '私钥口令（可选）',
  sshCredRotateHint: '留空则保留现有加密凭据不变。',
  sshAuditTitle: 'SSH 审计日志',
  sshAuditSearchPlaceholder: '按服务器、命令或智能体筛选…',
  sshAuditExport: '复制 JSONL',
  sshAuditExported: '已复制审计日志 JSONL',
  sshAuditEmpty: '没有符合筛选条件的 SSH 审计记录。',
  sshAuditFilterAll: '全部',

  syncTitle: '云同步',
  syncStatusCardTitle: '端到端加密同步',
  syncStatusSynced: '已同步',
  syncStatusSyncing: '同步中…',
  syncStatusDisabled: '云同步已关闭',
  syncStatusError: '同步异常',
  syncStatusUninitialized: '尚未初始化同步密钥',
  syncNowBtn: '立即同步',
  syncKeyTransferCta: '从另一台电脑请求密钥交接',
  syncKeyTransferHint: '核对 6 位安全码后，从另一台已登录的鱼鱼 Code 电脑加密传输同步密钥。',
  syncPendingSection: '等待本地审批',
  syncExecutableReviewTitle: '可执行配置变更',
  syncExecutableReviewBody: '请先审查来自其他设备的命令行配置，确认安全后再允许此电脑生效。',
  syncApproveSelected: '批准所选',
  syncRejectSelected: '拒绝所选',
  syncSasTitle: '核对 6 位同步安全码',
  syncSasBody: '请确认下方安全码与「{device}」上显示的完全一致后再批准密钥交接。',
  syncSasApprove: '批准交接',
  syncSasReject: '拒绝',
  syncConflictsTitle: '文本冲突',
  syncConflictsBody: '有 {n} 项配置在多台电脑上同时修改，请在桌面端查看并解决冲突。',
  syncVaultSection: '加密保险库',
  syncBackendLabel: '存储后端',
  syncFingerprintLabel: '密钥指纹',
  syncStorageLabel: '保险库用量',
  syncObjectsLabel: '已同步对象',
  syncDomainsSection: '同步域',
  syncCoreDomainsLabel: '核心同步域',
  syncOptionalDomainsLabel: '可选同步域',
  syncManageOnDesktopFooter: '同步域开关、恢复密钥与存储后端切换请在桌面端「设置 › 云同步」中管理。',
  syncLocalOnlyHint: '此操作需在桌面端「设置 › 云同步」中本地确认。',

  themesSectionTitle: '主题',
  themeBuiltinName: '鱼鱼 Code',
  themeMoreButton: '更多主题',
  themeResetDefault: '恢复默认主题',
  themeResetDone: '已恢复鱼鱼 Code 默认主题',
  themeLibraryTitle: '主题库',
  themeSearchPlaceholder: '搜索主题…',
  themeImportJson: '导入 JSON',
  themeImportTitle: '导入主题 JSON',
  themeImportPastePlaceholder: '粘贴鱼鱼 Code 主题 JSON…',
  themeImportFileBtn: '选择 .json 文件',
  themeImportSubmit: '安装主题',
  themeConflictTitle: '替换已有主题？',
  themeConflictBody: '这台电脑上已安装同名主题「{name}」，是否替换？',
  themeConflictReplace: '替换',
  themeInstall: '安装',
  themeUpdate: '更新',
  themeUse: '使用',
  themeActiveBadge: '使用中',
  themePreviewTitle: '主题预览',
  themeLightLabel: '浅色',
  themeDarkLabel: '深色',
  themeRemoveTitle: '移除主题？',
  themeRemoveBody: '确定要从此电脑移除「{name}」吗？',
  themeOfflineTitle: '暂无已连接的电脑',
  themeOfflineBody: '连接到任一台鱼鱼 Code 电脑即可浏览、安装和同步自定义主题。',
  themeSourceComputer: '来自 {host} 的主题',
  themeEmptyCatalog: '未找到匹配的主题。',

  readingFontSection: '阅读字体',
  readingFontSystem: '系统默认',
  readingFontSerif: '衬线体',
  readingFontMono: '等宽字体',
  readingFontFooter: '应用于助手回复与会话长文阅读。',
  appIconTitle: '应用图标',
  appIconClassicSection: '经典',
  appIconOrigamiSection: '折纸',
  appIconCurrentBadge: '当前',
  appIconHarmonyNote: '浏览完整鱼鱼 Code 图标合集；在系统支持动态桌面图标切换时将应用您的选择。',

  remoteAccessTitle: '远程访问',
  remoteEnabledTitle: '远程访问',
  remoteEnabledSub: '允许已配对的手机与浏览器连接此电脑。',
  remoteHostNameLabel: '电脑名称',
  remoteAllowTerminal: '允许远程终端',
  remoteAllowTerminalSub: '允许已配对设备在此电脑打开交互式终端。',
  remoteDiscoverable: '同账号自动发现',
  remoteDiscoverableSub: '允许登录同一账号的其他设备自动发现此电脑。',
  remotePreventSleep: '防止闲置休眠',
  remotePreventSleepSub: '远程会话活跃时保持此电脑唤醒。',
  remoteOfficialRelay: '官方中继',
  remoteOwnRelay: '自建中继',
  remoteUsedByThisDevice: '当前设备正在使用',
  remoteDirectSection: '直连设置',
  remoteDirectToggle: '局域网直连',
  remoteLanWebToggle: '局域网网页端',
  remoteDirectPortLabel: 'TCP 端口（1024–65535）',
  remoteDirectPortInvalid: '端口必须在 1024–65535 之间（填 0 表示自动分配）。',
  remoteDirectAddressesLabel: '广播地址',
  remoteForwardsSection: '端口转发',
  remoteAllowForwards: '允许端口转发',
  remoteAllowLanForwards: '允许转发局域网目标',
  remoteScanPorts: '扫描本机端口',
  remoteDisconnectAll: '全部断开',
  remoteInboxSection: '文件收件箱',
  remoteInboxRequireConfirm: '保存文件前需要确认',
  remoteDangerSection: '重置',
  remoteResetBtn: '重置远程访问…',
  remoteGuardTitle: '此更改可能导致当前手机断开连接',
  remoteGuardConfirmBtn: '仍然继续',
  remoteGuardDisableRemote: '关闭远程访问后，当前手机会立即断开，且只能在电脑本机重新开启。',
  remoteGuardDisableRelay: '当前手机正通过官方中继连接（或无其他可用通道），关闭后可能会断连。',
  remoteGuardDisableOwnRelay: '当前手机正通过自建中继连接（或无其他可用通道），关闭后可能会断连。',
  remoteGuardDisableDirect: '当前手机正通过局域网直连（或无其他可用通道），关闭后可能会断连。',
  remoteGuardChangePort: '当前手机正在使用直连端口，修改 TCP 端口后主机重新绑定会导致本次连接中断。',
  remoteGuardReset: '重置远程访问会重新生成电脑身份密钥并解除全部设备配对（包含本机）。',
  remoteGuardRemoveThisDevice: '移除当前手机会立即撤销配对授权，之后需在电脑端重新配对。',

  localNetworkLabel: '局域网',
  liveBadge: '实时',
  openProjectLabel: '打开项目…',
  filterProjectsPlaceholder: '筛选项目…',
  onThisComputerSection: '在这台电脑上',
  defaultAgentLabel: '默认智能体',
  askEachTimeLabel: '每次询问',
  defaultAgentFooter: '在这台电脑新建会话时默认选中的智能体，也可随时在会话中切换。',
  sessionTitlesLabel: '自动生成会话标题',
  sessionTitlesSub: '根据首轮对话自动提炼简短会话标题。',
  hostAddedTitle: '为这台电脑命名',
  hostAddedNamePlaceholder: '例如：Studio Mac',
  hostAddedNotifySection: '来自这台电脑的通知',
  hostAddedDone: '完成设置',
  agentExpiredBanner: '登录状态已过期，请在电脑端或下方重新认证。',
  agentModePickerLabel: '新会话默认权限模式',
  harnessCopyLog: '复制日志',
  harnessRetryInstall: '重试',
  memoryCloudSyncFooter: '记忆保存在这台电脑本地，开启云同步后会自动加密同步。',
  unmuteBtn: '取消静音',
  youNotificationsTitle: '通知',
  youNotificationsDeviceSection: '此设备',
  youNotificationsComputersSection: '按电脑管理',
  accountSignOutDevice: '退出登录',
  accountSignOutDeviceConfirm: '确定要让「{name}」退出您的鱼鱼 Code 账号吗？',
  accountSwitchAccount: '切换账号…',
  accountSwitchConfirmTitle: '切换账号？',
  accountSwitchConfirmBody: '切换为其他账号会先在当前手机退出 {email}；已配对的电脑不会被自动移除。',
  terminalLockSection: '终端锁',
  terminalLockAlwaysOn: '始终开启',
  terminalLockFooter: '为保障安全，交互式远程终端在切入后台 5 分钟后会自动锁定。',
  helpFaqSection: '常见问题',
  helpDocsSection: '使用文档',
  helpSupportSection: '支持与反馈',
  reportProblemRow: '报告问题',
  reportScreenshotsSection: '截图附件（最多 4 张）',
  reportAddScreenshot: '添加截图',
  reportScreenshotLimit: '已添加 {n} / 4 张',
  reportReviewBtn: '检查报告内容',
  reportShareSummary: '复制诊断摘要',
  aboutThemeDiagLabel: '主题',
};

export function providersThemesStrings(lang: AppLanguage): ProvidersThemesCopy {
  return lang === 'zh-CN' ? ZH : EN;
}

export function syncDomainLabel(key: string, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  switch (key) {
    case 'settings': return zh ? '通用设置' : 'Settings';
    case 'agents': return zh ? '智能体配置' : 'Agents';
    case 'providers': return zh ? '模型服务商' : 'Model Providers';
    case 'mcp': return zh ? 'MCP 服务器' : 'MCP Servers';
    case 'workflows': return zh ? '工作流' : 'Workflows';
    case 'skills': return zh ? '技能' : 'Skills';
    case 'roles': return zh ? '角色' : 'Roles';
    case 'themes': return zh ? '主题' : 'Themes';
    case 'bots': return zh ? 'Bot 与团队' : 'Bots';
    case 'memory': return zh ? '记忆' : 'Memories';
    case 'sshVault': return zh ? 'SSH 保险库' : 'SSH Vault';
    case 'secrets': return zh ? '密钥与凭据' : 'Secrets';
    case 'sessions': return zh ? '会话历史' : 'Sessions';
    default: return key;
  }
}

export interface HelpFaqItem {
  id: string;
  questionEn: string;
  answerEn: string;
  questionZh: string;
  answerZh: string;
}

export const HELP_FAQ_ITEMS: HelpFaqItem[] = [
  {
    id: 'offline',
    questionEn: 'Why does my computer show as offline?',
    answerEn: 'Yuyu Code desktop must be running on your computer with Remote Access turned on. If you are away from home, make sure the official relay or your own relay is enabled on that computer.',
    questionZh: '为什么我的电脑显示离线？',
    answerZh: '请确保电脑上的鱼鱼 Code 桌面端正在运行且已开启远程访问。如果您不在同一局域网内，还需要在该电脑开启官方中继或自建中继。',
  },
  {
    id: 'encryption',
    questionEn: 'Is my code or prompt history stored on Yuyu Code servers?',
    answerEn: 'No. Connections between your phone and computer are end-to-end encrypted with Noise keys generated on your devices. Even when using the official relay, traffic is opaque ciphertext.',
    questionZh: '我的代码或对话历史会保存在鱼鱼 Code 服务器上吗？',
    answerZh: '不会。手机与电脑之间的通信由设备本地生成的 Noise 密钥端到端加密，即使经过官方中继也只是密文转发。',
  },
  {
    id: 'providers',
    questionEn: 'How do Model Providers work with agents?',
    answerEn: 'Model Providers store your API endpoints, keys, and model catalogs in one place. Each agent then selects one or more providers inside its own detail page.',
    questionZh: '模型服务商与智能体之间是什么关系？',
    answerZh: '模型服务商只统一管理端点、密钥与模型列表；每个智能体会在各自的详情设置中主动选择 1 个或多个模型服务商。',
  },
  {
    id: 'ssh',
    questionEn: 'How does Managed SSH keep production servers safe?',
    answerEn: 'Servers store pinned SHA256 host keys, agents must request time-limited leases, production commands require explicit approval, and every action is recorded in the SSH audit log.',
    questionZh: '托管 SSH 如何保护生产服务器安全？',
    answerZh: '系统会固定校验每台服务器的 SHA256 主机公钥，智能体必须申请限时租约并经审批才能执行生产命令，所有操作均记入审计日志。',
  },
  {
    id: 'themes',
    questionEn: 'How do custom themes sync to this phone?',
    answerEn: 'Themes installed on any connected Yuyu Code computer appear in Appearance › Theme. Pick one to apply its light and dark tokens live on this device, or reset to Yuyu Code’s default palette anytime.',
    questionZh: '自定义主题如何同步到这部手机？',
    answerZh: '在任一台已连接的鱼鱼 Code 电脑上安装的主题都会出现在「外观 › 主题」中；点击即可在手机端实时应用浅色与深色配色，也可随时恢复默认主题。',
  },
];

export interface AppIconOption {
  id: string;
  nameEn: string;
  nameZh: string;
  group: 'classic' | 'origami';
  bgHex: string;
  accentHex: string;
  markHex: string;
}

/** 15-icon catalog aligned with mobile hi-fi & iOS PR #222 (Classic 6 + Origami 9). */
export const APP_ICON_CATALOG: AppIconOption[] = [
  // Classic (6)
  { id: 'classic-light', nameEn: 'Yuyu Code Light', nameZh: '经典浅色', group: 'classic', bgHex: '#F9F9F8', accentHex: '#2563EB', markHex: '#18181A' },
  { id: 'classic-dark', nameEn: 'Yuyu Code Dark', nameZh: '经典深色', group: 'classic', bgHex: '#141416', accentHex: '#4D8DFF', markHex: '#F4F4F5' },
  { id: 'classic-cobalt', nameEn: 'Cobalt', nameZh: '钴蓝', group: 'classic', bgHex: '#2563EB', accentHex: '#93C5FD', markHex: '#FFFFFF' },
  { id: 'classic-slate', nameEn: 'Slate', nameZh: '石墨灰', group: 'classic', bgHex: '#334155', accentHex: '#38BDF8', markHex: '#F8FAFC' },
  { id: 'classic-ember', nameEn: 'Ember', nameZh: '余烬橙', group: 'classic', bgHex: '#D95D39', accentHex: '#FDE68A', markHex: '#FFFFFF' },
  { id: 'classic-forest', nameEn: 'Forest', nameZh: '松林绿', group: 'classic', bgHex: '#166534', accentHex: '#86EFAC', markHex: '#FFFFFF' },
  // Origami (9)
  { id: 'origami-fox', nameEn: 'Origami Fish', nameZh: '折纸白鱼', group: 'origami', bgHex: '#FFF7ED', accentHex: '#EA580C', markHex: '#9A3412' },
  { id: 'origami-midnight', nameEn: 'Midnight Fold', nameZh: '午夜折纸', group: 'origami', bgHex: '#0F172A', accentHex: '#60A5FA', markHex: '#E2E8F0' },
  { id: 'origami-sakura', nameEn: 'Sakura', nameZh: '樱粉', group: 'origami', bgHex: '#FDF2F8', accentHex: '#EC4899', markHex: '#9D174D' },
  { id: 'origami-mint', nameEn: 'Mint', nameZh: '薄荷青', group: 'origami', bgHex: '#ECFDF5', accentHex: '#10B981', markHex: '#065F46' },
  { id: 'origami-indigo', nameEn: 'Indigo', nameZh: '靛蓝', group: 'origami', bgHex: '#312E81', accentHex: '#A5B4FC', markHex: '#EEF2FF' },
  { id: 'origami-amber', nameEn: 'Amber', nameZh: '琥珀金', group: 'origami', bgHex: '#FEF3C7', accentHex: '#D97706', markHex: '#78350F' },
  { id: 'origami-crimson', nameEn: 'Crimson', nameZh: '绯红', group: 'origami', bgHex: '#881337', accentHex: '#FDA4AF', markHex: '#FFF1F2' },
  { id: 'origami-paper', nameEn: 'Paper', nameZh: '宣纸白', group: 'origami', bgHex: '#F5F5F4', accentHex: '#57534E', markHex: '#1C1917' },
  { id: 'origami-obsidian', nameEn: 'Obsidian', nameZh: '黑曜石', group: 'origami', bgHex: '#09090B', accentHex: '#3C85E9', markHex: '#FFFFFF' },
];
