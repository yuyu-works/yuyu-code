import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { RemoteDesktopKeyInputEvent, RemoteDesktopModifier } from './RemoteDesktopInput';

export type ShortcutOS = 'mac' | 'windows';

export interface ShortcutKey {
  code: string;
  modifiers: RemoteDesktopModifier[];
}

export interface RemoteDesktopShortcut {
  id: string;
  name?: string;
  key?: ShortcutKey;
}

export interface RemoteDesktopShortcuts {
  mac?: RemoteDesktopShortcut[];
  windows?: RemoteDesktopShortcut[];
}

interface Binding {
  mac: ShortcutKey;
  windows: ShortcutKey;
}

function key(code: string, first: RemoteDesktopModifier, second?: RemoteDesktopModifier): ShortcutKey {
  return { code, modifiers: second ? [first, second] : [first] };
}

function primary(code: string): Binding {
  return { mac: key(code, 'meta'), windows: key(code, 'ctrl') };
}

// Presets store only an ID. Resolve their keys for the controlled computer.
const PRESETS = new Map<string, Binding>([
  ['copy', primary('KeyC')],
  ['paste', primary('KeyV')],
  ['undo', primary('KeyZ')],
  ['switchApp', { mac: key('Tab', 'meta'), windows: key('Tab', 'alt') }],
  ['screenshot', { mac: key('Digit4', 'shift', 'meta'), windows: key('KeyS', 'meta', 'shift') }],
  ['selectAll', primary('KeyA')],
  ['save', primary('KeyS')],
  ['closeWindow', { mac: key('KeyW', 'meta'), windows: key('F4', 'alt') }],
  ['newTab', primary('KeyT')],
  ['search', { mac: key('Space', 'meta'), windows: key('KeyS', 'meta') }],
  ['inputSource', { mac: key('Space', 'ctrl'), windows: key('Space', 'meta') }],
  ['forceQuit', { mac: key('Escape', 'alt', 'meta'), windows: key('Escape', 'ctrl', 'shift') }],
]);

export const SHORTCUT_IDS: string[] = Array.from(PRESETS.keys());
export const MAX_SHORTCUTS = 24;
export const MAX_SHORTCUT_NAME = 16;

export function shortcutOS(platform: string): ShortcutOS {
  const lower = platform.trim().toLowerCase();
  const apple = /^(darwin|macos|ios|ipados)(\s|$)/.test(lower) || lower.startsWith('mac os') ||
    lower === 'mac' || lower === 'ipad' || lower === 'iphone';
  return apple ? 'mac' : 'windows';
}

export function newShortcutId(): string {
  const bytes = currentCryptoPrimitives().randomBytes(32);
  const random = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let id = 'u-';
  for (let i = 0; i < 8; i++) id += (random.getUint32(i * 4) % 36).toString(36);
  return id;
}

interface KeyLabel {
  mac: string;
  windows: string;
}

interface ModifierKey extends KeyLabel {
  code: string;
}

const MODIFIERS = new Map<RemoteDesktopModifier, ModifierKey>([
  ['ctrl', { code: 'ControlLeft', mac: '⌃', windows: 'Ctrl' }],
  ['alt', { code: 'AltLeft', mac: '⌥', windows: 'Alt' }],
  ['shift', { code: 'ShiftLeft', mac: '⇧', windows: 'Shift' }],
  ['meta', { code: 'MetaLeft', mac: '⌘', windows: 'Win' }],
]);

const SPECIAL = new Map<string, KeyLabel>([
  ['Tab', { mac: '⇥', windows: 'Tab' }],
  ['Escape', { mac: '⎋', windows: 'Esc' }],
  ['Enter', { mac: '↩', windows: 'Enter' }],
  ['Backspace', { mac: '⌫', windows: 'Backspace' }],
  ['Delete', { mac: '⌦', windows: 'Del' }],
]);

const COMMON = new Map<string, string>([
  ['ArrowUp', '↑'], ['ArrowDown', '↓'], ['ArrowLeft', '←'], ['ArrowRight', '→'],
  ['Backquote', '\u0060'], ['Minus', '-'], ['Equal', '='], ['BracketLeft', '['], ['BracketRight', ']'],
  ['Backslash', '\\'], ['Semicolon', ';'], ['Quote', "'"], ['Comma', ','], ['Period', '.'], ['Slash', '/'],
  ['Home', 'Home'], ['End', 'End'], ['PageUp', 'PageUp'], ['PageDown', 'PageDown'], ['Insert', 'Insert'],
  ['CapsLock', 'CapsLock'], ['PrintScreen', 'PrintScreen'], ['ScrollLock', 'ScrollLock'], ['Pause', 'Pause'],
]);

const KEY_CODE = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Numpad([0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter))$/;

export function isShortcutCode(code: string): boolean {
  return typeof code === 'string' && (code === 'Space' || COMMON.has(code) || SPECIAL.has(code) || KEY_CODE.test(code));
}

function validKey(value: ShortcutKey): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !isShortcutCode(value.code)) return false;
  const held = value.modifiers;
  if (!Array.isArray(held) || held.length > MODIFIERS.size) return false;
  for (let i = 0; i < held.length; i++) {
    if (!MODIFIERS.has(held[i]) || held.indexOf(held[i]) !== i) return false;
  }
  return true;
}

export function readShortcut(raw: RemoteDesktopShortcut): RemoteDesktopShortcut | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string') return undefined;
  const id = raw.id;
  if (PRESETS.has(id)) {
    if (raw.name !== undefined || raw.key !== undefined) return undefined;
    return { id };
  }
  if (!/^u-[a-z0-9]{8}$/.test(id) || !raw.key || !validKey(raw.key)) return undefined;
  if (raw.name !== undefined && typeof raw.name !== 'string') return undefined;
  const name = raw.name?.trim();
  if (name && (name.length > MAX_SHORTCUT_NAME * 2 || Array.from(name).length > MAX_SHORTCUT_NAME ||
      /[\u0000-\u001f\u007f-\u009f]/.test(name))) return undefined;
  const clean: RemoteDesktopShortcut = { id, key: { code: raw.key.code, modifiers: raw.key.modifiers.slice() } };
  if (name) clean.name = name;
  return clean;
}

function readList(list: RemoteDesktopShortcut[]): RemoteDesktopShortcut[] {
  const items: RemoteDesktopShortcut[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const item = readShortcut(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (items.length === MAX_SHORTCUTS) break;
  }
  return items;
}

export function readRemoteDesktopShortcuts(raw: Object | null | undefined): RemoteDesktopShortcuts {
  const clean: RemoteDesktopShortcuts = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
  const settings = raw as RemoteDesktopShortcuts;
  if (Array.isArray(settings.mac)) clean.mac = readList(settings.mac);
  if (Array.isArray(settings.windows)) clean.windows = readList(settings.windows);
  return clean;
}

export function shortcutsFor(settings: RemoteDesktopShortcuts | undefined, os: ShortcutOS): RemoteDesktopShortcut[] {
  const saved = os === 'mac' ? settings?.mac : settings?.windows;
  // An empty list is an explicit choice.
  return saved ?? SHORTCUT_IDS.slice(0, 5).map((id): RemoteDesktopShortcut => ({ id }));
}

export function shortcutLabelKey(id: string, os: ShortcutOS): string {
  if (os === 'windows' && id === 'search') return 'searchWindows';
  if (os === 'windows' && id === 'forceQuit') return 'taskManager';
  return id;
}

export function shortcutKey(item: RemoteDesktopShortcut, os: ShortcutOS): ShortcutKey {
  if (item.key) return item.key;
  const preset = PRESETS.get(item.id);
  if (!preset) throw new RangeError('Invalid desktop shortcut');
  const binding = os === 'mac' ? preset.mac : preset.windows;
  return { code: binding.code, modifiers: binding.modifiers.slice() };
}

export function shortcutSymbol(value: ShortcutKey, os: ShortcutOS, space: string): string {
  const parts: string[] = [];
  for (const mod of value.modifiers) {
    const label = MODIFIERS.get(mod);
    if (label) parts.push(os === 'mac' ? label.mac : label.windows);
  }
  const special = SPECIAL.get(value.code);
  if (value.code === 'Space') parts.push(space);
  else if (special) parts.push(os === 'mac' ? special.mac : special.windows);
  else parts.push(COMMON.get(value.code) ?? value.code.replace(/^(Key|Digit)/, ''));
  return parts.join(os === 'mac' ? '' : '+');
}

// Each transition reports the modifiers held after the key goes down or up.
export function shortcutEvents(value: ShortcutKey): RemoteDesktopKeyInputEvent[] {
  if (!validKey(value)) return [];
  const events: RemoteDesktopKeyInputEvent[] = [];
  const held: RemoteDesktopModifier[] = [];
  const emit = (code: string, action: 'down' | 'up'): void => {
    events.push({ kind: 'key', code, action, modifiers: held.slice() });
  };
  for (const mod of value.modifiers) {
    held.push(mod);
    emit(MODIFIERS.get(mod)!.code, 'down');
  }
  emit(value.code, 'down');
  emit(value.code, 'up');
  while (held.length) emit(MODIFIERS.get(held.pop()!)!.code, 'up');
  return events;
}
