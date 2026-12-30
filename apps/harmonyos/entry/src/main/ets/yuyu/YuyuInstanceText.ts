// HarmonyOS copy for multi-instance server switching, full-page certificate verification,
// and client policy enforcement. Plain user-facing wording with zero internal jargon.
// Pure TypeScript with zero @yuyu/kit imports so Node tests and ArkTS both load it cleanly.

export interface YuyuInstanceCopy {
  // Switcher & Teams group
  teamsGroupTitle: string;
  serverSectionTitle: string;
  serverSwitcherTitle: string;
  serverOfficialName: string;
  serverOfficialShort: string;
  shortcutOfficialOnly: string;
  serverOfficialSubtitle: string;
  serverSwitchBackSubtitle: string;
  serverAddCompanyAction: string;
  serverStatusNoTeams: string;
  serverStatusOneTeam: string;
  serverStatusTeams: string;
  serverStatusSignedOut: string;
  serverStatusConnecting: string;
  serverStatusOffline: string;
  serverStatusSignInExpired: string;
  serverStatusNoAccess: string;
  serverStatusUnconfirmed: string;
  serverStatusDeviceOffline: string;
  serverStatusCertChanged: string;
  serverStatusUpgradeRequired: string;
  serverStatusAccountDisabled: string;
  serverStatusGroupNotAllowed: string;
  serverStatusSignInFailed: string;
  serverStatusSettingsPaused: string;
  serverEmptyCompanyTitle: string;
  serverEmptyCompanyBody: string;
  serverManagedOnlyHint: string;
  serverManagedAddHint: string;
  serverManagedAddComputerHint: string;
  serverVerifyCertAction: string;
  serverRemoveAction: string;
  serverRemoveDialogTitle: string;
  serverRemoveDialogMessage: string;
  serverRemoveConfirm: string;
  serverCancel: string;
  serverCertCheckedPrefix: string;

  // Step 1: Enter Address
  addServerPageTitle: string;
  reverifyTitle: string;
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
  actionScanQr: string;
  actionNext: string;
  actionConnecting: string;
  actionTryAgain: string;
  actionSignInAgain: string;
  actionSignInNow: string;
  actionCheckAgain: string;
  actionCheckUpdates: string;
  actionBackToMyComputer: string;
  actionOpenServer: string;
  actionNotNow: string;
  actionCopyDetails: string;
  actionCopied: string;
  actionShowDetails: string;
  actionHideDetails: string;
  actionDone: string;

  // Step 1 loading, slow response, and plain errors
  step1DockNote: string;
  loadingConnectingTo: string;
  loadingStillWaiting: string;
  errorNotUrl: string;
  errorHasPath: string;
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
  errorTeamUnavailable: string;
  errorManagedLock: string;
  errorLimitReached: string;
  errorCameraPermission: string;
  errorScanUnavailable: string;
  errorClipboardEmpty: string;

  // Step 2: Verify Server & Certificate
  serverCardTitle: string;
  serverCompanyLabel: string;
  serverNameNoteFingerprint: string;
  serverNameNoteTrusted: string;
  serverSignInValue: string;
  serverSignInSeparateNote: string;

  certCardTitle: string;
  certSelfSignedNote: string;
  certSystemTrustedTitle: string;
  certSystemTrustedNote: string;
  certUnchangedTitle: string;
  certUnchangedBody: string;
  certFingerprintFromServer: string;
  certItFingerprintLabel: string;
  certItFingerprintPlaceholder: string;
  certItFingerprintHelper: string;
  certMatchOk: string;
  certMatchMismatch: string;
  certMatchMismatchHint: string;
  certMatchInvalid: string;
  certCopiedFromPage: string;
  certSourcePasted: string;
  certSourceScanned: string;
  certNoFingerprintToggle: string;
  certNoFingerprintAnswer: string;
  certHostValidityLabel: string;
  certHostValiditySummary: string;
  certHostValidityOk: string;

  // Policy cards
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

  // Collapsible Details
  detailServerIdLabel: string;
  detailIssuerLabel: string;
  detailValidityLabel: string;
  detailFullFingerprintLabel: string;
  detailSignInServiceLabel: string;
  detailMinVersionLabel: string;
  detailReasonCodeLabel: string;

  // Sticky dock
  dockReassuranceNote: string;
  dockBrowserNote: string;
  dockPrimaryTrustAndSignIn: string;
  dockPrimaryTrustNewCert: string;

  // Step 3: Browser Sign-in
  signInPageTitle: string;
  signInBrowserTitle: string;
  signInBrowserBody: string;
  signInSwitchReassurance: string;
  signInOpenBrowserAgain: string;
  signInBrowserErrorToggle: string;
  signInBrowserErrorHelp: string;
  signInCancelledTitle: string;
  signInCancelledBody: string;
  signInTimedOutTitle: string;
  signInTimedOutBody: string;
  signInFailedTitle: string;
  signInServerRejectedBody: string;
  signInWrongServerTitle: string;
  signInWrongServerBody: string;
  signInNotNow: string;
  signInBrowserOpenFailedTitle: string;
  signInBrowserOpenFailedBody: string;
  actionCopySignInLink: string;
  publicLinkBlockedToast: string;
  actionCopyLink: string;

  // Full-page problem states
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
  problemCertUnreadableTitle: string;
  problemCertUnreadableBody: string;
  problemUpgradeTitle: string;
  problemUpgradeBody: string;
  problemUpgradeCompanyManaged: string;
  problemSettingsPausedTitle: string;
  problemSettingsPausedBody: string;
  problemMissingFeatureTitle: string;
  problemMissingFeatureBody: string;
  problemDifferentServerTitle: string;
  problemDifferentServerBody: string;
  problemDeviceOfflineTitle: string;
  problemDeviceOfflineBody: string;
  problemOfflineServerTitle: string;
  problemOfflineServerBody: string;
  problemOfflineLastConnectedPrefix: string;
  problemOfflineKeepsTrying: string;
  problemServerErrorTitle: string;
  problemServerErrorBody: string;

  // Company Home, Welcome, Account, Settings & Disabled public features
  companyHomeEmptyTitle: string;
  companyHomeEmptyBody: string;
  companyHomeEmptyNote: string;
  welcomeCompanyServerTitle: string;
  accountCompanyFallbackName: string;
  accountCompanyHeaderSubtitle: string;
  accountCompanySignInTitle: string;
  accountCompanySignInPrompt: string;
  accountCompanySignInButton: string;
  accountCompanySignOutAction: string;
  accountCompanyExpiredTitle: string;
  accountCompanyExpiredBody: string;
  accountCompanyNoAccessTitle: string;
  accountCompanyNoAccessBody: string;
  accountCompanyForSafetyTitle: string;
  accountCompanyForSafetyBody: string;
  accountCompanyElsewhereTitle: string;
  accountCompanyElsewhereBody: string;
  accountCompanyByAdminTitle: string;
  accountCompanyByAdminBody: string;
  accountCompanyUnconfirmedTitle: string;
  accountCompanyUnconfirmedBody: string;
  accountCompanyEndsSoon: string;
  accountCompanyDisabledTitle: string;
  accountCompanyDisabledBody: string;
  accountCompanyGroupNotAllowedTitle: string;
  accountCompanyGroupNotAllowedBody: string;
  accountCompanyProviderFailedBody: string;
  accountCompanyAdminBadge: string;
  disabledUpdatesText: string;
  disabledRelayText: string;
  disabledMarketplaceText: string;
  managedRelayOff: string;
  ownRelayDenied: string;
  managedMarketplaceOff: string;
  managedSharingOff: string;
  managedCloudSyncOff: string;

  // Shown instead of the app while no server may be used
  gateChooseTitle: string;
  gateChooseBody: string;
  gateChooseHint: string;
  gateCompanyTitle: string;
  gateCompanyFilledIn: string;
  gateCompanyAddBody: string;
  gateUnreadableTitle: string;
  gateUnreadableBody: string;
  gateExpiredTitle: string;
  gateVersionBody: string;
}

const ZH: YuyuInstanceCopy = {
  teamsGroupTitle: '团队',
  serverSectionTitle: '服务器',
  serverSwitcherTitle: '服务器',
  serverOfficialName: '鱼鱼 Code 官方服务',
  serverOfficialShort: '官方服务',
  shortcutOfficialOnly: '桌面快捷方式仅支持官方服务。请先从公司服务器切回官方服务，再点一次。',
  serverOfficialSubtitle: '你自己的电脑和会话',
  serverSwitchBackSubtitle: '切回去就能用',
  serverAddCompanyAction: '添加公司服务器…',
  serverStatusNoTeams: '公司服务器 · 还没有团队',
  serverStatusOneTeam: '公司服务器 · 1 个团队',
  serverStatusTeams: '公司服务器 · {count} 个团队',
  serverStatusSignedOut: '公司服务器 · 没登录',
  serverStatusConnecting: '正在连接…',
  serverStatusOffline: '连不上',
  serverStatusSignInExpired: '要重新登录',
  serverStatusNoAccess: '不能再用了',
  serverStatusUnconfirmed: '没法确认登录',
  serverStatusDeviceOffline: '这台设备没联网',
  serverStatusCertChanged: '证书变了，要重新核对',
  serverStatusUpgradeRequired: '要先更新鱼鱼 Code',
  serverStatusAccountDisabled: '账号停用了',
  serverStatusGroupNotAllowed: '还没开通鱼鱼 Code',
  serverStatusSignInFailed: '登录没完成',
  serverStatusSettingsPaused: '公司的安全设置要更新',
  serverEmptyCompanyTitle: '还没有添加公司服务器',
  serverEmptyCompanyBody: '拿到公司 IT 给的地址或二维码后，可以在这里添加。',
  serverManagedOnlyHint: '公司管理的设备，只能用{server}',
  serverManagedAddHint: '这台设备只能用{server}',
  serverManagedAddComputerHint: '公司管理的设备不能添加电脑',
  serverVerifyCertAction: '核对证书',
  serverRemoveAction: '移除这台服务器…',
  serverRemoveDialogTitle: '移除{server}？',
  serverRemoveDialogMessage: '这台手机会清除该服务器的证书、登录和团队密钥。移除当前服务器时，本机会向它请求从该服务器上的所有团队中注销。重新加入可能需要团队恢复码。',
  serverRemoveConfirm: '移除',
  serverCancel: '取消',
  serverCertCheckedPrefix: '证书：已核对 · {date}',

  addServerPageTitle: '添加公司服务器',
  reverifyTitle: '核对证书',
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
  actionScanQr: '扫码',
  actionNext: '下一步',
  actionConnecting: '正在连接…',
  actionTryAgain: '再试一次',
  actionSignInAgain: '重新登录',
  actionSignInNow: '现在登录',
  actionCheckAgain: '再检查一次',
  actionCheckUpdates: '检查更新',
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
  errorHasPath: '只填服务器地址就行，不要带后面的路径，比如 https://yuyu.example.com',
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
  errorTeamUnavailable: '找不到这个团队或服务器，请重新选择。',
  errorManagedLock: '这台设备由公司管理，只能用公司的服务器。',
  errorLimitReached: '最多能加 31 台公司服务器。先移除一台不用的，再添加。',
  errorCameraPermission: '没有相机权限。可以粘贴 IT 发来的配置文字。',
  errorScanUnavailable: '这台设备用不了扫码，可以粘贴 IT 发来的配置文字。',
  errorClipboardEmpty: '剪贴板里没有内容。',

  serverCardTitle: '服务器',
  serverCompanyLabel: '公司',
  serverNameNoteFingerprint: '这个名字是服务器自己写的，指纹一样才算数。',
  serverNameNoteTrusted: '这个名字是服务器自己写的，请认准上面的地址。',
  serverSignInValue: '公司账号，在浏览器里登录',
  serverSignInSeparateNote: '和鱼鱼 Code 账号是两回事。',

  certCardTitle: '核对证书',
  certSelfSignedNote: '这台服务器用的是公司自己的证书，这台设备还不认识。核对一次，确认连的是公司那台，不是别人冒充的。',
  certSystemTrustedTitle: '这台设备信任这张证书',
  certSystemTrustedNote: '由{issuer}签发，{date}到期。',
  certUnchangedTitle: '证书没变',
  certUnchangedBody: '{checked}核对过，{expiry}到期。',
  certFingerprintFromServer: '服务器给出的指纹',
  certItFingerprintLabel: 'IT 给你的指纹',
  certItFingerprintPlaceholder: '粘贴 IT 给的指纹',
  certItFingerprintHelper: '当面、电话或工单里拿，别从这个页面复制。',
  certMatchOk: '两边一样',
  certMatchMismatch: '不一样',
  certMatchMismatchHint: '不一样就别继续，可能连错了服务器。找 IT 确认。',
  certMatchInvalid: '格式不对',
  certCopiedFromPage: '这是这个页面上的指纹，要用 IT 给你的那串。',
  certSourcePasted: '来自你粘贴的内容',
  certSourceScanned: '来自你扫的二维码',
  certNoFingerprintToggle: '没有指纹？',
  certNoFingerprintAnswer: '找公司 IT 要。没核对过的服务器，鱼鱼 Code 不会信任。',
  certHostValidityLabel: '域名和有效期',
  certHostValiditySummary: '签给{host}，{date}到期。',
  certHostValidityOk: '对得上',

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
  dockBrowserNote: '如果浏览器说这个网站不安全，是这台设备还没装公司的证书。别点继续访问，找 IT 装好再来。',
  dockPrimaryTrustAndSignIn: '信任这台，去登录',
  dockPrimaryTrustNewCert: '信任新证书，继续',

  signInPageTitle: '登录',
  signInBrowserTitle: '在浏览器里登录公司账号',
  signInBrowserBody: '浏览器打开了 {login}。登录完会自动回到这里。',
  signInSwitchReassurance: '登录后会切到{server}。你自己的电脑照常运行，随时能切回来。',
  signInOpenBrowserAgain: '重新打开浏览器',
  signInBrowserErrorToggle: '浏览器里显示出错了？',
  signInBrowserErrorHelp: '常见原因是公司账号还没开通鱼鱼 Code，或者被停用了。找 IT 处理好再试。',
  signInCancelledTitle: '已取消登录',
  signInCancelledBody: '你取消了这次登录。随时可以再试一次。',
  signInTimedOutTitle: '登录没完成',
  signInTimedOutBody: '等了 10 分钟，没等到浏览器回来。',
  signInFailedTitle: '登录没完成',
  signInServerRejectedBody: '{server}没收下这次登录。再试一次，还不行就找 IT。',
  signInWrongServerTitle: '没登录成功',
  signInWrongServerBody: '再试一次。',
  signInNotNow: '先不登录',
  signInBrowserOpenFailedTitle: '打不开浏览器',
  signInBrowserOpenFailedBody: '把这个地址复制到浏览器里打开。',
  actionCopySignInLink: '复制地址',
  publicLinkBlockedToast: '这是公网链接，没有自动打开。',
  actionCopyLink: '复制链接',

  problemCertChangedTitle: '{server}的证书变了',
  problemCertChangedBody: '可能是公司换了证书，也可能有人冒充。已经停下，没有发送你的账号。',
  problemCertChangedHint: '找 IT 要新的指纹，两边一样才能继续。',
  problemCertPrevLabel: '上次信任的指纹',
  problemCertNowLabel: '这次收到的指纹',
  problemCertNewItLabel: 'IT 给你的新指纹',
  problemHostMismatchTitle: '这张证书不是给这个地址的',
  problemHostMismatchBody: '证书签给 {certHost}，你连的是 {host}。可能连错了服务器，已经停下，什么都没发送。',
  problemCertExpiredTitle: '{server}的证书过期了',
  problemCertExpiredBody: '{date}到期。请 IT 换一张新证书，换好再试。已经停下，什么都没发送。',
  problemCertNotValidYetTitle: '{server}的证书还没生效',
  problemCertNotValidYetBody: '可能是这台设备的时间不对。看看系统时间，再试一次。',
  problemCertUnreadableTitle: '读不懂这张证书',
  problemCertUnreadableBody: '鱼鱼 Code 读不懂这台服务器的证书，已经停下，什么都没发送。',
  problemUpgradeTitle: '先更新鱼鱼 Code',
  problemUpgradeBody: '{server}要求 {minimum} 或更新的版本，这台设备是 {current}。你自己的电脑和会话不受影响。',
  problemUpgradeCompanyManaged: '这台设备的更新由公司管理，找 IT 装新版本。',
  problemSettingsPausedTitle: '{server}的安全设置要更新',
  problemSettingsPausedBody: '为了安全，团队相关的操作先停下了。你自己的电脑和会话照常能用。找 IT 处理。',
  problemMissingFeatureTitle: '这个版本缺一项公司要求的安全功能',
  problemMissingFeatureBody: '更新鱼鱼 Code 后再试。',
  problemDifferentServerTitle: '{host}上换了一台服务器',
  problemDifferentServerBody: '和你信任的那台不是同一台，已经停下，什么都没发送。找 IT 确认后，移除再重新添加。',
  problemDeviceOfflineTitle: '这台设备没联网',
  problemDeviceOfflineBody: '连上网络后，会自动重连{server}。',
  problemOfflineServerTitle: '连不上{server}',
  problemOfflineServerBody: '看看是不是连着公司内网或 VPN。连不上的时候，鱼鱼 Code 不会改走公网。',
  problemOfflineLastConnectedPrefix: '上次连上是{ago}。',
  problemOfflineKeepsTrying: '会自己隔一会儿再试。',
  problemServerErrorTitle: '{server}出了点问题',
  problemServerErrorBody: '不是你这边的事。过一会儿再试；一直这样就找 IT。',

  companyHomeEmptyTitle: '这里还没有你的团队',
  companyHomeEmptyBody: '手机版还不能加入团队，收到邀请后先在电脑上打开。',
  companyHomeEmptyNote: '你自己的电脑照常运行，切回去就能看到。在这边时收不到它们的通知。',
  welcomeCompanyServerTitle: '添加公司服务器…',
  accountCompanyFallbackName: '公司账号',
  accountCompanyHeaderSubtitle: '{server}的公司账号',
  accountCompanySignInTitle: '登录{server}',
  accountCompanySignInPrompt: '用公司账号在浏览器里登录。',
  accountCompanySignInButton: '登录',
  accountCompanySignOutAction: '退出公司账号',
  accountCompanyExpiredTitle: '{server}的登录过期了',
  accountCompanyExpiredBody: '公司要求隔一阵重新登录。点「登录」，在浏览器里确认一下。',
  accountCompanyNoAccessTitle: '你的公司账号不能再用{server}了',
  accountCompanyNoAccessBody: '可能是部门或权限变了，找公司 IT 问问。你自己的电脑和会话不受影响。',
  accountCompanyForSafetyTitle: '为了安全，这台设备退出了{server}',
  accountCompanyForSafetyBody: '多半是续登录时网络断了。重新登录就能接着用；老是这样就告诉公司 IT。',
  accountCompanyElsewhereTitle: '这台设备已经退出{server}',
  accountCompanyElsewhereBody: '是从你的另一台设备上退的。要接着用，重新登录。不是你退的，就告诉公司 IT。',
  accountCompanyByAdminTitle: '管理员让你退出了{server}',
  accountCompanyByAdminBody: '要接着用，重新登录。不清楚原因就问公司 IT。',
  accountCompanyUnconfirmedTitle: '暂时没法确认你的登录',
  accountCompanyUnconfirmedBody: '{server}连不上公司的登录服务。会自己隔一会儿再试，不用重新登录。',
  accountCompanyEndsSoon: '{time} 要重新登录{server}',
  accountCompanyDisabledTitle: '你在{server}的账号停用了',
  accountCompanyDisabledBody: '找公司 IT 问问。你自己的电脑和会话不受影响。',
  accountCompanyGroupNotAllowedTitle: '你的公司账号还没开通鱼鱼 Code',
  accountCompanyGroupNotAllowedBody: '找 IT 给你的账号开通，再试一次。',
  accountCompanyProviderFailedBody: '公司登录服务没能完成验证。过一会儿再试，一直这样就找 IT。',
  accountCompanyAdminBadge: '服务器管理员',
  disabledUpdatesText: '更新由公司管理。',
  disabledRelayText: '在{server}里不走官方中继。',
  disabledMarketplaceText: '公司服务器不连公网，这里用不了市场。要装插件或技能，找公司 IT。',
  managedRelayOff: '公司关掉了官方中继。',
  ownRelayDenied: '公司没有允许这个中继。',
  managedMarketplaceOff: '公司关掉了市场。要装插件或技能，找公司 IT。',
  managedSharingOff: '公司关掉了公开分享。已经分享出去的，还能在这里取消。',
  managedCloudSyncOff: '公司关掉了云同步。',

  gateChooseTitle: '读不到保存的服务器',
  gateChooseBody: '为了安全，选好服务器之前什么都不连。你自己的电脑和登录都还在。',
  gateChooseHint: '没看到你公司的服务器？重新添加就行，要再核对一次证书。',
  gateCompanyTitle: '连接公司服务器',
  gateCompanyFilledIn: '公司已经替你填好了。',
  gateCompanyAddBody: '这台设备由公司管理，只能用公司的服务器。用 IT 给的地址添加。',
  gateUnreadableTitle: '读不到这台设备的公司设置',
  gateUnreadableBody: '为了安全，现在什么都不连。找 IT 检查这台设备。',
  gateExpiredTitle: '这台设备的公司设置过期了',
  gateVersionBody: '公司要求 {minimum} 或更新的版本，这台设备是 {current}。',
};

const EN: YuyuInstanceCopy = {
  teamsGroupTitle: 'Teams',
  serverSectionTitle: 'Server',
  serverSwitcherTitle: 'Servers',
  serverOfficialName: 'Yuyu Code official service',
  serverOfficialShort: 'Official service',
  shortcutOfficialOnly: 'Shortcuts only work on the official service. Switch back from the company server and try again.',
  serverOfficialSubtitle: 'Your own computers and sessions',
  serverSwitchBackSubtitle: 'Switch back to use it',
  serverAddCompanyAction: 'Add company server…',
  serverStatusNoTeams: 'Company server · No teams yet',
  serverStatusOneTeam: 'Company server · 1 team',
  serverStatusTeams: 'Company server · {count} teams',
  serverStatusSignedOut: 'Company server · Not signed in',
  serverStatusConnecting: 'Connecting…',
  serverStatusOffline: 'Can’t connect',
  serverStatusSignInExpired: 'Sign in again',
  serverStatusNoAccess: 'No access',
  serverStatusUnconfirmed: 'Can’t confirm sign-in',
  serverStatusDeviceOffline: 'This device is offline',
  serverStatusCertChanged: 'Certificate changed · Check again',
  serverStatusUpgradeRequired: 'Update Yuyu Code first',
  serverStatusAccountDisabled: 'Account turned off',
  serverStatusGroupNotAllowed: 'Not set up for Yuyu Code',
  serverStatusSignInFailed: 'Sign-in didn’t finish',
  serverStatusSettingsPaused: 'Company settings need an update',
  serverEmptyCompanyTitle: 'No company servers added yet',
  serverEmptyCompanyBody: 'Add one using the address or QR code from your company’s IT.',
  serverManagedOnlyHint: 'Managed by your company · {server} only',
  serverManagedAddHint: 'This device can only use {server}',
  serverManagedAddComputerHint: 'Your company doesn’t allow adding computers here',
  serverVerifyCertAction: 'Check certificate',
  serverRemoveAction: 'Remove this server…',
  serverRemoveDialogTitle: 'Remove {server}?',
  serverRemoveDialogMessage: 'This phone clears the server’s certificate, sign-in and team keys. Removing the current server requests that this phone be revoked from every team on that server. You may need a team recovery code to rejoin.',
  serverRemoveConfirm: 'Remove',
  serverCancel: 'Cancel',
  serverCertCheckedPrefix: 'Certificate: Checked · {date}',

  addServerPageTitle: 'Add company server',
  reverifyTitle: 'Check certificate',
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
  actionScanQr: 'Scan QR',
  actionNext: 'Next',
  actionConnecting: 'Connecting…',
  actionTryAgain: 'Try again',
  actionSignInAgain: 'Sign in again',
  actionSignInNow: 'Sign in now',
  actionCheckAgain: 'Check again',
  actionCheckUpdates: 'Check for updates',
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
  errorHasPath: 'Enter only the server address without a path, like https://yuyu.example.com',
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
  errorTeamUnavailable: 'This team or server is no longer available. Choose another one.',
  errorManagedLock: 'This device is managed by your company and can only use its company server.',
  errorLimitReached: 'You can add up to 31 company servers. Remove one you don’t use, then try again.',
  errorCameraPermission: 'No camera access. You can paste the setup text from IT instead.',
  errorScanUnavailable: 'Camera scan isn’t available on this device. Paste the setup text from IT instead.',
  errorClipboardEmpty: 'Clipboard is empty.',

  serverCardTitle: 'Server',
  serverCompanyLabel: 'Company',
  serverNameNoteFingerprint: 'The server chose this name. It only counts once the fingerprints match.',
  serverNameNoteTrusted: 'The server chose this name. Go by the address above.',
  serverSignInValue: 'Company account, in your browser',
  serverSignInSeparateNote: 'Separate from your Yuyu Code account.',

  certCardTitle: 'Check the certificate',
  certSelfSignedNote: 'This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server.',
  certSystemTrustedTitle: 'Trusted by this device',
  certSystemTrustedNote: 'Issued by {issuer}, valid until {date}.',
  certUnchangedTitle: 'Certificate unchanged',
  certUnchangedBody: 'Checked on {checked}. Valid until {expiry}.',
  certFingerprintFromServer: 'Fingerprint from the server',
  certItFingerprintLabel: 'Fingerprint from IT',
  certItFingerprintPlaceholder: 'Paste the fingerprint from IT',
  certItFingerprintHelper: 'Get it in person, by phone or in a ticket, not from this page.',
  certMatchOk: 'They match',
  certMatchMismatch: 'They don’t match',
  certMatchMismatchHint: 'Don’t go on. This may not be your company’s server. Check with IT.',
  certMatchInvalid: 'Invalid format',
  certCopiedFromPage: 'That’s the fingerprint from this page. Use the one IT gave you.',
  certSourcePasted: 'From what you pasted',
  certSourceScanned: 'From the QR code you scanned',
  certNoFingerprintToggle: 'Don’t have a fingerprint?',
  certNoFingerprintAnswer: 'Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked.',
  certHostValidityLabel: 'Domain & validity',
  certHostValiditySummary: 'Issued to {host}, valid until {date}.',
  certHostValidityOk: 'OK',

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
  dockBrowserNote: 'If your browser says the site isn’t private, this device doesn’t have your company’s certificate yet. Don’t continue there. Ask IT to install it, then try again.',
  dockPrimaryTrustAndSignIn: 'Trust and sign in',
  dockPrimaryTrustNewCert: 'Trust new certificate',

  signInPageTitle: 'Sign in',
  signInBrowserTitle: 'Sign in to your company account in your browser',
  signInBrowserBody: 'Your browser opened {login}. You’ll come back here when you’re done.',
  signInSwitchReassurance: 'Signing in switches you to {server}. Your own computers keep running, and you can switch back any time.',
  signInOpenBrowserAgain: 'Open browser again',
  signInBrowserErrorToggle: 'Seeing an error in your browser?',
  signInBrowserErrorHelp: 'Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again.',
  signInCancelledTitle: 'Sign-in cancelled',
  signInCancelledBody: 'You cancelled sign-in. You can try again whenever you’re ready.',
  signInTimedOutTitle: 'Sign-in didn’t finish',
  signInTimedOutBody: 'Your browser didn’t come back within 10 minutes.',
  signInFailedTitle: 'Sign-in didn’t finish',
  signInServerRejectedBody: '{server} didn’t accept this sign-in. Try again, and ask IT if it keeps happening.',
  signInWrongServerTitle: 'Couldn’t sign in',
  signInWrongServerBody: 'Try again.',
  signInNotNow: 'Not now',
  signInBrowserOpenFailedTitle: 'Couldn’t open your browser',
  signInBrowserOpenFailedBody: 'Copy this address into your browser.',
  actionCopySignInLink: 'Copy address',
  publicLinkBlockedToast: 'This is a public link, so it wasn’t opened.',
  actionCopyLink: 'Copy link',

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
  problemCertUnreadableTitle: 'Couldn’t read this certificate',
  problemCertUnreadableBody: 'Yuyu Code couldn’t read the server’s certificate and stopped before sending anything.',
  problemUpgradeTitle: 'Update Yuyu Code first',
  problemUpgradeBody: '{server} needs version {minimum} or later. This device has {current}. Your own computers and sessions aren’t affected.',
  problemUpgradeCompanyManaged: 'Your company manages updates on this device. Ask IT for the new version.',
  problemSettingsPausedTitle: '{server}’s settings need an update',
  problemSettingsPausedBody: 'To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it.',
  problemMissingFeatureTitle: 'This version is missing a safety feature your company requires',
  problemMissingFeatureBody: 'Update Yuyu Code, then try again.',
  problemDifferentServerTitle: '{host} is now a different server',
  problemDifferentServerBody: 'It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again.',
  problemDeviceOfflineTitle: 'This device is offline',
  problemDeviceOfflineBody: 'It reconnects to {server} once you’re back online.',
  problemOfflineServerTitle: 'Can’t connect to {server}',
  problemOfflineServerBody: 'Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.',
  problemOfflineLastConnectedPrefix: 'Last connected {ago}. ',
  problemOfflineKeepsTrying: 'Keeps trying on its own.',
  problemServerErrorTitle: 'Something went wrong on {server}',
  problemServerErrorBody: 'It’s not on your side. Try again in a bit, and tell IT if it keeps happening.',

  companyHomeEmptyTitle: 'No teams here yet',
  companyHomeEmptyBody: 'You can’t join teams in the mobile app yet. Open invites on a computer for now.',
  companyHomeEmptyNote: 'Your own computers keep running. Switch back to see them. You won’t get their notifications here.',
  welcomeCompanyServerTitle: 'Add company server…',
  accountCompanyFallbackName: 'Company account',
  accountCompanyHeaderSubtitle: 'Company account on {server}',
  accountCompanySignInTitle: 'Sign in to {server}',
  accountCompanySignInPrompt: 'Use your company account, in your browser.',
  accountCompanySignInButton: 'Sign in',
  accountCompanySignOutAction: 'Sign out of company account',
  accountCompanyExpiredTitle: 'Your {server} sign-in expired',
  accountCompanyExpiredBody: 'Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser.',
  accountCompanyNoAccessTitle: 'Your company account can’t use {server} anymore',
  accountCompanyNoAccessBody: 'Your team or access may have changed. Ask your company’s IT. Your own computers and sessions aren’t affected.',
  accountCompanyForSafetyTitle: 'This device was signed out of {server} to stay safe',
  accountCompanyForSafetyBody: 'This usually means the connection dropped at a bad moment. Sign in to pick up where you left off, and tell IT if it keeps happening.',
  accountCompanyElsewhereTitle: 'This device was signed out of {server}',
  accountCompanyElsewhereBody: 'It was done from another of your devices. Sign in to keep using it. If that wasn’t you, tell your company’s IT.',
  accountCompanyByAdminTitle: 'An admin signed you out of {server}',
  accountCompanyByAdminBody: 'Sign in to keep using it. Ask your company’s IT if you’re not sure why.',
  accountCompanyUnconfirmedTitle: 'Can’t confirm your sign-in right now',
  accountCompanyUnconfirmedBody: '{server} can’t reach your company’s sign-in service. It keeps trying on its own, so you don’t need to sign in again.',
  accountCompanyEndsSoon: 'You’ll need to sign in to {server} again at {time}',
  accountCompanyDisabledTitle: 'Your {server} account is turned off',
  accountCompanyDisabledBody: 'Ask your company’s IT. Your own computers and sessions aren’t affected.',
  accountCompanyGroupNotAllowedTitle: 'Your company account isn’t set up for Yuyu Code',
  accountCompanyGroupNotAllowedBody: 'Ask IT to give your account access, then try again.',
  accountCompanyProviderFailedBody: 'Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening.',
  accountCompanyAdminBadge: 'Server admin',
  disabledUpdatesText: 'Your company manages updates.',
  disabledRelayText: 'Official relays aren’t used on {server}.',
  disabledMarketplaceText: 'Company servers stay off the internet, so the marketplace isn’t available. Ask IT for plugins or skills.',
  managedRelayOff: 'Your company has turned off official relays.',
  ownRelayDenied: 'Your company hasn’t allowed this relay.',
  managedMarketplaceOff: 'Your company has turned off the marketplace. Ask IT for plugins or skills.',
  managedSharingOff: 'Your company has turned off public sharing. You can still stop sharing what’s already out.',
  managedCloudSyncOff: 'Your company has turned off cloud sync.',

  gateChooseTitle: 'Can’t read your saved servers',
  gateChooseBody: 'To stay safe, nothing is connected until you choose a server. Your own computers and sign-in are still saved.',
  gateChooseHint: 'Don’t see your company’s server? Add it again. You’ll check its certificate once more.',
  gateCompanyTitle: 'Connect to your company server',
  gateCompanyFilledIn: 'Your company filled this in for you.',
  gateCompanyAddBody: 'This device is managed by your company and can only use its company server. Add it using the address from IT.',
  gateUnreadableTitle: 'Can’t read your company’s settings for this device',
  gateUnreadableBody: 'To stay safe, nothing is connected for now. Ask IT to check this device.',
  gateExpiredTitle: 'Your company’s settings for this device have expired',
  gateVersionBody: 'Your company needs version {minimum} or later. This device has {current}.',
};

export function yuyuInstanceCopy(language: string): YuyuInstanceCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

function isCjkCharCode(code: number): boolean {
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf);
}

function isAsciiWordCharCode(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a);
}

/** Puts a space between Chinese and what is filled in next to it, where that begins or ends in Latin letters. */
export function spacedBetween(before: string, value: string, after: string): string {
  if (value.length === 0) {
    return value;
  }
  const isPaddedBefore = before.length > 0 && isCjkCharCode(before.charCodeAt(before.length - 1)) &&
    isAsciiWordCharCode(value.charCodeAt(0));
  const isPaddedAfter = after.length > 0 && isCjkCharCode(after.charCodeAt(0)) &&
    isAsciiWordCharCode(value.charCodeAt(value.length - 1));
  return `${isPaddedBefore ? ' ' : ''}${value}${isPaddedAfter ? ' ' : ''}`;
}

export function formatInstanceTemplate(template: string, key: string, value: string): string {
  const token = `{${key}}`;
  const idx = template.indexOf(token);
  if (idx < 0) {
    return template;
  }
  const before = template.slice(0, idx);
  const after = template.slice(idx + token.length);
  return `${before}${spacedBetween(before, value, after)}${after}`;
}

/** Formats a relative "last connected" label such as "2 小时前" / "2 hr ago". */
export function formatRelativeConnectedAgo(
  lastConnectedAtMs: number,
  nowMs: number,
  language: string,
): string {
  if (!Number.isFinite(lastConnectedAtMs) || lastConnectedAtMs <= 0) {
    return '';
  }
  const zh = language.toLowerCase().startsWith('zh');
  const diffSec = Math.max(0, Math.floor((nowMs - lastConnectedAtMs) / 1000));
  if (diffSec < 60) {
    return zh ? '刚刚' : 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return zh ? `${diffMin} 分钟前` : `${diffMin} min ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return zh ? `${diffHr} 小时前` : `${diffHr} hr ago`;
  }
  const diffDays = Math.floor(diffHr / 24);
  return zh ? `${diffDays} 天前` : (diffDays === 1 ? '1 day ago' : `${diffDays} days ago`);
}

/** Formats offline server body copy, prepending "Last connected {ago}." when known. */
export function formatOfflineServerBody(
  lastConnectedAtMs: number,
  nowMs: number,
  language: string,
): string {
  const c = yuyuInstanceCopy(language);
  const ago = formatRelativeConnectedAgo(lastConnectedAtMs, nowMs, language);
  if (ago.length === 0) {
    return c.problemOfflineServerBody;
  }
  return `${formatInstanceTemplate(c.problemOfflineLastConnectedPrefix, 'ago', ago)}${c.problemOfflineServerBody}`;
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

/** Formats fingerprint groups into rows (4 groups/row on phones, 8 groups/row on wide screens). */
export function fingerprintGroupRows(hex: string, groupsPerRow: number): string[][] {
  const groups = fingerprintHexGroups(hex);
  const perRow = Math.max(1, groupsPerRow);
  const rows: string[][] = [];
  for (let i = 0; i < groups.length; i += perRow) {
    rows.push(groups.slice(i, i + perRow));
  }
  return rows;
}

/**
 * Returns 4 or 8 SHA-256 hex groups per row without overflowing narrow or foldable 3:2 split columns:
 * - Single-column layout (< 600 vp): 8 groups/row from 540 vp upward
 * - Wide 3:2 two-column layout (>= 600 vp): 8 groups/row only from 820 vp upward (left column wide enough)
 * - Larger text sizes (step >= 3): always 4 groups/row
 */
export function resolveFingerprintGroupsPerRow(windowWidthVp: number, textSizeIndex: number): number {
  if (textSizeIndex >= 3) {
    return 4;
  }
  if (windowWidthVp >= 600) {
    return windowWidthVp >= 820 ? 8 : 4;
  }
  return windowWidthVp >= 540 ? 8 : 4;
}

/** Stacks bottom dock buttons vertically on 320-360 vp narrow widths or large text scales so labels never ellipsize. */
export function shouldStackDockButtons(windowWidthVp: number, textSizeIndex: number): boolean {
  return windowWidthVp <= 360 || textSizeIndex >= 4;
}

export interface CompanyServerStatusInput {
  hasCertAlert: boolean;
  clientUpgradeRequired: boolean;
  policyBlocked: boolean;
  deviceOffline: boolean;
  serverReachability?: 'unknown' | 'reachable' | 'offline' | 'server_error';
  isActive: boolean;
  accountStatus: string;
  accountError: string;
  /** Why a sign-in that still stands gives no access for now. */
  accessTrouble?: string;
  lastConnectedAtMs?: number;
  nowMs?: number;
  /** How many teams on it are known, and whether it has said which there are. */
  teamCount?: number;
  teamsAnswer?: 'waiting' | 'told' | 'failed';
}

export interface CompanyServerStatusDisplay {
  text: string;
  isAlert: boolean;
  icon: 'alert' | 'shield-check';
}

/** Shared live status resolver used by both ComputerPickerSheet and InstanceServerPage. */
export function resolveCompanyServerStatus(
  input: CompanyServerStatusInput,
  language: string,
): CompanyServerStatusDisplay {
  const c = yuyuInstanceCopy(language);
  const count = input.teamCount ?? 0;
  const teams = count === 1 ? c.serverStatusOneTeam :
    formatInstanceTemplate(c.serverStatusTeams, 'count', String(count));
  if (input.hasCertAlert) {
    return { text: c.serverStatusCertChanged, isAlert: true, icon: 'alert' };
  }
  if (input.clientUpgradeRequired) {
    return { text: c.serverStatusUpgradeRequired, isAlert: true, icon: 'alert' };
  }
  if (input.policyBlocked) {
    return { text: c.serverStatusSettingsPaused, isAlert: true, icon: 'alert' };
  }
  if (input.deviceOffline) {
    return { text: c.serverStatusDeviceOffline, isAlert: false, icon: 'shield-check' };
  }
  if (input.isActive) {
    // Newer than what the last request of a page met, since a sign-in without access sends no other.
    const trouble = input.accessTrouble ?? '';
    if (trouble === 'client_upgrade_required') {
      return { text: c.serverStatusUpgradeRequired, isAlert: true, icon: 'alert' };
    }
    if (trouble === 'policy_blocked') {
      return { text: c.serverStatusSettingsPaused, isAlert: true, icon: 'alert' };
    }
    if (trouble === 'certificate_changed') {
      return { text: c.serverStatusConnecting, isAlert: false, icon: 'shield-check' };
    }
    if (trouble === 'sign_in_unconfirmed') {
      return { text: c.serverStatusUnconfirmed, isAlert: true, icon: 'alert' };
    }
    if (trouble === 'network' || (trouble.length === 0 && input.serverReachability === 'offline')) {
      const ago = formatRelativeConnectedAgo(
        input.lastConnectedAtMs ?? 0,
        input.nowMs ?? Date.now(),
        language,
      );
      return {
        text: ago.length > 0 ? `${c.serverStatusOffline} · ${ago}` : c.serverStatusOffline,
        isAlert: true,
        icon: 'alert',
      };
    }
    if (trouble.length > 0 || input.serverReachability === 'server_error') {
      return { text: c.serverStatusOffline, isAlert: true, icon: 'alert' };
    }
    if (input.accountStatus === 'signingIn') {
      return { text: c.serverStatusConnecting, isAlert: false, icon: 'shield-check' };
    }
    if (input.accountError === 'account_disabled') {
      return { text: c.serverStatusAccountDisabled, isAlert: true, icon: 'alert' };
    }
    if (input.accountError === 'group_not_allowed') {
      return { text: c.serverStatusGroupNotAllowed, isAlert: true, icon: 'alert' };
    }
    if (input.accountError === 'client_upgrade_required') {
      return { text: c.serverStatusUpgradeRequired, isAlert: true, icon: 'alert' };
    }
    if (input.accountError === 'no_access') {
      return { text: c.serverStatusNoAccess, isAlert: true, icon: 'alert' };
    }
    if (input.accountError === 'expired' || input.accountError === 'invalid_token' ||
      input.accountError === 'signed_out_for_safety' || input.accountError === 'signed_out_elsewhere' ||
      input.accountError === 'signed_out_by_admin') {
      return { text: c.serverStatusSignInExpired, isAlert: true, icon: 'alert' };
    }
    if (input.accountError === 'provider_failed' || input.accountError === 'service' ||
      input.accountError === 'wrong_server') {
      return { text: c.serverStatusSignInFailed, isAlert: true, icon: 'alert' };
    }
    if (input.accountStatus === 'signedIn') {
      if (count === 0 && input.teamsAnswer === 'failed') {
        return { text: c.serverStatusOffline, isAlert: true, icon: 'alert' };
      }
      const none = input.teamsAnswer === 'waiting' ? c.serverStatusConnecting : c.serverStatusNoTeams;
      return { text: count > 0 ? teams : none, isAlert: false, icon: 'shield-check' };
    }
  }
  // Leaving a company server signs out there.
  return { text: !input.isActive && count > 0 ? teams : c.serverStatusSignedOut, isAlert: false, icon: 'shield-check' };
}

export interface CompanyAccountPageInput {
  serverName: string;
  loginHost: string;
  hasCertAlert: boolean;
  clientUpgradeRequired: boolean;
  policyBlocked: boolean;
  accountStatus: string;
  accountError: string;
  hasProfile: boolean;
  minimumVersion: string;
  currentVersion: string;
  /** Why a sign-in that still stands gives no access for now. */
  accessTrouble?: string;
  /** When the server asks for the browser again whatever happens, or 0. */
  sessionEndsAtMs?: number;
  lastConnectedAtMs?: number;
  nowMs?: number;
  /** The user's own computers may be used on this device. */
  personalAllowed?: boolean;
}

export interface CompanyAccountPageView {
  isSignedIn: boolean;
  showSignOutButton: boolean;
  tone: 'normal' | 'warning' | 'danger' | 'progress';
  title: string;
  body: string;
  primaryActionKind: 'signIn' | 'cancelSignIn' | 'verifyCert' | 'retry' | 'leave' | 'none';
  primaryActionLabel: string;
  /** Set where signing in again helps, but something else helps first. */
  signInAgainLabel?: string;
  /** Set in the last hour of a sign-in, which goes on until then. */
  endsSoonText?: string;
}

const ENDS_SOON_MS = 60 * 60 * 1000;

function signInEndsSoonText(input: CompanyAccountPageInput, copy: YuyuInstanceCopy): string {
  const endsAt = input.sessionEndsAtMs ?? 0;
  const left = endsAt - (input.nowMs ?? Date.now());
  if (endsAt <= 0 || left <= 0 || left >= ENDS_SOON_MS) {
    return '';
  }
  const end = new Date(endsAt);
  const time = `${end.getHours().toString().padStart(2, '0')}:${end.getMinutes().toString().padStart(2, '0')}`;
  return formatInstanceTemplate(
    formatInstanceTemplate(copy.accountCompanyEndsSoon, 'time', time), 'server', input.serverName);
}

/** A sign-in that still stands and gives no access for now. It goes on by itself once it can. */
function resolveAccessTrouble(
  input: CompanyAccountPageInput,
  trouble: string,
  language: string,
): CompanyAccountPageView {
  const c = yuyuInstanceCopy(language);
  const view: CompanyAccountPageView = {
    isSignedIn: false,
    showSignOutButton: true,
    tone: 'danger',
    title: '',
    body: '',
    primaryActionKind: 'retry',
    primaryActionLabel: c.actionTryAgain,
  };
  switch (trouble) {
    case 'sign_in_unconfirmed':
      view.tone = 'warning';
      view.title = c.accountCompanyUnconfirmedTitle;
      view.body = formatInstanceTemplate(c.accountCompanyUnconfirmedBody, 'server', input.serverName);
      view.signInAgainLabel = c.actionSignInAgain;
      break;
    case 'network':
      view.title = formatInstanceTemplate(c.problemOfflineServerTitle, 'server', input.serverName);
      view.body = formatOfflineServerBody(input.lastConnectedAtMs ?? 0, input.nowMs ?? Date.now(), language);
      break;
    case 'certificate_changed':
      // The certificate has been checked since then, and the next try is on its way.
      view.tone = 'progress';
      view.title = c.serverStatusConnecting;
      view.primaryActionKind = 'none';
      view.primaryActionLabel = '';
      break;
    default:
      view.title = formatInstanceTemplate(c.problemServerErrorTitle, 'server', input.serverName);
      view.body = c.problemServerErrorBody;
      // In case the sign-in is over after all, in words this version does not know.
      view.signInAgainLabel = c.actionSignInAgain;
      break;
  }
  return view;
}

/** The title and the body for a sign-in that is over and can be made again, or nothing for another error. */
function endedSignInTexts(error: string, copy: YuyuInstanceCopy): string[] {
  switch (error) {
    case 'expired':
    case 'invalid_token':
      return [copy.accountCompanyExpiredTitle, copy.accountCompanyExpiredBody];
    case 'signed_out_for_safety':
      return [copy.accountCompanyForSafetyTitle, copy.accountCompanyForSafetyBody];
    case 'signed_out_elsewhere':
      return [copy.accountCompanyElsewhereTitle, copy.accountCompanyElsewhereBody];
    case 'signed_out_by_admin':
      return [copy.accountCompanyByAdminTitle, copy.accountCompanyByAdminBody];
    default:
      return [];
  }
}

/** Pure state model for AccountPage when the active server is a company self-hosted server. */
export function resolveCompanyAccountPageState(
  input: CompanyAccountPageInput,
  language: string,
): CompanyAccountPageView {
  const c = yuyuInstanceCopy(language);
  const signedInProfile = input.accountStatus === 'signedIn' && input.hasProfile;
  const trouble = signedInProfile ? input.accessTrouble ?? '' : '';
  if (input.hasCertAlert) {
    return {
      isSignedIn: false,
      showSignOutButton: signedInProfile,
      tone: 'danger',
      title: formatInstanceTemplate(c.problemCertChangedTitle, 'server', input.serverName),
      body: c.problemCertChangedBody,
      primaryActionKind: 'verifyCert',
      primaryActionLabel: c.serverVerifyCertAction,
    };
  }
  if (input.clientUpgradeRequired || input.accountError === 'client_upgrade_required' ||
    trouble === 'client_upgrade_required') {
    return {
      isSignedIn: false,
      showSignOutButton: signedInProfile,
      tone: 'warning',
      title: c.problemUpgradeTitle,
      body: formatInstanceTemplate(
        formatInstanceTemplate(
          formatInstanceTemplate(c.problemUpgradeBody, 'server', input.serverName),
          'minimum',
          input.minimumVersion,
        ),
        'current',
        input.currentVersion,
      ),
      primaryActionKind: 'verifyCert',
      primaryActionLabel: c.actionCheckAgain,
    };
  }
  if (input.policyBlocked || trouble === 'policy_blocked') {
    return {
      isSignedIn: false,
      showSignOutButton: signedInProfile,
      tone: 'warning',
      title: formatInstanceTemplate(c.problemSettingsPausedTitle, 'server', input.serverName),
      body: c.problemSettingsPausedBody,
      primaryActionKind: 'verifyCert',
      primaryActionLabel: c.actionCheckAgain,
    };
  }
  if (trouble.length > 0) {
    return resolveAccessTrouble(input, trouble, language);
  }
  if (signedInProfile) {
    return {
      isSignedIn: true,
      showSignOutButton: true,
      tone: 'normal',
      title: input.serverName,
      body: '',
      primaryActionKind: 'none',
      primaryActionLabel: '',
      endsSoonText: signInEndsSoonText(input, c),
    };
  }
  if (input.accountStatus === 'signingIn') {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'progress',
      title: c.signInBrowserTitle,
      body: formatInstanceTemplate(c.signInBrowserBody, 'login', input.loginHost),
      primaryActionKind: 'cancelSignIn',
      primaryActionLabel: c.serverCancel,
    };
  }
  if (input.accountError === 'account_disabled') {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'danger',
      title: formatInstanceTemplate(c.accountCompanyDisabledTitle, 'server', input.serverName),
      body: c.accountCompanyDisabledBody,
      primaryActionKind: 'none',
      primaryActionLabel: '',
    };
  }
  if (input.accountError === 'group_not_allowed') {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'danger',
      title: c.accountCompanyGroupNotAllowedTitle,
      body: c.accountCompanyGroupNotAllowedBody,
      primaryActionKind: 'signIn',
      primaryActionLabel: c.actionTryAgain,
    };
  }
  if (input.accountError === 'no_access') {
    const canLeave = input.personalAllowed === true;
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'danger',
      title: formatInstanceTemplate(c.accountCompanyNoAccessTitle, 'server', input.serverName),
      body: c.accountCompanyNoAccessBody,
      primaryActionKind: canLeave ? 'leave' : 'signIn',
      primaryActionLabel: canLeave ? c.actionBackToMyComputer : c.actionSignInAgain,
      signInAgainLabel: canLeave ? c.actionSignInAgain : '',
    };
  }
  const ended = endedSignInTexts(input.accountError, c);
  if (ended.length > 0) {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'warning',
      title: formatInstanceTemplate(ended[0], 'server', input.serverName),
      body: ended[1],
      primaryActionKind: 'signIn',
      primaryActionLabel: c.accountCompanySignInButton,
    };
  }
  if (input.accountError === 'wrong_server') {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'danger',
      title: c.signInWrongServerTitle,
      body: c.signInWrongServerBody,
      primaryActionKind: 'signIn',
      primaryActionLabel: c.actionTryAgain,
    };
  }
  if (input.accountError === 'provider_failed' || input.accountError === 'service') {
    return {
      isSignedIn: false,
      showSignOutButton: false,
      tone: 'danger',
      title: c.signInFailedTitle,
      body: input.accountError === 'provider_failed'
        ? c.accountCompanyProviderFailedBody
        : formatInstanceTemplate(c.signInServerRejectedBody, 'server', input.serverName),
      primaryActionKind: 'signIn',
      primaryActionLabel: c.actionTryAgain,
    };
  }
  return {
    isSignedIn: false,
    showSignOutButton: false,
    tone: 'normal',
    title: formatInstanceTemplate(c.accountCompanySignInTitle, 'server', input.serverName),
    body: c.accountCompanySignInPrompt,
    primaryActionKind: 'signIn',
    primaryActionLabel: c.accountCompanySignInButton,
  };
}

export interface Step3SignInInput {
  accountStatus: string;
  accountError: string;
  signInTimedOut: boolean;
  signInAttempted: boolean;
  /** The user's own computers may be used on this device. */
  personalAllowed: boolean;
  /** The app may look for a new version itself. */
  updatesAllowed: boolean;
  serverName: string;
  loginHost: string;
  minimumVersion: string;
  currentVersion: string;
  hasBrowserUrl: boolean;
  fallbackErrorMessage: string;
}

export type Step3PrimaryAction = 'openAgain' | 'tryAgain' | 'copyUrl' | 'checkUpdates' | 'backToMyComputer' | 'done';
export type Step3SecondaryAction = 'backToVerify' | 'notNow' | 'backToMyComputer' | 'tryAgain' | 'done' | 'none';

export interface Step3SignInViewModel {
  iconKind: 'dots' | 'warning' | 'danger' | 'neutral';
  title: string;
  body: string;
  reassuranceNote: string;
  bodyIsError: boolean;
  primaryAction: Step3PrimaryAction;
  primaryIsSecondaryStyle: boolean;
  primaryLabel: string;
  secondaryAction: Step3SecondaryAction;
  secondaryLabel: string;
  showCopyUrlButton: boolean;
  allowBrowserHelpToggle: boolean;
}

/** Pure state model for Step 3 browser sign-in, including cancellation, 10-min timeout, and callback errors. */
export function resolveStep3SignInView(
  input: Step3SignInInput,
  language: string,
): Step3SignInViewModel {
  const c = yuyuInstanceCopy(language);
  const switchNote = input.personalAllowed
    ? formatInstanceTemplate(c.signInSwitchReassurance, 'server', input.serverName)
    : '';
  if (input.signInTimedOut) {
    return {
      iconKind: 'warning',
      title: c.signInTimedOutTitle,
      body: c.signInTimedOutBody,
      reassuranceNote: '',
      bodyIsError: false,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: 'notNow',
      secondaryLabel: c.signInNotNow,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountStatus === 'signingIn') {
    return {
      iconKind: 'dots',
      title: c.signInBrowserTitle,
      body: formatInstanceTemplate(c.signInBrowserBody, 'login', input.loginHost),
      reassuranceNote: switchNote,
      bodyIsError: false,
      primaryAction: 'openAgain',
      primaryIsSecondaryStyle: true,
      primaryLabel: c.signInOpenBrowserAgain,
      secondaryAction: 'backToVerify',
      secondaryLabel: c.serverCancel,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: true,
    };
  }
  if (input.accountError === 'account_disabled') {
    return {
      iconKind: 'danger',
      title: formatInstanceTemplate(c.accountCompanyDisabledTitle, 'server', input.serverName),
      body: c.accountCompanyDisabledBody,
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: input.personalAllowed ? 'backToMyComputer' : 'done',
      primaryIsSecondaryStyle: false,
      primaryLabel: input.personalAllowed ? c.actionBackToMyComputer : c.actionDone,
      secondaryAction: 'none',
      secondaryLabel: '',
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'group_not_allowed') {
    return {
      iconKind: 'danger',
      title: c.accountCompanyGroupNotAllowedTitle,
      body: c.accountCompanyGroupNotAllowedBody,
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: input.personalAllowed ? 'backToMyComputer' : 'done',
      secondaryLabel: input.personalAllowed ? c.actionBackToMyComputer : c.actionDone,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'client_upgrade_required') {
    return {
      iconKind: 'warning',
      title: c.problemUpgradeTitle,
      body: formatInstanceTemplate(
        formatInstanceTemplate(
          formatInstanceTemplate(c.problemUpgradeBody, 'server', input.serverName),
          'minimum',
          input.minimumVersion,
        ),
        'current',
        input.currentVersion,
      ),
      reassuranceNote: input.updatesAllowed ? '' : c.problemUpgradeCompanyManaged,
      bodyIsError: false,
      primaryAction: input.updatesAllowed ? 'checkUpdates' : (input.personalAllowed ? 'backToMyComputer' : 'done'),
      primaryIsSecondaryStyle: false,
      primaryLabel: input.updatesAllowed
        ? c.actionCheckUpdates
        : (input.personalAllowed ? c.actionBackToMyComputer : c.actionDone),
      secondaryAction: input.updatesAllowed && input.personalAllowed ? 'backToMyComputer' : 'none',
      secondaryLabel: input.updatesAllowed && input.personalAllowed ? c.actionBackToMyComputer : '',
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'provider_failed') {
    return {
      iconKind: 'danger',
      title: c.signInFailedTitle,
      body: c.accountCompanyProviderFailedBody,
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: 'notNow',
      secondaryLabel: c.signInNotNow,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'service') {
    return {
      iconKind: 'danger',
      title: c.signInFailedTitle,
      body: formatInstanceTemplate(c.signInServerRejectedBody, 'server', input.serverName),
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: 'notNow',
      secondaryLabel: c.signInNotNow,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'browser') {
    return {
      iconKind: 'warning',
      title: c.signInBrowserOpenFailedTitle,
      body: c.signInBrowserOpenFailedBody,
      reassuranceNote: '',
      bodyIsError: false,
      primaryAction: input.hasBrowserUrl ? 'copyUrl' : 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: input.hasBrowserUrl ? c.actionCopySignInLink : c.actionTryAgain,
      secondaryAction: input.hasBrowserUrl ? 'tryAgain' : 'notNow',
      secondaryLabel: input.hasBrowserUrl ? c.actionTryAgain : c.signInNotNow,
      showCopyUrlButton: input.hasBrowserUrl,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError === 'wrong_server') {
    return {
      iconKind: 'danger',
      title: c.signInWrongServerTitle,
      body: c.signInWrongServerBody,
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: 'notNow',
      secondaryLabel: c.signInNotNow,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  if (input.accountError.length > 0) {
    return {
      iconKind: 'danger',
      title: c.signInFailedTitle,
      body: input.fallbackErrorMessage.length > 0 ? input.fallbackErrorMessage : c.problemServerErrorBody,
      reassuranceNote: '',
      bodyIsError: true,
      primaryAction: 'tryAgain',
      primaryIsSecondaryStyle: false,
      primaryLabel: c.actionTryAgain,
      secondaryAction: 'notNow',
      secondaryLabel: c.signInNotNow,
      showCopyUrlButton: false,
      allowBrowserHelpToggle: false,
    };
  }
  // signedOut with empty error after launching browser = user cancelled (access_denied / back from browser).
  // Never render a green success checkmark or stale "browser opened" copy here.
  return {
    iconKind: 'neutral',
    title: input.signInAttempted ? c.signInCancelledTitle : c.signInBrowserTitle,
    body: input.signInAttempted
      ? c.signInCancelledBody
      : formatInstanceTemplate(c.signInBrowserBody, 'login', input.loginHost),
    reassuranceNote: input.signInAttempted ? '' : switchNote,
    bodyIsError: false,
    primaryAction: 'tryAgain',
    primaryIsSecondaryStyle: false,
    primaryLabel: c.actionTryAgain,
    secondaryAction: 'backToVerify',
    secondaryLabel: c.serverCancel,
    showCopyUrlButton: false,
    allowBrowserHelpToggle: false,
  };
}
