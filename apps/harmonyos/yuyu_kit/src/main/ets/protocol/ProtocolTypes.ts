// Kettu host-device wire protocol types (v1-v4).

export const PROTOCOL_VERSION = 4;
export const MIN_PROTOCOL_VERSION = 1;
export const RESUME_VERSION = 2;
export const PUSH_PROTOCOL_VERSION = 4;

export const IMAGE_REFS_FEATURE = 'image-refs';
export const TOOL_DIGESTS_FEATURE = 'tool-digests';
export const TOOL_OUTPUT_APPEND_FEATURE = 'tool-output-append';
export const SESSION_LIST_DELTA_FEATURE = 'session-list-delta';
export const RESPONSE_STREAM_FEATURE = 'response-stream';
export const LIST_ETAG_FEATURE = 'list-etag';
export const DEVICE_LIST_WATCH_FEATURE = 'device-list-watch';
export const STANDBY_FEATURE = 'standby';
export const PUSH_FEATURE = 'push';
export const LOAD_FEATURE = 'load';
export const ACCOUNT_ATTACH_FEATURE = 'account-attach';
export const QUEUE_REORDER_FEATURE = 'queue-reorder';
/** Selecting an existing tab on the bound desktop is independent of browser control. */
export const BROWSER_SELECT_TAB_FEATURE = 'browser-select-tab';
/** The host shows a phone a session's browser page and lets it drive it. */
export const BROWSER_CONTROL_FEATURE = 'browser-control';
/** The host lets a phone approve synced items and key transfers. Without it they are confirmed on the computer. */
export const SYNC_APPROVALS_FEATURE = 'sync-approvals';
/** The host keeps the chats of a Bot it moves to another computer, in its archive. Without it they are deleted. */
export const BOT_MOVE_KEEPS_CHATS_FEATURE = 'bot-move-keeps-chats';
/** The host accepts Bot.work and serves bots.spend and usage.sessions. */
export const BOT_WORK_SPEND_FEATURE = 'bot-work-spend';
// Upload support is announced by the host's welcome.
export const BYTES_FEATURE = 'bytes';
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export function hostHasBotWorkSpendFeature(features: ReadonlyArray<string> | undefined): boolean {
  if (!Array.isArray(features)) return false;
  for (let i = 0; i < features.length; i++) {
    if (features[i] === BOT_WORK_SPEND_FEATURE) return true;
  }
  return false;
}

export interface ProtocolRange {
  min: number;
  max: number;
}

export interface DirectAddress {
  host: string;
  port: number;
}

export interface ClientDescriptor {
  kind: 'harmonyos' | 'ios' | 'android' | 'web' | 'desktop';
  version: string;
  platform: string;
}

export interface DeviceDescriptor {
  name: string;
  model: string;
}

export interface ResumeRequest {
  token: string;
  received: number;
}

export interface HelloMessage {
  type: 'hello';
  protocol: ProtocolRange;
  client: ClientDescriptor;
  device?: DeviceDescriptor;
  features?: string[];
  resume?: ResumeRequest;
  standby?: 'keep' | 'join';
  account?: string;
}

/** Cloud relay pool tier advertised in the signed region list and relay tokens. */
export type RelayGroup = 'official' | 'community';

/** Host-level routing mode across configured relay groups and self-hosted relays. */
export type RelayRoutingMode = 'priority' | 'auto';

/** Wire routing policy advertised by a host in welcomes, pairing links, and `relay.own`. */
export interface RelayPolicy {
  mode: RelayRoutingMode;
  /** Ordered slot tokens: `'official'`, `'community'`, or `'own:<origin>'`. */
  order: string[];
}

export interface OwnRelayEndpoint {
  id?: string;
  name?: string;
  url: string;
  pin?: string;
}

/**
 * Per-host relay route override:
 * - `'follow'`: follow the host's advertised routing policy (default; legacy hosts behave as `'auto'`)
 * - `'auto'`: composite RTT + stability score across all reachable endpoints
 * - `'prefer:official'`: prioritize paid official cloud relays at Tier 0
 * - `'prefer:community'`: prioritize community cloud relays at Tier 0
 * - `'prefer:own:<origin>'`: prioritize a specific self-hosted relay origin at Tier 0
 * - `'own'` / `'official'`: legacy 3-way preferences kept for backward compatibility
 */
export type HostRelayRoute = string;

export type HostRelayRoutePreference = HostRelayRoute;

function normalizePreferOwnOrigin(rawOrigin: string): string | null {
  const match = /^(https?):\/\/([^/?#\s]+)(?:\/)?$/i.exec(rawOrigin.trim());
  if (match === null) {
    return null;
  }
  const protocol = match[1].toLowerCase() + ':';
  const authority = match[2];
  if (authority.includes('@') || authority.length === 0) {
    return null;
  }
  let hostname = '';
  let port = '';
  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']');
    if (closeBracket < 0) {
      return null;
    }
    hostname = authority.slice(0, closeBracket + 1).toLowerCase();
    const rest = authority.slice(closeBracket + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) {
        return null;
      }
      port = rest.slice(1);
    }
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon >= 0) {
      hostname = authority.slice(0, colon).toLowerCase();
      port = authority.slice(colon + 1);
    } else {
      hostname = authority.toLowerCase();
    }
  }
  if (!(hostname.startsWith('[') ? /^\[[a-f0-9:.]+\]$/.test(hostname) : /^[a-z0-9._-]+$/.test(hostname))) {
    return null;
  }
  if (port.length > 0) {
    if (!/^\d+$/.test(port)) {
      return null;
    }
    const portNum = Number(port);
    if (portNum < 1 || portNum > 65535) {
      return null;
    }
    if ((protocol === 'https:' && portNum === 443) || (protocol === 'http:' && portNum === 80)) {
      port = '';
    }
  }
  const host = port.length > 0 ? `${hostname}:${port}` : hostname;
  return `${protocol}//${host}`;
}

export function isHostRelayRoute(value: Object | string | number | boolean | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  if (
    value === 'follow' ||
    value === 'auto' ||
    value === 'prefer:official' ||
    value === 'prefer:community' ||
    value === 'own' ||
    value === 'official'
  ) {
    return true;
  }
  if (value.startsWith('prefer:own:')) {
    const origin = value.slice('prefer:own:'.length);
    const normalized = normalizePreferOwnOrigin(origin);
    return normalized !== null && normalized === origin;
  }
  return false;
}

export function normalizeHostRelayRoute(value: Object | string | number | boolean | null | undefined): HostRelayRoute | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (
    trimmed === 'follow' ||
    trimmed === 'auto' ||
    trimmed === 'prefer:official' ||
    trimmed === 'prefer:community' ||
    trimmed === 'own' ||
    trimmed === 'official'
  ) {
    return trimmed;
  }
  if (trimmed.startsWith('prefer:own:')) {
    const normalized = normalizePreferOwnOrigin(trimmed.slice('prefer:own:'.length));
    if (normalized !== null) {
      return `prefer:own:${normalized}`;
    }
  }
  return undefined;
}

export function parseHostRelayRoutePreference(value: Object | string | number | boolean | null | undefined): HostRelayRoutePreference {
  const normalized = normalizeHostRelayRoute(value);
  return normalized !== undefined ? normalized : 'follow';
}

export interface HostRelay {
  id: string;
  urls: string[];
  pin?: string;
  own?: OwnRelayEndpoint;
  /** Up to 5 enabled self-hosted relays in host priority order. */
  owns?: OwnRelayEndpoint[];
  /** Cloud relay groups actively served by the host (`'official'`, `'community'`). */
  groups?: RelayGroup[];
  /** Host routing policy (`mode` and priority slot order). */
  policy?: RelayPolicy;
}

export interface WelcomeHostInfo {
  name: string;
  platform: string;
  version: string;
}

export interface WelcomeDeviceInfo {
  id: string;
  name: string;
}

export interface WelcomeMessage {
  type: 'welcome';
  protocol: number;
  host: WelcomeHostInfo;
  features: string[];
  listEpoch?: string;
  role: 'owner';
  device: WelcomeDeviceInfo;
  terminal: boolean;
  addresses: DirectAddress[];
  relay?: HostRelay;
  resume?: string;
  resumed?: { request: number };
  account?: string;
}

export interface AckMessage {
  type: 'ack';
  received: number;
}

export interface PaceMessage {
  type: 'pace';
  ms: number;
}

export const MAX_DEVICE_NAME = 64;

export const MAX_AGENT_NAME = 40;

function isJsWhitespaceCodePoint(cp: number): boolean {
  return (cp >= 0x09 && cp <= 0x0d) || cp === 0x20 || cp === 0xa0 || cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 || cp === 0x202f ||
    cp === 0x205f || cp === 0x3000 || cp === 0xfeff;
}

function trimJsSpace(chars: string[]): string[] {
  let start = 0;
  let end = chars.length;
  while (start < end && isJsWhitespaceCodePoint(chars[start].codePointAt(0) ?? 0)) {
    start++;
  }
  while (end > start && isJsWhitespaceCodePoint(chars[end - 1].codePointAt(0) ?? 0)) {
    end--;
  }
  return chars.slice(start, end);
}

function trimmedNonControlChars(text: string): string[] {
  const kept: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x20 && cp !== 0x7f) {
      kept.push(ch);
    }
  }
  return trimJsSpace(kept);
}

/** Normalizes a user-typed device or host name matching iOS RemoteProtocol.normalizedDeviceName. */
export function normalizedDeviceName(text: string): string | null {
  if (text.length > 1024) return null;
  const trimmed = trimmedNonControlChars(text);
  const cut = trimJsSpace(trimmed.slice(0, MAX_DEVICE_NAME));
  if (cut.length === 0) return null;
  return cut.join('');
}

export function normalizedAgentName(text: string, maxLength: number = MAX_AGENT_NAME): string | null {
  const trimmed = trimmedNonControlChars(text);
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return trimmed.join('');
}

export function isAgentNameTooLong(text: string, maxLength: number = MAX_AGENT_NAME): boolean {
  return trimmedNonControlChars(text).length > maxLength;
}

export function buildHarmonyHello(
  appVersion: string,
  osVersion: string,
  device?: DeviceDescriptor,
  account?: string,
  extraFeatures?: string[],
): HelloMessage {
  const features: string[] = [
    IMAGE_REFS_FEATURE,
    TOOL_DIGESTS_FEATURE,
    TOOL_OUTPUT_APPEND_FEATURE,
    RESPONSE_STREAM_FEATURE,
    DEVICE_LIST_WATCH_FEATURE,
  ];
  if (extraFeatures !== undefined) {
    for (let i = 0; i < extraFeatures.length; i++) {
      const feature = extraFeatures[i];
      if (feature.length > 0 && !features.includes(feature)) {
        features.push(feature);
      }
    }
  }
  const hello: HelloMessage = {
    type: 'hello',
    protocol: { min: MIN_PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    client: {
      kind: 'harmonyos',
      version: appVersion,
      platform: osVersion,
    },
    features,
  };
  if (device !== undefined) {
    hello.device = device;
  }
  if (account !== undefined && account.length > 0) {
    hello.account = account;
  }
  return hello;
}
