import { shortcutKey, shortcutLabelKey, shortcutSymbol } from '@yuyu/kit';
import type { RemoteDesktopShortcut, ShortcutOS } from '@yuyu/kit';

export interface DesktopShortcutStrings {
  title: string;
  failed: string;
  notSaved: string;
  edit: string;
  done: string;
  back: string;
  remove: string;
  reorder: string;
  moveUp: string;
  moveDown: string;
  tapToAdd: string;
  make: string;
  add: string;
  pressKey: string;
  invalidKey: string;
  name: string;
  optional: string;
  tryOnComputer: string;
  space: string;
  enter: string;
  deleteKey: string;
  up: string;
  down: string;
  left: string;
  right: string;
  shortcut: string;
}

const EN_SHORTCUTS: DesktopShortcutStrings = {
  title: 'Shortcuts',
  failed: 'Could not load shortcuts. Try again.',
  notSaved: 'Could not save shortcuts. Try again.',
  edit: 'Edit shortcuts',
  done: 'Done',
  back: 'Back',
  remove: 'Remove ',
  reorder: 'Reorder ',
  moveUp: 'Move up',
  moveDown: 'Move down',
  tapToAdd: 'Tap to add',
  make: 'Create a shortcut',
  add: 'Add',
  pressKey: 'Press a key',
  invalidKey: 'Unsupported key. Choose another key.',
  name: 'Name',
  optional: 'Optional',
  tryOnComputer: 'Try on computer',
  space: 'Space',
  enter: 'Enter',
  deleteKey: 'Delete',
  up: 'Up arrow',
  down: 'Down arrow',
  left: 'Left arrow',
  right: 'Right arrow',
  shortcut: 'Shortcut, ',
};

const ZH_SHORTCUTS: DesktopShortcutStrings = {
  title: '快捷键',
  failed: '读不到，再试一次',
  notSaved: '没存上，再试一次',
  edit: '编辑快捷键',
  done: '完成',
  back: '返回',
  remove: '去掉',
  reorder: '调整顺序，',
  moveUp: '上移',
  moveDown: '下移',
  tapToAdd: '点一下加上',
  make: '自己拼一个',
  add: '加上',
  pressKey: '按一个键',
  invalidKey: '不支持这个按键，请换一个。',
  name: '名字',
  optional: '选填',
  tryOnComputer: '在电脑上试一下',
  space: '空格',
  enter: '回车',
  deleteKey: '删除',
  up: '上方向键',
  down: '下方向键',
  left: '左方向键',
  right: '右方向键',
  shortcut: '快捷键，',
};

export function desktopShortcutStrings(language: string): DesktopShortcutStrings {
  return language.toLowerCase().startsWith('zh') ? ZH_SHORTCUTS : EN_SHORTCUTS;
}

export function desktopShortcutSymbol(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  return shortcutSymbol(shortcutKey(item, os), os, desktopShortcutStrings(language).space);
}

export function desktopShortcutName(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  if (item.key) return item.name || desktopShortcutSymbol(language, os, item);
  const zh = language.toLowerCase().startsWith('zh');
  switch (shortcutLabelKey(item.id, os)) {
    case 'copy': return zh ? '复制' : 'Copy';
    case 'paste': return zh ? '粘贴' : 'Paste';
    case 'undo': return zh ? '撤销' : 'Undo';
    case 'switchApp': return zh ? '切换应用' : 'Switch app';
    case 'screenshot': return zh ? '截图' : 'Screenshot';
    case 'selectAll': return zh ? '全选' : 'Select all';
    case 'save': return zh ? '保存' : 'Save';
    case 'closeWindow': return zh ? '关窗口' : 'Close window';
    case 'newTab': return zh ? '新标签页' : 'New tab';
    case 'search': return zh ? '聚焦搜索' : 'Search';
    case 'searchWindows': return zh ? '搜索' : 'Search';
    case 'inputSource': return zh ? '切输入法' : 'Input source';
    case 'forceQuit': return zh ? '强制退出' : 'Force quit';
    case 'taskManager': return zh ? '任务管理器' : 'Task Manager';
    default: return '';
  }
}

export function desktopShortcutA11y(language: string, os: ShortcutOS, item: RemoteDesktopShortcut): string {
  return desktopShortcutStrings(language).shortcut + desktopShortcutName(language, os, item);
}
