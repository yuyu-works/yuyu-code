// Bilingual EN / Simplified Chinese strings for Workstream H6:
// Onboarding & Pairing (g13-system), Local Notifications (harmonyos#64),
// Bottom Navigation Dock (harmonyos#121), Adaptive Tablet/Foldable Shell (g14-tablet),
// Hardware Keyboard Shortcuts, Link Confirmation, and App Lock / Privacy Veil.

import type { AppLanguage } from './Strings';

export interface SystemTabletStrings {
  // Onboarding common
  onbStepOf: string;
  onbGetStarted: string;
  onbContinue: string;
  onbSkipForNow: string;
  onbDone: string;
  onbNotNow: string;
  onbTryAgain: string;
  onbCancel: string;
  onbBack: string;
  onbFreeBadge: string;
  onbWelcomeLead: string;
  onbFooterOpenSource: string;

  // Onboarding: Choose way (1 of 4 / 1 of 3)
  onbChooseTitle: string;
  onbChooseLead: string;
  onbWayAccountTitle: string;
  onbWayAccountDetail: string;
  onbWayAccountPtNetwork: string;
  onbWayAccountPtNotifs: string;
  onbWayAccountPtOneTap: string;
  onbWayAccountPtEncrypted: string;
  onbSignInMethodEmail: string;
  onbWayLocalTitle: string;
  onbWayLocalDetail: string;
  onbWayLocalPtLan: string;
  onbWayLocalPtScan: string;
  onbWayLocalPtNoAccount: string;
  onbWayLocalPtStaysLocal: string;

  // Onboarding: Sign in & Device limit (2 of 4)
  onbSignInTitle: string;
  onbSignInLead: string;
  onbContinueWithKettu: string;
  onbSignInSecureSheetNote: string;
  onbDeviceLimitTitle: string;
  onbDeviceLimitLead: string;
  onbDeviceLimitInfo: string;
  onbManageDevices: string;
  onbUseLocalInstead: string;

  // Onboarding: Computers & Install (3 of 4 / 3 of 3)
  onbAddComputersTitle: string;
  onbAddComputersLeadEmail: string;
  onbAddComputersLeadGeneric: string;
  onbScanCodeRowTitle: string;
  onbScanCodeRowNote: string;
  onbInstallRowTitle: string;
  onbInstallRowNote: string;
  onbInstallTitle: string;
  onbInstallLeadAccount: string;
  onbInstallLeadLocal: string;
  onbInstallStep1Prefix: string;
  onbInstallStep2Account: string;
  onbInstallStep2AccountEmail: string;
  onbInstallStep3Account: string;
  onbInstallStep2Local: string;
  onbInstallStep3Local: string;
  onbCopyLink: string;
  onbCopied: string;
  onbIveInstalledIt: string;
  onbNoKettuYet: string;
  onbAddDevicePath: string;
  onbServerPairHint: string;

  // Onboarding: Local network & Scan steps (Local 2 of 3, 3 of 3)
  onbLocalNetTitle: string;
  onbLocalNetLead: string;
  onbLocalNetFact1: string;
  onbLocalNetFact2: string;
  onbScanStepsTitle: string;
  onbScanStep1: string;
  onbScanStep2: string;
  onbScanStep3: string;
  onbScanCodeAction: string;
  onbEnterCodeManually: string;

  // Onboarding: Notifications step (4 of 4)
  onbNotifTitle: string;
  onbNotifLead: string;
  onbNotifRowRequestsTitle: string;
  onbNotifRowRequestsSub: string;
  onbNotifRowFinishedTitle: string;
  onbNotifRowFinishedSub: string;
  onbNotifRowErrorsTitle: string;
  onbNotifRowErrorsSub: string;
  onbNotifRowLiveTitle: string;
  onbNotifRowLiveSub: string;
  onbNotifFooterNote: string;
  onbNotifTurnOn: string;
  onbNotifDeniedNote: string;
  onbStarTitle: string;
  onbStarSub: string;
  onbStarButton: string;

  // Pairing sheet & Confirm / Failure / Added (g13-system)
  pairPathHint: string;
  pairConfirmTitle: string;
  pairConfirmDetailCode: string;
  pairConfirmDetailConnecting: string;
  pairConfirmWarning: string;
  pairWaitingComputer: string;
  pairConnectingComputer: string;
  pairCodesMatch: string;
  pairFactThisDevice: string;
  pairFactConnection: string;
  pairFactEncryption: string;
  pairFactEndToEnd: string;
  pairConnLocal: string;
  pairConnOfficialRelay: string;
  pairConnLocalOrRelay: string;
  pairFailUnreachableTag: string;
  pairFailUnreachableTitle: string;
  pairFailBulletLan: string;
  pairFailBulletRemoteOff: string;
  pairFailCodeExpiredTag: string;
  pairFailCodeExpiredTitle: string;
  pairFailCodeExpiredDetail: string;
  pairFailRejectedTag: string;
  pairFailRejectedTitle: string;
  pairFailRejectedDetail: string;
  pairFailDeviceLimitTag: string;
  pairFailDeviceLimitTitle: string;
  pairFailScanAgain: string;
  pairScanCameraDenied: string;
  pairScanInvalidQr: string;
  pairAddedTitle: string;
  pairAddedOneWayNote: string;
  pairStartUsing: string;

  // Notifications (g13-system, harmonyos#64)
  notifNeedsApproval: string;
  notifQuestion: string;
  notifTurnFinished: string;
  notifError: string;
  notifRoutineFinished: string;
  notifPlanLimit: string;
  notifPairingRequest: string;
  notifActionDeny: string;
  notifActionAllowOnce: string;
  notifActionOpen: string;
  notifActionReply: string;
  notifChoiceChanged: string;
  notifActionMute: string;
  notifActionOpenUsage: string;
  notifActionViewAll: string;
  notifNeedsYouCountOne: string;
  notifNeedYouCount: string;
  /** After a button of a notification whose request is gone. */
  notifRequestGone: string;
  notifHiddenBody: string;
  notifHiddenSummaryOne: string;
  notifHiddenSummary: string;
  notifAsksPrefix: string;
  notifReplyPlaceholder: string;
  notifPairingBody: string;

  // Link Confirmation
  linkConfirmTitle: string;
  linkLookalikeWarning: string;
  linkCopyUrl: string;
  linkCopied: string;
  linkOpenAction: string;
  linkCancelAction: string;

  // Adaptive Tablet & Foldable Shell (g14-tablet)
  shellToggleSidebar: string;
  shellOpenWorkbench: string;
  shellCloseWorkbench: string;
  shellWorkbenchTitle: string;
  shellDetailsTitle: string;
  shellHome: string;
  shellYou: string;
  shellOverview: string;
  shellSearch: string;
  shellNewSession: string;
  shellSelectSessionTitle: string;
  shellSelectSessionEmpty: string;
  shellSelectOverviewEmpty: string;
  shellWorkbenchEmpty: string;
  shellBotTabTasks: string;
  shellBotTabMemory: string;
  shellBotTabFiles: string;
  wbTileFiles: string;
  wbTileChanges: string;
  wbTileTerminal: string;
  wbTileBrowser: string;
  wbTileDevices: string;
  wbTileBoard: string;
  wbTileSubSessions: string;
  wbTileRequests: string;
  wbTileArtifacts: string;
  wbActionSideChat: string;
  wbActionOutline: string;
  wbActionFind: string;
  wbActionInfo: string;

  // Hardware Keyboard Shortcuts (g14-tablet/keys.html)
  shortcutsTitle: string;
  shortcutsGroupGeneral: string;
  shortcutsGroupTerminal: string;
  shortcutsGroupSessions: string;
  shortcutsGroupComposer: string;
  shortcutNewSession: string;
  shortcutSearch: string;
  shortcutYou: string;
  shortcutToggleSidebar: string;
  shortcutBack: string;
  shortcutThisList: string;
  shortcutCloseOrLeave: string;
  shortcutToggleTerminal: string;
  shortcutNewTerminal: string;
  shortcutAskSelection: string;
  shortcutPrevSession: string;
  shortcutNextSession: string;
  shortcutAnswerRequest: string;
  shortcutStopTurn: string;
  shortcutFindInSession: string;
  shortcutJumpToMessage: string;
  shortcutSend: string;
  shortcutSendNow: string;
  shortcutNewLine: string;
  shortcutFocusComposer: string;
  shortcutToggleSideChat: string;
  shortcutAddFiles: string;
  shortcutOpenAttachMenu: string;

  // App Lock & Multitasking Privacy Blur (g13-system/applock.html, recents.html)
  lockTapFace: string;
  lockTapFingerprint: string;
  lockTapBiometric: string;
  lockTapPin: string;
  lockTapGeneric: string;
  lockPrivacyProtected: string;
}

const EN_SYSTEM_TABLET: SystemTabletStrings = {
  onbStepOf: '{current} of {total}',
  onbGetStarted: 'Get started',
  onbContinue: 'Continue',
  onbSkipForNow: 'Skip for now',
  onbDone: 'Done',
  onbNotNow: 'Not now',
  onbTryAgain: 'Try again',
  onbCancel: 'Cancel',
  onbBack: 'Back',
  onbFreeBadge: 'Free',
  onbWelcomeLead: 'Claude Code, Codex and the other agents on your computers, wherever you are.',
  onbFooterOpenSource: 'Free and open source. Your code stays with you.',

  onbChooseTitle: 'How will you use Yuyu Code?',
  onbChooseLead: 'Your computers work the same either way. You can change this later in Settings.',
  onbWayAccountTitle: 'With a Yuyu Code account',
  onbWayAccountDetail: 'Reach your computers from any network.',
  onbWayAccountPtNetwork: 'Any network',
  onbWayAccountPtNotifs: 'Notifications',
  onbWayAccountPtOneTap: 'One-tap pairing',
  onbWayAccountPtEncrypted: 'End-to-end encrypted',
  onbSignInMethodEmail: 'Email code',
  onbWayLocalTitle: 'Local',
  onbWayLocalDetail: "Nothing goes through Yuyu Code's servers.",
  onbWayLocalPtLan: 'Same Wi-Fi or Tailscale',
  onbWayLocalPtScan: 'Scan to pair',
  onbWayLocalPtNoAccount: 'No account',
  onbWayLocalPtStaysLocal: 'Stays on your network',

  onbSignInTitle: 'Sign in to Yuyu Code',
  onbSignInLead: "Email, GitHub, Google or Apple. It's free, and signing in the first time makes your account.",
  onbContinueWithKettu: 'Continue with code.anzhiyu.com',
  onbSignInSecureSheetNote: 'Opens code.anzhiyu.com in a secure browser tab, then brings you back.',
  onbDeviceLimitTitle: 'All your devices are in use',
  onbDeviceLimitLead: "Your account has reached its signed-in device limit. Sign out a device you no longer use on code.anzhiyu.com, then try again.",
  onbDeviceLimitInfo: 'Signing out a device frees its place. Its computers stay paired, and it can sign in again later.',
  onbManageDevices: 'Manage devices on code.anzhiyu.com',
  onbUseLocalInstead: 'Use Local instead',

  onbAddComputersTitle: 'Add your computers',
  onbAddComputersLeadEmail: 'These are signed in to {email}. Pair the ones you want to reach from this device.',
  onbAddComputersLeadGeneric: 'These are signed in to your account. Pair the ones you want to reach from this device.',
  onbScanCodeRowTitle: 'Scan a pairing code',
  onbScanCodeRowNote: 'For a computer not on this account',
  onbInstallRowTitle: 'Get Yuyu Code on another computer',
  onbInstallRowNote: 'Mac, Windows or Linux',
  onbInstallTitle: 'Get Yuyu Code on your computer',
  onbInstallLeadAccount: 'Your agents run on your Mac, Windows or Linux computer. Install Yuyu Code there and it shows up here.',
  onbInstallLeadLocal: 'Your agents run on your Mac, Windows or Linux computer. Install Yuyu Code there, then scan the code it shows.',
  onbInstallStep1Prefix: 'On your computer, open code.anzhiyu.com/download',
  onbInstallStep2Account: 'Install it and sign in to the same account',
  onbInstallStep2AccountEmail: 'Install it and sign in as {email}',
  onbInstallStep3Account: 'It appears here by itself',
  onbInstallStep2Local: 'Install it, then open Settings › Remote access',
  onbInstallStep3Local: 'Choose Add device and scan the code it shows',
  onbCopyLink: 'Copy link',
  onbCopied: 'Copied',
  onbIveInstalledIt: "I've installed it",
  onbNoKettuYet: 'No Yuyu Code on your computer yet?',
  onbAddDevicePath: 'Settings › Remote access › Add device',
  onbServerPairHint: 'On a server, run yuyu pair',

  onbLocalNetTitle: 'Find your computer on this network',
  onbLocalNetLead: 'Yuyu Code talks to your computer directly over the same Wi-Fi or a VPN like Tailscale.',
  onbLocalNetFact1: 'Make sure this device and your computer share the same Wi-Fi or Tailscale network.',
  onbLocalNetFact2: 'Without an account there is no remote push; you see waiting requests while connected.',
  onbScanStepsTitle: 'Scan the code on your computer',
  onbScanStep1: 'In Yuyu Code on your computer, open Settings › Remote access',
  onbScanStep2: 'Choose Add device (on a server, run yuyu pair)',
  onbScanStep3: 'Scan the code it shows or paste the pairing link',
  onbScanCodeAction: 'Scan code',
  onbEnterCodeManually: 'Enter pairing code or link',

  onbNotifTitle: "Know when you're needed",
  onbNotifLead: "Yuyu Code notifies this device when an agent waits for you while it's open or connected.",
  onbNotifRowRequestsTitle: 'Requests that wait for you',
  onbNotifRowRequestsSub: 'Deny or allow once from the notification',
  onbNotifRowFinishedTitle: 'Finished turns',
  onbNotifRowFinishedSub: "When you aren't watching the session",
  onbNotifRowErrorsTitle: 'Errors',
  onbNotifRowErrorsSub: 'A turn or a routine failed',
  onbNotifRowLiveTitle: 'Live updates',
  onbNotifRowLiveSub: 'Waiting counts and running status in the shade',
  onbNotifFooterNote: 'Change notification preferences per computer anytime in Settings › Notifications.',
  onbNotifTurnOn: 'Turn on notifications',
  onbNotifDeniedNote: 'Notifications for Yuyu Code are off in System Settings.',
  onbStarTitle: 'Yuyu Code is free and open source',
  onbStarSub: 'A star on GitHub helps others find it.',
  onbStarButton: 'Star',

  pairPathHint: 'Settings › Remote access › Add device',
  pairConfirmTitle: 'Confirm on your computer',
  pairConfirmDetailCode: 'Check that Yuyu Code on your computer shows the same 6-digit code before adding this device.',
  pairConfirmDetailConnecting: 'Connecting to your computer. A 6-digit verification code will appear once connected.',
  pairConfirmWarning: 'Only tap Add on your computer if the codes match. If they differ, cancel now.',
  pairWaitingComputer: 'Waiting for your computer',
  pairConnectingComputer: 'Connecting to your computer…',
  pairCodesMatch: 'Codes match',
  pairFactThisDevice: 'This device',
  pairFactConnection: 'Connection',
  pairFactEncryption: 'Encryption',
  pairFactEndToEnd: 'End-to-end',
  pairConnLocal: 'Local network',
  pairConnOfficialRelay: 'Official relay',
  pairConnLocalOrRelay: 'Local network or Official relay',
  pairFailUnreachableTag: 'No connection in 15 s',
  pairFailUnreachableTitle: "Couldn't reach the computer",
  pairFailBulletLan: 'Not on the same local network or VPN',
  pairFailBulletRemoteOff: 'Remote access is off on the computer',
  pairFailCodeExpiredTag: 'Code expired or used',
  pairFailCodeExpiredTitle: 'This code no longer works',
  pairFailCodeExpiredDetail: 'Codes last 5 minutes and work for one device. Open Add device on your computer for a new one.',
  pairFailRejectedTag: 'Not added',
  pairFailRejectedTitle: "Your computer didn't add this device",
  pairFailRejectedDetail: "Its owner tapped Don't add, or the request timed out after 2 minutes.",
  pairFailDeviceLimitTag: 'Device limit reached',
  pairFailDeviceLimitTitle: 'Device limit reached',
  pairFailScanAgain: 'Scan again',
  pairScanCameraDenied: 'Yuyu Code may not use the camera. Allow camera access in System Settings or paste the code below.',
  pairScanInvalidQr: "That isn't a Yuyu Code pairing code or link.",
  pairAddedTitle: 'Computer is added',
  pairAddedOneWayNote: 'One-way connection: this device can access your computer, not the other way around.',
  pairStartUsing: 'Start using Yuyu Code',

  notifNeedsApproval: 'Needs approval',
  notifQuestion: 'Question',
  notifTurnFinished: 'Turn finished',
  notifError: 'Error',
  notifRoutineFinished: 'Routine finished',
  notifPlanLimit: 'Plan limit',
  notifPairingRequest: 'Pairing request',
  notifActionDeny: 'Deny',
  notifActionAllowOnce: 'Allow once',
  notifActionOpen: 'Open',
  notifActionReply: 'Reply…',
  notifChoiceChanged: 'The choices of that question have changed, so nothing was answered.',
  notifActionMute: 'Mute session',
  notifActionOpenUsage: 'Open Usage',
  notifActionViewAll: 'View all requests',
  notifNeedsYouCountOne: '1 needs you',
  notifNeedYouCount: '{n} need you',
  notifRequestGone: 'This request was already answered or withdrawn.',
  notifHiddenBody: 'Waiting for your answer',
  notifHiddenSummaryOne: '1 needs you · Tap to answer in Yuyu Code',
  notifHiddenSummary: '{n} need you · Tap to answer in Yuyu Code',
  notifAsksPrefix: 'Asks: {q}',
  notifReplyPlaceholder: 'Type an answer…',
  notifPairingBody: '{device} wants to connect · Code {code}',

  linkConfirmTitle: 'Open this link?',
  linkLookalikeWarning: 'This link goes to {site}, not {lookalike}.',
  linkCopyUrl: 'Copy link',
  linkCopied: 'Copied',
  linkOpenAction: 'Open',
  linkCancelAction: 'Cancel',

  shellToggleSidebar: 'Toggle sidebar',
  shellOpenWorkbench: 'Open Workbench',
  shellCloseWorkbench: 'Close Workbench',
  shellWorkbenchTitle: 'Workbench',
  shellDetailsTitle: 'Details',
  shellHome: 'Home',
  shellYou: 'You',
  shellOverview: 'Overview',
  shellSearch: 'Search',
  shellNewSession: 'New session',
  shellSelectSessionTitle: 'Select a session',
  shellSelectSessionEmpty: 'Pick a conversation from the sidebar, or start a new one.',
  shellSelectOverviewEmpty: 'Select an item to inspect',
  shellWorkbenchEmpty: 'Open a session to use Workbench',
  shellBotTabTasks: 'Tasks',
  shellBotTabMemory: 'Memory',
  shellBotTabFiles: 'Files',
  wbTileFiles: 'Files',
  wbTileChanges: 'Changes',
  wbTileTerminal: 'Terminal',
  wbTileBrowser: 'Browser',
  wbTileDevices: 'Devices',
  wbTileBoard: 'Board',
  wbTileSubSessions: 'Sub-sessions',
  wbTileRequests: 'Requests',
  wbTileArtifacts: 'Artifacts',
  wbActionSideChat: 'Side chat',
  wbActionOutline: 'Outline',
  wbActionFind: 'Find in session',
  wbActionInfo: 'Session info',

  shortcutsTitle: 'Keyboard shortcuts',
  shortcutsGroupGeneral: 'General',
  shortcutsGroupTerminal: 'Terminal',
  shortcutsGroupSessions: 'Sessions',
  shortcutsGroupComposer: 'Composer',
  shortcutNewSession: 'New session',
  shortcutSearch: 'Search',
  shortcutYou: 'You',
  shortcutToggleSidebar: 'Toggle sidebar',
  shortcutBack: 'Back',
  shortcutThisList: 'This list',
  shortcutCloseOrLeave: 'Close tab or leave session',
  shortcutToggleTerminal: 'Show or hide terminal',
  shortcutNewTerminal: 'New terminal',
  shortcutAskSelection: 'Ask about selection',
  shortcutPrevSession: 'Previous session',
  shortcutNextSession: 'Next session',
  shortcutAnswerRequest: 'Answer a request',
  shortcutStopTurn: 'Stop active session',
  shortcutFindInSession: 'Find in session',
  shortcutJumpToMessage: 'Jump to message',
  shortcutSend: 'Send',
  shortcutSendNow: 'Send now while running',
  shortcutNewLine: 'New line',
  shortcutFocusComposer: 'Focus composer',
  shortcutToggleSideChat: 'Toggle side chat',
  shortcutAddFiles: 'Add files or photos',
  shortcutOpenAttachMenu: 'Open + menu',

  lockTapFace: 'Tap to unlock with Face Recognition',
  lockTapFingerprint: 'Tap to unlock with Fingerprint',
  lockTapBiometric: 'Tap to unlock with Biometrics',
  lockTapPin: 'Tap to unlock with Passcode',
  lockTapGeneric: 'Tap to unlock',
  lockPrivacyProtected: 'Content hidden while switching apps',
};

const ZH_SYSTEM_TABLET: SystemTabletStrings = {
  onbStepOf: '第 {current} / {total} 步',
  onbGetStarted: '开始使用',
  onbContinue: '继续',
  onbSkipForNow: '暂时跳过',
  onbDone: '完成',
  onbNotNow: '暂不开启',
  onbTryAgain: '重试',
  onbCancel: '取消',
  onbBack: '返回',
  onbFreeBadge: '免费',
  onbWelcomeLead: '随时随地连接电脑上的 Claude Code、Codex 与其他智能体。',
  onbFooterOpenSource: '免费开源，你的代码始终留在你的设备上。',

  onbChooseTitle: '你打算如何使用鱼鱼 Code？',
  onbChooseLead: '两种方式下电脑体验完全一致，之后也可在设置中随时切换。',
  onbWayAccountTitle: '使用鱼鱼 Code 账号',
  onbWayAccountDetail: '从任意网络连接你的电脑。',
  onbWayAccountPtNetwork: '任意网络可达',
  onbWayAccountPtNotifs: '即时通知',
  onbWayAccountPtOneTap: '一键配对',
  onbWayAccountPtEncrypted: '端到端加密',
  onbSignInMethodEmail: '邮箱验证码',
  onbWayLocalTitle: '仅本地使用',
  onbWayLocalDetail: '所有通信不经过鱼鱼 Code 服务器。',
  onbWayLocalPtLan: '同一 Wi-Fi 或 Tailscale',
  onbWayLocalPtScan: '扫码配对',
  onbWayLocalPtNoAccount: '无需账号',
  onbWayLocalPtStaysLocal: '仅限局域网内',

  onbSignInTitle: '登录鱼鱼 Code',
  onbSignInLead: '支持邮箱、GitHub、Google 或 Apple。完全免费，首次登录即自动创建账号。',
  onbContinueWithKettu: '前往 code.anzhiyu.com 登录',
  onbSignInSecureSheetNote: '将在安全浏览器页面中打开 code.anzhiyu.com，完成后自动返回。',
  onbDeviceLimitTitle: '已达设备数量上限',
  onbDeviceLimitLead: '你的鱼鱼 Code 账号登录的设备已满。请先在 code.anzhiyu.com 移除一台不用的设备，然后重试。',
  onbDeviceLimitInfo: '退出设备会释放名额，但它已配对的电脑仍会保留，日后可重新登录。',
  onbManageDevices: '在 code.anzhiyu.com 管理设备',
  onbUseLocalInstead: '改用本地模式',

  onbAddComputersTitle: '添加你的电脑',
  onbAddComputersLeadEmail: '以下电脑已登录 {email}。选择要从此设备连接的电脑进行配对。',
  onbAddComputersLeadGeneric: '以下电脑已登录你的账号。选择要从此设备连接的电脑进行配对。',
  onbScanCodeRowTitle: '扫描配对二维码',
  onbScanCodeRowNote: '适用于未登录此账号的电脑',
  onbInstallRowTitle: '在其他电脑上安装鱼鱼 Code',
  onbInstallRowNote: '支持 Mac、Windows 或 Linux',
  onbInstallTitle: '在电脑上安装鱼鱼 Code',
  onbInstallLeadAccount: '你的智能体运行在 Mac、Windows 或 Linux 电脑上。安装并登录后它会自动出现在这里。',
  onbInstallLeadLocal: '你的智能体运行在 Mac、Windows 或 Linux 电脑上。安装后扫描其显示的配对码即可。',
  onbInstallStep1Prefix: '在电脑上打开 code.anzhiyu.com/download',
  onbInstallStep2Account: '安装并登录同一鱼鱼 Code 账号',
  onbInstallStep2AccountEmail: '安装并登录 {email}',
  onbInstallStep3Account: '电脑会自动出现在列表中',
  onbInstallStep2Local: '安装后打开「设置 › 远程访问」',
  onbInstallStep3Local: '选择「添加设备」并扫描显示的二维码',
  onbCopyLink: '复制链接',
  onbCopied: '已复制',
  onbIveInstalledIt: '我已安装',
  onbNoKettuYet: '电脑上还没有安装鱼鱼 Code？',
  onbAddDevicePath: '设置 › 远程访问 › 添加设备',
  onbServerPairHint: '在服务器上可运行 yuyu pair',

  onbLocalNetTitle: '在同一网络下发现电脑',
  onbLocalNetLead: '鱼鱼 Code 会通过同一 Wi-Fi 或 Tailscale 等虚拟专网与电脑直连通信。',
  onbLocalNetFact1: '请确保当前设备与电脑位于同一 Wi-Fi 或同一 Tailscale 网络。',
  onbLocalNetFact2: '未登录账号时没有远程推送；保持连接期间仍可收到本地通知与待办提醒。',
  onbScanStepsTitle: '扫描电脑上的配对码',
  onbScanStep1: '在电脑端鱼鱼 Code 中打开「设置 › 远程访问」',
  onbScanStep2: '点击「添加设备」（服务器请运行 yuyu pair）',
  onbScanStep3: '扫描二维码或粘贴配对链接',
  onbScanCodeAction: '扫码配对',
  onbEnterCodeManually: '手动输入配对码或链接',

  onbNotifTitle: '不错过需要你的时刻',
  onbNotifLead: '在应用打开或保持连接时，智能体等待确认会立即提醒你，并支持直接在通知栏处理。',
  onbNotifRowRequestsTitle: '等你确认的请求',
  onbNotifRowRequestsSub: '直接在通知里拒绝或允许一次',
  onbNotifRowFinishedTitle: '回合结束',
  onbNotifRowFinishedSub: '当你未停留在该会话页时提醒',
  onbNotifRowErrorsTitle: '运行出错',
  onbNotifRowErrorsSub: '一轮对话失败或定时任务没跑成时提醒',
  onbNotifRowLiveTitle: '实时通知摘要',
  onbNotifRowLiveSub: '在通知栏汇总待处理数量与运行状态',
  onbNotifFooterNote: '之后可随时在「设置 › 通知」中按电脑单独调整。',
  onbNotifTurnOn: '开启通知',
  onbNotifDeniedNote: '鱼鱼 Code 的通知权限已在系统设置中关闭。',
  onbStarTitle: '鱼鱼 Code 免费且开源',
  onbStarSub: '在 GitHub 点亮 Star，帮助更多人发现它。',
  onbStarButton: '去点星',

  pairPathHint: '设置 › 远程访问 › 添加设备',
  pairConfirmTitle: '在电脑上确认',
  pairConfirmDetailCode: '请核对电脑端鱼鱼 Code 显示的 6 位验证码与下方完全一致，再同意添加此设备。',
  pairConfirmDetailConnecting: '正在连接你的电脑，连接成功后将显示 6 位安全验证码。',
  pairConfirmWarning: '仅当两端验证码完全一致时才在电脑上点击「添加」；若不一致请立即取消。',
  pairWaitingComputer: '等待电脑端确认',
  pairConnectingComputer: '正在连接电脑…',
  pairCodesMatch: '验证码一致',
  pairFactThisDevice: '当前设备',
  pairFactConnection: '连接路径',
  pairFactEncryption: '传输加密',
  pairFactEndToEnd: '端到端加密',
  pairConnLocal: '本地局域网',
  pairConnOfficialRelay: '官方中继',
  pairConnLocalOrRelay: '本地局域网或官方中继',
  pairFailUnreachableTag: '15 秒内未连上',
  pairFailUnreachableTitle: '无法连接到电脑',
  pairFailBulletLan: '未处于同一局域网或 VPN',
  pairFailBulletRemoteOff: '电脑端未开启远程访问',
  pairFailCodeExpiredTag: '配对码已失效',
  pairFailCodeExpiredTitle: '该配对码已过期或已使用',
  pairFailCodeExpiredDetail: '配对码有效期为 5 分钟且仅限一台设备使用，请在电脑端「添加设备」重新生成。',
  pairFailRejectedTag: '未添加',
  pairFailRejectedTitle: '电脑端未添加此设备',
  pairFailRejectedDetail: '电脑端点击了「不添加」，或请求超过 2 分钟未确认已超时。',
  pairFailDeviceLimitTag: '已达设备上限',
  pairFailDeviceLimitTitle: '账号设备数已满',
  pairFailScanAgain: '重新扫码',
  pairScanCameraDenied: '鱼鱼 Code 暂无相机权限，请在系统设置中允许访问相机，或在下方粘贴配对链接。',
  pairScanInvalidQr: '这不是有效的鱼鱼 Code 配对码或链接。',
  pairAddedTitle: '电脑已添加',
  pairAddedOneWayNote: '单向连接：此设备可访问你的电脑，电脑不会反向访问此设备。',
  pairStartUsing: '开始使用鱼鱼 Code',

  notifNeedsApproval: '需要批准',
  notifQuestion: '向你提问',
  notifTurnFinished: '回合已完成',
  notifError: '执行出错',
  notifRoutineFinished: '定时任务已完成',
  notifPlanLimit: '套餐额度提醒',
  notifPairingRequest: '新设备配对请求',
  notifActionDeny: '拒绝',
  notifActionAllowOnce: '允许一次',
  notifActionOpen: '打开',
  notifActionReply: '回复…',
  notifChoiceChanged: '这个问题的选项已经变了，没有作答。',
  notifActionMute: '静音此会话',
  notifActionOpenUsage: '查看用量',
  notifActionViewAll: '查看全部请求',
  notifNeedsYouCountOne: '1 项等你处理',
  notifNeedYouCount: '{n} 项等你处理',
  notifRequestGone: '这个请求已在别处处理，或已撤回。',
  notifHiddenBody: '正在等待你的回复',
  notifHiddenSummaryOne: '1 项等你处理 · 点击进入鱼鱼 Code 回复',
  notifHiddenSummary: '{n} 项等你处理 · 点击进入鱼鱼 Code 回复',
  notifAsksPrefix: '提问：{q}',
  notifReplyPlaceholder: '输入回复内容…',
  notifPairingBody: '{device} 请求连接 · 验证码 {code}',

  linkConfirmTitle: '打开此链接？',
  linkLookalikeWarning: '此链接实际前往 {site}，而非 {lookalike}。',
  linkCopyUrl: '复制链接',
  linkCopied: '已复制',
  linkOpenAction: '打开',
  linkCancelAction: '取消',

  shellToggleSidebar: '切换侧边栏',
  shellOpenWorkbench: '打开工作台',
  shellCloseWorkbench: '收起工作台',
  shellWorkbenchTitle: '工作台',
  shellDetailsTitle: '详情',
  shellHome: '首页',
  shellYou: '你',
  shellOverview: '总览',
  shellSearch: '搜索',
  shellNewSession: '新建会话',
  shellSelectSessionTitle: '选择一个会话',
  shellSelectSessionEmpty: '从左侧边栏选择一个会话，或开始新的对话。',
  shellSelectOverviewEmpty: '选择一项以查看详情',
  shellWorkbenchEmpty: '打开会话后可使用工作台',
  shellBotTabTasks: '任务',
  shellBotTabMemory: '记忆',
  shellBotTabFiles: '文件',
  wbTileFiles: '文件',
  wbTileChanges: '变更',
  wbTileTerminal: '终端',
  wbTileBrowser: '浏览器',
  wbTileDevices: '设备',
  wbTileBoard: '看板',
  wbTileSubSessions: '子会话',
  wbTileRequests: '请求',
  wbTileArtifacts: '产物',
  wbActionSideChat: '旁白对话',
  wbActionOutline: '大纲',
  wbActionFind: '会话内查找',
  wbActionInfo: '会话信息',

  shortcutsTitle: '键盘快捷键',
  shortcutsGroupGeneral: '通用',
  shortcutsGroupTerminal: '终端',
  shortcutsGroupSessions: '会话',
  shortcutsGroupComposer: '输入框',
  shortcutNewSession: '新建会话',
  shortcutSearch: '全局搜索',
  shortcutYou: '设置与账号（你）',
  shortcutToggleSidebar: '切换侧边栏',
  shortcutBack: '返回上一页',
  shortcutThisList: '快捷键列表',
  shortcutCloseOrLeave: '关闭面板或离开会话',
  shortcutToggleTerminal: '显示或隐藏终端',
  shortcutNewTerminal: '新建终端',
  shortcutAskSelection: '针对选中内容提问',
  shortcutPrevSession: '上一个会话',
  shortcutNextSession: '下一个会话',
  shortcutAnswerRequest: '响应等待中的请求',
  shortcutStopTurn: '停止当前回合',
  shortcutFindInSession: '在会话中查找',
  shortcutJumpToMessage: '跳转到消息',
  shortcutSend: '发送消息',
  shortcutSendNow: '运行时立即发送',
  shortcutNewLine: '换行',
  shortcutFocusComposer: '聚焦输入框',
  shortcutToggleSideChat: '切换旁白对话',
  shortcutAddFiles: '添加文件或照片',
  shortcutOpenAttachMenu: '打开 + 菜单',

  lockTapFace: '轻触以使用人脸识别解锁',
  lockTapFingerprint: '轻触以使用指纹解锁',
  lockTapBiometric: '轻触以使用生物识别解锁',
  lockTapPin: '轻触以使用锁屏密码解锁',
  lockTapGeneric: '轻触解锁',
  lockPrivacyProtected: '多任务视图已自动隐藏内容',
};

export function systemTabletStrings(lang: AppLanguage): SystemTabletStrings {
  return lang === 'zh-CN' ? ZH_SYSTEM_TABLET : EN_SYSTEM_TABLET;
}
