// Pure UI & protocol models for Connection & Relay Unification (D2-D4) across HarmonyOS screens:
// - Zero hostname/IP leak sanitization for official relay region labels
// - Pure-official global region picker filtering & summary formatting
// - Per-host dual-relay capability detection & route badge formatting
// - Remote access status/settings parsing & D3 offline-device disable warning logic

import {
  hostOwnRelays,
  isRelayGroup,
  isRelayRoutingMode,
  officialRelayUrls,
  parseHttpOrigin,
  RELAY_URL,
  trustedRelay,
} from '../protocol/Relay';
import {
  effectiveHostRelayPreference, effectiveRelayPreference, isIpHost, localizedRegionName,
  parseRelayPreference, regionGroupOf,
} from '../protocol/RelayRegions';
import type { HostSignal } from '../protocol/HostLink';
import type {
  HostRelay,
  HostRelayRoute,
  OwnRelayEndpoint,
  RelayGroup,
  RelayPolicy,
  RelayRoutingMode,
} from '../protocol/ProtocolTypes';
import type { HostSummary } from './DomainModels';
import { DEFAULT_RELAY_ORDER, normalizeRelayOrder } from './HostAdminModels';
import type { OwnRelayConfig } from './HostAdminModels';
import { isForbiddenOwnRelayHost, PRO_RELAY } from '../yuyu/YuyuBrand';

/** Typed remote settings patch payload sent via settings.update. */
export interface RemoteSettingsPatch {
  enabled?: boolean;
  name?: string;
  relay?: boolean;
  ownRelayEnabled?: boolean;
  relayMode?: RelayRoutingMode;
  officialRelay?: boolean;
  communityRelay?: boolean;
  relayOrder?: string[];
  webhookRelayId?: string | null;
}

const IPV4_LITERAL_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(:\d+)?$/;
const IPV6_LITERAL_RE = /^\[[0-9a-fA-F:]+\](:\d+)?$/;
const SCHEME_PREFIX_RE = /^(https?|wss?):\/\//i;
const HOST_PORT_RE = /^[a-z0-9.-]+:\d{2,5}$/i;

/** Lightweight region row shape compatible with RelayRegionSnapshot rows. */
export interface OfficialRegionRowLike {
  id: string;
  origin: string;
  name: string;
  names: Record<string, string>;
  state: string;
  pinned: boolean;
  rtt: number | null;
  measured: boolean;
  group?: RelayGroup | 'main';
}

/** Per-host relay channel capabilities derived from pairing metadata & live relay messages. */
export interface HostRelayCapabilities {
  hasOfficial: boolean;
  hasCommunity?: boolean;
  hasOwn: boolean;
  ownPinned: boolean;
  ownOrigin: string | null;
  ownRelays?: OwnRelayEndpoint[];
  groups?: RelayGroup[];
  policy?: RelayPolicy;
}

export interface HostRouteDisplay {
  kind: 'direct' | 'official' | 'community' | 'own' | 'connecting' | 'reconnecting' | 'offline' | 'unreachable';
  /** Concise localized badge/route label (never leaks official hostnames or IPs). */
  badge: string;
  /** Localized official region name when connected through an official regional node. */
  regionName: string | null;
  /** True when the host has multiple relay paths configured. */
  dualRelay: boolean;
}

export interface HostRouteCopy {
  language: string;
  direct: string;
  officialBadge: string;
  officialRegionBadge: string;
  communityBadge?: string;
  communityRegionBadge?: string;
  ownBadge: string;
  mainRelay: string;
  connecting: string;
  reconnecting: string;
  offline: string;
  unreachable: string;
  removed: string;
  updateClient: string;
  updateHost: string;
  otherAccount: string;
  lanHost: string;
  sponsorBadge?: string;
  sponsorRegionBadge?: string;
}

export interface RemotePairedDevice {
  id: string;
  name: string;
  platform: string;
  kind: string;
  online: boolean;
  isCurrent: boolean;
  addedAt?: number;
  lastSeenAt?: number;
  twoWayHostId?: string;
}

export interface RemoteOfficialRegionItem {
  id: string;
  /** Localized display name, sanitized to never expose raw hostnames or IP addresses. */
  label: string;
  state: string;
  rtt: number | null;
  active: boolean;
  group?: RelayGroup | 'main';
  origin?: string;
}

export interface RemoteOwnRelayStatus {
  id?: string;
  name?: string | null;
  url?: string;
  configured: boolean;
  enabled: boolean;
  state: string;
  pinned: boolean;
  keyTail: string;
  rtt: number | null;
  label: string;
  version?: string | null;
  web?: boolean;
  features?: string[];
  error?: string;
}

export interface RemoteAccessStatusData {
  state: string;
  hostName: string;
  systemName: string;
  isDaemon: boolean;
  directState: string;
  directAddresses: string[];
  officialState: string;
  officialRegions: RemoteOfficialRegionItem[];
  ownRelay: RemoteOwnRelayStatus;
  /** Multi-relay status fields (populated by multi-relay hosts; optional on legacy hosts). */
  mode?: RelayRoutingMode;
  order?: string[];
  officialEnabled?: boolean;
  communityEnabled?: boolean;
  officialRelays?: RemoteOfficialRegionItem[];
  communityRelays?: RemoteOfficialRegionItem[];
  ownRelays?: RemoteOwnRelayStatus[];
  multiRelay?: boolean;
  authProblem?: string;
  devices: RemotePairedDevice[];
  onlineIds: string[];
  accountSignedIn: boolean;
}

export interface RemoteAccessSettingsData {
  enabled: boolean;
  name: string;
  terminal: boolean;
  discoverable: boolean;
  officialRelay: boolean;
  ownRelayEnabled: boolean;
  ownRelayConfigured: boolean;
  direct: boolean;
  /** Multi-relay host settings fields (when present on host `settings.get`). */
  relayMode?: RelayRoutingMode;
  officialRelayPool?: boolean;
  communityRelayPool?: boolean;
  ownRelays?: OwnRelayConfig[];
  relayOrder?: string[];
  webhookRelayId?: string | null;
  multiRelay?: boolean;
}

export type HostDiscoverableMode = 'disabled' | 'off' | 'both' | 'official' | 'own';

export interface HostDiscoverableStatus {
  active: boolean;
  enabled: boolean;
  mode: HostDiscoverableMode;
}

export type RelayDisableTarget = 'official' | 'own';

export interface RelayDisableWarning {
  kind: 'none' | 'offline_dual_relay' | 'no_relay_left';
  target?: RelayDisableTarget;
  offlineDevices: RemotePairedDevice[];
  deviceCount: number;
}

export interface EvaluateRelayDisableInput {
  officialEnabled: boolean;
  ownEnabled: boolean;
  target: RelayDisableTarget;
  devices: ReadonlyArray<RemotePairedDevice>;
}

type JsonLikeValue = Object | string | number | boolean | null | undefined;

function asObject(value: JsonLikeValue): Record<string, JsonLikeValue> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, JsonLikeValue>
    : null;
}

function asString(value: JsonLikeValue): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asFiniteRtt(value: JsonLikeValue): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  return null;
}

function normalizeLanguageTag(language: string): string {
  const lower = language.trim().toLowerCase();
  if (lower === 'zh-cn' || lower.startsWith('zh')) {
    return 'zh-cn';
  }
  return 'en';
}

/**
 * Returns true when a display string looks like a raw URL, IP literal, host:port,
 * or *.kettu.sh hostname that must never be surfaced for an official relay node.
 */
export function isRawOfficialEndpoint(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    return true;
  }
  if (IPV4_LITERAL_RE.test(trimmed) || IPV6_LITERAL_RE.test(trimmed) || HOST_PORT_RE.test(trimmed)) {
    return true;
  }
  const hostCandidate = trimmed.split('/')[0].toLowerCase();
  if (isForbiddenOwnRelayHost(hostCandidate)) {
    return true;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(hostCandidate)) {
    return true;
  }
  return false;
}

/**
 * Resolves a safe, localized display name for an official relay region.
 * Never returns raw official hostnames, URLs, or IP literals.
 */
export function safeOfficialRegionName(
  name: string,
  names: Record<string, string>,
  language: string,
  origin: string,
  fallbackMain: string,
  fallbackOfficial: string,
): string {
  if (origin === RELAY_URL) {
    return fallbackMain;
  }
  const localized = localizedRegionName(name, names, normalizeLanguageTag(language)).trim();
  if (localized.length > 0 && !isRawOfficialEndpoint(localized)) {
    return localized;
  }
  const plain = name.trim();
  if (plain.length > 0 && !isRawOfficialEndpoint(plain)) {
    return plain;
  }
  return fallbackOfficial;
}

/** Sanitizes an arbitrary official region label string so raw hostnames/IPs never leak. */
export function sanitizeOfficialRegionLabel(
  raw: string | undefined | null,
  fallbackOfficial: string,
): string {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length === 0 || isRawOfficialEndpoint(trimmed)) {
    return fallbackOfficial;
  }
  return trimmed;
}

/**
 * Normalizes the stored global relay preference for the pure-official selector.
 * Any legacy `own:<origin>` preference is treated as `'auto'` so own relays never
 * appear in or control the global official region picker.
 */
export function resolveGlobalOfficialPreference(
  rawPreference: string | null | undefined,
  rows: ReadonlyArray<OfficialRegionRowLike> = [],
): string {
  const parsed = effectiveRelayPreference(parseRelayPreference(rawPreference), rows);
  if (parsed.kind === 'official') {
    return `official:${parsed.id}`;
  }
  return 'auto';
}

/**
 * Filters and orders rows for the pure-official region selector sheet:
 * - Excludes every own-relay row (`state === 'own'`)
 * - Keeps active official nodes (or main relay fallback when the list has not loaded)
 * - Retains currently used official origins without leaking raw hostnames or IP literals
 * - Orders in-use nodes first, then by measured RTT ascending
 */
export function officialRegionsForPicker(
  rows: ReadonlyArray<OfficialRegionRowLike>,
  inUseOfficialOrigins: ReadonlyArray<string>,
  fallbackMainLabel: string,
  fallbackOfficialLabel: string,
): OfficialRegionRowLike[] {
  const officialOnly: OfficialRegionRowLike[] = [];
  const excludedOrigins: Set<string> = new Set();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.state === 'own' || (!PRO_RELAY && regionGroupOf({ id: row.id, group: row.group }) === 'official')) {
      excludedOrigins.add(row.origin);
      continue;
    }
    officialOnly.push(row);
  }
  const active = officialOnly.filter((row: OfficialRegionRowLike): boolean => row.state === 'active');
  const shown: OfficialRegionRowLike[] = active.length > 0
    ? active.slice()
    : officialOnly.filter((row: OfficialRegionRowLike): boolean => row.origin === RELAY_URL);

  const sortedUsed = inUseOfficialOrigins.slice().sort();
  for (let i = 0; i < sortedUsed.length; i++) {
    const origin = sortedUsed[i];
    if (excludedOrigins.has(origin) || shown.some((row: OfficialRegionRowLike): boolean => row.origin === origin)) {
      continue;
    }
    const known = officialOnly.find((row: OfficialRegionRowLike): boolean => row.origin === origin);
    if (known !== undefined) {
      shown.push(known);
      continue;
    }
    const parsed = parseHttpOrigin(origin);
    const isPinnedIp = parsed !== null && parsed.protocol === 'https:' && parsed.port.length > 0 && isIpHost(parsed.hostname);
    if (trustedRelay(origin, RELAY_URL) || isPinnedIp) {
      shown.push({
        id: origin === RELAY_URL ? 'main' : `region-${shown.length + 1}`,
        origin,
        name: origin === RELAY_URL ? fallbackMainLabel : fallbackOfficialLabel,
        names: {},
        state: 'known',
        pinned: isPinnedIp,
        rtt: null,
        measured: false,
      });
    }
  }

  return shown.sort((a: OfficialRegionRowLike, b: OfficialRegionRowLike): number => {
    const aUsed = inUseOfficialOrigins.includes(a.origin);
    const bUsed = inUseOfficialOrigins.includes(b.origin);
    if (aUsed !== bUsed) {
      return aUsed ? -1 : 1;
    }
    const aRtt = a.rtt !== null ? a.rtt : Number.POSITIVE_INFINITY;
    const bRtt = b.rtt !== null ? b.rtt : Number.POSITIVE_INFINITY;
    if (aRtt !== bRtt) {
      return aRtt - bRtt;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Formats the compact summary value shown on Settings > Connection's official region row.
 */
export function officialPreferenceSummary(
  rawPreference: string,
  rows: ReadonlyArray<OfficialRegionRowLike>,
  language: string,
  automaticLabel: string,
  fallbackMain: string,
  fallbackOfficial: string,
): string {
  const normalized = resolveGlobalOfficialPreference(rawPreference, rows);
  if (normalized === 'auto') {
    return automaticLabel;
  }
  const targetId = normalized.slice('official:'.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.state === 'own') {
      continue;
    }
    const rowId = row.origin === RELAY_URL ? 'main' : row.id;
    if (rowId === targetId) {
      return safeOfficialRegionName(row.name, row.names, language, row.origin, fallbackMain, fallbackOfficial);
    }
  }
  if (targetId === 'main') {
    return fallbackMain;
  }
  return automaticLabel;
}

export interface HostLiveRelayStatus {
  ownOrigin: string | null;
  usesOfficial: boolean;
  ownRelays?: OwnRelayEndpoint[];
  groups?: RelayGroup[];
  policy?: RelayPolicy;
}

/** Detects whether a paired host supports official/community cloud relays, self-hosted relays, or a mix. */
export function deriveHostRelayCapabilities(
  relay: HostRelay | undefined,
  liveStatus: HostLiveRelayStatus | null,
): HostRelayCapabilities {
  const ownRelays: OwnRelayEndpoint[] = [];
  const seenOwn = new Set<string>();
  const addOwn = (entry: OwnRelayEndpoint): void => {
    const key = entry.url;
    if (key.length > 0 && !seenOwn.has(key)) {
      seenOwn.add(key);
      ownRelays.push(entry);
    }
  };
  if (liveStatus !== null && liveStatus.ownRelays !== undefined) {
    for (let i = 0; i < liveStatus.ownRelays.length; i++) {
      addOwn(liveStatus.ownRelays[i]);
    }
  }
  if (liveStatus !== null && liveStatus.ownOrigin !== null && liveStatus.ownOrigin.length > 0) {
    addOwn({ url: liveStatus.ownOrigin });
  }
  if (relay !== undefined) {
    const parsedOwns = hostOwnRelays(relay, RELAY_URL);
    for (let i = 0; i < parsedOwns.length; i++) {
      const existingIdx = ownRelays.findIndex((o: OwnRelayEndpoint): boolean => o.url === parsedOwns[i].url);
      if (existingIdx >= 0) {
        if (ownRelays[existingIdx].pin === undefined && parsedOwns[i].pin !== undefined) {
          ownRelays[existingIdx] = parsedOwns[i];
        } else if (ownRelays[existingIdx].name === undefined && parsedOwns[i].name !== undefined) {
          ownRelays[existingIdx] = parsedOwns[i];
        }
      } else {
        addOwn(parsedOwns[i]);
      }
    }
  }

  const ownOrigin: string | null = ownRelays.length > 0 ? ownRelays[0].url : (liveStatus?.ownOrigin ?? null);
  let ownPinned = false;
  for (let i = 0; i < ownRelays.length; i++) {
    if (ownRelays[i].pin !== undefined && ownRelays[i].pin!.length > 0) {
      ownPinned = true;
      break;
    }
  }

  const groups: RelayGroup[] | undefined = liveStatus?.groups ?? relay?.groups;
  const policy: RelayPolicy | undefined = liveStatus?.policy ?? relay?.policy;
  const cloudUrls = relay !== undefined ? officialRelayUrls(relay, RELAY_URL) : [];
  let hasOfficial = liveStatus?.usesOfficial ?? false;
  if (!hasOfficial) {
    hasOfficial = cloudUrls.length > 0 || (groups !== undefined && groups.length > 0);
  }
  const hasCommunity = groups !== undefined
    ? groups.includes('community')
    : hasOfficial;

  const caps: HostRelayCapabilities = {
    hasOfficial,
    hasCommunity,
    hasOwn: ownOrigin !== null && ownOrigin.length > 0,
    ownPinned,
    ownOrigin,
    ownRelays,
  };
  if (groups !== undefined) {
    caps.groups = groups.slice();
  }
  if (policy !== undefined) {
    caps.policy = { mode: policy.mode, order: policy.order.slice() };
  }
  return caps;
}

export interface DirectOnlyUnreachableInput {
  host: HostSummary | undefined;
  recordKnown: boolean;
  relay: HostRelay | undefined;
  liveStatus?: HostLiveRelayStatus | null;
  hasDirectAddress?: boolean;
}

/** Whether a computer's stored or live relay metadata still offers at least one usable relay. */
export function hasUsableHostRelay(
  relay: HostRelay | undefined,
  liveStatus: HostLiveRelayStatus | null = null,
): boolean {
  if (relay !== undefined) {
    if (relay.urls.length > 0) return true;
    if (relay.groups !== undefined && relay.groups.length > 0) return true;
    if (relay.own !== undefined && relay.own.url.length > 0) return true;
    if (relay.owns !== undefined && relay.owns.some((ep: OwnRelayEndpoint): boolean => ep.url.length > 0)) {
      return true;
    }
  }
  if (liveStatus !== null) {
    if (liveStatus.usesOfficial) return true;
    if (liveStatus.groups !== undefined && liveStatus.groups.length > 0) return true;
    if (liveStatus.ownOrigin !== null && liveStatus.ownOrigin.length > 0) return true;
    if (liveStatus.ownRelays !== undefined &&
      liveStatus.ownRelays.some((ep: OwnRelayEndpoint): boolean => ep.url.length > 0)) {
      return true;
    }
  }
  return false;
}

/**
 * True only when this device's readable record for the computer has direct address(es) with no
 * usable relay and the computer is currently unreachable without a more specific reason.
 */
export function isDirectOnlyUnreachableHost(input: DirectOnlyUnreachableInput): boolean {
  const host = input.host;
  if (host === undefined || !input.recordKnown) return false;
  if (host.connection !== 'offline') return false;
  if (resolveSignalOf(host) !== 'unreachable') return false;
  if (host.connectionReason !== undefined && host.connectionReason.length > 0) return false;
  const hasDirect = input.hasDirectAddress !== undefined
    ? input.hasDirectAddress
    : host.addresses.length > 0;
  if (!hasDirect) return false;
  return !hasUsableHostRelay(input.relay, input.liveStatus ?? null);
}

/** True only when `deviceInfo.deviceType` explicitly reports a phone; tablets and unknown devices use "this device". */
export function isPhoneDeviceType(deviceType: string | undefined): boolean {
  return (deviceType ?? '').toLowerCase() === 'phone';
}

export function directOnlyUnreachableDetailText(language: string, isPhone: boolean): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (zh) {
    return isPhone
      ? '它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。'
      : '它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。';
  }
  return isPhone
    ? 'Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.'
    : 'Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.';
}

export function isDualRelayHost(caps: HostRelayCapabilities): boolean {
  let slotCount = 0;
  if (caps.groups !== undefined && caps.groups.length > 0) {
    if (PRO_RELAY && caps.groups.includes('official')) slotCount++;
    if (caps.groups.includes('community')) slotCount++;
  } else if (caps.hasOfficial) {
    slotCount++;
  }
  const ownCount = caps.ownRelays !== undefined ? caps.ownRelays.length : (caps.hasOwn ? 1 : 0);
  slotCount += ownCount;
  return slotCount >= 2;
}

function resolveSignalOf(host: HostSummary): HostSignal {
  if (host.signal !== undefined) {
    return host.signal;
  }
  return host.connection === 'offline' ? 'offline' : 'connected';
}

/** Formats a known sponsored node route without implying that it is project-operated. */
export function formatSponsorRouteLabel(regionName: string, sponsorBadge: string, sponsorRegionBadge: string): string {
  const safeName = regionName.trim();
  return safeName.length > 0 ? sponsorRegionBadge.replace('%s', safeName) : sponsorBadge;
}

/**
 * Formats a host's live connection route cleanly across Computers list, Connection settings,
 * and Computer Detail, guaranteeing zero raw official hostname/IP exposure.
 */
export function formatHostRouteDisplay(
  host: HostSummary,
  officialRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  caps: HostRelayCapabilities,
  copy: HostRouteCopy,
  sponsorRows?: ReadonlyArray<OfficialRegionRowLike>,
): HostRouteDisplay {
  const dualRelay = isDualRelayHost(caps);
  const signal = resolveSignalOf(host);

  if (signal === 'connecting') {
    return { kind: 'connecting', badge: copy.connecting, regionName: null, dualRelay };
  }
  if (signal === 'reconnecting') {
    return { kind: 'reconnecting', badge: copy.reconnecting, regionName: null, dualRelay };
  }
  if (host.connection === 'offline') {
    let reasonLabel = signal === 'unreachable' ? copy.unreachable : copy.offline;
    if (host.connectionReason === 'removed' || host.connectionReason === 'rejected') {
      reasonLabel = copy.removed;
    } else if (host.connectionReason === 'update_client') {
      reasonLabel = copy.updateClient;
    } else if (host.connectionReason === 'update_host') {
      reasonLabel = copy.updateHost;
    } else if (host.connectionReason === 'other_account') {
      reasonLabel = copy.otherAccount;
    }
    return {
      kind: signal === 'unreachable' ? 'unreachable' : 'offline',
      badge: reasonLabel,
      regionName: null,
      dualRelay,
    };
  }
  if (host.connection === 'direct') {
    return { kind: 'direct', badge: copy.direct, regionName: null, dualRelay };
  }
  if (host.connection === 'relay') {
    const origin = host.relayOrigin ?? '';
    // Prefer connection-layer single source of truth (`relayIsOwn`); fall back to host-scoped own origins.
    const ownMatchesCaps = caps.ownRelays !== undefined
      ? caps.ownRelays.some((entry: OwnRelayEndpoint): boolean => entry.url === origin)
      : (caps.ownOrigin !== null && caps.ownOrigin === origin);
    const isOwn = host.relayIsOwn === true || (
      host.relayIsOwn !== false &&
      origin.length > 0 && (
        ownMatchesCaps ||
        (caps.ownOrigin === null && (caps.ownRelays === undefined || caps.ownRelays.length === 0) &&
          ownRows.some((row: OfficialRegionRowLike): boolean => row.origin === origin))
      )
    );
    if (isOwn) {
      return { kind: 'own', badge: copy.ownBadge, regionName: null, dualRelay };
    }
    if (origin.length > 0) {
      const sponsor = sponsorRows?.find((row: OfficialRegionRowLike): boolean => row.origin === origin);
      if (sponsor !== undefined) {
        const fallbackBadge = copy.sponsorBadge ?? copy.officialBadge;
        const name = safeOfficialRegionName(
          sponsor.name,
          sponsor.names,
          copy.language,
          sponsor.origin,
          copy.mainRelay,
          fallbackBadge,
        );
        const usableName = name === fallbackBadge ? '' : name;
        const sponsorBadge = copy.sponsorBadge ?? copy.officialBadge;
        const sponsorRegionBadge = copy.sponsorRegionBadge ?? copy.officialRegionBadge;
        return {
          kind: 'community',
          badge: formatSponsorRouteLabel(usableName, sponsorBadge, sponsorRegionBadge),
          regionName: usableName.length > 0 ? usableName : null,
          dualRelay,
        };
      }
      if (origin === RELAY_URL) {
        const useCommunity = copy.communityRegionBadge !== undefined;
        return {
          kind: useCommunity ? 'community' : 'official',
          badge: (useCommunity ? copy.communityRegionBadge! : copy.officialRegionBadge).replace('%s', copy.mainRelay),
          regionName: copy.mainRelay,
          dualRelay,
        };
      }
      const matched = officialRows.find((row: OfficialRegionRowLike): boolean =>
        row.state !== 'own' && row.origin === origin);
      if (matched !== undefined) {
        const matchedIsCommunity = matched.group === 'community' || matched.group === 'main';
        const useCommunity = matchedIsCommunity && copy.communityBadge !== undefined && copy.communityRegionBadge !== undefined;
        const label = safeOfficialRegionName(
          matched.name,
          matched.names,
          copy.language,
          matched.origin,
          copy.mainRelay,
          useCommunity ? copy.communityBadge! : copy.officialBadge,
        );
        const tierBadge = useCommunity ? copy.communityBadge! : copy.officialBadge;
        const tierRegionBadge = useCommunity ? copy.communityRegionBadge! : copy.officialRegionBadge;
        return {
          kind: useCommunity ? 'community' : 'official',
          badge: label === tierBadge
            ? tierBadge
            : tierRegionBadge.replace('%s', label),
          regionName: label,
          dualRelay,
        };
      }
    }
    const cleanRegion = sanitizeOfficialRegionLabel(host.relayRegion, '');
    if (cleanRegion.length > 0) {
      return {
        kind: 'official',
        badge: copy.officialRegionBadge.replace('%s', cleanRegion),
        regionName: cleanRegion,
        dualRelay,
      };
    }
    return { kind: 'official', badge: copy.officialBadge, regionName: null, dualRelay };
  }
  return { kind: 'offline', badge: copy.offline, regionName: null, dualRelay };
}

export function unifiedHostRouteCopy(language: string): HostRouteCopy {
  const zh = normalizeLanguageTag(language) === 'zh-cn';
  if (zh) {
    return {
      language: 'zh-CN',
      direct: '局域网',
      officialBadge: '官方中继',
      officialRegionBadge: '官方中继 · %s',
      ownBadge: '自建中继',
      mainRelay: '主线路',
      connecting: '连接中…',
      reconnecting: '正在重连…',
      offline: '离线',
      unreachable: '无法访问',
      removed: '已移除',
      updateClient: '更新鱼鱼 Code 以连接',
      updateHost: '更新鱼鱼 Code 以连接',
      otherAccount: '已登录其他账号',
      lanHost: '局域网',
    };
  }
  return {
    language: 'en',
    direct: 'Local network',
    officialBadge: 'Official relay',
    officialRegionBadge: 'Official relay · %s',
    ownBadge: 'Your relay',
    mainRelay: 'Main',
    connecting: 'Connecting…',
    reconnecting: 'Reconnecting…',
    offline: 'Offline',
    unreachable: 'Unreachable',
    removed: 'Removed',
    updateClient: 'Update Yuyu Code to connect',
    updateHost: 'Update Yuyu Code to connect',
    otherAccount: 'Signed into another account',
    lanHost: 'Local network',
  };
}

/** Convenience formatter applying unified mobile connection wording for a paired host. */
export function formatUnifiedHostConnection(
  host: HostSummary,
  officialRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  caps: HostRelayCapabilities,
  language: string,
): HostRouteDisplay {
  return formatHostRouteDisplay(host, officialRows, ownRows, caps, unifiedHostRouteCopy(language));
}

function ownRelayDisplayLabel(rawUrl: string): string {
  const parsed = parseHttpOrigin(rawUrl);
  if (parsed !== null) {
    return parsed.port.length > 0 ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  }
  return rawUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function normalizeRelayOrigin(rawUrl: string): string {
  if (rawUrl.length === 0) {
    return '';
  }
  const httpUrl = rawUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://');
  return parseHttpOrigin(httpUrl)?.origin ?? httpUrl;
}

function summarizeOfficialRelayState(states: ReadonlyArray<string>): string {
  if (states.some((s: string): boolean => s === 'connected' || s === 'ready' || s === 'active')) {
    return 'connected';
  }
  if (states.some((s: string): boolean => s === 'conflict')) {
    return 'conflict';
  }
  if (states.some((s: string): boolean =>
    s === 'retrying' || s === 'refused' || s === 'error' || s === 'unreachable' || s === 'failed')) {
    return 'error';
  }
  return 'connecting';
}

function findKnownOfficialRegion(
  knownRegions: ReadonlyArray<OfficialRegionRowLike> | undefined,
  id: string,
  origin: string,
): OfficialRegionRowLike | undefined {
  if (knownRegions === undefined || knownRegions.length === 0) {
    return undefined;
  }
  if (origin.length > 0) {
    for (let i = 0; i < knownRegions.length; i++) {
      const row = knownRegions[i];
      if (row.state !== 'own' && row.origin === origin) {
        return row;
      }
    }
  }
  if (id.length > 0) {
    for (let i = 0; i < knownRegions.length; i++) {
      const row = knownRegions[i];
      if (row.state !== 'own' && row.id === id) {
        return row;
      }
    }
  }
  return undefined;
}

/**
 * Parses a host's `remote.status` RPC response or `remote.changed` push payload.
 * Official relay regions are immediately sanitized so raw URLs, hostnames, or IPs never leak.
 */
export function parseRemoteStatus(
  raw: Object | null | undefined,
  currentDeviceId: string,
  language: string,
  fallbackMain: string,
  fallbackOfficial: string,
  knownRegions?: ReadonlyArray<OfficialRegionRowLike>,
): RemoteAccessStatusData | null {
  const obj = asObject(raw);
  if (obj === null) {
    return null;
  }
  const state = asString(obj['state']) || 'stopped';
  const hostName = asString(obj['hostName']);
  const systemName = asString(obj['systemName']);
  const service = asObject(obj['service']);
  const isDaemon = obj['service'] === true || (service !== null && asString(service['kind']) === 'daemon');

  const direct = asObject(obj['direct']);
  const directState = asString(direct?.['state']) || 'off';
  const directAddresses: string[] = [];
  if (direct !== null && Array.isArray(direct['addresses'])) {
    const rawAddresses = direct['addresses'] as JsonLikeValue[];
    for (let i = 0; i < rawAddresses.length; i++) {
      const rawEntry: JsonLikeValue = rawAddresses[i];
      if (typeof rawEntry === 'string') {
        const trimmed = rawEntry.trim();
        if (trimmed.length > 0) {
          directAddresses.push(trimmed);
        }
        continue;
      }
      const entry = asObject(rawEntry);
      const host = asString(entry?.['host']);
      const port: JsonLikeValue = entry?.['port'];
      if (host.length > 0) {
        directAddresses.push(typeof port === 'number' && Number.isFinite(port) ? `${host}:${port}` : host);
      }
    }
  }

  const onlineIds: string[] = [];
  if (Array.isArray(obj['online'])) {
    const list = obj['online'] as JsonLikeValue[];
    for (let i = 0; i < list.length; i++) {
      const id = asString(list[i]);
      if (id.length > 0 && !onlineIds.includes(id)) {
        onlineIds.push(id);
      }
    }
  }
  const onlineSet = new Set<string>(onlineIds);

  const devices: RemotePairedDevice[] = [];
  if (Array.isArray(obj['devices'])) {
    const list = obj['devices'] as JsonLikeValue[];
    for (let i = 0; i < list.length; i++) {
      const item = asObject(list[i]);
      if (item === null) {
        continue;
      }
      const id = asString(item['id']);
      if (id.length === 0) {
        continue;
      }
      const device: RemotePairedDevice = {
        id,
        name: asString(item['name']) || id,
        platform: asString(item['platform']),
        kind: asString(item['kind']),
        online: onlineSet.has(id) || item['online'] === true,
        isCurrent: currentDeviceId.length > 0 && id === currentDeviceId,
      };
      const addedAt: JsonLikeValue = item['addedAt'];
      if (typeof addedAt === 'number' && Number.isFinite(addedAt)) {
        device.addedAt = addedAt;
      }
      const lastSeenAt: JsonLikeValue = item['lastSeenAt'];
      if (typeof lastSeenAt === 'number' && Number.isFinite(lastSeenAt)) {
        device.lastSeenAt = lastSeenAt;
      }
      const twoWayHostId = asString(item['twoWayHostId']);
      if (twoWayHostId.length > 0) {
        device.twoWayHostId = twoWayHostId;
      }
      devices.push(device);
    }
  }

  const relayObj = asObject(obj['relay']);
  const rawRelayState = asString(relayObj?.['state']);
  const rawAvailable: JsonLikeValue[] = relayObj !== null && Array.isArray(relayObj['available'])
    ? relayObj['available'] as JsonLikeValue[]
    : [];
  const rawRelays: JsonLikeValue[] = relayObj !== null && Array.isArray(relayObj['relays'])
    ? relayObj['relays'] as JsonLikeValue[]
    : [];
  const rawOfficialRelays: JsonLikeValue[] = relayObj !== null && Array.isArray(relayObj['officialRelays'])
    ? relayObj['officialRelays'] as JsonLikeValue[]
    : [];
  const rawCommunityRelays: JsonLikeValue[] = relayObj !== null && Array.isArray(relayObj['communityRelays'])
    ? relayObj['communityRelays'] as JsonLikeValue[]
    : [];
  const rawLegacyRegions: JsonLikeValue[] = relayObj !== null && Array.isArray(relayObj['regions'])
    ? relayObj['regions'] as JsonLikeValue[]
    : [];
  const parseRegionItem = (rawItem: JsonLikeValue, index: number): RemoteOfficialRegionItem | null => {
    const r = asObject(rawItem);
    if (r === null) {
      return null;
    }
    const id = asString(r['id']) || `region-${index + 1}`;
    const rawName = asString(r['name']);
    const rawUrl = asString(r['url']);
    const rawNamesObj = asObject(r['names']);
    const names: Record<string, string> = {};
    if (rawNamesObj !== null) {
      const keys = Object.keys(rawNamesObj);
      for (let k = 0; k < keys.length; k++) {
        const val: JsonLikeValue = rawNamesObj[keys[k]];
        if (typeof val === 'string' && val.trim().length > 0) {
          names[keys[k]] = val.trim();
        }
      }
    }
    const origin = normalizeRelayOrigin(rawUrl);
    const known = findKnownOfficialRegion(knownRegions, id, origin);
    let label = '';
    if (id === 'main' || origin === RELAY_URL) {
      label = fallbackMain;
    } else {
      label = safeOfficialRegionName(rawName, names, language, origin, fallbackMain, '');
      if (label.length === 0 && known !== undefined) {
        label = safeOfficialRegionName(known.name, known.names, language, known.origin, fallbackMain, '');
      }
      if (label.length === 0) {
        label = fallbackOfficial;
      }
    }
    const connObj = asObject(r['connection']);
    const regionState = asString(connObj?.['state']) || asString(r['state']) || 'idle';
    const rawGroup = asString(r['group']);
    const group: RelayGroup | 'main' = id === 'main' || origin === RELAY_URL
      ? 'main'
      : (isRelayGroup(rawGroup) ? rawGroup : (known?.group ?? 'community'));
    const item: RemoteOfficialRegionItem = {
      id,
      label,
      state: regionState,
      rtt: asFiniteRtt(r['rtt']),
      active: regionState === 'connected' || regionState === 'ready' || regionState === 'active',
      group,
    };
    if (origin.length > 0) {
      item.origin = origin;
    }
    return item;
  };
  const regionList: JsonLikeValue[] = rawAvailable.length > 0
    ? rawAvailable
    : (rawRelays.length > 0 ? rawRelays : rawLegacyRegions);
  const officialRegions: RemoteOfficialRegionItem[] = [];
  for (let i = 0; i < regionList.length; i++) {
    const parsedItem = parseRegionItem(regionList[i], i);
    if (parsedItem !== null) {
      officialRegions.push(parsedItem);
    }
  }
  const officialRelays: RemoteOfficialRegionItem[] = [];
  for (let i = 0; i < rawOfficialRelays.length; i++) {
    const parsedItem = parseRegionItem(rawOfficialRelays[i], i);
    if (parsedItem !== null) {
      officialRelays.push(parsedItem);
    }
  }
  const communityRelays: RemoteOfficialRegionItem[] = [];
  for (let i = 0; i < rawCommunityRelays.length; i++) {
    const parsedItem = parseRegionItem(rawCommunityRelays[i], i);
    if (parsedItem !== null) {
      communityRelays.push(parsedItem);
    }
  }

  let officialState = rawRelayState;
  if (rawRelayState === 'on') {
    const activeStates: string[] = [];
    if (rawRelays.length > 0) {
      for (let i = 0; i < rawRelays.length; i++) {
        const r = asObject(rawRelays[i]);
        if (r === null) {
          continue;
        }
        const connObj = asObject(r['connection']);
        const st = asString(connObj?.['state']) || asString(r['state']);
        if (st.length > 0) {
          activeStates.push(st);
        }
      }
    } else {
      for (let i = 0; i < officialRegions.length; i++) {
        if (officialRegions[i].state !== 'standby' && officialRegions[i].state !== 'idle') {
          activeStates.push(officialRegions[i].state);
        }
      }
    }
    officialState = summarizeOfficialRelayState(activeStates);
  }

  const parseOwnReport = (rawOwn: JsonLikeValue, fallbackKeyEnd: string): RemoteOwnRelayStatus => {
    const ownObj = asObject(rawOwn);
    const ownUrl = asString(ownObj?.['url']);
    const ownConn = asObject(ownObj?.['connection']);
    const ownConnState = asString(ownConn?.['state']);
    const ownRtt = asFiniteRtt(ownObj?.['rtt']);
    const ownState = ownConnState || asString(ownObj?.['state']) ||
      (ownUrl.length > 0 ? (ownRtt !== null ? 'connected' : 'connecting') : '');
    const ownKeyTail = asString(ownObj?.['keyEnd']) || fallbackKeyEnd;
    const ownId = asString(ownObj?.['id']);
    const rawName = ownObj?.['name'];
    const ownName: string | null | undefined = typeof rawName === 'string' && rawName.trim().length > 0
      ? rawName.trim()
      : (rawName === null ? null : undefined);
    const ownVersion = asString(ownObj?.['version']);
    const enabledVal = ownObj?.['enabled'];
    const item: RemoteOwnRelayStatus = {
      configured: ownUrl.length > 0 || (ownState.length > 0 && ownState !== 'off') || ownObj?.['configured'] === true,
      enabled: typeof enabledVal === 'boolean' ? enabledVal : (ownState !== 'off' && ownUrl.length > 0),
      state: ownState,
      pinned: ownObj?.['pinned'] === true || (typeof ownObj?.['pin'] === 'string' && (ownObj['pin'] as string).length > 0),
      keyTail: ownKeyTail,
      rtt: ownRtt,
      label: ownUrl.length > 0 ? ownRelayDisplayLabel(ownUrl) : '',
    };
    if (ownId.length > 0) item.id = ownId;
    if (ownName !== undefined) item.name = ownName;
    if (ownUrl.length > 0) item.url = normalizeRelayOrigin(ownUrl);
    if (ownVersion.length > 0) item.version = ownVersion;
    if (typeof ownObj?.['web'] === 'boolean') item.web = ownObj['web'] as boolean;
    if (Array.isArray(ownObj?.['features'])) {
      const feats: string[] = [];
      const rawFeats = ownObj!['features'] as JsonLikeValue[];
      for (let f = 0; f < rawFeats.length; f++) {
        const feat = asString(rawFeats[f]);
        if (feat.length > 0) feats.push(feat);
      }
      if (feats.length > 0) item.features = feats;
    }
    const ownErr = asString(ownObj?.['error']) || asString(ownConn?.['error']);
    if (ownErr.length > 0) {
      item.error = ownErr;
    }
    return item;
  };

  const fallbackKeyTail = asString(obj['ownRelayKeyEnd']);
  const ownRelay = parseOwnReport(relayObj?.['own'] ?? obj['ownRelay'], fallbackKeyTail);
  const ownRelays: RemoteOwnRelayStatus[] = [];
  if (relayObj !== null && Array.isArray(relayObj['ownRelays'])) {
    const rawOwnList = relayObj['ownRelays'] as JsonLikeValue[];
    for (let i = 0; i < rawOwnList.length; i++) {
      const parsedOwn = parseOwnReport(rawOwnList[i], '');
      if (parsedOwn.configured) {
        ownRelays.push(parsedOwn);
      }
    }
  }
  const rawMode = asString(relayObj?.['mode']);
  const mode: RelayRoutingMode | undefined = isRelayRoutingMode(rawMode) ? rawMode : undefined;
  let order: string[] | undefined = undefined;
  if (relayObj !== null && Array.isArray(relayObj['order'])) {
    const rawOrder = relayObj['order'] as JsonLikeValue[];
    const list: string[] = [];
    for (let i = 0; i < rawOrder.length; i++) {
      const slot = asString(rawOrder[i]);
      if (slot.length > 0 && !list.includes(slot)) {
        list.push(slot);
      }
    }
    order = list;
  }
  const officialEnabled: boolean | undefined = typeof relayObj?.['officialEnabled'] === 'boolean'
    ? relayObj!['officialEnabled'] as boolean
    : undefined;
  const communityEnabled: boolean | undefined = typeof relayObj?.['communityEnabled'] === 'boolean'
    ? relayObj!['communityEnabled'] as boolean
    : undefined;
  const authProblemObj = asObject(relayObj?.['authProblem']);
  const authProblem = asString(relayObj?.['authProblem']) || asString(authProblemObj?.['code']) || asString(authProblemObj?.['reason']);
  const hasMultiRelay = mode !== undefined || order !== undefined ||
    officialEnabled !== undefined || communityEnabled !== undefined ||
    (relayObj !== null && Array.isArray(relayObj['ownRelays']));

  let accountSignedIn = true;
  if (rawRelayState === 'signed_out') {
    accountSignedIn = false;
  } else if (obj['account'] === null) {
    accountSignedIn = false;
  } else if (typeof obj['account'] === 'string') {
    accountSignedIn = (obj['account'] as string).trim().length > 0;
  } else {
    const accountObj = asObject(obj['account']);
    if (accountObj !== null) {
      accountSignedIn = accountObj['signedIn'] !== false && asString(accountObj['status']) !== 'signedOut';
    }
  }

  const statusData: RemoteAccessStatusData = {
    state,
    hostName,
    systemName,
    isDaemon,
    directState,
    directAddresses,
    officialState,
    officialRegions,
    ownRelay,
    devices,
    onlineIds,
    accountSignedIn,
  };
  if (mode !== undefined) statusData.mode = mode;
  if (order !== undefined) statusData.order = order;
  if (officialEnabled !== undefined) statusData.officialEnabled = officialEnabled;
  if (communityEnabled !== undefined) statusData.communityEnabled = communityEnabled;
  if (officialRelays.length > 0 || hasMultiRelay) statusData.officialRelays = officialRelays;
  if (communityRelays.length > 0 || hasMultiRelay) statusData.communityRelays = communityRelays;
  if (ownRelays.length > 0 || hasMultiRelay) statusData.ownRelays = ownRelays;
  if (hasMultiRelay) statusData.multiRelay = true;
  if (authProblem.length > 0) statusData.authProblem = authProblem;
  return statusData;
}

/** Parses `settings.get` / `settings.changed` remote settings block. */
export function parseHostRemoteSettings(raw: Object | null | undefined): RemoteAccessSettingsData | null {
  const root = asObject(raw);
  if (root === null) {
    return null;
  }
  const remote = asObject(root['remote']) ?? root;
  if (typeof remote['enabled'] !== 'boolean' && typeof remote['relay'] !== 'boolean' &&
      typeof remote['name'] !== 'string' && typeof remote['ownRelayEnabled'] !== 'boolean' &&
      typeof remote['discoverable'] !== 'boolean' && typeof remote['officialRelay'] !== 'boolean' &&
      typeof remote['communityRelay'] !== 'boolean' && !Array.isArray(remote['ownRelays'])) {
    return null;
  }
  const ownRelayObj = asObject(remote['ownRelay']);
  const ownUrl = asString(ownRelayObj?.['url']) || asString(remote['ownRelay']);
  const relayChoice = asString(remote['relayChoice']);
  const ownRelays: OwnRelayConfig[] = [];
  const hasOwnRelaysField = Array.isArray(remote['ownRelays']);
  if (hasOwnRelaysField) {
    const rawList = remote['ownRelays'] as JsonLikeValue[];
    for (let i = 0; i < rawList.length; i++) {
      const item = asObject(rawList[i]);
      if (item === null) continue;
      const id = asString(item['id']);
      const url = asString(item['url']);
      if (id.length === 0 || url.length === 0) continue;
      const rawName = item['name'];
      const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : null;
      const rawPin = item['pin'];
      const pin = typeof rawPin === 'string' && rawPin.trim().length > 0 ? rawPin.trim() : null;
      ownRelays.push({
        id,
        name,
        url: normalizeRelayOrigin(url),
        pin,
        enabled: item['enabled'] !== false,
      });
    }
  }
  const rawMode = asString(remote['relayMode']);
  const relayMode: RelayRoutingMode | undefined = isRelayRoutingMode(rawMode) ? rawMode : undefined;
  const officialRelayPool: boolean | undefined = typeof remote['officialRelay'] === 'boolean'
    ? remote['officialRelay'] as boolean
    : undefined;
  const communityRelayPool: boolean | undefined = typeof remote['communityRelay'] === 'boolean'
    ? remote['communityRelay'] as boolean
    : undefined;
  let relayOrder: string[] | undefined = undefined;
  if (Array.isArray(remote['relayOrder'])) {
    const rawOrder = remote['relayOrder'] as JsonLikeValue[];
    const parsedOrder: string[] = [];
    for (let i = 0; i < rawOrder.length; i++) {
      const slot = asString(rawOrder[i]);
      if (slot.length > 0) parsedOrder.push(slot);
    }
    relayOrder = normalizeRelayOrder(parsedOrder, ownRelays);
  }
  const hasMultiRelay = relayMode !== undefined || officialRelayPool !== undefined ||
    communityRelayPool !== undefined || hasOwnRelaysField || relayOrder !== undefined;

  const officialRelay = typeof remote['relay'] === 'boolean'
    ? remote['relay'] as boolean
    : (officialRelayPool === true || communityRelayPool === true
      ? true
      : relayChoice !== 'own' && relayChoice !== 'off');
  const ownRelayConfigured = ownUrl.length > 0 || ownRelays.length > 0;
  const ownRelayEnabled = typeof remote['ownRelayEnabled'] === 'boolean'
    ? remote['ownRelayEnabled'] as boolean
    : (ownRelays.some((entry: OwnRelayConfig): boolean => entry.enabled) ||
      ((relayChoice === 'own' || relayChoice === 'both') && ownRelayConfigured));

  const settingsData: RemoteAccessSettingsData = {
    enabled: remote['enabled'] !== false,
    name: asString(remote['name']),
    terminal: remote['terminal'] === true,
    discoverable: remote['discoverable'] !== false,
    officialRelay,
    ownRelayEnabled,
    ownRelayConfigured,
    direct: remote['direct'] !== false,
  };
  if (hasMultiRelay) {
    settingsData.multiRelay = true;
    settingsData.relayMode = relayMode ?? 'priority';
    settingsData.officialRelayPool = officialRelayPool ?? false;
    settingsData.communityRelayPool = communityRelayPool ?? officialRelay;
    settingsData.ownRelays = ownRelays;
    settingsData.relayOrder = relayOrder ?? normalizeRelayOrder(DEFAULT_RELAY_ORDER, ownRelays);
    const rawWebhook = remote['webhookRelayId'];
    settingsData.webhookRelayId = typeof rawWebhook === 'string' && rawWebhook.trim().length > 0
      ? rawWebhook.trim()
      : null;
  }
  return settingsData;
}

/**
 * Evaluates the D3 offline-device warning when turning off either relay on a host:
 * - When both official and own relays are currently enabled and offline paired devices exist,
 *   turning off either relay warns that offline devices will not receive the update and may
 *   lose remote reachability until they reconnect or re-pair.
 * - When turning off the only remaining active relay while paired devices exist, warns that
 *   remote relay access will stop (LAN/VPN only).
 */
export function evaluateRelayDisableWarning(input: EvaluateRelayDisableInput): RelayDisableWarning {
  if (input.target === 'official' && !input.officialEnabled) {
    return { kind: 'none', offlineDevices: [], deviceCount: input.devices.length };
  }
  if (input.target === 'own' && !input.ownEnabled) {
    return { kind: 'none', offlineDevices: [], deviceCount: input.devices.length };
  }
  if (input.officialEnabled && input.ownEnabled) {
    const offlineDevices: RemotePairedDevice[] = [];
    for (let i = 0; i < input.devices.length; i++) {
      if (!input.devices[i].online) {
        offlineDevices.push(input.devices[i]);
      }
    }
    if (offlineDevices.length > 0) {
      return {
        kind: 'offline_dual_relay',
        target: input.target,
        offlineDevices,
        deviceCount: input.devices.length,
      };
    }
    return { kind: 'none', offlineDevices: [], deviceCount: input.devices.length };
  }
  if (input.devices.length > 0) {
    return {
      kind: 'no_relay_left',
      target: input.target,
      offlineDevices: [],
      deviceCount: input.devices.length,
    };
  }
  return { kind: 'none', offlineDevices: [], deviceCount: 0 };
}

export function resolveHostDiscoverableStatus(
  remoteEnabled: boolean,
  discoverable: boolean,
  officialEnabled: boolean,
  ownConfigured: boolean,
  ownEnabled: boolean,
): HostDiscoverableStatus {
  const ownActive = ownConfigured && ownEnabled;
  const active = remoteEnabled && (officialEnabled || ownActive);
  if (!active) {
    return { active: false, enabled: discoverable, mode: 'disabled' };
  }
  if (!discoverable) {
    return { active: true, enabled: false, mode: 'off' };
  }
  if (officialEnabled && ownActive) {
    return { active: true, enabled: true, mode: 'both' };
  }
  if (ownActive) {
    return { active: true, enabled: true, mode: 'own' };
  }
  return { active: true, enabled: true, mode: 'official' };
}

// ---------------------------------------------------------------------------
// Multi-Relay Combination, Priority/Auto Route Preview, Failover & RD Routing
// ---------------------------------------------------------------------------

export type RelaySlotKind = 'official' | 'community' | 'own';

export type RelayLockedReason = 'local' | 'signed_out' | 'pro_required';

export interface RelayChainEntry {
  slot: string;
  kind: RelaySlotKind;
  id: string;
  name: string | null;
  url: string | null;
  settingEnabled: boolean;
  enabled: boolean;
  lockedReason: RelayLockedReason | null;
  rank: number | null;
  supportsRemoteDesktop: boolean;
  connected: boolean;
  connecting: boolean;
  failed: boolean;
  bestRtt: number | null;
  connectedRegionCount: number;
  regions: RemoteOfficialRegionItem[];
  ownConfig?: OwnRelayConfig;
  ownReport?: RemoteOwnRelayStatus | null;
}

export interface BuildRelayChainInput {
  relayOrder: ReadonlyArray<string>;
  relayMode: RelayRoutingMode;
  officialRelay: boolean;
  communityRelay: boolean;
  ownRelays: ReadonlyArray<OwnRelayConfig>;
  status?: RemoteAccessStatusData | null;
  cloudOff: boolean;
  signedIn: boolean;
  accountRelayGroups?: ReadonlyArray<RelayGroup> | null;
}

function minRttOf(values: ReadonlyArray<number | null | undefined>): number | null {
  let best: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (best === null || value < best) {
        best = value;
      }
    }
  }
  return best;
}

function isFailedState(state: string): boolean {
  return state === 'retrying' || state === 'refused' || state === 'conflict' ||
    state === 'error' || state === 'unreachable' || state === 'failed';
}

function isConnectedState(state: string): boolean {
  return state === 'connected' || state === 'ready' || state === 'active';
}

/** Builds ordered view-model entries for the unified multi-relay settings card. */
export function buildRelayChainEntries(input: BuildRelayChainInput, proRelay: boolean = PRO_RELAY): RelayChainEntry[] {
  const order = normalizeRelayOrder(input.relayOrder, input.ownRelays);
  const ownById = new Map<string, OwnRelayConfig>();
  for (let i = 0; i < input.ownRelays.length; i++) {
    ownById.set(input.ownRelays[i].id, input.ownRelays[i]);
  }
  const reportsById = new Map<string, RemoteOwnRelayStatus>();
  const reportsByUrl = new Map<string, RemoteOwnRelayStatus>();
  const status = input.status ?? null;
  if (status !== null && status.ownRelays !== undefined) {
    for (let i = 0; i < status.ownRelays.length; i++) {
      const rep = status.ownRelays[i];
      if (rep.id !== undefined && rep.id.length > 0) reportsById.set(rep.id, rep);
      if (rep.url !== undefined && rep.url.length > 0) reportsByUrl.set(rep.url, rep);
    }
  }
  if (status !== null && status.ownRelay.configured && status.ownRelay.url !== undefined &&
    !reportsByUrl.has(status.ownRelay.url)) {
    reportsByUrl.set(status.ownRelay.url, status.ownRelay);
  }

  const allAvailable: RemoteOfficialRegionItem[] = status !== null ? status.officialRegions : [];
  const officialAvailable: RemoteOfficialRegionItem[] = [];
  const communityAvailable: RemoteOfficialRegionItem[] = [];
  for (let i = 0; i < allAvailable.length; i++) {
    const item = allAvailable[i];
    if (item.group === 'official') officialAvailable.push(item);
    else communityAvailable.push(item);
  }
  const officialActive: RemoteOfficialRegionItem[] = status !== null && status.officialRelays !== undefined && status.officialRelays.length > 0
    ? status.officialRelays
    : officialAvailable.filter((item: RemoteOfficialRegionItem): boolean => item.active || item.state === 'connecting' || isFailedState(item.state));
  const communityActive: RemoteOfficialRegionItem[] = status !== null && status.communityRelays !== undefined && status.communityRelays.length > 0
    ? status.communityRelays
    : communityAvailable.filter((item: RemoteOfficialRegionItem): boolean => item.active || item.state === 'connecting' || isFailedState(item.state));

  const officialEntitled = !input.cloudOff && input.signedIn && (
    officialActive.length > 0 ||
    officialAvailable.length > 0 ||
    input.accountRelayGroups === undefined ||
    input.accountRelayGroups === null ||
    input.accountRelayGroups.includes('official')
  );
  const officialLock: RelayLockedReason | null = input.cloudOff
    ? 'local'
    : (!input.signedIn ? 'signed_out' : (!officialEntitled ? 'pro_required' : null));
  const communityLock: RelayLockedReason | null = input.cloudOff
    ? 'local'
    : (!input.signedIn ? 'signed_out' : null);

  const rawEntries: RelayChainEntry[] = [];
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    if (slot === 'official') {
      if (!proRelay) continue;
      const enabled = officialLock === null && input.officialRelay;
      const connectedNodes = officialActive.filter((r: RemoteOfficialRegionItem): boolean => isConnectedState(r.state));
      const connected = enabled && connectedNodes.length > 0;
      const connecting = enabled && !connected && officialActive.some((r: RemoteOfficialRegionItem): boolean => r.state === 'connecting');
      const failed = enabled && !connected && !connecting && (
        officialActive.some((r: RemoteOfficialRegionItem): boolean => isFailedState(r.state)) ||
        (status !== null && status.authProblem !== undefined && status.authProblem.length > 0)
      );
      const rtts: (number | null)[] = [];
      for (let j = 0; j < connectedNodes.length; j++) rtts.push(connectedNodes[j].rtt);
      for (let j = 0; j < officialAvailable.length; j++) rtts.push(officialAvailable[j].rtt);
      rawEntries.push({
        slot,
        kind: 'official',
        id: 'official',
        name: null,
        url: null,
        settingEnabled: input.officialRelay,
        enabled,
        lockedReason: officialLock,
        rank: null,
        supportsRemoteDesktop: false,
        connected,
        connecting,
        failed,
        bestRtt: minRttOf(rtts),
        connectedRegionCount: connectedNodes.length,
        regions: officialAvailable,
      });
      continue;
    }
    if (slot === 'community') {
      const enabled = communityLock === null && input.communityRelay;
      const connectedNodes = communityActive.filter((r: RemoteOfficialRegionItem): boolean => isConnectedState(r.state));
      const connected = enabled && connectedNodes.length > 0;
      const connecting = enabled && !connected && communityActive.some((r: RemoteOfficialRegionItem): boolean => r.state === 'connecting');
      const failed = enabled && !connected && !connecting && (
        communityActive.some((r: RemoteOfficialRegionItem): boolean => isFailedState(r.state)) ||
        (status !== null && status.authProblem !== undefined && status.authProblem.length > 0)
      );
      const rtts: (number | null)[] = [];
      for (let j = 0; j < connectedNodes.length; j++) rtts.push(connectedNodes[j].rtt);
      for (let j = 0; j < communityAvailable.length; j++) rtts.push(communityAvailable[j].rtt);
      rawEntries.push({
        slot,
        kind: 'community',
        id: 'community',
        name: null,
        url: null,
        settingEnabled: input.communityRelay,
        enabled,
        lockedReason: communityLock,
        rank: null,
        supportsRemoteDesktop: false,
        connected,
        connecting,
        failed,
        bestRtt: minRttOf(rtts),
        connectedRegionCount: connectedNodes.length,
        regions: communityAvailable,
      });
      continue;
    }
    if (slot.startsWith('own:')) {
      const id = slot.slice('own:'.length);
      const config = ownById.get(id);
      if (config === undefined) continue;
      const report = reportsById.get(id) ?? reportsByUrl.get(config.url) ?? null;
      const enabled = config.enabled;
      const connected = enabled && report !== null && (isConnectedState(report.state) || (report.state === '' && report.rtt !== null));
      const connecting = enabled && !connected && report !== null && report.state === 'connecting';
      const failed = enabled && !connected && !connecting && (report === null || isFailedState(report.state));
      rawEntries.push({
        slot,
        kind: 'own',
        id: config.id,
        name: config.name,
        url: config.url,
        settingEnabled: config.enabled,
        enabled,
        lockedReason: null,
        rank: null,
        supportsRemoteDesktop: true,
        connected,
        connecting,
        failed,
        bestRtt: report !== null ? report.rtt : null,
        connectedRegionCount: connected ? 1 : 0,
        regions: [],
        ownConfig: config,
        ownReport: report,
      });
    }
  }

  let nextRank = 1;
  for (let i = 0; i < rawEntries.length; i++) {
    if (input.relayMode === 'priority' && rawEntries[i].enabled) {
      rawEntries[i].rank = nextRank++;
    }
  }
  return rawEntries;
}

export interface RoutePreviewStep {
  slot: string;
  kind: RelaySlotKind;
  id: string;
  name: string | null;
  url: string | null;
  bestRtt: number | null;
  rank: number | null;
}

export interface RoutePreview {
  mode: RelayRoutingMode;
  normal: RoutePreviewStep[];
  remoteDesktop: RoutePreviewStep[];
  skippedCommunityForRd: boolean;
}

/** Computes effective route preview chains for normal sessions and Remote Desktop. */
export function buildRoutePreview(
  entries: ReadonlyArray<RelayChainEntry>,
  mode: RelayRoutingMode,
): RoutePreview {
  const enabled: RelayChainEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].enabled) enabled.push(entries[i]);
  }
  const ordered: RelayChainEntry[] = mode === 'auto'
    ? enabled.slice().sort((a: RelayChainEntry, b: RelayChainEntry): number => {
      if (a.bestRtt !== null && b.bestRtt !== null && a.bestRtt !== b.bestRtt) {
        return a.bestRtt - b.bestRtt;
      }
      if (a.bestRtt !== null && b.bestRtt === null) return -1;
      if (a.bestRtt === null && b.bestRtt !== null) return 1;
      return 0;
    })
    : enabled;

  const normal: RoutePreviewStep[] = [];
  const remoteDesktop: RoutePreviewStep[] = [];
  let skippedCommunityForRd = false;
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    const step: RoutePreviewStep = {
      slot: entry.slot,
      kind: entry.kind,
      id: entry.id,
      name: entry.name,
      url: entry.url,
      bestRtt: entry.bestRtt,
      rank: entry.rank,
    };
    normal.push(step);
    if (entry.supportsRemoteDesktop) {
      remoteDesktop.push(step);
    } else if (entry.kind === 'community') {
      skippedCommunityForRd = true;
    }
  }
  return { mode, normal, remoteDesktop, skippedCommunityForRd };
}

/** Moves an item in `order` from `from` index to `to` index, returning a new array or null if unchanged. */
export function moveRelaySlotByIndex(
  order: ReadonlyArray<string>,
  from: number,
  to: number,
): string[] | null {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) {
    return null;
  }
  const next = order.slice();
  const moved = next.splice(from, 1);
  if (moved.length === 0) return null;
  next.splice(to, 0, moved[0]);
  return next;
}

/** Moves `slot` up (`-1`) or down (`+1`) by one position in `order`, or returns null at boundary. */
export function moveRelaySlotByDelta(
  order: ReadonlyArray<string>,
  slot: string,
  delta: number,
  proRelay: boolean = PRO_RELAY,
): string[] | null {
  // Move between visible rows without changing the hidden slot's position on the host.
  const hidden = proRelay ? -1 : order.indexOf('official');
  const visible = hidden < 0 ? order : order.filter((s: string): boolean => s !== 'official');
  const index = visible.indexOf(slot);
  if (index < 0) return null;
  const next = moveRelaySlotByIndex(visible, index, index + delta);
  if (next !== null && hidden >= 0) next.splice(hidden, 0, 'official');
  return next;
}

/** Moves `slot` to index 0 of `order`, or returns null if already first or missing. */
export function moveRelaySlotToTop(order: ReadonlyArray<string>, slot: string): string[] | null {
  const index = order.indexOf(slot);
  if (index <= 0) return null;
  return moveRelaySlotByIndex(order, index, 0);
}

export interface MultiRelayDisableWarning {
  targetSlot: string;
  targetKind: RelaySlotKind;
  action: 'disable' | 'remove';
  leavesNone: boolean;
  affectedCount: number;
  offlineNames: string[];
}

export interface EvaluateMultiRelayDisableInput {
  targetSlot: string;
  action?: 'disable' | 'remove';
  enabledSlots: ReadonlyArray<string>;
  devices: ReadonlyArray<RemotePairedDevice>;
  onlineIds: ReadonlyArray<string>;
}

/** Evaluates offline-device / last-relay confirmation warning for multi-relay disable or remove actions. */
export function evaluateMultiRelayDisableWarning(input: EvaluateMultiRelayDisableInput): MultiRelayDisableWarning | null {
  if (!input.enabledSlots.includes(input.targetSlot)) {
    return null;
  }
  const action: 'disable' | 'remove' = input.action ?? 'disable';
  const targetKind: RelaySlotKind = input.targetSlot === 'official'
    ? 'official'
    : (input.targetSlot === 'community' ? 'community' : 'own');
  let remainingCount = 0;
  for (let i = 0; i < input.enabledSlots.length; i++) {
    if (input.enabledSlots[i] !== input.targetSlot) remainingCount++;
  }
  const leavesNone = remainingCount === 0;
  const onlineSet = new Set<string>(input.onlineIds);
  const offlineNames: string[] = [];
  for (let i = 0; i < input.devices.length; i++) {
    const device = input.devices[i];
    if (!onlineSet.has(device.id) && !device.online) {
      offlineNames.push(device.name);
    }
  }
  if (leavesNone && input.devices.length > 0) {
    return {
      targetSlot: input.targetSlot,
      targetKind,
      action,
      leavesNone: true,
      affectedCount: input.devices.length,
      offlineNames,
    };
  }
  if (!leavesNone && offlineNames.length > 0) {
    return {
      targetSlot: input.targetSlot,
      targetKind,
      action,
      leavesNone: false,
      affectedCount: offlineNames.length,
      offlineNames,
    };
  }
  return null;
}

export interface HostRelayChainItem {
  slot: string;
  kind: RelaySlotKind;
  origin?: string;
  name?: string;
  pinned?: boolean;
  rtt: number | null;
  active: boolean;
  rank: number | null;
  supportsRemoteDesktop: boolean;
}

function resolveCloudTierForOrigin(
  relayOrigin: string,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  hostGroups?: ReadonlyArray<RelayGroup>,
): 'official' | 'community' {
  for (let i = 0; i < cloudRows.length; i++) {
    if (cloudRows[i].state !== 'own' && cloudRows[i].origin === relayOrigin) {
      return regionGroupOf({ id: cloudRows[i].id, group: cloudRows[i].group }) === 'official'
        ? 'official'
        : 'community';
    }
  }
  if (hostGroups !== undefined && hostGroups.length === 1 && hostGroups[0] === 'official') {
    return 'official';
  }
  return 'community';
}

/** Builds a paired host's synced relay chain in its advertised routing order (for Host Detail). */
export function buildHostRelayChain(
  host: HostSummary,
  relay: HostRelay | undefined,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  liveStatus?: HostLiveRelayStatus | null,
  mainRelayUrl: string = RELAY_URL,
): HostRelayChainItem[] {
  const activeRelayUrl = host.connection === 'relay' && host.relayOrigin !== undefined && host.relayOrigin.length > 0
    ? host.relayOrigin
    : null;
  const activeIsOwn = host.connection === 'relay' && host.relayIsOwn === true;
  const groups: RelayGroup[] | undefined = liveStatus?.groups ?? relay?.groups;
  const policy: RelayPolicy | undefined = liveStatus?.policy ?? relay?.policy;
  const activeCloudTier: 'official' | 'community' | null = activeRelayUrl !== null && !activeIsOwn
    ? resolveCloudTierForOrigin(activeRelayUrl, cloudRows, groups)
    : null;

  const ownByOrigin = new Map<string, OwnRelayEndpoint>();
  const ownsFromRelay = relay !== undefined ? hostOwnRelays(relay, mainRelayUrl) : [];
  for (let i = 0; i < ownsFromRelay.length; i++) {
    const entry = ownsFromRelay[i];
    const norm = normalizeRelayOrigin(entry.url);
    ownByOrigin.set(norm, { url: norm, pin: entry.pin, id: entry.id, name: entry.name });
  }
  if (liveStatus !== null && liveStatus !== undefined && liveStatus.ownRelays !== undefined) {
    for (let i = 0; i < liveStatus.ownRelays.length; i++) {
      const entry = liveStatus.ownRelays[i];
      const norm = normalizeRelayOrigin(entry.url);
      if (!ownByOrigin.has(norm)) {
        ownByOrigin.set(norm, { url: norm, pin: entry.pin, id: entry.id, name: entry.name });
      }
    }
  }
  if (activeRelayUrl !== null && activeIsOwn) {
    const norm = normalizeRelayOrigin(activeRelayUrl);
    if (!ownByOrigin.has(norm)) {
      ownByOrigin.set(norm, { url: norm });
    }
  }

  const cloudUrls = relay !== undefined ? officialRelayUrls(relay, mainRelayUrl) : [];
  let hasOfficial = false;
  let hasCommunity = false;
  if (groups !== undefined && groups.length > 0) {
    hasOfficial = groups.includes('official');
    hasCommunity = groups.includes('community');
  } else if (cloudUrls.length > 0) {
    let anyOfficial = false;
    let anyCommunity = false;
    for (let i = 0; i < cloudUrls.length; i++) {
      const tier = resolveCloudTierForOrigin(cloudUrls[i], cloudRows, undefined);
      if (tier === 'official') anyOfficial = true;
      else anyCommunity = true;
    }
    hasOfficial = anyOfficial;
    hasCommunity = anyCommunity || !anyOfficial;
  } else if (liveStatus?.usesOfficial === true) {
    hasCommunity = true;
  } else if (activeRelayUrl !== null && !activeIsOwn) {
    if (activeCloudTier === 'official') hasOfficial = true;
    else hasCommunity = true;
  }

  const policyMode: RelayRoutingMode = policy !== undefined ? policy.mode : 'priority';
  const rawOrder: string[] = [];
  const pushSlot = (slot: string): void => {
    if (!PRO_RELAY && slot === 'official') return;
    if (!rawOrder.includes(slot)) rawOrder.push(slot);
  };
  if (policy !== undefined) {
    for (let i = 0; i < policy.order.length; i++) {
      const slot = policy.order[i];
      if (slot === 'official' && hasOfficial) pushSlot('official');
      else if (slot === 'community' && hasCommunity) pushSlot('community');
      else if (slot.startsWith('own:')) {
        const origin = normalizeRelayOrigin(slot.slice('own:'.length));
        if (ownByOrigin.has(origin)) pushSlot(`own:${origin}`);
      }
    }
  }
  if (hasOfficial) pushSlot('official');
  if (hasCommunity) pushSlot('community');
  ownByOrigin.forEach((_entry: OwnRelayEndpoint, origin: string): void => {
    pushSlot(`own:${origin}`);
  });

  const officialRtts: (number | null)[] = [];
  const communityRtts: (number | null)[] = [];
  for (let i = 0; i < cloudRows.length; i++) {
    const row = cloudRows[i];
    if (row.state === 'own') continue;
    const grp = regionGroupOf({ id: row.id, group: row.group });
    if (grp === 'official') officialRtts.push(row.rtt);
    else communityRtts.push(row.rtt);
  }
  const officialBestRtt = minRttOf(officialRtts);
  const communityBestRtt = minRttOf(communityRtts);
  const activeOwnNorm = activeRelayUrl !== null && activeIsOwn ? normalizeRelayOrigin(activeRelayUrl) : null;

  const items: HostRelayChainItem[] = [];
  for (let i = 0; i < rawOrder.length; i++) {
    const slot = rawOrder[i];
    const rank = policyMode === 'priority' ? i + 1 : null;
    if (slot === 'official') {
      items.push({
        slot,
        kind: 'official',
        rtt: officialBestRtt,
        active: activeCloudTier === 'official',
        rank,
        supportsRemoteDesktop: false,
      });
      continue;
    }
    if (slot === 'community') {
      items.push({
        slot,
        kind: 'community',
        rtt: communityBestRtt,
        active: activeCloudTier === 'community',
        rank,
        supportsRemoteDesktop: false,
      });
      continue;
    }
    const origin = slot.slice('own:'.length);
    const entry = ownByOrigin.get(origin);
    let matchedOwnRow: OfficialRegionRowLike | undefined = undefined;
    for (let j = 0; j < ownRows.length; j++) {
      if (ownRows[j].origin === origin) {
        matchedOwnRow = ownRows[j];
        break;
      }
    }
    const item: HostRelayChainItem = {
      slot,
      kind: 'own',
      origin,
      rtt: matchedOwnRow !== undefined ? matchedOwnRow.rtt : null,
      active: activeOwnNorm === origin,
      rank,
      supportsRemoteDesktop: true,
    };
    const labelName = entry?.name ?? (matchedOwnRow !== undefined && matchedOwnRow.name.length > 0 ? matchedOwnRow.name : undefined);
    if (labelName !== undefined && labelName.length > 0) item.name = labelName;
    if (entry?.pin !== undefined && entry.pin.length > 0) item.pinned = true;
    items.push(item);
  }
  return items;
}

export function hostHasMultiRelay(
  host: HostSummary,
  relay: HostRelay | undefined,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  liveStatus?: HostLiveRelayStatus | null,
): boolean {
  return buildHostRelayChain(host, relay, cloudRows, ownRows, liveStatus).length >= 2;
}

export type HostActiveRouteKind = 'direct' | 'own' | 'official' | 'community' | 'offline';

export interface HostActiveRouteInfo {
  kind: HostActiveRouteKind;
  origin?: string;
  ownName?: string;
  cloudRow?: OfficialRegionRowLike | null;
  rtt: number | null;
  isFailover: boolean;
  activeSlot: string | null;
  activeRank: number | null;
  primarySlot: HostRelayChainItem | null;
}

/** Classifies a paired host's active route, failover rank, and primary tier. */
export function classifyHostActiveRoute(
  host: HostSummary,
  relay: HostRelay | undefined,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  liveStatus?: HostLiveRelayStatus | null,
): HostActiveRouteInfo {
  if (host.connection === 'offline') {
    return {
      kind: 'offline',
      rtt: null,
      isFailover: false,
      activeSlot: null,
      activeRank: null,
      primarySlot: null,
    };
  }
  if (host.connection === 'direct') {
    return {
      kind: 'direct',
      rtt: host.latencyMs ?? null,
      isFailover: false,
      activeSlot: null,
      activeRank: null,
      primarySlot: null,
    };
  }
  const chain = buildHostRelayChain(host, relay, cloudRows, ownRows, liveStatus);
  const policyMode = liveStatus?.policy?.mode ?? relay?.policy?.mode ?? 'priority';
  const pref = effectiveHostRelayPreference(host.relayPreference);
  const followsPriority = pref === 'follow' && policyMode === 'priority';
  const activeOrigin = host.relayOrigin !== undefined && host.relayOrigin.length > 0
    ? normalizeRelayOrigin(host.relayOrigin)
    : '';
  const primarySlot: HostRelayChainItem | null = chain.length > 0 ? chain[0] : null;

  if (host.relayIsOwn === true) {
    const activeSlot = `own:${activeOrigin}`;
    const matchedChain = chain.find((item: HostRelayChainItem): boolean => item.slot === activeSlot);
    const matchedOwn = ownRows.find((row: OfficialRegionRowLike): boolean => row.origin === activeOrigin);
    const isFailover = followsPriority && primarySlot !== null && primarySlot.slot !== activeSlot;
    const info: HostActiveRouteInfo = {
      kind: 'own',
      origin: activeOrigin,
      rtt: host.latencyMs ?? (matchedOwn !== undefined ? matchedOwn.rtt : null),
      isFailover,
      activeSlot,
      activeRank: matchedChain?.rank ?? null,
      primarySlot: isFailover ? primarySlot : null,
    };
    if (matchedChain?.name !== undefined) {
      info.ownName = matchedChain.name;
    }
    return info;
  }

  let matchedCloud: OfficialRegionRowLike | null = null;
  for (let i = 0; i < cloudRows.length; i++) {
    if (cloudRows[i].state !== 'own' && cloudRows[i].origin === activeOrigin) {
      matchedCloud = cloudRows[i];
      break;
    }
  }
  const groups = liveStatus?.groups ?? relay?.groups;
  const tier = activeOrigin.length > 0
    ? resolveCloudTierForOrigin(activeOrigin, cloudRows, groups)
    : 'community';
  const activeSlot = tier;
  const matchedChain = chain.find((item: HostRelayChainItem): boolean => item.slot === activeSlot);
  const isFailover = followsPriority && matchedChain !== undefined && primarySlot !== null && primarySlot.slot !== activeSlot;
  return {
    kind: tier,
    cloudRow: matchedCloud,
    rtt: host.latencyMs ?? (matchedCloud !== null ? matchedCloud.rtt : null),
    isFailover,
    activeSlot,
    activeRank: matchedChain?.rank ?? null,
    primarySlot: isFailover ? primarySlot : null,
  };
}

export interface HostRemoteDesktopPath {
  desktopNode: boolean;
  relayFallbacks: HostRelayChainItem[];
  skipsCommunity: boolean;
  directOrP2pOnly: boolean;
}

/** Ordinary cloud routes never carry video. Authorized desktop nodes have their own entrance. */
export function hostRemoteDesktopPath(
  host: HostSummary,
  relay: HostRelay | undefined,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  liveStatus?: HostLiveRelayStatus | null,
  desktopNode: boolean = false,
): HostRemoteDesktopPath {
  const chain = buildHostRelayChain(host, relay, cloudRows, ownRows, liveStatus);
  const relayFallbacks: HostRelayChainItem[] = [];
  let skipsCommunity = false;
  for (let i = 0; i < chain.length; i++) {
    if (chain[i].supportsRemoteDesktop) {
      relayFallbacks.push(chain[i]);
    } else if (chain[i].kind === 'community') {
      skipsCommunity = true;
    }
  }
  return {
    relayFallbacks,
    skipsCommunity,
    desktopNode,
    directOrP2pOnly: relayFallbacks.length === 0 && !desktopNode,
  };
}

export function isHostOnCommunityRelay(
  host: HostSummary,
  relay: HostRelay | undefined,
  cloudRows: ReadonlyArray<OfficialRegionRowLike>,
  ownRows: ReadonlyArray<OfficialRegionRowLike>,
  liveStatus?: HostLiveRelayStatus | null,
): boolean {
  return classifyHostActiveRoute(host, relay, cloudRows, ownRows, liveStatus).kind === 'community';
}

export type HostRelayPreferenceMode = 'follow' | 'auto' | 'prefer';

export interface HostRelayPreferenceUi {
  mode: HostRelayPreferenceMode;
  preferredSlot: string | null;
}

/** Maps a persisted `HostRelayRoute` (including legacy `'own'`/`'official'`) to the 3-way UI model. */
export function parseHostRelayRouteUi(
  preference: HostRelayRoute | undefined,
  chain: ReadonlyArray<HostRelayChainItem>,
): HostRelayPreferenceUi {
  const route = effectiveHostRelayPreference(preference);
  if (route === 'follow') {
    return { mode: 'follow', preferredSlot: null };
  }
  if (route === 'auto') {
    return { mode: 'auto', preferredSlot: null };
  }
  if (route === 'prefer:official') {
    return { mode: 'prefer', preferredSlot: 'official' };
  }
  if (route === 'prefer:community') {
    return { mode: 'prefer', preferredSlot: 'community' };
  }
  if (route.startsWith('prefer:own:')) {
    const origin = route.slice('prefer:own:'.length);
    return { mode: 'prefer', preferredSlot: `own:${origin}` };
  }
  if (route === 'own') {
    const firstOwn = chain.find((item: HostRelayChainItem): boolean => item.kind === 'own');
    return { mode: 'prefer', preferredSlot: firstOwn !== undefined ? firstOwn.slot : null };
  }
  const firstCloud = chain.find((item: HostRelayChainItem): boolean => item.kind === 'official')
    ?? chain.find((item: HostRelayChainItem): boolean => item.kind === 'community');
  return { mode: 'prefer', preferredSlot: firstCloud !== undefined ? firstCloud.slot : null };
}

/** Converts a host chain slot (`'official' | 'community' | 'own:<origin>'`) into a `HostRelayRoute`. */
export function hostRelayRouteFromSlot(slot: string): HostRelayRoute {
  if (slot === 'official') return 'prefer:official';
  if (slot === 'community') return 'prefer:community';
  if (slot.startsWith('own:')) {
    return `prefer:own:${slot.slice('own:'.length)}`;
  }
  return 'follow';
}

export interface GroupedCloudRelayNodes<T extends OfficialRegionRowLike = OfficialRegionRowLike> {
  official: T[];
  community: T[];
}

/** Splits client cloud relay nodes into Official (Pro) vs Community Sponsored Pool (+ main fallback). */
export function groupClientCloudRelays<T extends OfficialRegionRowLike>(rows: ReadonlyArray<T>): GroupedCloudRelayNodes<T> {
  const official: T[] = [];
  const community: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.state === 'own') continue;
    const grp = regionGroupOf({ id: row.id, group: row.group });
    if (grp === 'official') official.push(row);
    else community.push(row);
  }
  return { official, community };
}
