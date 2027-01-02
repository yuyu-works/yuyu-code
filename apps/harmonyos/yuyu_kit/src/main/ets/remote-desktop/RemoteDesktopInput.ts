// Keep the input wire format and key tracking rules in sync with src/shared/remote-desktop.ts.
import { utf8Encode } from '../crypto/BaseEncoding';

export type RemoteDesktopMode = 'control' | 'view';

export const REMOTE_DESKTOP_MAX_TEXT_BYTES = 4_096;

export const REMOTE_DESKTOP_MODIFIERS = ['meta', 'ctrl', 'alt', 'shift'] as const;
export type RemoteDesktopModifier = (typeof REMOTE_DESKTOP_MODIFIERS)[number];

export const REMOTE_DESKTOP_MOUSE_BUTTONS = ['left', 'right', 'middle'] as const;
export type RemoteDesktopMouseButton =
  (typeof REMOTE_DESKTOP_MOUSE_BUTTONS)[number] | 'back' | 'forward';

export function isRemoteDesktopSideButton(button: unknown): button is 'back' | 'forward' {
  return button === 'back' || button === 'forward';
}

export const REMOTE_DESKTOP_MOUSE_ACTIONS = ['down', 'up', 'click', 'doubleClick'] as const;
export type RemoteDesktopMouseAction = (typeof REMOTE_DESKTOP_MOUSE_ACTIONS)[number];

/** Most clicks in a row a `mouseButton` event can stand for. */
export const REMOTE_DESKTOP_MAX_CLICKS = 9;
/** A host that names this takes `clicks` on a `mouseButton` event. */
export const REMOTE_DESKTOP_CLICKS_CAPABILITY = 'input.clicks';
/** A host that names this accepts `back` and `forward` mouse buttons. */
export const REMOTE_DESKTOP_SIDE_BUTTONS_CAPABILITY = 'input.sideButtons';
/** A Mac host that names this keeps `ctrl` literal when a key event carries `literal: true`. */
export const REMOTE_DESKTOP_LITERAL_CAPABILITY = 'input.literal';

export const REMOTE_DESKTOP_KEY_ACTIONS = ['down', 'up', 'press'] as const;
export type RemoteDesktopKeyAction = (typeof REMOTE_DESKTOP_KEY_ACTIONS)[number];

export type RemoteDesktopInputEvent =
  | { kind: 'mouseMove'; x: number; y: number }
  | { kind: 'mouseMoveRel'; dx: number; dy: number }
  | {
      kind: 'mouseButton';
      button: RemoteDesktopMouseButton;
      action: RemoteDesktopMouseAction;
      x?: number;
      y?: number;
      modifiers?: RemoteDesktopModifier[];
      /** Which click in a row this is, 1 to 9. Only for a host with `input.clicks`. */
      clicks?: number;
    }
  | { kind: 'wheel'; deltaX: number; deltaY: number; x?: number; y?: number }
  | {
      kind: 'key';
      code: string;
      action: RemoteDesktopKeyAction;
      modifiers?: RemoteDesktopModifier[];
      /** A shortcut already expressed in the host's keys needs no keyboard remapping. */
      literal?: true;
    }
  | { kind: 'text'; text: string };

const KEY_CODE_RE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const PLUGIN_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]{1,64}))?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampUnit(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function isClickCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= REMOTE_DESKTOP_MAX_CLICKS;
}

function parseModifiers(value: unknown): RemoteDesktopModifier[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > REMOTE_DESKTOP_MODIFIERS.length) return null;
  const out: RemoteDesktopModifier[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !(REMOTE_DESKTOP_MODIFIERS as readonly string[]).includes(item)) {
      return null;
    }
    const mod = item as RemoteDesktopModifier;
    if (!out.includes(mod)) out.push(mod);
  }
  return out;
}

/**
 * Validates and normalizes an untrusted Remote Desktop input event.
 * Clamps normalized `[0, 1]` coordinates to bounds while rejecting malformed fields or oversized text.
 */
export function sanitizeRemoteDesktopInputEvent(value: unknown): RemoteDesktopInputEvent | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  switch (value.kind) {
    case 'mouseMove': {
      if (!isFiniteNum(value.x) || !isFiniteNum(value.y)) return null;
      return { kind: 'mouseMove', x: clampUnit(value.x), y: clampUnit(value.y) };
    }
    case 'mouseMoveRel': {
      if (!isFiniteNum(value.dx) || !isFiniteNum(value.dy)) return null;
      if (Math.abs(value.dx) > 10_000 || Math.abs(value.dy) > 10_000) return null;
      return { kind: 'mouseMoveRel', dx: value.dx, dy: value.dy };
    }
    case 'mouseButton': {
      if (
        typeof value.button !== 'string' ||
        (!isRemoteDesktopSideButton(value.button) &&
          !(REMOTE_DESKTOP_MOUSE_BUTTONS as readonly string[]).includes(value.button))
      ) {
        return null;
      }
      if (
        typeof value.action !== 'string' ||
        !(REMOTE_DESKTOP_MOUSE_ACTIONS as readonly string[]).includes(value.action)
      ) {
        return null;
      }
      const hasX = value.x !== undefined;
      const hasY = value.y !== undefined;
      if (hasX !== hasY) return null;
      if (hasX && (!isFiniteNum(value.x) || !isFiniteNum(value.y))) return null;
      const modifiers = parseModifiers(value.modifiers);
      if (modifiers === null) return null;
      return {
        kind: 'mouseButton',
        button: value.button as RemoteDesktopMouseButton,
        action: value.action as RemoteDesktopMouseAction,
        ...(hasX ? { x: clampUnit(value.x as number), y: clampUnit(value.y as number) } : {}),
        ...(modifiers !== undefined ? { modifiers } : {}),
        ...(!isRemoteDesktopSideButton(value.button) && isClickCount(value.clicks)
          ? { clicks: value.clicks }
          : {}),
      };
    }
    case 'wheel': {
      if (!isFiniteNum(value.deltaX) || !isFiniteNum(value.deltaY)) return null;
      if (Math.abs(value.deltaX) > 10_000 || Math.abs(value.deltaY) > 10_000) return null;
      const hasX = value.x !== undefined;
      const hasY = value.y !== undefined;
      if (hasX !== hasY) return null;
      if (hasX && (!isFiniteNum(value.x) || !isFiniteNum(value.y))) return null;
      return {
        kind: 'wheel',
        deltaX: value.deltaX,
        deltaY: value.deltaY,
        ...(hasX ? { x: clampUnit(value.x as number), y: clampUnit(value.y as number) } : {}),
      };
    }
    case 'key': {
      if (typeof value.code !== 'string' || !KEY_CODE_RE.test(value.code)) return null;
      if (
        typeof value.action !== 'string' ||
        !(REMOTE_DESKTOP_KEY_ACTIONS as readonly string[]).includes(value.action)
      ) {
        return null;
      }
      const modifiers = parseModifiers(value.modifiers);
      if (modifiers === null) return null;
      return {
        kind: 'key',
        code: value.code,
        action: value.action as RemoteDesktopKeyAction,
        ...(value.literal === true ? { literal: true as const } : {}),
        ...(modifiers !== undefined ? { modifiers } : {}),
      };
    }
    case 'text': {
      if (
        typeof value.text !== 'string' ||
        value.text.length === 0 ||
        value.text.length > REMOTE_DESKTOP_MAX_TEXT_BYTES
      )
        return null;
      if (utf8Encode(value.text).byteLength > REMOTE_DESKTOP_MAX_TEXT_BYTES) return null;
      return { kind: 'text', text: value.text };
    }
    default:
      return null;
  }
}

/** Key codes intercepted on the viewer stage even when full shortcut capture is off. */
export const REMOTE_DESKTOP_CAPTURE_BYPASS_CODES: ReadonlySet<string> = new Set([
  'Tab',
  'Escape',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'Space',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/** Standalone system shortcut modifier key codes that can initiate OS/app focus switches. */
export const REMOTE_DESKTOP_SYSTEM_MODIFIER_CODES: ReadonlySet<string> = new Set([
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
]);

export interface RemoteDesktopModifierFlagsLike {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export interface RemoteDesktopKeyboardInputLike extends RemoteDesktopModifierFlagsLike {
  code: string;
  isComposing?: boolean;
  keyCode?: number;
}

export type RemoteDesktopKeyInputEvent = Extract<RemoteDesktopInputEvent, { kind: 'key' }>;

export interface RemoteDesktopKeyPlan {
  event: RemoteDesktopKeyInputEvent | null;
  intercept: boolean;
}

export interface RemoteDesktopTrackedKeyPlan {
  events: RemoteDesktopKeyInputEvent[];
  intercept: boolean;
}

function keyModifiersOf(key: RemoteDesktopModifierFlagsLike): RemoteDesktopModifier[] {
  const modifiers: RemoteDesktopModifier[] = [];
  if (key.metaKey) modifiers.push('meta');
  if (key.ctrlKey) modifiers.push('ctrl');
  if (key.altKey) modifiers.push('alt');
  if (key.shiftKey) modifiers.push('shift');
  return modifiers;
}

function modifierKindOfCode(code: string): RemoteDesktopModifier | null {
  switch (code) {
    case 'MetaLeft':
    case 'MetaRight':
    case 'OSLeft':
    case 'OSRight':
      return 'meta';
    case 'ControlLeft':
    case 'ControlRight':
      return 'ctrl';
    case 'AltLeft':
    case 'AltRight':
      return 'alt';
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'shift';
    default:
      return null;
  }
}

function isModifierFlagActive(flags: RemoteDesktopModifierFlagsLike, mod: RemoteDesktopModifier): boolean {
  switch (mod) {
    case 'meta':
      return flags.metaKey;
    case 'ctrl':
      return flags.ctrlKey;
    case 'alt':
      return flags.altKey;
    case 'shift':
      return flags.shiftKey;
  }
}

/**
 * Decides whether a viewer keyboard event should be intercepted locally and forwarded to the
 * remote host as a `key` input event.
 */
export function planRemoteDesktopKeyEvent(
  action: 'down' | 'up',
  key: RemoteDesktopKeyboardInputLike,
  options: { mode: RemoteDesktopMode; captureShortcuts?: boolean },
): RemoteDesktopKeyPlan {
  if (options.mode !== 'control') return { event: null, intercept: false };
  if (key.isComposing || key.keyCode === 229) return { event: null, intercept: false };

  const captureShortcuts = options.captureShortcuts === true;
  const hasSystemMod = key.metaKey || key.ctrlKey || key.altKey;
  const isStandaloneSystemMod = REMOTE_DESKTOP_SYSTEM_MODIFIER_CODES.has(key.code);
  // When shortcut capture is off, do not forward standalone OS-shortcut modifiers or local
  // window/clipboard/app-switch combos; otherwise local focus switches swallow keyup and strand
  // held modifiers on the remote host.
  const isUncapturedLocalShortcut =
    !captureShortcuts &&
    (isStandaloneSystemMod ||
      (hasSystemMod && (key.code === 'KeyW' || key.code === 'KeyQ')) ||
      ((key.metaKey || key.ctrlKey) && key.code === 'KeyV') ||
      ((key.metaKey || key.altKey) && key.code === 'Tab'));

  if (isUncapturedLocalShortcut) {
    return { event: null, intercept: false };
  }

  if (action === 'down') {
    const intercept = captureShortcuts || REMOTE_DESKTOP_CAPTURE_BYPASS_CODES.has(key.code) || hasSystemMod;
    const event = key.code
      ? {
          kind: 'key' as const,
          code: key.code,
          action: 'down' as const,
          modifiers: keyModifiersOf(key),
        }
      : null;
    return { event, intercept };
  }

  const event = key.code
    ? {
        kind: 'key' as const,
        code: key.code,
        action: 'up' as const,
        modifiers: keyModifiersOf(key),
      }
    : null;
  return { event, intercept: false };
}

interface TrackedPressedKey {
  modKind: RemoteDesktopModifier | null;
  /** Whether the initial down event reported this modifier active in DOM modifier flags. */
  reportedInModifiers: boolean;
  /** Whether the down event bypassed Mac Ctrl->Command remapping. */
  literal?: boolean;
}

/**
 * Tracks physical key codes currently held down by a Remote Desktop viewer session so that:
 * - Unmatched `keyup` events (for keys suppressed by local shortcuts or IME) are never leaked.
 * - Previously sent `keydown` events always receive a matching `keyup` even if `captureShortcuts`
 *   changes mid-hold.
 * - Stale held modifiers whose `keyup` was swallowed by the local OS are healed on the next key
 *   or pointer event.
 * - `releaseAll()` emits symmetric `up` events in reverse press order on blur, visibility hide,
 *   capture toggle, mode switch, display switch, or disconnect.
 */
export class RemoteDesktopKeyTracker {
  private readonly pressed = new Map<string, TrackedPressedKey>();

  plan(
    action: 'down' | 'up',
    key: RemoteDesktopKeyboardInputLike,
    options: { mode: RemoteDesktopMode; captureShortcuts?: boolean },
  ): RemoteDesktopTrackedKeyPlan {
    if (options.mode !== 'control' || key.isComposing || key.keyCode === 229) {
      return { events: [], intercept: false };
    }

    const plan = planRemoteDesktopKeyEvent(action, key, options);
    const events: RemoteDesktopKeyInputEvent[] = [];

    if (action === 'down') {
      this.collectStaleModifiers(key, key.code, events);
      if (!plan.event) {
        return { events, intercept: plan.intercept };
      }
      const modKind = modifierKindOfCode(plan.event.code);
      if (this.pressed.has(plan.event.code)) {
        // Deduplicate key-repeat downs for held modifiers while preserving regular key repeat.
        if (modKind !== null) {
          return { events, intercept: plan.intercept };
        }
      } else {
        this.pressed.set(plan.event.code, {
          modKind,
          reportedInModifiers: modKind !== null && isModifierFlagActive(key, modKind),
        });
      }
      events.push(plan.event);
      return { events, intercept: plan.intercept };
    }

    if (key.code && this.pressed.delete(key.code)) {
      events.push(
        plan.event ?? {
          kind: 'key',
          code: key.code,
          action: 'up',
          modifiers: keyModifiersOf(key),
        },
      );
    }
    this.collectStaleModifiers(key, undefined, events);
    return { events, intercept: plan.intercept };
  }

  /** Heals any tracked modifier whose flag is now inactive (e.g. after a swallowed keyup). */
  reconcileModifiers(flags: RemoteDesktopModifierFlagsLike): RemoteDesktopKeyInputEvent[] {
    const events: RemoteDesktopKeyInputEvent[] = [];
    this.collectStaleModifiers(flags, undefined, events);
    return events;
  }

  /** Keeps tracker state in sync when raw `RemoteDesktopInputEvent`s bypass `plan()`. */
  recordEvent(event: RemoteDesktopInputEvent): void {
    if (event.kind !== 'key') return;
    if (event.action === 'down') {
      if (!this.pressed.has(event.code)) {
        const modKind = modifierKindOfCode(event.code);
        this.pressed.set(event.code, {
          modKind,
          reportedInModifiers: modKind !== null && (event.modifiers?.includes(modKind) ?? false),
          literal: event.literal === true,
        });
      }
    } else if (event.action === 'up') {
      this.pressed.delete(event.code);
    }
  }

  /** Releases every currently tracked pressed key in reverse press order (keys before modifiers). */
  releaseAll(): RemoteDesktopKeyInputEvent[] {
    if (this.pressed.size === 0) return [];
    const entries = [...this.pressed.entries()].reverse();
    this.pressed.clear();
    return entries.map(([code, tracked]) => ({
      kind: 'key',
      code,
      action: 'up',
      modifiers: [],
      ...(tracked.literal ? { literal: true as const } : {}),
    }));
  }

  clear(): void {
    this.pressed.clear();
  }

  has(code: string): boolean {
    return this.pressed.has(code);
  }

  pressedCodes(): string[] {
    return [...this.pressed.keys()];
  }

  get size(): number {
    return this.pressed.size;
  }

  private collectStaleModifiers(
    flags: RemoteDesktopModifierFlagsLike,
    excludeCode: string | undefined,
    out: RemoteDesktopKeyInputEvent[],
  ): void {
    for (const [code, tracked] of [...this.pressed.entries()].reverse()) {
      if (code === excludeCode) continue;
      if (!tracked.reportedInModifiers || tracked.modKind === null) continue;
      if (!isModifierFlagActive(flags, tracked.modKind)) {
        this.pressed.delete(code);
        out.push({ kind: 'key', code, action: 'up', modifiers: [] });
      }
    }
  }
}

// HarmonyOS KeyCode values for wired and Bluetooth keyboards. Leave system keys local.
const PHYSICAL_KEYS: Record<number, string> = {
  2012: 'ArrowUp',
  2013: 'ArrowDown',
  2014: 'ArrowLeft',
  2015: 'ArrowRight',
  2016: 'Enter',
  2043: 'Comma',
  2044: 'Period',
  2045: 'AltLeft',
  2046: 'AltRight',
  2047: 'ShiftLeft',
  2048: 'ShiftRight',
  2049: 'Tab',
  2050: 'Space',
  2054: 'Enter',
  2055: 'Backspace',
  2056: 'Backquote',
  2057: 'Minus',
  2058: 'Equal',
  2059: 'BracketLeft',
  2060: 'BracketRight',
  2061: 'Backslash',
  2062: 'Semicolon',
  2063: 'Quote',
  2064: 'Slash',
  2067: 'ContextMenu',
  2068: 'PageUp',
  2069: 'PageDown',
  2070: 'Escape',
  2071: 'Delete',
  2072: 'ControlLeft',
  2073: 'ControlRight',
  2074: 'CapsLock',
  2075: 'ScrollLock',
  2076: 'MetaLeft',
  2077: 'MetaRight',
  2079: 'PrintScreen',
  2080: 'Pause',
  2081: 'Home',
  2082: 'End',
  2083: 'Insert',
  2102: 'NumLock',
  2113: 'NumpadDivide',
  2114: 'NumpadMultiply',
  2115: 'NumpadSubtract',
  2116: 'NumpadAdd',
  2117: 'NumpadDecimal',
  2118: 'NumpadComma',
  2119: 'NumpadEnter',
  2120: 'NumpadEqual',
  2121: 'NumpadParenLeft',
  2122: 'NumpadParenRight',
  2602: 'IntlBackslash',
  2603: 'IntlRo',
  2615: 'IntlYen',
};

export function harmonyKeyCodeToW3C(keyCode: number): string | undefined {
  if (!Number.isInteger(keyCode)) return undefined;
  if (keyCode >= 2000 && keyCode <= 2009) return 'Digit' + (keyCode - 2000);
  if (keyCode >= 2017 && keyCode <= 2042) return 'Key' + String.fromCharCode(65 + keyCode - 2017);
  if (keyCode >= 2090 && keyCode <= 2101) return 'F' + (keyCode - 2089);
  if (keyCode >= 2103 && keyCode <= 2112) return 'Numpad' + (keyCode - 2103);
  if (keyCode >= 2816 && keyCode <= 2827) return 'F' + (keyCode - 2803);
  return PHYSICAL_KEYS[keyCode];
}

export function pluginSupportsRemoteDesktopInputReleaseAll(version?: string | null): boolean {
  const match = version?.trim().match(PLUGIN_SEMVER_RE);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && (minor > 1 || (minor === 1 && Number(match[3]) > 0)));
}
