export interface DesktopStrings {
  rdAsk: string;
  rdPrivacy: string;
  rdAllow: string;
  rdDecline: string;
  rdVia: string;
  rdBusy: string;
  rdLimit: string;
  rdSignIn: string;
  rdHostSignIn: string;
  rdMismatch: string;
  rdUpdate: string;
  rdPolicy: string;
  rdHostPolicy: string;
  rdUnavailable: string;
  rdFailed: string;
  rdDeclined: string;
  rdOfficialOnly: string;
  rdDisable: string;
  rdBadge: string;
  rdHint: string;
  rdNode: string;
  switchNode: string;
  automatic: string;
  nodeInUse: string;
  directNoNode: string;
  switchFailed: string;
  returnNode: string;
  title: string;
  entry: string;
  offline: string;
  unsupported: string;
  install: string;
  enable: string;
  permission: string;
  checking: string;
  opening: string;
  reconnecting: string;
  waitRestart: string;
  waitUpdate: string;
  waitOnline: string;
  disconnected: string;
  timeout: string;
  paused: string;
  resolution: string;
  smooth: string;
  setup: string;
  ended: string;
  sizeTitle: string;
  restricted: string;
  help: string;
  direct: string;
  peer: string;
  relay: string;
  own: string;
  none: string;
  cellular: string;
  localDenied: string;
  unreachable: string;
  timedOut: string;
  handshake: string;
  peerOffline: string;
  peerUnsupported: string;
  blocked: string;
  nat: string;
  retryLater: string;
  ice: string;
  relayFailed: string;
  noRelay: string;
  retry: string;
  leave: string;
  takeOver: string;
  inUse: string;
  operator: string;
  stats: string;
  speed: string;
  frames: string;
  latency: string;
  milliseconds: string;
  poorNetwork: string;
  dropped: string;
  codec: string;
  zoom: string;
  limited: string;
  displayWaiting: string;
  displayConfirming: string;
  asleep: string;
  asleepViewOnly: string;
  wake: string;
  captureFailed: string;
  noActiveDisplay: string;
  screenLocked: string;
  numberedLock: string;
  screenSaverViewOnly: string;
  screenSaverProtected: string;
  screenSaverActive: string;
  privacyUncovered: string;
  compatibility: string;
}

const EN_DESKTOP: DesktopStrings = {
  rdAsk: 'Use %s for Remote Desktop?',
  rdPrivacy: 'When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.\n\nTo stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.',
  rdAllow: 'Use node',
  rdDecline: 'Cancel',
  rdVia: 'Video via %s',
  rdBusy: '%s has no video bandwidth available. Try again later.',
  rdLimit: 'This account is already watching %s desktops on this node. Close one and try again.',
  rdSignIn: 'Sign in on this device. Free accounts can use desktop nodes.',
  rdHostSignIn: 'Sign in to the same account on the computer.',
  rdMismatch: 'Check that both devices use the same account and still have access.',
  rdUpdate: 'Update the computer app to use desktop nodes.',
  rdPolicy: 'Check cloud relay, “Official nodes only” and the relay policy for this computer.',
  rdHostPolicy: 'This computer does not allow sponsor nodes. Check its relay settings.',
  rdUnavailable: 'No desktop node is currently available.',
  rdFailed: 'Could not connect to %s. Try again later.',
  rdDeclined: 'You declined the sponsor route for this session.',
  rdOfficialOnly: 'Official nodes only',
  rdDisable: 'When on, regular sessions and Remote Desktop avoid sponsored nodes. Active Remote Desktop sponsor routes disconnect.',
  rdBadge: 'Sponsor · Remote Desktop',
  rdHint: 'Available to signed-in users when direct and P2P connections fail.',
  rdNode: 'Eligible desktop node',
  switchNode: 'Switch node',
  automatic: 'Automatic',
  nodeInUse: 'In use',
  directNoNode: 'Connected directly. No node is needed.',
  switchFailed: 'Couldn’t switch nodes.',
  returnNode: 'Return to %s',
  title: 'Remote Desktop',
  entry: 'View and control this computer',
  offline: 'Reconnect to this computer before opening its desktop.',
  unsupported: 'Update %s on the computer to use Remote Desktop.',
  install: 'On the computer, install Remote Desktop in Settings, then turn it on under Remote Access.',
  enable: 'Turn on Remote Desktop in Settings › Remote Access on the computer.',
  permission: 'That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow %s under Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.',
  checking: 'Checking this computer…',
  opening: 'Connecting…',
  reconnecting: 'Reconnecting…',
  waitRestart: 'Yuyu Code is quitting or restarting on %s. Remote Desktop will reconnect automatically when it’s back.',
  waitUpdate: '%s is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes.',
  waitOnline: '%s is offline. Remote Desktop will reconnect automatically when it’s back online.',
  disconnected: 'The desktop session ended. Check the connection and try again.',
  timeout: 'The computer did not send a picture in time. Check the display and try again.',
  paused: 'The session closed to protect your desktop. Reconnect when you’re ready.',
  resolution: 'This picture is too large to decode. Try Smooth quality or lower the display resolution on the computer.',
  smooth: 'Use Smooth quality',
  setup: 'Set up on the computer',
  ended: 'Desktop disconnected',
  sizeTitle: 'Lower the picture quality',
  restricted: 'No desktop connection',
  help: 'Try joining the same Wi-Fi network as the computer or set up your own relay on the computer.',
  direct: 'Direct',
  peer: 'Peer to peer',
  relay: 'Relay',
  own: 'Own relay',
  none: 'The computer shared no direct addresses.',
  cellular: 'Local addresses are unavailable on cellular data.',
  localDenied: 'Allow local network access in system settings.',
  unreachable: 'No direct address could be reached.',
  timedOut: 'The connection timed out.',
  handshake: 'The computer could not be verified.',
  peerOffline: 'The computer is offline.',
  peerUnsupported: 'Update the computer to enable peer connections.',
  blocked: 'No STUN response. This network may block UDP.',
  nat: 'Symmetric NAT prevented a direct peer connection.',
  retryLater: 'A recent attempt failed. Retry after a short wait.',
  ice: 'The devices could not establish a peer connection.',
  relayFailed: 'The configured relay did not connect.',
  noRelay: 'No eligible desktop relay is configured.',
  retry: 'Retry',
  leave: 'Close',
  takeOver: 'Take Over',
  inUse: '%s has control',
  operator: 'An agent has control',
  stats: 'Connection details',
  speed: 'Bitrate',
  frames: 'Frame rate',
  latency: 'Latency',
  milliseconds: '%s ms',
  poorNetwork: 'Poor network, %s ms',
  dropped: 'Dropped frames',
  codec: 'Video',
  zoom: 'Zoom',
  limited: 'An elevated window is blocking input.',
  displayWaiting: 'Waiting for a picture from this display…',
  displayConfirming: 'Waiting for that computer to confirm which display to show…',
  asleep: 'The display is asleep. Tap Wake to continue.',
  asleepViewOnly: 'The display is asleep. The picture returns when it wakes.',
  wake: 'Wake',
  captureFailed: 'That computer can’t capture its screen right now. Retrying automatically.',
  noActiveDisplay: 'No display is on at that computer. Connect one or open the lid, and the picture will appear.',
  screenLocked: '%s is locked. Unlock it at the computer itself.',
  numberedLock: '%s is locked',
  screenSaverViewOnly: 'The screen saver on %1$s is on. This phone only watches, so %2$s leaves it on. The picture appears by itself when it ends.',
  screenSaverProtected: 'The screen saver on %1$s is on and asks for a sign-in there, so %2$s can’t close it. The picture appears by itself once someone signs in.',
  screenSaverActive: 'The screen saver on %1$s is on and %2$s couldn’t close it. The picture appears by itself when it ends.',
  privacyUncovered: 'Couldn’t cover %s’s screen. People nearby can still see it.',
  compatibility: 'Using compatibility video mode.',
};

const ZH_DESKTOP: DesktopStrings = {
  rdAsk: '经「%s」转发画面？',
  rdPrivacy: '直连和 P2P 没接通时，由这个赞助节点转发端到端加密的画面。允许后，每次连接都会同时准备好这条线路。节点能看到连接地址、时间和流量，看不到画面。\n\n如需停用赞助节点，请在「设置」的「连接」中打开「只用官方节点」。',
  rdAllow: '使用节点',
  rdDecline: '取消',
  rdVia: '画面经 %s',
  rdBusy: '%s 的画面带宽已满，请稍后重试。',
  rdLimit: '这个账号在此节点已同时观看 %s 路远程桌面。请先关闭一路再试。',
  rdSignIn: '请先在这台设备上登录。免费账号也能使用画面节点。',
  rdHostSignIn: '请在被控电脑上登录同一个账号。',
  rdMismatch: '请核对两端是否使用同一账号，且仍有访问权限。',
  rdUpdate: '请更新电脑端，才能通过节点看画面。',
  rdPolicy: '请检查云中继、「只用官方节点」和这台电脑的中继设置。',
  rdHostPolicy: '被控电脑未允许赞助节点，请在电脑上检查中继设置。',
  rdUnavailable: '当前没有可传画面的节点。',
  rdFailed: '连接 %s 失败，请稍后重试。',
  rdDeclined: '本次未允许经赞助节点转发画面。',
  rdOfficialOnly: '只用官方节点',
  rdDisable: '开启后，远程桌面和普通会话都不使用赞助节点，并会断开正在使用赞助节点的远程桌面。',
  rdBadge: '赞助 · 可传远程桌面',
  rdHint: '直连和 P2P 失败后使用，登录即可。',
  rdNode: '获批画面节点',
  switchNode: '切换节点',
  automatic: '自动',
  nodeInUse: '使用中',
  directNoNode: '现在是直连，用不上节点',
  switchFailed: '未能切换节点。',
  returnNode: '返回%s',
  title: '远程桌面',
  entry: '查看和控制这台电脑',
  offline: '请先重新连接这台电脑，再打开远程桌面。',
  unsupported: '请先在电脑上更新 %s，再使用远程桌面。',
  install: '请在电脑的设置中安装远程桌面插件，再到「远程访问」中开启远程桌面。',
  enable: '请在电脑的「设置 › 远程访问」中开启远程桌面。',
  permission: '那台电脑没有给录屏或辅助功能权限。请在它的系统设置里，为 %s 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖），再重试。',
  checking: '正在检查电脑设置…',
  opening: '正在连接…',
  reconnecting: '正在重新连接',
  waitRestart: '%s 上的鱼鱼 Code 正在退出或重启，回来后会自动接上',
  waitUpdate: '%s 正在更新鱼鱼 Code，装好后会自动接上',
  waitOnline: '%s 离线了，上线后会自动接上',
  disconnected: '远程桌面已断开，请检查连接后重试。',
  timeout: '未及时收到画面，请检查电脑显示器后重试。',
  paused: '为保护桌面隐私，会话已关闭。需要时可重新连接。',
  resolution: '当前画面超出解码上限。请改用流畅画质，或调低电脑显示器的分辨率。',
  smooth: '改用流畅画质',
  setup: '请先在电脑上设置',
  ended: '远程桌面已断开',
  sizeTitle: '请降低画质',
  restricted: '无法连接远程桌面',
  help: '请尝试让手机和电脑连接同一无线局域网，或在电脑上配置自建中继。',
  direct: '直连',
  peer: '点对点',
  relay: '中继',
  own: '自建中继',
  none: '电脑未提供直连地址。',
  cellular: '使用蜂窝数据时无法访问局域网地址。',
  localDenied: '请在系统设置中允许访问本地网络。',
  unreachable: '无法连接电脑的直连地址。',
  timedOut: '连接超时。',
  handshake: '无法验证电脑身份。',
  peerOffline: '电脑已离线。',
  peerUnsupported: '请更新电脑端以使用点对点连接。',
  blocked: '未收到 STUN 响应，当前网络可能限制了 UDP。',
  nat: '对称型 NAT 阻止了点对点连接。',
  retryLater: '刚才的连接失败，请稍后重试。',
  ice: '两台设备未能建立点对点连接。',
  relayFailed: '未能连接已配置的中继。',
  noRelay: '尚未配置可传输桌面画面的中继。',
  retry: '重试',
  leave: '关闭',
  takeOver: '接管',
  inUse: '正在由 %s 控制',
  operator: '正在由智能体控制',
  stats: '连接详情',
  speed: '码率',
  frames: '帧率',
  latency: '延迟',
  milliseconds: '%s 毫秒',
  poorNetwork: '网络较差，%s 毫秒',
  dropped: '丢帧',
  codec: '画面',
  zoom: '缩放',
  limited: '管理员窗口阻止了远程输入。',
  displayWaiting: '正在等待这块显示器的画面…',
  displayConfirming: '正在等那台电脑确认用哪块显示器…',
  asleep: '显示器睡着了，点「唤醒」就能接着看。',
  asleepViewOnly: '显示器睡着了，要等那台电脑亮屏。',
  wake: '唤醒',
  captureFailed: '那台电脑暂时抓不到画面，正在自动重试。',
  noActiveDisplay: '那台电脑没有亮着的显示器。接上显示器或打开盖子，画面会自动出现。',
  screenLocked: '%s 已锁屏，请到那台电脑前解锁。',
  numberedLock: '%s 已锁屏',
  screenSaverViewOnly: '%1$s 正在运行屏幕保护程序。这部手机只是观看，所以%2$s 不会关掉它。它结束后，画面会自动出现。',
  screenSaverProtected: '%1$s 正在运行屏幕保护程序，退出它需要在那边登录，所以%2$s 关不掉它。有人登录后，画面会自动出现。',
  screenSaverActive: '%1$s 正在运行屏幕保护程序，%2$s 没能关掉它。它结束后，画面会自动出现。',
  privacyUncovered: '没能盖住 %s 的屏幕，旁边的人还看得到。',
  compatibility: '已切换到兼容视频模式。',
};

export function desktopStrings(language: string): DesktopStrings {
  return language.toLowerCase().startsWith('zh') ? ZH_DESKTOP : EN_DESKTOP;
}

export interface DesktopControlsStrings {
  windows: string;
  desktop: string;
  keyboard: string;
  controls: string;
  left: string;
  right: string;
  middle: string;
  wheel: string;
  viewing: string;
  taken: string;
  takenByAgent: string;
  waiting: string;
  hidden: string;
  disconnect: string;
  rotate: string;
  viewOnly: string;
  privacyScreen: string;
  privacyScreenRestricted: string;
  voice: string;
  sound: string;
  audioUnsupported: string;
  audioDenied: string;
  audioFailed: string;
  muteRemote: string;
  muteLocal: string;
  muteUnsupported: string;
  muteDenied: string;
  muteTimedOut: string;
  voicePreview: string;
  voiceRetry: string;
  voiceSend: string;
  voiceCheck: string;
  display: string;
  fit: string;
  touch: string;
  pointer: string;
  pointerSpeed: string;
  buttons: string;
  showLatency: string;
  shortcuts: string;
  copy: string;
  paste: string;
  undo: string;
  switchApp: string;
  quality: string;
  smooth: string;
  auto: string;
  crisp: string;
  native: string;
  pastePhone: string;
  pastePhoneContent: string;
  imageStored: string;
  imageProgress: string;
  imageLarge: string;
  imageFailed: string;
  noText: string;
  pasteFailed: string;
  pasteButtonHint: string;
  pasteUnavailable: string;
  pasteLocalOnly: string;
  pasteInputDropped: string;
  pasteDenied: string;
  clipboardTooLong: string;
  clipboardWriteFailed: string;
  release: string;
  released: string;
  hide: string;
  modifierHint: string;
  locked: string;
  active: string;
  backspace: string;
  enter: string;
}

const EN_CONTROLS: DesktopControlsStrings = {
  windows: 'All windows',
  desktop: 'Desktop',
  keyboard: 'Keyboard',
  controls: 'Controls',
  left: 'Left mouse button',
  right: 'Right mouse button',
  middle: 'Middle mouse button',
  wheel: 'Scroll wheel',
  viewing: 'View only is on. Turn it off in Controls first.',
  taken: '%s has control. Take over in Controls first.',
  takenByAgent: 'An agent has control. Take over in Controls first.',
  waiting: 'The desktop isn’t connected yet.',
  hidden: 'Controls hidden. Tap with three fingers to bring them back.',
  disconnect: 'Disconnect',
  rotate: 'Rotate screen',
  viewOnly: 'View only',
  privacyScreen: 'Privacy screen',
  privacyScreenRestricted: 'Only the device in control can uncover the screen',
  voice: 'Voice input',
  sound: 'Sound',
  audioUnsupported: "This computer can't share its sound",
  audioDenied: "Allow audio recording in that computer's system settings",
  audioFailed: 'The sound stopped. Tap to try again',
  muteRemote: 'Mute remote',
  muteLocal: "Someone there changed the sound, so it's no longer muted.",
  muteUnsupported: "That computer can't be muted on its own.",
  muteDenied: 'Take control to mute that computer.',
  muteTimedOut: 'That computer didn’t respond. Tap to try again.',
  voicePreview: 'Preview before sending to computer',
  voiceRetry: 'Retry',
  voiceSend: 'Send',
  voiceCheck: 'Check the computer before sending again. Some text may have arrived.',
  display: 'Switch display',
  fit: 'Fit screen',
  touch: 'Touch',
  pointer: 'Pointer',
  pointerSpeed: 'Pointer speed',
  buttons: 'Show mouse buttons',
  showLatency: 'Show latency',
  shortcuts: 'Shortcuts',
  copy: 'Copy',
  paste: 'Paste',
  undo: 'Undo',
  switchApp: 'Switch App',
  quality: 'Quality',
  smooth: 'Smooth',
  auto: 'Auto',
  crisp: 'Crisp',
  native: 'Native',
  pastePhone: 'Paste the phone’s text',
  pastePhoneContent: 'Paste from this device',
  imageStored: 'The image is on the other computer’s clipboard.',
  imageProgress: 'Transferring image · %s%',
  imageLarge: 'This image is too large to transfer.',
  imageFailed: 'Couldn’t transfer the image.',
  noText: 'No plain text to paste',
  pasteFailed: 'Couldn’t paste text',
  pasteButtonHint: 'Tap Paste in the remote desktop panel to share the new clipboard content.',
  pasteUnavailable: 'Couldn’t read the clipboard. Try copying again.',
  pasteLocalOnly: 'This content can only be used on this device and wasn’t pasted.',
  pasteInputDropped: 'Some recent input wasn’t sent.',
  pasteDenied: 'Clipboard access wasn’t granted. Tap Paste to try again.',
  clipboardTooLong: 'This text is too long to share. The limit is one million characters.',
  clipboardWriteFailed: 'Couldn’t copy the computer’s text to this device’s clipboard.',
  release: 'Release all keys',
  released: 'All keys released',
  hide: 'Hide keyboard',
  modifierHint: 'Tap for the next key or click. Double-tap to lock.',
  locked: 'Locked',
  active: 'Active',
  backspace: 'Backspace',
  enter: 'Enter',
};

const ZH_CONTROLS: DesktopControlsStrings = {
  // The joiners keep each word on one line.
  windows: '展\u2060开所\u2060有窗\u2060口',
  desktop: '显示桌面',
  keyboard: '键盘',
  controls: '操作',
  left: '鼠标左键',
  right: '鼠标右键',
  middle: '鼠标中键',
  wheel: '滚轮',
  viewing: '现在是仅观看，先在「操作」里关掉。',
  taken: '正在由 %s 控制，先在「操作」里接管。',
  takenByAgent: '正在由智能体控制，先在「操作」里接管。',
  waiting: '还没连上电脑。',
  hidden: '按键已隐藏，三指点一下可以恢复。',
  disconnect: '断开',
  rotate: '旋转屏幕',
  viewOnly: '仅观看',
  privacyScreen: '隐私屏',
  privacyScreenRestricted: '正在控制的那台设备才能撤掉隐私屏',
  voice: '说话',
  sound: '声音',
  audioUnsupported: '那台电脑还听不了声音',
  audioDenied: '那台电脑还没允许录制声音，在它的系统设置里打开',
  audioFailed: '声音断了，再点一次试试',
  muteRemote: '那边静音',
  muteLocal: '那边有人调了声音，已恢复现场的设置',
  muteUnsupported: '那台电脑不支持单独静音',
  muteDenied: '要先接管，才能让那边静音',
  muteTimedOut: '那台电脑没回应，再点一次试试',
  voicePreview: '发送到电脑前预览',
  voiceRetry: '重录',
  voiceSend: '发送',
  voiceCheck: '文字可能已部分输入，请先查看电脑再决定是否重发。',
  display: '换显示器',
  fit: '适合屏幕',
  touch: '屏幕触控',
  pointer: '鼠标指针',
  pointerSpeed: '指针速度',
  buttons: '显示鼠标按键',
  showLatency: '显示延迟',
  shortcuts: '快捷键',
  copy: '复制',
  paste: '粘贴',
  undo: '撤销',
  switchApp: '切换应用',
  quality: '画质',
  smooth: '流畅',
  auto: '自动',
  crisp: '清晰',
  native: '原画',
  pastePhone: '粘贴手机上的文字',
  pastePhoneContent: '粘贴手机上的内容',
  imageStored: '图已经在那边的剪贴板里了',
  imageProgress: '正在送图片 · %s%',
  imageLarge: '这张图太大，没有带过去',
  imageFailed: '图片没有传过去',
  noText: '没有可粘贴的纯文本',
  pasteFailed: '无法粘贴文字',
  pasteButtonHint: '请点远程桌面面板里的“粘贴”，发送手机上新复制的内容。',
  pasteUnavailable: '读不到剪贴板，请重新复制后再试。',
  pasteLocalOnly: '这段内容只能在手机上用，没粘过去',
  pasteInputDropped: '刚才的操作没发出去',
  pasteDenied: '没有获得剪贴板授权，请再点一次“粘贴”。',
  clipboardTooLong: '文字太长，最多可传送 100 万个字符。',
  clipboardWriteFailed: '无法将电脑上的文字写入本机剪贴板。',
  release: '松开所有按键',
  released: '已松开所有按键',
  hide: '收起键盘',
  modifierHint: '点一下管下一次按键或点击，连点两下锁住。',
  locked: '已锁定',
  active: '已启用',
  backspace: '退格',
  enter: '回车',
};

export function desktopControlsStrings(language: string): DesktopControlsStrings {
  return language.toLowerCase().startsWith('zh') ? ZH_CONTROLS : EN_CONTROLS;
}
