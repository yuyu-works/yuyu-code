import { decodeBase64Url, encodeBase64Url, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import type { RdCredential } from './AccountClient';
import type { ParsedOrigin } from './Relay';
import { parseHttpOrigin, verifyRelaySignature } from './Relay';
import { parseRegionListPayload, parseSignedRegionList, REGION_SIGNING_KEYS, SPONSOR_LIST_CONTEXT } from './RelayRegions';
import type { SignedRegionList } from './RelayRegions';

export interface RdNode {
  id: string;
  name: string;
  names: Record<string, string>;
  origin: string;
  ordinary: string;
  pin: string;
  generation: number;
  maxStreams: number;
  load: number;
  penaltyMs: number;
}

// A deliberate switch follows this one authorization without exposing a credential to the UI.
export interface RdSwitch {
  node: RdNode;
  authorization: object;
}

export interface RdGrant extends RdCredential {
  node: RdNode;
  account: string;
  family: string;
  authorization: object;
}

interface SponsorView {
  serial: number;
  nodes: RdNode[];
  origins: string[];
}

interface RdMarker {
  v: number;
  generation: number;
  port: number;
  maxStreams: number;
  load?: number;
  webOrigin?: string;
}

interface SponsorEntry {
  id: string;
  url: string;
  group?: string;
  operator: string;
  rd?: RdMarker;
}

interface SponsorPayload {
  regions: SponsorEntry[];
}

const ALIAS = /^[0-9a-f]{32}$/;

function positive(value: number, max = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

function canonical(text: string): Uint8Array | null {
  if (typeof text !== 'string') return null;
  const bytes = decodeBase64Url(text);
  return bytes && encodeBase64Url(bytes) === text ? bytes : null;
}

// HarmonyOS has no DOM URL parser. Count equivalent IPv6 spellings as one destination.
function ipKey(hostname: string): string | null {
  if (!hostname.startsWith('[')) {
    const parts = hostname.split('.');
    if (parts.length !== 4 || !parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null;
    return hostname;
  }
  if (hostname.startsWith('[::ffff:') && hostname.includes('.')) return ipKey(hostname.slice(8, -1));
  const sides = hostname.slice(1, -1).split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const gap = 8 - left.length - right.length;
  if (sides.length === 1 ? gap !== 0 : gap < 1) return null;
  const words = left.concat(new Array<string>(gap).fill('0'), right);
  if (!words.every(word => /^[0-9a-f]{1,4}$/.test(word))) return null;
  const chunks = words.map(word => parseInt(word, 16));
  if (chunks.slice(0, 6).join(':') === '0:0:0:0:0:65535') {
    return [chunks[6] >>> 8, chunks[6] & 255, chunks[7] >>> 8, chunks[7] & 255].join('.');
  }
  return '[' + chunks.map(chunk => chunk.toString(16)).join(':') + ']';
}

function address(url: string): ParsedOrigin | null {
  const parsed = parseHttpOrigin(url);
  if (!parsed || parsed.protocol !== 'https:' || parsed.origin !== url ||
      !parsed.port || String(Number(parsed.port)) !== parsed.port) return null;
  return ipKey(parsed.hostname) ? parsed : null;
}

// Only for comparing endpoints. Dial the address and pin from the signed view.
export function rdOriginKey(origin: string): string {
  const parsed = parseHttpOrigin(origin);
  if (!parsed || parsed.protocol !== 'https:') return origin;
  const host = ipKey(parsed.hostname) ?? parsed.hostname;
  return 'https://' + host + (parsed.port ? ':' + Number(parsed.port) : '');
}

function dedicatedPort(port: number): boolean {
  return positive(port, 65535) && port >= 1024;
}

// Reserve every endpoint before dropping malformed, duplicate or excess ordinary entries.
function candidates(payload: SponsorPayload, main: string): SponsorView | null {
  const list = parseRegionListPayload(payload, main, 'sponsors');
  if (!list) return null;
  const entries = new Map<string, SponsorEntry>();
  const seen = new Set<string>();
  const conflicts = new Set<string>();
  const origins = new Set<string>();
  function reserve(key: string): void {
    if (seen.has(key)) conflicts.add(key);
    seen.add(key);
  }
  function register(origin: string): void {
    reserve(rdOriginKey(origin));
    origins.add(origin);
  }
  reserve(rdOriginKey(main));
  for (const raw of payload.regions) {
    if (!raw) continue;
    if (typeof raw.id === 'string') {
      reserve('id:' + raw.id);
      entries.set(raw.id, raw);
    }
    if (typeof raw.url !== 'string') continue;
    const parsed = parseHttpOrigin(raw.url);
    if (!parsed || parsed.protocol !== 'https:') continue;
    register(parsed.origin);
    if (raw.rd && dedicatedPort(raw.rd.port)) register('https://' + parsed.hostname + ':' + raw.rd.port);
  }
  const nodes: RdNode[] = [];
  for (const region of list.regions) {
    const raw = entries.get(region.id);
    const rd = raw?.rd;
    if (!raw || !rd || region.id === 'main' || conflicts.has('id:' + region.id) ||
        raw.group !== 'community' || raw.operator !== 'sponsor' || region.state !== 'active' ||
        !region.pin || canonical(region.pin)?.length !== 32 || raw.url !== region.origin) continue;
    if (rd.v !== 1 || rd.webOrigin !== undefined || !dedicatedPort(rd.port) ||
        !positive(rd.generation) || !positive(rd.maxStreams, 0x7fffffff) ||
        (rd.load !== undefined && (!Number.isInteger(rd.load) || rd.load < 0 || rd.load > 100))) continue;
    const relay = address(region.origin);
    if (!relay) continue;
    const origin = 'https://' + relay.hostname + ':' + rd.port;
    if (conflicts.has(rdOriginKey(region.origin)) || conflicts.has(rdOriginKey(origin))) continue;
    const node: RdNode = {
      id: region.id, name: region.name, names: region.names, ordinary: region.origin, pin: region.pin, origin,
      generation: rd.generation, maxStreams: rd.maxStreams, load: rd.load ?? 0, penaltyMs: region.penaltyMs,
    };
    nodes.push(node);
  }
  return { serial: list.serial, nodes, origins: Array.from(origins) };
}

export async function verifyRdSponsors(
  signed: SignedRegionList, main: string, keys: Record<string, string> = REGION_SIGNING_KEYS,
): Promise<SponsorView | null> {
  const list = parseSignedRegionList(signed);
  if (!list || list.signature.length !== 86) return null;
  const key = new Map(Object.entries(keys)).get(list.key);
  if (!key) return null;
  const publicKey = canonical(key);
  const signature = canonical(list.signature);
  const payload = canonical(list.payload);
  if (publicKey?.length !== 32 || signature?.length !== 64 || !payload) return null;
  try {
    if (!await verifyRelaySignature(publicKey, signature, utf8Encode(SPONSOR_LIST_CONTEXT + list.payload))) return null;
    return candidates(JSON.parse(utf8Decode(payload)) as SponsorPayload, main);
  } catch {
    return null;
  }
}

export function rankRdNodes(nodes: RdNode[], rtt: (origin: string) => number | null): RdNode[] {
  return nodes.slice().sort((a, b) => {
    const left = rtt(a.ordinary);
    const right = rtt(b.ordinary);
    if ((left === null) !== (right === null)) return left === null ? 1 : -1;
    const cost = (left ?? 0) + a.penaltyMs + 2 * a.load - ((right ?? 0) + b.penaltyMs + 2 * b.load);
    return cost || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

interface Claims {
  a: string;
  f: string;
  e: number;
  i: number;
  k: string;
  n: string;
  rd: number;
}

// The listener verifies the signature and revocation state. Check scope before sending anything.
function claims(credential: RdCredential, kind: string, now: number): Claims | null {
  if (!credential || typeof credential.token !== 'string' || credential.token.length > 4096 ||
      !positive(credential.expiresAtMs) || credential.expiresAtMs <= now) return null;
  const parts = credential.token.split('.');
  if (parts.length !== 3 || parts[0] !== kind || canonical(parts[2])?.length !== 64) return null;
  const bytes = canonical(parts[1]);
  if (!bytes) return null;
  try {
    const body = JSON.parse(utf8Decode(bytes)) as Claims;
    return body && body.e === credential.expiresAtMs && typeof body.a === 'string' &&
      typeof body.f === 'string' ? body : null;
  } catch {
    return null;
  }
}

export function rdFamily(credential: RdCredential, account: string, now: number): string | null {
  const body = claims(credential, 'kr1', now);
  return body && account && body.a === account && /^[A-Za-z0-9_-]{1,64}$/.test(body.f) ? body.f : null;
}

function nodeClaims(node: RdNode, credential: RdCredential, now: number): Claims | null {
  const ordinary = address(node.ordinary);
  const dedicated = address(node.origin);
  if (!ordinary || !dedicated || dedicated.hostname !== ordinary.hostname ||
      dedicated.port === ordinary.port || !dedicatedPort(Number(dedicated.port)) ||
      canonical(node.pin)?.length !== 32 || !positive(node.maxStreams, 0x7fffffff) ||
      !positive(node.generation) || node.id === 'main' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(node.id)) return null;
  const body = claims(credential, 'kr2', now);
  if (!body || body.n !== node.id || body.rd !== node.generation ||
      typeof body.k !== 'string' || !/^[A-Za-z0-9_-]{1,16}$/.test(body.k) ||
      !ALIAS.test(body.a) || !ALIAS.test(body.f) || !positive(body.i) ||
      body.i > now + 300_000 || !positive(body.e - body.i, 3_600_000)) return null;
  return body;
}

function sameScope(a: RdGrant, b: RdGrant): boolean {
  return a.account === b.account && a.family === b.family && a.node.id === b.node.id &&
    a.node.ordinary === b.node.ordinary && a.node.origin === b.node.origin && a.node.pin === b.node.pin &&
    a.node.generation === b.node.generation && a.node.maxStreams === b.node.maxStreams;
}

export function rdGrant(node: RdNode, credential: RdCredential, now: number, previous?: RdGrant): RdGrant | null {
  const body = nodeClaims(node, credential, now);
  if (!body) return null;
  const grant: RdGrant = {
    node, token: credential.token, expiresAtMs: credential.expiresAtMs,
    account: body.a, family: body.f, authorization: {},
  };
  if (previous && sameScope(previous, grant)) grant.authorization = previous.authorization;
  return grant;
}

export function validRdGrant(grant: RdGrant, now: number): boolean {
  const body = nodeClaims(grant.node, grant, now);
  return !!body && body.a === grant.account && body.f === grant.family;
}

export function sameRdRoute(a: RdGrant, b: RdGrant): boolean {
  return a.authorization === b.authorization && sameScope(a, b);
}
