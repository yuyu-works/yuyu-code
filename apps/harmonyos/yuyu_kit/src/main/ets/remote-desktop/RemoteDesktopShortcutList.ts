import type { RemoteDesktopModifier } from './RemoteDesktopInput';
import {
  MAX_SHORTCUTS, cleanShortcutName, isPresetFor, isValidCustomKey, presetIdsFor,
  readRemoteDesktopShortcuts, readShortcut, shortcutKey, shortcutsFor,
} from './RemoteDesktopShortcuts';
import type { RemoteDesktopShortcut, ShortcutKey, ShortcutOS } from './RemoteDesktopShortcuts';

export interface ShortcutGroups {
  hand: RemoteDesktopShortcut[];
  others: RemoteDesktopShortcut[];
  total: number;
}

export type ShortcutMutationError = 'limit' | 'duplicate' | 'invalid';
export type ShortcutEditError = 'full' | 'duplicate' | 'invalid';

export interface ShortcutMutationResult {
  ok: boolean;
  items: RemoteDesktopShortcut[];
  error?: ShortcutMutationError;
}

export interface ShortcutEditResult {
  items?: RemoteDesktopShortcut[];
  error?: ShortcutEditError;
}

export interface ShortcutEdit {
  kind: 'pin' | 'unpin' | 'delete' | 'move' | 'add' | 'edit';
  id?: string;
  target?: string;
  after?: boolean;
  item?: RemoteDesktopShortcut;
  nameChanged?: boolean;
}

export interface ShortcutDraft {
  id: string;
  key: ShortcutKey;
  name?: string;
  hand: boolean;
  nameEdited: boolean;
}

interface RecognizedCombo {
  id: string;
  key: ShortcutKey;
  zh: string;
  en: string;
}

const MAC_ORDER: RemoteDesktopModifier[] = ['ctrl', 'alt', 'shift', 'meta'];
const WIN_ORDER: RemoteDesktopModifier[] = ['meta', 'ctrl', 'alt', 'shift'];
const FIXED_PANEL_IDS: string[] = ['copy', 'paste', 'undo', 'switchApp'];
const KEYBOARD_ONLY_PRESETS = new Set<string>(['copy', 'paste', 'undo', 'selectAll', 'save']);

const MAC_RECOGNIZED: RecognizedCombo[] = [
  { id: 'cut', key: { code: 'KeyX', modifiers: ['meta'] }, zh: '剪切', en: 'Cut' },
  { id: 'redo', key: { code: 'KeyZ', modifiers: ['shift', 'meta'] }, zh: '重做', en: 'Redo' },
  { id: 'closeWindow', key: { code: 'KeyW', modifiers: ['meta'] }, zh: '关闭窗口', en: 'Close window' },
  { id: 'quitApp', key: { code: 'KeyQ', modifiers: ['meta'] }, zh: '退出应用', en: 'Quit app' },
  { id: 'newTab', key: { code: 'KeyT', modifiers: ['meta'] }, zh: '新标签页', en: 'New tab' },
  { id: 'reopenTab', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, zh: '重开关掉的标签页', en: 'Reopen closed tab' },
  { id: 'newWindow', key: { code: 'KeyN', modifiers: ['meta'] }, zh: '新建窗口', en: 'New window' },
  { id: 'find', key: { code: 'KeyF', modifiers: ['meta'] }, zh: '查找', en: 'Find' },
  { id: 'reload', key: { code: 'KeyR', modifiers: ['meta'] }, zh: '刷新', en: 'Reload' },
  { id: 'minimize', key: { code: 'KeyM', modifiers: ['meta'] }, zh: '最小化窗口', en: 'Minimize window' },
  { id: 'hide', key: { code: 'KeyH', modifiers: ['meta'] }, zh: '隐藏应用', en: 'Hide app' },
  { id: 'inputSource', key: { code: 'Space', modifiers: ['ctrl'] }, zh: '切换输入法', en: 'Switch input source' },
  { id: 'captureScreen', key: { code: 'Digit3', modifiers: ['shift', 'meta'] }, zh: '截取整个屏幕', en: 'Capture the screen' },
  { id: 'screenshotTools', key: { code: 'Digit5', modifiers: ['shift', 'meta'] }, zh: '截屏工具', en: 'Screenshot tools' },
];

const WIN_RECOGNIZED: RecognizedCombo[] = [
  { id: 'cut', key: { code: 'KeyX', modifiers: ['ctrl'] }, zh: '剪切', en: 'Cut' },
  { id: 'redo', key: { code: 'KeyY', modifiers: ['ctrl'] }, zh: '重做', en: 'Redo' },
  { id: 'closeWindow', key: { code: 'F4', modifiers: ['alt'] }, zh: '关闭窗口', en: 'Close window' },
  { id: 'newTab', key: { code: 'KeyT', modifiers: ['ctrl'] }, zh: '新标签页', en: 'New tab' },
  { id: 'reopenTab', key: { code: 'KeyT', modifiers: ['ctrl', 'shift'] }, zh: '重开关掉的标签页', en: 'Reopen closed tab' },
  { id: 'newWindow', key: { code: 'KeyN', modifiers: ['ctrl'] }, zh: '新建窗口', en: 'New window' },
  { id: 'find', key: { code: 'KeyF', modifiers: ['ctrl'] }, zh: '查找', en: 'Find' },
  { id: 'reload', key: { code: 'F5', modifiers: [] }, zh: '刷新', en: 'Reload' },
  { id: 'explorer', key: { code: 'KeyE', modifiers: ['meta'] }, zh: '文件资源管理器', en: 'File Explorer' },
  { id: 'run', key: { code: 'KeyR', modifiers: ['meta'] }, zh: '运行', en: 'Run' },
  { id: 'clipboardHistory', key: { code: 'KeyV', modifiers: ['meta'] }, zh: '剪贴板历史', en: 'Clipboard history' },
  { id: 'inputSource', key: { code: 'Space', modifiers: ['meta'] }, zh: '切换输入法', en: 'Switch input source' },
];

function cleanDelta(stored: RemoteDesktopShortcut[], os: ShortcutOS): RemoteDesktopShortcut[] {
  if (os === 'mac') return shortcutsFor(readRemoteDesktopShortcuts({ mac: stored }), 'mac');
  return shortcutsFor(readRemoteDesktopShortcuts({ windows: stored }), 'windows');
}

function cloneItem(item: RemoteDesktopShortcut): RemoteDesktopShortcut {
  const copy: RemoteDesktopShortcut = { id: item.id };
  if (item.hand === true) copy.hand = true;
  if (item.off === true) copy.off = true;
  if (item.name !== undefined) copy.name = item.name;
  if (item.key !== undefined) copy.key = { code: item.key.code, modifiers: item.key.modifiers.slice() };
  return copy;
}

export function canonicalModifiers(modifiers: RemoteDesktopModifier[], os: ShortcutOS): RemoteDesktopModifier[] {
  const order = os === 'mac' ? MAC_ORDER : WIN_ORDER;
  const out: RemoteDesktopModifier[] = [];
  for (const mod of order) {
    if (modifiers.includes(mod)) out.push(mod);
  }
  return out;
}

export function canonicalShortcutKey(value: ShortcutKey, os: ShortcutOS): ShortcutKey {
  return { code: value.code, modifiers: canonicalModifiers(value.modifiers, os) };
}

export function sameShortcutKey(a: ShortcutKey, b: ShortcutKey): boolean {
  if (a.code !== b.code || a.modifiers.length !== b.modifiers.length) return false;
  for (let i = 0; i < a.modifiers.length; i++) {
    if (!b.modifiers.includes(a.modifiers[i])) return false;
  }
  return true;
}

export function matchingPresetId(value: ShortcutKey, os: ShortcutOS): string | undefined {
  for (const id of presetIdsFor(os)) {
    if (sameShortcutKey(shortcutKey({ id }, os), value)) return id;
  }
  return undefined;
}

export function recognizedShortcut(value: ShortcutKey, os: ShortcutOS): string | undefined {
  const preset = matchingPresetId(value, os);
  if (preset !== undefined) return preset;
  const table = os === 'mac' ? MAC_RECOGNIZED : WIN_RECOGNIZED;
  for (let i = 0; i < table.length; i++) {
    if (sameShortcutKey(table[i].key, value)) return table[i].id;
  }
  return undefined;
}

export function recognizedExtraName(value: ShortcutKey, os: ShortcutOS, zh: boolean): string | undefined {
  const table = os === 'mac' ? MAC_RECOGNIZED : WIN_RECOGNIZED;
  for (let i = 0; i < table.length; i++) {
    if (sameShortcutKey(table[i].key, value)) return zh ? table[i].zh : table[i].en;
  }
  return undefined;
}

export function shortcutGroups(stored: RemoteDesktopShortcut[], os: ShortcutOS): ShortcutGroups {
  const clean = cleanDelta(stored, os);
  const hand: RemoteDesktopShortcut[] = [];
  const customOthers: RemoteDesktopShortcut[] = [];
  const seenInDelta = new Set<string>();
  for (let i = 0; i < clean.length; i++) {
    const item = clean[i];
    seenInDelta.add(item.id);
    if (item.hand === true && item.off !== true) {
      if (hand.length < MAX_SHORTCUTS) hand.push(cloneItem(item));
    } else if (item.key !== undefined && item.hand !== true) {
      customOthers.push(cloneItem(item));
    }
  }
  const allOthers: RemoteDesktopShortcut[] = customOthers;
  for (const id of presetIdsFor(os)) {
    if (!seenInDelta.has(id)) allOthers.push({ id });
  }
  const others = allOthers.slice(0, Math.max(0, MAX_SHORTCUTS - hand.length));
  return { hand, others, total: hand.length + others.length };
}

export function desktopMenuShortcuts(stored: RemoteDesktopShortcut[], os: ShortcutOS): RemoteDesktopShortcut[] {
  const groups = shortcutGroups(stored, os);
  const out: RemoteDesktopShortcut[] = [];
  for (let i = 0; i < groups.hand.length; i++) out.push(cloneItem(groups.hand[i]));
  for (let i = 0; i < groups.others.length; i++) {
    const item = groups.others[i];
    if (item.key === undefined && !KEYBOARD_ONLY_PRESETS.has(item.id)) out.push(cloneItem(item));
  }
  for (let i = 0; i < groups.others.length; i++) {
    const item = groups.others[i];
    if (item.key !== undefined) out.push(cloneItem(item));
  }
  return out;
}

// Fixed four first, then hand items, then remaining custom items, without duplicates.
export function panelShortcuts(stored: RemoteDesktopShortcut[], os: ShortcutOS): RemoteDesktopShortcut[] {
  const groups = shortcutGroups(stored, os);
  const out: RemoteDesktopShortcut[] = [];
  const seen = new Set<string>();
  for (const id of FIXED_PANEL_IDS) {
    if (isPresetFor(id, os)) {
      out.push({ id });
      seen.add(id);
    }
  }
  for (let i = 0; i < groups.hand.length; i++) {
    const item = groups.hand[i];
    if (!seen.has(item.id)) {
      out.push(cloneItem(item));
      seen.add(item.id);
    }
  }
  for (let i = 0; i < groups.others.length; i++) {
    const item = groups.others[i];
    if (item.key !== undefined && !seen.has(item.id)) {
      out.push(cloneItem(item));
      seen.add(item.id);
    }
  }
  return out;
}

// Shared edit reducer matching src/shared/remote-desktop-shortcuts.ts and rd-shortcut-vectors.json.
export function applyShortcutEdit(
  base: RemoteDesktopShortcut[],
  os: ShortcutOS,
  edit: ShortcutEdit,
): ShortcutEditResult {
  const clean = cleanDelta(base, os);
  const groups = shortcutGroups(clean, os);
  const rows: RemoteDesktopShortcut[] = [];
  for (let i = 0; i < groups.hand.length; i++) rows.push(groups.hand[i]);
  for (let i = 0; i < groups.others.length; i++) rows.push(groups.others[i]);
  const items: RemoteDesktopShortcut[] = clean.map((row: RemoteDesktopShortcut): RemoteDesktopShortcut => cloneItem(row));

  const remove = (id: string): void => {
    const idx = items.findIndex((row: RemoteDesktopShortcut): boolean => row.id === id);
    if (idx >= 0) items.splice(idx, 1);
  };
  const replace = (id: string, row: RemoteDesktopShortcut): void => {
    const idx = items.findIndex((entry: RemoteDesktopShortcut): boolean => entry.id === id);
    if (idx < 0) items.push(row);
    else items[idx] = row;
  };

  if (edit.kind === 'add' || edit.kind === 'edit') {
    if (!edit.item) return { error: 'invalid' };
    const item = readShortcut(edit.item, os);
    if (!item || !item.key) return { error: 'invalid' };
    const match = rows.find((row: RemoteDesktopShortcut): boolean => sameShortcutKey(shortcutKey(row, os), item.key!));
    if (edit.kind === 'add') {
      if (match && (match.key !== undefined || edit.nameChanged === true || match.hand === true || item.hand !== true)) {
        return { error: 'duplicate' };
      }
      if (rows.length >= MAX_SHORTCUTS) return { error: 'full' };
      const preset = matchingPresetId(item.key, os);
      if (preset !== undefined && edit.nameChanged !== true) {
        remove(preset);
        if (item.hand === true) items.push({ id: preset, hand: true });
        return { items };
      }
      if (items.some((row: RemoteDesktopShortcut): boolean => row.id === item.id)) return { error: 'invalid' };
      items.push(item);
      return { items };
    }
    const old = rows.find((row: RemoteDesktopShortcut): boolean => row.id === edit.id);
    if (!old) return { error: 'invalid' };
    if (old.key === undefined && edit.nameChanged === false && sameShortcutKey(shortcutKey(old, os), item.key)) {
      return { items: base };
    }
    if (match && match.id !== edit.id) return { error: 'duplicate' };
    const updated: RemoteDesktopShortcut = {
      id: old.key ? old.id : item.id,
      key: { code: item.key.code, modifiers: item.key.modifiers.slice() },
    };
    if (item.name !== undefined) updated.name = item.name;
    if (old.hand === true) updated.hand = true;
    if (!old.key && items.some((row: RemoteDesktopShortcut): boolean => row.id === updated.id)) {
      return { error: 'invalid' };
    }
    replace(old.id, updated);
    if (!old.key) items.push({ id: old.id, off: true });
    return { items };
  }

  const old = rows.find((row: RemoteDesktopShortcut): boolean => row.id === edit.id);
  if (!old) return { error: 'invalid' };
  if (edit.kind === 'pin') {
    if (old.hand !== true) {
      remove(old.id);
      const pinned = cloneItem(old);
      pinned.hand = true;
      items.push(pinned);
    }
    return { items };
  }
  if (edit.kind === 'unpin') {
    if (old.key !== undefined) {
      const unpinned: RemoteDesktopShortcut = {
        id: old.id,
        key: { code: old.key.code, modifiers: old.key.modifiers.slice() },
      };
      if (old.name !== undefined) unpinned.name = old.name;
      replace(old.id, unpinned);
    } else {
      remove(old.id);
    }
    return { items };
  }
  if (edit.kind === 'delete') {
    if (old.key !== undefined) remove(old.id);
    else replace(old.id, { id: old.id, off: true });
    return { items };
  }
  // move
  const target = edit.target;
  if (old.hand !== true || !target || old.id === target ||
    !groups.hand.some((row: RemoteDesktopShortcut): boolean => row.id === target)) {
    return { error: 'invalid' };
  }
  remove(old.id);
  const idx = items.findIndex((row: RemoteDesktopShortcut): boolean => row.id === target);
  if (idx < 0) return { error: 'invalid' };
  items.splice(idx + (edit.after === true ? 1 : 0), 0, cloneItem(old));
  return { items };
}

export function hasDuplicateShortcutKey(
  stored: RemoteDesktopShortcut[],
  os: ShortcutOS,
  value: ShortcutKey,
  ignoreId?: string,
  allowPresetRestore: boolean = false,
): boolean {
  const groups = shortcutGroups(stored, os);
  let match: RemoteDesktopShortcut | undefined;
  for (let i = 0; i < groups.hand.length; i++) {
    const item = groups.hand[i];
    if (item.id !== ignoreId && sameShortcutKey(shortcutKey(item, os), value)) {
      match = item;
      break;
    }
  }
  if (!match) {
    for (let i = 0; i < groups.others.length; i++) {
      const item = groups.others[i];
      if (item.id !== ignoreId && sameShortcutKey(shortcutKey(item, os), value)) {
        match = item;
        break;
      }
    }
  }
  if (!match) return false;
  if (allowPresetRestore && !match.key && match.hand !== true && matchingPresetId(value, os) !== undefined) {
    return false;
  }
  return true;
}

function toMutation(result: ShortcutEditResult, fallback: RemoteDesktopShortcut[]): ShortcutMutationResult {
  if (result.items !== undefined) return { ok: true, items: result.items };
  const err: ShortcutMutationError = result.error === 'full' ? 'limit' : (result.error ?? 'invalid');
  return { ok: false, items: fallback, error: err };
}

// Plus: place at the end of At hand.
export function pinShortcut(stored: RemoteDesktopShortcut[], os: ShortcutOS, id: string): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  return toMutation(applyShortcutEdit(clean, os, { kind: 'pin', id }), clean);
}

// Minus: move from At hand into Others.
export function unpinShortcut(stored: RemoteDesktopShortcut[], os: ShortcutOS, id: string): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  return toMutation(applyShortcutEdit(clean, os, { kind: 'unpin', id }), clean);
}

// Drag: reorder within At hand only.
export function moveHandShortcut(
  stored: RemoteDesktopShortcut[],
  os: ShortcutOS,
  from: number,
  to: number,
): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  const hand = shortcutGroups(clean, os).hand;
  if (from < 0 || from >= hand.length || to < 0 || to >= hand.length || from === to) {
    return { ok: true, items: clean };
  }
  return toMutation(applyShortcutEdit(clean, os, {
    kind: 'move', id: hand[from].id, target: hand[to].id, after: to > from,
  }), clean);
}

export function addShortcut(
  stored: RemoteDesktopShortcut[],
  os: ShortcutOS,
  draft: ShortcutDraft,
): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  const checkedName = cleanShortcutName(draft.name);
  if (!checkedName.ok || !isValidCustomKey(draft.key, os)) {
    return { ok: false, items: clean, error: 'invalid' };
  }
  const item: RemoteDesktopShortcut = {
    id: draft.id,
    key: canonicalShortcutKey(draft.key, os),
  };
  if (checkedName.name !== undefined) item.name = checkedName.name;
  if (draft.hand) item.hand = true;
  return toMutation(applyShortcutEdit(clean, os, {
    kind: 'add', item, nameChanged: draft.nameEdited,
  }), clean);
}

export function editShortcut(
  stored: RemoteDesktopShortcut[],
  os: ShortcutOS,
  targetId: string,
  draft: ShortcutDraft,
): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  const checkedName = cleanShortcutName(draft.name);
  if (!checkedName.ok) return { ok: false, items: clean, error: 'invalid' };

  const wasHand = shortcutGroups(clean, os).hand.some((row: RemoteDesktopShortcut): boolean => row.id === targetId);
  const targetIsPreset = isPresetFor(targetId, os);
  if (targetIsPreset) {
    const presetKey = shortcutKey({ id: targetId }, os);
    if (sameShortcutKey(presetKey, draft.key) && !draft.nameEdited) {
      if (draft.hand === wasHand) return { ok: true, items: stored };
      return draft.hand ? pinShortcut(clean, os, targetId) : unpinShortcut(clean, os, targetId);
    }
  }
  if (!isValidCustomKey(draft.key, os)) return { ok: false, items: clean, error: 'invalid' };
  const item: RemoteDesktopShortcut = {
    id: targetIsPreset ? draft.id : targetId,
    key: canonicalShortcutKey(draft.key, os),
  };
  if (checkedName.name !== undefined) item.name = checkedName.name;
  const edited = applyShortcutEdit(clean, os, { kind: 'edit', id: targetId, item });
  if (edited.items === undefined) return toMutation(edited, clean);
  if (draft.hand === wasHand) return { ok: true, items: edited.items };
  const nextId = targetIsPreset ? item.id : targetId;
  return draft.hand ? pinShortcut(edited.items, os, nextId) : unpinShortcut(edited.items, os, nextId);
}

export function deleteShortcut(stored: RemoteDesktopShortcut[], os: ShortcutOS, targetId: string): ShortcutMutationResult {
  const clean = cleanDelta(stored, os);
  return toMutation(applyShortcutEdit(clean, os, { kind: 'delete', id: targetId }), clean);
}
