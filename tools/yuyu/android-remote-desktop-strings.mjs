import { MAC_CONTROL, MAC_SCREEN } from './ios-strings.mjs'

// The viewer can offer different actions while waiting for a picture.
export const DESKTOP_PICTURE_TEXT = [
  ['Wake', '唤醒'],
  ['%@ is locked', '%@ 已锁屏'],
  ['Waiting for the lock screen…', '正在等锁屏画面'],
  ['The display is asleep. Tap Wake to continue.', '显示器睡着了，点「唤醒」就能接着看。'],
  ['The display is asleep. The picture returns when it wakes.', '显示器睡着了，要等那台电脑亮屏。'],
  [
    'No display is on at that computer. Connect one or open the lid, and the picture will appear.',
    '那台电脑没有亮着的显示器。接上显示器或打开盖子，画面会自动出现。',
  ],
  [
    `That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow Yuyu Code under ${MAC_SCREEN.en} and ${MAC_CONTROL.en}, then retry.`,
    `那台电脑没有给录屏或辅助功能权限。请在它的系统设置里，为鱼鱼 Code 打开${MAC_SCREEN.zh}和${MAC_CONTROL.zh}，再重试。`,
  ],
  ['Screen recording or control permission was revoked', '录屏或控制权限已被收回'],
  ['Couldn’t copy to this phone', '没能写进手机的剪贴板'],
  [
    'That computer can’t capture its screen right now. Retrying automatically.',
    '那台电脑暂时抓不到画面，正在自动重试。',
  ],
]

export const OLD_SHORTCUT_KEYS = [
  'Show shortcuts',
  "Couldn't load shortcuts. Try again.",
  "Couldn't save shortcuts. Try again.",
  'Screenshot (remote desktop)',
  'Search (Mac shortcut)',
  'Input source',
  'Tap to add',
  'Create a shortcut',
  'Press a key',
  'Try on the computer',
]

export const OLD_PICTURE_KEYS = [
  'That computer hasn’t allowed Screen Recording or Accessibility. Turn it on in its System Settings, then retry.',
  'Screen Recording or Accessibility permission was revoked on the computer.',
  'Host display is asleep and could not be woken.',
  'No active display is available on the host computer.',
  ...OLD_SHORTCUT_KEYS,
]

export const DESKTOP_MUTE_TEXT = [
  ['Mute remote', '那边静音'],
  [
    "Someone there changed the sound, so it's no longer muted.",
    '那边有人调了声音，已恢复现场的设置',
  ],
  ["That computer can't be muted on its own.", '那台电脑不支持单独静音'],
  ['Take control to mute that computer.', '要先接管，才能让那边静音'],
]

export const DESKTOP_SHORTCUT_TEXT = [
  ['Keep at hand', '放在手边'],
  ['At hand', '放在手边'],
  ['Others', '其他'],
  ['Add (shortcut)', '加一个'],
  ['Add a shortcut', '加一个快捷键'],
  ['Hold (shortcut)', '按住'],
  ['Then press', '再按'],
  ['Letters and numbers', '字母和数字'],
  ['Function keys', '功能键'],
  ['Name (shortcut)', '名字'],
  ['Save (shortcut)', '存好'],
  ['Delete (shortcut)', '删掉'],
  ['Press the keys to add', '按下要加的键'],
  ['50 at most', '最多 50 个'],
  ['You already have this one', '已经有这一个了'],
  ['Couldn’t save. Try again.', '没存上，再试一次'],
  ['Couldn’t load. Try again.', '读不到，再试一次'],
  [
    'This shortcut was deleted. Save again to add it as a new one.',
    '这个快捷键已经删掉了。再点「保存」，会当新的加上。',
  ],
  ['Shortcut, %@', '快捷键，%@'],
  ['Space', '空格'],
  ['Spotlight', '聚焦搜索'],
  ['Start menu', '开始菜单'],
  ['Mission Control', '展开所有窗口'],
  ['Task view', '任务视图'],
  ['Show desktop', '显示桌面'],
  ['Capture a selection', '截取选定区域'],
  ['Force quit', '强制退出应用'],
  ['Task Manager', '任务管理器'],
  ['Lock screen', '锁定屏幕'],
  ['Cut', '剪切'],
  ['Close window', '关闭窗口'],
  ['New tab (remote desktop)', '新标签页'],
  ['Reopen closed tab', '重开关掉的标签页'],
  ['New window', '新建窗口'],
  ['Reload (shortcut)', '刷新'],
  ['Minimize window', '最小化窗口'],
  ['Hide app', '隐藏应用'],
  ['Switch input source', '切换输入法'],
  ['Capture the screen', '截取整个屏幕'],
  ['Screenshot tools', '截屏工具'],
  ['File Explorer', '文件资源管理器'],
  ['Clipboard history', '剪贴板历史'],
]

export const REMOTE_DESKTOP_ENGLISH = [
  ['Add (shortcut)', 'Add'],
  ['Hold (shortcut)', 'Hold'],
  ['Name (shortcut)', 'Name'],
  ['Save (shortcut)', 'Save'],
  ['Delete (shortcut)', 'Delete'],
  ['New tab (remote desktop)', 'New tab'],
  ['Reload (shortcut)', 'Reload'],
  ['Desktop (remote desktop)', 'Desktop'],
  ['Controls (remote desktop)', 'Controls'],
  ['Touch (remote desktop)', 'Touch'],
  ['Pointer (remote desktop)', 'Pointer'],
  ['Quality (remote desktop)', 'Quality'],
  ['Hide keyboard (remote desktop)', 'Hide keyboard'],
]

export const REMOTE_DESKTOP_TEXT = [
  ...DESKTOP_PICTURE_TEXT,
  ...DESKTOP_MUTE_TEXT,
  ...DESKTOP_SHORTCUT_TEXT,
]
