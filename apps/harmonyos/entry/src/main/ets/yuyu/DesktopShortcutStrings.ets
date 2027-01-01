import { matchingPresetId, recognizedExtraName, shortcutKey, shortcutSymbol } from '@yuyu/kit';
import type { RemoteDesktopShortcut, ShortcutKey, ShortcutOS } from '@yuyu/kit';
import { desktopControlsStrings } from './RemoteDesktopStrings';

export interface DesktopShortcutStrings {
  title: string;
  done: string;
  manage: string;
  add: string;
  addTitle: string;
  cancel: string;
  save: string;
  remove: string;
  atHand: string;
  keepAtHand: string;
  others: string;
  hold: string;
  thenPress: string;
  lettersAndNumbers: string;
  functionKeys: string;
  otherKeys: string;
  name: string;
  limitReached: string;
  duplicate: string;
  failed: string;
  notSaved: string;
  pin: string;
  unpin: string;
  reorder: string;
  moveUp: string;
  moveDown: string;
  space: string;
  enter: string;
  deleteKey: string;
  backspace: string;
  up: string;
  down: string;
  left: string;
  right: string;
  shortcut: string;
  pickKey: string;
}

const EN_SHORTCUTS: DesktopShortcutStrings = {
  title: 'Shortcuts',
  done: 'Done',
  manage: 'Manage',
  add: 'Add',
  addTitle: 'Add a shortcut',
  cancel: 'Cancel',
  save: 'Save',
  remove: 'Delete',
  atHand: 'At hand',
  keepAtHand: 'Keep at hand',
  others: 'Others',
  hold: 'Hold',
  thenPress: 'Then press',
  lettersAndNumbers: 'Letters and numbers',
  functionKeys: 'Function keys',
  otherKeys: 'Other',
  name: 'Name',
  limitReached: '50 at most',
  duplicate: 'You already have this one',
  failed: 'Couldn’t load. Try again.',
  notSaved: 'Couldn’t save. Try again.',
  pin: 'Add to hand, ',
  unpin: 'Move to others, ',
  reorder: 'Reorder ',
  moveUp: 'Move up',
  moveDown: 'Move down',
  space: 'Space',
  enter: 'Enter',
  deleteKey: 'Delete',
  backspace: 'Backspace',
  up: 'Up arrow',
  down: 'Down arrow',
  left: 'Left arrow',
  right: 'Right arrow',
  shortcut: 'Shortcut, ',
  pickKey: 'Choose keys below',
};

const ZH_SHORTCUTS: DesktopShortcutStrings = {
  title: '快捷键',
  done: '完成',
  manage: '管理',
  add: '加一个',
  addTitle: '加一个快捷键',
  cancel: '取消',
  save: '存好',
  remove: '删掉',
  atHand: '放在手边',
  keepAtHand: '放在手边',
  others: '其他',
  hold: '按住',
  thenPress: '再按',
  lettersAndNumbers: '字母和数字',
  functionKeys: '功能键',
  otherKeys: '其他',
  name: '名字',
  limitReached: '最多 50 个',
  duplicate: '已经有这一个了',
  failed: '读不到，再试一次',
  notSaved: '没存上，再试一次',
  pin: '放到手边，',
  unpin: '移到其他，',
  reorder: '调整顺序，',
  moveUp: '上移',
  moveDown: '下移',
  space: '空格',
  enter: '回车',
  deleteKey: '删除',
  backspace: '退格',
  up: '上方向键',
  down: '下方向键',
  left: '左方向键',
  right: '右方向键',
  shortcut: '快捷键，',
  pickKey: '点下面选按键',
};

export function desktopShortcutStrings(language: string): DesktopShortcutStrings {
  return language.toLowerCase().startsWith('zh') ? ZH_SHORTCUTS : EN_SHORTCUTS;
}

export function desktopShortcutSymbol(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  return shortcutSymbol(shortcutKey(item, os), os, desktopShortcutStrings(language).space);
}

export function desktopShortcutPresetName(language: string, id: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const controls = desktopControlsStrings(language);
  switch (id) {
    case 'copy': return zh ? '复制' : 'Copy';
    case 'paste': return zh ? '粘贴' : 'Paste';
    case 'undo': return zh ? '撤销' : 'Undo';
    case 'switchApp': return zh ? '切换应用' : 'Switch app';
    case 'search': return zh ? '聚焦搜索' : 'Spotlight';
    case 'startMenu': return zh ? '开始菜单' : 'Start menu';
    case 'allWindows': return controls.windows.replace(/\u2060/g, '');
    case 'taskView': return zh ? '任务视图' : 'Task view';
    case 'showDesktop': return controls.desktop;
    case 'screenshot': return zh ? '截取选定区域' : 'Capture a selection';
    case 'forceQuit': return zh ? '强制退出应用' : 'Force quit';
    case 'taskManager': return zh ? '任务管理器' : 'Task Manager';
    case 'lockScreen': return zh ? '锁定屏幕' : 'Lock screen';
    case 'selectAll': return zh ? '全选' : 'Select all';
    case 'save': return zh ? '保存' : 'Save';
    default: return '';
  }
}

export function desktopShortcutName(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  if (item.key) return item.name || desktopShortcutSymbol(language, os, item);
  return desktopShortcutPresetName(language, item.id);
}

export function desktopShortcutRecognizedName(language: string, os: ShortcutOS, value: ShortcutKey): string | undefined {
  const preset = matchingPresetId(value, os);
  if (preset !== undefined) return desktopShortcutPresetName(language, preset);
  return recognizedExtraName(value, os, language.toLowerCase().startsWith('zh'));
}

export function desktopShortcutA11y(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  return desktopShortcutStrings(language).shortcut + desktopShortcutName(language, os, item);
}
