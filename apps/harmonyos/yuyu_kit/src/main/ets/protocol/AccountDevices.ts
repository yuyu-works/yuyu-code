// The account's device list: `GET /v1/hosts` across relays merged with the account's
// clients, each computer once, ranked for what this device can do with it.

import { decodeBase64Url } from '../crypto/BaseEncoding';
import type { ListedClient } from './AccountClient';
import { isComputerClient } from './AccountClient';
import type { PairedHost } from './HostConnection';
import type { HostRelay, OwnRelayEndpoint, RelayGroup, RelayPolicy } from './ProtocolTypes';
import { hostOwnRelays, isRelayHostId, parseHttpOrigin, parseRelayHosts, RELAY_URL, trustedRelay } from './Relay';
import { isValidPin, pinnedTarget } from './RelayPin';
import { isForbiddenOwnRelayHost } from '../yuyu/YuyuBrand';

/** How long a computer that last used the account counts as on, in milliseconds. */
export const ACCOUNT_ACTIVE_WINDOW_MS = 5 * 60 * 1000;

/** One verified relay node returned from account discovery, preserving optional SPKI pin. */
export interface AccountHostRelay {
  url: string;
  pin?: string;
  own?: boolean;
}

/** A computer of the account this device may pair with, with the relays that listed it. */
export interface AccountHost {
  relayId: string;
  /** The host's X25519 public key in base64url, as `/v1/hosts` lists it. */
  publicKey: string;
  name: string;
  /** As Node.js names it: `darwin`, `win32` or `linux`. */
  platform: string;
  /** The relays that listed it, in the order to try them. */
  relays: string[];
  /** Verified relay endpoints (preserving optional SPKI pins for bare-IP nodes) in dial order. */
  relayEndpoints?: AccountHostRelay[];
  own?: boolean;
  ownRelayOrigin?: string;
}

/** What this device needs of a paired host to merge: its key, its name, its account tag. */
export interface KnownHostRef {
  id: string;
  publicKey: string;
  name: string;
  platform: string;
  account?: string;
  /** The name this device shows for it, when that is not the computer's own. */
  shownName?: string;
}

export type AccountComputerState =
  | { kind: 'connect'; host: AccountHost }
  | { kind: 'added'; hostId: string }
  | { kind: 'remoteOff' }
  | { kind: 'offline'; lastSeen: number | null };

/** One computer signed in to the account, with where it stands for this device. */
export interface AccountComputer {
  /** The relay's id for a listed computer, else the account's id of its client. */
  id: string;
  name: string;
  /** As Node.js names it, for a listed computer; undefined for one only the account knows. */
  platform: string | undefined;
  /** The account's client of it, undefined for one only the relay lists. */
  client: ListedClient | undefined;
  state: AccountComputerState;
}

export type AccountHostsResult =
  | { kind: 'listed'; hosts: AccountHost[] }
  | { kind: 'signedOut' }
  | { kind: 'unavailable' };

export type OwnRelayHostsResult =
  | { kind: 'listed'; hosts: AccountHost[] }
  | { kind: 'keyRefused' }
  | { kind: 'unsupported' }
  | { kind: 'unreachable' };

export interface OwnRelayDiscoveryTarget {
  url: string;
  pin?: string;
}

/** Multi-own-relay discovery target with its own isolated access key. */
export interface OwnRelayDiscoveryTargetWithKey {
  id: string;
  url: string;
  accessKey: string;
  pin?: string;
}

/** Per-relay outcome from querying multiple independent self-hosted discovery links. */
export interface OwnRelayDiscoveryEntryStatus {
  id: string;
  url: string;
  kind: 'listed' | 'keyRefused' | 'unsupported' | 'unreachable';
  count: number;
}

/** Aggregated result of querying 0..N self-hosted relays independently, deduplicated by `relayId`. */
export interface MultiOwnRelayHostsResult {
  kind: 'listed' | 'keyRefused' | 'unsupported' | 'unreachable';
  hosts: AccountHost[];
  entries: OwnRelayDiscoveryEntryStatus[];
}

const OWN_LOOPBACK_IPV4_RE = /^127\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '[::1]' || lower === '::1' || OWN_LOOPBACK_IPV4_RE.test(lower);
}

function isOfficialKettuOrigin(origin: string, hostname: string): boolean {
  if (trustedRelay(origin, RELAY_URL)) {
    return true;
  }
  return isForbiddenOwnRelayHost(hostname);
}

export function isOwnRelayDiscoveredHost(host: AccountHost): boolean {
  if (host.own === true || host.ownRelayOrigin !== undefined) {
    return true;
  }
  if (host.relayEndpoints !== undefined && host.relayEndpoints.length > 0) {
    return host.relayEndpoints.every((ep: AccountHostRelay): boolean => ep.own === true);
  }
  return false;
}

/** A GET of `{origin}/v1/hosts` with the bearer token: its status and body text, null when nothing answered. */
export type HostsFetch = (origin: string, token: string) => Promise<{ status: number; body: string } | null>;

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function rankOf(state: AccountComputerState): number {
  switch (state.kind) {
    case 'connect': return 0;
    case 'added': return 1;
    case 'remoteOff': return 2;
    case 'offline': return 3;
  }
}

/**
 * Reads `GET /v1/hosts` with this device's token from each relay in order, and keeps the
 * computers this device has not paired with, each once with every relay that listed it.
 * `signedOut` when no relay answered a valid list but one refused the token with 401;
 * `unavailable` when no relay answered at all.
 */
export async function collectAccountHosts(
  relays: ReadonlyArray<string | AccountHostRelay>,
  token: string,
  pairedKeys: string[],
  fetch: HostsFetch
): Promise<AccountHostsResult> {
  const answers: ({ hosts: AccountHost[] | null; refused: boolean; index: number })[] =
    await Promise.all(relays.map(async (entry: string | AccountHostRelay, index: number) => {
      const origin = typeof entry === 'string' ? entry : entry.url;
      const pin = typeof entry === 'string' ? undefined : entry.pin;
      const response = await fetch(origin, token).catch((): null => null);
      if (response === null) {
        return { hosts: null, refused: false, index };
      }
      if (response.status !== 200) {
        return { hosts: null, refused: response.status === 401, index };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(response.body);
      } catch {
        return { hosts: null, refused: false, index };
      }
      const rows = parseRelayHosts(parsed);
      if (rows === null) {
        return { hosts: null, refused: false, index };
      }
      const hosts: AccountHost[] = rows.map((row): AccountHost => {
        const endpoint: AccountHostRelay = pin !== undefined ? { url: origin, pin } : { url: origin };
        return {
          relayId: row.id,
          publicKey: row.key,
          name: row.name,
          platform: row.platform,
          relays: [origin],
          relayEndpoints: [endpoint],
        };
      });
      return { hosts, refused: false, index };
    }));
  if (!answers.some((answer) => answer.hosts !== null)) {
    return answers.some((answer) => answer.refused) ? { kind: 'signedOut' } : { kind: 'unavailable' };
  }
  const paired = new Set<string>(pairedKeys);
  const byId = new Map<string, AccountHost>();
  const order: string[] = [];
  answers.sort((a, b) => a.index - b.index);
  for (const answer of answers) {
    if (answer.hosts === null) {
      continue;
    }
    for (const host of answer.hosts) {
      if (paired.has(host.publicKey)) {
        continue;
      }
      const existing = byId.get(host.relayId);
      if (existing !== undefined) {
        if (!existing.relays.includes(host.relays[0])) {
          existing.relays.push(host.relays[0]);
          const nextEndpoint = host.relayEndpoints !== undefined && host.relayEndpoints.length > 0
            ? host.relayEndpoints[0]
            : { url: host.relays[0] };
          if (existing.relayEndpoints === undefined) {
            existing.relayEndpoints = [{ url: existing.relays[0] }];
          }
          existing.relayEndpoints.push(nextEndpoint);
        }
        continue;
      }
      byId.set(host.relayId, host);
      order.push(host.relayId);
    }
  }
  return { kind: 'listed', hosts: order.map((id) => byId.get(id) as AccountHost) };
}

export async function collectOwnRelayHosts(
  target: OwnRelayDiscoveryTarget,
  accessKey: string,
  pairedKeys: ReadonlyArray<string>,
  fetch: HostsFetch
): Promise<OwnRelayHostsResult> {
  const key = accessKey.trim();
  if (key.length === 0 || key !== accessKey) {
    return { kind: 'unreachable' };
  }
  const parsedOrigin = parseHttpOrigin(target.url.trim());
  if (parsedOrigin === null) {
    return { kind: 'unreachable' };
  }
  if (isOfficialKettuOrigin(parsedOrigin.origin, parsedOrigin.hostname)) {
    return { kind: 'unreachable' };
  }
  if (parsedOrigin.protocol === 'http:' && !isLoopbackHost(parsedOrigin.hostname)) {
    return { kind: 'unreachable' };
  }
  let pin: string | undefined = undefined;
  if (target.pin !== undefined && target.pin.length > 0) {
    if (parsedOrigin.protocol !== 'https:' || !isValidPin(target.pin) || pinnedTarget(parsedOrigin.origin) === null) {
      return { kind: 'unreachable' };
    }
    pin = target.pin;
  }
  const origin = parsedOrigin.origin;
  const response = await fetch(origin, key).catch((): null => null);
  if (response === null) {
    return { kind: 'unreachable' };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: 'keyRefused' };
  }
  if (response.status === 404 || response.status === 501) {
    return { kind: 'unsupported' };
  }
  if (response.status !== 200) {
    return { kind: 'unreachable' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    return { kind: 'unreachable' };
  }
  const rows = parseRelayHosts(parsed);
  if (rows === null) {
    return { kind: 'unreachable' };
  }
  const paired = new Set<string>(pairedKeys);
  const seen = new Set<string>();
  const hosts: AccountHost[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (paired.has(row.key) || seen.has(row.id)) {
      continue;
    }
    seen.add(row.id);
    const endpoint: AccountHostRelay = pin !== undefined
      ? { url: origin, pin, own: true }
      : { url: origin, own: true };
    hosts.push({
      relayId: row.id,
      publicKey: row.key,
      name: row.name,
      platform: row.platform,
      relays: [origin],
      relayEndpoints: [endpoint],
      own: true,
      ownRelayOrigin: origin,
    });
  }
  return { kind: 'listed', hosts };
}

interface IndexedOwnDiscoveryAnswer {
  index: number;
  target: OwnRelayDiscoveryTargetWithKey;
  result: OwnRelayHostsResult;
}

/**
 * Queries 0..N self-hosted discovery relays independently, strictly pairing each relay
 * with ONLY its own access key (never official domains, never cross-sending keys), and
 * deduplicates discovered hosts by `relayId` while merging their relay endpoints in order.
 */
export async function collectMultipleOwnRelayHosts(
  targets: ReadonlyArray<OwnRelayDiscoveryTargetWithKey>,
  pairedKeys: ReadonlyArray<string>,
  fetch: HostsFetch
): Promise<MultiOwnRelayHostsResult> {
  if (targets.length === 0) {
    return { kind: 'listed', hosts: [], entries: [] };
  }
  const answers: IndexedOwnDiscoveryAnswer[] = await Promise.all(
    targets.map(async (target: OwnRelayDiscoveryTargetWithKey, index: number): Promise<IndexedOwnDiscoveryAnswer> => {
      const targetEndpoint: OwnRelayDiscoveryTarget = target.pin !== undefined
        ? { url: target.url, pin: target.pin }
        : { url: target.url };
      const result = await collectOwnRelayHosts(targetEndpoint, target.accessKey, pairedKeys, fetch);
      return { index, target, result };
    })
  );
  answers.sort((a: IndexedOwnDiscoveryAnswer, b: IndexedOwnDiscoveryAnswer): number => a.index - b.index);

  const entries: OwnRelayDiscoveryEntryStatus[] = [];
  const byId = new Map<string, AccountHost>();
  const order: string[] = [];
  let anyListed = false;
  let anyKeyRefused = false;
  let anyUnsupported = false;

  for (let i = 0; i < answers.length; i++) {
    const answer = answers[i];
    const res = answer.result;
    if (res.kind === 'listed') {
      anyListed = true;
      entries.push({ id: answer.target.id, url: answer.target.url, kind: 'listed', count: res.hosts.length });
      for (let j = 0; j < res.hosts.length; j++) {
        const host = res.hosts[j];
        const existing = byId.get(host.relayId);
        if (existing !== undefined) {
          const origin = host.relays[0];
          if (origin !== undefined && !existing.relays.includes(origin)) {
            existing.relays.push(origin);
            const nextEp: AccountHostRelay = host.relayEndpoints !== undefined && host.relayEndpoints.length > 0
              ? host.relayEndpoints[0]
              : { url: origin, own: true };
            if (existing.relayEndpoints === undefined) {
              existing.relayEndpoints = [{ url: existing.relays[0], own: true }];
            }
            existing.relayEndpoints.push(nextEp);
          }
          continue;
        }
        const clone: AccountHost = {
          relayId: host.relayId,
          publicKey: host.publicKey,
          name: host.name,
          platform: host.platform,
          relays: host.relays.slice(),
          relayEndpoints: host.relayEndpoints !== undefined ? host.relayEndpoints.slice() : undefined,
          own: true,
          ownRelayOrigin: host.ownRelayOrigin,
        };
        byId.set(host.relayId, clone);
        order.push(host.relayId);
      }
    } else {
      if (res.kind === 'keyRefused') anyKeyRefused = true;
      else if (res.kind === 'unsupported') anyUnsupported = true;
      entries.push({ id: answer.target.id, url: answer.target.url, kind: res.kind, count: 0 });
    }
  }

  const hosts: AccountHost[] = [];
  for (let i = 0; i < order.length; i++) {
    const item = byId.get(order[i]);
    if (item !== undefined) {
      hosts.push(item);
    }
  }
  const kind: 'listed' | 'keyRefused' | 'unsupported' | 'unreachable' = anyListed
    ? 'listed'
    : (anyKeyRefused ? 'keyRefused' : (anyUnsupported ? 'unsupported' : 'unreachable'));
  return { kind, hosts, entries };
}

export function mapOwnRelayHostsToComputers(
  hosts: ReadonlyArray<AccountHost>,
  known: ReadonlyArray<KnownHostRef>
): AccountComputer[] {
  const rows: AccountComputer[] = [];
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i];
    const knownHost = decodeBase64Url(host.publicKey) === null
      ? undefined
      : known.find((candidate: KnownHostRef): boolean =>
        decodeBase64Url(candidate.publicKey) !== null && candidate.publicKey === host.publicKey);
    rows.push({
      id: `own:${host.ownRelayOrigin ?? host.relays[0] ?? ''}:${host.relayId}`,
      name: host.name,
      platform: host.platform,
      client: undefined,
      state: knownHost !== undefined ? { kind: 'added', hostId: knownHost.id } : { kind: 'connect', host },
    });
  }
  return rows;
}

export interface HealedHostResult {
  host: PairedHost;
  changed: boolean;
}

/**
 * Computes updated official relay metadata for an already-paired offline host matched by
 * same-account discovery (`publicKey === saved.hostKey`), preserving any owner-hosted relay.
 */
export function healPairedHostRelay(saved: PairedHost, discovered: AccountHost): HealedHostResult | null {
  if (isOwnRelayDiscoveredHost(discovered)) {
    return null;
  }
  if (decodeBase64Url(discovered.publicKey) === null || discovered.publicKey !== saved.hostKey) {
    return null;
  }
  if (!isRelayHostId(discovered.relayId) || discovered.relays.length === 0) {
    return null;
  }
  const officialUrls: string[] = [];
  for (let i = 0; i < discovered.relays.length; i++) {
    const url = discovered.relays[i];
    if (trustedRelay(url, RELAY_URL) && !officialUrls.includes(url)) {
      officialUrls.push(url);
    }
  }
  if (saved.relay !== undefined) {
    for (let i = 0; i < saved.relay.urls.length; i++) {
      const url = saved.relay.urls[i];
      if (trustedRelay(url, RELAY_URL) && !officialUrls.includes(url)) {
        officialUrls.push(url);
      }
    }
  }
  if (officialUrls.length === 0) {
    officialUrls.push(RELAY_URL);
  }
  const existingOwns: OwnRelayEndpoint[] = saved.relay !== undefined ? hostOwnRelays(saved.relay, RELAY_URL) : [];
  const nextRelay: HostRelay = { id: discovered.relayId, urls: officialUrls };
  if (existingOwns.length > 0) {
    const first = existingOwns[0];
    const clonedFirst: OwnRelayEndpoint = { url: first.url };
    if (first.pin !== undefined) clonedFirst.pin = first.pin;
    if (first.id !== undefined) clonedFirst.id = first.id;
    if (first.name !== undefined) clonedFirst.name = first.name;
    nextRelay.own = clonedFirst;
    if (existingOwns.length > 1 || saved.relay?.owns !== undefined) {
      const clonedOwns: OwnRelayEndpoint[] = [];
      for (let i = 0; i < existingOwns.length; i++) {
        const entry = existingOwns[i];
        const cloned: OwnRelayEndpoint = { url: entry.url };
        if (entry.pin !== undefined) cloned.pin = entry.pin;
        if (entry.id !== undefined) cloned.id = entry.id;
        if (entry.name !== undefined) cloned.name = entry.name;
        clonedOwns.push(cloned);
      }
      nextRelay.owns = clonedOwns;
    }
  }
  if (saved.relay?.groups !== undefined) {
    const clonedGroups: RelayGroup[] = saved.relay.groups.slice();
    nextRelay.groups = clonedGroups;
  }
  if (saved.relay?.policy !== undefined) {
    const clonedPolicy: RelayPolicy = {
      mode: saved.relay.policy.mode,
      order: saved.relay.policy.order.slice(),
    };
    nextRelay.policy = clonedPolicy;
  }
  const nextLastRelay = discovered.relays[0];
  const prevRelay = saved.relay;
  const sameUrls = prevRelay !== undefined &&
    prevRelay.urls.length === nextRelay.urls.length &&
    prevRelay.urls.every((u: string, i: number): boolean => u === nextRelay.urls[i]);
  const sameOwn = (prevRelay?.own?.url ?? null) === (nextRelay.own?.url ?? null) &&
    (prevRelay?.own?.pin ?? null) === (nextRelay.own?.pin ?? null);
  const changed = prevRelay === undefined ||
    prevRelay.id !== nextRelay.id ||
    prevRelay.pin !== undefined ||
    !sameUrls ||
    !sameOwn ||
    saved.lastRelay !== nextLastRelay;
  const updated: PairedHost = {
    id: saved.id,
    hostKey: saved.hostKey,
    name: saved.name,
    platform: saved.platform,
    version: saved.version,
    route: saved.route,
    addresses: saved.addresses,
    relay: nextRelay,
    lastRelay: nextLastRelay,
    lastRelayOwn: false,
  };
  if (saved.account !== undefined) {
    updated.account = saved.account;
  }
  if (saved.relayPreference !== undefined) {
    updated.relayPreference = saved.relayPreference;
  }
  if (saved.localName !== undefined) {
    updated.localName = saved.localName;
  }
  return { host: updated, changed };
}

/**
 * Every computer of the account once: those the relay lists, then those only the account
 * knows, matched to the relay's by name since the two keep no shared id. A computer this
 * device knows is added whatever else is said of it. Connect comes first, then what is
 * added, then what is on but not listed, then what is away.
 * - `listed`: what the relay lists, the known ones included; null when it could not be asked.
 * - `clients`: the account's signed-in clients; those not computers and this one are left out.
 * - `known`: the hosts this device has, of which a listed one matches by its key and a client
 *   by its name; one whose welcome named `account` is added even when neither lists it.
 */
export function mergeAccountComputers(
  listed: AccountHost[] | null,
  clients: ListedClient[],
  known: KnownHostRef[],
  account: string | null = null,
  now: number = Date.now()
): AccountComputer[] {
  const computers = clients.filter((client) => isComputerClient(client) && !client.current);
  const rows: AccountComputer[] = [];
  const matched = new Set<string>();
  for (const host of listed ?? []) {
    const client = computers.find((candidate) => !matched.has(candidate.id) && sameName(candidate.name, host.name));
    if (client !== undefined) {
      matched.add(client.id);
    }
    // Base64url is canonical: valid keys compare as strings.
    const knownHost = decodeBase64Url(host.publicKey) === null ? undefined : known.find(
      (candidate) => decodeBase64Url(candidate.publicKey) !== null && candidate.publicKey === host.publicKey);
    rows.push({
      id: host.relayId, name: knownHost?.shownName ?? host.name, platform: host.platform, client,
      state: knownHost !== undefined ? { kind: 'added', hostId: knownHost.id } : { kind: 'connect', host },
    });
  }
  const addedHosts = new Set<string>();
  for (const row of rows) {
    if (row.state.kind === 'added') {
      addedHosts.add(row.state.hostId);
    }
  }
  for (const client of computers) {
    if (matched.has(client.id)) {
      continue;
    }
    // One row a name, as two sign-ins of one computer share it.
    const knownHost = known.find((candidate) => sameName(candidate.name, client.name));
    if (rows.some((row) => sameName(row.name, client.name)) ||
      (knownHost?.shownName !== undefined && addedHosts.has(knownHost.id))) {
      continue;
    }
    let state: AccountComputerState;
    if (knownHost !== undefined) {
      state = { kind: 'added', hostId: knownHost.id };
      addedHosts.add(knownHost.id);
    } else if (client.lastUsedAt !== null && now - client.lastUsedAt <= ACCOUNT_ACTIVE_WINDOW_MS && listed !== null) {
      state = { kind: 'remoteOff' };
    } else {
      state = { kind: 'offline', lastSeen: client.lastUsedAt };
    }
    rows.push({ id: client.id, name: knownHost?.shownName ?? client.name, platform: undefined, client, state });
  }
  if (account !== null) {
    for (const host of known) {
      if (host.account !== account || addedHosts.has(host.id)) {
        continue;
      }
      if (rows.some((row) => sameName(row.name, host.name))) {
        continue;
      }
      rows.push({
        id: host.id, name: host.shownName ?? host.name, platform: host.platform, client: undefined,
        state: { kind: 'added', hostId: host.id },
      });
    }
  }
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const diff = rankOf(a.row.state) - rankOf(b.row.state);
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map((entry) => entry.row);
}
