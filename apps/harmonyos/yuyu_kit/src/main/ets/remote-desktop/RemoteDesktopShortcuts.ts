import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { RemoteDesktopKeyInputEvent, RemoteDesktopModifier } from './RemoteDesktopInput';

export type ShortcutOS = 'mac' | 'windows';

export interface ShortcutKey {
  code: string;
  modifiers: RemoteDesktopModifier[];
}

export interface RemoteDesktopShortcut {
  id: string;
  hand?: true;
  off?: true;
  name?: string;
  key?: ShortcutKey;
}

export interface RemoteDesktopShortcuts {
  mac?: RemoteDesktopShortcut[];
  windows?: RemoteDesktopShortcut[];
}

interface Binding {
  mac?: ShortcutKey;
  windows?: ShortcutKey;
}

function key(code: string, first?: RemoteDesktopModifier, second?: RemoteDesktopModifier): ShortcutKey {
  if (first !== undefined && second !== undefined) return { code, modifiers: [first, second] };
  if (first !== undefined) return { code, modifiers: [first] };
  return { code, modifiers: [] };
}

function primary(code: string): Binding {
  return { mac: key(code, 'meta'), windows: key(code, 'ctrl') };
}

// Presets store only an ID plus hand/off delta flags. Their order is the factory order in Others.
const PRESETS = new Map<string, Binding>([
  ['copy', primary('KeyC')],
  ['paste', primary('KeyV')],
  ['undo', primary('KeyZ')],
  ['switchApp', { mac: key('Tab', 'meta'), windows: key('Tab', 'alt') }],
  ['search', { mac: key('Space', 'meta') }],
  ['startMenu', { windows: key('MetaLeft') }],
  ['allWindows', { mac: key('ArrowUp', 'ctrl') }],
  ['taskView', { windows: key('Tab', 'meta') }],
  ['showDesktop', { mac: key('F11'), windows: key('KeyD', 'meta') }],
  ['screenshot', { mac: key('Digit4', 'shift', 'meta'), windows: key('KeyS', 'meta', 'shift') }],
  ['forceQuit', { mac: key('Escape', 'alt', 'meta') }],
  ['taskManager', { windows: key('Escape', 'ctrl', 'shift') }],
  ['lockScreen', { mac: key('KeyQ', 'ctrl', 'meta') }],
  ['selectAll', primary('KeyA')],
  ['save', primary('KeyS')],
]);

export const SHORTCUT_IDS: string[] = Array.from(PRESETS.keys());
export const MAX_SHORTCUTS = 50;
export const MAX_SHORTCUT_NAME = 24;

export function presetIdsFor(os: ShortcutOS): string[] {
  const out: string[] = [];
  for (const id of SHORTCUT_IDS) {
    const binding = PRESETS.get(id);
    if (binding && (os === 'mac' ? binding.mac !== undefined : binding.windows !== undefined)) {
      out.push(id);
    }
  }
  return out;
}

export function isPresetFor(id: string, os: ShortcutOS): boolean {
  const binding = PRESETS.get(id);
  if (!binding) return false;
  return os === 'mac' ? binding.mac !== undefined : binding.windows !== undefined;
}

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
  ['Escape', { mac: 'Esc', windows: 'Esc' }],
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

function isStandaloneWinKey(value: ShortcutKey): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    value.code === 'MetaLeft' && Array.isArray(value.modifiers) && value.modifiers.length === 0;
}

export function isShortcutKey(value: ShortcutKey, os?: ShortcutOS): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const held = value.modifiers;
  if (!Array.isArray(held)) return false;
  if (value.code === 'MetaLeft') return os === 'windows' && held.length === 0;
  if (!isShortcutCode(value.code) || held.length > MODIFIERS.size) return false;
  for (let i = 0; i < held.length; i++) {
    if (!MODIFIERS.has(held[i]) || held.indexOf(held[i]) !== i) return false;
  }
  return true;
}

export function isValidCustomKey(value: ShortcutKey, os?: ShortcutOS): boolean {
  return isShortcutKey(value, os);
}

export function cleanShortcutName(raw: string | undefined): { ok: boolean; name?: string } {
  if (raw === undefined) return { ok: true };
  if (typeof raw !== 'string') return { ok: false };
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return { ok: false };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  if (trimmed.length > MAX_SHORTCUT_NAME * 2 || Array.from(trimmed).length > MAX_SHORTCUT_NAME) {
    return { ok: false };
  }
  return { ok: true, name: trimmed };
}

export function readShortcut(raw: RemoteDesktopShortcut, os?: ShortcutOS): RemoteDesktopShortcut | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string') return undefined;
  const id = raw.id;
  const isOff = raw.off === true;
  const isHand = raw.hand === true;
  if (PRESETS.has(id)) {
    if (os !== undefined && !isPresetFor(id, os)) return undefined;
    if (raw.name !== undefined || raw.key !== undefined) return undefined;
    if (isOff) return { id, off: true };
    if (isHand) return { id, hand: true };
    return undefined;
  }
  if (!/^u-[a-z0-9]{8}$/.test(id) || !raw.key || !isShortcutKey(raw.key, os)) return undefined;
  const checked = cleanShortcutName(raw.name);
  if (!checked.ok) return undefined;
  const clean: RemoteDesktopShortcut = {
    id,
    key: { code: raw.key.code, modifiers: raw.key.modifiers.slice() },
  };
  if (checked.name !== undefined) clean.name = checked.name;
  if (isHand) clean.hand = true;
  return clean;
}

function readList(list: RemoteDesktopShortcut[], os: ShortcutOS): RemoteDesktopShortcut[] {
  const items: RemoteDesktopShortcut[] = [];
  const seen = new Set<string>();
  let customCount = 0;
  for (const raw of list) {
    const item = readShortcut(raw, os);
    if (!item || seen.has(item.id)) continue;
    if (item.key !== undefined) {
      if (customCount >= MAX_SHORTCUTS) continue;
      customCount++;
    }
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

export function readRemoteDesktopShortcuts(raw: Object | null | undefined): RemoteDesktopShortcuts {
  const clean: RemoteDesktopShortcuts = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
  const settings = raw as RemoteDesktopShortcuts;
  if (Array.isArray(settings.mac)) clean.mac = readList(settings.mac, 'mac');
  if (Array.isArray(settings.windows)) clean.windows = readList(settings.windows, 'windows');
  return clean;
}

// Nothing saved means an empty hand strip and factory presets in Others.
export function shortcutsFor(settings: RemoteDesktopShortcuts | undefined, os: ShortcutOS): RemoteDesktopShortcut[] {
  const saved = os === 'mac' ? settings?.mac : settings?.windows;
  if (!saved) return [];
  return readList(saved, os);
}

export function shortcutKey(item: RemoteDesktopShortcut, os: ShortcutOS): ShortcutKey {
  if (item.key) return { code: item.key.code, modifiers: item.key.modifiers.slice() };
  const preset = PRESETS.get(item.id);
  const binding = preset ? (os === 'mac' ? preset.mac : preset.windows) : undefined;
  if (!binding) throw new RangeError('Invalid desktop shortcut');
  return { code: binding.code, modifiers: binding.modifiers.slice() };
}

export function needsLiteralControl(os: ShortcutOS, value: ShortcutKey): boolean {
  return os === 'mac' && value.modifiers.includes('ctrl');
}

export function shortcutCanSend(item: RemoteDesktopShortcut, os: ShortcutOS, supportsLiteral: boolean): boolean {
  return !needsLiteralControl(os, shortcutKey(item, os)) || supportsLiteral;
}

export function shortcutSymbol(value: ShortcutKey, os: ShortcutOS, space: string): string {
  if (isStandaloneWinKey(value)) return os === 'mac' ? '⌘' : 'Win';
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
export function shortcutEvents(value: ShortcutKey, literal: boolean = false): RemoteDesktopKeyInputEvent[] {
  if (isStandaloneWinKey(value)) {
    const down: RemoteDesktopKeyInputEvent = { kind: 'key', code: 'MetaLeft', action: 'down', modifiers: ['meta'] };
    const up: RemoteDesktopKeyInputEvent = { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] };
    if (literal) {
      down.literal = true;
      up.literal = true;
    }
    return [down, up];
  }
  if (!isValidCustomKey(value)) return [];
  const events: RemoteDesktopKeyInputEvent[] = [];
  const held: RemoteDesktopModifier[] = [];
  const emit = (code: string, action: 'down' | 'up'): void => {
    const ev: RemoteDesktopKeyInputEvent = { kind: 'key', code, action, modifiers: held.slice() };
    if (literal) ev.literal = true;
    events.push(ev);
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
