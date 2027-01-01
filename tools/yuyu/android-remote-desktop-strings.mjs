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

export const OLD_PICTURE_KEYS = [
  'That computer hasn’t allowed Screen Recording or Accessibility. Turn it on in its System Settings, then retry.',
  'Screen Recording or Accessibility permission was revoked on the computer.',
  'Host display is asleep and could not be woken.',
  'No active display is available on the host computer.',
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
  ['Show shortcuts', '显示快捷键'],
  ["Couldn't load shortcuts. Try again.", '读不到，再试一次'],
  ["Couldn't save shortcuts. Try again.", '没存上，再试一次'],
  ['Shortcut, %@', '快捷键，%@'],
  ['Screenshot (remote desktop)', '截图'],
  ['Close window', '关窗口'],
  ['New tab (remote desktop)', '新标签页'],
  ['Search (Mac shortcut)', '聚焦搜索'],
  ['Input source', '切输入法'],
  ['Force quit', '强制退出'],
  ['Task Manager', '任务管理器'],
  ['Space', '空格'],
  ['Tap to add', '点一下加上'],
  ['Create a shortcut', '自己拼一个'],
  ['Press a key', '按一个键'],
  ['Try on the computer', '在电脑上试一下'],
  ['Add (shortcut)', '加上'],
  ['Name (shortcut)', '名字'],
]

export const REMOTE_DESKTOP_ENGLISH = [
  ['Screenshot (remote desktop)', 'Screenshot'],
  ['New tab (remote desktop)', 'New tab'],
  ['Search (Mac shortcut)', 'Search'],
  ['Add (shortcut)', 'Add'],
  ['Name (shortcut)', 'Name'],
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
