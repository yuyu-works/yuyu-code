// The signed relay region list, region speed ranking and selection, and the channel
// messages `relay.regions` / `relay.prefer` / `relay.own`, as Kettu's hosts define them.

import { concatBytes, decodeBase64Url, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { normalizeStunUrl } from '../remote-desktop/P2PProtocol';
import { effectiveRtt, failurePenalty } from './PathTimes';
import {
  hostOwnRelays,
  isOwnRelayId,
  isRelayGroup,
  MAX_ENABLED_OWN_RELAYS,
  parseHttpOrigin,
  parseRelayGroups,
  parseRelayPolicy,
  RELAY_URL,
  trustedRelay,
  verifyRelaySignature,
} from './Relay';
import type {
  HostRelay,
  HostRelayRoutePreference,
  OwnRelayEndpoint,
  RelayGroup,
  RelayPolicy,
  RelayRoutingMode,
} from './ProtocolTypes';
import { normalizeHostRelayRoute } from './ProtocolTypes';
import { PRO_RELAY } from '../yuyu/YuyuBrand';

export const REGIONS_PATH = '/v1/regions';
export const PING_PATH = '/v1/ping';
/** The channel feature of hosts that send `relay.regions` and devices that read it. */
export const RELAY_REGIONS_FEATURE = 'relay-regions';
/** The channel feature of hosts that send `relay.sponsors` and devices that read it. */
export const SPONSORS_CHANNEL_FEATURE = 'relay-sponsors';
export const REGIONS_CONTEXT = 'kettu-regions/1\n';
/** Signing context of the sponsors' list so neither list can pass for the other. */
export const SPONSOR_LIST_CONTEXT = 'yuyu-sponsor-regions/1\n';
/**
 * An ordinary sponsor node counts as this much slower than it is, so that an official region, and
 * for Pro a premium node, goes before one about as fast. The pool decides nothing beyond that.
 */
export const SPONSOR_HANDICAP_MS = 30;
export const MAX_LISTED_REGIONS = 48;
/** A device tells its host this many of its fastest regions. */
export const PREFERRED_REGIONS = 2;
/** Fastest active official regions raced on cold start or QR/link pairing. */
export const COLD_START_REGIONS = 3;
export const MEASURE_CONCURRENCY = 4;

/** Which of the two signed lists: the official regions, or the nodes sponsors share. */
export type RegionListKind = 'regions' | 'sponsors';

/** Routing preference within a signed Pro sponsor view; omitted for non-Pro and older catalogs. */
export type ProSponsorPool = 'premium' | 'sponsor';

/** The keys a list may be signed with, the current and the next: raw Ed25519, base64url. */
export const REGION_SIGNING_KEYS: Record<string, string> = {
  'yr1': 'bscvyVUY8GEopL8QxLJMETsdxs_PCAF50QjATaDXLuc',
  'yr2': 'NwEZA0APaUpf7VqW38aLFSOHIdmLbKbj8SBc9TpBW0I',
};

/** Service timing, in milliseconds, as the region service keeps it. */
export const REGION_TIMING = {
  /** How often the list and what the main relay offers are read again. */
  check: 10 * 60 * 1000,
  /** How soon after the last read a failed region may have the list read again. */
  retryGap: 30 * 1000,
  /** How long after the last time a region is timed again. */
  measureEvery: 4 * 60 * 60 * 1000,
  /** How soon a failed measurement is tried again. */
  retryMeasure: 5 * 60 * 1000,
  /** How long a region that said it drains is tried last. */
  drained: 2 * 60 * 1000,
  /** A ping answers within this or fails. */
  pingTimeout: 5 * 1000,
};

const MAX_LISTED_STUN = 8;
const MAX_REGION_RTT = 60000;
const MAX_PAYLOAD_CHARS = 64 * 1024;
const MAX_REGION_NAME = 64;
const MAX_LOCALIZED_NAMES = 16;

const KEY_ID_RE = /^[a-z0-9][a-z0-9-]{0,15}$/;
const REGION_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const LOCALE_KEY_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** The list as the main relay answers it and the channel carries it. */
export interface SignedRegionList {
  /** The id of the key that signed it. */
  key: string;
  /** The list itself: base64url of its UTF-8 JSON. */
  payload: string;
  /** Ed25519 over REGIONS_CONTEXT followed by `payload` as sent, base64url. */
  signature: string;
}

export interface ListedRegion {
  id: string;
  name: string;
  /** Localized display names by BCP 47 language tag, as the list gives them. */
  names: Record<string, string>;
  /** The region's normalized origin. */
  origin: string;
  /** The base64url SHA-256 of its certificate SPKI, for a region at an IP address. */
  pin: string | null;
  state: 'active' | 'probe';
  /** Whether this region supports high-bandwidth Data Lane traffic; omitted when false. */
  bulk?: boolean;
  /** Cloud relay tier (`'official'` or `'community'`); omitted on main or legacy lists. */
  group?: RelayGroup;
  /** Set on every node of the sponsors' list. */
  operator?: 'sponsor';
  /** Routing pool within a signed Pro sponsor view; omitted for non-Pro and older catalogs. */
  proPool?: ProSponsorPool;
  /** Server-reported load penalty in milliseconds (0..60_000, default 0 when omitted). */
  penaltyMs: number;
}

export interface RegionOperatorIdentity {
  operator?: 'sponsor';
}

export function isSponsorRegion(region: RegionOperatorIdentity): boolean {
  return region.operator === 'sponsor';
}

/** Returns a copy of `list` with all Pro pool preferences cleared, or `list` when none are set. */
export function clearRegionListPoolPreference(list: RegionList): RegionList {
  let hasPool = false;
  for (let i = 0; i < list.regions.length; i++) {
    if (list.regions[i].proPool !== undefined) {
      hasPool = true;
      break;
    }
  }
  if (!hasPool) {
    return list;
  }
  const regions: ListedRegion[] = [];
  for (let i = 0; i < list.regions.length; i++) {
    const region = list.regions[i];
    if (region.proPool === undefined) {
      regions.push(region);
      continue;
    }
    const copy: ListedRegion = {
      id: region.id,
      name: region.name,
      names: region.names,
      origin: region.origin,
      pin: region.pin,
      state: region.state,
      penaltyMs: region.penaltyMs,
    };
    if (region.bulk === true) copy.bulk = true;
    if (region.group !== undefined) copy.group = region.group;
    if (region.operator !== undefined) copy.operator = region.operator;
    regions.push(copy);
  }
  const next: RegionList = { serial: list.serial, regions };
  if (list.stun !== undefined) {
    next.stun = list.stun;
  }
  return next;
}

export interface RegionGroupIdentity {
  id: string;
  group?: RelayGroup | 'main';
}

/**
 * Resolves the effective relay pool tier for a listed or active region:
 * - `id === 'main'` is always the fallback `'main'` relay (never `'official'`).
 * - Explicit `'official'` or `'community'` is preserved.
 * - Non-main regions omitting `group` (legacy signed lists) default to `'community'`.
 */
export function regionGroupOf(region: RegionGroupIdentity): RelayGroup | 'main' {
  if (region.id === 'main' || region.group === 'main') {
    return 'main';
  }
  return isRelayGroup(region.group) ? region.group : 'community';
}

/** Whether a cloud relay tier is permitted for automatic routing and fastest-node recommendations. */
export function isCloudRelayGroupAllowed(group: RelayGroup | 'main', proRelay: boolean = PRO_RELAY): boolean {
  return proRelay || group !== 'official';
}

/** A list that verified. */
export interface RegionList {
  /** Only grows across every place's list. */
  serial: number;
  regions: ListedRegion[];
  /** Bare host:port or [ipv6]:port entries from the signed payload only. */
  stun?: string[];
}

export function regionListRegionById(list: RegionList, id: string): ListedRegion | null {
  for (let i = 0; i < list.regions.length; i++) {
    if (list.regions[i].id === id) {
      return list.regions[i];
    }
  }
  return null;
}

export function regionListRegionByOrigin(list: RegionList, origin: string): ListedRegion | null {
  for (let i = 0; i < list.regions.length; i++) {
    if (list.regions[i].origin === origin) {
      return list.regions[i];
    }
  }
  return null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function isValidName(text: string): boolean {
  if (text.length < 1 || text.length > MAX_REGION_NAME || CONTROL_CHAR_RE.test(text)) {
    return false;
  }
  return true;
}

function isPin(text: string): boolean {
  const decoded = decodeBase64Url(text);
  return decoded !== null && decoded.length === 32;
}

/** The list's three fields, or null when it is not one; nothing is verified yet. */
export function parseSignedRegionList(value: unknown): SignedRegionList | null {
  const rec = objectOf(value);
  if (rec === null) {
    return null;
  }
  const key = rec['key'];
  const payload = rec['payload'];
  const signature = rec['signature'];
  if (typeof key !== 'string' || !KEY_ID_RE.test(key) ||
    typeof payload !== 'string' || payload.length > MAX_PAYLOAD_CHARS || !BASE64URL_RE.test(payload) ||
    typeof signature !== 'string' || !BASE64URL_RE.test(signature)) {
    return null;
  }
  return { key, payload, signature };
}

/** The list a signed answer holds, when its key is one of `keys` and its signature verifies.
 * The serial is the caller's to compare; nothing here is trusted before verification. */
export async function verifySignedRegionList(
  signed: SignedRegionList,
  main: string,
  keys: Record<string, string> = REGION_SIGNING_KEYS,
  kind: RegionListKind = 'regions',
): Promise<RegionList | null> {
  const keyText = new Map<string, string>(Object.entries(keys)).get(signed.key);
  if (keyText === undefined) {
    return null;
  }
  const publicKey = decodeBase64Url(keyText);
  const signature = decodeBase64Url(signed.signature);
  const payload = decodeBase64Url(signed.payload);
  if (publicKey === null || publicKey.length !== 32 || signature === null || payload === null) {
    return null;
  }
  const context = kind === 'sponsors' ? SPONSOR_LIST_CONTEXT : REGIONS_CONTEXT;
  const data = concatBytes([utf8Encode(context), utf8Encode(signed.payload)]);
  if (!await verifyRelaySignature(publicKey, signature, data)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(payload));
  } catch {
    return null;
  }
  const list = parseRegionListPayload(parsed, main, kind);
  if (list !== null && kind === 'regions') {
    const entries = objectOf(parsed)?.stun;
    if (Array.isArray(entries)) {
      const stun: string[] = [];
      for (const entry of entries.slice(0, MAX_LISTED_STUN)) {
        if (typeof entry === 'string' && normalizeStunUrl(entry) === 'stun:' + entry && !stun.includes(entry)) {
          stun.push(entry);
        }
      }
      if (stun.length > 0) list.stun = stun;
    }
  }
  return list;
}

/** The list a verified payload holds, or null when it is not one; bad regions are dropped. */
export function parseRegionListPayload(
  value: unknown,
  main: string,
  kind: RegionListKind = 'regions',
): RegionList | null {
  const rec = objectOf(value);
  if (rec === null || rec['v'] !== 1) {
    return null;
  }
  const serial = rec['serial'];
  const issuedAt = rec['issuedAt'];
  if (typeof serial !== 'number' || !Number.isSafeInteger(serial) || serial < 0 ||
    typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    return null;
  }
  const entries = rec['regions'];
  if (!Array.isArray(entries)) {
    return null;
  }
  const kept: ListedRegion[] = [];
  const limit = Math.min(entries.length, MAX_LISTED_REGIONS);
  for (let i = 0; i < limit; i++) {
    const region = parseListedRegion(entries[i], main, kind);
    if (region === null) {
      continue;
    }
    let duplicate = false;
    for (let j = 0; j < kept.length; j++) {
      if (kept[j].id === region.id || kept[j].origin === region.origin) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      kept.push(region);
    }
  }
  return { serial, regions: kept };
}

function parseListedRegion(value: unknown, main: string, kind: RegionListKind): ListedRegion | null {
  const rec = objectOf(value);
  if (rec === null) {
    return null;
  }
  const id = rec['id'];
  const name = rec['name'];
  const state = rec['state'];
  const url = rec['url'];
  if (typeof id !== 'string' || !REGION_ID_RE.test(id) ||
    typeof name !== 'string' || !isValidName(name) ||
    (state !== 'active' && state !== 'probe') ||
    typeof url !== 'string') {
    return null;
  }
  const names: Record<string, string> = {};
  if (rec['names'] !== undefined) {
    const rawNames = objectOf(rec['names']);
    if (rawNames === null || Object.keys(rawNames).length > MAX_LOCALIZED_NAMES) {
      return null;
    }
    for (const locale of Object.keys(rawNames)) {
      const label = rawNames[locale];
      if (!LOCALE_KEY_RE.test(locale) || typeof label !== 'string' || !isValidName(label)) {
        return null;
      }
      names[locale] = label;
    }
  }
  const country = rec['country'];
  if (country !== undefined && (typeof country !== 'string' || !COUNTRY_RE.test(country))) {
    return null;
  }
  let pin: string | null = null;
  if (rec['pin'] !== undefined) {
    const given = rec['pin'];
    if (typeof given !== 'string' || !isPin(given)) {
      return null;
    }
    pin = given;
  }
  let penaltyMs = 0;
  if (rec['penaltyMs'] !== undefined) {
    const rawPenalty = rec['penaltyMs'];
    if (typeof rawPenalty !== 'number' || !Number.isSafeInteger(rawPenalty) ||
      rawPenalty < 0 || rawPenalty > MAX_REGION_RTT) {
      return null;
    }
    penaltyMs = rawPenalty;
  }
  let group: RelayGroup | undefined = undefined;
  if (rec['group'] !== undefined) {
    if (typeof rec['group'] !== 'string') {
      return null;
    }
    if (isRelayGroup(rec['group'])) {
      group = rec['group'];
    }
  }
  let bulk: boolean | undefined = undefined;
  if (rec['bulk'] !== undefined) {
    if (typeof rec['bulk'] !== 'boolean') {
      return null;
    }
    if (rec['bulk'] === true) {
      bulk = true;
    }
  }
  const operator = rec['operator'];
  if (kind === 'regions' && operator === 'sponsor') {
    return null;
  }
  if (kind === 'sponsors') {
    if (operator !== undefined && operator !== 'sponsor') {
      return null;
    }
    // A node someone shares is always at an IP address, and never the main relay.
    if (pin === null || id === 'main') {
      return null;
    }
  }
  const origin = regionOrigin(url, pin, main);
  if (origin === null) {
    return null;
  }
  const listed: ListedRegion = { id, name, names, origin, pin, state, penaltyMs };
  if (bulk === true) {
    listed.bulk = true;
  }
  if (kind === 'sponsors') {
    // Never the paid tier, whatever the sponsors' list says.
    listed.group = 'community';
    listed.operator = 'sponsor';
    if (rec['pro'] === true) {
      listed.proPool = rec['pool'] === 'premium' ? 'premium' : 'sponsor';
    }
  } else if (group !== undefined) {
    listed.group = group;
  }
  return listed;
}

/** Whether a URL's host is an IPv4 or a bracketed IPv6 literal. */
export function isIpHost(hostname: string): boolean {
  return IPV4_RE.test(hostname) || (hostname.startsWith('[') && hostname.endsWith(']'));
}

/** A region's origin, or null when it may not be used: with a pin, an https URL at an IP
 * address with its port given; without one, a relay under the main relay's parent domain. */
export function regionOrigin(url: string, pin: string | null, main: string): string | null {
  const parsed = parseHttpOrigin(url);
  if (parsed === null || parsed.origin !== url) {
    return null;
  }
  if (pin === null) {
    return trustedRelay(parsed.origin, main) ? parsed.origin : null;
  }
  if (parsed.protocol !== 'https:' || parsed.port === '' || !isIpHost(parsed.hostname)) {
    return null;
  }
  return parsed.origin;
}

/** The most matching display name of a region for a language tag, else its plain name. */
export function localizedRegionName(
  fallback: string,
  names: Record<string, string>,
  language: string
): string {
  const keys = Object.keys(names);
  if (keys.length === 0) {
    return fallback;
  }
  const lookup: Record<string, string> = {};
  for (const locale of keys) {
    lookup[locale.toLowerCase()] = names[locale];
  }
  const normalized = language.trim().replace(/_/g, '-').toLowerCase();
  const candidates: string[] = [];
  if (normalized.length > 0) {
    candidates.push(normalized);
    if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-mo' ||
      normalized.startsWith('zh-hant')) {
      candidates.push('zh-tw', 'zh-hk', 'zh-hant', 'zh-cn', 'zh-hans', 'zh');
    } else if (normalized === 'zh' || normalized.startsWith('zh-')) {
      candidates.push('zh-cn', 'zh-hans', 'zh');
    } else {
      const base = normalized.split('-')[0];
      if (base !== normalized) {
        candidates.push(base);
      }
    }
  }
  for (const candidate of candidates) {
    const matched = lookup[candidate];
    if (matched !== undefined && matched.length > 0) {
      return matched;
    }
  }
  return fallback;
}

/** User-selected relay preference across official and owner-hosted relays. */
export type RelayPreference =
  | { kind: 'auto' }
  | { kind: 'official'; id: string }
  | { kind: 'own'; origin: string };

/** The preference a stored string holds: `auto`, `official:<id>` or a bare region id.
 * Owner-hosted relay preferences keep their normalized origin. */
export function parseRelayPreference(raw: string | null | undefined): RelayPreference {
  if (raw === null || raw === undefined) {
    return { kind: 'auto' };
  }
  const text = raw.trim();
  if (text.length === 0 || text === 'auto') {
    return { kind: 'auto' };
  }
  if (text.startsWith('official:')) {
    const id = text.slice('official:'.length);
    return id.length > 0 ? { kind: 'official', id } : { kind: 'auto' };
  }
  if (text.startsWith('own:')) {
    const parsed = parseHttpOrigin(text.slice('own:'.length));
    return parsed === null ? { kind: 'auto' } : { kind: 'own', origin: parsed.origin };
  }
  return { kind: 'official', id: text };
}

/** Only a known paid region suspends a saved selection. Keep unknown and legacy IDs intact. */
export function effectiveRelayPreference(
  preference: RelayPreference,
  regions: ReadonlyArray<RegionGroupIdentity>,
): RelayPreference {
  if (!PRO_RELAY && preference.kind === 'official' && preference.id !== 'main') {
    const id = preference.id;
    if (regions.some((row: RegionGroupIdentity): boolean => row.id === id && regionGroupOf(row) === 'official')) {
      return { kind: 'auto' };
    }
  }
  return preference;
}

export function effectiveHostRelayPreference(pref: HostRelayRoutePreference | undefined): HostRelayRoutePreference {
  const route = normalizeHostRelayRoute(pref) ?? 'follow';
  return !PRO_RELAY && route === 'prefer:official' ? 'follow' : route;
}

export function relayPreferenceRaw(preference: RelayPreference): string {
  if (preference.kind === 'own') {
    return `own:${preference.origin}`;
  }
  return preference.kind === 'auto' ? 'auto' : `official:${preference.id}`;
}

/** The explicitly declared primary own endpoint, or the legacy first non-official relay. */
export function ownRelayEndpoint(relay: HostRelay, main: string): OwnRelayEndpoint | null {
  const all = hostOwnRelays(relay, main);
  return all.length > 0 ? all[0] : null;
}

/** All distinct self-hosted relay endpoints declared by a host in priority order. */
export function ownRelayEndpoints(relay: HostRelay, main: string): OwnRelayEndpoint[] {
  return hostOwnRelays(relay, main);
}

/** A region a host is signed in to, with the host's leg in milliseconds, null before it timed one. */
export interface HostLegRegion {
  region: ListedRegion;
  hostRtt: number | null;
  /** Optional load penalty override in milliseconds; defaults to `region.penaltyMs`. */
  penaltyMs?: number;
}

interface RankedLegEntry {
  region: ListedRegion;
  fullScore: number | null;
  deviceScore: number | null;
  unknownPenalty: number;
  order: number;
}

interface MeasuredFastestEntry {
  id: string;
  score: number;
  coolingDown: boolean;
  order: number;
}

interface ScoredEndpointEntry {
  origin: string;
  tier: number;
  lastFailureSeq: number;
  fullScore: number | null;
  deviceScore: number | null;
  unknownPenalty: number;
  order: number;
}

function safePenaltyMs(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/** How much slower a region counts than its round trip: an ordinary sponsor node alone does. */
function regionHandicapMs(region: ListedRegion): number {
  return region.operator === 'sponsor' && region.proPool !== 'premium' ? SPONSOR_HANDICAP_MS : 0;
}

/**
 * The host's regions in the order to try them: by composite stability score (sweet-spot
 * compressed whole-path RTT with sponsor handicap + load penalty + failure penalty), falling
 * back to device-leg composite score when the host leg is unknown, then penalty, then the
 * host's order.
 */
export function rankRegions(
  regions: HostLegRegion[],
  deviceRtt: (region: ListedRegion) => number | null,
  failures?: (region: ListedRegion) => number
): ListedRegion[] {
  const whole: RankedLegEntry[] = regions.map((leg: HostLegRegion, order: number): RankedLegEntry => {
    const device = deviceRtt(leg.region);
    const total = device !== null && leg.hostRtt !== null ? device + leg.hostRtt : null;
    const penalty = safePenaltyMs(leg.penaltyMs !== undefined ? leg.penaltyMs : leg.region.penaltyMs);
    const failPenalty = failures !== undefined ? failurePenalty(failures(leg.region)) : 0;
    const handicap = regionHandicapMs(leg.region);
    const fullScore = total !== null ? effectiveRtt(total + handicap) + penalty + failPenalty : null;
    const deviceScore = device !== null ? effectiveRtt(device + handicap) + penalty + failPenalty : null;
    return {
      region: leg.region,
      fullScore,
      deviceScore,
      unknownPenalty: penalty + failPenalty,
      order,
    };
  });
  whole.sort((a: RankedLegEntry, b: RankedLegEntry): number => {
    if (a.fullScore !== null && b.fullScore !== null && a.fullScore !== b.fullScore) {
      return a.fullScore - b.fullScore;
    }
    if (a.fullScore === null && b.fullScore !== null) {
      return 1;
    }
    if (a.fullScore !== null && b.fullScore === null) {
      return -1;
    }
    if (a.deviceScore !== null && b.deviceScore !== null && a.deviceScore !== b.deviceScore) {
      return a.deviceScore - b.deviceScore;
    }
    if (a.deviceScore === null && b.deviceScore !== null) {
      return 1;
    }
    if (a.deviceScore !== null && b.deviceScore === null) {
      return -1;
    }
    if (a.unknownPenalty !== b.unknownPenalty) {
      return a.unknownPenalty - b.unknownPenalty;
    }
    return a.order - b.order;
  });
  return whole.map((entry: RankedLegEntry): ListedRegion => entry.region);
}

/**
 * This device's best active regions by `effectiveRtt(deviceRtt) + penaltyMs` with the sponsor
 * handicap, excluding regions currently in repeated-failure cooldown unless all measured active
 * regions are cooling down.
 */
export function fastestRegions(
  list: RegionList,
  deviceRtt: (region: ListedRegion) => number | null,
  limit: number = PREFERRED_REGIONS,
  isCoolingDown?: (region: ListedRegion) => boolean,
  proRelay: boolean = PRO_RELAY
): string[] {
  const measured: MeasuredFastestEntry[] = [];
  for (let i = 0; i < list.regions.length; i++) {
    const region = list.regions[i];
    if (region.state !== 'active' || !isCloudRelayGroupAllowed(regionGroupOf(region), proRelay)) {
      continue;
    }
    const rtt = deviceRtt(region);
    if (rtt !== null) {
      const score = effectiveRtt(rtt + regionHandicapMs(region)) + safePenaltyMs(region.penaltyMs);
      const coolingDown = isCoolingDown !== undefined ? isCoolingDown(region) : false;
      measured.push({
        id: region.id,
        score,
        coolingDown,
        order: measured.length,
      });
    }
  }
  const healthy = measured.filter((entry: MeasuredFastestEntry): boolean => !entry.coolingDown);
  const pool = healthy.length > 0 ? healthy : measured;
  pool.sort((a: MeasuredFastestEntry, b: MeasuredFastestEntry): number =>
    a.score !== b.score ? a.score - b.score : a.order - b.order);
  return pool.slice(0, limit).map((entry: MeasuredFastestEntry): string => entry.id);
}

/** A `relay.regions` or `relay.sponsors` message of a host: its signed list and legs, at most 8. */
export interface RelayRegionsMessage {
  list: SignedRegionList;
  regions: ({ id: string; rtt: number | null })[];
}

/** The `relay.regions` (or `relay.sponsors`) a channel message holds, or null when it is not one.
 * Nothing is verified here: the caller verifies the list before adopting it. */
export function parseRelayRegionsMessage(
  value: unknown,
  expectedType: 'relay.regions' | 'relay.sponsors' = 'relay.regions',
): RelayRegionsMessage | null {
  const rec = objectOf(value);
  if (rec === null || rec['type'] !== expectedType || !Array.isArray(rec['regions'])) {
    return null;
  }
  const entries = rec['regions'] as unknown[];
  if (entries.length > 8) {
    return null;
  }
  const list = parseSignedRegionList(rec['list']);
  if (list === null) {
    return null;
  }
  const regions: ({ id: string; rtt: number | null })[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = objectOf(entries[i]);
    if (entry === null) {
      return null;
    }
    const id = entry['id'];
    if (typeof id !== 'string' || !REGION_ID_RE.test(id)) {
      return null;
    }
    const rawRtt = entry['rtt'];
    let rtt: number | null;
    if (rawRtt === null || rawRtt === undefined) {
      rtt = null;
    } else if (typeof rawRtt === 'number' && Number.isSafeInteger(rawRtt) && rawRtt >= 0 && rawRtt <= MAX_REGION_RTT) {
      rtt = rawRtt;
    } else {
      return null;
    }
    if (!regions.some((region) => region.id === id)) {
      regions.push({ id, rtt });
    }
  }
  return { list, regions };
}

/** The `relay.sponsors` a channel message holds, or null when it is not one. */
export function parseRelaySponsorsMessage(value: unknown): RelayRegionsMessage | null {
  return parseRelayRegionsMessage(value, 'relay.sponsors');
}

/** This device's leg to a region: null for one it cannot use now. */
export interface DeviceLeg {
  id: string;
  rtt: number | null;
}

/**
 * This device's leg to each active region of `list` it tried to time (`timed` answers undefined for
 * one it never did), null for one that did not answer or that keeps failing. As in `fastestRegions`,
 * while every region that answers is cooling down, none is held back.
 */
export function deviceLegs(
  list: RegionList,
  timed: (region: ListedRegion) => number | null | undefined,
  isCoolingDown: (region: ListedRegion) => boolean
): DeviceLeg[] {
  const active = list.regions.filter((region: ListedRegion): boolean => region.state === 'active');
  const spared = active.some((region: ListedRegion): boolean =>
    typeof timed(region) === 'number' && !isCoolingDown(region));
  const legs: DeviceLeg[] = [];
  for (const region of active) {
    const rtt = timed(region);
    if (rtt !== undefined) {
      legs.push({ id: region.id, rtt: spared && isCoolingDown(region) ? null : rtt });
    }
  }
  return legs;
}

/** A `relay.prefer` (or `relay.prefer-sponsor`): this device's fastest regions and signed list, and
 * with `legs` how far each sponsor node is from it. */
export function buildPreferMessage(
  regions: string[],
  list: SignedRegionList,
  sponsors: boolean = false,
  legs?: DeviceLeg[],
): Record<string, unknown> {
  const message: Record<string, unknown> = {
    type: sponsors ? 'relay.prefer-sponsor' : 'relay.prefer',
    regions: regions.slice(0, PREFERRED_REGIONS).filter((id) => REGION_ID_RE.test(id)),
    list: { key: list.key, payload: list.payload, signature: list.signature },
  };
  if (legs !== undefined) {
    message['rtts'] = legs;
  }
  return message;
}

export interface RelayOwnEndpoint {
  id?: string;
  name?: string;
  url: string;
  pin: string | null;
  rtt: number | null;
  connected?: boolean;
}

export interface RelayOwnMessage {
  own: RelayOwnEndpoint | null;
  owns?: RelayOwnEndpoint[];
  groups?: RelayGroup[];
  policy?: RelayPolicy;
}

function parseRelayOwnEntryValue(value: unknown, main: string): RelayOwnEndpoint | null {
  const own = objectOf(value);
  if (own === null || typeof own['url'] !== 'string') {
    return null;
  }
  const parsed = parseHttpOrigin(own['url'] as string);
  if (parsed === null || parsed.origin !== own['url'] || trustedRelay(parsed.origin, main)) {
    return null;
  }
  let pin: string | null = null;
  if (own['pin'] !== undefined && own['pin'] !== null) {
    if (typeof own['pin'] !== 'string' || parsed.protocol !== 'https:' || !isPin(own['pin'] as string)) {
      return null;
    }
    pin = own['pin'] as string;
  }
  let rtt: number | null = null;
  const rawRtt = own['rtt'];
  if (rawRtt !== undefined && rawRtt !== null) {
    if (typeof rawRtt !== 'number' || !Number.isSafeInteger(rawRtt) || rawRtt < 0 || rawRtt > MAX_REGION_RTT) {
      return null;
    }
    rtt = rawRtt;
  }
  if (own['connected'] !== undefined && typeof own['connected'] !== 'boolean') {
    return null;
  }
  const out: RelayOwnEndpoint = { url: parsed.origin, pin, rtt };
  if (isOwnRelayId(own['id'])) {
    out.id = own['id'] as string;
  }
  if (typeof own['name'] === 'string' && isValidName(own['name'] as string)) {
    out.name = (own['name'] as string).trim();
  }
  if (typeof own['connected'] === 'boolean') {
    out.connected = own['connected'] as boolean;
  }
  return out;
}

/** The `relay.own` a channel message holds, supporting single `own`, multi `owns[]`, `groups[]`, and `policy`. */
export function parseRelayOwnMessage(value: unknown, main: string = RELAY_URL): RelayOwnMessage | null {
  const rec = objectOf(value);
  if (rec === null || rec['type'] !== 'relay.own' || (!('own' in rec) && !('owns' in rec))) {
    return null;
  }
  let own: RelayOwnEndpoint | null = null;
  if ('own' in rec) {
    const entry = rec['own'];
    if (entry !== null) {
      const parsedOwn = parseRelayOwnEntryValue(entry, main);
      if (parsedOwn === null) {
        return null;
      }
      own = parsedOwn;
    }
  }
  let owns: RelayOwnEndpoint[] | undefined = undefined;
  if (rec['owns'] !== undefined) {
    if (!Array.isArray(rec['owns'])) {
      return null;
    }
    const rawOwns = rec['owns'] as unknown[];
    const list: RelayOwnEndpoint[] = [];
    const limit = Math.min(rawOwns.length, MAX_ENABLED_OWN_RELAYS);
    for (let i = 0; i < limit; i++) {
      const parsedItem = parseRelayOwnEntryValue(rawOwns[i], main);
      if (parsedItem === null) {
        return null;
      }
      if (!list.some((existing: RelayOwnEndpoint): boolean => existing.url === parsedItem.url)) {
        list.push(parsedItem);
      }
    }
    owns = list;
    if (!('own' in rec) && list.length > 0) {
      own = list[0];
    }
  }
  let groups: RelayGroup[] | undefined = undefined;
  if (rec['groups'] !== undefined) {
    groups = parseRelayGroups(rec['groups']);
    if (groups === undefined) {
      return null;
    }
  }
  let policy: RelayPolicy | undefined = undefined;
  if (rec['policy'] !== undefined) {
    policy = parseRelayPolicy(rec['policy']);
    if (policy === undefined) {
      return null;
    }
  }
  const out: RelayOwnMessage = { own };
  if (owns !== undefined) {
    out.owns = owns;
  }
  if (groups !== undefined) {
    out.groups = groups;
  }
  if (policy !== undefined) {
    out.policy = policy;
  }
  return out;
}

/** Resolved effective routing policy for one host combining host policy with per-host override. */
export interface EffectiveRelayPolicy {
  mode: RelayRoutingMode;
  order: string[];
  hasHostPolicy: boolean;
}

/**
 * Resolves the effective routing mode and priority slot order for a host by combining
 * the host's advertised policy with any per-host `routePreference` override.
 */
export function resolveEffectiveRelayPolicy(
  relay: HostRelay | undefined,
  routePreference?: HostRelayRoutePreference,
  livePolicy?: RelayPolicy,
  liveOwns?: ReadonlyArray<OwnRelayEndpoint>,
  main: string = RELAY_URL,
): EffectiveRelayPolicy {
  const hostPolicy = livePolicy ?? relay?.policy;
  const owns: OwnRelayEndpoint[] = [];
  if (liveOwns !== undefined && liveOwns.length > 0) {
    for (let i = 0; i < liveOwns.length; i++) {
      if (!trustedRelay(liveOwns[i].url, main) && !owns.some((e: OwnRelayEndpoint): boolean => e.url === liveOwns[i].url)) {
        owns.push(liveOwns[i]);
      }
    }
  } else if (relay !== undefined) {
    const hostOwns = hostOwnRelays(relay, main);
    for (let i = 0; i < hostOwns.length; i++) {
      owns.push(hostOwns[i]);
    }
  }

  const defaultOrder = (): string[] => {
    const slots: string[] = [];
    if (hostPolicy !== undefined) {
      for (let i = 0; i < hostPolicy.order.length; i++) {
        const slot = hostPolicy.order[i];
        if (!slots.includes(slot)) {
          slots.push(slot);
        }
      }
    }
    for (let i = 0; i < owns.length; i++) {
      const slot = `own:${owns[i].url}`;
      if (!slots.includes(slot)) {
        slots.push(slot);
      }
    }
    if (!slots.includes('official')) {
      slots.push('official');
    }
    if (!slots.includes('community')) {
      slots.push('community');
    }
    return slots;
  };

  const route = effectiveHostRelayPreference(routePreference);
  if (route === 'auto') {
    return { mode: 'auto', order: defaultOrder(), hasHostPolicy: hostPolicy !== undefined };
  }
  if (route === 'prefer:official') {
    const rest = defaultOrder().filter((slot: string): boolean => slot !== 'official');
    return { mode: 'priority', order: ['official'].concat(rest), hasHostPolicy: true };
  }
  if (route === 'prefer:community') {
    const rest = defaultOrder().filter((slot: string): boolean => slot !== 'community');
    return { mode: 'priority', order: ['community'].concat(rest), hasHostPolicy: true };
  }
  if (route.startsWith('prefer:own:')) {
    const targetSlot = `own:${route.slice('prefer:own:'.length)}`;
    const rest = defaultOrder().filter((slot: string): boolean => slot !== targetSlot);
    return { mode: 'priority', order: [targetSlot].concat(rest), hasHostPolicy: true };
  }
  if (route === 'own') {
    const ownSlots = owns.map((ep: OwnRelayEndpoint): string => `own:${ep.url}`);
    const rest = defaultOrder().filter((slot: string): boolean => !slot.startsWith('own:'));
    return { mode: 'priority', order: ownSlots.concat(rest), hasHostPolicy: true };
  }
  if (route === 'official') {
    const base = defaultOrder();
    const cloudSlots = base.filter((slot: string): boolean => slot === 'official' || slot === 'community');
    const rest = base.filter((slot: string): boolean => slot !== 'official' && slot !== 'community');
    return { mode: 'priority', order: cloudSlots.concat(rest), hasHostPolicy: true };
  }
  // `'follow'` (default): honor host policy when declared; legacy hosts without policy default to `'auto'`.
  if (hostPolicy !== undefined) {
    return { mode: hostPolicy.mode, order: defaultOrder(), hasHostPolicy: true };
  }
  return { mode: 'auto', order: defaultOrder(), hasHostPolicy: false };
}

/** 0-based priority tier index of an origin within `order`, or `order.length` when unlisted. */
export function relaySlotTierIndex(
  origin: string,
  isOwn: boolean,
  cloudGroup: RelayGroup | 'main',
  order: ReadonlyArray<string>,
): number {
  if (isOwn) {
    const idx = order.indexOf(`own:${origin}`);
    return idx >= 0 ? idx : order.length;
  }
  if (cloudGroup === 'official') {
    const idx = order.indexOf('official');
    return idx >= 0 ? idx : order.length;
  }
  const idx = order.indexOf('community');
  return idx >= 0 ? idx : order.length;
}

// A desktop node uses a separate authenticated socket, never an ordinary cloud endpoint.
export function isRemoteDesktopRelayAllowed(isOwn: boolean, _cloudGroup: RelayGroup | 'main'): boolean {
  return isOwn;
}

export interface RemoteDesktopCandidateLike {
  origin: string;
  sendsToken: boolean;
  own?: boolean;
}

/** Only explicitly self-hosted routes may carry desktop frames on the ordinary path. */
export function filterRemoteDesktopRelays<T extends RemoteDesktopCandidateLike>(
  endpoints: ReadonlyArray<T>,
  _cloudGroupOf: (origin: string) => RelayGroup | 'main',
): T[] {
  return endpoints.filter(ep => ep.own === true && ep.sendsToken === false);
}

export interface RankedEndpointsInput {
  /** The host's regions with the host's leg, in the host's order; null before the host said. */
  hostRegions: HostLegRegion[] | null;
  /** This device's round trip to a region by its origin, in milliseconds. */
  deviceRtt: (origin: string) => number | null;
  /** The relay origins of the host's welcome, ordered as it gave them. */
  hostUrls: string[];
  /** The official main relay origin. */
  main: string;
  /** Whether the device holds a relay token: without one, only the main relay takes a token. */
  hasRelayToken: boolean;
  /** Whether the main relay takes relay tokens at all; null before it was read (taken as yes). */
  relayTokensFeature: boolean | null;
  /** Origins currently draining: tried last. */
  isDrained: (origin: string) => boolean;
  /** Origins currently in 90s drop cooldown or 15m repeated-failure cooldown: tried after healthy. */
  isCoolingDown?: (origin: string) => boolean;
  /** Monotonic sequence number of the latest failure per origin for rotating cooling-down regions. */
  lastFailureSequence?: (origin: string) => number;
  /** Recent failure count within FAILURE_WINDOW_MS for an origin, used in composite scoring. */
  recentFailures?: (origin: string) => number;
  /** Server-reported load penalty in ms for an official origin (0 for own/unknown). */
  regionPenalty?: (origin: string) => number;
  /** Whether official relays may be dialed at all. */
  includeOfficial: boolean;
  preference: RelayPreference;
  /** Resolves a region id (`main` included) to its official origin, when the device knows it. */
  officialOrigin: (id: string) => string | null;
  /** The paired host's primary own endpoint and this device's timing, independent of official relay use. */
  own?: OwnRelayEndpoint | null;
  /** Multiple enabled self-hosted relays on the host (0..5) in priority order. */
  owns?: OwnRelayEndpoint[];
  ownDeviceRtt?: number | null;
  ownHostRtt?: number | null;
  /** Optional per-origin device/host RTT lookup when multiple own relays are configured. */
  ownDeviceRttOf?: (origin: string) => number | null;
  ownHostRttOf?: (origin: string) => number | null;
  /** Optional host-advertised active cloud groups (`'official'`, `'community'`). */
  hostGroups?: RelayGroup[];
  /** Optional host-advertised routing policy (`mode` and priority slot order). */
  hostPolicy?: RelayPolicy;
  /** Resolves the cloud relay tier (`'official' | 'community' | 'main'`) for an official origin. */
  regionGroup?: (origin: string) => RelayGroup | 'main';
  /** Resolves the signed Pro pool (`'premium' | 'sponsor'`) for a cloud origin, if known. */
  proPool?: (origin: string) => ProSponsorPool | undefined;
  /** Whether a cloud origin is operated by a sponsor. */
  isSponsor?: (origin: string) => boolean;
  /** The relay origin the host last connected through; prioritized when RTTs are unknown. */
  lastRelay?: string;
  /** Verified active region matching `lastRelay` from the current signed list, used on cold start
   * before `relay.regions` arrives so bare-IP pinned regions stripped from welcome URLs work too. */
  lastRelayRegion?: ListedRegion | null;
  /** Additional verified active regions from the current signed list (e.g. manual preference or
   * fastest measured regions) tried on cold start before `relay.regions` arrives. */
  coldStartRegions?: ListedRegion[];
  /** An origin to exclude from results (e.g. the relay currently connected during path comparison). */
  excluding?: string;
  /** Per-host route override (`follow` | `auto` | `prefer:*` | legacy `own` | `official`). */
  routePreference?: HostRelayRoutePreference;
  /** Whether legacy paid `'official'` cloud relay nodes are permitted; defaults to `PRO_RELAY`. */
  proRelay?: boolean;
}

/** What this device and the host each take to reach a relay in milliseconds, null while unknown. */
interface RelayLegs {
  device: number | null;
  host: number | null;
}

function relayLegs(input: RankedEndpointsInput, origin: string, isOwn: boolean): RelayLegs {
  if (isOwn) {
    const isOnly = input.own?.url === origin;
    return {
      device: input.ownDeviceRttOf !== undefined
        ? input.ownDeviceRttOf(origin) : (isOnly ? (input.ownDeviceRtt ?? null) : null),
      host: input.ownHostRttOf !== undefined
        ? input.ownHostRttOf(origin) : (isOnly ? (input.ownHostRtt ?? null) : null),
    };
  }
  let host: number | null = null;
  if (input.hostRegions !== null) {
    for (const leg of input.hostRegions) {
      if (leg.region.origin === origin) {
        host = leg.hostRtt;
        break;
      }
    }
  }
  return { device: input.deviceRtt(origin), host };
}

/**
 * What a round trip through a relay to the host takes in milliseconds; null before both legs are
 * known, and for a relay being drained.
 */
export function relayRoundTrip(input: RankedEndpointsInput, origin: string, isOwn: boolean): number | null {
  if (input.isDrained(origin)) {
    return null;
  }
  const legs = relayLegs(input, origin, isOwn);
  return legs.device !== null && legs.host !== null ? legs.device + legs.host : null;
}

/**
 * The official relay endpoints to try for a host in priority order: the host's regions
 * ranked by the whole path, the host's own urls as fallbacks, draining regions last,
 * the user's selection first. Certificate-pinned regions are dialed with SPKI pinning.
 */
export function rankedEndpoints(input: RankedEndpointsInput): string[] {
  const allowed = (origins: string[]): string[] => {
    if (input.hasRelayToken) {
      return origins;
    }
    if (input.relayTokensFeature !== null && !input.relayTokensFeature) {
      return origins;
    }
    return origins.filter((origin) => origin === input.main);
  };
  const cloudGroupOf = (origin: string): RelayGroup | 'main' => {
    if (origin === input.main) {
      return 'main';
    }
    if (input.regionGroup !== undefined) {
      return input.regionGroup(origin);
    }
    if (input.hostRegions !== null) {
      for (let i = 0; i < input.hostRegions.length; i++) {
        if (input.hostRegions[i].region.origin === origin) {
          return regionGroupOf(input.hostRegions[i].region);
        }
      }
    }
    if (input.lastRelayRegion !== undefined && input.lastRelayRegion !== null && input.lastRelayRegion.origin === origin) {
      return regionGroupOf(input.lastRelayRegion);
    }
    if (input.coldStartRegions !== undefined) {
      for (let i = 0; i < input.coldStartRegions.length; i++) {
        if (input.coldStartRegions[i].origin === origin) {
          return regionGroupOf(input.coldStartRegions[i]);
        }
      }
    }
    return 'community';
  };
  const allowProRelay = input.proRelay ?? PRO_RELAY;
  const groupPermitted = (origin: string): boolean => {
    const group = cloudGroupOf(origin);
    if (!isCloudRelayGroupAllowed(group, allowProRelay)) {
      return false;
    }
    if (input.hostGroups === undefined) {
      return true;
    }
    if (input.hostGroups.length === 0) {
      return false;
    }
    if (group === 'official') {
      return input.hostGroups.includes('official');
    }
    return input.hostGroups.includes('community');
  };
  const hasPermittedHostGroup = input.hostGroups === undefined ||
    input.hostGroups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group, allowProRelay));
  const effectiveIncludeOfficial = input.includeOfficial && hasPermittedHostGroup;
  const official: string[] = [];
  const unmeasuredColdStart: string[] = [];
  if (effectiveIncludeOfficial && input.hostRegions !== null && input.hasRelayToken) {
    const recentFailures = input.recentFailures;
    const ranked = rankRegions(
      input.hostRegions.filter((leg: HostLegRegion): boolean => leg.region.state === 'active' && groupPermitted(leg.region.origin)),
      (region: ListedRegion): number | null => input.deviceRtt(region.origin),
      recentFailures !== undefined
        ? (region: ListedRegion): number => recentFailures(region.origin)
        : undefined
    );
    for (const region of ranked) {
      if (region.origin !== input.excluding && !official.includes(region.origin)) {
        official.push(region.origin);
      }
    }
  } else if (effectiveIncludeOfficial && input.hostRegions === null && input.hasRelayToken) {
    if (
      input.lastRelayRegion !== undefined &&
      input.lastRelayRegion !== null &&
      input.lastRelayRegion.state === 'active' &&
      groupPermitted(input.lastRelayRegion.origin) &&
      input.lastRelayRegion.origin !== input.excluding
    ) {
      official.push(input.lastRelayRegion.origin);
    }
    if (input.coldStartRegions !== undefined) {
      for (let i = 0; i < input.coldStartRegions.length; i++) {
        const region = input.coldStartRegions[i];
        if (region.state !== 'active' || !groupPermitted(region.origin) || region.origin === input.excluding) {
          continue;
        }
        if (input.deviceRtt(region.origin) !== null) {
          if (!official.includes(region.origin)) {
            official.push(region.origin);
          }
        } else if (!unmeasuredColdStart.includes(region.origin)) {
          unmeasuredColdStart.push(region.origin);
        }
      }
    }
  }
  const named: string[] = [];
  for (const url of input.hostUrls) {
    if (trustedRelay(url, input.main) && groupPermitted(url) && !named.includes(url)) {
      named.push(url);
    }
  }
  if (
    !named.includes(input.main) &&
    trustedRelay(input.main, input.main) &&
    (input.hostGroups === undefined || input.hostGroups.includes('community'))
  ) {
    named.push(input.main);
  }
  if (input.lastRelay !== undefined) {
    const lastIndex = named.indexOf(input.lastRelay);
    if (lastIndex > 0) {
      named.splice(lastIndex, 1);
      named.unshift(input.lastRelay);
    }
  }
  for (const origin of effectiveIncludeOfficial ? allowed(named) : []) {
    if (origin !== input.excluding && !official.includes(origin)) {
      official.push(origin);
    }
  }
  for (let i = 0; i < unmeasuredColdStart.length; i++) {
    const origin = unmeasuredColdStart[i];
    if (!official.includes(origin)) {
      official.push(origin);
    }
  }
  const allOwns: OwnRelayEndpoint[] = [];
  if (input.owns !== undefined) {
    for (let i = 0; i < input.owns.length; i++) {
      const ep = input.owns[i];
      if (!trustedRelay(ep.url, input.main) && !allOwns.some((e: OwnRelayEndpoint): boolean => e.url === ep.url)) {
        allOwns.push(ep);
      }
    }
  }
  if (input.own !== undefined && input.own !== null) {
    if (!trustedRelay(input.own.url, input.main) && !allOwns.some((e: OwnRelayEndpoint): boolean => e.url === input.own!.url)) {
      allOwns.push(input.own);
    }
  }
  const ownSet: Set<string> = new Set();
  for (let i = 0; i < allOwns.length; i++) {
    const url = allOwns[i].url;
    ownSet.add(url);
    if (url !== input.excluding && !official.includes(url)) {
      official.push(url);
    }
  }
  if (official.length === 0) {
    return official;
  }
  const tierOf = (origin: string): number => {
    if (input.isDrained(origin)) {
      return 2;
    }
    if (input.isCoolingDown !== undefined && input.isCoolingDown(origin)) {
      return 1;
    }
    return 0;
  };
  const penaltyOf = (origin: string, isOwn: boolean): number => {
    if (isOwn) {
      return 0;
    }
    if (input.regionPenalty !== undefined) {
      return safePenaltyMs(input.regionPenalty(origin));
    }
    if (input.hostRegions !== null) {
      for (let i = 0; i < input.hostRegions.length; i++) {
        const leg = input.hostRegions[i];
        if (leg.region.origin === origin) {
          return safePenaltyMs(leg.penaltyMs !== undefined ? leg.penaltyMs : leg.region.penaltyMs);
        }
      }
    }
    if (input.lastRelayRegion !== undefined && input.lastRelayRegion !== null &&
      input.lastRelayRegion.origin === origin) {
      return safePenaltyMs(input.lastRelayRegion.penaltyMs);
    }
    if (input.coldStartRegions !== undefined) {
      for (let i = 0; i < input.coldStartRegions.length; i++) {
        if (input.coldStartRegions[i].origin === origin) {
          return safePenaltyMs(input.coldStartRegions[i].penaltyMs);
        }
      }
    }
    return 0;
  };
  const proPoolOf = (origin: string, isOwn: boolean): ProSponsorPool | undefined => {
    if (isOwn) {
      return undefined;
    }
    if (input.proPool !== undefined) {
      return input.proPool(origin);
    }
    if (input.hostRegions !== null) {
      for (let i = 0; i < input.hostRegions.length; i++) {
        if (input.hostRegions[i].region.origin === origin) {
          return input.hostRegions[i].region.proPool;
        }
      }
    }
    if (input.lastRelayRegion !== undefined && input.lastRelayRegion !== null &&
      input.lastRelayRegion.origin === origin) {
      return input.lastRelayRegion.proPool;
    }
    if (input.coldStartRegions !== undefined) {
      for (let i = 0; i < input.coldStartRegions.length; i++) {
        if (input.coldStartRegions[i].origin === origin) {
          return input.coldStartRegions[i].proPool;
        }
      }
    }
    return undefined;
  };
  const isSponsorOf = (origin: string, isOwn: boolean): boolean => {
    if (isOwn) {
      return false;
    }
    if (input.isSponsor !== undefined) {
      return input.isSponsor(origin);
    }
    if (input.hostRegions !== null) {
      for (let i = 0; i < input.hostRegions.length; i++) {
        if (input.hostRegions[i].region.origin === origin) {
          return input.hostRegions[i].region.operator === 'sponsor';
        }
      }
    }
    if (input.lastRelayRegion !== undefined && input.lastRelayRegion !== null &&
      input.lastRelayRegion.origin === origin) {
      return input.lastRelayRegion.operator === 'sponsor';
    }
    if (input.coldStartRegions !== undefined) {
      for (let i = 0; i < input.coldStartRegions.length; i++) {
        if (input.coldStartRegions[i].origin === origin) {
          return input.coldStartRegions[i].operator === 'sponsor';
        }
      }
    }
    return false;
  };
  const scored: ScoredEndpointEntry[] = official.map((origin: string, order: number): ScoredEndpointEntry => {
    const isOwn = ownSet.has(origin);
    const legs = relayLegs(input, origin, isOwn);
    const device = legs.device;
    const full = device !== null && legs.host !== null ? device + legs.host : null;
    const penalty = penaltyOf(origin, isOwn);
    const failPenalty = input.recentFailures !== undefined ? failurePenalty(input.recentFailures(origin)) : 0;
    const handicap = isSponsorOf(origin, isOwn) && proPoolOf(origin, isOwn) !== 'premium' ? SPONSOR_HANDICAP_MS : 0;
    const fullScore = full !== null ? effectiveRtt(full + handicap) + penalty + failPenalty : null;
    const deviceScore = device !== null ? effectiveRtt(device + handicap) + penalty + failPenalty : null;
    return {
      origin,
      tier: tierOf(origin),
      lastFailureSeq: input.lastFailureSequence !== undefined ? input.lastFailureSequence(origin) : 0,
      fullScore,
      deviceScore,
      unknownPenalty: penalty + failPenalty,
      order,
    };
  });
  const effectivePolicy = resolveEffectiveRelayPolicy(
    undefined,
    input.routePreference,
    input.hostPolicy,
    allOwns,
    input.main,
  );
  const routePref = effectiveHostRelayPreference(input.routePreference);
  const compareScore = (a: ScoredEndpointEntry, b: ScoredEndpointEntry): number => {
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    // Rotate least-recently-failed first when both candidates are cooling down so regions with
    // an unknown host leg are not starved behind failing ones.
    if (a.tier === 1 && a.lastFailureSeq !== b.lastFailureSeq) {
      return a.lastFailureSeq - b.lastFailureSeq;
    }
    if (a.fullScore !== null && b.fullScore !== null && a.fullScore !== b.fullScore) {
      return a.fullScore - b.fullScore;
    }
    if (a.fullScore === null && b.fullScore !== null) {
      return 1;
    }
    if (a.fullScore !== null && b.fullScore === null) {
      return -1;
    }
    if (a.deviceScore !== null && b.deviceScore !== null && a.deviceScore !== b.deviceScore) {
      return a.deviceScore - b.deviceScore;
    }
    if (a.deviceScore === null && b.deviceScore !== null) {
      return 1;
    }
    if (a.deviceScore !== null && b.deviceScore === null) {
      return -1;
    }
    if (a.unknownPenalty !== b.unknownPenalty) {
      return a.unknownPenalty - b.unknownPenalty;
    }
    return a.order - b.order;
  };
  if (effectivePolicy.mode === 'priority') {
    const preferredOfficialOrigin = input.preference.kind === 'official'
      ? input.officialOrigin(input.preference.id)
      : null;
    scored.sort((a: ScoredEndpointEntry, b: ScoredEndpointEntry): number => {
      if (a.tier !== b.tier) {
        return a.tier - b.tier;
      }
      const aOwn = ownSet.has(a.origin);
      const bOwn = ownSet.has(b.origin);
      const aSlot = relaySlotTierIndex(a.origin, aOwn, aOwn ? 'community' : cloudGroupOf(a.origin), effectivePolicy.order);
      const bSlot = relaySlotTierIndex(b.origin, bOwn, bOwn ? 'community' : cloudGroupOf(b.origin), effectivePolicy.order);
      if (aSlot !== bSlot) {
        return aSlot - bSlot;
      }
      if (preferredOfficialOrigin !== null && !aOwn && !bOwn) {
        if (a.origin === preferredOfficialOrigin && b.origin !== preferredOfficialOrigin) {
          return -1;
        }
        if (b.origin === preferredOfficialOrigin && a.origin !== preferredOfficialOrigin) {
          return 1;
        }
      }
      return compareScore(a, b);
    });
    return scored.map((entry: ScoredEndpointEntry): string => entry.origin);
  }
  scored.sort(compareScore);
  const ordered = scored.map((entry: ScoredEndpointEntry): string => entry.origin);
  if (input.preference.kind === 'auto') {
    return ordered;
  }
  if (input.preference.kind === 'own') {
    if (routePref === 'official') {
      return ordered;
    }
    const index = ordered.indexOf(input.preference.origin);
    if (index >= 0 && ownSet.has(input.preference.origin) && tierOf(input.preference.origin) === 0) {
      ordered.unshift(ordered.splice(index, 1)[0]);
    }
    return ordered;
  }
  const targetId = input.preference.id;
  const targetOrigin = input.officialOrigin(targetId);
  const index = ordered.findIndex((origin: string): boolean =>
    !ownSet.has(origin) && targetOrigin !== null && origin === targetOrigin && tierOf(origin) === 0);
  if (index >= 0) {
    const chosen = ordered.splice(index, 1)[0];
    ordered.unshift(chosen);
    return ordered;
  }
  const mainHostname = parseHttpOrigin(input.main)?.hostname;
  const regionIndex = ordered.findIndex((origin: string): boolean => {
    if (ownSet.has(origin) || tierOf(origin) !== 0) {
      return false;
    }
    if (targetId === 'main' && origin === input.main) {
      return true;
    }
    if (input.hostRegions !== null) {
      for (const leg of input.hostRegions) {
        if (leg.region.origin === origin && leg.region.id === targetId) {
          return true;
        }
      }
    }
    const parsed = parseHttpOrigin(origin);
    return parsed !== null && trustedRelay(origin, input.main) && !isIpHost(parsed.hostname) &&
      parsed.hostname !== mainHostname && parsed.hostname.split('.')[0] === targetId;
  });
  if (regionIndex >= 0) {
    const chosen = ordered.splice(regionIndex, 1)[0];
    ordered.unshift(chosen);
  }
  return ordered;
}

/** This device's round trip to one region in milliseconds, or null when it failed. */
export type RegionPing = (origin: string) => Promise<number | null>;

/** This device's round trips to the regions of a list, measured with bounded concurrency. */
export async function measureRoundTrips(
  origins: string[],
  ping: RegionPing,
  concurrency: number = MEASURE_CONCURRENCY
): Promise<Map<string, number | null>> {
  const times = new Map<string, number | null>();
  const queue = Array.from(new Set(origins));
  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const origin = queue.shift();
      if (origin === undefined) {
        return;
      }
      let rtt: number | null = null;
      try {
        rtt = await ping(origin);
      } catch {
        rtt = null;
      }
      times.set(origin, rtt);
    }
  };
  const workers: Promise<void>[] = [];
  const count = Math.max(1, Math.min(concurrency, origins.length));
  for (let i = 0; i < count; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return times;
}

/** Maximum number of peer-forwarded signed region lists retained in cache. */
export const MAX_FORWARDED_SIGNED_LISTS = 8;

/** The persisted copy of the list, `relay-regions.json`, for a cold start. */
export interface RegionListCache {
  version: 1;
  signed: SignedRegionList | null;
  etag: string | null;
  serial: number;
  forwardedSigned?: SignedRegionList[];
  /** The newest serial seen of a sponsors' list; absent while none was, or in an older cache. */
  sponsorSerial?: number;
}

/** The cache text a persisted list parses to, or null when it is not one. */
export function parseRegionCache(text: string): RegionListCache | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const rec = objectOf(value);
  if (rec === null || rec['version'] !== 1) {
    return null;
  }
  const signed = rec['signed'] === null || rec['signed'] === undefined ? null : parseSignedRegionList(rec['signed']);
  const etag = rec['etag'];
  const serial = rec['serial'];
  if (typeof serial !== 'number' || !Number.isSafeInteger(serial) || serial < -1 ||
    (etag !== null && etag !== undefined && typeof etag !== 'string') ||
    (rec['signed'] !== null && rec['signed'] !== undefined && signed === null)) {
    return null;
  }
  const rawForwarded = rec['forwardedSigned'];
  let forwardedSigned: SignedRegionList[] | undefined = undefined;
  if (rawForwarded !== undefined && rawForwarded !== null) {
    if (!Array.isArray(rawForwarded)) {
      return null;
    }
    const kept: SignedRegionList[] = [];
    for (let i = 0; i < rawForwarded.length && kept.length < MAX_FORWARDED_SIGNED_LISTS; i++) {
      const parsedItem = parseSignedRegionList(rawForwarded[i]);
      if (parsedItem === null) {
        continue;
      }
      const duplicate = kept.some((existing: SignedRegionList): boolean =>
        existing.key === parsedItem.key &&
        existing.payload === parsedItem.payload &&
        existing.signature === parsedItem.signature
      );
      if (!duplicate) {
        kept.push(parsedItem);
      }
    }
    if (kept.length > 0) {
      forwardedSigned = kept;
    }
  }
  const out: RegionListCache = { version: 1, signed, etag: typeof etag === 'string' ? etag : null, serial };
  if (forwardedSigned !== undefined) {
    out.forwardedSigned = forwardedSigned;
  }
  const sponsorSerial = rec['sponsorSerial'];
  if (typeof sponsorSerial === 'number' && Number.isSafeInteger(sponsorSerial) && sponsorSerial >= 0) {
    out.sponsorSerial = sponsorSerial;
  }
  return out;
}

export function serializeRegionCache(cache: RegionListCache): string {
  const payload: RegionListCache = {
    version: 1,
    signed: cache.signed === null ? null : {
      key: cache.signed.key, payload: cache.signed.payload, signature: cache.signed.signature,
    },
    etag: cache.etag,
    serial: cache.serial,
  };
  if (cache.forwardedSigned !== undefined && cache.forwardedSigned.length > 0) {
    const encoded: SignedRegionList[] = [];
    const start = Math.max(0, cache.forwardedSigned.length - MAX_FORWARDED_SIGNED_LISTS);
    for (let i = start; i < cache.forwardedSigned.length; i++) {
      const item = cache.forwardedSigned[i];
      encoded.push({ key: item.key, payload: item.payload, signature: item.signature });
    }
    payload.forwardedSigned = encoded;
  }
  if (cache.sponsorSerial !== undefined) {
    payload.sponsorSerial = cache.sponsorSerial;
  }
  return JSON.stringify(payload);
}
