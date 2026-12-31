// Host Computer Use read-only state models, shortcut validator & OS platform resolver,
// ported 1:1 from Kettu for iOS (ComputerUseState.swift, iOS PR #89).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

export type ComputerPermission = 'granted' | 'denied' | 'not-determined' | 'unknown';

export type ComputerSessionType = 'x11' | 'wayland' | string;

export type ComputerHostOS = 'macOS' | 'windows' | 'linux';

export type ComputerUseSupport = 'loading' | 'supported' | 'unsupported' | 'older';

export interface ComputerUseAllowedApp {
  id: string;
  name: string;
}

export interface HostComputerUseSettings {
  enabled: boolean;
  allowedApps: ComputerUseAllowedApp[];
  pauseOnUse: boolean;
  stopShortcut: string;
}

export interface ComputerUseStatus {
  driver: boolean;
  accessibility?: ComputerPermission;
  screenRecording?: ComputerPermission;
  sessionType?: ComputerSessionType;
  desktop?: string;
}

export type ComputerUseLinuxKind = 'x11' | 'waylandGNOME' | 'waylandKDE' | 'waylandOther' | 'none';

export interface ComputerUsePlatformDisplayMacOS {
  kind: 'macOS';
  accessibility: ComputerPermission;
  screenRecording: ComputerPermission;
}

export interface ComputerUsePlatformDisplayWindows {
  kind: 'windows';
}

export interface ComputerUsePlatformDisplayLinux {
  kind: 'linux';
  linuxKind: ComputerUseLinuxKind;
  desktop?: string;
}

export interface ComputerUsePlatformDisplayNone {
  kind: 'none';
}

export type ComputerUsePlatformDisplay =
  | ComputerUsePlatformDisplayMacOS
  | ComputerUsePlatformDisplayWindows
  | ComputerUsePlatformDisplayLinux
  | ComputerUsePlatformDisplayNone;

export function parseComputerPermission(raw: string): ComputerPermission {
  if (raw === 'granted' || raw === 'denied' || raw === 'not-determined') {
    return raw;
  }
  return 'unknown';
}

export function defaultHostComputerUseSettings(): HostComputerUseSettings {
  return {
    enabled: false,
    allowedApps: [],
    pauseOnUse: true,
    stopShortcut: '',
  };
}

export function detectComputerHostOS(system: string): ComputerHostOS | undefined {
  const lower = system.trim().toLowerCase();
  if (lower.length === 0) return undefined;
  if (lower.includes('mac') || lower.includes('darwin')) return 'macOS';
  if (lower.includes('win')) return 'windows';
  if (lower.includes('linux')) return 'linux';
  return undefined;
}

export function resolveComputerUseSupport(hasDetails: boolean, computerUseFlag: boolean | undefined): ComputerUseSupport {
  if (!hasDetails) return 'loading';
  if (computerUseFlag === true) return 'supported';
  if (computerUseFlag === false) return 'unsupported';
  return 'older';
}

const VALID_MODIFIERS: Set<string> = new Set<string>(['Control', 'Alt', 'Shift', 'Command', 'Super']);
const VALID_NAMED_KEYS: Set<string> = new Set<string>([
  'Space', 'Tab', 'Up', 'Down', 'Left', 'Right',
  'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete',
]);
const VALID_PUNCTUATION: string = ".,;'/\\[]`=-";

function isValidShortcutKey(key: string): boolean {
  if (VALID_NAMED_KEYS.has(key)) return true;
  if (key.length === 1) {
    const code = key.charCodeAt(0);
    if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) return true;
    if (VALID_PUNCTUATION.indexOf(key) >= 0) return true;
    return false;
  }
  if (key.startsWith('F') && key.length >= 2 && key.length <= 3) {
    const tail = key.slice(1);
    if (/^[1-9]\d?$/.test(tail)) {
      const n = Number(tail);
      return n >= 1 && n <= 24 && key === `F${n}`;
    }
  }
  return false;
}

export function defaultComputerUseShortcut(os?: ComputerHostOS): string {
  return os === 'macOS' ? 'Control+Alt+Command+.' : 'Control+Alt+Shift+.';
}

export function isValidComputerUseShortcut(value: string): boolean {
  if (value.length === 0) return true;
  if (value.length > 64) return false;
  const parts = value.split('+');
  if (parts.length < 3) return false;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, parts.length - 1);
  const seen: Set<string> = new Set<string>();
  for (let i = 0; i < modifiers.length; i++) {
    const mod = modifiers[i];
    if (!VALID_MODIFIERS.has(mod) || seen.has(mod)) return false;
    seen.add(mod);
  }
  return isValidShortcutKey(key);
}

function macKeyLabel(token: string): string {
  if (token === 'Control') return '⌃';
  if (token === 'Alt') return '⌥';
  if (token === 'Shift') return '⇧';
  if (token === 'Command') return '⌘';
  return token;
}

function otherKeyLabel(token: string): string {
  if (token === 'Control') return 'Ctrl';
  if (token === 'Command') return 'Super';
  return token;
}

export function computerUseShortcutKeys(shortcut: string, os?: ComputerHostOS): string[] {
  const effective = shortcut.length > 0 && isValidComputerUseShortcut(shortcut)
    ? shortcut
    : defaultComputerUseShortcut(os);
  const parts = effective.split('+');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.length === 0) continue;
    out.push(os === 'macOS' ? macKeyLabel(part) : otherKeyLabel(part));
  }
  return out;
}

export function computerUseShortcutDisplayText(shortcut: string, os?: ComputerHostOS): string {
  const keys = computerUseShortcutKeys(shortcut, os);
  return keys.join(os === 'macOS' ? '' : '+');
}

export function resolveComputerUsePlatformDisplay(
  hostOS?: ComputerHostOS,
  status?: ComputerUseStatus,
): ComputerUsePlatformDisplay {
  if (status !== undefined && status.accessibility !== undefined && status.screenRecording !== undefined) {
    const mac: ComputerUsePlatformDisplayMacOS = {
      kind: 'macOS',
      accessibility: status.accessibility,
      screenRecording: status.screenRecording,
    };
    return mac;
  }
  if (hostOS === 'windows') {
    const win: ComputerUsePlatformDisplayWindows = { kind: 'windows' };
    return win;
  }
  if (status !== undefined && (hostOS === 'linux' || status.sessionType !== undefined || status.desktop !== undefined)) {
    const desktop = status.desktop !== undefined && status.desktop.length > 0 ? status.desktop : undefined;
    if (status.sessionType === 'x11') {
      const linux: ComputerUsePlatformDisplayLinux = { kind: 'linux', linuxKind: 'x11', desktop };
      return linux;
    }
    if (status.sessionType === 'wayland') {
      const lower = (desktop ?? '').toLowerCase();
      let linuxKind: ComputerUseLinuxKind = 'waylandOther';
      if (lower.includes('kde')) linuxKind = 'waylandKDE';
      else if (lower.includes('gnome')) linuxKind = 'waylandGNOME';
      const linux: ComputerUsePlatformDisplayLinux = { kind: 'linux', linuxKind, desktop };
      return linux;
    }
    const linux: ComputerUsePlatformDisplayLinux = { kind: 'linux', linuxKind: 'none' };
    return linux;
  }
  const none: ComputerUsePlatformDisplayNone = { kind: 'none' };
  return none;
}

// MARK: - Live Session Computer Use State (D4, `g6-live/computer*.html`)

/** A session's use of a computer, the host's `ComputerUseView`. */
export interface SessionComputerUseState {
  app?: string;
  /** `read` when its latest call only read the window, `act` when it did something there. */
  action?: string;
  heldByYou: boolean;
  windowTitle?: string;
  /** It uses another computer, not the one the session runs on. */
  elsewhere: boolean;
}

export function parseSessionComputerUseState(raw: unknown): SessionComputerUseState | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const app = typeof rec['app'] === 'string' && rec['app'].trim().length > 0 ? rec['app'].trim() : undefined;
  const action = typeof rec['action'] === 'string' && rec['action'].trim().length > 0 ? rec['action'].trim() : undefined;
  const rawWindow = rec['window'];
  const window = rawWindow !== null && typeof rawWindow === 'object' ? rawWindow as Record<string, unknown> : undefined;
  const rawTitle = window === undefined ? undefined : window['title'];
  const windowTitle = typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : undefined;
  const heldByYou = rec['control'] === 'you';
  const elsewhere = rec['remoteHost'] !== undefined && rec['remoteHost'] !== null;
  return { app, action, heldByYou, windowTitle, elsewhere };
}
