// Pure TS wire protocol builders & parsers for Pillar 4B — Live Mobile Device Streaming:
// All 15+ devices.* RPCs (`environment`, `list`, `allowed`, `forget`, `open`, `close`,
// `watch`, `unwatch`, `frame`, `ack`, `input`, `screenshot`, `handBack`, `stopAgent`,
// `appearance`, `setAppearance`) + all 6 live `device.*`/`devices.*` events.

import {
  KNOWN_MOBILE_DEVICE_PROBLEMS,
  parseSessionBrowserTabs,
  parseSessionComputerUseState,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BrowserPageSizePreset,
  MobileDeviceAppearance,
  MobileDeviceChrome,
  MobileDeviceChromeImage,
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  MobileDeviceInput,
  MobileDeviceKind,
  MobileDeviceOperator,
  MobileDeviceOrientation,
  MobileDevicePlatform,
  MobileDeviceScreen,
  MobileDeviceState,
  SessionBrowserTab,
  SessionComputerUseState,
} from '../../../../../yuyu_kit/src/main/ets/index';

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function parseMobileDeviceInfo(raw: unknown): MobileDeviceInfo | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  if (id.length === 0) return null;
  const platform: MobileDevicePlatform = o.platform === 'android' ? 'android' : 'ios';
  const rk = str(o.kind);
  const kind: MobileDeviceKind = rk === 'emulator' || rk === 'physical' ? rk : 'simulator';
  const rs = str(o.state);
  const state: MobileDeviceState =
    rs === 'booted' || rs === 'booting' || rs === 'shutdown' || rs === 'connected' ? rs : 'unavailable';
  const opObj = obj(o.operator);
  const operator: MobileDeviceOperator | undefined = opObj !== undefined
    ? {
      sessionId: optStr(opObj.sessionId),
      agentName: optStr(opObj.agentName),
      user: opObj.user === true,
    }
    : undefined;
  const problems: string[] = [];
  if (Array.isArray(o.problems)) {
    for (let i = 0; i < o.problems.length; i++) {
      if (typeof o.problems[i] === 'string' && KNOWN_MOBILE_DEVICE_PROBLEMS.has(o.problems[i] as string)) {
        problems.push(o.problems[i] as string);
      }
    }
  }
  return {
    id,
    platform,
    kind,
    name: str(o.name) || id,
    osVersion: optStr(o.osVersion),
    model: optStr(o.model),
    state,
    connection: o.connection === 'usb' || o.connection === 'network' ? o.connection : undefined,
    sessionId: optStr(o.sessionId),
    operator,
    problems,
    input: o.input === true,
    bootedByHost: o.bootedByHost === true,
  };
}

// Booting an AVD moves the lease from avd:<name> to the running emulator serial.
export function deviceOpenMatches(request: MobileDeviceInfo, opened: MobileDeviceInfo,
  session: string, latest: MobileDeviceInfo[], refreshed: boolean): boolean {
  if (!session || opened.sessionId !== session || opened.state === 'unavailable') return false;
  const current = latest.find((d: MobileDeviceInfo): boolean => d.id === opened.id);
  // A newer list can already show a release by the time the open receipt arrives.
  if (refreshed && (!current || current.sessionId !== session || current.state === 'unavailable')) return false;
  if (current?.sessionId && current.sessionId !== session) return false;
  if (request.id === opened.id) return current !== undefined;
  return request.kind === 'emulator' && request.id.startsWith('avd:') &&
    opened.kind === 'emulator' && opened.id.startsWith('android:emulator-');
}

export function parseMobileDeviceList(raw: unknown): MobileDeviceInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: MobileDeviceInfo[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseMobileDeviceInfo(raw[i]);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

export function parseMobileDeviceEnvironment(raw: unknown): MobileDeviceEnvironment {
  const o = obj(raw);
  const problems: string[] = [];
  if (o !== undefined && Array.isArray(o.problems)) {
    for (let i = 0; i < o.problems.length; i++) {
      if (typeof o.problems[i] === 'string') problems.push(o.problems[i] as string);
    }
  }
  return {
    platform: str(o?.platform),
    ios: o?.ios === true,
    iosStream: o?.iosStream === true,
    android: o?.android === true,
    problems,
  };
}

export function parseMobileDeviceAllowed(raw: unknown): string[] {
  const o = obj(raw);
  if (o === undefined || !Array.isArray(o.deviceIds)) return [];
  const out: string[] = [];
  for (let i = 0; i < o.deviceIds.length; i++) {
    if (typeof o.deviceIds[i] === 'string') out.push(o.deviceIds[i] as string);
  }
  return out;
}

export function parseMobileDeviceScreen(raw: unknown): MobileDeviceScreen | null {
  const o = obj(obj(raw)?.screen ?? raw);
  if (o === undefined) return null;
  const width = Math.round(num(o.width));
  const height = Math.round(num(o.height));
  if (width <= 0 || height <= 0) return null;
  const ro = str(o.orientation);
  const orientation: MobileDeviceOrientation =
    ro === 'portrait_upside_down' || ro === 'landscape_left' || ro === 'landscape_right' ? ro : 'portrait';
  return { width, height, orientation, codec: str(o.codec) };
}

export function parseMobileDeviceChrome(raw: unknown): MobileDeviceChrome | null {
  const outer = obj(raw);
  const o = obj(outer?.frame ?? raw);
  if (o === undefined) return null;
  const screenObj = obj(o.screen);
  if (screenObj === undefined) return null;
  const radii: number[] = Array.isArray(o.radii)
    ? o.radii.map((v: unknown): number => num(v))
    : [0, 0, 0, 0];
  const images: MobileDeviceChromeImage[] = [];
  if (Array.isArray(o.images)) {
    for (let i = 0; i < o.images.length; i++) {
      const img = obj(o.images[i]);
      if (img === undefined) continue;
      const pngBase64 = str(img.png);
      if (pngBase64.length === 0) continue;
      images.push({
        x: num(img.x),
        y: num(img.y),
        width: num(img.width),
        height: num(img.height),
        pngBase64,
      });
    }
  }
  return {
    width: num(o.width),
    height: num(o.height),
    screen: {
      x: num(screenObj.x),
      y: num(screenObj.y),
      width: num(screenObj.width),
      height: num(screenObj.height),
    },
    radii,
    images,
  };
}

export function parseMobileDeviceScreenshot(raw: unknown): string | null {
  const o = obj(raw);
  const png = str(o?.png ?? o?.bytes);
  return png.length > 0 ? png : null;
}

export function parseMobileDeviceAppearance(raw: unknown): MobileDeviceAppearance | null {
  const o = obj(raw);
  if (o?.appearance === 'light' || o?.appearance === 'dark') return o.appearance;
  return null;
}

// MARK: - Exact Wire RPC Parameter Builders (all 15+ devices.* RPCs)

export function buildDeviceForgetParams(deviceId: string): Object {
  return { deviceId };
}

export function buildDeviceSessionParams(deviceId: string, sessionId: string): Object {
  return { deviceId, sessionId };
}

export function buildDeviceCloseParams(deviceId: string, sessionId: string, shutdown: boolean): Object {
  return { deviceId, sessionId, shutdown };
}

export function buildDeviceAckParams(deviceId: string, sessionId: string, seq: number): Object {
  return { deviceId, sessionId, seq: Math.max(0, Math.floor(seq)) };
}

export function buildDeviceInputParams(deviceId: string, sessionId: string, input: MobileDeviceInput): Object {
  return { deviceId, sessionId, input };
}

export function buildDeviceSetAppearanceParams(
  deviceId: string,
  sessionId: string,
  appearance: MobileDeviceAppearance,
): Object {
  return { deviceId, sessionId, appearance };
}

// MARK: - Live Device Events (all 6 events)

export type MobileDeviceWireEventKind =
  | 'devices.changed'
  | 'device.screen'
  | 'device.frame'
  | 'device.stream'
  | 'device.opened'
  | 'devices.restarted';

export interface MobileDeviceWireEvent {
  kind: MobileDeviceWireEventKind;
  deviceId?: string;
  sessionId?: string;
  devices?: MobileDeviceInfo[];
  screen?: MobileDeviceScreen;
  seq?: number;
  frameKind?: 'description' | 'key' | 'delta' | 'seed';
  frameData?: string;
  streamState?: 'starting' | 'live' | 'stopped' | 'error';
  streamError?: string;
}

export function parseMobileDeviceWireEvent(type: string, raw: unknown): MobileDeviceWireEvent | null {
  const o = obj(raw);
  if (o === undefined) return null;
  if (type === 'devices.changed') {
    return { kind: 'devices.changed', devices: parseMobileDeviceList(o.devices) };
  }
  if (type === 'device.screen') {
    const deviceId = str(o.deviceId);
    const screen = parseMobileDeviceScreen(o.screen);
    return deviceId.length > 0 && screen !== null ? { kind: 'device.screen', deviceId, screen } : null;
  }
  if (type === 'device.frame') {
    const deviceId = str(o.deviceId);
    const fk = str(o.kind);
    if (deviceId.length === 0 || (fk !== 'description' && fk !== 'key' && fk !== 'delta' && fk !== 'seed')) return null;
    return {
      kind: 'device.frame',
      deviceId,
      seq: Math.round(num(o.seq)),
      frameKind: fk,
      frameData: str(o.data),
    };
  }
  if (type === 'device.stream') {
    const deviceId = str(o.deviceId);
    const st = str(o.state);
    const streamState: 'starting' | 'live' | 'stopped' | 'error' =
      st === 'starting' || st === 'live' || st === 'stopped' ? st : 'error';
    return deviceId.length > 0
      ? { kind: 'device.stream', deviceId, streamState, streamError: optStr(o.error) }
      : null;
  }
  if (type === 'device.opened') {
    const deviceId = str(o.deviceId);
    const sessionId = str(o.sessionId);
    return deviceId.length > 0 ? { kind: 'device.opened', deviceId, sessionId } : null;
  }
  if (type === 'devices.restarted') {
    return { kind: 'devices.restarted' };
  }
  return null;
}

// MARK: - Live Browser & Computer Control Wire Builders & Parsers (D4, `g6-live`)

export function buildBrowserSessionParams(sessionId: string): Object {
  return { sessionId };
}

export function buildBrowserTabActionParams(sessionId: string, tabId: string): Object {
  return { sessionId, tabId };
}

export function buildBrowserHandBackParams(sessionId: string, durationMs: number = 0): Object {
  return { sessionId, durationMs: Math.max(0, Math.round(durationMs)) };
}

export function buildBrowserNewTabParams(sessionId: string, url?: string): Object {
  const out: WireObject = { sessionId };
  if (url !== undefined && url.length > 0) out.url = url;
  return out;
}

export function buildBrowserNavigateParams(sessionId: string, tabId: string, url: string): Object {
  return { sessionId, tabId, url };
}

export function buildBrowserResizeParams(
  sessionId: string,
  tabId: string,
  preset: BrowserPageSizePreset,
): Object {
  return { sessionId, tabId, size: preset };
}

export function buildControlAnswerAskParams(
  sessionId: string,
  entryId: string,
  done: boolean,
): Object {
  return {
    sessionId,
    entryId,
    outcome: done ? 'done' : 'skipped',
  };
}

export function buildComputerSessionParams(sessionId: string): Object {
  return { sessionId };
}

export function buildComputerTypeParams(sessionId: string, text: string): Object {
  return { sessionId, text };
}

export function buildComputerUseTogglePatch(enabled: boolean): Object {
  return {
    patch: {
      computerUse: {
        enabled,
      },
    },
  };
}

export function parseBrowserTabsRpcResult(raw: unknown): SessionBrowserTab[] {
  const o = obj(raw);
  if (o !== undefined && Array.isArray(o.tabs)) {
    return parseSessionBrowserTabs(o.tabs);
  }
  if (Array.isArray(raw)) {
    return parseSessionBrowserTabs(raw);
  }
  return [];
}

export interface BrowserTabsWireEvent {
  sessionId: string;
  tabs: SessionBrowserTab[];
}

export function parseBrowserTabsWireEvent(type: string, raw: unknown): BrowserTabsWireEvent | null {
  if (type !== 'browser.tabs') return null;
  const o = obj(raw);
  if (o === undefined) return null;
  const sessionId = str(o.sessionId);
  if (sessionId.length === 0) return null;
  return {
    sessionId,
    tabs: parseSessionBrowserTabs(o.tabs),
  };
}

export interface LiveScreenshotFrame {
  data: string;
  mime: string;
}

export function parseLiveScreenshotFrame(raw: Object | null): LiveScreenshotFrame | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const data = str(o.png, str(o.data));
  if (data.length === 0) return null;
  const mime = str(o.mime, 'image/png');
  return { data, mime };
}

export function parseComputerFromSessionSnapshot(raw: Object | null): SessionComputerUseState | null {
  const root = obj(raw);
  if (root === undefined) return null;
  const sess = obj(root.session) ?? root;
  return parseSessionComputerUseState(sess.computer);
}

export interface ComputerWireUpdate {
  state: SessionComputerUseState | null;
}

export function extractComputerFromHostEvent(
  eventType: string,
  raw: Object | null | undefined,
  watchRawSessionId: string,
  watchFullSessionId: string,
): ComputerWireUpdate | null {
  if (eventType !== 'session.patch' && eventType !== 'session.snapshot' && eventType !== 'computer.state') {
    return null;
  }
  const o = obj(raw);
  if (o === undefined) return null;
  const evSid = str(o.sessionId, str(o.id));
  if (evSid.length > 0 && evSid !== watchRawSessionId && evSid !== watchFullSessionId) {
    return null;
  }
  if (eventType === 'session.patch' && Array.isArray(o.patches)) {
    for (let i = o.patches.length - 1; i >= 0; i--) {
      const p = obj(o.patches[i]);
      if (p === undefined || p.op !== 'session') continue;
      const sess = obj(p.session);
      if (sess !== undefined && Object.prototype.hasOwnProperty.call(sess, 'computer')) {
        return { state: parseSessionComputerUseState(sess.computer) };
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(o, 'computer')) {
    return { state: parseSessionComputerUseState(o.computer) };
  }
  const patchObj = obj(o.patch);
  if (patchObj !== undefined && Object.prototype.hasOwnProperty.call(patchObj, 'computer')) {
    return { state: parseSessionComputerUseState(patchObj.computer) };
  }
  if (eventType === 'computer.state') {
    return { state: parseSessionComputerUseState(o) };
  }
  return null;
}

/** The session that holds the computer, and what it does there. */
export interface ComputerHolder {
  sessionId: string;
  state: SessionComputerUseState;
}

/** Looks through the sessions at work for the one that holds the computer; one that cannot be read is passed over. */
export async function findComputerHolder(
  sessionIds: string[],
  read: (sessionId: string) => Promise<Object | null>,
): Promise<ComputerHolder | undefined> {
  for (const sessionId of sessionIds) {
    const snapshot = await read(sessionId).catch((): Object | null => null);
    const state = parseComputerFromSessionSnapshot(snapshot);
    if (state !== null) return { sessionId, state };
  }
  return undefined;
}
