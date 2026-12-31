// Official relay region service on the entry side, mirroring iOS RelayRegionService:
// fetches and verifies the signed region list (with ETag + disk cache), speed-tests
// regions with two consecutive pings, tracks draining origins and host-reported legs,
// keeps the user's relay preference, and resolves the endpoints HostConnection dials.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { http } from '@kit.NetworkKit';
import { fileIo } from '@kit.CoreFileKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import {
  AccountHostRelay, CancelController, CancelSignal, buildPreferMessage, clearRegionListPoolPreference, COLD_START_REGIONS, decodeBase64Url,
  DeviceLeg, deviceLegs, effectiveRtt,
  EffectiveRelayPolicy, failurePenalty, effectiveHostRelayPreference, effectiveRelayPreference,
  isCloudRelayGroupAllowed,
  fastestRegions, HostLegRegion, HostRelay, HostRelayRoutePreference, hostOwnRelays, isIpHost, isOwnRelay,
  ListedRegion, localizedRegionName, MAX_FORWARDED_SIGNED_LISTS, normalizeHostRelayRoute,
  officialRelayUrls, parseRelayPreference, ownRelayEndpoint, OwnRelayAccess, OwnRelayEndpoint, parseHttpOrigin, parseRelayInfo,
  parseRelayOwnMessage, parseRelaySponsorsMessage, PathTimes, PREFERRED_REGIONS, ProSponsorPool, REGION_SIGNING_KEYS,
  RelayAttempt, RelayCredentialCheck, availableRelays, parseRelayHistory, relayEvent, RelayEvent, RelayHistory, SavedRelayHistory,
  RelayEndpoint, RelayGroup, RelayMeasureRecord, RelayMeasureScheduler, RelayMeasureTarget, relayMeasureTargetKey, RelayOwnEndpoint,
  roundTrips, WAIT_WEIGHT, WAITS_LEAST, RelayPolicy, parseRegionCache, parseRelayRegionsMessage, parseSignedRegionList, rankedEndpoints,
  RankedEndpointsInput, REGIONS_FEATURE,
  RELAY_TOKENS_FEATURE, regionGroupOf, relayRegionLabel, relayRoundTrip, relaySlotTierIndex, resolveEffectiveRelayPolicy,
  ResolveRelayOptions, trustedRelay, RegionList, RegionListCache, REGION_TIMING, regionListRegionById,
  regionListRegionByOrigin, REGIONS_PATH, PING_PATH, RelayPreference, relayPreferenceRaw, RelayRegionsMessage,
  relayHostId, RELAY_URL, serializeRegionCache, SignedRegionList, verifySignedRegionList,
  currentCryptoPrimitives, encodeHex, utf8Encode, RdApproval, RdGrant, RdGrantStore, RdNode, RdRead, RdSwitch, SponsorNode, verifyRdSponsors, rankRdNodes,
} from '@yuyu/kit';
import { pinnedHttpGet, pinnedPing } from '@yuyu/kit';
import { accountScopeKey, accountSession } from './AccountState';

export const RELAY_REGION_STATE_KEY: string = 'kettu_relay_region_state';

const PREFS_NAME: string = 'kettu-relay';
const KEY_RELAY_ON: string = 'relayOn';
const KEY_RD_HISTORY: string = 'rdHistory';
const KEY_RELAY_REST: string = 'relayRest';
const KEY_RD_APPROVAL: string = 'rdApproval';
const KEY_OFFICIAL_ONLY: string = 'officialOnly';
const KEY_PREFERRED: string = 'preferredRelay';
const CACHE_FILE: string = 'relay-regions.json';
/** How often a node without a usable token may have new ones asked for. */
const NODE_TOKENS_RETRY_MS: number = 60000;
const WAITS_GAP_MS: number = 200;

interface RelayRetry {
  id: string;
  pin: string | null;
  until: number;
  session: number;
  controller: CancelController;
}

interface WaitRecord extends RelayMeasureRecord {
  wait: number | null;
}

/** One official relay node as the Connection settings screen shows it. */
export interface RelayRegionRow {
  id: string;
  origin: string;
  /** The list's base name, in English. */
  name: string;
  /** Localized display names by language tag, as the list gives them. */
  names: Record<string, string>;
  state: string;
  /** The node requires certificate pinning for both dialing and measurement. */
  pinned: boolean;
  /** This device's round trip in milliseconds, null before a measurement or after one failed. */
  rtt: number | null;
  /** Whether a measurement finished (distinguishes "not yet" from "failed" for display). */
  measured: boolean;
  /** Cloud tier group (`'official'`, `'community'`, or `'main'`), omitted on own rows. */
  group?: RelayGroup | 'main';
}

/** The whole relay state the UI reads, replaced as one object on every change. */
export interface RelayRegionSnapshot {
  loaded: boolean;
  measuring: boolean;
  relayOn: boolean;
  /** The preference in its stored form: `auto` or `official:<id>`. */
  preference: string;
  officialOnly: boolean;
  rdNodes: RdNode[];
  rows: RelayRegionRow[];
  sponsorRows: RelayRegionRow[];
  ownRows: RelayRegionRow[];
}

export function emptyRelaySnapshot(): RelayRegionSnapshot {
  return { loaded: false, measuring: false, relayOn: true, preference: 'auto', officialOnly: false, rdNodes: [],
    rows: [], sponsorRows: [], ownRows: [] };
}

export interface RelayHostStatus {
  ownOrigin: string | null;
  usesOfficial: boolean;
  ownRelays?: OwnRelayEndpoint[];
  groups?: RelayGroup[];
  policy?: RelayPolicy;
}

interface RegisteredHostRelay {
  relay: HostRelay;
  own: OwnRelayEndpoint | null;
  owns: OwnRelayEndpoint[];
  groups?: RelayGroup[];
  policy?: RelayPolicy;
  usesOfficial: boolean;
}

interface DiscoveryCandidate {
  url: string;
  pin?: string;
  rtt: number | null;
  order: number;
}

interface MirrorCandidate {
  region: ListedRegion;
  tier: number;
  score: number | null;
  unknownPenalty: number;
  order: number;
}

interface RegionsFetchAnswer {
  status: number;
  body: string;
  etag: string | null;
}

interface KnownRegionEntry {
  region: ListedRegion;
  serial: number;
}

interface ForwardedRegionListEntry {
  signed: SignedRegionList;
  list: RegionList;
}

/** Active nodes, with any currently used origins retained, in use first then by RTT. */
export function relayRowsForDisplay(rows: RelayRegionRow[], used: string[]): RelayRegionRow[] {
  const active = rows.filter((row: RelayRegionRow): boolean => row.state === 'active');
  const shown = active.length > 0 ? active : rows.filter((row: RelayRegionRow): boolean => row.origin === RELAY_URL);
  for (const origin of used.slice().sort()) {
    if (shown.some((row: RelayRegionRow): boolean => row.origin === origin)) {
      continue;
    }
    const known = rows.find((row: RelayRegionRow): boolean => row.origin === origin);
    shown.push(known ?? {
      id: origin === RELAY_URL ? 'main' : parseHttpOrigin(origin)?.hostname.split('.')[0] ?? origin,
      origin, name: origin === RELAY_URL ? 'Main relay' : '', names: {}, state: 'known', pinned: false, rtt: null, measured: false,
    });
  }
  return shown.sort((a: RelayRegionRow, b: RelayRegionRow): number => {
    const aUsed = used.includes(a.origin);
    const bUsed = used.includes(b.origin);
    if (aUsed !== bUsed) {
      return aUsed ? -1 : 1;
    }
    return (a.rtt ?? Number.POSITIVE_INFINITY) - (b.rtt ?? Number.POSITIVE_INFINITY) || 0;
  });
}

class RelayRegionStore {
  /** Invoked after every state publish; the app store resends `relay.prefer` on it. */
  onStateChange: (() => void) | null = null;
  private filesDir: string = '';
  private prefs: preferences.Preferences | undefined;
  private history: RelayHistory = {};
  private readonly retrying: Map<string, RelayRetry> = new Map();
  private retryAt: number = 0;
  private retryTimer: number = -1;
  private retryOnReturn: boolean = false;
  private waitingForNetwork: boolean = false;
  private signed: SignedRegionList | null = null;
  private list: RegionList | null = null;
  private serial: number = -1;
  private etag: string | null = null;
  private sponsorList: RegionList | null = null;
  /** `sponsorList` as it was signed. */
  private sponsorSigned: SignedRegionList | null = null;
  private sponsorSerial: number = -1;
  private sponsorKnown: Map<string, KnownRegionEntry> = new Map();
  private needsSponsorPoolRefresh: boolean = false;
  private times: Map<string, RelayMeasureRecord> = new Map();
  private drainedUntil: Map<string, number> = new Map();
  private readonly failureTracker: PathTimes = new PathTimes((): number => this.now());
  private legsByHost: Map<string, HostLegRegion[]> = new Map();
  private hostSerials: Map<string, number> = new Map();
  private hostMessages: Map<string, number> = new Map();
  /** The sponsor nodes each host is signed in to, apart from its official ones in `legsByHost`. */
  private sponsorLegsByHost: Map<string, HostLegRegion[]> = new Map();
  private sponsorMessages: Map<string, number> = new Map();
  private nodeTokensAskedAt: number | null = null;
  /** Counts the times a token came for a node that had none. */
  nodeTokensRevision: number = 0;
  private known: Map<string, KnownRegionEntry> = new Map();
  private forwardedLists: ForwardedRegionListEntry[] = [];
  private registeredRelays: Map<string, RegisteredHostRelay> = new Map();
  private hostRoutePreferences: Map<string, HostRelayRoutePreference> = new Map();
  private hostRelayIds: Map<string, string | null> = new Map();
  private ownRelays: Map<string, OwnRelayEndpoint> = new Map();
  private hostOwn: Map<string, RelayOwnEndpoint> = new Map();
  private hostOwns: Map<string, RelayOwnEndpoint[]> = new Map();
  private hostGroups: Map<string, RelayGroup[]> = new Map();
  private hostPolicies: Map<string, RelayPolicy> = new Map();
  private ownTimes: Map<string, RelayMeasureRecord> = new Map();
  private relayTokensFeature: boolean | null = null;
  private regionsFeature: boolean | null = null;
  private featuresAt: number | null = null;
  private readingFeatures: Promise<void> | null = null;
  private foreground: boolean = true;
  private lastListAttempt: number | null = null;
  private lastListSuccess: number | null = null;
  private refreshing: Promise<void> | null = null;
  private loading: Promise<void> = Promise.resolve();
  private initialized: boolean = false;
  private manualMeasurement: Promise<void> | null = null;
  private manualMeasurementToken: number = 0;
  private manualCancelResolve: (() => void) | null = null;
  private lastOfficialSession: number = -1;
  private readonly repeatedCooldownOrigins: Set<string> = new Set();
  private rdApproved: string = '';
  private readonly measureScheduler: RelayMeasureScheduler = new RelayMeasureScheduler({
    now: (): number => this.now(),
    canMeasure: (target: RelayMeasureTarget): boolean => this.canMeasure(target),
    lastMeasured: (target: RelayMeasureTarget): RelayMeasureRecord | undefined =>
      (target.own ? this.ownTimes : this.times).get(target.origin),
    probe: (target: RelayMeasureTarget, signal: CancelSignal): Promise<number | null> =>
      this.ping(target.origin, target.pin, signal),
    record: (target: RelayMeasureTarget, rtt: number | null, at: number): void =>
      this.recordMeasurement(target, rtt, at),
    onMeasuringChange: (): void => this.publish(),
  });
  // Keep raw timings for display. This second queue never blocks the first reading or its UI.
  private readonly waits: Map<string, WaitRecord> = new Map();
  private waitsChanged: boolean = false;
  private cellularOnly: boolean | null = null;
  private readonly waitScheduler: RelayMeasureScheduler = new RelayMeasureScheduler({
    now: (): number => this.now(),
    canMeasure: (target: RelayMeasureTarget): boolean => this.canTimeWait(target),
    lastMeasured: (target: RelayMeasureTarget): RelayMeasureRecord | undefined =>
      this.waits.get(relayMeasureTargetKey(target)),
    probe: (target: RelayMeasureTarget, signal: CancelSignal): Promise<number | null> =>
      this.timeWait(target, signal),
    record: (target: RelayMeasureTarget, rtt: number | null, at: number): void => {
      if (!this.canTimeWait(target)) return;
      const before = this.waitForOrigin(target.origin, target.own);
      const key = relayMeasureTargetKey(target);
      const wait = rtt ?? this.waits.get(key)?.wait ?? null;
      this.waits.set(key, { rtt, at, wait });
      if (before !== this.waitForOrigin(target.origin, target.own)) this.waitsChanged = true;
    },
    onMeasuringChange: (): void => {
      // Publishing resends preferences to every connected host. Do it once per batch.
      if (!this.waitScheduler.isMeasuring && this.waitsChanged) {
        this.waitsChanged = false;
        if (this.foreground) this.publish();
      }
    },
    // Each ping has its own deadline. One run includes twenty of them.
    probeTimeoutMs: 0,
  });
  relayOn: boolean = true;
  officialOnly: boolean = false;
  private officialRelayAllowed: (() => boolean) | null = null;
  private ownRelayAllowed: ((origin: string) => boolean) | null = null;
  /** Only the active company has a socket registry. Personal connections use the original dialer. */
  companyRelays?: OwnRelayAccess;
  private readonly rdListeners: Set<() => void> = new Set();
  private readonly rd: RdGrantStore = new RdGrantStore({
    account: (): string => this.rdAccount(),
    session: (): number => accountSession.sessionGeneration,
    now: (): number => Date.now(),
    ready: async (): Promise<void> => {
      await this.loading;
      if (this.refreshing) await this.refreshing;
    },
    exchange: () => accountSession.rdRelayToken(),
    preferredId: (): string | undefined => this.preference.kind === 'official' ? this.preference.id : undefined,
    refresh: (read: RdRead): Promise<boolean> => this.tryRefreshFromOrigin(RELAY_URL, null, read.etag, true, read),
    latency: (origin: string): number | null => this.rttForOrigin(origin),
    persist: async (history: string): Promise<void> => {
      if (!this.prefs) throw new Error('Missing relay preferences');
      this.prefs.putSync(KEY_RD_HISTORY, history);
      await this.prefs.flush();
    },
    changed: (): void => {
      this.notifyRd();
      this.publish();
    },
  });
  preference: RelayPreference = { kind: 'auto' };

  initialize(filesDir: string, context: common.Context): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    this.filesDir = filesDir;
    accountSession.relayTokenAllowed = (): boolean => this.officialActive() && this.relayTokensFeature !== false;
    accountSession.onRelayTokenChanged = (): void => {
      this.etag = null;
      this.needsSponsorPoolRefresh = true;
      this.publish();
    };
    try {
      this.prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
      this.relayOn = this.readBool(KEY_RELAY_ON, true);
      this.preference = parseRelayPreference(this.readString(KEY_PREFERRED, 'auto'));
      this.officialOnly = this.readBool(KEY_OFFICIAL_ONLY, false);
      this.rd.restore(this.readString(KEY_RD_HISTORY, ''));
      this.rdApproved = this.readString(KEY_RD_APPROVAL, '');
    } catch {
      this.prefs = undefined;
    }
    try {
      const saved = this.readString(KEY_RELAY_REST, '');
      if (saved) this.history = parseRelayHistory(JSON.parse(saved), Date.now());
    } catch {
      // A damaged local history must not affect the signed lists or the user's choices.
      this.history = {};
    }
    this.loading = this.loadCache();
    this.publish();
    // The periodic check keeps the list fresh and re-times stale regions while foregrounded.
    const beat = (): void => {
      void this.tick();
      setTimeout(beat, 60000);
    };
    setTimeout(beat, 60000);
    void this.tick();
  }

  private readBool(key: string, fallback: boolean): boolean {
    const value = this.prefs?.getSync(key, fallback);
    return typeof value === 'boolean' ? value : fallback;
  }

  private readString(key: string, fallback: string): string {
    const value = this.prefs?.getSync(key, fallback);
    return typeof value === 'string' ? value : fallback;
  }

  private writePref(key: string, value: string | boolean): void {
    if (this.prefs === undefined) {
      return;
    }
    try {
      this.prefs.putSync(key, value);
      void this.prefs.flush().catch((): void => {});
    } catch {
      // A lost preference write only costs the change across a restart.
    }
  }

  private saveHistory(): void {
    const saved: SavedRelayHistory = { version: 1, nodes: this.history };
    this.writePref(KEY_RELAY_REST, JSON.stringify(saved));
  }

  /** Only a change in rest deadlines needs to refresh both sets of preferences. */
  private recordRelay(event: RelayEvent): boolean {
    const previous = this.history;
    this.history = relayEvent(previous, RELAY_URL, event, Date.now());
    this.saveHistory();
    return Object.keys(previous).concat(Object.keys(this.history)).some((origin: string): boolean =>
      (previous[origin]?.until ?? 0) !== (this.history[origin]?.until ?? 0));
  }

  /** A saved URL is not authority to contact a node. Require a current list and its pin. */
  private retryRegion(origin: string): ListedRegion | null {
    if (origin === RELAY_URL) return null;
    const list = this.list;
    const local = list !== null && list.serial >= this.serial ? regionListRegionByOrigin(list, origin) : null;
    const region = local ?? this.forwardedRegionByOrigin(origin) ?? this.sponsorInUse(origin);
    if (region === null || region.origin !== origin || region.state !== 'active' ||
      !isCloudRelayGroupAllowed(regionGroupOf(region))) return null;
    return region.pin !== null || trustedRelay(origin, RELAY_URL) ? region : null;
  }

  private currentRetry(origin: string, retry: RelayRetry): boolean {
    const region = this.retryRegion(origin);
    return retry.session === accountSession.sessionGeneration && this.history[origin]?.until === retry.until &&
      region !== null && region.id === retry.id && region.pin === retry.pin;
  }

  /** Keep just the nearest deadline. A positive deadline stays pending until a retry answers or a dial joins. */
  private scheduleRetries(): void {
    const active = this.foreground && this.officialActive() && !this.waitingForNetwork;
    this.retrying.forEach((retry: RelayRetry, origin: string): void => {
      if (!active || this.retryOnReturn || !this.currentRetry(origin, retry)) {
        this.retrying.delete(origin);
        retry.controller.abort();
      }
    });
    const now = Date.now();
    if (active && this.retryOnReturn) {
      this.retryOnReturn = false;
      const previous = this.history;
      this.history = relayEvent(previous, RELAY_URL, { kind: 'network' }, now);
      // As on iOS, a network change makes each outstanding retry due immediately.
      for (const origin of Object.keys(this.history)) {
        this.history[origin].until = Math.min(previous[origin].until, now);
      }
      this.saveHistory();
    }
    let next = 0;
    if (active) {
      for (const origin of Object.keys(this.history)) {
        const until = this.history[origin].until;
        if (until === 0 || this.retrying.has(origin)) continue;
        const region = this.retryRegion(origin);
        if (region === null) continue;
        if (until <= now) {
          const retry: RelayRetry = {
            id: region.id, pin: region.pin, until, session: accountSession.sessionGeneration, controller: new CancelController(),
          };
          this.retrying.set(origin, retry);
          void this.retryRelay(origin, retry);
        } else if (next === 0 || until < next) {
          next = until;
        }
      }
    }
    if (next === this.retryAt) return;
    if (this.retryAt !== 0) clearTimeout(this.retryTimer);
    this.retryAt = next;
    if (next !== 0) {
      this.retryTimer = setTimeout((): void => {
        this.retryAt = 0;
        this.scheduleRetries();
      }, next - now);
    }
  }

  private async retryRelay(origin: string, retry: RelayRetry): Promise<void> {
    let reached = false;
    try {
      reached = await this.checkReachable(origin, retry.pin, retry.controller.signal);
    } catch {
      // Only a transport failure counts. An HTTP refusal still proves reachability.
    }
    if (this.retrying.get(origin) !== retry) return;
    this.retrying.delete(origin);
    if (!this.foreground || !this.officialActive() || !this.currentRetry(origin, retry)) return;
    const now = Date.now();
    this.history = relayEvent(this.history, RELAY_URL, { kind: 'reachable', url: origin }, now);
    if (!reached) this.history = relayEvent(this.history, RELAY_URL, { kind: 'unreachable', url: origin }, now);
    this.saveHistory();
    this.publish();
  }

  /** One unauthenticated GET, independent of the warm-up and timed pings. */
  private async checkReachable(origin: string, pin: string | null, signal: CancelSignal): Promise<boolean> {
    const timeout = REGION_TIMING.pingTimeout;
    if (pin !== null) {
      return (await pinnedHttpGet(origin, PING_PATH, pin, undefined, timeout, signal)) !== null;
    }
    const request = http.createHttp();
    const destroy = (): void => {
      try {
        request.destroy();
      } catch {
        // The native request may already have closed after answering.
      }
    };
    const detach = signal.onCancel(destroy);
    try {
      await request.request(origin + PING_PATH, {
        method: http.RequestMethod.GET, usingCache: false, connectTimeout: timeout, readTimeout: timeout,
      });
      return true;
    } finally {
      detach();
      if (!signal.aborted) destroy();
    }
  }

  private cachePath(): string {
    return `${this.filesDir}/${CACHE_FILE}`;
  }

  private now(): number {
    return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
  }

  private async loadCache(): Promise<void> {
    if (this.filesDir.length === 0) {
      return;
    }
    try {
      if (!fileIo.accessSync(this.cachePath())) {
        return;
      }
      const cache = parseRegionCache(fileIo.readTextSync(this.cachePath()));
      if (cache === null) {
        return;
      }
      this.serial = cache.serial;
      this.sponsorSerial = cache.sponsorSerial ?? -1;
      let restoredAny = false;
      if (cache.signed !== null) {
        const list = await verifySignedRegionList(cache.signed, RELAY_URL);
        if (list !== null) {
          if (list.serial > this.serial) {
            this.serial = list.serial;
          }
          this.signed = cache.signed;
          this.list = list;
          // If the local list lags behind the persisted serial floor, clear ETag so the next refresh
          // fetches a fresh list rather than keeping a stale conditional ETag.
          this.etag = list.serial >= this.serial ? cache.etag : null;
          this.rememberRegions(list);
          restoredAny = true;
        }
      }
      if (cache.forwardedSigned !== undefined && cache.forwardedSigned.length > 0) {
        const verifiedForwarded: ForwardedRegionListEntry[] = [];
        for (let i = 0; i < cache.forwardedSigned.length && i < MAX_FORWARDED_SIGNED_LISTS; i++) {
          const item = cache.forwardedSigned[i];
          const verified = await verifySignedRegionList(item, RELAY_URL);
          if (verified === null) {
            continue;
          }
          if (verified.serial > this.serial) {
            this.serial = verified.serial;
          }
          this.rememberRegions(verified);
          verifiedForwarded.push({ signed: item, list: verified });
          restoredAny = true;
        }
        // Only forwarded lists meeting the restored serial floor can grant SPKI pin trust.
        this.forwardedLists = verifiedForwarded.filter(
          (entry: ForwardedRegionListEntry): boolean => entry.list.serial >= this.serial
        );
        if (this.list !== null && this.list.serial < this.serial) {
          this.etag = null;
        }
      }
      if (restoredAny) {
        this.publish();
      }
    } catch {
      // A corrupt cache is simply refetched.
    }
  }

  private saveCache(): void {
    if (this.filesDir.length === 0) {
      return;
    }
    try {
      const forwardedSigned: SignedRegionList[] = [];
      for (let i = 0; i < this.forwardedLists.length; i++) {
        const entry = this.forwardedLists[i];
        if (entry.list.serial >= this.serial) {
          forwardedSigned.push(entry.signed);
        }
      }
      const cache: RegionListCache = { version: 1, signed: this.signed, etag: this.etag, serial: this.serial };
      if (forwardedSigned.length > 0) {
        cache.forwardedSigned = forwardedSigned.slice(-MAX_FORWARDED_SIGNED_LISTS);
      }
      if (this.sponsorSerial >= 0) {
        cache.sponsorSerial = this.sponsorSerial;
      }
      const temporary = `${this.cachePath()}.tmp`;
      const file = fileIo.openSync(temporary,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        const encoded = serializeRegionCache(cache);
        if (fileIo.writeSync(file.fd, encoded) !== encoded.length) {
          return;
        }
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(temporary, this.cachePath());
    } catch {
      // Losing the cache costs one refetch at the next cold start.
    }
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    this.scheduleRetries();
    this.rd.sync();
    if (foreground) {
      void this.tick();
    } else {
      this.cancelMeasurements();
    }
  }

  /**
   * Forgets the relays' failures on the network before, and cancels in-flight relay probes so stale
   * sockets never block retries.
   */
  networkChanged(cellularOnly?: boolean | null, changed: boolean = true): void {
    this.cellularOnly = cellularOnly ?? null;
    this.waitingForNetwork = cellularOnly === null;
    if (changed) {
      this.nodeTokensAskedAt = null;
      accountSession.resetRelayRenewal?.();
    }
    if (changed && Object.keys(this.history).length > 0) this.retryOnReturn = true;
    this.scheduleRetries();
    const cleared = this.failureTracker.clearFailures() || this.waits.size > 0;
    this.repeatedCooldownOrigins.clear();
    this.waits.clear();
    this.waitsChanged = false;
    this.cancelMeasurements();
    if (cleared) {
      this.publish();
    }
    // The first reading may already be fresh when the network becomes known.
    if (cellularOnly === false && this.foreground) {
      const targets: RelayMeasureTarget[] = [];
      for (const origin of this.times.keys()) {
        targets.push({ origin, pin: this.measuredPinOf(origin), own: false });
      }
      for (const own of this.ownRelays.values()) {
        targets.push({ origin: own.url, pin: own.pin ?? null, own: true });
      }
      void this.waitScheduler.schedule(targets, false).catch((): void => {});
    }
  }

  /** Cancels any pending or active speed test and clears in-flight state immediately. */
  cancelMeasurements(): void {
    const hadManual = this.manualMeasurement !== null;
    const cancelResolve = this.manualCancelResolve;
    this.manualMeasurementToken++;
    this.manualMeasurement = null;
    this.manualCancelResolve = null;
    this.waitScheduler.cancel();
    const cancelledScheduler = this.measureScheduler.cancel();
    if (cancelResolve !== null) {
      cancelResolve();
    }
    if (hadManual && !cancelledScheduler) {
      this.publish();
    }
  }

  private cancelOfficialMeasurements(): void {
    this.waitScheduler.cancelWhere((target: RelayMeasureTarget): boolean => !target.own);
    this.measureScheduler.cancelWhere((target: RelayMeasureTarget): boolean => !target.own);
  }

  /** Syncs official relay activity when the user signs in, switches account, or signs out. */
  accountChanged(): void {
    const generation = accountSession.sessionGeneration;
    if (!this.officialActive() || (this.lastOfficialSession !== -1 && this.lastOfficialSession !== generation)) {
      this.cancelOfficialMeasurements();
    }
    if (this.rdApproved && (accountSession.state.status === 'signedOut' ||
      (this.lastOfficialSession !== -1 && this.lastOfficialSession !== generation))) {
      this.rdApproved = '';
      this.writePref(KEY_RD_APPROVAL, '');
    }
    this.lastOfficialSession = generation;
    this.nodeTokensAskedAt = null;
    const previous = this.sponsorList;
    if (previous !== null) {
      this.sponsorList = clearRegionListPoolPreference(previous);
    }
    this.etag = null;
    this.needsSponsorPoolRefresh = true;
    this.rd.sync();
    this.publish();
    if (this.officialActive() && this.foreground) {
      void this.tick();
    }
  }

  setRelayOn(on: boolean): void {
    if (this.relayOn === on) {
      return;
    }
    if (!on && this.officialActive()) {
      accountSession.discardRelayToken();
      this.etag = null;
      this.needsSponsorPoolRefresh = true;
    }
    this.relayOn = on;
    if (!on) {
      this.cancelOfficialMeasurements();
    }
    this.rd.sync();
    this.writePref(KEY_RELAY_ON, on);
    this.publish();
    if (on) {
      void this.tick();
    }
  }

  private rdAccount(): string {
    return this.foreground && this.officialActive() && !this.officialOnly && this.regionsFeature !== false &&
      this.relayTokensFeature !== false ? accountSession.state.reading?.account.id ?? '' : '';
  }

  rdAccountCurrent(account: string): boolean {
    return !!account && accountSession.state.status === 'signedIn' && accountSession.state.reading?.account.id === account;
  }

  setOfficialOnly(value: boolean): void {
    if (value === this.officialOnly) return;
    this.officialOnly = value;
    if (value) this.waitScheduler.cancelWhere((target: RelayMeasureTarget): boolean => this.isSponsorOrigin(target.origin));
    if (value && this.sponsorList !== null) {
      this.sponsorList = clearRegionListPoolPreference(this.sponsorList);
    }
    if (!value) {
      this.etag = null;
      this.needsSponsorPoolRefresh = true;
    }
    this.writePref(KEY_OFFICIAL_ONLY, value);
    this.rd.sync();
    this.publish();
    if (!value && this.rdAccount()) void this.refreshList();
    if (this.sponsorsOn()) {
      const origins: Set<string> = new Set();
      for (const legs of this.sponsorLegsByHost.values()) {
        for (const leg of legs) origins.add(leg.region.origin);
      }
      void this.measureSponsors(Array.from(origins));
    }
  }

  allowsRdRelay(hostId: string, relay: HostRelay): boolean {
    if (!this.rdAccount() || this.hostRoutePreference(hostId) === 'own') return false;
    const groups = this.hostGroups.get(relay.id) ?? relay.groups;
    return groups ? groups.includes('community') : !isOwnRelay(relay, RELAY_URL);
  }

  isSponsorOrigin(origin: string): boolean {
    const normalized = this.normalizeOrigin(origin);
    if (this.rd.isSponsor(normalized)) {
      return true;
    }
    if (this.sponsorList !== null && regionListRegionByOrigin(this.sponsorList, normalized) !== null) {
      return true;
    }
    return this.sponsorKnown.has(normalized);
  }

  /** Pro routing pool for `origin`, strictly from this device's own authenticated sponsor view. */
  proPool(origin: string): ProSponsorPool | undefined {
    const normalized = this.normalizeOrigin(origin);
    const current = this.sponsorList;
    if (current === null) {
      return undefined;
    }
    const local = regionListRegionByOrigin(current, normalized);
    if (local !== null) {
      return local.proPool;
    }
    if (this.sponsorKnown.has(normalized)) {
      for (let i = 0; i < current.regions.length; i++) {
        if (current.regions[i].proPool !== undefined) {
          return 'sponsor';
        }
      }
    }
    return undefined;
  }

  /** Verified sponsor list from this device's own catalog reads, with Pro pools cleared when unauthenticated. */
  verifiedSponsorList(): RegionList | null {
    return this.sponsorList;
  }

  private proPoolForRegion(region: ListedRegion): ProSponsorPool | undefined {
    if (region.operator !== 'sponsor') {
      return undefined;
    }
    const current = this.sponsorList;
    if (current === null) {
      return undefined;
    }
    const local = regionListRegionById(current, region.id);
    if (local !== null && local.origin === region.origin && local.pin === region.pin) {
      return local.proPool;
    }
    for (let i = 0; i < current.regions.length; i++) {
      if (current.regions[i].proPool !== undefined) {
        return 'sponsor';
      }
    }
    return undefined;
  }

  private rememberSponsorRegions(list: RegionList): void {
    for (let i = 0; i < list.regions.length; i++) {
      const region = list.regions[i];
      const existing = this.sponsorKnown.get(region.origin);
      if (existing === undefined || list.serial >= existing.serial) {
        this.sponsorKnown.set(region.origin, { region, serial: list.serial });
      }
    }
  }

  /** Keeps the serial of a sponsors' list just taken, so an older one is refused after a restart too. */
  private raiseSponsorSerial(serial: number): void {
    if (serial <= this.sponsorSerial) return;
    this.sponsorSerial = serial;
    this.saveCache();
  }

  private verifiedSponsorRegion(origin: string): ListedRegion | null {
    const normalized = this.normalizeOrigin(origin);
    const list = this.sponsorList;
    if (list !== null && list.serial >= this.sponsorSerial) {
      const listed = regionListRegionByOrigin(list, normalized);
      if (listed !== null) {
        return listed;
      }
    }
    const known = this.sponsorKnown.get(normalized);
    if (known !== undefined && known.serial >= this.sponsorSerial) {
      return known.region;
    }
    return null;
  }

  onRdChange(callback: () => void): () => void {
    this.rdListeners.add(callback);
    return (): void => { this.rdListeners.delete(callback); };
  }

  private notifyRd(): void {
    for (const callback of this.rdListeners) callback();
  }

  isRdGrantCurrent(grant: RdGrant): boolean {
    return this.rd.current(grant);
  }

  // A yes follows one signed node across desktops and windows, never a grant or its token.
  async rdApproval(account: string, node: RdNode): Promise<RdApproval> {
    const generation = accountSession.sessionGeneration;
    const scope = accountScopeKey();
    const binding = [scope, account, node.id, String(node.generation), node.pin].join('\0');
    const digest = encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(binding)));
    const current = (): boolean => accountSession.sessionGeneration === generation &&
      accountScopeKey() === scope && this.rdAccountCurrent(account) && this.rdAccount() === account;
    const approval: RdApproval = {
      approved: (): boolean => current() && this.rdApproved === digest,
      remember: (): void => {
        if (!current()) return;
        this.rdApproved = digest;
        this.writePref(KEY_RD_APPROVAL, digest);
      },
    };
    return approval;
  }

  desktopNodes(): RdNode[] {
    // Settings can show the signed catalog before this account has any video grants.
    const nodes = this.rd.visible().filter((node: RdNode): boolean => this.rd.switchTarget(node) !== undefined);
    return rankRdNodes(nodes, (origin: string): number | null => this.rttForOrigin(origin));
  }

  async refreshDesktopNodes(previous?: RdNode): Promise<void> {
    if (previous ? this.rd.switchTarget(previous) !== undefined : this.desktopNodes().length > 0) return;
    await this.rdGrant(undefined, previous);
  }

  async confirmDesktopSwitch(node: RdNode, allowed: () => boolean,
    ask: () => Promise<boolean>): Promise<RdSwitch | undefined> {
    const target = this.rd.switchTarget(node);
    if (!target || !allowed()) return undefined;
    const approval = await this.rdApproval(this.rdAccount(), node);
    const current = (): boolean => allowed() && this.rd.switchTarget(node)?.authorization === target.authorization;
    if (!current() || !await ask() || !current()) return undefined;
    approval.remember();
    return approval.approved() ? target : undefined;
  }

  async rdGrant(previous?: RdGrant, preferred?: RdNode): Promise<RdGrant | null> {
    return this.rd.acquire(previous, false, false, preferred);
  }

  async renewRdGrant(previous: RdGrant, rejected: boolean): Promise<RdGrant | null> {
    return this.rd.acquire(previous, true, rejected);
  }

  /** Takes a host's `relay.sponsors`, as `adoptHostRegions` takes its `relay.regions`. */
  async adoptHostSponsors(relayHostId: string, raw: Object): Promise<void> {
    await this.loading;
    const message = raw as Record<string, Object>;
    if (message?.['type'] !== 'relay.sponsors') return;
    const sequence = (this.sponsorMessages.get(relayHostId) ?? 0) + 1;
    this.sponsorMessages.set(relayHostId, sequence);
    const signed = parseSignedRegionList(message['list']);
    const catalog = signed && await verifyRdSponsors(signed, RELAY_URL);
    if (catalog) await this.rd.remember(catalog);
    const verified = signed && await verifySignedRegionList(signed, RELAY_URL, REGION_SIGNING_KEYS, 'sponsors');
    let forwarded: RegionList | null = null;
    if (verified !== null && verified.serial >= this.sponsorSerial) {
      this.raiseSponsorSerial(verified.serial);
      // Host-forwarded sponsor catalogs identify nodes, never this account's Pro pool plan.
      forwarded = clearRegionListPoolPreference(verified);
      this.rememberSponsorRegions(forwarded);
    }
    const reported = parseRelaySponsorsMessage(raw);
    if (reported === null || this.sponsorMessages.get(relayHostId) !== sequence || !this.officialActive()) return;
    const own = this.sponsorList;
    const legs: HostLegRegion[] = [];
    for (const entry of reported.regions) {
      const region = (forwarded === null ? null : regionListRegionById(forwarded, entry.id)) ??
        (own === null ? null : regionListRegionById(own, entry.id));
      if (region !== null && region.state === 'active') legs.push({ region, hostRtt: entry.rtt });
    }
    if (legs.length === 0 && forwarded === null) return;
    this.sponsorLegsByHost.set(relayHostId, legs);
    this.publish();
    if (!this.sponsorsOn()) return;
    if (!accountSession.hasRelayToken) await this.ensureRelayToken();
    await this.measureSponsors(legs.map((leg: HostLegRegion): string => leg.region.origin));
  }

  /** Times those of `origins` still in use, each through the pin its signed entry gives. */
  private async measureSponsors(origins: string[]): Promise<void> {
    await this.measureOrigins(origins.filter((origin: string): boolean => this.sponsorInUse(origin) !== null));
  }

  /** The sponsor node at `origin` while nodes like it are used and no official node has its place. */
  private sponsorInUse(origin: string): ListedRegion | null {
    const normalized = this.normalizeOrigin(origin);
    if (!this.sponsorsOn() || this.isOfficialOrigin(normalized)) return null;
    const region = this.verifiedSponsorRegion(normalized);
    if (region === null || region.state !== 'active' || region.pin === null) return null;
    const list = this.list;
    const official = (list !== null && list.serial >= this.serial ? regionListRegionById(list, region.id) : null) ??
      this.forwardedRegionById(region.id);
    return official === null ? region : null;
  }

  /** What a sponsor node is dialed with: its signed pin and the token made for it, never another. */
  sponsorNode(origin: string): SponsorNode | null {
    const region = this.sponsorInUse(origin);
    if (region === null || region.pin === null) return null;
    const node = accountSession.nodeCredential(region.id);
    if (node === null) return null;
    return {
      id: region.id, pin: region.pin, token: node.token, expiresAtMs: node.validUntil ?? node.expiresAtMs,
      independent: accountSession.usableRelayToken === null, sessionGeneration: accountSession.sessionGeneration,
      refused: (): boolean => accountSession.isRelayCredentialRefused(node.token),
    };
  }

  /** Whether `origin` is a sponsor node while the user keeps to the official ones. */
  isRelayBarred(origin: string): boolean {
    return this.officialOnly && this.isSponsorOrigin(origin) && !this.isOfficialOrigin(origin);
  }

  /** A host's sponsor nodes that may be dialed now; new tokens are asked for when one has none. */
  private sponsorLegs(relayHostId: string): HostLegRegion[] {
    const legs: HostLegRegion[] = [];
    const missing: string[] = [];
    for (const leg of this.sponsorLegsByHost.get(relayHostId) ?? []) {
      const region = this.sponsorInUse(leg.region.origin);
      if (region === null || region.id !== leg.region.id) continue;
      if (accountSession.nodeToken(region.id) === null) {
        missing.push(region.id);
        continue;
      }
      legs.push({ region: this.withLatestRegionPenalty(region), hostRtt: leg.hostRtt });
    }
    if (missing.length > 0) this.askNodeTokens(missing);
    return legs;
  }

  private askNodeTokens(nodes: string[]): void {
    const now = this.now();
    if (!accountSession.hasRelayToken ||
      (this.nodeTokensAskedAt !== null && now - this.nodeTokensAskedAt < NODE_TOKENS_RETRY_MS)) return;
    this.nodeTokensAskedAt = now;
    const generation = accountSession.sessionGeneration;
    void accountSession.renewRelayToken(false).then((): void => {
      if (generation !== accountSession.sessionGeneration || !this.officialActive()) return;
      if (!nodes.some((id: string): boolean => accountSession.nodeToken(id) !== null)) return;
      this.nodeTokensRevision++;
      this.publish();
    });
  }

  setPreference(preference: RelayPreference): void {
    if (relayPreferenceRaw(this.preference) === relayPreferenceRaw(preference)) {
      return;
    }
    this.preference = preference;
    this.writePref(KEY_PREFERRED, relayPreferenceRaw(preference));
    this.publish();
  }

  get preferring(): RelayPreference {
    if (this.preference.kind !== 'official' || this.preference.id === 'main') return this.preference;
    return effectiveRelayPreference(this.preference, this.knownRegionRows());
  }

  setHostRoutePreference(hostId: string, preference: HostRelayRoutePreference): void {
    const normalized = normalizeHostRelayRoute(preference) ?? 'follow';
    if (normalized === 'follow') {
      this.hostRoutePreferences.delete(hostId);
    } else {
      this.hostRoutePreferences.set(hostId, normalized);
    }
    this.notifyRd();
  }

  hostRoutePreference(hostId: string): HostRelayRoutePreference {
    return effectiveHostRelayPreference(this.hostRoutePreferences.get(hostId));
  }

  /** Returns the cloud tier (`'official'`, `'community'`, or `'main'`) for an official relay origin. */
  cloudRelayGroup(origin: string): RelayGroup | 'main' {
    const normalized = this.normalizeOrigin(origin);
    if (normalized === RELAY_URL) {
      return 'main';
    }
    const region = this.verifiedRegion(normalized) ?? this.known.get(normalized)?.region ?? null;
    if (region !== null) {
      return regionGroupOf(region);
    }
    return 'community';
  }

  /** Returns the host's last reported connected state for one own relay, or undefined if unknown. */
  isOwnRelayConnected(hostId: string, origin: string): boolean | undefined {
    const relayId = this.hostOwns.has(hostId) ? hostId : (this.hostRelayIds.get(hostId) ?? hostId);
    const list = this.hostOwns.get(relayId);
    if (list === undefined) {
      return undefined;
    }
    const normalized = this.normalizeOrigin(origin);
    for (let i = 0; i < list.length; i++) {
      if (list[i].url === normalized) {
        return list[i].connected;
      }
    }
    return undefined;
  }

  /** Resolves effective routing policy for a host combining live `relay.own` policy + per-host override. */
  resolveEffectivePolicyForHost(
    relay: HostRelay,
    hostId: string,
    routePreference?: HostRelayRoutePreference,
  ): EffectiveRelayPolicy {
    const liveOwns = this.liveOwnEndpointsForRelayId(relay.id);
    const livePolicy = this.hostPolicies.get(relay.id);
    const routePref = routePreference ?? this.hostRoutePreferences.get(hostId);
    return resolveEffectiveRelayPolicy(relay, routePref, livePolicy, liveOwns.length > 0 ? liveOwns : undefined, RELAY_URL);
  }

  private liveOwnEndpointsForRelayId(relayId: string): OwnRelayEndpoint[] {
    const liveList = this.hostOwns.get(relayId);
    if (liveList !== undefined && liveList.length > 0) {
      const out: OwnRelayEndpoint[] = [];
      for (let i = 0; i < liveList.length; i++) {
        const item = liveList[i];
        const ep: OwnRelayEndpoint = { url: item.url };
        if (item.pin !== null) ep.pin = item.pin;
        if (item.id !== undefined) ep.id = item.id;
        if (item.name !== undefined && item.name !== null) ep.name = item.name;
        out.push(ep);
      }
      return out;
    }
    const single = this.hostOwn.get(relayId);
    if (single !== undefined) {
      return [single.pin !== null ? { url: single.url, pin: single.pin } : { url: single.url }];
    }
    return [];
  }

  matchesPreference(origin: string, relay: HostRelay): boolean {
    const preference = this.preferring;
    const owns = hostOwnRelays(relay, RELAY_URL);
    const matchesOwn = owns.some((ep: OwnRelayEndpoint): boolean => ep.url === origin);
    if (preference.kind === 'own') return origin === preference.origin && matchesOwn;
    if (preference.kind !== 'official' || matchesOwn) return false;
    if (preference.id === 'main') return origin === RELAY_URL;
    if (this.isSponsorOrigin(origin) && !this.isOfficialOrigin(origin)) {
      // Match the verified legs used for the initial dial, including nodes with pinned IPs.
      return this.sponsorLegs(relay.id).some((leg: HostLegRegion): boolean =>
        leg.region.origin === origin && leg.region.id === preference.id);
    }
    const parsed = parseHttpOrigin(origin);
    const mainHostname = parseHttpOrigin(RELAY_URL)?.hostname;
    return this.known.get(origin)?.region.id === preference.id ||
      (this.list !== null && regionListRegionById(this.list, preference.id)?.origin === origin) ||
      this.forwardedRegionById(preference.id)?.origin === origin ||
      (parsed !== null && trustedRelay(origin, RELAY_URL) && !isIpHost(parsed.hostname) &&
        parsed.hostname !== mainHostname &&
        parsed.hostname.split('.')[0] === preference.id);
  }

  /**
   * Returns the relay origin that matches the active preference for this specific host,
   * or null when automatic ranking should run (e.g. preference is `auto`, belongs to another
   * host's own relay, or names an official region unavailable on this host).
   */
  preferredRelayOriginForHost(
    hostId: string,
    relay?: HostRelay,
    routePreference?: HostRelayRoutePreference,
    currentOrigin?: string
  ): string | null {
    const resolvedRelay = this.resolveHostRelayForId(hostId, relay);
    if (resolvedRelay === null) {
      return null;
    }
    const routePref = effectiveHostRelayPreference(routePreference ?? this.hostRoutePreferences.get(hostId));
    const rawOwns = hostOwnRelays(resolvedRelay, RELAY_URL);
    const owns = rawOwns.filter((ep: OwnRelayEndpoint): boolean => this.isOwnRelayOriginPermitted(ep.url));
    const fallbackOwn = ownRelayEndpoint(resolvedRelay, RELAY_URL);
    const own = owns.length > 0 ? owns[0] : (fallbackOwn !== null && this.isOwnRelayOriginPermitted(fallbackOwn.url) ? fallbackOwn : null);
    if (routePref.startsWith('prefer:own:')) {
      const targetOrigin = routePref.slice('prefer:own:'.length);
      const matched = owns.find((ep: OwnRelayEndpoint): boolean => ep.url === targetOrigin);
      if (matched === undefined || this.isDrained(matched.url) || this.isCoolingDown(matched.url)) {
        return null;
      }
      return matched.url;
    }
    if (routePref === 'own') {
      if (own === null || this.isDrained(own.url) || this.isCoolingDown(own.url)) {
        return null;
      }
      return own.url;
    }
    const preference = this.preferring;
    if (routePref === 'follow') {
      const effective = this.resolveEffectivePolicyForHost(resolvedRelay, hostId, routePref);
      if (effective.hasHostPolicy && effective.mode === 'priority') {
        // Initial dials follow the host's tiers. A comparison may honor a pick within or above this tier.
        if (currentOrigin === undefined || preference.kind !== 'official' || !this.officialActive()) return null;
        const endpoints = rawOwns.length > 0 ? rawOwns : this.liveOwnEndpointsForRelayId(resolvedRelay.id);
        const isOwn = endpoints.some((ep: OwnRelayEndpoint): boolean => ep.url === currentOrigin);
        const tier = relaySlotTierIndex(currentOrigin, isOwn, this.cloudRelayGroup(currentOrigin), effective.order);
        const targets = this.resolveTargets(resolvedRelay, { includeOfficial: true, hostId, routePreference: routePref });
        // Sponsor IDs come from the verified sponsor list, separate from the official regions.
        const picked = targets.find((ep: RelayEndpoint): boolean => ep.isPicked === true || ep.node === preference.id);
        return picked !== undefined && picked.tier !== undefined && picked.tier <= tier &&
          !picked.coolingDown && !this.isDrained(picked.origin) ? picked.origin : null;
      }
    }
    if (preference.kind === 'auto') {
      return null;
    }
    if ((routePref === 'official' || routePref === 'prefer:official' || routePref === 'prefer:community') &&
      preference.kind === 'own') {
      return null;
    }
    if (preference.kind === 'own') {
      const preferredOrigin = preference.origin;
      const matched = owns.find((ep: OwnRelayEndpoint): boolean => ep.url === preferredOrigin);
      if (matched === undefined || this.isDrained(matched.url) || this.isCoolingDown(matched.url)) {
        return null;
      }
      return matched.url;
    }
    if (!this.officialActive() || isOwnRelay(resolvedRelay, RELAY_URL)) {
      return null;
    }
    const available = this.resolveEndpoints(resolvedRelay, undefined, undefined, true, routePref);
    for (let i = 0; i < available.length; i++) {
      const origin = available[i];
      if (owns.some((ep: OwnRelayEndpoint): boolean => ep.url === origin)) {
        continue;
      }
      if (this.matchesPreference(origin, resolvedRelay)) {
        return this.isDrained(origin) || this.isCoolingDown(origin) ? null : origin;
      }
    }
    return null;
  }

  private resolveHostRelayForId(hostId: string, relay?: HostRelay): HostRelay | null {
    if (relay !== undefined) {
      return relay;
    }
    const relayId = this.registeredRelays.has(hostId) || this.legsByHost.has(hostId) ||
      this.hostOwn.has(hostId) || this.hostOwns.has(hostId)
      ? hostId
      : (this.hostRelayIds.get(hostId) ?? hostId);
    const registered = this.registeredRelays.get(relayId);
    const liveOwns = this.liveOwnEndpointsForRelayId(relayId);
    const liveGroups = this.hostGroups.get(relayId);
    const livePolicy = this.hostPolicies.get(relayId);
    if (registered !== undefined) {
      const effectiveOwns = liveOwns.length > 0 ? liveOwns : registered.owns;
      const out: HostRelay = { id: registered.relay.id, urls: registered.relay.urls.slice() };
      if (registered.relay.pin !== undefined) {
        out.pin = registered.relay.pin;
      }
      if (effectiveOwns.length > 0) {
        out.own = effectiveOwns[0];
        if (effectiveOwns.length > 1 || this.hostOwns.has(relayId) || registered.relay.owns !== undefined) {
          out.owns = effectiveOwns.slice();
        }
      }
      const groups = liveGroups ?? registered.groups;
      if (groups !== undefined) out.groups = groups.slice();
      const policy = livePolicy ?? registered.policy;
      if (policy !== undefined) out.policy = { mode: policy.mode, order: policy.order.slice() };
      return out;
    }
    if (liveOwns.length > 0 || this.legsByHost.has(relayId)) {
      const out: HostRelay = { id: relayId, urls: this.legsByHost.has(relayId) ? [RELAY_URL] : [] };
      if (liveOwns.length > 0) {
        out.own = liveOwns[0];
        if (liveOwns.length > 1 || this.hostOwns.has(relayId)) {
          out.owns = liveOwns.slice();
        }
      }
      if (liveGroups !== undefined) out.groups = liveGroups.slice();
      if (livePolicy !== undefined) out.policy = { mode: livePolicy.mode, order: livePolicy.order.slice() };
      return out;
    }
    return null;
  }

  private normalizeOrigin(origin: string): string {
    return parseHttpOrigin(origin)?.origin ?? origin;
  }

  /** Whether `origin` is a verified official Kettu relay (domain-trusted or SPKI-pinned). */
  isOfficialOrigin(origin: string): boolean {
    const normalized = this.normalizeOrigin(origin);
    if (normalized === RELAY_URL || trustedRelay(normalized, RELAY_URL)) {
      return true;
    }
    return this.officialPinOf(normalized) !== null;
  }

  private verifiedRegion(origin: string): ListedRegion | null {
    const normalized = this.normalizeOrigin(origin);
    const knownEntry = this.known.get(normalized);
    if (knownEntry !== undefined && knownEntry.serial >= this.serial) {
      return knownEntry.region;
    }
    const list = this.list;
    if (list !== null && list.serial >= this.serial) {
      const listed = regionListRegionByOrigin(list, normalized);
      if (listed !== null) {
        return listed;
      }
    }
    return this.forwardedRegionByOrigin(normalized);
  }

  private withLatestRegionPenalty(region: ListedRegion): ListedRegion {
    const latest = this.verifiedRegion(region.origin) ?? this.verifiedSponsorRegion(region.origin);
    const nextPenalty = latest !== null ? latest.penaltyMs : region.penaltyMs;
    const nextPool = this.proPoolForRegion(region);
    if (nextPenalty === region.penaltyMs && nextPool === region.proPool) {
      return region;
    }
    const updated: ListedRegion = {
      id: region.id,
      name: region.name,
      names: region.names,
      origin: region.origin,
      pin: region.pin,
      state: region.state,
      penaltyMs: nextPenalty,
    };
    if (region.bulk === true) updated.bulk = true;
    if (region.group !== undefined) updated.group = region.group;
    if (region.operator !== undefined) updated.operator = region.operator;
    if (nextPool !== undefined) updated.proPool = nextPool;
    return updated;
  }

  private withLatestPenalty(legs: HostLegRegion[]): HostLegRegion[] {
    return legs.map((leg: HostLegRegion): HostLegRegion => {
      const updated = this.withLatestRegionPenalty(leg.region);
      return updated === leg.region ? leg : { region: updated, hostRtt: leg.hostRtt };
    });
  }

  /** A relay reported it drains: try it last for a while; only official drains reread the official list. */
  noteDrain(origin: string, official: boolean = true): void {
    const normalized = this.normalizeOrigin(origin);
    this.drainedUntil.set(normalized, this.now() + REGION_TIMING.drained);
    if (official) {
      this.failed();
    } else {
      this.failed(normalized);
    }
  }

  /**
   * Without an origin, asks for a fresh signed list respecting the 30s retry gap.
   * With an origin, records a drop/timeout/dial failure, updating 90s single-drop and
   * 15m repeated-failure cooldowns and notifying listeners when `relay.prefer` changes.
   */
  failed(origin?: string, unexpected: boolean = true): void {
    if (origin !== undefined && origin.length > 0) {
      const normalized = this.normalizeOrigin(origin);
      const official = this.isOfficialOrigin(normalized) || this.isSponsorOrigin(normalized);
      const wasRepeated = official ? this.isRepeatedFailureCoolingDown(normalized) : false;
      const preferBefore = official ? JSON.stringify(this.preferredRegions()) : '';
      const restChanged = official && unexpected && !this.isDrained(normalized) &&
        this.recordRelay({ kind: 'dropped', url: normalized });
      this.failureTracker.failed(normalized);
      if (official) {
        const nowRepeated = this.isRepeatedFailureCoolingDown(normalized);
        if (nowRepeated) {
          this.repeatedCooldownOrigins.add(normalized);
        }
        const preferAfter = JSON.stringify(this.preferredRegions());
        if (restChanged || (!wasRepeated && nowRepeated) || preferBefore !== preferAfter) {
          this.publish();
        }
      }
      return;
    }
    this.lastListSuccess = null;
    if (this.officialActive() && this.foreground && this.refreshing === null &&
      (this.lastListAttempt === null || this.now() - this.lastListAttempt >= REGION_TIMING.retryGap)) {
      void this.refreshList();
    }
  }

  /** Number of failures recorded for `origin` within the 10-minute failure window. */
  recentFailureCount(origin: string): number {
    return this.failureTracker.recentFailureCount(this.normalizeOrigin(origin));
  }

  /** Whether `origin` is currently in 90s single-drop or 15m repeated-failure cooldown. */
  isCoolingDown(origin: string): boolean {
    return this.failureTracker.isCoolingDown(this.normalizeOrigin(origin));
  }

  /** Whether `origin` is currently in 15m repeated-failure cooldown. */
  isRepeatedFailureCoolingDown(origin: string): boolean {
    return this.failureTracker.isRepeatedFailureCoolingDown(this.normalizeOrigin(origin));
  }

  /** Whether `origin` is currently marked as draining. */
  isDrained(origin: string): boolean {
    return (this.drainedUntil.get(this.normalizeOrigin(origin)) ?? 0) > this.now();
  }

  /** Server-reported load penalty in milliseconds for an official or sponsor node, or 0 for own/unknown relays. */
  regionPenalty(origin: string): number {
    const normalized = this.normalizeOrigin(origin);
    const region = this.isOfficialOrigin(normalized) ? this.verifiedRegion(normalized) : this.sponsorInUse(normalized);
    if (region === null || !Number.isFinite(region.penaltyMs) || region.penaltyMs <= 0) {
      return 0;
    }
    return region.penaltyMs;
  }

  /** A relay dial try ended: an unreachable official relay records cooldown and refreshes the list. */
  dialed(origin: string, attempt: RelayAttempt, sent?: SponsorNode): void {
    if (attempt === 'refusedNodeToken') {
      if (sent && (sent.sessionGeneration === undefined || sent.sessionGeneration === accountSession.sessionGeneration) &&
        accountSession.dropNodeToken(sent.id, sent)) this.askNodeTokens([sent.id]);
      return;
    }
    if (attempt === 'joined' && origin !== RELAY_URL && (this.isOfficialOrigin(origin) || this.isSponsorOrigin(origin))) {
      if (this.recordRelay({ kind: 'joined', url: this.normalizeOrigin(origin) })) this.publish();
    }
    if (attempt === 'unreachable') {
      this.failed(origin);
      this.failed();
    }
  }

  stable(origin: string, since: number): void {
    const url = this.normalizeOrigin(origin);
    if (this.history[url] && this.recordRelay({ kind: 'stable', url, since })) this.publish();
  }

  /** Measured round trip to an official or own relay origin in milliseconds, if known. */
  rttForOrigin(origin: string): number | null {
    const official = this.times.get(origin);
    if (official !== undefined && official.rtt !== null) {
      return official.rtt;
    }
    const own = this.ownTimes.get(origin);
    if (own !== undefined && own.rtt !== null) {
      return own.rtt;
    }
    return null;
  }

  /** Display name of a known region by its origin, preferring the newest verified serial. */
  regionName(origin: string, language: string = ''): string | null {
    if (origin === RELAY_URL) {
      return null;
    }
    const knownEntry = this.known.get(origin);
    const listed = this.list !== null ? regionListRegionByOrigin(this.list, origin) : null;
    let region: ListedRegion | null = null;
    if (knownEntry !== undefined && (listed === null || this.list === null || knownEntry.serial >= this.list.serial)) {
      region = knownEntry.region;
    } else if (listed !== null) {
      region = listed;
    } else if (knownEntry !== undefined) {
      region = knownEntry.region;
    } else {
      region = this.sponsorKnown.get(origin)?.region ?? null;
    }
    if (region !== null) {
      return language.length > 0 ? localizedRegionName(region.name, region.names, language) : region.name;
    }
    return trustedRelay(origin, RELAY_URL) ? relayRegionLabel(origin, RELAY_URL) : null;
  }

  /** Registers a policy gate; when false, all official relay endpoints, pings, region lists, and STUN are disabled. */
  setOfficialRelayAllowed(predicate: () => boolean): void {
    this.officialRelayAllowed = predicate;
    if (!predicate()) this.cancelOfficialMeasurements();
    this.rd.sync();
    this.publish();
  }

  /** Registers an origin allowlist gate for self-hosted/own relays (discovery, ping, and dialing). */
  setOwnRelayAllowed(predicate: ((origin: string) => boolean) | null): void {
    this.ownRelayAllowed = predicate;
    this.waitScheduler.cancelWhere((target: RelayMeasureTarget): boolean => target.own && !this.canTimeWait(target));
    this.publish();
  }

  private isOwnRelayOriginPermitted(origin: string): boolean {
    return this.ownRelayAllowed === null || this.ownRelayAllowed(origin);
  }

  /** An in-flight measurement can have a second HTTP request still to send. */
  refreshCompanyRelays(): void {
    this.companyRelays?.refresh();
    const withdrawn = (target: RelayMeasureTarget): boolean => target.own && !this.isOwnRelayOriginPermitted(target.origin);
    this.measureScheduler.cancelWhere(withdrawn);
    this.waitScheduler.cancelWhere(withdrawn);
  }

  /** Resets per-host relay registrations and measurements when switching server instances. */
  onInstanceSwitched(): void {
    this.waitsChanged = false;
    this.waitScheduler.cancel();
    this.waits.clear();
    this.legsByHost.clear();
    this.hostSerials.clear();
    this.hostMessages.clear();
    this.sponsorLegsByHost.clear();
    this.sponsorMessages.clear();
    this.registeredRelays.clear();
    this.hostRoutePreferences.clear();
    this.hostRelayIds.clear();
    this.ownRelays.clear();
    this.hostOwn.clear();
    this.hostOwns.clear();
    this.hostGroups.clear();
    this.hostPolicies.clear();
    this.ownTimes.clear();
    this.rd.sync();
    this.publish();
    if (this.officialActive() && this.foreground) {
      void this.tick();
    }
  }

  private officialActive(): boolean {
    if (this.officialRelayAllowed !== null && !this.officialRelayAllowed()) {
      return false;
    }
    return this.relayOn && accountSession.state.status === 'signedIn';
  }

  private rememberRegion(region: ListedRegion, serial: number): void {
    const existing = this.known.get(region.origin);
    if (existing === undefined || serial >= existing.serial) {
      this.known.set(region.origin, { region, serial });
    }
  }

  private rememberRegions(list: RegionList): void {
    for (let i = 0; i < list.regions.length; i++) {
      this.rememberRegion(list.regions[i], list.serial);
    }
  }

  private pruneStaleForwardedLists(): void {
    const kept: ForwardedRegionListEntry[] = [];
    for (let i = 0; i < this.forwardedLists.length; i++) {
      if (this.forwardedLists[i].list.serial >= this.serial) {
        kept.push(this.forwardedLists[i]);
      }
    }
    this.forwardedLists = kept;
  }

  private recordForwardedList(signed: SignedRegionList, list: RegionList): void {
    this.rememberRegions(list);
    const next: ForwardedRegionListEntry[] = [];
    for (let i = 0; i < this.forwardedLists.length; i++) {
      const entry = this.forwardedLists[i];
      if (entry.list.serial < this.serial) {
        continue;
      }
      if (entry.signed.key === signed.key &&
        entry.signed.payload === signed.payload &&
        entry.signed.signature === signed.signature) {
        continue;
      }
      next.push(entry);
    }
    if (list.serial >= this.serial) {
      next.push({ signed, list });
    }
    while (next.length > MAX_FORWARDED_SIGNED_LISTS) {
      next.shift();
    }
    this.forwardedLists = next;
  }

  private forwardedRegionById(id: string): ListedRegion | null {
    for (let i = this.forwardedLists.length - 1; i >= 0; i--) {
      const entry = this.forwardedLists[i];
      if (entry.list.serial < this.serial) {
        continue;
      }
      const matched = regionListRegionById(entry.list, id);
      if (matched !== null) {
        return matched;
      }
    }
    return null;
  }

  private forwardedRegionByOrigin(origin: string): ListedRegion | null {
    for (let i = this.forwardedLists.length - 1; i >= 0; i--) {
      const entry = this.forwardedLists[i];
      if (entry.list.serial < this.serial) {
        continue;
      }
      const matched = regionListRegionByOrigin(entry.list, origin);
      if (matched !== null) {
        return matched;
      }
    }
    return null;
  }

  /** The main relay's scoped-token capability, null until a valid feature response arrives. */
  get supportsRelayTokens(): boolean | null {
    return this.relayTokensFeature;
  }

  /** Proactively ensures a scoped relay token is held while active, publishing on state transition. */
  private async ensureRelayToken(refused: string = ''): Promise<string | null> {
    const generation = accountSession.sessionGeneration;
    if (!this.officialActive()) {
      return null;
    }
    const useScoped = this.relayTokensFeature === true ||
      (this.relayTokensFeature === null && (this.list !== null || this.forwardedLists.length > 0));
    if (!useScoped) {
      return null;
    }
    const token = await accountSession.relayToken(refused);
    return generation === accountSession.sessionGeneration && this.officialActive() ? token?.token ?? null : null;
  }

  /** A credential for the fixed main relay. Only a scoped token may also go to a region. */
  async mainCredential(refused: string = '', loadCache: boolean = this.initialized,
    onIndependent?: () => void): Promise<string | null> {
    const generation = accountSession.sessionGeneration;
    const current = (): boolean => generation === accountSession.sessionGeneration && this.officialActive();
    if (!current()) return null;
    // A restored grant can arrive before the local list of nearby nodes has been verified.
    if (loadCache && this.relayTokensFeature === null) {
      await this.loading;
      if (!current()) return null;
    }
    let held = accountSession.usableRelayToken;
    const reading = this.refreshRelayFeatures();
    const independent = (): boolean => held === null && !refused && accountSession.hasRelayToken &&
      this.relayTokensFeature !== false;
    if (!held && !independent() && this.relayTokensFeature === null &&
      this.list === null && this.forwardedLists.length === 0) {
      await (refused ? reading : accountSession.waitForMainRelayOrProbe?.(reading) ?? reading);
      if (!current()) return null;
      // A late negative probe still disables the credential at the point of use.
      held = accountSession.usableRelayToken;
    }
    if (held && !refused && this.relayTokensFeature !== false) {
      void accountSession.relayToken();
      return held.token;
    }
    if (independent()) {
      // A node still has its own grant. Keep renewal off the main fallback's critical path.
      onIndependent?.();
      void accountSession.relayToken();
      const access = await accountSession.mainRelayCredential('', false);
      return current() ? access : null;
    }
    const useScoped = this.relayTokensFeature === true ||
      (this.relayTokensFeature === null && (!!held || this.list !== null || this.forwardedLists.length > 0));
    const credential = await accountSession.mainRelayCredential(refused, useScoped, onIndependent,
      this.relayTokensFeature !== false);
    if (!current()) return null;
    if (useScoped && this.supportsRelayTokens === false) {
      const access = await accountSession.mainRelayCredential(refused, false);
      return current() ? access : null;
    }
    return credential;
  }

  token(refused: string = '', onIndependent?: () => void): Promise<string | null> {
    return this.mainCredential(refused, true, onIndependent);
  }

  private officialOriginForId(id: string): string | null {
    if (id === 'main') {
      return RELAY_URL;
    }
    const listed = this.list !== null && this.list.serial >= this.serial
      ? regionListRegionById(this.list, id)
      : null;
    if (listed !== null) {
      return listed.origin;
    }
    const forwarded = this.forwardedRegionById(id);
    if (forwarded !== null) {
      return forwarded.origin;
    }
    let best: KnownRegionEntry | null = null;
    for (const entry of this.known.values()) {
      if (entry.region.id === id && (best === null || entry.serial > best.serial)) {
        best = entry;
      }
    }
    return best !== null ? best.region.origin : null;
  }

  /** Bind a dial to its sign-in. Renewal alone does not revoke a token already on its way. */
  relayCredentialCheck(token: string): RelayCredentialCheck {
    const generation = accountSession.sessionGeneration;
    const held = accountSession.usableRelayToken;
    const scoped = held?.token === token ? held : null;
    const groups = accountSession.relayGroups;
    const deadlines = new Map<string, number>();
    if (scoped) deadlines.set(token, scoped.validUntil ?? scoped.expiresAt);
    const authorized = (origin: string): boolean => {
      if (generation !== accountSession.sessionGeneration || !this.officialActive()) return false;
      if (scoped === null) return origin === RELAY_URL && accountSession.isCurrentAccess(token);
      if (this.relayTokensFeature === false || accountSession.isRelayCredentialRefused(token)) return false;
      if (origin === RELAY_URL) return true;
      const group = this.cloudRelayGroup(origin);
      return (trustedRelay(origin, RELAY_URL) || this.officialPinOf(origin) !== null) &&
        group !== 'main' && isCloudRelayGroupAllowed(group) && groups.includes(group) &&
        accountSession.relayGroups.includes(group);
    };
    return {
      sameLogin: (): boolean => generation === accountSession.sessionGeneration,
      canSend: (origin: string): boolean => authorized(origin) && (!scoped || accountSession.relayTokenUsable(scoped)),
      credential: (origin: string): string | null => {
        if (!authorized(origin)) return null;
        if (!scoped) return token;
        const live = accountSession.usableRelayToken;
        if (!live) return null;
        deadlines.set(live.token, live.validUntil ?? live.expiresAt);
        return live.token;
      },
      refused: (sent: string = token): void => {
        if (generation === accountSession.sessionGeneration) accountSession.refuseRelayCredential(sent, deadlines.get(sent));
      },
    };
  }

  /** The endpoints to dial, using the account's current scoped-token availability. */
  resolveEndpoints(
    relay: HostRelay,
    lastRelay?: string,
    excluding?: string,
    includeOfficialOverride?: boolean,
    routePreference?: HostRelayRoutePreference
  ): string[] {
    return this.rankedOrigins(this.rankedInput(relay, lastRelay, includeOfficialOverride, routePreference), excluding);
  }

  private available(origins: string[]): Set<string> {
    if (Object.keys(this.history).length === 0) return new Set<string>(origins);
    const pick = this.preferring;
    const manual = pick.kind === 'official'
      ? this.officialOriginForId(pick.id) ?? origins.find((url: string): boolean => this.sponsorInUse(url)?.id === pick.id) ?? null
      : null;
    const pending = new Set<string>(origins.filter((url: string): boolean =>
      (this.history[url]?.until ?? 0) > 0 && this.retryRegion(url) !== null));
    return new Set<string>(availableRelays(origins, (url: string): string => url, this.history, RELAY_URL, manual, Date.now(), pending));
  }

  private rankedOrigins(input: RankedEndpointsInput, excluding?: string): string[] {
    const origins = rankedEndpoints(input);
    const own = (origin: string): boolean => input.own?.url === origin ||
      input.owns?.some((ep: OwnRelayEndpoint): boolean => ep.url === origin) === true;
    // Self-hosted routes stay separate. The current cloud relay counts toward the fallback.
    const allowed = this.available(origins.filter((origin: string): boolean => !own(origin)));
    return origins.filter((origin: string): boolean => origin !== excluding && (own(origin) || allowed.has(origin)));
  }

  private rankedInput(
    relay: HostRelay,
    lastRelay?: string,
    includeOfficialOverride?: boolean,
    routePreference?: HostRelayRoutePreference
  ): RankedEndpointsInput {
    const relayOwns = hostOwnRelays(relay, RELAY_URL);
    const liveOwns = this.hostOwns.get(relay.id);
    const candidateOwns: OwnRelayEndpoint[] = relayOwns.length > 0 ? relayOwns : this.liveOwnEndpointsForRelayId(relay.id);
    const owns: OwnRelayEndpoint[] = candidateOwns.filter((ep: OwnRelayEndpoint): boolean => this.isOwnRelayOriginPermitted(ep.url));
    const fallbackOwn = ownRelayEndpoint(relay, RELAY_URL);
    const own = owns.length > 0 ? owns[0] : (fallbackOwn !== null && this.isOwnRelayOriginPermitted(fallbackOwn.url) ? fallbackOwn : null);
    const hostOwn = this.hostOwn.get(relay.id);
    const hostGroups = relay.groups ?? this.hostGroups.get(relay.id);
    const hostPolicy = relay.policy ?? this.hostPolicies.get(relay.id);
    const officialLegs = this.hostLegs(relay.id);
    const legs = officialLegs === null ? null : officialLegs.concat(this.sponsorLegs(relay.id));
    const ownOnly = isOwnRelay(relay, RELAY_URL) || (hostGroups !== undefined && hostGroups.length === 0);
    const officialPermitted = this.officialRelayAllowed === null || this.officialRelayAllowed();
    const includeOfficial = (includeOfficialOverride ?? true) && this.relayOn && !ownOnly && officialPermitted;
    let lastRelayRegion: ListedRegion | null = null;
    let coldStartRegions: ListedRegion[] = [];
    if (legs === null) {
      if (lastRelay !== undefined) {
        const localMatch = this.list !== null && this.list.serial >= this.serial
          ? regionListRegionByOrigin(this.list, lastRelay)
          : null;
        const matched = localMatch ?? this.forwardedRegionByOrigin(lastRelay);
        if (matched !== null && matched.state === 'active') {
          lastRelayRegion = matched;
        }
      }
      if (this.list !== null && this.list.serial >= this.serial) {
        // On cold start or QR/link pairing before `relay.regions` arrives, also race the manual
        // official choice and the top fastest active official regions (including bare-IP pinned
        // nodes stripped from pairing codes / welcome URLs).
        coldStartRegions = this.coldStartActiveRegions(this.list);
      }
    }
    const ownHostRttMap = new Map<string, number | null>();
    if (liveOwns !== undefined) {
      for (let i = 0; i < liveOwns.length; i++) {
        ownHostRttMap.set(liveOwns[i].url, liveOwns[i].rtt);
      }
    } else if (hostOwn !== undefined) {
      ownHostRttMap.set(hostOwn.url, hostOwn.rtt);
    }
    return {
      hostRegions: legs,
      deviceRtt: (origin: string): number | null => this.waitForOrigin(origin),
      hostUrls: relay.urls,
      main: RELAY_URL,
      hasRelayToken: accountSession.hasRelayToken,
      relayTokensFeature: this.relayTokensFeature,
      isDrained: (origin: string): boolean => this.isDrained(origin),
      isCoolingDown: (origin: string): boolean => this.isCoolingDown(origin),
      lastFailureSequence: (origin: string): number => this.failureTracker.lastFailureSequence(this.normalizeOrigin(origin)),
      recentFailures: (origin: string): number => this.recentFailureCount(origin),
      regionPenalty: (origin: string): number => this.regionPenalty(origin),
      includeOfficial,
      own,
      owns: owns.length > 0 ? owns : undefined,
      ownDeviceRtt: own === null ? null : this.waitForOrigin(own.url, true),
      ownHostRtt: own !== null && ownHostRttMap.has(own.url) ? (ownHostRttMap.get(own.url) ?? null) : null,
      ownDeviceRttOf: (origin: string): number | null => this.waitForOrigin(origin, true),
      ownHostRttOf: (origin: string): number | null => ownHostRttMap.get(origin) ?? null,
      hostGroups,
      hostPolicy,
      regionGroup: (origin: string): RelayGroup | 'main' => this.cloudRelayGroup(origin),
      proPool: (origin: string): ProSponsorPool | undefined => this.proPool(origin),
      isSponsor: (origin: string): boolean => this.isSponsorOrigin(origin),
      lastRelay,
      lastRelayRegion,
      coldStartRegions: coldStartRegions.length > 0 ? coldStartRegions : undefined,
      routePreference,
      preference: this.preferring,
      officialOrigin: (id: string): string | null => this.officialOriginForId(id),
    };
  }

  private coldStartActiveRegions(list: RegionList): ListedRegion[] {
    const out: ListedRegion[] = [];
    const pushUnique = (region: ListedRegion | null): void => {
      if (
        region === null ||
        region.state !== 'active' ||
        region.origin === RELAY_URL ||
        !isCloudRelayGroupAllowed(regionGroupOf(region))
      ) {
        return;
      }
      if (!out.some((existing: ListedRegion): boolean => existing.origin === region.origin)) {
        out.push(this.withLatestRegionPenalty(region));
      }
    };
    const preference = this.preferring;
    if (preference.kind === 'official' && preference.id !== 'main') {
      const chosen = regionListRegionById(list, preference.id);
      if (chosen !== null && !this.isDrained(chosen.origin) && !this.isCoolingDown(chosen.origin)) {
        pushUnique(chosen);
      }
    }
    const regionalList: RegionList = {
      serial: list.serial,
      regions: list.regions
        .filter((region: ListedRegion): boolean =>
          region.origin !== RELAY_URL && isCloudRelayGroupAllowed(regionGroupOf(region)))
        .map((region: ListedRegion): ListedRegion => this.withLatestRegionPenalty(region)),
    };
    const active = regionalList.regions.filter((region: ListedRegion): boolean => region.state === 'active');
    const allowed = this.available(active.map((region: ListedRegion): string => region.origin));
    regionalList.regions = active.filter((region: ListedRegion): boolean => allowed.has(region.origin));
    const fastestIds = fastestRegions(
      regionalList,
      (region: ListedRegion): number | null => this.waitForOrigin(region.origin),
      COLD_START_REGIONS,
      (region: ListedRegion): boolean => this.isDrained(region.origin) || this.isCoolingDown(region.origin)
    );
    for (let i = 0; i < fastestIds.length; i++) {
      pushUnique(regionListRegionById(list, fastestIds[i]));
    }
    if (fastestIds.length === 0) {
      for (let i = 0; i < regionalList.regions.length && out.length < COLD_START_REGIONS; i++) {
        const candidate = regionalList.regions[i];
        if (!this.isDrained(candidate.origin) && !this.isCoolingDown(candidate.origin)) {
          pushUnique(candidate);
        }
      }
      for (let i = 0; i < regionalList.regions.length && out.length < COLD_START_REGIONS; i++) {
        pushUnique(regionalList.regions[i]);
      }
    }
    return out;
  }

  /** Ranked RelayEndpoint targets (origin, verified pin, sendsToken, penaltyMs, tier, coolingDown). */
  resolveTargets(relay: HostRelay, options?: ResolveRelayOptions): RelayEndpoint[] {
    const relayOwns = hostOwnRelays(relay, RELAY_URL);
    const owns: OwnRelayEndpoint[] = relayOwns.length > 0 ? relayOwns : this.liveOwnEndpointsForRelayId(relay.id);
    const ownByUrl = new Map<string, OwnRelayEndpoint>();
    for (let i = 0; i < owns.length; i++) {
      ownByUrl.set(owns[i].url, owns[i]);
    }
    const routePref = options?.routePreference ??
      (options?.hostId !== undefined ? this.hostRoutePreferences.get(options.hostId) : undefined);
    const effective = resolveEffectiveRelayPolicy(
      relay,
      routePref,
      this.hostPolicies.get(relay.id),
      owns.length > 0 ? owns : undefined,
      RELAY_URL,
    );
    const input = this.rankedInput(relay, options?.lastRelay, options?.includeOfficial, routePref);
    const origins = this.rankedOrigins(input, options?.excluding);
    const preference = this.preferring;
    const preferredOfficialOrigin = preference.kind === 'official'
      ? this.officialOriginForId(preference.id)
      : null;
    return origins.map((origin: string): RelayEndpoint => {
      const matchedOwn = ownByUrl.get(origin);
      const cooling = this.isCoolingDown(origin);
      const rttMs = relayRoundTrip(input, origin, matchedOwn !== undefined);
      if (matchedOwn !== undefined) {
        const ep: RelayEndpoint = {
          origin,
          pin: matchedOwn.pin ?? null,
          sendsToken: false,
          penaltyMs: 0,
        };
        if (effective.mode === 'priority') {
          ep.tier = relaySlotTierIndex(origin, true, 'community', effective.order);
        }
        if (cooling) ep.coolingDown = true;
        if (rttMs !== null) ep.rttMs = rttMs;
        return ep;
      }
      const sponsor = this.sponsorInUse(origin);
      const ep: RelayEndpoint = {
        origin,
        pin: sponsor !== null ? sponsor.pin : this.officialPinOf(origin),
        sendsToken: true,
        penaltyMs: this.regionPenalty(origin),
      };
      if (sponsor !== null) {
        ep.node = sponsor.id;
      }
      if (this.isSponsorOrigin(origin)) {
        ep.isSponsor = true;
      }
      const pool = this.proPool(origin);
      if (pool !== undefined) {
        ep.proPool = pool;
      }
      if (preferredOfficialOrigin !== null && origin === preferredOfficialOrigin) {
        ep.isPicked = true;
      }
      if (effective.mode === 'priority') {
        ep.tier = relaySlotTierIndex(origin, false, this.cloudRelayGroup(origin), effective.order);
      }
      if (cooling) ep.coolingDown = true;
      if (rttMs !== null) ep.rttMs = rttMs;
      return ep;
    });
  }

  /** The last-resort decision covers both lists, including the origins behind sponsor legs. */
  private preferenceRegions(sponsors: boolean): ListedRegion[] {
    const official = (this.list?.regions ?? []).filter((region: ListedRegion): boolean =>
      region.state === 'active' && isCloudRelayGroupAllowed(regionGroupOf(region)));
    const nodes = this.sponsorsOn() ? (this.sponsorList?.regions ?? []).filter((region: ListedRegion): boolean =>
      this.sponsorInUse(region.origin) !== null) : [];
    const allowed = this.available(official.concat(nodes).map((region: ListedRegion): string => region.origin));
    return (sponsors ? nodes : official).filter((region: ListedRegion): boolean => allowed.has(region.origin));
  }

  /** The regions `relay.prefer` reports: best active regional nodes by effectiveRtt + penaltyMs,
   * excluding regions in 15m repeated-failure cooldown unless all are cooling down. Returns empty
   * while the local signed list lags behind the newest seen serial so stale lists are not sent. */
  preferredRegions(): string[] {
    const list = this.list;
    if (list === null || list.serial < this.serial) {
      return [];
    }
    const regionalList: RegionList = {
      serial: list.serial,
      regions: this.preferenceRegions(false)
        .filter((region: ListedRegion): boolean => region.origin !== RELAY_URL && region.id !== 'main')
        .map((region: ListedRegion): ListedRegion => this.withLatestRegionPenalty(region)),
    };
    const fastest = fastestRegions(
      regionalList,
      (region: ListedRegion): number | null => this.waitForOrigin(region.origin),
      PREFERRED_REGIONS,
      (region: ListedRegion): boolean => this.isRepeatedFailureCoolingDown(region.origin)
    );
    const preference = this.preferring;
    if (preference.kind === 'official' && preference.id !== 'main') {
      const chosen = regionListRegionById(list, preference.id);
      if (
        chosen !== null &&
        chosen.state === 'active' &&
        chosen.origin !== RELAY_URL &&
        chosen.id !== 'main' &&
        isCloudRelayGroupAllowed(regionGroupOf(chosen)) &&
        !this.isRepeatedFailureCoolingDown(chosen.origin)
      ) {
        const rest = fastest.filter((entry: string): boolean => entry !== chosen.id);
        return [chosen.id].concat(rest).slice(0, PREFERRED_REGIONS);
      }
    }
    return fastest;
  }

  /** Whether sponsor nodes are used now. */
  private sponsorsOn(): boolean {
    return this.officialActive() && !this.officialOnly;
  }

  /**
   * What this device tells a host that reads it, a `relay.prefer-sponsor` as JSON: its fastest
   * sponsor nodes and its leg to each; null before any is timed or while they are not used. While
   * the user chose one of them the legs stay out, as `regions` then decides.
   */
  preferSponsorMessage(): string | null {
    const signed = this.sponsorSigned;
    if (this.sponsorList === null || signed === null || !this.sponsorsOn()) {
      return null;
    }
    const list: RegionList = { serial: this.sponsorList.serial, regions: this.preferenceRegions(true) };
    const cooling = (region: ListedRegion): boolean => this.isRepeatedFailureCoolingDown(region.origin);
    let regions = fastestRegions(
      list,
      (region: ListedRegion): number | null => this.waitForOrigin(region.origin),
      PREFERRED_REGIONS,
      cooling
    );
    let legs: DeviceLeg[] | undefined = undefined;
    const chosen = this.preference.kind === 'official' ? regionListRegionById(list, this.preference.id) : null;
    if (chosen !== null && chosen.state === 'active') {
      regions = [chosen.id].concat(regions.filter((id: string): boolean => id !== chosen.id));
    } else {
      legs = deviceLegs(
        list, (region: ListedRegion): number | null | undefined =>
          this.times.has(region.origin) ? this.waitForOrigin(region.origin) : undefined, cooling);
    }
    return regions.length > 0 ? JSON.stringify(buildPreferMessage(regions, signed, true, legs)) : null;
  }

  /** The signed list this device holds, for `relay.prefer`; null before the first verified one. */
  signedList(): SignedRegionList | null {
    return this.signed;
  }

  /** Only verified lists at the current serial can supply STUN destinations. */
  stunServers(): ReadonlyArray<string> {
    if (!this.foreground || !this.officialActive()) return [];
    const local = this.list;
    if (local !== null && local.serial === this.serial && local.stun?.length) return local.stun.slice();
    for (const entry of this.forwardedLists) {
      const list = entry.list;
      if (list.serial === this.serial && list.stun?.length) return list.stun.slice();
    }
    return [];
  }

  /** Active official origins for discovery, including pinned nodes, main first. */
  regionOrigins(): string[] {
    const active = this.list?.regions.filter((region: ListedRegion): boolean =>
      region.state === 'active' && isCloudRelayGroupAllowed(regionGroupOf(region))) ?? [];
    return [RELAY_URL].concat(active.map((region: ListedRegion): string => region.origin)
      .filter((origin: string): boolean => origin !== RELAY_URL));
  }

  /** Verified official endpoints for account discovery (`RELAY_URL` plus active verified regions),
   * fastest measured RTT first and preserving each pinned node's verified SPKI pin. */
  discoveryEndpoints(): AccountHostRelay[] {
    const list = this.list;
    const candidates: DiscoveryCandidate[] = [];
    const add = (url: string, pin: string | null): void => {
      if (candidates.some((item: DiscoveryCandidate): boolean => item.url === url)) {
        return;
      }
      const rtt = this.waitForOrigin(url);
      if (pin !== null) {
        candidates.push({ url, pin, rtt, order: candidates.length });
      } else {
        candidates.push({ url, rtt, order: candidates.length });
      }
    };
    add(RELAY_URL, null);
    if (list !== null && list.serial >= this.serial) {
      for (let i = 0; i < list.regions.length; i++) {
        const region = list.regions[i];
        if (region.state === 'active' && isCloudRelayGroupAllowed(regionGroupOf(region))) {
          add(region.origin, region.pin);
        }
      }
    }
    for (let i = this.forwardedLists.length - 1; i >= 0; i--) {
      const entry = this.forwardedLists[i];
      if (entry.list.serial < this.serial) {
        continue;
      }
      for (let j = 0; j < entry.list.regions.length; j++) {
        const region = entry.list.regions[j];
        if (region.state === 'active' && isCloudRelayGroupAllowed(regionGroupOf(region))) {
          add(region.origin, region.pin);
        }
      }
    }
    candidates.sort((a: DiscoveryCandidate, b: DiscoveryCandidate): number => {
      if (a.rtt !== null && b.rtt !== null && a.rtt !== b.rtt) {
        return a.rtt - b.rtt;
      }
      if (a.rtt === null && b.rtt !== null) {
        return 1;
      }
      if (a.rtt !== null && b.rtt === null) {
        return -1;
      }
      return a.order - b.order;
    });
    const allowed = this.available(candidates.map((item: DiscoveryCandidate): string => item.url));
    return candidates.filter((item: DiscoveryCandidate): boolean => allowed.has(item.url))
      .map((item: DiscoveryCandidate): AccountHostRelay =>
        item.pin !== undefined ? { url: item.url, pin: item.pin } : { url: item.url });
  }

  /** Resolve host legs through its verified list, preserving this device's geographic list. */
  async adoptHostRegions(relayHostId: string, raw: Object): Promise<void> {
    await this.loading;
    if (!this.officialActive()) {
      return;
    }
    const message: RelayRegionsMessage | null = parseRelayRegionsMessage(raw);
    if (message === null) {
      return;
    }
    const sequence = (this.hostMessages.get(relayHostId) ?? 0) + 1;
    this.hostMessages.set(relayHostId, sequence);
    const verified = await verifySignedRegionList(message.list, RELAY_URL);
    if (this.hostMessages.get(relayHostId) !== sequence || !this.officialActive()) {
      return;
    }
    const forwarded = verified !== null && verified.serial >= this.serial ? verified : null;
    if (forwarded !== null) {
      if (forwarded.serial > this.serial) {
        this.serial = forwarded.serial;
      }
      // Retain the full verified peer-forwarded list (not only `message.regions` subset) and merge
      // all its regions into `known` keyed by newest serial.
      this.recordForwardedList(message.list, forwarded);
      if (this.list === null || forwarded.serial > this.list.serial) {
        this.etag = null;
        this.rd.narrowOfficial(forwarded);
      }
      this.saveCache();
      if (this.list === null || forwarded.serial > this.list.serial) {
        this.failed();
      }
    }
    const list = this.list;
    const localValid = list !== null && list.serial >= this.serial;
    const legs: HostLegRegion[] = [];
    for (const entry of message.regions) {
      const region = (forwarded === null ? null : regionListRegionById(forwarded, entry.id)) ??
        (localValid ? regionListRegionById(list, entry.id) : null) ??
        this.forwardedRegionById(entry.id);
      if (region !== null && region.state === 'active') {
        legs.push({ region, hostRtt: entry.rtt });
        this.rememberRegion(region, forwarded?.serial ?? (localValid ? list.serial : this.serial));
      }
    }
    if (legs.length === 0 && forwarded === null) {
      return;
    }
    this.legsByHost.set(relayHostId, legs);
    this.hostSerials.set(relayHostId, forwarded?.serial ?? (localValid ? list.serial : -1));
    this.publish();
    if (!accountSession.hasRelayToken) {
      await this.ensureRelayToken();
    }
    const measurableLegs = legs
      .filter((leg: HostLegRegion): boolean => isCloudRelayGroupAllowed(regionGroupOf(leg.region)))
      .map((leg: HostLegRegion): string => leg.region.origin);
    if (measurableLegs.length > 0) {
      await this.measureOrigins(measurableLegs);
    }
  }

  /** Register the complete set from paired computers, including multi-own and legacy own-only relays. */
  async registerOwnRelays(relays: HostRelay[]): Promise<void> {
    const next: Map<string, RegisteredHostRelay> = new Map();
    for (const relay of relays) {
      const owns = hostOwnRelays(relay, RELAY_URL);
      const clonedOwns: OwnRelayEndpoint[] = [];
      for (let i = 0; i < owns.length; i++) {
        const ep: OwnRelayEndpoint = { url: owns[i].url };
        if (owns[i].pin !== undefined) ep.pin = owns[i].pin;
        if (owns[i].id !== undefined) ep.id = owns[i].id;
        if (owns[i].name !== undefined) ep.name = owns[i].name;
        clonedOwns.push(ep);
      }
      const clonedOwn: OwnRelayEndpoint | undefined = clonedOwns.length > 0 ? clonedOwns[0] : undefined;
      const clonedRelay: HostRelay = { id: relay.id, urls: relay.urls.slice() };
      if (relay.pin !== undefined) {
        clonedRelay.pin = relay.pin;
      }
      if (clonedOwn !== undefined) {
        clonedRelay.own = clonedOwn;
      }
      if (clonedOwns.length > 1 || relay.owns !== undefined) {
        clonedRelay.owns = clonedOwns.slice();
      }
      if (relay.groups !== undefined) {
        clonedRelay.groups = relay.groups.slice();
      }
      if (relay.policy !== undefined) {
        clonedRelay.policy = { mode: relay.policy.mode, order: relay.policy.order.slice() };
      }
      const cloudUrls = officialRelayUrls(relay, RELAY_URL);
      const usesOfficial = relay.groups !== undefined
        ? relay.groups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group))
        : (clonedOwns.length === 0 || cloudUrls.length > 0);
      next.set(relay.id, {
        relay: clonedRelay,
        own: clonedOwn ?? null,
        owns: clonedOwns,
        groups: clonedRelay.groups,
        policy: clonedRelay.policy,
        usesOfficial,
      });
    }
    const activeIds = new Set<string>(relays.map((r: HostRelay): string => r.id));
    for (const id of this.hostOwn.keys()) {
      if (!activeIds.has(id)) this.hostOwn.delete(id);
    }
    for (const id of this.hostOwns.keys()) {
      if (!activeIds.has(id)) this.hostOwns.delete(id);
    }
    for (const id of this.hostGroups.keys()) {
      if (!activeIds.has(id)) this.hostGroups.delete(id);
    }
    for (const id of this.hostPolicies.keys()) {
      if (!activeIds.has(id)) this.hostPolicies.delete(id);
    }
    this.registeredRelays = next;
    this.notifyRd();
    this.updateOwnRelays();
    await this.measureOwn();
  }

  /** Resolves a HostSummary's public-key id to its registered relay metadata. */
  hostRelayStatus(hostId: string): RelayHostStatus | null {
    if (!this.hostRelayIds.has(hostId)) {
      const key = decodeBase64Url(hostId);
      if (key === null || key.length !== 32) {
        return null;
      }
      this.hostRelayIds.set(hostId, null);
      void this.readHostRelayId(hostId, key);
    }
    const id = this.hostRelayIds.get(hostId);
    if (id === undefined || id === null) {
      return null;
    }
    const relay = this.registeredRelays.get(id);
    const liveOwns = this.liveOwnEndpointsForRelayId(id);
    const owns = liveOwns.length > 0 ? liveOwns : (relay?.owns ?? []);
    const primaryOwn = owns.length > 0 ? owns[0] : (this.hostOwn.get(id) ?? relay?.own ?? null);
    const groups = this.hostGroups.get(id) ?? relay?.groups;
    const policy = this.hostPolicies.get(id) ?? relay?.policy;
    const status: RelayHostStatus = {
      ownOrigin: primaryOwn?.url ?? null,
      usesOfficial: groups !== undefined
        ? groups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group))
        : (relay?.usesOfficial ?? primaryOwn === null),
    };
    if (owns.length > 1 || this.hostOwns.has(id) || relay?.relay.owns !== undefined) {
      status.ownRelays = owns.slice();
    }
    if (groups !== undefined) status.groups = groups.slice();
    if (policy !== undefined) status.policy = { mode: policy.mode, order: policy.order.slice() };
    return status;
  }

  private async readHostRelayId(hostId: string, key: Uint8Array): Promise<void> {
    try {
      this.hostRelayIds.set(hostId, await relayHostId(key));
    } catch {
      // A later state read retries if the platform crypto service was unavailable.
      this.hostRelayIds.delete(hostId);
      return;
    }
    // Identity resolution is asynchronous; publish even when the node list did not change.
    this.publish();
  }

  async adoptHostOwn(relayHostId: string, raw: Object): Promise<void> {
    const message = parseRelayOwnMessage(raw, RELAY_URL);
    if (message === null) {
      return;
    }
    const registered = this.registeredRelays.get(relayHostId);
    if (message.owns !== undefined) {
      if (message.owns.length === 0) {
        this.hostOwns.delete(relayHostId);
        this.hostOwn.delete(relayHostId);
      } else {
        this.hostOwns.set(relayHostId, message.owns.slice());
        this.hostOwn.set(relayHostId, message.owns[0]);
      }
      if (registered !== undefined) {
        const nextOwns: OwnRelayEndpoint[] = [];
        for (let i = 0; i < message.owns.length; i++) {
          const item = message.owns[i];
          const ep: OwnRelayEndpoint = { url: item.url };
          if (item.pin !== null) ep.pin = item.pin;
          if (item.id !== undefined) ep.id = item.id;
          if (item.name !== undefined && item.name !== null) ep.name = item.name;
          nextOwns.push(ep);
        }
        registered.owns = nextOwns;
        registered.own = nextOwns.length > 0 ? nextOwns[0] : null;
      }
    } else {
      if (registered !== undefined) {
        registered.own = message.own === null ? null : { url: message.own.url, pin: message.own.pin ?? undefined };
        registered.owns = registered.own !== null ? [registered.own] : [];
      }
      if (message.own === null) {
        this.hostOwn.delete(relayHostId);
        this.hostOwns.delete(relayHostId);
      } else {
        this.hostOwn.set(relayHostId, message.own);
        this.hostOwns.delete(relayHostId);
      }
    }
    if (message.groups !== undefined) {
      this.hostGroups.set(relayHostId, message.groups.slice());
      if (registered !== undefined) {
        registered.groups = message.groups.slice();
        registered.usesOfficial = message.groups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group));
      }
    }
    if (message.policy !== undefined) {
      this.hostPolicies.set(relayHostId, { mode: message.policy.mode, order: message.policy.order.slice() });
      if (registered !== undefined) {
        registered.policy = { mode: message.policy.mode, order: message.policy.order.slice() };
      }
    }
    this.notifyRd();
    this.updateOwnRelays();
    await this.measureOwn();
  }

  private updateOwnRelays(): void {
    const next: Map<string, OwnRelayEndpoint> = new Map();
    for (const relay of this.registeredRelays.values()) {
      for (let i = 0; i < relay.owns.length; i++) {
        next.set(relay.owns[i].url, relay.owns[i]);
      }
    }
    for (const ownList of this.hostOwns.values()) {
      for (let i = 0; i < ownList.length; i++) {
        const own = ownList[i];
        const ep: OwnRelayEndpoint = { url: own.url, pin: own.pin ?? undefined };
        if (own.id !== undefined) ep.id = own.id;
        if (own.name !== undefined && own.name !== null) ep.name = own.name;
        next.set(own.url, ep);
      }
    }
    for (const own of this.hostOwn.values()) {
      if (!next.has(own.url)) {
        next.set(own.url, { url: own.url, pin: own.pin ?? undefined });
      }
    }
    for (const origin of this.ownTimes.keys()) {
      if (!next.has(origin) || this.ownRelays.get(origin)?.pin !== next.get(origin)?.pin) {
        const pin = this.ownRelays.get(origin)?.pin ?? null;
        this.waits.delete(relayMeasureTargetKey({ origin, pin, own: true }));
        this.ownTimes.delete(origin);
      }
    }
    this.ownRelays = next;
    this.waitScheduler.cancelWhere((target: RelayMeasureTarget): boolean => target.own && !this.canTimeWait(target));
    this.publish();
  }

  /** The host's legs, exposed for tests and the settings screen. */
  hostLegs(relayHostId: string): HostLegRegion[] | null {
    const legs = this.legsByHost.get(relayHostId);
    if (legs === undefined) {
      return null;
    }
    if ((this.hostSerials.get(relayHostId) ?? -1) >= this.serial) {
      return this.withLatestPenalty(legs);
    }
    const list = this.list;
    const localValid = list !== null && list.serial >= this.serial;
    const current: HostLegRegion[] = [];
    for (const leg of legs) {
      const region = (localValid ? regionListRegionById(list, leg.region.id) : null) ??
        this.forwardedRegionById(leg.region.id);
      if (region !== null && region.state === 'active') {
        current.push({ region: this.withLatestRegionPenalty(region), hostRtt: leg.hostRtt });
      }
    }
    return current;
  }

  /** Periodic maintenance: read features, hold relay token, refresh list when stale, and measure RTTs. */
  async tick(): Promise<void> {
    if (!this.foreground) {
      return;
    }
    await this.loading;
    const epoch = this.measureScheduler.currentEpoch;
    if (!this.foreground) {
      return;
    }
    if (this.officialActive()) {
      await this.refreshRelayFeatures();
      if (!this.foreground || this.measureScheduler.currentEpoch !== epoch) {
        return;
      }
      // Hold a scoped relay token while foregrounded so regional/pinned nodes and relay.prefer work immediately.
      await this.ensureRelayToken();
      if (!this.foreground || this.measureScheduler.currentEpoch !== epoch) {
        return;
      }
      const now = this.now();
      const staleLocal = this.list !== null && this.list.serial < this.serial;
      const due = (this.lastListSuccess === null || staleLocal || now - this.lastListSuccess >= REGION_TIMING.check) &&
        (this.lastListAttempt === null || now - this.lastListAttempt >= REGION_TIMING.retryGap);
      if (due) {
        await this.refreshList();
      }
      if (!this.foreground || this.measureScheduler.currentEpoch !== epoch) {
        return;
      }
      await this.measureStale();
      if (!this.foreground || this.measureScheduler.currentEpoch !== epoch) {
        return;
      }
      if (this.pruneExpiredRepeatedCooldowns()) {
        this.publish();
      }
    }
    if (!this.foreground || this.measureScheduler.currentEpoch !== epoch) {
      return;
    }
    await this.measureOwn();
  }

  /** Rereads the signed list and the main relay's features. */
  async refreshList(): Promise<void> {
    if (this.refreshing !== null) {
      return this.refreshing;
    }
    this.refreshing = this.doRefreshList();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  private async doRefreshList(): Promise<void> {
    await this.loading;
    if (!this.foreground || !this.officialActive()) {
      return;
    }
    await this.refreshRelayFeatures();
    if (!this.foreground || !this.officialActive()) {
      return;
    }
    // Explicit main-relay refusal of `regions` stops refreshes; when main `/v1` is unreachable
    // (`regionsFeature === null`), still try `/v1/regions` and fall back to cached active mirrors.
    if (this.regionsFeature === false || (this.regionsFeature === null && this.list === null)) {
      return;
    }
    this.lastListAttempt = this.now();
    const session = accountSession.sessionGeneration;
    const credential = accountSession.hasRelayToken && accountSession.usableRelayToken !== null
      ? await accountSession.relayToken() : null;
    if (session !== accountSession.sessionGeneration || !this.foreground || !this.officialActive()) return;
    const read = this.rdAccount()
      ? this.rd.begin(credential ? { token: credential.token, expiresAtMs: credential.validUntil ?? credential.expiresAt } : null)
      : null;
    const authToken = read ? read.credential.token : (!this.officialOnly && credential ? credential.token : null);
    const mainEtag = read
      ? read.etag
      : this.list !== null && !this.needsSponsorPoolRefresh
        ? this.etag
        : null;
    if (await this.tryRefreshFromOrigin(RELAY_URL, null, mainEtag, true, read ?? undefined, authToken)) {
      return;
    }
    if (!this.foreground || !this.officialActive()) {
      return;
    }
    const mirrors = this.fallbackRegionMirrors();
    for (let i = 0; i < mirrors.length; i++) {
      if (!this.foreground || !this.officialActive()) {
        return;
      }
      const mirror = mirrors[i];
      if (await this.tryRefreshFromOrigin(mirror.origin, mirror.pin, null, false)) {
        return;
      }
    }
  }

  private fallbackRegionMirrors(): ListedRegion[] {
    const mirrors: MirrorCandidate[] = [];
    const seenOrigins: Set<string> = new Set();
    const consider = (region: ListedRegion, pinsValid: boolean): void => {
      if (
        region.state !== 'active' ||
        region.origin === RELAY_URL ||
        !isCloudRelayGroupAllowed(regionGroupOf(region)) ||
        seenOrigins.has(region.origin)
      ) {
        return;
      }
      if (region.pin !== null && !pinsValid) {
        return;
      }
      if (region.pin === null && !trustedRelay(region.origin, RELAY_URL)) {
        return;
      }
      seenOrigins.add(region.origin);
      const updated = this.withLatestRegionPenalty(region);
      const penalty = Number.isFinite(updated.penaltyMs) && updated.penaltyMs > 0 ? updated.penaltyMs : 0;
      const failPenalty = failurePenalty(this.recentFailureCount(updated.origin));
      const rtt = this.waitForOrigin(updated.origin);
      const score = rtt !== null ? effectiveRtt(rtt) + penalty + failPenalty : null;
      const tier = this.isDrained(updated.origin) ? 2 : this.isCoolingDown(updated.origin) ? 1 : 0;
      mirrors.push({ region: updated, tier, score, unknownPenalty: penalty + failPenalty, order: mirrors.length });
    };
    const list = this.list;
    if (list !== null) {
      const pinsValid = list.serial >= this.serial;
      for (let i = 0; i < list.regions.length; i++) {
        consider(list.regions[i], pinsValid);
      }
    }
    for (let i = this.forwardedLists.length - 1; i >= 0; i--) {
      const entry = this.forwardedLists[i];
      if (entry.list.serial < this.serial) {
        continue;
      }
      for (let j = 0; j < entry.list.regions.length; j++) {
        consider(entry.list.regions[j], true);
      }
    }
    mirrors.sort((a: MirrorCandidate, b: MirrorCandidate): number => {
      if (a.tier !== b.tier) {
        return a.tier - b.tier;
      }
      if (a.score !== null && b.score !== null && a.score !== b.score) {
        return a.score - b.score;
      }
      if (a.score === null && b.score !== null) {
        return 1;
      }
      if (a.score !== null && b.score === null) {
        return -1;
      }
      if (a.unknownPenalty !== b.unknownPenalty) {
        return a.unknownPenalty - b.unknownPenalty;
      }
      return a.order - b.order;
    });
    return mirrors.map((entry: MirrorCandidate): ListedRegion => entry.region);
  }

  private async tryRefreshFromOrigin(
    origin: string,
    pin: string | null,
    ifNoneMatch: string | null,
    isMain: boolean,
    read?: RdRead,
    authToken?: string | null,
  ): Promise<boolean> {
    const generation = accountSession.sessionGeneration;
    if (read?.viewer) this.lastListAttempt = this.now();
    const effectiveAuthToken = read
      ? read.credential.token
      : (isMain && pin === null && authToken !== undefined ? authToken : null);
    const answer = await this.fetchSignedRegionsFrom(origin, pin, ifNoneMatch, read, effectiveAuthToken);
    const current = (): boolean => this.foreground && this.officialActive() &&
      generation === accountSession.sessionGeneration && (!read || this.rd.live(read));
    if (isMain && effectiveAuthToken && generation === accountSession.sessionGeneration &&
      (answer?.status === 401 || answer?.status === 403)) accountSession.refuseRelayCredential(effectiveAuthToken);
    if (answer === null || !current()) return false;
    if (isMain && answer.status === 304 && this.list !== null && this.list.serial >= this.serial) {
      this.lastListSuccess = this.now();
      return !read || this.rd.accept(read, this.list, null, answer.etag);
    }
    if (answer.status !== 200) {
      if (read && answer.status !== 429 && answer.status < 500) this.rd.invalidate(read);
      return false;
    }
    let body: Record<string, Object>;
    try {
      body = JSON.parse(answer.body) as Record<string, Object>;
    } catch {
      if (read) this.rd.invalidate(read);
      return false;
    }
    const signed = parseSignedRegionList(body);
    const hasSponsorsField = body['sponsors'] !== undefined;
    const offered = hasSponsorsField ? parseSignedRegionList(body['sponsors']) : null;
    const sponsors = offered && await verifyRdSponsors(offered, RELAY_URL);
    if (!current()) return false;
    const fresh = sponsors !== null && await this.rd.remember(sponsors);
    const verifiedSponsors = offered
      ? await verifySignedRegionList(offered, RELAY_URL, REGION_SIGNING_KEYS, 'sponsors')
      : null;
    if (!current()) return false;
    if (offered !== null && verifiedSponsors !== null && verifiedSponsors.serial >= this.sponsorSerial) {
      const personalized = isMain && !this.officialOnly && effectiveAuthToken !== null &&
        (read !== undefined || accountSession.hasRelayToken);
      const nextSponsors = personalized ? verifiedSponsors : clearRegionListPoolPreference(verifiedSponsors);
      this.raiseSponsorSerial(verifiedSponsors.serial);
      this.sponsorList = nextSponsors;
      this.sponsorSigned = offered;
      this.rememberSponsorRegions(nextSponsors);
      this.needsSponsorPoolRefresh = false;
    }
    const sponsorsGood = !hasSponsorsField || verifiedSponsors !== null;
    const verified = signed && await verifySignedRegionList(signed, RELAY_URL);
    if (!signed || !verified || verified.serial < this.serial || !current()) {
      if (read) this.rd.invalidate(read);
      return false;
    }
    let authorized = false;
    if (read) {
      if (fresh && sponsors) authorized = this.rd.accept(read, verified, sponsors, answer.etag);
      else this.rd.invalidate(read);
    }
    const changed = this.signed?.payload !== signed.payload || this.signed?.signature !== signed.signature ||
      this.signed?.key !== signed.key;
    this.serial = verified.serial;
    this.signed = signed;
    this.list = verified;
    if (!read && changed) this.rd.narrowOfficial(verified);
    this.pruneStaleForwardedLists();
    this.rememberRegions(verified);
    // An authenticated RD view's validator lives only in this login's in-memory grant store.
    this.etag = isMain && !read && sponsorsGood ? answer.etag : null;
    this.lastListSuccess = this.now();
    this.saveCache();
    this.publish();
    if (changed && this.manualMeasurement === null) {
      const measurement = this.measureOrigins(this.measurableOrigins(), true);
      if (!read?.viewer) {
        await measurement;
      } else {
        void measurement.catch((): void => {});
      }
    }
    return !read?.viewer || authorized;
  }

  private async fetchSignedRegionsFrom(
    origin: string,
    pin: string | null,
    ifNoneMatch: string | null,
    read?: RdRead,
    authToken?: string | null,
  ): Promise<RegionsFetchAnswer | null> {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (read) {
      if (origin !== RELAY_URL || pin !== null || !this.rd.live(read)) return null;
      headers['Authorization'] = 'Bearer ' + read.credential.token;
    } else if (authToken !== undefined && authToken !== null && authToken.length > 0) {
      if (origin === RELAY_URL && pin === null) {
        headers['Authorization'] = 'Bearer ' + authToken;
      }
    }
    if (ifNoneMatch !== null) {
      headers['If-None-Match'] = ifNoneMatch;
    }
    if (pin !== null) {
      try {
        const pinned = await pinnedHttpGet(origin, REGIONS_PATH, pin, headers, 15000);
        if (pinned === null) {
          return null;
        }
        const etag = pinned.headers['etag'] ?? null;
        return { status: pinned.status, body: pinned.body, etag };
      } catch {
        return null;
      }
    }
    const request = http.createHttp();
    try {
      const response = await request.request(origin + REGIONS_PATH, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false,
        maxRedirects: 0,
        maxLimit: 64 * 1024,
        connectTimeout: 15000,
        readTimeout: 15000,
      });
      const header = response.header as Record<string, Object> | undefined;
      const rawEtag = header?.['etag'] ?? header?.['ETag'];
      return {
        status: response.responseCode,
        body: typeof response.result === 'string' ? response.result : '',
        etag: typeof rawEtag === 'string' ? rawEtag : null,
      };
    } catch {
      return null;
    } finally {
      request.destroy();
    }
  }

  /** Whether the main relay takes relay tokens, from `GET /v1`; null before the first answer. */
  async refreshRelayFeatures(): Promise<void> {
    if (this.readingFeatures !== null) {
      return this.readingFeatures;
    }
    const gap = this.relayTokensFeature === null ? REGION_TIMING.retryGap : REGION_TIMING.check;
    if (this.featuresAt !== null && this.now() - this.featuresAt < gap) {
      return;
    }
    this.readingFeatures = this.fetchRelayFeatures();
    try {
      await this.readingFeatures;
    } finally {
      this.featuresAt = this.now();
      this.readingFeatures = null;
    }
  }

  private async fetchRelayFeatures(): Promise<void> {
    const request = http.createHttp();
    try {
      const response = await request.request(RELAY_URL + '/v1', {
        method: http.RequestMethod.GET,
        header: { 'Accept': 'application/json' },
        expectDataType: http.HttpDataType.STRING,
        usingCache: false,
        connectTimeout: 5000,
        readTimeout: 5000,
      });
      if (response.responseCode === 200) {
        const info = parseRelayInfo(JSON.parse(response.result as string));
        if (info !== null) {
          const previous = this.relayTokensFeature;
          this.relayTokensFeature = info.features.includes(RELAY_TOKENS_FEATURE);
          this.regionsFeature = info.features.includes(REGIONS_FEATURE);
          // A missing capability suspends its use, but does not reject a credential.
          if (!this.relayTokensFeature && previous !== false) {
            this.etag = null;
            this.needsSponsorPoolRefresh = true;
          }
          this.rd.sync();
          if (previous !== this.relayTokensFeature) {
            this.publish();
          }
        }
      }
    } catch {
      // Unknown stays null, which treats relay tokens as available.
    } finally {
      request.destroy();
    }
  }

  /** Measures every region whose timing is stale; failed ones retry after five minutes. */
  private async measureStale(): Promise<void> {
    await this.measureOrigins(this.measurableOrigins());
  }

  /** Manual speed test: every measurable region, whatever its timing. */
  async measureAll(): Promise<void> {
    if (!this.foreground) {
      return;
    }
    if (this.manualMeasurement !== null) {
      return this.manualMeasurement;
    }
    this.nodeTokensAskedAt = null;
    accountSession.resetRelayRenewal?.();
    const manualToken = ++this.manualMeasurementToken;
    const epoch = this.measureScheduler.currentEpoch;
    let cancelResolve: (() => void) | null = null;
    const cancelled = new Promise<void>((resolve): void => {
      cancelResolve = resolve;
    });
    const run = this.refreshAndMeasure(manualToken, epoch);
    // Avoid unhandled rejection if a cancelled run later throws after measureAll() settled.
    void run.catch((): void => {});
    const tracked = Promise.race([run, cancelled]);
    this.manualMeasurement = tracked;
    this.manualCancelResolve = cancelResolve;
    this.publish();
    try {
      await tracked;
    } finally {
      if (this.manualMeasurementToken === manualToken) {
        this.manualMeasurement = null;
        this.manualCancelResolve = null;
        this.publish();
      }
    }
  }

  private isManualCurrent(manualToken: number, epoch: number): boolean {
    return this.foreground &&
      this.manualMeasurementToken === manualToken &&
      this.measureScheduler.currentEpoch === epoch;
  }

  private async refreshAndMeasure(manualToken: number, epoch: number): Promise<void> {
    await this.refreshList();
    if (!this.isManualCurrent(manualToken, epoch)) {
      return;
    }
    await this.measureOrigins(this.measurableOrigins(), true);
    if (!this.isManualCurrent(manualToken, epoch)) {
      return;
    }
    await this.measureOwn(true);
  }

  private measurableOrigins(): string[] {
    const origins: string[] = [];
    const list = this.list;
    if (list !== null) {
      for (const region of list.regions) {
        if (isCloudRelayGroupAllowed(regionGroupOf(region)) && !origins.includes(region.origin)) {
          origins.push(region.origin);
        }
      }
    }
    if (this.sponsorsOn() && this.sponsorList !== null) {
      for (const region of this.sponsorList.regions) {
        if (region.state === 'active' && !origins.includes(region.origin)) {
          origins.push(region.origin);
        }
      }
    }
    return origins;
  }

  /** A current verified official pin; historical names and own relays grant no trust. */
  officialPinOf(origin: string): string | null {
    const list = this.list;
    if (list !== null && list.serial >= this.serial) {
      const region = regionListRegionByOrigin(list, origin);
      if (region !== null) {
        return region.pin;
      }
    }
    const forwardedRegion = this.forwardedRegionByOrigin(origin);
    if (forwardedRegion !== null) {
      return forwardedRegion.pin;
    }
    for (const entry of this.legsByHost.entries()) {
      if ((this.hostSerials.get(entry[0]) ?? -1) < this.serial) {
        continue;
      }
      const region = entry[1].find((leg: HostLegRegion): boolean => leg.region.origin === origin)?.region;
      if (region !== undefined) {
        return region.pin;
      }
    }
    return null;
  }

  /** The verified pin a node is timed through: an official one's, else that of a sponsor node in use. */
  private measuredPinOf(origin: string): string | null {
    return this.officialPinOf(origin) ??
      (this.sponsorsOn() ? this.verifiedSponsorRegion(origin)?.pin ?? null : null);
  }

  private async measureOrigins(origins: string[], all: boolean = false): Promise<void> {
    await this.measureTargets(origins.map((origin: string): RelayMeasureTarget => ({
      origin, pin: this.measuredPinOf(origin), own: false,
    })), all);
  }

  private async measureOwn(all: boolean = false): Promise<void> {
    await this.measureTargets(Array.from(this.ownRelays.values()).map((own: OwnRelayEndpoint): RelayMeasureTarget => ({
      origin: own.url, pin: own.pin ?? null, own: true,
    })), all);
  }

  private canMeasure(target: RelayMeasureTarget): boolean {
    return this.foreground && ((target.own && this.isOwnRelayOriginPermitted(target.origin)) || (!target.own && (
      this.officialActive() &&
      isCloudRelayGroupAllowed(this.cloudRelayGroup(target.origin)) &&
      this.measuredPinOf(target.origin) === target.pin
    )));
  }

  private recordMeasurement(target: RelayMeasureTarget, rtt: number | null, at: number): void {
    if (!this.canMeasure(target)) {
      return;
    }
    const currentPin = target.own ? this.ownRelays.get(target.origin)?.pin ?? null :
      this.measuredPinOf(target.origin);
    if (target.pin === currentPin && (!target.own || this.ownRelays.has(target.origin))) {
      (target.own ? this.ownTimes : this.times).set(target.origin, { rtt, at });
    }
  }

  private async measureTargets(targets: RelayMeasureTarget[], all: boolean): Promise<void> {
    const epoch = this.measureScheduler.currentEpoch;
    await this.measureScheduler.schedule(targets, all);
    if (this.foreground && this.cellularOnly === false && epoch === this.measureScheduler.currentEpoch) {
      void this.waitScheduler.schedule(targets, false).catch((): void => {});
    }
  }

  private waitForOrigin(origin: string, own: boolean = false): number | null {
    const raw = (own ? this.ownTimes : this.times).get(origin)?.rtt;
    if (raw === undefined || raw === null) return null;
    const pin = own ? this.ownRelays.get(origin)?.pin ?? null : this.measuredPinOf(origin);
    return this.waits.get(relayMeasureTargetKey({ origin, pin, own }))?.wait ?? raw;
  }

  private canTimeWait(target: RelayMeasureTarget): boolean {
    if (this.cellularOnly !== false || !this.canMeasure(target)) return false;
    const raw = (target.own ? this.ownTimes : this.times).get(target.origin)?.rtt;
    if (raw === undefined || raw === null) return false;
    if (target.own) {
      const own = this.ownRelays.get(target.origin);
      return own !== undefined && (own.pin ?? null) === target.pin;
    }
    return this.isOfficialOrigin(target.origin) || this.sponsorInUse(target.origin) !== null;
  }

  private async timeWait(target: RelayMeasureTarget, signal: CancelSignal): Promise<number | null> {
    const took: number[] = [];
    for (let i = 0; i < WAITS_LEAST; i++) {
      if (signal.aborted || !this.canTimeWait(target)) return null;
      await new Promise<void>((resolve): void => {
        const timer = setTimeout((): void => { detach(); resolve(); }, WAITS_GAP_MS);
        const detach = signal.onCancel((): void => { clearTimeout(timer); resolve(); });
      });
      if (signal.aborted || !this.canTimeWait(target)) return null;
      const ms = await this.ping(target.origin, target.pin, signal, false);
      if (ms === null || signal.aborted || !this.canTimeWait(target)) return null;
      took.push(ms);
    }
    const measured = roundTrips(took);
    return Math.round(measured.usual + measured.extra * WAIT_WEIGHT);
  }

  /** Warm the connection on the first reading, then time a single GET on each follow-up. */
  private async ping(origin: string, pin: string | null, signal?: CancelSignal,
    warmUp: boolean = true): Promise<number | null> {
    if (signal?.aborted) {
      return null;
    }
    if (pin !== null) {
      // A certificate-pinned node answers no trusted CA: its ping runs over the pinned socket.
      try {
        return await pinnedPing(origin, pin, REGION_TIMING.pingTimeout, signal);
      } catch {
        return null;
      }
    }
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      header: { 'Connection': 'keep-alive' },
      usingCache: false,
      connectTimeout: REGION_TIMING.pingTimeout,
      readTimeout: REGION_TIMING.pingTimeout,
    };
    if (!warmUp) return this.timedPing(origin, options, signal);
    const warmRequest = http.createHttp();
    let warmDestroyed = false;
    const destroyWarm = (): void => {
      if (!warmDestroyed) {
        warmDestroyed = true;
        try {
          warmRequest.destroy();
        } catch {
          // Ignore teardown errors if the native request is already gone.
        }
      }
    };
    const unsubWarm: (() => void) | null = signal !== undefined ? signal.onCancel(destroyWarm) : null;
    try {
      const warm = await warmRequest.request(origin + PING_PATH, options);
      if (signal?.aborted || warm.responseCode < 200 || warm.responseCode >= 300) {
        return null;
      }
    } catch {
      return null;
    } finally {
      if (unsubWarm !== null) {
        unsubWarm();
      }
      destroyWarm();
    }
    return this.timedPing(origin, options, signal);
  }

  private async timedPing(origin: string, options: http.HttpRequestOptions, signal?: CancelSignal): Promise<number | null> {
    if (signal?.aborted) {
      return null;
    }
    const timedRequest = http.createHttp();
    let timedDestroyed = false;
    const destroyTimed = (): void => {
      if (!timedDestroyed) {
        timedDestroyed = true;
        try {
          timedRequest.destroy();
        } catch {
          // Ignore teardown errors if the native request is already gone.
        }
      }
    };
    const unsubTimed: (() => void) | null = signal !== undefined ? signal.onCancel(destroyTimed) : null;
    try {
      const started = this.now();
      const timed = await timedRequest.request(origin + PING_PATH, options);
      if (signal?.aborted || timed.responseCode < 200 || timed.responseCode >= 300) {
        return null;
      }
      return Math.max(0, this.now() - started);
    } catch {
      return null;
    } finally {
      if (unsubTimed !== null) {
        unsubTimed();
      }
      destroyTimed();
    }
  }

  /** Known official region rows from the signed region list & cache for localizing host reports. */
  knownRegionRows(): RelayRegionRow[] {
    const rows: RelayRegionRow[] = [];
    const list = this.list;
    if (list !== null) {
      for (const region of list.regions) {
        const known = this.known.get(region.origin);
        // Prefer names from a higher-serial verified forwarded list over an older local list.
        const display = known !== undefined && known.serial > list.serial ? known.region : region;
        rows.push(this.rowOf(
          display.id,
          region.origin,
          display.name,
          display.names,
          region.state,
          region.pin !== null || display.pin !== null,
          regionGroupOf(display),
        ));
      }
    }
    if (!rows.some((row: RelayRegionRow): boolean => row.origin === RELAY_URL)) {
      rows.unshift(this.rowOf('main', RELAY_URL, 'Main relay', {}, 'fallback', false, 'main'));
    }
    for (const entry of this.known.values()) {
      const region = entry.region;
      if (!rows.some((row: RelayRegionRow): boolean => row.origin === region.origin)) {
        rows.push(this.rowOf(
          region.id,
          region.origin,
          region.name,
          region.names,
          'known',
          region.pin !== null,
          regionGroupOf(region),
        ));
      }
    }
    return rows;
  }

  private pruneExpiredRepeatedCooldowns(): boolean {
    if (this.repeatedCooldownOrigins.size === 0) {
      return false;
    }
    let expired = false;
    for (const origin of Array.from(this.repeatedCooldownOrigins)) {
      if (!this.isRepeatedFailureCoolingDown(origin)) {
        this.repeatedCooldownOrigins.delete(origin);
        expired = true;
      }
    }
    return expired;
  }

  /** Publishes the whole state as one object; ArkUI V1 re-renders on the replacement. */
  private publish(): void {
    if (this.officialActive()) {
      this.pruneExpiredRepeatedCooldowns();
    }
    this.scheduleRetries();
    const rows = this.knownRegionRows();
    const sponsorRows: RelayRegionRow[] = this.officialActive() && this.sponsorList !== null
      ? this.sponsorList.regions.filter((region: ListedRegion): boolean => region.state === 'active')
        .map((region: ListedRegion): RelayRegionRow =>
          this.rowOf(region.id, region.origin, region.name, region.names, region.state, region.pin !== null))
      : [];
    const ownRows = Array.from(this.ownRelays.values()).map((own: OwnRelayEndpoint): RelayRegionRow => {
      const displayName = own.name !== undefined && own.name.length > 0
        ? own.name
        : own.url.replace(/^https?:\/\//, '');
      const row = this.rowOf(own.url, own.url, displayName, {}, 'own', own.pin !== undefined);
      const measured = this.ownTimes.get(own.url);
      row.rtt = measured?.rtt ?? null;
      row.measured = measured !== undefined;
      return row;
    });
    AppStorage.setOrCreate<RelayRegionSnapshot>(RELAY_REGION_STATE_KEY, {
      loaded: this.list !== null || this.forwardedLists.length > 0,
      measuring: this.measureScheduler.isMeasuring || this.manualMeasurement !== null,
      relayOn: this.relayOn,
      officialOnly: this.officialOnly,
      rdNodes: this.rd.visible(),
      preference: relayPreferenceRaw(this.preference),
      rows,
      sponsorRows,
      ownRows,
    });
    this.onStateChange?.();
  }

  private rowOf(
    id: string,
    origin: string,
    name: string,
    names: Record<string, string>,
    state: string,
    pinned: boolean,
    group?: RelayGroup | 'main',
  ): RelayRegionRow {
    const measured = this.times.get(origin);
    const row: RelayRegionRow = {
      id, origin, name, names, state, pinned,
      rtt: measured?.rtt ?? null,
      measured: measured !== undefined,
    };
    if (group !== undefined) {
      row.group = group;
    }
    return row;
  }
}

export const relayRegions: RelayRegionStore = new RelayRegionStore();
