// Bilingual EN / zh-CN copy for Interactive Terminals, Surfaces, KeyBar, TerminalLock,
// and Live Mobile Device Streaming.

import type { AppLanguage } from './Strings';

export interface TerminalDevicesCopy {
  terminalsAndDevices: string;
  newTerminal: string;
  terminalTurnedOff: string;
  terminalLocked: string;
  terminalLockedHint: string;
  unlock: string;
  takeOver: string;
  handBack: string;
  stopAgent: string;
  restart: string;
  rename: string;
  killTerminal: string;
  killConfirmTitle: string;
  killConfirmHint: string;
  agentUsingTerminal: string;
  takeOverToType: string;
  youHaveTerminal: string;
  agentWaiting: string;
  passwordPrompt: string;
  passwordHint: string;
  stoppedUnexpectedly: string;
  exitedWithCode: string;
  sendCommandPlaceholder: string;
  // Devices
  devicesTitle: string;
  allowedDevices: string;
  noAllowedDevices: string;
  forgetDevice: string;
  waitingForScreen: string;
  streamStopped: string;
  tryAgain: string;
  startingDevice: string;
  deviceUnavailable: string;
  deviceShutdown: string;
  startDevice: string;
  screenshot: string;
  screenshotSaved: string;
  typeOnDevice: string;
  hideKeyboard: string;
  hardwareKeys: string;
  appearanceLight: string;
  appearanceDark: string;
  disconnect: string;
  shutDown: string;
  beforeUsingDevice: string;
  agentUsingDevice: string;
  touchToTakeOver: string;
  youTookOverDevice: string;
  sendTextPlaceholder: string;
  cancel: string;
  save: string;
  // Live Surfaces unification (D4, `g6-live`)
  stopTurn: string;
  stopUsing: string;
  skip: string;
  done: string;
  livePill: string;
  startedByAgent: string;
  runFromReply: string;
  nothingOpenInSession: string;
  devicesOnHost: string;
  noOtherDevices: string;
  deviceRunning: string;
  deviceConnected: string;
  devicePlugIn: string;
  deviceBootingHint: string;
  kettuStartedShutsDown: string;
  deviceStaysOn: string;
  deviceStaysConnected: string;
  referenceInConversation: string;
  stopAgentUsingIt: string;
  record: string;
  stopRecording: string;
  recording: string;
  recordingSaved: string;
  tapToTakeOverTitle: string;
  tapToTakeOverDeviceDetail: string;
  tapToTakeOverBrowserDetail: string;
  tapToTakeOverComputerDetail: string;
  // Hardware key labels
  keyBack: string;
  keyHome: string;
  keyRecents: string;
  keyLock: string;
  keyRotate: string;
  keyVolumeDown: string;
  keyVolumeUp: string;
  // Device setup checklist
  getDeviceReady: string;
  thisMac: string;
  xcodeInstalled: string;
  installXcode: string;
  androidSdkInstalled: string;
  installAndroidSdk: string;
  setupStepsHint: string;
  applesSteps: string;
  // Browser Live
  browserTitle: string;
  allTabs: string;
  newTab: string;
  enterAddress: string;
  openedByAgent: string;
  openedByYou: string;
  releasedToSaveMemory: string;
  wakeTabHint: string;
  agentUsingTab: string;
  takeOverTabHint: string;
  youHaveTab: string;
  signInThenDone: string;
  agentWaitingForYou: string;
  noPageOpen: string;
  noPageOpenHint: string;
  browserRunsOnHost: string;
  pageSize: string;
  pageSizeDesktop: string;
  pageSizeDesktopSub: string;
  pageSizeTablet: string;
  pageSizePhone: string;
  reload: string;
  openInBrowser: string;
  copyLink: string;
  copiedLink: string;
  closeTab: string;
  agentCanUseIt: string;
  agentIsUsingIt: string;
  allTabsHint: string;
  // Computer Live
  computerTitle: string;
  computerNotInUseTitle: string;
  computerNotInUseBody: string;
  computerPrivacyNote: string;
  computerReadingWindow: string;
  computerUsingApp: string;
  computerWorkingInApp: string;
  computerWindowRunsLive: string;
  computerYouControl: string;
  computerActionsPaused: string;
  computerLastUsed: string;
  computerToggleOnHost: string;
  computerOwnerFootnote: string;
  typeIntoWindow: string;
  liveControlNeedsNewer: string;
}

const EN: TerminalDevicesCopy = {
  terminalsAndDevices: 'Terminals & devices',
  newTerminal: 'New terminal',
  terminalTurnedOff: 'Terminal access was turned off on this computer.',
  terminalLocked: 'Terminal locked',
  terminalLockedHint: 'You were away for more than 5 minutes. The shells kept running on the computer.',
  unlock: 'Unlock',
  takeOver: 'Take over',
  handBack: 'Hand back',
  stopAgent: 'Stop agent',
  restart: 'Restart',
  rename: 'Rename',
  killTerminal: 'Close terminal',
  killConfirmTitle: 'End this terminal?',
  killConfirmHint: 'A command is still running inside this terminal.',
  agentUsingTerminal: 'Agent is using this terminal',
  takeOverToType: 'Take over to type here',
  youHaveTerminal: 'You have this terminal',
  agentWaiting: 'Agent is waiting',
  passwordPrompt: 'Type the password here and press Enter',
  passwordHint: 'It stays hidden as you type, and the agent cannot see it.',
  stoppedUnexpectedly: 'Terminal stopped unexpectedly',
  exitedWithCode: 'Exited with code',
  sendCommandPlaceholder: 'Type command or keys…',
  devicesTitle: 'Devices',
  allowedDevices: 'Allowed mobile devices',
  noAllowedDevices: 'No always-allowed mobile devices yet.',
  forgetDevice: 'Remove',
  waitingForScreen: 'Waiting for the screen…',
  streamStopped: 'The stream stopped.',
  tryAgain: 'Try again',
  startingDevice: 'Starting device…',
  deviceUnavailable: "This device isn't connected.",
  deviceShutdown: 'This device is shut down.',
  startDevice: 'Start device',
  screenshot: 'Screenshot',
  screenshotSaved: 'Screenshot captured',
  typeOnDevice: 'Type on device',
  hideKeyboard: 'Hide keyboard',
  hardwareKeys: 'Hardware keys',
  appearanceLight: 'Light mode',
  appearanceDark: 'Dark mode',
  disconnect: 'Disconnect',
  shutDown: 'Shut down',
  beforeUsingDevice: 'Before this device can be used',
  agentUsingDevice: 'Agent is using this device',
  touchToTakeOver: 'Touch the screen to take over',
  youTookOverDevice: 'You took over this device',
  sendTextPlaceholder: 'Type text to send to device…',
  cancel: 'Cancel',
  save: 'Save',
  stopTurn: 'Stop',
  stopUsing: 'Stop using',
  skip: 'Skip',
  done: 'Done',
  livePill: 'Live',
  startedByAgent: 'Started by {agent} · {time}',
  runFromReply: 'Run from {agent}’s reply · {time}',
  nothingOpenInSession: 'Nothing is open in this session.',
  devicesOnHost: 'Devices on {host}',
  noOtherDevices: 'No other devices',
  deviceRunning: 'Running',
  deviceConnected: 'Connected',
  devicePlugIn: 'Plug in',
  deviceBootingHint: 'A simulator or emulator can take a minute to boot.',
  kettuStartedShutsDown: 'Yuyu Code started it, so it shuts down',
  deviceStaysOn: 'It stays on',
  deviceStaysConnected: 'It stays connected',
  referenceInConversation: 'Reference in conversation',
  stopAgentUsingIt: 'Stop {agent} using it',
  record: 'Record',
  stopRecording: 'Stop recording',
  recording: 'Recording',
  recordingSaved: 'Recording saved',
  tapToTakeOverTitle: '{agent} is using {target}',
  tapToTakeOverDeviceDetail: 'Take over to touch and type on it yourself.',
  tapToTakeOverBrowserDetail: 'Take over to click and type here.',
  tapToTakeOverComputerDetail: 'Take over to click and type in it yourself.',
  keyBack: 'Back',
  keyHome: 'Home',
  keyRecents: 'Recent apps',
  keyLock: 'Lock',
  keyRotate: 'Rotate',
  keyVolumeDown: 'Volume down',
  keyVolumeUp: 'Volume up',
  getDeviceReady: 'Get {name} ready',
  thisMac: 'This Mac',
  xcodeInstalled: 'Xcode is installed.',
  installXcode: 'Install Xcode from the App Store.',
  androidSdkInstalled: 'Android SDK is installed.',
  installAndroidSdk: 'Install the Android SDK on {host}.',
  setupStepsHint: "Yuyu Code checks again as you go. You can already see and touch the screen; until the runner is signed, {agent} can't read it.",
  applesSteps: "Apple's steps",
  browserTitle: 'Browser',
  allTabs: 'All tabs',
  newTab: 'New tab',
  enterAddress: 'Enter an address',
  openedByAgent: 'Opened by {agent}',
  openedByYou: 'Opened by you',
  releasedToSaveMemory: 'Released to save memory',
  wakeTabHint: 'Select or reload this tab in Yuyu Code on {host} to wake it.',
  agentUsingTab: '{agent} is using this tab',
  takeOverTabHint: 'Take over to tap and type here yourself',
  youHaveTab: 'You have this tab',
  signInThenDone: 'Sign in here, then press Done',
  agentWaitingForYou: '{agent} is waiting for you',
  noPageOpen: 'No page open',
  noPageOpenHint: 'Pages {agent} opens show here too, with the sign-ins you make or bring into this browser.',
  browserRunsOnHost: 'The browser runs in Yuyu Code on {host}.',
  pageSize: 'Page size',
  pageSizeDesktop: 'Desktop',
  pageSizeDesktopSub: 'Fits the panel',
  pageSizeTablet: 'Tablet',
  pageSizePhone: 'Phone',
  reload: 'Reload',
  openInBrowser: 'Open in browser',
  copyLink: 'Copy link',
  copiedLink: 'Copied the link',
  closeTab: 'Close tab',
  agentCanUseIt: '{agent} can use it',
  agentIsUsingIt: '{agent} is using it',
  allTabsHint: 'Tap a tab to show it. Use its menu to reference it in the conversation, copy its link, or close it.',
  computerTitle: 'Computer',
  computerNotInUseTitle: "{agent} isn't using the computer",
  computerNotInUseBody: 'When an agent in this session uses an app on {host}, that one window shows here live, and you can take over.',
  computerPrivacyNote: 'Only the window {agent} uses shows here. Your other windows stay out of it.',
  computerReadingWindow: 'Reading window',
  computerUsingApp: 'Using app',
  computerWorkingInApp: '{agent} is working in {app}',
  computerWindowRunsLive: 'The window runs live on {host}.',
  computerYouControl: 'You control {app} on {host}',
  computerActionsPaused: "{agent}'s actions are paused until you hand it back.",
  computerLastUsed: 'Last used {app}',
  computerToggleOnHost: 'Computer use on {host}',
  computerOwnerFootnote: 'Only one session uses the computer at a time. Its owner can change Computer use from here; OS permissions are set on the computer itself.',
  typeIntoWindow: 'Type into {app}…',
  liveControlNeedsNewer: 'This live control needs a newer Yuyu Code on {host}.',
};

const ZH: TerminalDevicesCopy = {
  terminalsAndDevices: '终端与设备',
  newTerminal: '新建终端',
  terminalTurnedOff: '此电脑已关闭终端访问权限。',
  terminalLocked: '终端已锁定',
  terminalLockedHint: '你已离开超过 5 分钟。电脑上的 Shell 仍在继续运行。',
  unlock: '解锁',
  takeOver: '接管',
  handBack: '交还给智能体',
  stopAgent: '停止智能体',
  restart: '重启',
  rename: '重命名',
  killTerminal: '关闭终端',
  killConfirmTitle: '结束此终端？',
  killConfirmHint: '此终端里仍有命令正在运行。',
  agentUsingTerminal: '智能体正在使用此终端',
  takeOverToType: '接管后即可在此输入',
  youHaveTerminal: '你已接管此终端',
  agentWaiting: '智能体正在等待交还',
  passwordPrompt: '在此输入密码并按回车',
  passwordHint: '输入内容会保持隐藏，智能体无法看到。',
  stoppedUnexpectedly: '终端意外停止',
  exitedWithCode: '已退出，退出码',
  sendCommandPlaceholder: '输入命令或按键…',
  devicesTitle: '移动设备',
  allowedDevices: '已允许的移动设备',
  noAllowedDevices: '还没有设为始终允许的移动设备。',
  forgetDevice: '移除',
  waitingForScreen: '正在等待画面…',
  streamStopped: '画面流已停止。',
  tryAgain: '重试',
  startingDevice: '正在启动设备…',
  deviceUnavailable: '此设备未连接。',
  deviceShutdown: '此设备已关机。',
  startDevice: '启动设备',
  screenshot: '截屏',
  screenshotSaved: '已保存设备截屏',
  typeOnDevice: '输入文字',
  hideKeyboard: '隐藏输入栏',
  hardwareKeys: '硬件按键',
  appearanceLight: '浅色外观',
  appearanceDark: '深色外观',
  disconnect: '断开连接',
  shutDown: '关机',
  beforeUsingDevice: '使用此设备前需先完成以下项',
  agentUsingDevice: '智能体正在操作此设备',
  touchToTakeOver: '触摸屏幕即可接管控制',
  youTookOverDevice: '你已接管此设备',
  sendTextPlaceholder: '输入要发送到设备的文字…',
  cancel: '取消',
  save: '保存',
  stopTurn: '停止',
  stopUsing: '停止使用',
  skip: '跳过',
  done: '完成',
  livePill: '实时',
  startedByAgent: '由 {agent} 启动 · {time}',
  runFromReply: '从 {agent} 的回复运行 · {time}',
  nothingOpenInSession: '当前会话尚未打开终端或设备。',
  devicesOnHost: '{host} 上的设备',
  noOtherDevices: '没有其他设备',
  deviceRunning: '运行中',
  deviceConnected: '已连接',
  devicePlugIn: '请插线',
  deviceBootingHint: '模拟器或仿真器可能需要约一分钟启动。',
  kettuStartedShutsDown: '由鱼鱼 Code 启动，断开时将同时关闭',
  deviceStaysOn: '保持开启',
  deviceStaysConnected: '保持连接',
  referenceInConversation: '引用到对话',
  stopAgentUsingIt: '停止让 {agent} 使用',
  record: '录屏',
  stopRecording: '停止录屏',
  recording: '正在录屏',
  recordingSaved: '已保存录屏',
  tapToTakeOverTitle: '{agent} 正在使用 {target}',
  tapToTakeOverDeviceDetail: '接管后即可亲自触摸和输入。',
  tapToTakeOverBrowserDetail: '接管后即可在此点击和输入。',
  tapToTakeOverComputerDetail: '接管后即可亲自点击和输入。',
  keyBack: '返回',
  keyHome: '主屏幕',
  keyRecents: '最近任务',
  keyLock: '锁屏',
  keyRotate: '旋转',
  keyVolumeDown: '音量减',
  keyVolumeUp: '音量加',
  getDeviceReady: '准备 {name}',
  thisMac: '这台 Mac',
  xcodeInstalled: '已安装 Xcode。',
  installXcode: '请从 App Store 安装 Xcode。',
  androidSdkInstalled: '已安装 Android SDK。',
  installAndroidSdk: '请在 {host} 上安装 Android SDK。',
  setupStepsHint: '每完成一步鱼鱼 Code 会自动重新检测。你现在已经可以查看并操作屏幕；完成签名后 {agent} 才能读取界面。',
  applesSteps: 'Apple 官方步骤',
  browserTitle: '浏览器',
  allTabs: '全部标签',
  newTab: '新建标签页',
  enterAddress: '输入网址',
  openedByAgent: '由 {agent} 打开',
  openedByYou: '由你打开',
  releasedToSaveMemory: '已释放以节省内存',
  wakeTabHint: '在 {host} 的鱼鱼 Code 中选中或重新加载该标签以唤醒它。',
  agentUsingTab: '{agent} 正在使用此标签页',
  takeOverTabHint: '接管后即可亲自点击和输入',
  youHaveTab: '你已接管此标签页',
  signInThenDone: '请在此完成登录后点击“完成”',
  agentWaitingForYou: '{agent} 正在等你',
  noPageOpen: '尚未打开网页',
  noPageOpenHint: '{agent} 打开的网页也会显示在这里，并共享你在浏览器中的登录状态。',
  browserRunsOnHost: '浏览器运行在 {host} 的鱼鱼 Code 中。',
  pageSize: '页面尺寸',
  pageSizeDesktop: '桌面',
  pageSizeDesktopSub: '适应面板',
  pageSizeTablet: '平板',
  pageSizePhone: '手机',
  reload: '重新加载',
  openInBrowser: '在浏览器中打开',
  copyLink: '复制链接',
  copiedLink: '已复制链接',
  closeTab: '关闭标签页',
  agentCanUseIt: '{agent} 可使用',
  agentIsUsingIt: '{agent} 正在使用',
  allTabsHint: '点按标签可切换到该页；打开右侧菜单可引用到对话、复制链接或关闭标签。',
  computerTitle: '电脑',
  computerNotInUseTitle: '{agent} 当前未使用电脑',
  computerNotInUseBody: '当此会话的智能体在 {host} 上操作某个应用时，该窗口会实时显示在这里，你也可以随时接管。',
  computerPrivacyNote: '这里仅显示 {agent} 正在操作的窗口，你的其他窗口不会出现在画面中。',
  computerReadingWindow: '正在查看窗口',
  computerUsingApp: '正在操作应用',
  computerWorkingInApp: '{agent} 正在操作 {app}',
  computerWindowRunsLive: '该窗口实时运行在 {host} 上。',
  computerYouControl: '你正在控制 {host} 上的 {app}',
  computerActionsPaused: '在你交还前，{agent} 的操作已暂停。',
  computerLastUsed: '上次使用：{app}',
  computerToggleOnHost: '{host} 上的电脑操作',
  computerOwnerFootnote: '同一时间仅允许一个会话操作电脑。电脑主人可以在这里开关此项；系统辅助功能权限仍需在电脑端授予。',
  typeIntoWindow: '输入文字到 {app}…',
  liveControlNeedsNewer: '此实时控制功能需要更新 {host} 上的鱼鱼 Code。',
};

export function terminalDevicesCopy(language: AppLanguage): TerminalDevicesCopy {
  return language === 'zh-CN' ? ZH : EN;
}
