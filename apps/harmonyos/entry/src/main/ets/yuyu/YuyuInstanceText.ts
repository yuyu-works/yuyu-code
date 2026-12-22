// Yuyu Code's own HarmonyOS copy for Team Edition multi-instance server switching,
// full-page certificate verification, and client policy enforcement.
// Aligned with y1-journeys.md v1 (plain user-facing wording, zero internal jargon).
// Pure TypeScript with zero @yuyu/kit imports so Node tests and ArkTS both load it cleanly.

export interface YuyuInstanceCopy {
  // Switcher & Teams group (y1-journeys §1, §12)
  teamsGroupTitle: string;
  serverSectionTitle: string;
  serverSwitcherTitle: string;
  serverOfficialName: string;
  serverOfficialShort: string;
  serverOfficialSubtitle: string;
  serverAddCompanyAction: string;
  serverStatusNoTeams: string;
  serverStatusSignedOut: string;
  serverStatusConnecting: string;
  serverStatusSignInExpired: string;
  serverStatusOffline: string;
  serverStatusDeviceOffline: string;
  serverStatusCertChanged: string;
  serverStatusUpgradeRequired: string;
  serverStatusAccountDisabled: string;
  serverStatusSettingsPaused: string;
  serverEmptyCompanyTitle: string;
  serverEmptyCompanyBody: string;
  serverManagedLockBanner: string;
  serverManagedOnlyHint: string;
  serverInfoAction: string;
  serverVerifyCertAction: string;
  serverRemoveAction: string;
  serverRemoveDialogTitle: string;
  serverRemoveDialogMessage: string;
  serverRemoveConfirm: string;
  serverCancel: string;
  serverSwitchErrorManaged: string;
  serverCertCheckedPrefix: string;

  // Step 1: Enter Address (y1-journeys §2)
  addServerPageTitle: string;
  verifyCertPageTitle: string;
  certChangedPageTitle: string;
  statusNotConnected: string;
  statusNotSignedIn: string;
  statusCertChanged: string;
  statusUpgradeRequired: string;
  statusSettingsPaused: string;
  addressCardTitle: string;
  addressFieldLabel: string;
  addressFieldPlaceholder: string;
  addressHelper: string;
  addressChangeAction: string;
  addressHaveConfigOrQr: string;
  actionPaste: string;
  actionScanQr: string;
  actionNext: string;
  actionConnecting: string;
  actionTryAgain: string;
  actionCheckAgain: string;
  actionBackToMyComputer: string;
  actionOpenServer: string;
  actionNotNow: string;
  actionCopyDetails: string;
  actionCopied: string;
  actionShowDetails: string;
  actionHideDetails: string;
  actionDone: string;

  // Step 1 loading, slow response, and plain errors (y1-journeys §2)
  step1DockNote: string;
  loadingConnectingTo: string;
  loadingStillWaiting: string;
  errorNotUrl: string;
  errorHttpNotAllowed: string;
  errorUnreachableHost: string;
  errorTimedOutHost: string;
  errorDeviceOffline: string;
  errorRedirectRefused: string;
  errorNotCompanyServer: string;
  errorAddressMismatch: string;
  errorAlreadyAdded: string;
  errorBadConfigText: string;
  errorOfficialAddress: string;
  errorManagedLock: string;
  errorCameraPermission: string;
  errorScanUnavailable: string;
  errorClipboardEmpty: string;

  // Step 2: Verify Server & Certificate (y1-journeys §3)
  serverCardTitle: string;
  serverCompanyLabel: string;
  serverSignInLabel: string;
  serverSignInValue: string;
  serverSignInSeparateNote: string;

  certCardTitle: string;
  certSelfSignedNote: string;
  certSystemTrustedTitle: string;
  certSystemTrustedNote: string;
  certFingerprintFromServer: string;
  certItFingerprintLabel: string;
  certItFingerprintPlaceholder: string;
  certItFingerprintHelper: string;
  certMatchOk: string;
  certMatchMismatch: string;
  certMatchMismatchHint: string;
  certMatchInvalid: string;
  certNoFingerprintToggle: string;
  certNoFingerprintAnswer: string;
  certHostValidityLabel: string;
  certHostValiditySummary: string;
  certHostValidityOk: string;
  certHostValidityMismatch: string;
  certHostValidityExpired: string;
  certHostValidityNotYetValid: string;

  // Policy cards (y1-journeys §3 — company-optional = "团队自己选", never "公司可以")
  policyInternetTitle: string;
  policyInternetOff: string;
  policyInternetOffLine1: string;
  policyInternetOffLine2: string;
  policyRecoveryTitle: string;
  policyRecoveryMembersOnly: string;
  policyRecoveryMembersOnlyLine1: string;
  policyRecoveryMembersOnlyLine2: string;
  policyRecoveryTeamDecides: string;
  policyRecoveryTeamDecidesLine1: string;
  policyRecoveryTeamDecidesLine2: string;
  policyPersonalNotIncludedTitle: string;
  policyPersonalNotIncludedBody: string;

  // Collapsible Details (y1-journeys §3)
  detailServerIdLabel: string;
  detailIssuerLabel: string;
  detailValidityLabel: string;
  detailFullFingerprintLabel: string;
  detailSignInServiceLabel: string;
  detailMinVersionLabel: string;
  detailReasonCodeLabel: string;

  // Sticky dock (y1-journeys §3, §6)
  dockReassuranceNote: string;
  dockPrimaryTrustAndSignIn: string;
  dockPrimaryTrustNewCert: string;

  // Step 3: Browser Sign-in & HarmonyOS C1 notice (y1-journeys §4, §12)
  signInBrowserTitle: string;
  signInBrowserBody: string;
  signInOpenBrowserAgain: string;
  signInBrowserErrorToggle: string;
  signInBrowserErrorHelp: string;
  harmonySignInNotSupportedTitle: string;
  harmonySignInNotSupportedBody: string;
  harmonySignInTryBrowserAnyway: string;

  // Full-page problem states (y1-journeys §6)
  problemCertChangedTitle: string;
  problemCertChangedBody: string;
  problemCertChangedHint: string;
  problemCertPrevLabel: string;
  problemCertNowLabel: string;
  problemCertNewItLabel: string;
  problemHostMismatchTitle: string;
  problemHostMismatchBody: string;
  problemCertExpiredTitle: string;
  problemCertExpiredBody: string;
  problemCertNotValidYetTitle: string;
  problemCertNotValidYetBody: string;
  problemUpgradeTitle: string;
  problemUpgradeBody: string;
  problemUpgradeCompanyManaged: string;
  problemSettingsPausedTitle: string;
  problemSettingsPausedBody: string;
  problemMissingFeatureTitle: string;
  problemMissingFeatureBody: string;
  problemDifferentServerTitle: string;
  problemDifferentServerBody: string;
  problemOfflineServerTitle: string;
  problemOfflineServerBody: string;
  problemServerErrorTitle: string;
  problemServerErrorBody: string;

  // Welcome, Account, Settings & Disabled public features (y1-journeys §8, §10, §12)
  welcomeCompanyServerTitle: string;
  welcomeCompanyServerSubtitle: string;
  accountCompanyFallbackName: string;
  accountCompanyHeaderSubtitle: string;
  accountCompanySignInPrompt: string;
  accountCompanySignInButton: string;
  accountCompanySignOutAction: string;
  accountCompanyExpiredTitle: string;
  accountCompanyExpiredBody: string;
  accountCompanyDisabledTitle: string;
  accountCompanyDisabledBody: string;
  accountCompanyGroupNotAllowedTitle: string;
  accountCompanyGroupNotAllowedBody: string;
  accountCompanyProviderFailedBody: string;
  accountCompanySessionMinutes: string;
  accountCompanyAdminBadge: string;
  disabledUpdatesText: string;
  disabledRelayText: string;
  disabledMarketplaceText: string;
}

const ZH: YuyuInstanceCopy = {
  teamsGroupTitle: '团队',
  serverSectionTitle: '服务器',
  serverSwitcherTitle: '服务器',
  serverOfficialName: '鱼鱼 Code 官方服务',
  serverOfficialShort: '官方服务',
  serverOfficialSubtitle: '你自己的电脑和会话',
  serverAddCompanyAction: '添加公司服务器…',
  serverStatusNoTeams: '公司服务器 · 还没有团队',
  serverStatusSignedOut: '公司服务器 · 没登录',
  serverStatusConnecting: '正在连接…',
  serverStatusSignInExpired: '要重新登录',
  serverStatusOffline: '连不上',
  serverStatusDeviceOffline: '这台设备没联网',
  serverStatusCertChanged: '证书变了，要重新核对',
  serverStatusUpgradeRequired: '要先更新鱼鱼 Code',
  serverStatusAccountDisabled: '账号停用了',
  serverStatusSettingsPaused: '公司的安全设置要更新',
  serverEmptyCompanyTitle: '还没有添加公司服务器',
  serverEmptyCompanyBody: '拿到公司 IT 给的地址或二维码后，可以在这里添加。',
  serverManagedLockBanner: '这是公司管理的设备，只能使用指定的公司服务器。',
  serverManagedOnlyHint: '公司管理的设备，只能用{server}',
  serverInfoAction: '服务器信息',
  serverVerifyCertAction: '核对证书',
  serverRemoveAction: '移除这台服务器…',
  serverRemoveDialogTitle: '移除{server}？',
  serverRemoveDialogMessage: '这台设备会忘掉它的证书和你在那里的登录。服务器上的东西不会删。以后要用，得重新添加、核对、登录。',
  serverRemoveConfirm: '移除',
  serverCancel: '取消',
  serverSwitchErrorManaged: '这是公司管理的设备，不能切换到别的服务器。',
  serverCertCheckedPrefix: '证书：已核对 · {date}',

  addServerPageTitle: '添加公司服务器',
  verifyCertPageTitle: '添加公司服务器',
  certChangedPageTitle: '证书变了',
  statusNotConnected: '还没连上',
  statusNotSignedIn: '还没登录',
  statusCertChanged: '要核对',
  statusUpgradeRequired: '要更新',
  statusSettingsPaused: '暂停',
  addressCardTitle: '服务器',
  addressFieldLabel: '地址',
  addressFieldPlaceholder: 'https://yuyu.example.com',
  addressHelper: '公司 IT 给的地址。',
  addressChangeAction: '改地址',
  addressHaveConfigOrQr: '有配置文字或二维码？',
  actionPaste: '粘贴',
  actionScanQr: '扫码',
  actionNext: '下一步',
  actionConnecting: '正在连接…',
  actionTryAgain: '再试一次',
  actionCheckAgain: '再检查一次',
  actionBackToMyComputer: '回到我的电脑',
  actionOpenServer: '打开{server}',
  actionNotNow: '先不连',
  actionCopyDetails: '复制详情',
  actionCopied: '已复制',
  actionShowDetails: '详情',
  actionHideDetails: '收起详情',
  actionDone: '完成',

  step1DockNote: '这一步只读服务器公开的信息，不会发送你的账号。',
  loadingConnectingTo: '正在连接 {host}…',
  loadingStillWaiting: '{host} 还没回应…',
  errorNotUrl: '这不是网址。以 https:// 开头，比如 https://yuyu.example.com',
  errorHttpNotAllowed: '公司服务器的地址要以 https:// 开头。',
  errorUnreachableHost: '连不上 {host}。看看是不是连着公司内网或 VPN，地址有没有写错。',
  errorTimedOutHost: '{host} 一直没回应。看看是不是连着公司内网或 VPN。',
  errorDeviceOffline: '这台设备没联网。连上网络再试。',
  errorRedirectRefused: '这个地址会跳到别处，为了安全没有跟过去。找 IT 要服务器的正式地址。',
  errorNotCompanyServer: '这个地址不是鱼鱼 Code 的公司服务器。核对一下地址，或者问 IT。',
  errorAddressMismatch: '服务器报的地址和你填的不一样，为了安全停下了。找 IT 核对正式地址。',
  errorAlreadyAdded: '已经加过{server}了。',
  errorBadConfigText: '这段配置读不懂。把 IT 发来的整段原样粘贴过来。',
  errorOfficialAddress: '这是官方服务的地址，不用作为公司服务器添加。',
  errorManagedLock: '这台设备只能用指定的公司服务器。',
  errorCameraPermission: '没有相机权限。可以粘贴 IT 发来的配置文字。',
  errorScanUnavailable: '这台设备用不了扫码，可以粘贴 IT 发来的配置文字。',
  errorClipboardEmpty: '剪贴板里没有内容。',

  serverCardTitle: '服务器',
  serverCompanyLabel: '公司',
  serverSignInLabel: '登录方式',
  serverSignInValue: '公司账号，在浏览器里登录',
  serverSignInSeparateNote: '和鱼鱼 Code 账号是两回事。',

  certCardTitle: '核对证书',
  certSelfSignedNote: '这台服务器用的是公司自己的证书，这台设备还不认识。核对一次，确认连的是公司那台，不是别人冒充的。',
  certSystemTrustedTitle: '这台设备信任这张证书',
  certSystemTrustedNote: '由 {issuer} 签发，{date} 到期。',
  certFingerprintFromServer: '服务器给出的指纹',
  certItFingerprintLabel: 'IT 给你的指纹',
  certItFingerprintPlaceholder: '粘贴 IT 给的指纹',
  certItFingerprintHelper: '当面、电话或工单里拿，别从这个页面复制。',
  certMatchOk: '两边一样',
  certMatchMismatch: '不一样',
  certMatchMismatchHint: '不一样就别继续，可能连错了服务器。找 IT 确认。',
  certMatchInvalid: '格式不对',
  certNoFingerprintToggle: '没有指纹？',
  certNoFingerprintAnswer: '找公司 IT 要。没核对过的服务器，鱼鱼 Code 不会信任。',
  certHostValidityLabel: '域名和有效期',
  certHostValiditySummary: '签给 {host}，{date} 到期。',
  certHostValidityOk: '对得上',
  certHostValidityMismatch: '对不上',
  certHostValidityExpired: '已过期',
  certHostValidityNotYetValid: '还没生效',

  policyInternetTitle: '连不连公网',
  policyInternetOff: '不连',
  policyInternetOffLine1: '不连官方服务、公共中继、市场和公网更新',
  policyInternetOffLine2: '要用的都走公司内网',
  policyRecoveryTitle: '谁能恢复团队内容',
  policyRecoveryMembersOnly: '只有成员',
  policyRecoveryMembersOnlyLine1: '只有成员的设备能打开团队内容',
  policyRecoveryMembersOnlyLine2: '公司和服务器管理员都打不开。',
  policyRecoveryTeamDecides: '团队自己选',
  policyRecoveryTeamDecidesLine1: '团队可以选择让公司恢复内容',
  policyRecoveryTeamDecidesLine2: '要审批人和保管人两人同意，只恢复到指定的设备，每次都留记录。加入团队前，会告诉你这个团队选了什么。',
  policyPersonalNotIncludedTitle: '你的个人内容不在里面',
  policyPersonalNotIncludedBody: '技能、提示词、记忆和会话不会传上去。',

  detailServerIdLabel: '服务器编号',
  detailIssuerLabel: '颁发者',
  detailValidityLabel: '有效期',
  detailFullFingerprintLabel: '完整指纹（SHA-256）',
  detailSignInServiceLabel: '登录服务',
  detailMinVersionLabel: '最低版本',
  detailReasonCodeLabel: '原因',

  dockReassuranceNote: '确认之前，不会发送你的账号和任何登录信息。',
  dockPrimaryTrustAndSignIn: '信任这台，去登录',
  dockPrimaryTrustNewCert: '信任新证书，继续',

  signInBrowserTitle: '在浏览器里登录公司账号',
  signInBrowserBody: '浏览器打开了 {login}。登录完会自动回到这里。',
  signInOpenBrowserAgain: '重新打开浏览器',
  signInBrowserErrorToggle: '浏览器里显示出错了？',
  signInBrowserErrorHelp: '常见原因是公司账号还没开通鱼鱼 Code，或者被停用了。找 IT 处理好再试。',
  harmonySignInNotSupportedTitle: '已保存公司服务器',
  harmonySignInNotSupportedBody: '鸿蒙版暂时不能登录公司服务器，请先用电脑或另一部手机。',
  harmonySignInTryBrowserAnyway: '在浏览器里试一次',

  problemCertChangedTitle: '{server}的证书变了',
  problemCertChangedBody: '可能是公司换了证书，也可能有人冒充。已经停下，没有发送你的账号。',
  problemCertChangedHint: '找 IT 要新的指纹，两边一样才能继续。',
  problemCertPrevLabel: '上次信任的指纹',
  problemCertNowLabel: '这次收到的指纹',
  problemCertNewItLabel: 'IT 给你的新指纹',
  problemHostMismatchTitle: '这张证书不是给这个地址的',
  problemHostMismatchBody: '证书签给 {certHost}，你连的是 {host}。可能连错了服务器，已经停下，什么都没发送。',
  problemCertExpiredTitle: '{server}的证书过期了',
  problemCertExpiredBody: '{date} 到期。请 IT 换一张新证书，换好再试。已经停下，什么都没发送。',
  problemCertNotValidYetTitle: '{server}的证书还没生效',
  problemCertNotValidYetBody: '可能是这台设备的时间不对。看看系统时间，再试一次。',
  problemUpgradeTitle: '先更新鱼鱼 Code',
  problemUpgradeBody: '{server}要求 {minimum} 或更新的版本，这台设备是 {current}。你自己的电脑和会话不受影响。',
  problemUpgradeCompanyManaged: '这台设备的更新由公司管理，找 IT 装新版本。',
  problemSettingsPausedTitle: '{server}的安全设置要更新',
  problemSettingsPausedBody: '为了安全，团队相关的操作先停下了。你自己的电脑和会话照常能用。找 IT 处理。',
  problemMissingFeatureTitle: '这个版本缺一项公司要求的安全功能',
  problemMissingFeatureBody: '更新鱼鱼 Code 后再试。',
  problemDifferentServerTitle: '{host}上换了一台服务器',
  problemDifferentServerBody: '和你信任的那台不是同一台，已经停下，什么都没发送。找 IT 确认后，移除再重新添加。',
  problemOfflineServerTitle: '连不上{server}',
  problemOfflineServerBody: '看看是不是连着公司内网或 VPN。连不上的时候，鱼鱼 Code 不会改走公网。',
  problemServerErrorTitle: '{server}出了点问题',
  problemServerErrorBody: '不是你这边的事。过一会儿再试；一直这样就找 IT。',

  welcomeCompanyServerTitle: '添加公司服务器…',
  welcomeCompanyServerSubtitle: '连到公司自己的服务器，不连公网',
  accountCompanyFallbackName: '公司账号',
  accountCompanyHeaderSubtitle: '{server}的公司账号',
  accountCompanySignInPrompt: '用公司账号在浏览器里登录。',
  accountCompanySignInButton: '登录',
  accountCompanySignOutAction: '退出公司账号',
  accountCompanyExpiredTitle: '{server}的登录过期了',
  accountCompanyExpiredBody: '公司要求隔一阵重新登录。点「登录」，在浏览器里确认一下。',
  accountCompanyDisabledTitle: '你在{server}的账号停用了',
  accountCompanyDisabledBody: '找公司 IT 问问。你自己的电脑和会话不受影响。',
  accountCompanyGroupNotAllowedTitle: '你的公司账号还没开通{server}',
  accountCompanyGroupNotAllowedBody: '找公司 IT 把你加进可用分组，再回来试一次。',
  accountCompanyProviderFailedBody: '公司登录服务没能完成验证。过一会儿再试，一直这样就找 IT。',
  accountCompanySessionMinutes: '本次登录还可保持约 {minutes} 分钟',
  accountCompanyAdminBadge: '管理员',
  disabledUpdatesText: '更新由公司管理。',
  disabledRelayText: '在{server}里不走官方中继。',
  disabledMarketplaceText: '公司服务器不连公网，这里用不了市场。要装插件或技能，找公司 IT。',
};

const EN: YuyuInstanceCopy = {
  teamsGroupTitle: 'Teams',
  serverSectionTitle: 'Server',
  serverSwitcherTitle: 'Servers',
  serverOfficialName: 'Yuyu Code official service',
  serverOfficialShort: 'Official service',
  serverOfficialSubtitle: 'Your own computers and sessions',
  serverAddCompanyAction: 'Add company server…',
  serverStatusNoTeams: 'Company server · No teams yet',
  serverStatusSignedOut: 'Company server · Not signed in',
  serverStatusConnecting: 'Connecting…',
  serverStatusSignInExpired: 'Sign in again',
  serverStatusOffline: 'Can’t connect',
  serverStatusDeviceOffline: 'This device is offline',
  serverStatusCertChanged: 'Certificate changed · Check again',
  serverStatusUpgradeRequired: 'Update Yuyu Code first',
  serverStatusAccountDisabled: 'Account turned off',
  serverStatusSettingsPaused: 'Company settings need an update',
  serverEmptyCompanyTitle: 'No company server added yet',
  serverEmptyCompanyBody: 'Add one using the address or QR code from your company’s IT.',
  serverManagedLockBanner: 'This device is managed by your company and can only use its designated server.',
  serverManagedOnlyHint: 'Managed by your company · {server} only',
  serverInfoAction: 'Server info',
  serverVerifyCertAction: 'Check certificate',
  serverRemoveAction: 'Remove this server…',
  serverRemoveDialogTitle: 'Remove {server}?',
  serverRemoveDialogMessage: 'This device forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again.',
  serverRemoveConfirm: 'Remove',
  serverCancel: 'Cancel',
  serverSwitchErrorManaged: 'This device is managed by your company and cannot switch servers.',
  serverCertCheckedPrefix: 'Certificate: Checked · {date}',

  addServerPageTitle: 'Add company server',
  verifyCertPageTitle: 'Add company server',
  certChangedPageTitle: 'Certificate changed',
  statusNotConnected: 'Not connected',
  statusNotSignedIn: 'Not signed in',
  statusCertChanged: 'Check',
  statusUpgradeRequired: 'Update',
  statusSettingsPaused: 'Paused',
  addressCardTitle: 'Server',
  addressFieldLabel: 'Address',
  addressFieldPlaceholder: 'https://yuyu.example.com',
  addressHelper: 'The address from your company’s IT.',
  addressChangeAction: 'Change',
  addressHaveConfigOrQr: 'Have setup text or a QR code?',
  actionPaste: 'Paste',
  actionScanQr: 'Scan QR',
  actionNext: 'Next',
  actionConnecting: 'Connecting…',
  actionTryAgain: 'Try again',
  actionCheckAgain: 'Check again',
  actionBackToMyComputer: 'Back to my computer',
  actionOpenServer: 'Open {server}',
  actionNotNow: 'Not now',
  actionCopyDetails: 'Copy details',
  actionCopied: 'Copied',
  actionShowDetails: 'Details',
  actionHideDetails: 'Hide details',
  actionDone: 'Done',

  step1DockNote: 'This only reads what the server shows everyone. Your account isn’t sent.',
  loadingConnectingTo: 'Connecting to {host}…',
  loadingStillWaiting: '{host} hasn’t answered yet…',
  errorNotUrl: 'That’s not an address. Start with https://, like https://yuyu.example.com',
  errorHttpNotAllowed: 'Company server addresses start with https://.',
  errorUnreachableHost: 'Can’t reach {host}. Check that you’re on your company’s network or VPN, and that the address is right.',
  errorTimedOutHost: '{host} didn’t answer. Check that you’re on your company’s network or VPN.',
  errorDeviceOffline: 'This device is offline. Connect, then try again.',
  errorRedirectRefused: 'This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address.',
  errorNotCompanyServer: 'This isn’t a Yuyu Code company server. Check the address or ask IT.',
  errorAddressMismatch: 'The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address.',
  errorAlreadyAdded: 'You’ve already added {server}.',
  errorBadConfigText: 'Yuyu Code can’t read this setup text. Paste all of it, exactly as IT sent it.',
  errorOfficialAddress: 'That’s the official service address, so you don’t need to add it as a company server.',
  errorManagedLock: 'This device can only use its designated company server.',
  errorCameraPermission: 'No camera access. You can paste the setup text from IT instead.',
  errorScanUnavailable: 'Camera scan isn’t available on this device. Paste the setup text from IT instead.',
  errorClipboardEmpty: 'Clipboard is empty.',

  serverCardTitle: 'Server',
  serverCompanyLabel: 'Company',
  serverSignInLabel: 'Sign-in',
  serverSignInValue: 'Company account, in your browser',
  serverSignInSeparateNote: 'Separate from your Yuyu Code account.',

  certCardTitle: 'Check the certificate',
  certSelfSignedNote: 'This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server.',
  certSystemTrustedTitle: 'Trusted by this device',
  certSystemTrustedNote: 'Issued by {issuer}, valid until {date}.',
  certFingerprintFromServer: 'Fingerprint from the server',
  certItFingerprintLabel: 'Fingerprint from IT',
  certItFingerprintPlaceholder: 'Paste the fingerprint from IT',
  certItFingerprintHelper: 'Get it in person, by phone or in a ticket, not from this page.',
  certMatchOk: 'They match',
  certMatchMismatch: 'They don’t match',
  certMatchMismatchHint: 'Don’t go on. This may not be your company’s server. Check with IT.',
  certMatchInvalid: 'Invalid format',
  certNoFingerprintToggle: 'Don’t have a fingerprint?',
  certNoFingerprintAnswer: 'Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked.',
  certHostValidityLabel: 'Host & validity',
  certHostValiditySummary: 'Issued to {host}, valid until {date}.',
  certHostValidityOk: 'OK',
  certHostValidityMismatch: 'Mismatch',
  certHostValidityExpired: 'Expired',
  certHostValidityNotYetValid: 'Not valid yet',

  policyInternetTitle: 'Internet use',
  policyInternetOff: 'Off',
  policyInternetOffLine1: 'No official service, public relays, marketplace or public updates',
  policyInternetOffLine2: 'Everything goes through your company’s network',
  policyRecoveryTitle: 'Who can recover team content',
  policyRecoveryMembersOnly: 'Members only',
  policyRecoveryMembersOnlyLine1: 'Only members’ devices can open team content',
  policyRecoveryMembersOnlyLine2: 'Not your company, not the server’s admins.',
  policyRecoveryTeamDecides: 'Each team decides',
  policyRecoveryTeamDecidesLine1: 'Teams can choose to let your company recover content',
  policyRecoveryTeamDecidesLine2: 'It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose.',
  policyPersonalNotIncludedTitle: 'Your own content isn’t included',
  policyPersonalNotIncludedBody: 'Your skills, prompts, memory and sessions never go up.',

  detailServerIdLabel: 'Server ID',
  detailIssuerLabel: 'Issuer',
  detailValidityLabel: 'Valid',
  detailFullFingerprintLabel: 'Full fingerprint (SHA-256)',
  detailSignInServiceLabel: 'Sign-in service',
  detailMinVersionLabel: 'Minimum version',
  detailReasonCodeLabel: 'Reason',

  dockReassuranceNote: 'Nothing about your account is sent until you confirm.',
  dockPrimaryTrustAndSignIn: 'Trust and sign in',
  dockPrimaryTrustNewCert: 'Trust new certificate',

  signInBrowserTitle: 'Sign in to your company account in your browser',
  signInBrowserBody: 'Your browser opened {login}. You’ll come back here when you’re done.',
  signInOpenBrowserAgain: 'Open browser again',
  signInBrowserErrorToggle: 'Seeing an error in your browser?',
  signInBrowserErrorHelp: 'Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again.',
  harmonySignInNotSupportedTitle: 'Company server saved',
  harmonySignInNotSupportedBody: 'The HarmonyOS app can’t sign in to company servers yet. Use a computer or another phone for now.',
  harmonySignInTryBrowserAnyway: 'Try in browser anyway',

  problemCertChangedTitle: '{server}’s certificate changed',
  problemCertChangedBody: 'Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.',
  problemCertChangedHint: 'Get the new fingerprint from IT. You can go on only if it matches.',
  problemCertPrevLabel: 'Fingerprint you trusted',
  problemCertNowLabel: 'Fingerprint received now',
  problemCertNewItLabel: 'New fingerprint from IT',
  problemHostMismatchTitle: 'This certificate isn’t for this address',
  problemHostMismatchBody: 'It’s issued to {certHost}, but you’re connecting to {host}. This may be the wrong server, so Yuyu Code stopped and sent nothing.',
  problemCertExpiredTitle: '{server}’s certificate has expired',
  problemCertExpiredBody: 'It expired on {date}. Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing.',
  problemCertNotValidYetTitle: '{server}’s certificate isn’t valid yet',
  problemCertNotValidYetBody: 'This device’s clock may be wrong. Check the date and time, then try again.',
  problemUpgradeTitle: 'Update Yuyu Code first',
  problemUpgradeBody: '{server} needs version {minimum} or later. This device has {current}. Your own computers and sessions aren’t affected.',
  problemUpgradeCompanyManaged: 'Your company manages updates on this device. Ask IT for the new version.',
  problemSettingsPausedTitle: '{server}’s settings need an update',
  problemSettingsPausedBody: 'To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it.',
  problemMissingFeatureTitle: 'This version is missing a safety feature your company requires',
  problemMissingFeatureBody: 'Update Yuyu Code, then try again.',
  problemDifferentServerTitle: '{host} is now a different server',
  problemDifferentServerBody: 'It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again.',
  problemOfflineServerTitle: 'Can’t connect to {server}',
  problemOfflineServerBody: 'Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.',
  problemServerErrorTitle: 'Something went wrong on {server}',
  problemServerErrorBody: 'It’s not on your side. Try again in a bit, and tell IT if it keeps happening.',

  welcomeCompanyServerTitle: 'Add company server…',
  welcomeCompanyServerSubtitle: 'Connect to your company’s server, staying off the internet',
  accountCompanyFallbackName: 'Company account',
  accountCompanyHeaderSubtitle: 'Company account on {server}',
  accountCompanySignInPrompt: 'Use your company account, in your browser.',
  accountCompanySignInButton: 'Sign in',
  accountCompanySignOutAction: 'Sign out of company account',
  accountCompanyExpiredTitle: 'Your {server} sign-in expired',
  accountCompanyExpiredBody: 'Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser.',
  accountCompanyDisabledTitle: 'Your {server} account is turned off',
  accountCompanyDisabledBody: 'Ask your company’s IT. Your own computers and sessions aren’t affected.',
  accountCompanyGroupNotAllowedTitle: 'Your account isn’t set up for {server} yet',
  accountCompanyGroupNotAllowedBody: 'Ask your company’s IT to add you to an allowed group, then try again.',
  accountCompanyProviderFailedBody: 'Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening.',
  accountCompanySessionMinutes: 'Sign-in stays active for about {minutes} min',
  accountCompanyAdminBadge: 'Admin',
  disabledUpdatesText: 'Your company manages updates.',
  disabledRelayText: 'Official relays aren’t used on {server}.',
  disabledMarketplaceText: 'Company servers stay off the internet, so the marketplace isn’t available. Ask IT for plugins or skills.',
};

export function yuyuInstanceCopy(language: string): YuyuInstanceCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function formatInstanceTemplate(template: string, key: string, value: string): string {
  return template.replace(`{${key}}`, value);
}

/** Splits a 64-hex SHA-256 fingerprint into 16 four-character groups for accessible group-by-group rendering. */
export function fingerprintHexGroups(hex: string): string[] {
  const clean = hex.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return groups;
}

/** Formats fingerprint groups into rows (4 groups/row on phones, 8 groups/row on wide screens per y1-journeys §3 & §12). */
export function fingerprintGroupRows(hex: string, groupsPerRow: number): string[][] {
  const groups = fingerprintHexGroups(hex);
  const perRow = Math.max(1, groupsPerRow);
  const rows: string[][] = [];
  for (let i = 0; i < groups.length; i += perRow) {
    rows.push(groups.slice(i, i + perRow));
  }
  return rows;
}
