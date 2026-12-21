import { utf8Encode } from '../crypto/BaseEncoding';

export const P2P_FEATURE = 'p2p';
export const P2P_DATA_FEATURE = 'p2p-data';
export const P2P_LABEL = 'kettu';
export const P2P_DATA_LABEL = 'kettu-data';
export type P2pChannelLabel = 'kettu' | 'kettu-data';
export const P2P_OPEN_TIMEOUT_MS = 15_000;
export const MAX_P2P_CANDIDATES = 32;
const MAX_SDP_BYTES = 16 * 1024;
const MAX_CANDIDATE_BYTES = 512;
const MAX_STUN_SERVERS = 3;

// `no_stun` is this device's own finding that it had no STUN servers, so only devices on one network
// can meet.
export type P2pFailureReason = 'symmetric_nat' | 'udp_blocked' | 'no_stun' | 'timeout' | 'ice_failed' |
  'rate_limited' | 'unsupported' | 'closed';

function isFailure(reason: unknown): reason is P2pFailureReason {
  return reason === 'symmetric_nat' || reason === 'udp_blocked' || reason === 'no_stun' || reason === 'timeout' ||
    reason === 'ice_failed' || reason === 'rate_limited' || reason === 'unsupported' || reason === 'closed';
}

export class P2pPunchError extends Error {
  readonly reason: P2pFailureReason;
  readonly retryAfterMs?: number;
  // Keep the remote reason intact when local ICE evidence adds context.
  readonly localDiagnosis?: P2pFailureReason;

  constructor(reason: P2pFailureReason, retryAfterMs?: number, localDiagnosis?: P2pFailureReason) {
    super('Peer connection failed: ' + reason);
    this.name = 'P2pPunchError';
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
    this.localDiagnosis = localDiagnosis;
  }
}

export type P2pMessage =
  | { type: 'p2p.offer'; id: string; sdp: string }
  | { type: 'p2p.answer'; id: string; sdp: string }
  | { type: 'p2p.candidate'; id: string; candidate: string; mid: string }
  | { type: 'p2p.close'; id: string; reason?: P2pFailureReason };

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('\0') &&
    utf8Encode(value).length <= limit;
}

export function normalizeCandidateLine(raw: string): string {
  const line = raw.trim();
  return line.startsWith('a=candidate:') ? line.slice(2) : line;
}

function validCandidate(line: string): boolean {
  return bounded(line, MAX_CANDIDATE_BYTES) && !/[\r\n]/.test(line) &&
    /^candidate:\S+/i.test(line) && !/\btyp\s+relay\b/i.test(line);
}

export function onlyDataSection(sdp: string): boolean {
  if (!bounded(sdp, MAX_SDP_BYTES)) return false;
  let data = false;
  let candidates = 0;
  for (const raw of sdp.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (/^m\s*=/i.test(line)) {
      if (data || !/^m=application[ \t]+\S/i.test(line)) return false;
      data = true;
    }
    if (/^a=candidate:/i.test(line) &&
      (++candidates > MAX_P2P_CANDIDATES || !validCandidate(line.slice(2)))) return false;
  }
  return data;
}

export function parseP2p(value: unknown): P2pMessage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const id = obj.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  switch (obj.type) {
    case 'p2p.offer':
    case 'p2p.answer':
      if (typeof obj.sdp !== 'string' || !onlyDataSection(obj.sdp)) return null;
      return { type: obj.type, id, sdp: obj.sdp };
    case 'p2p.candidate': {
      if (!bounded(obj.candidate, MAX_CANDIDATE_BYTES) || !bounded(obj.mid, 64) || /[\r\n]/.test(obj.mid)) return null;
      const candidate = normalizeCandidateLine(obj.candidate);
      return validCandidate(candidate) ? { type: 'p2p.candidate', id, candidate, mid: obj.mid } : null;
    }
    case 'p2p.close':
      return isFailure(obj.reason) ? { type: 'p2p.close', id, reason: obj.reason } : { type: 'p2p.close', id };
    default:
      return null;
  }
}

// Region entries can be bare host:port pairs or STUN URIs. Never pass credentials or TURN to ICE.
export function normalizeStunUrl(value: string): string | null {
  if (typeof value !== 'string' || value.length > 256) return null;
  const url = value.trim();
  if (/^turns?:/i.test(url) || /[\s@]/.test(url)) return null;
  const match = /^(stuns?:)?([a-z0-9.-]{1,253}|\[[a-f0-9:.]{2,45}\])(?::(\d{1,5}))?$/i.exec(url);
  if (!match || (!match[1] && !match[3])) return null;
  const host = match[2];
  if (host.startsWith('[')) {
    if (!host.includes(':')) return null;
  } else if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    return null;
  }
  if (match[3] && (Number(match[3]) < 1 || Number(match[3]) > 65535)) return null;
  return match[1] ? match[1].toLowerCase() + url.slice(match[1].length) : 'stun:' + url;
}

export interface StunSelection {
  max?: number;
  rtt?: (url: string) => number | null;
}

interface StunServer {
  url: string;
  host: string;
  rtt: number;
}

export function selectStunServers(urls: ReadonlyArray<string>, options?: StunSelection): string[] {
  const limit = Math.min(MAX_STUN_SERVERS, Math.max(1, Math.floor(options?.max ?? MAX_STUN_SERVERS)));
  const hosts = new Map<string, StunServer>();
  for (const raw of urls) {
    const url = normalizeStunUrl(raw);
    if (url === null) continue;
    const host = url.slice(url.indexOf(':') + 1).replace(/:\d+$/, '').toLowerCase();
    const measured = options?.rtt?.(url) ?? options?.rtt?.(raw);
    const rtt = typeof measured === 'number' && Number.isFinite(measured) && measured >= 0 ? measured : Infinity;
    const old = hosts.get(host);
    if (!old || rtt < old.rtt) hosts.set(host, { url, host, rtt });
  }
  const servers = Array.from(hosts.values()).sort((a, b) => a.rtt - b.rtt);
  const picks = servers.slice(0, limit);
  const v6 = servers.find((server) => server.host.startsWith('['));
  if (v6 && limit > 1 && !picks.some((server) => server.host.startsWith('['))) picks[limit - 1] = v6;
  return picks.map((server) => server.url);
}

export function diagnoseNatFromCandidates(
  localCandidates: ReadonlyArray<string>, hadStunServers: boolean, fallback: 'timeout' | 'ice_failed',
): P2pFailureReason {
  const mappings = new Map<string, string>();
  let reflected = false;
  for (const raw of localCandidates) {
    const fields = normalizeCandidateLine(raw).toLowerCase().split(/\s+/);
    if (!fields[0].startsWith('candidate:') || fields[2] !== 'udp' || fields[6] !== 'typ' ||
      fields[7] !== 'srflx' || !/^\d+$/.test(fields[5]) || Number(fields[5]) < 1 || Number(fields[5]) > 65535) continue;
    reflected = true;
    const address = fields.indexOf('raddr', 8);
    const port = fields.indexOf('rport', 8);
    if (address < 0 || port < 0 || !fields[address + 1] || !fields[port + 1]) continue;
    const base = fields[address + 1] + ':' + fields[port + 1];
    const endpoint = fields[4] + ':' + fields[5];
    if (mappings.has(base) && mappings.get(base) !== endpoint) return 'symmetric_nat';
    mappings.set(base, endpoint);
  }
  // Without STUN servers nothing off this network can answer, which is no fault of the network.
  if (!reflected) return hadStunServers ? 'udp_blocked' : 'no_stun';
  return fallback;
}

export class P2pBackoff {
  private nextAt = 0;
  private delay = 2_000;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  retryAfterMs(): number {
    return Math.max(0, this.nextAt - this.now());
  }

  recordFailure(reason: P2pFailureReason): number {
    const wait = Math.min(this.delay * (reason === 'rate_limited' ? 2 : 1), 60_000);
    this.nextAt = this.now() + wait;
    this.delay = Math.min(this.delay * 2, 60_000);
    return wait;
  }

  recordSuccess(): void {
    this.nextAt = 0;
    this.delay = 2_000;
  }
}
