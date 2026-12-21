// Bilingual copy table for the Marketplace spaces, item pages, installation sheets,
// installed management views, Your Page, publishing, and publisher profiles.
// English and Simplified Chinese keys stay strictly symmetric.

import type {
  DiscoverSectionId,
  MarketplaceCategory,
  MarketplaceItemKind,
  MarketplaceSpace,
  MarketThemePart,
} from '@yuyu/kit';
import type { AppLanguage } from './Strings';

export interface MarketplaceStrings {
  pageTitle: string;
  spaceDiscover: string;
  spaceInstalled: string;
  spacePublished: string;
  searchDiscoverPlaceholder: string;
  searchWorkflowsPlaceholder: string;
  searchInstalledPlaceholder: string;
  searchPublishedPlaceholder: string;
  catAll: string;
  catPlugins: string;
  catSkills: string;
  catMcp: string;
  catWorkflows: string;
  catThemes: string;
  chooseHostTitle: string;
  hostOnline: string;
  hostOffline: string;
  publicReadOnlyBanner: string;
  discoverSignInRequired: string;
  discoverLoadFailed: string;
  discoverEmpty: string;
  discoverNoMatches: string;
  discoverRetry: string;
  loadMore: string;
  seeAll: string;
  // Use-based Discover sections
  secFeaturedTitle: string;
  secFeaturedSub: string;
  secDevelopmentTitle: string;
  secDevelopmentSub: string;
  secDesignTitle: string;
  secDesignSub: string;
  secDocumentsTitle: string;
  secDocumentsSub: string;
  secBotsTitle: string;
  secBotsSub: string;
  secFromKettuTitle: string;
  secFromKettuSub: string;
  secCommunityTitle: string;
  secCommunitySub: string;
  secMoreTitle: string;
  secMoreSub: string;
  workflowsExplainerTitle: string;
  workflowsExplainerBody: string;
  searchFooterPrompt: string;
  searchFooterAddManually: string;
  searchResultCountOne: string;
  searchResultCountMany: string;
  // Actions & states
  actionInstall: string;
  actionInstallAndApprove: string;
  actionAddWithoutApproving: string;
  actionConnect: string;
  actionSetup: string;
  actionInstalled: string;
  actionInstalling: string;
  actionManage: string;
  actionOpen: string;
  actionDone: string;
  actionCancel: string;
  actionSave: string;
  actionConfirm: string;
  actionCopy: string;
  actionCopied: string;
  // Trust labels
  trustOfficial: string;
  trustVerified: string;
  trustCommunity: string;
  // Item page
  itemInstallsOn: string;
  itemChangeHost: string;
  itemFactKind: string;
  itemFactPublisher: string;
  itemFactSource: string;
  itemFactVersion: string;
  itemFactUpdated: string;
  itemFactLicense: string;
  itemFactSteps: string;
  itemFactRuns: string;
  itemFactSetup: string;
  itemBeforeYouInstall: string;
  itemWhatItAdds: string;
  itemCommandsAndRoles: string;
  itemCommandsSub: string;
  itemRolesSub: string;
  itemHowItRuns: string;
  itemSkillInstructions: string;
  itemSkillFiles: string;
  itemAbout: string;
  itemPublisherCard: string;
  itemWebsite: string;
  itemSourceCode: string;
  itemCopyLink: string;
  itemReportProblem: string;
  itemReportTitle: string;
  itemReportPlaceholder: string;
  itemReportSubmit: string;
  itemReportSent: string;
  itemUnavailableTitle: string;
  itemTakenDownBody: string;
  itemGoneBody: string;
  itemOpenInstalledPage: string;
  itemToastSkillInstalled: string;
  itemToastWorkflowInstalled: string;
  itemToastPluginInstalled: string;
  itemToastMcpInstalled: string;
  itemViewPublisher: string;
  itemSourceOfficial: string;
  itemSourceCommunity: string;
  itemSourceRegistry: string;
  itemSetupSignIn: string;
  itemSetupKeys: string;
  itemSetupNone: string;
  itemWorkflowWaits: string;
  itemWorkflowStepByYou: string;
  itemWorkflowStepFreshAgent: string;
  itemWorkflowStepAgent: string;
  // Install sheet
  installSheetTitlePrefix: string;
  installSheetSignInTitle: string;
  installSheetInstalledHeader: string;
  installSheetWhoCanUse: string;
  installSheetAllAgents: string;
  installSheetAllAgentsSub: string;
  installSheetOnlySomeAgents: string;
  installSheetOnlySomeAgentsSub: string;
  installSheetInstallOn: string;
  installSheetKeysTitle: string;
  installSheetKeysFooter: string;
  installSheetRequiredHint: string;
  installSheetContinueOnHost: string;
  installSheetBrowserHint: string;
  installSheetDeviceTitle: string;
  installSheetDeviceBody: string;
  installSheetCopyCode: string;
  installSheetOpenVerification: string;
  installSheetWaitingTitle: string;
  installSheetWaitingBody: string;
  installSheetWaitingManualBody: string;
  installSheetOpenAgain: string;
  installSheetCopySignInLink: string;
  installSheetCopiedSignInLink: string;
  installSheetCodeExpiresInOne: string;
  installSheetCodeExpiresInMany: string;
  installSheetCodeExpired: string;
  installSheetTryItLabel: string;
  installSheetReopenedToast: string;
  installSheetFallbackCopiedToast: string;
  installSheetCancelInstall: string;
  installSheetReadyTitle: string;
  installSheetReadyBody: string;
  installSheetTryInSession: string;
  installSheetPluginReviewTitle: string;
  installSheetPluginPermissions: string;
  installSheetPluginNoScript: string;
  installSheetPluginBlocked: string;
  installSheetPluginReplaces: string;
  installSheetPluginInstallCta: string;
  installSheetBundleTitle: string;
  installSheetBundleRuns: string;
  installSheetBundleInstallCta: string;
  installSheetNoAgents: string;
  // Installed space (including PR 1 compatibility & PR 2 expansion)
  installedEmpty: string;
  installedEmptyTitle: string;
  installedEmptyCategory: string;
  installedEmptyBrowseCta: string;
  installedEmptyImportCta: string;
  installedNeedsAttentionTitle: string;
  installedUpdatesTitle: string;
  installedUpdatesCountOne: string;
  installedUpdatesCountMany: string;
  installedUpdateAll: string;
  installedMoreInAgentsTitle: string;
  installedMoreOnHostTitle: string;
  installedMoreInAgentsSub: string;
  installedMoreInAgentsReview: string;
  installedNoMatches: string;
  installedBuiltInTitle: string;
  installedBuiltInSub: string;
  installedBuiltInBadge: string;
  installedExternalBadge: string;
  installedStatusReady: string;
  installedStatusRunning: string;
  installedStatusNeedsSetup: string;
  installedStatusNeedsSignIn: string;
  installedStatusNeedsReview: string;
  installedStatusUpdateAvailable: string;
  installedStatusError: string;
  installedStatusOff: string;
  installedStatusExternal: string;
  installedToolsSuffix: string;
  installedStepsSuffix: string;
  installedManageHint: string;
  installedAddMcp: string;
  installedAddGitHub: string;
  installedAddFolder: string;
  installedAddImport: string;
  // Installed item pages (PR 2)
  installedAlsoInTerminal: string;
  installedAlsoInTerminalSub: string;
  installedAlsoInTerminalActive: string;
  installedAlsoInTerminalSetup: string;
  installedManageTerminals: string;
  installedTerminalUnsupportedHost: string;
  installedAccountSection: string;
  installedSignedIn: string;
  installedReconnect: string;
  installedSignOut: string;
  installedDetailsSection: string;
  installedTurnedOn: string;
  installedViewInDiscover: string;
  installedUninstall: string;
  installedUninstallConfirmTitle: string;
  installedUninstallConfirmBody: string;
  pluginMemoryBackendRow: string;
  pluginMemoryBackendNote: string;
  pluginWhereItShowsUpSection: string;
  pluginWhereMemoryProvider: string;
  pluginWhereMemoryProviderNote: string;
  pluginWhereOpenMemory: string;
  pluginUninstallMemoryGuard: string;
  memoryLayerGlobal: string;
  memoryLayerProject: string;
  memoryLayerBot: string;
  installedShowMoreTools: string;
  installedShowLessTools: string;
  installedLastUsed: string;
  installedMoreActions: string;
  // Your Page & Publishing (PR 1 compatibility & PR 3)
  youPageTitle: string;
  youNeedsYouTitle: string;
  youYourListingsTitle: string;
  youPublishAction: string;
  youEditProfile: string;
  youViewPublicPage: string;
  youFixInSession: string;
  youReviewAndPublish: string;
  youDiscardDraft: string;
  youSignInAction: string;
  youSignedOutTitle: string;
  youSignedOutHostBody: string;
  youCheckSignInStatus: string;
  publishedSignInTitle: string;
  publishedSignInBody: string;
  publishedBenefitPublic: string;
  publishedBenefitPrivate: string;
  publishedBenefitReview: string;
  publishedLoadFailed: string;
  publishedEmpty: string;
  publishedEmptyHint: string;
  publishedNoMatches: string;
  publishedCountLabel: string;
  publishedTotalInstalls: string;
  publishedWeekInstalls: string;
  publishedDraftBadge: string;
  publishedPrivateNote: string;
  publisherPageTitle: string;
  publisherSincePrefix: string;
  publisherEmpty: string;
  // Installed add/import/built-in & item pages
  addGitHubTitle: string;
  addGitHubUrlPlaceholder: string;
  addGitHubKindLabel: string;
  addGitHubSubmit: string;
  addGitHubAddedToast: string;
  addFolderTitle: string;
  addFolderPickCta: string;
  addFolderPathPlaceholder: string;
  addFolderChooseButton: string;
  addFolderInstallCta: string;
  importAllTitle: string;
  importAllSubtitle: string;
  importAllMcpGroup: string;
  importAllSkillsGroup: string;
  importAllEmpty: string;
  importAllSubmit: string;
  importAllDoneToast: string;
  builtInSheetTitle: string;
  builtInMcpSection: string;
  builtInMcpRowSub: string;
  builtInSkillsSection: string;
  builtInSkillsEmpty: string;
  builtInDisabledByGroup: string;
  harnessPluginsSection: string;
  harnessPluginsHint: string;
  installedActionFix: string;
  installedActionSignIn: string;
  installedActionReview: string;
  installedActionConfigure: string;
  installedActionUpdate: string;
  installedUpdatingAll: string;
  installedUpdatedToast: string;
  pluginApproveUpdate: string;
  pluginDeclineUpdate: string;
  pluginRollBack: string;
  pluginReload: string;
  pluginCheckUpdates: string;
  pluginSettingsSection: string;
  pluginPermissionsSection: string;
  pluginHeldUpdateTitle: string;
  pluginVersionLabel: string;
  skillReload: string;
  skillTerminalSection: string;
  skillTerminalEmpty: string;
  skillTerminalSyncedCount: string;
  skillTerminalConflicts: string;
  skillExpandMd: string;
  skillCollapseMd: string;
  mcpOpenAdvancedCalls: string;
  mcpOpenAdvancedLogs: string;
  mcpOpenAdvancedSettings: string;
  mcpCheckConnection: string;
  mcpEditKeys: string;
  mcpToolsSection: string;
  mcpToolsEmpty: string;
  mcpToolsChangedBanner: string;
  mcpBackToSummary: string;
  workflowEnabledLabel: string;
  workflowEnabledSub: string;
  // Your Page, Listing Manage, Publish Sheet & Profile Edit
  youEditHandleTitle: string;
  youEditHandlePlaceholder: string;
  youEditHandleHint: string;
  youHandleSavedToast: string;
  youDraftLabel: string;
  youRefusedLabel: string;
  youTakenDownLabel: string;
  manageTitle: string;
  manage30DayInstalls: string;
  manageVisibilitySection: string;
  manageVisPublic: string;
  manageVisPublicSub: string;
  manageVisPrivate: string;
  manageVisPrivateSub: string;
  manageVisUnlisted: string;
  manageVisUnlistedSub: string;
  manageEditDetails: string;
  manageUnlistAction: string;
  manageFieldName: string;
  manageFieldDesc: string;
  manageFieldAbout: string;
  manageSavedToast: string;
  manageVersionsSection: string;
  manageViewFiles: string;
  manageWithdrawVersion: string;
  manageWithdrawnToast: string;
  manageFilesSheetTitle: string;
  manageFilesEmpty: string;
  managePublishNewVersion: string;
  manageDeleteListing: string;
  manageDeleteConfirmTitle: string;
  manageDeleteConfirmBody: string;
  manageDeletedToast: string;
  publishStepChoose: string;
  publishStepCheck: string;
  publishStepDone: string;
  publishChoosePrompt: string;
  publishBrowseFolder: string;
  publishCheckCta: string;
  publishChecking: string;
  publishProblemsTitle: string;
  publishConvertCta: string;
  publishConvertDone: string;
  publishNotesLabel: string;
  publishNotesPlaceholder: string;
  publishVisibilityLabel: string;
  publishEveryone: string;
  publishEveryoneSub: string;
  publishOnlyYou: string;
  publishOnlyYouSub: string;
  publishUnlisted: string;
  publishUnlistedSub: string;
  publishHandleLabel: string;
  publishSubmitCta: string;
  publishPublishing: string;
  publishDoneTitle: string;
  publishDoneBodyPublic: string;
  publishDoneBodyPrivate: string;
  publishDoneBodyUnlisted: string;
  publishBack: string;
  publisherListingsCount: string;
  // Legacy / detail labels kept for compatibility
  detailAuthor: string;
  detailCategory: string;
  detailVersion: string;
  detailTrust: string;
  detailInstalls: string;
  detailLicense: string;
  detailSource: string;
  detailStatus: string;
  detailDescription: string;
  detailIncludes: string;
  detailWorkflowSteps: string;
  detailWaitingStep: string;
  detailAllowedTools: string;
  detailRuns: string;
  detailReviewReason: string;
  detailInstallGuideTitle: string;
  detailInstallGuideDiscover: string;
  detailInstallGuideInstalled: string;
  detailInstallGuideBuiltIn: string;
  detailInstallGuidePublished: string;
  detailSwitchToInstalled: string;
  detailClose: string;
  noHostPaired: string;
  // Themes Marketplace & Installed Themes
  themeActionUse: string;
  themeActionActive: string;
  themeActionUpdate: string;
  themeActionRemove: string;
  themeActionReinstall: string;
  themeActionUseKettu: string;
  themeLightOnly: string;
  themeDarkOnly: string;
  themeLightAndDark: string;
  themePartColors: string;
  themePartFonts: string;
  themePartRadius: string;
  themePartTypography: string;
  themePartDensity: string;
  themePartComponents: string;
  themePartBackground: string;
  themePartIcons: string;
  themePartSounds: string;
  themePartCode: string;
  themePartCss: string;
  themeCustomCssNote: string;
  themeContrastWarningOne: string;
  themeContrastWarningMany: string;
  themeContrastDetailNote: string;
  themePreviewSection: string;
  themeIncludesSection: string;
  themeLightPreview: string;
  themeDarkPreview: string;
  themeBuiltinSubtitle: string;
  themeSourcePlugin: string;
  themeSourceMarketplace: string;
  themeSourceCustom: string;
  themeInstalledToast: string;
  themeUpdatedToast: string;
  themeRemovedToast: string;
  themeBrokenBannerTitle: string;
  themeBrokenBannerBody: string;
  themeFailedSection: string;
  themeImportAction: string;
  themeImportSheetTitle: string;
  themeImportPickFile: string;
  themeImportPastePlaceholder: string;
  themeImportZipReady: string;
  themeImportSubmit: string;
  themeConflictTitle: string;
  themeConflictBody: string;
  themeConflictReplace: string;
  themeRemoveConfirmTitle: string;
  themeRemoveConfirmBody: string;
  themeOfflineBanner: string;
  themeBrowseDiscoverCta: string;
  themePinnedLightNote: string;
  themePinnedDarkNote: string;
  themeIgnoredNotice: string;
  themePluginLinkHint: string;
  themeFallbackComputer: string;
  themeOptionsSection: string;
  themeOptionsReset: string;
  themeOptionsResetToast: string;
  themeOptionsDesktopHiddenNote: string;
  installedCheckUpdates: string;
  installedCheckingUpdates: string;
  installedUpToDateToast: string;
  installedUpdateFoundToast: string;
  installedUpdateCheckFailedToast: string;
  attentionSignInExpired: string;
  attentionConnectionError: string;
  attentionToolsChangedOne: string;
  attentionToolsChangedMany: string;
  attentionFoundElsewhere: string;
  attentionScriptDisabled: string;
  attentionNeedsSetup: string;
  attentionUpdateNeedsApproval: string;
  attentionNeedsApproval: string;
  addGitHubUrlLabel: string;
  pluginCommandsCount: string;
  pluginRolesCount: string;
  pluginCommandsPrefix: string;
  pluginRolesPrefix: string;
  pluginSkillsPrefix: string;
  pluginWorkflowsPrefix: string;
  pluginMcpServersPrefix: string;
  builtInMcpServerTitle: string;
  themePluginFallback: string;
  themeImportFailed: string;
  themeImportZipTooLarge: string;
  themeImportJsonTooLarge: string;
}

const EN: MarketplaceStrings = {
  pageTitle: 'Marketplace',
  spaceDiscover: 'Discover',
  spaceInstalled: 'Installed',
  spacePublished: 'Published',
  searchDiscoverPlaceholder: 'Search the Marketplace',
  searchWorkflowsPlaceholder: 'Search workflows',
  searchInstalledPlaceholder: "Search what's installed",
  searchPublishedPlaceholder: 'Search your listings',
  catAll: 'All',
  catPlugins: 'Plugins',
  catSkills: 'Skills',
  catMcp: 'MCP servers',
  catWorkflows: 'Workflows',
  catThemes: 'Themes',
  chooseHostTitle: 'Switch computer',
  hostOnline: 'Online',
  hostOffline: 'Offline',
  publicReadOnlyBanner: 'Browsing public listings. Sign in on this computer to sync private items and publish.',
  discoverSignInRequired: 'Sign in to Yuyu Code on this computer and enable Yuyu Code services to browse private items.',
  discoverLoadFailed: 'Could not load the Marketplace catalog. Try again.',
  discoverEmpty: 'No Marketplace items available yet.',
  discoverNoMatches: 'No items match your search.',
  discoverRetry: 'Try again',
  loadMore: 'Load more',
  seeAll: 'See all',
  secFeaturedTitle: 'Featured',
  secFeaturedSub: 'Picked by the Yuyu Code team this week',
  secDevelopmentTitle: 'Development',
  secDevelopmentSub: 'Code, pull requests, issues, and testing',
  secDesignTitle: 'Design',
  secDesignSub: 'Interfaces, prototypes, and visual assets',
  secDocumentsTitle: 'Documents and data',
  secDocumentsSub: 'Docs, spreadsheets, databases, and notes',
  secBotsTitle: 'Bots and alerts',
  secBotsSub: 'Reach your Bots from the chat apps you already use',
  secFromKettuTitle: 'From Yuyu Code',
  secFromKettuSub: 'Official multi-step playbooks maintained by Yuyu Code',
  secCommunityTitle: 'From the community',
  secCommunitySub: 'Published by people who use Yuyu Code',
  secMoreTitle: 'More',
  secMoreSub: 'Additional capabilities from the catalog',
  workflowsExplainerTitle: 'Run tasks in clear steps',
  workflowsExplainerBody: 'Workflows break a job into ordered stages and pause for your review before risky changes.',
  searchFooterPrompt: "Can't find what you need?",
  searchFooterAddManually: 'Add manually',
  searchResultCountOne: '1 result',
  searchResultCountMany: '{n} results',
  actionInstall: 'Install',
  actionInstallAndApprove: 'Install & approve',
  actionAddWithoutApproving: 'Add without approving',
  actionConnect: 'Connect',
  actionSetup: 'Set up',
  actionInstalled: 'Installed',
  actionInstalling: 'Installing…',
  actionManage: 'Manage',
  actionOpen: 'Open',
  actionDone: 'Done',
  actionCancel: 'Cancel',
  actionSave: 'Save',
  actionConfirm: 'Confirm',
  actionCopy: 'Copy',
  actionCopied: 'Copied',
  trustOfficial: 'Official',
  trustVerified: 'Verified',
  trustCommunity: 'Community',
  itemInstallsOn: 'Installs on {host}',
  itemChangeHost: 'Change',
  itemFactKind: 'Type',
  itemFactPublisher: 'Publisher',
  itemFactSource: 'Source',
  itemFactVersion: 'Version',
  itemFactUpdated: 'Updated',
  itemFactLicense: 'License',
  itemFactSteps: 'Steps',
  itemFactRuns: 'Runs',
  itemFactSetup: 'Setup',
  itemBeforeYouInstall: 'Before you install',
  itemWhatItAdds: 'What it adds',
  itemCommandsAndRoles: 'Commands and roles',
  itemCommandsSub: 'Slash commands added to the composer',
  itemRolesSub: 'Named subagent roles available in sessions',
  itemHowItRuns: 'How it runs',
  itemSkillInstructions: 'Instructions (SKILL.md)',
  itemSkillFiles: 'Files',
  itemAbout: 'About',
  itemPublisherCard: 'Publisher',
  itemWebsite: 'Website',
  itemSourceCode: 'Source code',
  itemCopyLink: 'Copy link',
  itemReportProblem: 'Report a problem',
  itemReportTitle: 'Report a problem',
  itemReportPlaceholder: 'Describe what is broken, misleading, or unsafe…',
  itemReportSubmit: 'Send report',
  itemReportSent: 'Report sent',
  itemUnavailableTitle: 'Listing unavailable',
  itemTakenDownBody: 'This listing was taken down and is no longer available to install.',
  itemGoneBody: 'This listing is no longer available in the Marketplace.',
  itemOpenInstalledPage: 'Open installed settings',
  itemToastSkillInstalled: 'Installed {name} on {host}',
  itemToastWorkflowInstalled: 'Installed {name} on {host}',
  itemToastPluginInstalled: 'Installed {name} on {host}',
  itemToastMcpInstalled: 'Connected {name} on {host}',
  itemViewPublisher: 'View all by {publisher}',
  itemSourceOfficial: 'Official',
  itemSourceCommunity: 'Community',
  itemSourceRegistry: 'MCP Registry',
  itemSetupSignIn: 'Sign-in',
  itemSetupKeys: 'API key',
  itemSetupNone: 'None',
  itemWorkflowWaits: 'Waits for you',
  itemWorkflowStepByYou: 'You review',
  itemWorkflowStepFreshAgent: 'Fresh agent',
  itemWorkflowStepAgent: 'Agent step',
  installSheetTitlePrefix: 'Install {name}',
  installSheetSignInTitle: 'Sign in to {name}',
  installSheetInstalledHeader: 'Installed',
  installSheetWhoCanUse: 'Who can use it',
  installSheetAllAgents: 'All agents',
  installSheetAllAgentsSub: 'Every agent on {host} can use it',
  installSheetOnlySomeAgents: 'Only some agents',
  installSheetOnlySomeAgentsSub: 'Choose which agents can access it',
  installSheetInstallOn: 'Install on',
  installSheetKeysTitle: 'Configuration',
  installSheetKeysFooter: 'Saved encrypted on {host}. Agents never see your raw keys.',
  installSheetRequiredHint: 'Required',
  installSheetContinueOnHost: 'Continue on {host}',
  installSheetBrowserHint: 'Sign-in opens in the browser on {host}. This screen updates automatically when you finish.',
  installSheetDeviceTitle: 'Finish sign-in on your phone',
  installSheetDeviceBody: 'Copy this code and open the verification page to authorize {name}.',
  installSheetCopyCode: 'Copy code',
  installSheetOpenVerification: 'Open verification page',
  installSheetWaitingTitle: 'Finish on {host}',
  installSheetWaitingBody: '{domain} opened on {host}. Complete sign-in there and Yuyu Code will finish setup automatically.',
  installSheetWaitingManualBody: "Couldn't open {domain} automatically on {host}. Copy the sign-in link and open it in a browser on {host}.",
  installSheetOpenAgain: 'Open {domain} again',
  installSheetCopySignInLink: 'Copy sign-in link',
  installSheetCopiedSignInLink: 'Copied sign-in link',
  installSheetCodeExpiresInOne: 'Code expires in 1 minute',
  installSheetCodeExpiresInMany: 'Code expires in {n} minutes',
  installSheetCodeExpired: 'Code expired',
  installSheetTryItLabel: 'Try it',
  installSheetReopenedToast: 'Opened {domain} on {host}',
  installSheetFallbackCopiedToast: "Couldn't open automatically on {host}. Sign-in link copied.",
  installSheetCancelInstall: 'Cancel install',
  installSheetReadyTitle: '{name} is ready on {host}',
  installSheetReadyBody: 'Your selected agents on {host} can now use {name}.',
  installSheetTryInSession: 'Try it in a new session',
  installSheetPluginReviewTitle: 'Review what {name} adds',
  installSheetPluginPermissions: 'Permissions',
  installSheetPluginNoScript: 'No background script — content only.',
  installSheetPluginBlocked: 'Blocked by policy',
  installSheetPluginReplaces: 'Replaces currently installed version {version}',
  installSheetPluginInstallCta: 'Install plugin',
  installSheetBundleTitle: 'Configure MCP bundle',
  installSheetBundleRuns: 'Runs',
  installSheetBundleInstallCta: 'Install on {host}',
  installSheetNoAgents: 'No agents reported by this computer yet.',
  installedEmpty: 'Nothing installed on this computer yet.',
  installedEmptyTitle: 'Nothing installed on {host} yet',
  installedEmptyCategory: 'No installed items in this category.',
  installedEmptyBrowseCta: 'Browse Discover',
  installedEmptyImportCta: 'Import from your agents',
  installedNeedsAttentionTitle: 'Needs attention',
  installedUpdatesTitle: 'Updates',
  installedUpdatesCountOne: '1 update',
  installedUpdatesCountMany: '{n} updates',
  installedUpdateAll: 'Update all',
  installedMoreInAgentsTitle: '{n} more in {agents}',
  installedMoreOnHostTitle: '{n} more found on {host}',
  installedMoreInAgentsSub: "They set these up themselves, so your other agents can't use them yet.",
  installedMoreInAgentsReview: 'Review',
  installedNoMatches: 'No installed items match your filter.',
  installedBuiltInTitle: 'Built into Yuyu Code',
  installedBuiltInSub: 'Built-in MCP tools and Yuyu Code skills',
  installedBuiltInBadge: 'Built-in',
  installedExternalBadge: 'Found elsewhere',
  installedStatusReady: 'Ready',
  installedStatusRunning: 'Running',
  installedStatusNeedsSetup: 'Needs setup',
  installedStatusNeedsSignIn: 'Needs sign-in',
  installedStatusNeedsReview: 'Needs review',
  installedStatusUpdateAvailable: 'Update available',
  installedStatusError: 'Error',
  installedStatusOff: 'Off',
  installedStatusExternal: 'Found elsewhere',
  installedToolsSuffix: 'tools',
  installedStepsSuffix: 'steps',
  installedManageHint: 'Tap an item to manage agents, connection, tools, or uninstall.',
  installedAddMcp: 'An MCP server',
  installedAddGitHub: 'From a GitHub repository',
  installedAddFolder: 'From a folder on {host}',
  installedAddImport: 'Import what your agents set up',
  installedAlsoInTerminal: 'Also in the terminal',
  installedAlsoInTerminalSub: 'Sync into your terminal agents on {host}',
  installedAlsoInTerminalActive: "{agents} use Yuyu Code's copy when you run them yourself",
  installedAlsoInTerminalSetup: "Turn on to choose which terminal apps use Yuyu Code's copy",
  installedManageTerminals: 'Manage terminals',
  installedTerminalUnsupportedHost: 'Update Yuyu Code on {host} to toggle terminal sync per server.',
  installedAccountSection: 'Account',
  installedSignedIn: 'Signed in',
  installedReconnect: 'Reconnect',
  installedSignOut: 'Sign out',
  installedDetailsSection: 'Details',
  installedTurnedOn: 'Turned on',
  installedViewInDiscover: 'View in Discover',
  installedUninstall: 'Uninstall',
  installedUninstallConfirmTitle: 'Uninstall {name}?',
  installedUninstallConfirmBody: 'Removes {name} from {host}. You can install it again from Discover anytime.',
  pluginMemoryBackendRow: 'Memory provider: {title}',
  pluginMemoryBackendNote: 'Supports {layers} memory; choose it in Settings › Memory',
  pluginWhereItShowsUpSection: 'Where it shows up',
  pluginWhereMemoryProvider: 'Memory provider',
  pluginWhereMemoryProviderNote: '{title} · {layers}',
  pluginWhereOpenMemory: 'Settings › Memory',
  pluginUninstallMemoryGuard: 'Currently providing {layers} memory. Uninstalling will automatically switch those layers back to Yuyu Code built-in (Markdown) without deleting your local files or remote data.',
  memoryLayerGlobal: 'Global',
  memoryLayerProject: 'Project',
  memoryLayerBot: 'Bot',
  installedShowMoreTools: 'Show {n} more',
  installedShowLessTools: 'Show less',
  installedLastUsed: 'Last used {time}',
  installedMoreActions: 'More actions',
  youPageTitle: 'Your Page',
  youNeedsYouTitle: 'Needs you',
  youYourListingsTitle: 'Your listings',
  youPublishAction: 'Publish',
  youEditProfile: 'Edit profile',
  youViewPublicPage: 'View public page',
  youFixInSession: 'Fix in a session',
  youReviewAndPublish: 'Review and publish',
  youDiscardDraft: 'Discard draft',
  youSignInAction: 'Sign in',
  youSignedOutTitle: 'Share what you make with Yuyu Code',
  youSignedOutHostBody: "You don't need an account to browse or install. Sign in to Yuyu Code on {host} to publish your own skills, plugins, MCP servers, or workflows.",
  youCheckSignInStatus: 'Check sign-in status',
  publishedSignInTitle: 'Publish to Yuyu Code Marketplace',
  publishedSignInBody: 'Sign in to Yuyu Code to publish plugins, skills, MCP servers, and workflows, and sync private items across your computers.',
  publishedBenefitPublic: 'Public listings are free and do not count toward cloud storage.',
  publishedBenefitPrivate: 'Only-you listings sync securely across your own signed-in computers.',
  publishedBenefitReview: 'Public submissions go through safety review with clear feedback.',
  publishedLoadFailed: 'Could not load your listings. Try again.',
  publishedEmpty: 'You have not published anything yet.',
  publishedEmptyHint: 'Publish a folder from your computer to share with everyone or keep privately synced.',
  publishedNoMatches: 'No listings match your search.',
  publishedCountLabel: 'Listings',
  publishedTotalInstalls: 'Total installs',
  publishedWeekInstalls: '7-day',
  publishedDraftBadge: 'Draft',
  publishedPrivateNote: 'Only you',
  publisherPageTitle: 'Publisher',
  publisherSincePrefix: 'Since {date}',
  publisherEmpty: 'No public listings yet.',
  addGitHubTitle: 'Add from GitHub',
  addGitHubUrlPlaceholder: 'https://github.com/owner/repo',
  addGitHubKindLabel: 'What are you adding?',
  addGitHubSubmit: 'Continue',
  addGitHubAddedToast: 'Added from GitHub onto {host}',
  addFolderTitle: 'Add from a folder on {host}',
  addFolderPickCta: 'Choose folder',
  addFolderPathPlaceholder: '/path/to/folder-or-bundle.mcpb',
  addFolderChooseButton: 'Use this folder',
  addFolderInstallCta: 'Install on {host}',
  importAllTitle: 'Import from your agents',
  importAllSubtitle: 'Bring MCP servers and skills already configured on {host} into Yuyu Code.',
  importAllMcpGroup: 'MCP servers',
  importAllSkillsGroup: 'Skills',
  importAllEmpty: 'Nothing new found in other agents on {host}.',
  importAllSubmit: 'Import selected ({n})',
  importAllDoneToast: 'Imported {n} items into Yuyu Code',
  builtInSheetTitle: 'Built into Yuyu Code',
  builtInMcpSection: 'Built-in MCP server',
  builtInMcpRowSub: 'Core tools Yuyu Code exposes to your agents on {host}',
  builtInSkillsSection: 'Yuyu Code skills',
  builtInSkillsEmpty: 'No built-in skills reported by {host}.',
  builtInDisabledByGroup: 'Turned off by its built-in MCP tool group',
  harnessPluginsSection: 'From your agents (read-only)',
  harnessPluginsHint: 'Managed by each CLI agent directly',
  installedActionFix: 'Fix',
  installedActionSignIn: 'Sign in',
  installedActionReview: 'Review',
  installedActionConfigure: 'Set up',
  installedActionUpdate: 'Update',
  installedUpdatingAll: 'Updating…',
  installedUpdatedToast: 'Updates applied',
  pluginApproveUpdate: 'Approve update',
  pluginDeclineUpdate: 'Decline',
  pluginRollBack: 'Roll back',
  pluginReload: 'Reload',
  pluginCheckUpdates: 'Check for updates',
  pluginSettingsSection: 'Settings',
  pluginPermissionsSection: 'Permissions',
  pluginHeldUpdateTitle: 'Update waiting for approval',
  pluginVersionLabel: 'Version',
  skillReload: 'Reload skill',
  skillTerminalSection: 'Also in the terminal',
  skillTerminalEmpty: 'No terminal skill folders detected on {host}.',
  skillTerminalSyncedCount: '{n} skills synced',
  skillTerminalConflicts: 'Skipped existing: {names}',
  skillExpandMd: 'Read full instructions',
  skillCollapseMd: 'Show less',
  mcpOpenAdvancedCalls: 'Recent calls',
  mcpOpenAdvancedLogs: 'Server logs',
  mcpOpenAdvancedSettings: 'Advanced settings',
  mcpCheckConnection: 'Check connection',
  mcpEditKeys: 'Keys & secrets',
  mcpToolsSection: 'Tools',
  mcpToolsEmpty: 'No tools reported yet. Check connection to refresh.',
  mcpToolsChangedBanner: '{n} tool changes waiting for review',
  mcpBackToSummary: 'Summary',
  workflowEnabledLabel: 'Turned on',
  workflowEnabledSub: 'Available to suggest and run on this computer',
  youEditHandleTitle: 'Edit publisher handle',
  youEditHandlePlaceholder: 'your-handle',
  youEditHandleHint: 'Lowercase letters, numbers, and hyphens (3-32 characters).',
  youHandleSavedToast: 'Publisher handle updated',
  youDraftLabel: 'Draft ready to publish',
  youRefusedLabel: 'Needs changes before publishing',
  youTakenDownLabel: 'Taken down',
  manageTitle: 'Manage listing',
  manage30DayInstalls: 'Installs (last 30 days)',
  manageVisibilitySection: 'Visibility',
  manageVisPublic: 'Public',
  manageVisPublicSub: 'Listed in Discover for everyone',
  manageVisPrivate: 'Only you',
  manageVisPrivateSub: 'Synced only across your signed-in computers',
  manageVisUnlisted: 'Unlisted',
  manageVisUnlistedSub: 'Hidden from Discover; reachable by direct link',
  manageEditDetails: 'Edit details',
  manageUnlistAction: 'Unlist',
  manageFieldName: 'Name',
  manageFieldDesc: 'One-line description',
  manageFieldAbout: 'About',
  manageSavedToast: 'Listing updated',
  manageVersionsSection: 'Versions',
  manageViewFiles: 'Files',
  manageWithdrawVersion: 'Withdraw',
  manageWithdrawnToast: 'Version withdrawn from review',
  manageFilesSheetTitle: 'Version files',
  manageFilesEmpty: 'No files listed for this version.',
  managePublishNewVersion: 'Publish new version',
  manageDeleteListing: 'Delete listing',
  manageDeleteConfirmTitle: 'Delete {name}?',
  manageDeleteConfirmBody: 'Removes this listing and all published versions from the Marketplace. Existing installs are not deleted.',
  manageDeletedToast: 'Listing deleted',
  publishStepChoose: 'Choose',
  publishStepCheck: 'Check',
  publishStepDone: 'Done',
  publishChoosePrompt: 'Pick a skill, plugin, workflow, or MCP bundle folder on {host}.',
  publishBrowseFolder: 'Browse folders on {host}',
  publishCheckCta: 'Check folder',
  publishChecking: 'Checking…',
  publishProblemsTitle: 'Fix before publishing',
  publishConvertCta: 'Convert to Yuyu Code plugin',
  publishConvertDone: 'Converted into a Yuyu Code plugin folder',
  publishNotesLabel: 'Release notes (optional)',
  publishNotesPlaceholder: 'What changed in this version?',
  publishVisibilityLabel: 'Who can see it',
  publishEveryone: 'Everyone',
  publishEveryoneSub: 'Free public listing after safety review',
  publishOnlyYou: 'Only you',
  publishOnlyYouSub: 'Private sync across your own computers',
  publishUnlisted: 'Unlisted',
  publishUnlistedSub: 'Hidden from Discover; anyone with the link can install',
  publishHandleLabel: 'Publisher handle',
  publishSubmitCta: 'Publish',
  publishPublishing: 'Publishing…',
  publishDoneTitle: 'Submitted to Marketplace',
  publishDoneBodyPublic: 'Your listing has been submitted. Public versions go through safety review before appearing in Discover.',
  publishDoneBodyPrivate: 'Your private listing is now live across your signed-in computers.',
  publishDoneBodyUnlisted: 'Your listing is live as unlisted and reachable by direct link.',
  publishBack: 'Back',
  publisherListingsCount: '{n} listings',
  detailAuthor: 'Publisher',
  detailCategory: 'Category',
  detailVersion: 'Version',
  detailTrust: 'Trust',
  detailInstalls: 'Installs',
  detailLicense: 'License',
  detailSource: 'Source',
  detailStatus: 'Status',
  detailDescription: 'Overview',
  detailIncludes: 'Includes',
  detailWorkflowSteps: 'Workflow steps',
  detailWaitingStep: 'Waits for you',
  detailAllowedTools: 'Allowed tools',
  detailRuns: 'Runs / Endpoint',
  detailReviewReason: 'Review note',
  detailInstallGuideTitle: 'Install & manage',
  detailInstallGuideDiscover: 'Install directly onto your selected computer from this page.',
  detailInstallGuideInstalled: 'Already installed on the selected computer.',
  detailInstallGuideBuiltIn: 'Built into Yuyu Code and available to enabled agents on this computer.',
  detailInstallGuidePublished: 'Manage versions, visibility, or resubmit from Your Page.',
  detailSwitchToInstalled: 'View in Installed',
  detailClose: 'Close',
  noHostPaired: 'Pair a computer to browse Marketplace.',
  themeActionUse: 'Use',
  themeActionActive: 'Active',
  themeActionUpdate: 'Update',
  themeActionRemove: 'Remove',
  themeActionReinstall: 'Reinstall',
  themeActionUseKettu: 'Use Yuyu Code',
  themeLightOnly: 'Light only',
  themeDarkOnly: 'Dark only',
  themeLightAndDark: 'Light & Dark',
  themePartColors: 'Colors',
  themePartFonts: 'Fonts',
  themePartRadius: 'Shape',
  themePartTypography: 'Typography',
  themePartDensity: 'Density',
  themePartComponents: 'Components',
  themePartBackground: 'Background',
  themePartIcons: 'Icons',
  themePartSounds: 'Sounds',
  themePartCode: 'Code',
  themePartCss: 'Custom CSS',
  themeCustomCssNote: 'Includes desktop custom CSS (ignored on HarmonyOS)',
  themeContrastWarningOne: '1 low-contrast color pair',
  themeContrastWarningMany: '{n} low-contrast color pairs',
  themeContrastDetailNote: 'Some text or borders may be harder to read. Yuyu Code never blocks installing or using a theme for contrast warnings.',
  themePreviewSection: 'Preview',
  themeIncludesSection: 'Includes',
  themeLightPreview: 'Light',
  themeDarkPreview: 'Dark',
  themeBuiltinSubtitle: 'Built-in default · Light & Dark',
  themeSourcePlugin: 'From plugin {name}',
  themeSourceMarketplace: 'Marketplace',
  themeSourceCustom: 'Custom import',
  themeInstalledToast: 'Installed theme {name}',
  themeUpdatedToast: 'Updated theme {name}',
  themeRemovedToast: 'Removed theme {name}',
  themeBrokenBannerTitle: 'Could not load "{name}"',
  themeBrokenBannerBody: 'Switched back to built-in Yuyu Code so everything stays readable.',
  themeFailedSection: 'Needs attention',
  themeImportAction: 'Import theme (.json / .zip)',
  themeImportSheetTitle: 'Import theme',
  themeImportPickFile: 'Choose .json or .zip file',
  themeImportPastePlaceholder: 'Or paste theme.json here…',
  themeImportZipReady: 'Package ready: {file} ({size})',
  themeImportSubmit: 'Install theme',
  themeConflictTitle: 'Replace existing theme?',
  themeConflictBody: 'A theme named "{name}" is already installed on {host}. Replace it?',
  themeConflictReplace: 'Replace',
  themeRemoveConfirmTitle: 'Remove "{name}"?',
  themeRemoveConfirmBody: 'Removes this theme from {host}. If this device is using it, Yuyu Code will switch back to built-in Yuyu Code.',
  themeOfflineBanner: 'Showing themes cached on this device. Connect a computer to install, update, or remove themes.',
  themeBrowseDiscoverCta: 'Browse themes in Discover',
  themePinnedLightNote: 'This theme only includes Light mode. Your own Color mode preference is preserved and restored when you switch back.',
  themePinnedDarkNote: 'This theme only includes Dark mode. Your own Color mode preference is preserved and restored when you switch back.',
  themeIgnoredNotice: 'Desktop-only parts ignored on HarmonyOS: {parts}',
  themePluginLinkHint: 'Open plugin',
  themeFallbackComputer: 'this computer',
  themeOptionsSection: 'Theme options',
  themeOptionsReset: 'Reset options',
  themeOptionsResetToast: 'Theme options reset to defaults',
  themeOptionsDesktopHiddenNote: 'Desktop-only options (window opacity, backdrop blur) are hidden on HarmonyOS.',
  installedCheckUpdates: 'Check for updates',
  installedCheckingUpdates: 'Checking for updates…',
  installedUpToDateToast: 'Already up to date',
  installedUpdateFoundToast: 'Update available: v{version}',
  installedUpdateCheckFailedToast: 'Could not check for updates',
  attentionSignInExpired: 'Sign-in expired',
  attentionConnectionError: 'Connection error',
  attentionToolsChangedOne: '1 tool changed',
  attentionToolsChangedMany: '{n} tools changed',
  attentionFoundElsewhere: 'Found elsewhere',
  attentionScriptDisabled: 'Script disabled',
  attentionNeedsSetup: 'Needs setup',
  attentionUpdateNeedsApproval: 'Update needs approval',
  attentionNeedsApproval: 'Needs approval',
  addGitHubUrlLabel: 'GitHub URL',
  pluginCommandsCount: 'Commands ({n})',
  pluginRolesCount: 'Roles ({n})',
  pluginCommandsPrefix: 'Commands: ',
  pluginRolesPrefix: 'Roles: ',
  pluginSkillsPrefix: 'Skills: ',
  pluginWorkflowsPrefix: 'Workflows: ',
  pluginMcpServersPrefix: 'MCP servers: ',
  builtInMcpServerTitle: 'Yuyu Code MCP',
  themePluginFallback: 'Plugin',
  themeImportFailed: 'Could not import theme.',
  themeImportZipTooLarge: 'Theme package exceeds the 20 MB limit.',
  themeImportJsonTooLarge: 'Theme JSON file exceeds the 128 KB limit.',
};

const ZH: MarketplaceStrings = {
  pageTitle: '市场',
  spaceDiscover: '发现',
  spaceInstalled: '已安装',
  spacePublished: '已发布',
  searchDiscoverPlaceholder: '搜索市场',
  searchWorkflowsPlaceholder: '搜索工作流',
  searchInstalledPlaceholder: '搜索已安装项',
  searchPublishedPlaceholder: '搜索你的发布条目',
  catAll: '全部',
  catPlugins: '插件',
  catSkills: '技能',
  catMcp: 'MCP 服务器',
  catWorkflows: '工作流',
  catThemes: '主题',
  chooseHostTitle: '切换电脑',
  hostOnline: '在线',
  hostOffline: '离线',
  publicReadOnlyBanner: '当前为公开目录浏览。登录账号后可同步私有条目并发布内容。',
  discoverSignInRequired: '请在这台电脑上登录鱼鱼 Code 并开启鱼鱼 Code 服务，以浏览私有条目。',
  discoverLoadFailed: '未能加载市场目录，请重试。',
  discoverEmpty: '暂无市场条目。',
  discoverNoMatches: '没有符合搜索条件的条目。',
  discoverRetry: '重试',
  loadMore: '加载更多',
  seeAll: '查看全部',
  secFeaturedTitle: '精选推荐',
  secFeaturedSub: '鱼鱼 Code 团队本周精选',
  secDevelopmentTitle: '开发与代码',
  secDevelopmentSub: '代码、拉取请求、工单与测试',
  secDesignTitle: '设计协作',
  secDesignSub: '界面、原型与视觉资产',
  secDocumentsTitle: '文档与数据',
  secDocumentsSub: '文档、表格、数据库与笔记',
  secBotsTitle: '机器人与通知',
  secBotsSub: '通过常用聊天应用随时联系你的机器人',
  secFromKettuTitle: '来自鱼鱼 Code 官方',
  secFromKettuSub: '由鱼鱼 Code 维护的多步骤官方工作流',
  secCommunityTitle: '来自社区',
  secCommunitySub: '由鱼鱼 Code 用户与社区开发者发布',
  secMoreTitle: '更多能力',
  secMoreSub: '目录中的其他扩展能力',
  workflowsExplainerTitle: '按清晰步骤推进任务',
  workflowsExplainerBody: '工作流将复杂任务拆为有序阶段，并在关键改动前暂停等待你确认。',
  searchFooterPrompt: '没有找到想要的？',
  searchFooterAddManually: '手动添加',
  searchResultCountOne: '1 条结果',
  searchResultCountMany: '{n} 条结果',
  actionInstall: '安装',
  actionInstallAndApprove: '安装并批准',
  actionAddWithoutApproving: '仅添加（暂不批准）',
  actionConnect: '连接',
  actionSetup: '配置',
  actionInstalled: '已安装',
  actionInstalling: '安装中…',
  actionManage: '管理',
  actionOpen: '打开',
  actionDone: '完成',
  actionCancel: '取消',
  actionSave: '保存',
  actionConfirm: '确认',
  actionCopy: '复制',
  actionCopied: '已复制',
  trustOfficial: '官方',
  trustVerified: '已认证',
  trustCommunity: '社区',
  itemInstallsOn: '安装到 {host}',
  itemChangeHost: '切换',
  itemFactKind: '类型',
  itemFactPublisher: '发布者',
  itemFactSource: '来源',
  itemFactVersion: '版本',
  itemFactUpdated: '更新',
  itemFactLicense: '许可证',
  itemFactSteps: '步骤',
  itemFactRuns: '运行方式',
  itemFactSetup: '配置要求',
  itemBeforeYouInstall: '安装前须知',
  itemWhatItAdds: '包含内容',
  itemCommandsAndRoles: '命令与角色',
  itemCommandsSub: '添加到输入框的斜杠命令',
  itemRolesSub: '会话中可委派的子智能体角色',
  itemHowItRuns: '运行流程',
  itemSkillInstructions: '提示指令 (SKILL.md)',
  itemSkillFiles: '包含文件',
  itemAbout: '详细介绍',
  itemPublisherCard: '发布者',
  itemWebsite: '官方网站',
  itemSourceCode: '源代码',
  itemCopyLink: '复制链接',
  itemReportProblem: '举报问题',
  itemReportTitle: '举报问题',
  itemReportPlaceholder: '请描述异常、误导或不安全之处…',
  itemReportSubmit: '提交举报',
  itemReportSent: '已提交举报',
  itemUnavailableTitle: '条目不可用',
  itemTakenDownBody: '此条目已被下架，无法继续安装。',
  itemGoneBody: '此条目已从 Marketplace 移除。',
  itemOpenInstalledPage: '打开已安装设置',
  itemToastSkillInstalled: '已在 {host} 安装 {name}',
  itemToastWorkflowInstalled: '已在 {host} 安装 {name}',
  itemToastPluginInstalled: '已在 {host} 安装 {name}',
  itemToastMcpInstalled: '已在 {host} 连接 {name}',
  itemViewPublisher: '查看 {publisher} 的全部条目',
  itemSourceOfficial: '官方',
  itemSourceCommunity: '社区',
  itemSourceRegistry: 'MCP 目录',
  itemSetupSignIn: '需登录',
  itemSetupKeys: '需密钥',
  itemSetupNone: '免配置',
  itemWorkflowWaits: '等你确认',
  itemWorkflowStepByYou: '由你审批',
  itemWorkflowStepFreshAgent: '独立智能体',
  itemWorkflowStepAgent: '智能体执行',
  installSheetTitlePrefix: '安装 {name}',
  installSheetSignInTitle: '登录 {name}',
  installSheetInstalledHeader: '已安装',
  installSheetWhoCanUse: '哪些智能体可用',
  installSheetAllAgents: '所有智能体',
  installSheetAllAgentsSub: '{host} 上的所有智能体均可使用',
  installSheetOnlySomeAgents: '仅部分智能体',
  installSheetOnlySomeAgentsSub: '自行选择允许使用的智能体',
  installSheetInstallOn: '安装到电脑',
  installSheetKeysTitle: '配置参数',
  installSheetKeysFooter: '将加密保存在 {host} 上，智能体无法看到原始密钥。',
  installSheetRequiredHint: '必填',
  installSheetContinueOnHost: '在 {host} 上继续',
  installSheetBrowserHint: '将在 {host} 的浏览器中打开登录页；完成后此界面会自动更新。',
  installSheetDeviceTitle: '在手机上完成登录',
  installSheetDeviceBody: '复制下方验证码并打开验证页面，即可授权 {name}。',
  installSheetCopyCode: '复制验证码',
  installSheetOpenVerification: '打开验证页面',
  installSheetWaitingTitle: '请在 {host} 上完成登录',
  installSheetWaitingBody: '已在 {host} 上打开 {domain}。完成登录后此处会自动完成配置。',
  installSheetWaitingManualBody: '无法在 {host} 上自动打开 {domain}。请复制登录链接，在 {host} 的浏览器中打开完成登录。',
  installSheetOpenAgain: '重新打开 {domain}',
  installSheetCopySignInLink: '复制登录链接',
  installSheetCopiedSignInLink: '已复制登录链接',
  installSheetCodeExpiresInOne: '验证码 1 分钟后过期',
  installSheetCodeExpiresInMany: '验证码 {n} 分钟后过期',
  installSheetCodeExpired: '验证码已过期',
  installSheetTryItLabel: '试一试',
  installSheetReopenedToast: '已在 {host} 上重新打开 {domain}',
  installSheetFallbackCopiedToast: '无法在 {host} 上自动打开浏览器，已复制登录链接。',
  installSheetCancelInstall: '取消安装',
  installSheetReadyTitle: '{name} 已在 {host} 就绪',
  installSheetReadyBody: '{host} 上已选中的智能体立即可使用 {name}。',
  installSheetTryInSession: '在新会话中试用',
  installSheetPluginReviewTitle: '确认 {name} 将添加的内容',
  installSheetPluginPermissions: '申请权限',
  installSheetPluginNoScript: '无后台脚本，仅包含声明式内容。',
  installSheetPluginBlocked: '已被安全策略拦截',
  installSheetPluginReplaces: '将替换当前已安装版本 {version}',
  installSheetPluginInstallCta: '确认安装插件',
  installSheetBundleTitle: '配置 MCP 扩展包',
  installSheetBundleRuns: '运行方式',
  installSheetBundleInstallCta: '安装到 {host}',
  installSheetNoAgents: '这台电脑暂未上报可用智能体。',
  installedEmpty: '这台电脑暂未安装任何扩展能力。',
  installedEmptyTitle: '{host} 暂未安装任何扩展',
  installedEmptyCategory: '当前分类下暂无已安装项。',
  installedEmptyBrowseCta: '去发现页看看',
  installedEmptyImportCta: '从现有智能体导入',
  installedNeedsAttentionTitle: '需要处理',
  installedUpdatesTitle: '有可用更新',
  installedUpdatesCountOne: '1 项更新',
  installedUpdatesCountMany: '{n} 项更新',
  installedUpdateAll: '全部更新',
  installedMoreInAgentsTitle: '在 {agents} 中另有 {n} 项',
  installedMoreOnHostTitle: '在 {host} 上另有 {n} 项',
  installedMoreInAgentsSub: '由这些智能体单独配置，其他智能体暂时无法使用。',
  installedMoreInAgentsReview: '查看导入',
  installedNoMatches: '没有符合筛选条件的已安装项。',
  installedBuiltInTitle: '鱼鱼 Code 内置能力',
  installedBuiltInSub: '内置 MCP 工具与鱼鱼 Code 官方技能',
  installedBuiltInBadge: '内置',
  installedExternalBadge: '在别处发现',
  installedStatusReady: '可用',
  installedStatusRunning: '运行中',
  installedStatusNeedsSetup: '需要配置',
  installedStatusNeedsSignIn: '需要登录',
  installedStatusNeedsReview: '等待审核',
  installedStatusUpdateAvailable: '有新版本',
  installedStatusError: '异常',
  installedStatusOff: '已关闭',
  installedStatusExternal: '外部发现',
  installedToolsSuffix: '个工具',
  installedStepsSuffix: '步',
  installedManageHint: '点击条目可管理智能体权限、连接状态、工具与卸载。',
  installedAddMcp: '添加 MCP 服务器',
  installedAddGitHub: '从 GitHub 仓库添加',
  installedAddFolder: '从 {host} 上的文件夹添加',
  installedAddImport: '导入智能体已配置项',
  installedAlsoInTerminal: '同时在终端中使用',
  installedAlsoInTerminalSub: '写入 {host} 上终端智能体的配置',
  installedAlsoInTerminalActive: '你在终端直接运行 {agents} 时，也会复用鱼鱼 Code 的这份配置',
  installedAlsoInTerminalSetup: '开启后可选择让哪些终端与应用复用鱼鱼 Code 的配置',
  installedManageTerminals: '管理终端同步',
  installedTerminalUnsupportedHost: '请升级 {host} 上的鱼鱼 Code，以按单个服务器控制终端同步。',
  installedAccountSection: '账号连接',
  installedSignedIn: '已登录',
  installedReconnect: '重新连接',
  installedSignOut: '断开登录',
  installedDetailsSection: '详情',
  installedTurnedOn: '已开启',
  installedViewInDiscover: '在发现页查看',
  installedUninstall: '卸载',
  installedUninstallConfirmTitle: '卸载 {name}？',
  installedUninstallConfirmBody: '将从 {host} 移除 {name}。随时可在发现页重新安装。',
  pluginMemoryBackendRow: '记忆提供方：{title}',
  pluginMemoryBackendNote: '支持{layers}记忆，可在 设置 › 记忆 中启用',
  pluginWhereItShowsUpSection: '功能入口',
  pluginWhereMemoryProvider: '记忆提供方',
  pluginWhereMemoryProviderNote: '{title} · {layers}',
  pluginWhereOpenMemory: '设置 › 记忆',
  pluginUninstallMemoryGuard: '当前正在提供{layers}记忆。卸载后将自动把这些层切回鱼鱼 Code 内置（Markdown），不会删除你的本地文件或远端数据。',
  memoryLayerGlobal: '全局',
  memoryLayerProject: '项目',
  memoryLayerBot: 'Bot',
  installedShowMoreTools: '展开其余 {n} 个',
  installedShowLessTools: '收起',
  installedLastUsed: '最近使用 {time}',
  installedMoreActions: '更多操作',
  youPageTitle: '我的发布',
  youNeedsYouTitle: '待你处理',
  youYourListingsTitle: '你的条目',
  youPublishAction: '发布',
  youEditProfile: '编辑资料',
  youViewPublicPage: '查看公开主页',
  youFixInSession: '在会话中修复',
  youReviewAndPublish: '检查并发布',
  youDiscardDraft: '丢弃草稿',
  youSignInAction: '登录',
  youSignedOutTitle: '分享你在鱼鱼 Code 中打造的能力',
  youSignedOutHostBody: '浏览和安装无需登录。在 {host} 上登录鱼鱼 Code 账号后，即可发布自己的 Skills、插件、MCP 服务器或工作流。',
  youCheckSignInStatus: '检查登录状态',
  publishedSignInTitle: '发布到鱼鱼 Code Marketplace',
  publishedSignInBody: '登录鱼鱼 Code 账号即可发布插件、Skills、MCP 服务器与工作流，并在多台电脑间同步私有条目。',
  publishedBenefitPublic: '公开条目免费发布，不占用个人云端存储额度。',
  publishedBenefitPrivate: '“仅自己”私有条目可在你登录的电脑间安全同步。',
  publishedBenefitReview: '公开提交走安全审核流程，审核状态与意见清晰可查。',
  publishedLoadFailed: '未能加载你的发布条目，请重试。',
  publishedEmpty: '你还没有发布过任何条目。',
  publishedEmptyHint: '从电脑选择文件夹即可公开发布，或作为私有条目在多台电脑间同步。',
  publishedNoMatches: '没有匹配的发布条目。',
  publishedCountLabel: '已发布',
  publishedTotalInstalls: '总安装',
  publishedWeekInstalls: '近 7 天',
  publishedDraftBadge: '草稿',
  publishedPrivateNote: '仅自己',
  publisherPageTitle: '发布者主页',
  publisherSincePrefix: '加入于 {date}',
  publisherEmpty: '暂无公开条目。',
  addGitHubTitle: '从 GitHub 仓库添加',
  addGitHubUrlPlaceholder: 'https://github.com/owner/repo',
  addGitHubKindLabel: '选择要添加的类型',
  addGitHubSubmit: '继续',
  addGitHubAddedToast: '已从 GitHub 添加到 {host}',
  addFolderTitle: '从 {host} 上的文件夹添加',
  addFolderPickCta: '选择文件夹',
  addFolderPathPlaceholder: '/路径/文件夹或扩展包.mcpb',
  addFolderChooseButton: '使用此文件夹',
  addFolderInstallCta: '安装到 {host}',
  importAllTitle: '从现有智能体导入',
  importAllSubtitle: '将 {host} 上其他智能体已配置的 MCP 服务器与技能统一导入鱼鱼 Code。',
  importAllMcpGroup: 'MCP 服务器',
  importAllSkillsGroup: '技能',
  importAllEmpty: '{host} 上未发现可导入的外部项。',
  importAllSubmit: '导入所选（{n}）',
  importAllDoneToast: '已导入 {n} 项到鱼鱼 Code',
  builtInSheetTitle: '鱼鱼 Code 内置能力',
  builtInMcpSection: '内置 MCP 服务器',
  builtInMcpRowSub: '鱼鱼 Code 在 {host} 上为智能体提供的核心工具集',
  builtInSkillsSection: '鱼鱼 Code 内置 Skills',
  builtInSkillsEmpty: '{host} 暂未上报内置 Skills。',
  builtInDisabledByGroup: '因所属内置 MCP 工具组关闭而停用',
  harnessPluginsSection: '来自智能体自身（只读）',
  harnessPluginsHint: '由对应命令行智能体自行管理',
  installedActionFix: '修复',
  installedActionSignIn: '登录',
  installedActionReview: '审阅',
  installedActionConfigure: '配置',
  installedActionUpdate: '更新',
  installedUpdatingAll: '正在更新…',
  installedUpdatedToast: '已完成更新',
  pluginApproveUpdate: '批准更新',
  pluginDeclineUpdate: '暂不更新',
  pluginRollBack: '回滚版本',
  pluginReload: '重新加载',
  pluginCheckUpdates: '检查更新',
  pluginSettingsSection: '插件设置',
  pluginPermissionsSection: '权限说明',
  pluginHeldUpdateTitle: '新版本等待你批准',
  pluginVersionLabel: '版本',
  skillReload: '重新加载技能',
  skillTerminalSection: '同时同步到终端',
  skillTerminalEmpty: '{host} 上未检测到终端技能目录。',
  skillTerminalSyncedCount: '已同步 {n} 个技能',
  skillTerminalConflicts: '已跳过同名自有技能：{names}',
  skillExpandMd: '展开完整指令',
  skillCollapseMd: '收起',
  mcpOpenAdvancedCalls: '最近调用',
  mcpOpenAdvancedLogs: '运行日志',
  mcpOpenAdvancedSettings: '高级设置',
  mcpCheckConnection: '检查连接',
  mcpEditKeys: '密钥与环境变量',
  mcpToolsSection: '工具列表',
  mcpToolsEmpty: '暂无工具记录，可点击检查连接刷新。',
  mcpToolsChangedBanner: '有 {n} 项工具变更等待审阅',
  mcpBackToSummary: '返回概览',
  workflowEnabledLabel: '已开启',
  workflowEnabledSub: '允许在此电脑上推荐并运行该工作流',
  youEditHandleTitle: '编辑发布者标识',
  youEditHandlePlaceholder: '你的标识',
  youEditHandleHint: '小写字母、数字和连字符（3-32 位）。',
  youHandleSavedToast: '发布者标识已更新',
  youDraftLabel: '草稿已准备好发布',
  youRefusedLabel: '需修改后重新提交',
  youTakenDownLabel: '已下架',
  manageTitle: '管理条目',
  manage30DayInstalls: '近 30 天安装趋势',
  manageVisibilitySection: '可见范围',
  manageVisPublic: '公开',
  manageVisPublicSub: '展示在发现页，所有人可安装',
  manageVisPrivate: '仅自己',
  manageVisPrivateSub: '仅在你登录的电脑间私有同步',
  manageVisUnlisted: '不公开列出',
  manageVisUnlistedSub: '不在发现页展示，仅通过链接访问',
  manageEditDetails: '编辑资料',
  manageUnlistAction: '设为不公开列出',
  manageFieldName: '名称',
  manageFieldDesc: '一句话简介',
  manageFieldAbout: '详细介绍',
  manageSavedToast: '已保存修改',
  manageVersionsSection: '版本历史',
  manageViewFiles: '查看文件',
  manageWithdrawVersion: '撤回审核',
  manageWithdrawnToast: '已撤回该版本',
  manageFilesSheetTitle: '版本包含的文件',
  manageFilesEmpty: '此版本暂无文件列表。',
  managePublishNewVersion: '发布新版本',
  manageDeleteListing: '删除条目',
  manageDeleteConfirmTitle: '删除 {name}？',
  manageDeleteConfirmBody: '将从 Marketplace 移除此条目及所有已发布版本，不会卸载用户电脑上已安装副本。',
  manageDeletedToast: '条目已删除',
  publishStepChoose: '选择',
  publishStepCheck: '检查',
  publishStepDone: '完成',
  publishChoosePrompt: '在 {host} 上选择要发布的 Skill、插件、工作流或 MCP 扩展包文件夹。',
  publishBrowseFolder: '浏览 {host} 文件夹',
  publishCheckCta: '检查文件夹',
  publishChecking: '检查中…',
  publishProblemsTitle: '发布前需先解决以下问题',
  publishConvertCta: '转换为鱼鱼 Code 插件',
  publishConvertDone: '已转换为鱼鱼 Code 插件文件夹',
  publishNotesLabel: '版本说明（可选）',
  publishNotesPlaceholder: '本次版本更新了什么？',
  publishVisibilityLabel: '谁可以看到',
  publishEveryone: '所有人',
  publishEveryoneSub: '免费公开发布，通过安全审核后上线发现页',
  publishOnlyYou: '仅自己',
  publishOnlyYouSub: '仅在你自己的电脑间安全同步',
  publishUnlisted: '不公开列出',
  publishUnlistedSub: '不在发现页展示，任何拿到链接的人可安装',
  publishHandleLabel: '发布者标识',
  publishSubmitCta: '确认发布',
  publishPublishing: '发布中…',
  publishDoneTitle: '已提交至 Marketplace',
  publishDoneBodyPublic: '条目已提交，公开版本将在安全审核通过后展示在发现页。',
  publishDoneBodyPrivate: '私有条目已生效，现可在你登录的电脑间同步。',
  publishDoneBodyUnlisted: '条目已发布为不公开列出，可通过直接链接访问。',
  publishBack: '上一步',
  publisherListingsCount: '共 {n} 个公开条目',
  detailAuthor: '发布者',
  detailCategory: '分类',
  detailVersion: '版本',
  detailTrust: '信任级别',
  detailInstalls: '安装数',
  detailLicense: '许可证',
  detailSource: '来源',
  detailStatus: '状态',
  detailDescription: '简介',
  detailIncludes: '包含内容',
  detailWorkflowSteps: '工作流步骤',
  detailWaitingStep: '等你确认',
  detailAllowedTools: '允许工具',
  detailRuns: '运行方式 / 地址',
  detailReviewReason: '审核说明',
  detailInstallGuideTitle: '安装与管理',
  detailInstallGuideDiscover: '可在此页面直接安装到当前所选电脑。',
  detailInstallGuideInstalled: '此条目已安装到当前所选电脑。',
  detailInstallGuideBuiltIn: '由鱼鱼 Code 内置提供，自动随已启用的智能体生效。',
  detailInstallGuidePublished: '可在“我的发布”页面管理版本、可见性或重新提交。',
  detailSwitchToInstalled: '前往已安装查看',
  detailClose: '关闭',
  noHostPaired: '请先配对一台电脑后再浏览市场。',
  themeActionUse: '使用',
  themeActionActive: '使用中',
  themeActionUpdate: '更新',
  themeActionRemove: '移除',
  themeActionReinstall: '重新安装',
  themeActionUseKettu: '使用鱼鱼 Code',
  themeLightOnly: '仅浅色',
  themeDarkOnly: '仅深色',
  themeLightAndDark: '浅色与深色',
  themePartColors: '配色',
  themePartFonts: '字体',
  themePartRadius: '圆角',
  themePartTypography: '排版',
  themePartDensity: '密度',
  themePartComponents: '组件',
  themePartBackground: '背景',
  themePartIcons: '图标',
  themePartSounds: '提示音',
  themePartCode: '代码',
  themePartCss: '自定义 CSS',
  themeCustomCssNote: '包含桌面自定义 CSS（HarmonyOS 端会忽略）',
  themeContrastWarningOne: '1 组低对比度配色',
  themeContrastWarningMany: '{n} 组低对比度配色',
  themeContrastDetailNote: '部分文字或边框可能对比度偏低。鱼鱼 Code 不会因此阻止安装或使用主题。',
  themePreviewSection: '预览',
  themeIncludesSection: '包含内容',
  themeLightPreview: '浅色',
  themeDarkPreview: '深色',
  themeBuiltinSubtitle: '内置默认 · 浅色与深色',
  themeSourcePlugin: '来自插件 {name}',
  themeSourceMarketplace: '市场',
  themeSourceCustom: '本地导入',
  themeInstalledToast: '已安装主题 {name}',
  themeUpdatedToast: '已更新主题 {name}',
  themeRemovedToast: '已移除主题 {name}',
  themeBrokenBannerTitle: '无法加载主题“{name}”',
  themeBrokenBannerBody: '已切回内置鱼鱼 Code 主题，确保界面清晰可读。',
  themeFailedSection: '加载异常',
  themeImportAction: '导入主题（.json / .zip）',
  themeImportSheetTitle: '导入主题',
  themeImportPickFile: '选择 .json 或 .zip 文件',
  themeImportPastePlaceholder: '或在此粘贴 theme.json 内容…',
  themeImportZipReady: '主题包已就绪：{file}（{size}）',
  themeImportSubmit: '安装主题',
  themeConflictTitle: '替换已有主题？',
  themeConflictBody: '{host} 上已安装名为“{name}”的主题。要替换它吗？',
  themeConflictReplace: '替换',
  themeRemoveConfirmTitle: '移除主题“{name}”？',
  themeRemoveConfirmBody: '将从 {host} 移除此主题。若本设备正在使用，将切回内置鱼鱼 Code 主题。',
  themeOfflineBanner: '当前显示本设备缓存的主题。连接电脑后可安装、更新或移除主题。',
  themeBrowseDiscoverCta: '去发现页浏览主题',
  themePinnedLightNote: '当前主题仅提供浅色模式。你的颜色模式偏好已保留，切回双模式或内置主题时会自动恢复。',
  themePinnedDarkNote: '当前主题仅提供深色模式。你的颜色模式偏好已保留，切回双模式或内置主题时会自动恢复。',
  themeIgnoredNotice: 'HarmonyOS 端已忽略桌面专用部分：{parts}',
  themePluginLinkHint: '查看插件',
  themeFallbackComputer: '这台电脑',
  themeOptionsSection: '主题选项',
  themeOptionsReset: '重置选项',
  themeOptionsResetToast: '已恢复主题默认选项',
  themeOptionsDesktopHiddenNote: '仅适用于桌面端的选项（窗口透明度、毛玻璃模糊）已在 HarmonyOS 端自动隐藏。',
  installedCheckUpdates: '检查更新',
  installedCheckingUpdates: '正在检查更新…',
  installedUpToDateToast: '已是最新版本',
  installedUpdateFoundToast: '发现新版本：v{version}',
  installedUpdateCheckFailedToast: '检查更新失败',
  attentionSignInExpired: '登录已过期',
  attentionConnectionError: '连接异常',
  attentionToolsChangedOne: '1 个工具已变更',
  attentionToolsChangedMany: '{n} 个工具已变更',
  attentionFoundElsewhere: '在其他工具中发现',
  attentionScriptDisabled: '脚本已停用',
  attentionNeedsSetup: '需要配置',
  attentionUpdateNeedsApproval: '更新等待批准',
  attentionNeedsApproval: '等待批准',
  addGitHubUrlLabel: 'GitHub 链接',
  pluginCommandsCount: '命令（{n}）',
  pluginRolesCount: '角色（{n}）',
  pluginCommandsPrefix: '命令：',
  pluginRolesPrefix: '角色：',
  pluginSkillsPrefix: '技能：',
  pluginWorkflowsPrefix: '工作流：',
  pluginMcpServersPrefix: 'MCP 服务器：',
  builtInMcpServerTitle: '鱼鱼 Code MCP',
  themePluginFallback: '插件',
  themeImportFailed: '无法导入主题。',
  themeImportZipTooLarge: '主题包体积超过 20 MB 上限。',
  themeImportJsonTooLarge: '主题 JSON 文件超过 128 KB 上限。',
};

/** Returns the localized Marketplace string table. */
export function marketplaceStrings(language: AppLanguage): MarketplaceStrings {
  return language === 'zh-CN' ? ZH : EN;
}

/** Returns the top-level space label. */
export function marketplaceSpaceLabel(space: MarketplaceSpace, ms: MarketplaceStrings): string {
  if (space === 'discover') return ms.spaceDiscover;
  if (space === 'installed') return ms.spaceInstalled;
  return ms.spacePublished;
}

/** Returns the category filter chip label. */
export function marketplaceCategoryLabel(category: MarketplaceCategory, ms: MarketplaceStrings): string {
  if (category === 'all') return ms.catAll;
  if (category === 'plugin') return ms.catPlugins;
  if (category === 'skill') return ms.catSkills;
  if (category === 'mcp') return ms.catMcp;
  if (category === 'theme') return ms.catThemes;
  return ms.catWorkflows;
}

/** Returns the use-based Discover section heading. */
export function discoverSectionTitle(id: DiscoverSectionId, ms: MarketplaceStrings): string {
  if (id === 'featured') return ms.secFeaturedTitle;
  if (id === 'development') return ms.secDevelopmentTitle;
  if (id === 'design') return ms.secDesignTitle;
  if (id === 'documents') return ms.secDocumentsTitle;
  if (id === 'bots') return ms.secBotsTitle;
  if (id === 'from_kettu') return ms.secFromKettuTitle;
  if (id === 'community') return ms.secCommunityTitle;
  return ms.secMoreTitle;
}

/** Returns the use-based Discover section subtitle. */
export function discoverSectionSubtitle(id: DiscoverSectionId, ms: MarketplaceStrings): string {
  if (id === 'featured') return ms.secFeaturedSub;
  if (id === 'development') return ms.secDevelopmentSub;
  if (id === 'design') return ms.secDesignSub;
  if (id === 'documents') return ms.secDocumentsSub;
  if (id === 'bots') return ms.secBotsSub;
  if (id === 'from_kettu') return ms.secFromKettuSub;
  if (id === 'community') return ms.secCommunitySub;
  return ms.secMoreSub;
}

/** Returns a valid YuyuIcon key for an item kind. */
export function marketplaceKindIcon(kind: MarketplaceItemKind): string {
  if (kind === 'plugin') return 'apps';
  if (kind === 'skill') return 'sparkles';
  if (kind === 'mcp') return 'database';
  if (kind === 'theme') return 'appearance';
  return 'branch';
}

/** Returns the localized label for a Marketplace theme package part badge. */
export function marketThemePartLabel(part: MarketThemePart, ms: MarketplaceStrings): string {
  switch (part) {
    case 'colors': return ms.themePartColors;
    case 'fonts': return ms.themePartFonts;
    case 'shape': return ms.themePartRadius;
    case 'type': return ms.themePartTypography;
    case 'density': return ms.themePartDensity;
    case 'components': return ms.themePartComponents;
    case 'background': return ms.themePartBackground;
    case 'icons': return ms.themePartIcons;
    case 'sounds': return ms.themePartSounds;
    case 'code': return ms.themePartCode;
    case 'css': return ms.themePartCss;
    default: return part;
  }
}
