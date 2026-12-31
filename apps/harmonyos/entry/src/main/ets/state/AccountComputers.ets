// The account's device list on the entry side: `GET /v1/hosts` across the main relay
// and active verified regional relays (including bare-IP SPKI-pinned nodes), merged with
// the account's clients and published as one snapshot.

import { http } from '@kit.NetworkKit';
import {
  AccountComputer, AccountHost, AccountHostRelay, collectAccountHosts, collectOwnRelayHosts,
  isOwnRelayLoopbackHost, isOwnRelayOfficialHost, isValidPin, KnownHostRef, mapOwnRelayHostsToComputers,
  mergeAccountComputers, OwnRelayDiscoveryTarget, parseHttpOrigin, pinnedHttpGet, pinnedTarget,
  RELAY_URL, trustedRelay,
} from '@yuyu/kit';
import { accountSession } from './AccountState';
import { OwnRelayDiscoveryEntry, ownRelayDiscoveryStore } from './OwnRelayDiscoveryStore';
import { relayRegions } from './RelayRegionStore';

export const ACCOUNT_COMPUTERS_KEY: string = 'kettu_account_computers';
export const OWN_RELAY_COMPUTERS_KEY: string = 'kettu_own_relay_computers';
let refreshGeneration: number = 0;
let ownRefreshGeneration: number = 0;
let publishedAccount: string | undefined;
let publishedSession: number | undefined;
let publishedOwnSignature: string = '';
let officialDiscoveryAllowed: () => boolean = (): boolean => true;
let ownRelayAllowed: (origin: string) => boolean = (): boolean => true;

export function setOfficialDiscoveryAllowed(predicate: () => boolean): void {
  officialDiscoveryAllowed = predicate;
}

export function setOwnRelayAllowed(predicate: (origin: string) => boolean): void {
  ownRelayAllowed = predicate;
}

export function resetAccountComputersForInstanceSwitch(): void {
  refreshGeneration++;
  ownRefreshGeneration++;
  publishedAccount = undefined;
  publishedSession = undefined;
  publishedOwnSignature = '';
  publish({ status: 'signedOut', computers: [] });
  publishOwnRelay(emptyOwnRelayComputers());
}

export interface AccountComputersState {
  /** loading: never asked or asking now; ready: merged rows are current;
   * unavailable: the relay did not answer; signedOut: no valid sign-in. */
  status: 'loading' | 'ready' | 'unavailable' | 'signedOut';
  owner?: string;
  computers: AccountComputer[];
}

export type OwnRelayComputersStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'companyBlocked'
  | 'keyRefused'
  | 'unsupported'
  | 'unreachable';

/** Per-link status when discovering across 0..N independent self-hosted relays. */
export interface OwnRelayEntryDiscoveryStatus {
  id: string;
  url: string;
  label: string;
  status: OwnRelayComputersStatus;
  count: number;
}

export interface OwnRelayComputersState {
  status: OwnRelayComputersStatus;
  relayLabel: string;
  computers: AccountComputer[];
  entries?: OwnRelayEntryDiscoveryStatus[];
}

export function emptyAccountComputers(): AccountComputersState {
  return { status: 'loading', computers: [] };
}

export function emptyOwnRelayComputers(): OwnRelayComputersState {
  return { status: 'idle', relayLabel: '', computers: [], entries: [] };
}

interface HostsResponse {
  status: number;
  body: string;
}

/**
 * Fetches `GET /v1/hosts` from a verified relay origin. When `allowRegional` is false,
 * only the fixed main relay is permitted (so legacy account access credentials can never
 * leave `RELAY_URL`). When `allowRegional` is true (scoped relay token only), trusted
 * regional domains and SPKI-pinned bare-IP nodes from the verified region list are allowed.
 */
async function fetchHosts(
  origin: string,
  token: string,
  allowRegional: boolean = false,
  pin?: string,
  credential: () => string | null = (): string | null => relayRegions.relayCredentialCheck(token).canSend(origin) ? token : null
): Promise<HostsResponse | null> {
  if (!allowRegional) {
    if (origin !== RELAY_URL) {
      return null;
    }
  } else if (origin !== RELAY_URL) {
    if (pin !== undefined) {
      const verifiedPin = relayRegions.officialPinOf(origin);
      if (!isValidPin(pin) || verifiedPin !== pin) {
        return null;
      }
      const headers: Record<string, string> = {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
      };
      const pinned = await pinnedHttpGet(origin, '/v1/hosts', pin, headers, 10000, undefined, (): void => {
        const live = credential();
        if (live === null || relayRegions.officialPinOf(origin) !== pin) throw new Error('Relay credential no longer valid');
        headers['Authorization'] = 'Bearer ' + live;
      });
      if (pinned === null) {
        return null;
      }
      const result: HostsResponse = { status: pinned.status, body: pinned.body };
      return result;
    }
    const parsed = parseHttpOrigin(origin);
    if (parsed === null || parsed.origin !== origin || !trustedRelay(origin, RELAY_URL)) {
      return null;
    }
  }
  const request = http.createHttp();
  try {
    const live = credential();
    if (live === null) return null;
    const response = await request.request(origin + '/v1/hosts', {
      method: http.RequestMethod.GET,
      header: { 'Authorization': `Bearer ${live}`, 'Accept': 'application/json' },
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: 64 * 1024,
      connectTimeout: 10000,
      readTimeout: 10000,
    });
    const result: HostsResponse = { status: response.responseCode, body: response.result as string };
    return result;
  } catch {
    return null;
  } finally {
    request.destroy();
  }
}

/** Refreshes and publishes the account's computers, returning the discovered hosts for
 * offline relay auto-heal. `known` are this device's paired hosts for the merge; a refresh
 * without a token is unavailable rather than signed out when the account is still signed in. */
export async function refreshAccountComputers(known: KnownHostRef[]): Promise<AccountHost[] | null> {
  const generation = ++refreshGeneration;
  if (!officialDiscoveryAllowed()) {
    publishedAccount = undefined;
    publishedSession = undefined;
    publish({ status: 'signedOut', computers: [] });
    return null;
  }
  const session = accountSession.sessionGeneration;
  const account = accountSession.state.reading?.account.id;
  if (accountSession.state.status !== 'signedIn' || account === undefined) {
    publishedAccount = undefined;
    publishedSession = undefined;
    publish({ status: 'signedOut', computers: [] });
    return null;
  }
  const sameLogin = (): boolean => session === accountSession.sessionGeneration &&
    accountSession.state.status === 'signedIn' && accountSession.state.reading?.account.id === account;
  const current = (): boolean => generation === refreshGeneration && sameLogin();
  const publishNow = publishedAccount === account && publishedSession === session
    ? AppStorage.get<AccountComputersState>(ACCOUNT_COMPUTERS_KEY) ?? emptyAccountComputers()
    : emptyAccountComputers();
  publishedAccount = account;
  publishedSession = session;
  if (publishNow.computers.length === 0) {
    publish({ status: 'loading', computers: [] });
  }
  const clientsReading = accountSession.clients();
  const mainNode: AccountHostRelay = { url: RELAY_URL };
  const discoveryNodes: AccountHostRelay[] = relayRegions.relayOn
    ? relayRegions.discoveryEndpoints()
    : [mainNode];
  const hasRegional = discoveryNodes.some((node: AccountHostRelay): boolean => node.url !== RELAY_URL);
  const canUseScoped = hasRegional && relayRegions.supportsRelayTokens !== false;
  let usedScoped = false;
  let credential: string | null = null;
  if (relayRegions.relayOn) {
    if (canUseScoped && !(accountSession.usableRelayToken === null && accountSession.hasRelayToken)) {
      const scoped = await accountSession.relayToken();
      if (scoped !== null) {
        credential = scoped.token;
        usedScoped = true;
      }
    }
    if (credential === null && current() && relayRegions.relayOn) {
      credential = await relayRegions.mainCredential();
    }
  }
  // Use the credential now. Waiting for clients could take it past expiry.
  if (!current()) return null;
  let listed: AccountHost[] | null = null;
  if (credential !== null && relayRegions.relayOn) {
    let rejected = credential;
    const queryNodes: AccountHostRelay[] = usedScoped ? discoveryNodes : [mainNode];
    const pinByOrigin: Map<string, string> = new Map();
    for (let i = 0; i < queryNodes.length; i++) {
      const node = queryNodes[i];
      if (node.pin !== undefined) {
        pinByOrigin.set(node.url, node.pin);
      }
    }
    const fetchNode = async (origin: string, tok: string): Promise<HostsResponse | null> => {
      if (!current() || !relayRegions.relayOn) return null;
      const check = relayRegions.relayCredentialCheck(tok);
      let sent = tok;
      const live = (): string | null => {
        if (!sameLogin() || !officialDiscoveryAllowed() || !relayRegions.relayOn) return null;
        const value = check.credential ? check.credential(origin) : check.canSend(origin) ? tok : null;
        if (value !== null) sent = value;
        return value;
      };
      const reply = await fetchHosts(origin, tok, usedScoped, usedScoped ? pinByOrigin.get(origin) : undefined, live);
      // A newer refresh supersedes the list, never a refusal for this login and credential.
      if (sameLogin() && (reply?.status === 401 || reply?.status === 403)) {
        check.refused(sent);
        if (reply.status === 401) rejected = sent;
      }
      return reply;
    };
    // Query all verified account relays (including paired hosts for merge and auto-heal).
    let result = await collectAccountHosts(queryNodes, credential, [], fetchNode);
    if (result.kind === 'signedOut' && current() && relayRegions.relayOn) {
      const renewed: string | null = usedScoped
        ? ((await accountSession.relayToken(rejected))?.token ?? null)
        : await relayRegions.mainCredential(rejected);
      if (!current()) return null;
      if (renewed !== null && renewed !== rejected && relayRegions.relayOn) {
        result = await collectAccountHosts(queryNodes, renewed, [], fetchNode);
      }
    }
    if (result.kind === 'listed') {
      listed = result.hosts;
    }
  }
  const clients = await clientsReading;
  if (!current()) return null;
  if (!relayRegions.relayOn) listed = null;
  const rows = clients === null ? publishNow.computers : mergeAccountComputers(listed, clients, known, account);
  publish({
    status: listed === null || clients === null ? 'unavailable' : 'ready',
    owner: account, computers: rows,
  });
  return listed;
}

function publish(state: AccountComputersState): void {
  AppStorage.setOrCreate<AccountComputersState>(ACCOUNT_COMPUTERS_KEY, state);
}

function publishOwnRelay(state: OwnRelayComputersState): void {
  AppStorage.setOrCreate<OwnRelayComputersState>(OWN_RELAY_COMPUTERS_KEY, state);
}

async function fetchOwnRelayHosts(
  origin: string,
  accessKey: string,
  pin?: string
): Promise<HostsResponse | null> {
  const parsed = parseHttpOrigin(origin);
  if (parsed === null || parsed.origin !== origin) {
    return null;
  }
  if (isOwnRelayOfficialHost(origin)) {
    return null;
  }
  if (!ownRelayAllowed(origin)) {
    return null;
  }
  if (parsed.protocol === 'http:' && !isOwnRelayLoopbackHost(parsed.hostname)) {
    return null;
  }
  if (pin !== undefined && pin.length > 0) {
    if (parsed.protocol !== 'https:' || !isValidPin(pin) || pinnedTarget(origin) === null) {
      return null;
    }
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${accessKey}`,
      'Accept': 'application/json',
    };
    const pinned = await pinnedHttpGet(origin, '/v1/hosts', pin, headers, 10000);
    if (pinned === null) {
      return null;
    }
    const result: HostsResponse = { status: pinned.status, body: pinned.body };
    return result;
  }
  const request = http.createHttp();
  try {
    const response = await request.request(origin + '/v1/hosts', {
      method: http.RequestMethod.GET,
      header: { 'Authorization': `Bearer ${accessKey}`, 'Accept': 'application/json' },
      expectDataType: http.HttpDataType.STRING,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: 64 * 1024,
      connectTimeout: 10000,
      readTimeout: 10000,
    });
    const result: HostsResponse = { status: response.responseCode, body: response.result as string };
    return result;
  } catch {
    return null;
  } finally {
    request.destroy();
  }
}

interface SingleOwnDiscoveryResult {
  entry: OwnRelayDiscoveryEntry;
  status: OwnRelayComputersStatus;
  hosts: AccountHost[];
}

function ownDiscoverySignature(entries: ReadonlyArray<OwnRelayDiscoveryEntry>): string {
  const parts: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    parts.push(`${entries[i].id}:${entries[i].url}:${entries[i].pin}`);
  }
  return parts.join('|');
}

function activeDiscoveryEntries(): OwnRelayDiscoveryEntry[] {
  const list = ownRelayDiscoveryStore.listEntries();
  if (list.length > 0) {
    return list;
  }
  const summary = ownRelayDiscoveryStore.getSummary();
  if (!summary.configured || summary.url.length === 0) {
    return [];
  }
  return [{
    id: 'default',
    url: summary.url,
    label: summary.label,
    name: '',
    pin: summary.pin,
    pinned: summary.pinned,
    keyTail: summary.keyTail,
    addedAt: 0,
  }];
}

export async function refreshOwnRelayComputers(known: KnownHostRef[]): Promise<void> {
  const generation = ++ownRefreshGeneration;
  const entries = activeDiscoveryEntries();
  if (entries.length === 0) {
    publishedOwnSignature = '';
    publishOwnRelay(emptyOwnRelayComputers());
    return;
  }
  const signature = ownDiscoverySignature(entries);
  const primaryLabel = entries[0].name.length > 0 ? entries[0].name : entries[0].label;
  const current = (): boolean => generation === ownRefreshGeneration &&
    ownDiscoverySignature(activeDiscoveryEntries()) === signature;

  const existing = publishedOwnSignature === signature
    ? AppStorage.get<OwnRelayComputersState>(OWN_RELAY_COMPUTERS_KEY) ?? emptyOwnRelayComputers()
    : emptyOwnRelayComputers();
  publishedOwnSignature = signature;
  if (existing.computers.length === 0 || existing.status !== 'ready') {
    publishOwnRelay({
      status: 'loading',
      relayLabel: primaryLabel,
      computers: existing.computers,
      entries: existing.entries ?? [],
    });
  }

  const pairedKeys: string[] = [];
  for (let i = 0; i < known.length; i++) {
    if (known[i].publicKey.length > 0) {
      pairedKeys.push(known[i].publicKey);
    }
  }

  const answers: SingleOwnDiscoveryResult[] = await Promise.all(
    entries.map(async (entry: OwnRelayDiscoveryEntry): Promise<SingleOwnDiscoveryResult> => {
      if (!ownRelayAllowed(entry.url)) {
        return { entry, status: 'companyBlocked', hosts: [] };
      }
      const accessKey = await ownRelayDiscoveryStore.loadAccessKeyFor(entry.id);
      if (accessKey === null || accessKey.length === 0) {
        return { entry, status: 'keyRefused', hosts: [] };
      }
      const target: OwnRelayDiscoveryTarget = entry.pin.length > 0
        ? { url: entry.url, pin: entry.pin }
        : { url: entry.url };
      const pinArg: string | undefined = entry.pin.length > 0 ? entry.pin : undefined;
      const result = await collectOwnRelayHosts(
        target,
        accessKey,
        pairedKeys,
        (origin: string, key: string): Promise<HostsResponse | null> => fetchOwnRelayHosts(origin, key, pinArg),
      );
      if (result.kind === 'listed') {
        return { entry, status: 'ready', hosts: result.hosts };
      }
      return { entry, status: result.kind, hosts: [] };
    })
  );
  if (!current()) return;

  const entryStatuses: OwnRelayEntryDiscoveryStatus[] = [];
  const mergedById = new Map<string, AccountHost>();
  const mergedOrder: string[] = [];
  let anyReady = false;
  let anyKeyRefused = false;
  let anyUnsupported = false;

  for (let i = 0; i < answers.length; i++) {
    const answer = answers[i];
    // A policy refresh can finish while another discovery request is in flight.
    if (!ownRelayAllowed(answer.entry.url)) {
      answer.status = 'companyBlocked';
      answer.hosts = [];
    }
    const displayLabel = answer.entry.name.length > 0 ? answer.entry.name : answer.entry.label;
    entryStatuses.push({
      id: answer.entry.id,
      url: answer.entry.url,
      label: displayLabel,
      status: answer.status,
      count: answer.hosts.length,
    });
    if (answer.status === 'ready') {
      anyReady = true;
      for (let j = 0; j < answer.hosts.length; j++) {
        const host = answer.hosts[j];
        const existingHost = mergedById.get(host.relayId);
        if (existingHost !== undefined) {
          const origin = host.relays[0];
          if (origin !== undefined && !existingHost.relays.includes(origin)) {
            existingHost.relays.push(origin);
            const nextEp: AccountHostRelay = host.relayEndpoints !== undefined && host.relayEndpoints.length > 0
              ? host.relayEndpoints[0]
              : { url: origin, own: true };
            if (existingHost.relayEndpoints === undefined) {
              existingHost.relayEndpoints = [{ url: existingHost.relays[0], own: true }];
            }
            existingHost.relayEndpoints.push(nextEp);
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
        mergedById.set(host.relayId, clone);
        mergedOrder.push(host.relayId);
      }
    } else if (answer.status === 'keyRefused') {
      anyKeyRefused = true;
    } else if (answer.status === 'unsupported') {
      anyUnsupported = true;
    }
  }

  if (anyReady) {
    const mergedHosts: AccountHost[] = [];
    for (let i = 0; i < mergedOrder.length; i++) {
      const item = mergedById.get(mergedOrder[i]);
      if (item !== undefined) {
        mergedHosts.push(item);
      }
    }
    const rows = mapOwnRelayHostsToComputers(mergedHosts, known);
    publishOwnRelay({
      status: 'ready',
      relayLabel: primaryLabel,
      computers: rows,
      entries: entryStatuses,
    });
    return;
  }

  const overallStatus: OwnRelayComputersStatus = anyKeyRefused
    ? 'keyRefused'
    : (anyUnsupported ? 'unsupported' :
      answers.every(item => item.status === 'companyBlocked') ? 'companyBlocked' : 'unreachable');
  publishOwnRelay({
    status: overallStatus,
    relayLabel: primaryLabel,
    computers: [],
    entries: entryStatuses,
  });
}
