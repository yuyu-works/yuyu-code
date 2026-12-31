import { asset } from '@kit.AssetStoreKit';
import { BusinessError, systemDateTime } from '@kit.BasicServicesKit';
import {
  CancelSignal, currentCryptoPrimitives, DaemonClientInfo, decodeBase64Url, encodeBase64Url, DelegatedDaemon,
  EffectiveRelayPolicy, FrameTransport, HostConnection, hostHasPersonalAgentFeature, HostLink,
  HarmonyChannelCompression, HarmonyTransportDialer, HostRelay, HostRelayRoutePreference, HostSignal,
  keepDeviceLocalState, LiveHostCallbacks, LiveHostOptions, P2pPunchError, PairedHost, parseHostRelayRoutePreference, parsePairingLink,
  registerHarmonyCrypto, RelayGroup, utf8Decode, utf8Encode, X25519KeyPair,
} from '@yuyu/kit';
import type { ArchiveWriter, ComputerLiveConnection, ComputerLiveStatus, DesktopConnection, DesktopEnd, DesktopEvent, HostSendCheck, HostSendMode, UploadGate } from '@yuyu/kit';
import { LibDataChannelPeerSystem } from './LibDataChannelPeerSystem';
import { removeCompanyAliases } from './CompanyAssets';
import { forgetDesktopSound } from './AppearancePrefs';
import { relayRegions } from './RelayRegionStore';
import { HostSessions } from './HostSessions';
import type { LiveSessionRequest, LiveSessionUpdate } from './LiveSessions';

/** A dialer that pins certificate-pinned relay nodes against the verified region list. */
function regionPinningDialer(): HarmonyTransportDialer {
  const dialer = new HarmonyTransportDialer();
  dialer.pinOf = (origin: string): string | null => relayRegions.officialPinOf(origin);
  return dialer;
}

export { LiveHostCallbacks, LiveHostOptions, PairedHost } from '@yuyu/kit';

const HOST_ASSET_GROUP = 'kettu.paired-host.v1';

const HOST_ALIAS_PREFIX = 'kettu.host.';
const DAMAGED_ALIAS_PREFIX = 'kettu.damaged-host.';

let activeHostScopeKey: string = 'official';

function normalizeHostScope(scopeKey: string): string {
  const clean = scopeKey.trim();
  if (clean.length === 0 || clean === 'official') {
    return 'official';
  }
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function hostAssetGroupForScope(scopeKey: string): string {
  const normalized = normalizeHostScope(scopeKey);
  return normalized === 'official' ? HOST_ASSET_GROUP : `yuyu.inst.${normalized}.paired-host.v1`;
}

function hostAssetAliasPrefixForScope(scopeKey: string): string {
  const normalized = normalizeHostScope(scopeKey);
  return normalized === 'official' ? HOST_ALIAS_PREFIX : `yuyu.inst.${normalized}.host.`;
}

function hostAssetAliasForScope(scopeKey: string, id: string): string {
  return hostAssetAliasPrefixForScope(scopeKey) + id;
}

function damagedHostAssetAliasForScope(scopeKey: string, id: string): string {
  const normalized = normalizeHostScope(scopeKey);
  return normalized === 'official' ? DAMAGED_ALIAS_PREFIX + id : `yuyu.inst.${normalized}.damaged-host.${id}`;
}

export function setHostStorageScope(scopeKey: string): void {
  activeHostScopeKey = normalizeHostScope(scopeKey);
}

export function currentHostStorageScope(): string {
  return activeHostScopeKey;
}

interface PairingStatus {
  state: string;
  service: boolean;
  account: string | null;
}

interface PairingReceipt {
  status: string;
  accountId: string | null;
  clientId: string | null;
}

/** The paired computers of this device, and the ones whose stored record could not be read. */
export interface StoredHosts {
  hosts: PairedHost[];
  reviews?: string[];
  unreadable: string[];
  /** The unreadable ones a copy was stored of, which can be removed. */
  copied: string[];
  /** Why there is no copy of the others; empty when there is one of each. */
  copyProblem: string;
}

export interface NativeHostCallbacks extends LiveHostCallbacks {
  onState: (signal: HostSignal, reason?: string) => void;
  onRoundMissed?: () => void;
  onConnected: (host: PairedHost, resumed: boolean, deviceId: string) => void;
  onComputerLiveReady?: () => void;
}

function assetQuery(id?: string, scopeKey: string = activeHostScopeKey): asset.AssetMap {
  const query: asset.AssetMap = new Map();
  query.set(asset.Tag.DATA_LABEL_NORMAL_1, utf8Encode(hostAssetGroupForScope(scopeKey)));
  if (id !== undefined) query.set(asset.Tag.ALIAS, utf8Encode(hostAssetAliasForScope(scopeKey, id)));
  return query;
}

/** The computer a stored record describes; throws when it cannot be read. */
function storedHost(row: asset.AssetMap): PairedHost {
  const data = row.get(asset.Tag.DATA_LABEL_NORMAL_2) as Uint8Array;
  const host = JSON.parse(utf8Decode(data)) as PairedHost;
  if (typeof host.hostKey !== 'string' || decodeBase64Url(host.hostKey)?.length !== 32 ||
    host.id !== host.hostKey || !Array.isArray(host.addresses)) {
    throw new Error('Stored host metadata is invalid');
  }
  const routePref = parseHostRelayRoutePreference(host.relayPreference);
  if (routePref === 'follow') {
    host.relayPreference = undefined;
  } else {
    host.relayPreference = routePref;
  }
  return host;
}

/** The computer a record is stored under, which its alias says also when the rest cannot be read. */
function storedHostId(row: asset.AssetMap, scopeKey: string = activeHostScopeKey): string {
  const alias = utf8Decode(row.get(asset.Tag.ALIAS) as Uint8Array);
  const prefix = hostAssetAliasPrefixForScope(scopeKey);
  return alias.startsWith(prefix) ? alias.substring(prefix.length) : alias;
}

/** Stores what an unreadable record says a second time, apart from the paired computers. The key is
 * left out: it is the device's own, which has an entry of its own. */
async function copyDamaged(id: string, row: asset.AssetMap, scopeKey: string = activeHostScopeKey): Promise<void> {
  const copy: asset.AssetMap = new Map();
  copy.set(asset.Tag.ALIAS, utf8Encode(damagedHostAssetAliasForScope(scopeKey, id)));
  copy.set(asset.Tag.SECRET, utf8Encode('no key'));
  copy.set(asset.Tag.DATA_LABEL_NORMAL_2, row.get(asset.Tag.DATA_LABEL_NORMAL_2) as Uint8Array);
  copy.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
  copy.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
  copy.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
  if (scopeKey === 'official') {
    await asset.add(copy);
  } else {
    await serializeHostWrite(async (): Promise<void> => {
      if (activeHostScopeKey !== scopeKey) throw new Error('Server changed');
      await asset.add(copy);
    });
  }
}

// A review alias is random and unrelated to any key, account, address or code.
const REVIEW_GROUP = 'yuyu.pairing-review.v1';
const REVIEW_PREFIX = 'yuyu.review.';
let hostWrites: Promise<void> = Promise.resolve();
const hostVersions = new Map<string, string>();

function serializeHostWrite(write: () => Promise<void>): Promise<void> {
  const next = hostWrites.then(write);
  hostWrites = next.catch((): void => {});
  return next;
}

async function removeHostAssets(query: asset.AssetMap): Promise<void> {
  try {
    await asset.remove(query);
  } catch (error) {
    if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw error as Error;
  }
}

export interface PairingWrite {
  review: string;
  current: () => boolean;
  committed?: () => void;
}

// Older builds put the review id in the live record. A surviving reminder cannot
// distinguish a cancelled save from a failed cleanup, so keep that key inactive.
interface LegacyPairing extends PairedHost {
  review?: string;
  needsPairing?: boolean;
}

function pendingQuery(review?: string): asset.AssetMap {
  const query: asset.AssetMap = new Map();
  query.set(asset.Tag.DATA_LABEL_NORMAL_1, utf8Encode('yuyu.pending-pairing.v1'));
  if (review !== undefined) query.set(asset.Tag.ALIAS, utf8Encode('yuyu.pending.' + review));
  return query;
}

async function discardPending(review?: string): Promise<void> {
  try {
    await asset.remove(pendingQuery(review));
  } catch (error) {
    if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw error as Error;
  }
}

function reviewQuery(id?: string): asset.AssetMap {
  const query: asset.AssetMap = new Map();
  query.set(asset.Tag.DATA_LABEL_NORMAL_1, utf8Encode(REVIEW_GROUP));
  if (id !== undefined) query.set(asset.Tag.ALIAS, utf8Encode(REVIEW_PREFIX + id));
  return query;
}

async function findAssets(query: asset.AssetMap, secret: boolean): Promise<asset.AssetMap[]> {
  query.set(asset.Tag.RETURN_TYPE, secret ? asset.ReturnType.ALL : asset.ReturnType.ATTRIBUTES);
  try {
    return await asset.query(query);
  } catch (error) {
    if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) return [];
    throw error as Error;
  }
}

function pairingAsset(attributes: asset.AssetMap, data: Uint8Array, key: Uint8Array, replace: boolean): asset.AssetMap {
  attributes.set(asset.Tag.SECRET, key);
  attributes.set(asset.Tag.DATA_LABEL_NORMAL_2, data);
  attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
  attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
  attributes.set(asset.Tag.CONFLICT_RESOLUTION, replace ? asset.ConflictResolution.OVERWRITE : asset.ConflictResolution.THROW_ERROR);
  return attributes;
}

async function writePairing(host: PairedHost, privateKey: Uint8Array, scope: string,
  guard: PairingWrite): Promise<void> {
  if (scope !== activeHostScopeKey || !guard.current()) throw new Error('Pairing cancelled');
  const data = utf8Encode(JSON.stringify(host));
  await asset.add(pairingAsset(pendingQuery(guard.review), data, privateKey, false));
  try {
    let replace = false;
    try {
      replace = (await findAssets(assetQuery(host.id, scope), true)).length === 1;
    } catch {
      // An unreadable entry must still be protected by the atomic create-only check.
    }
    // No await between checking both approvals and atomically replacing the live credential.
    if (scope !== activeHostScopeKey || !guard.current()) throw new Error('Pairing cancelled');
    const record = pairingAsset(assetQuery(host.id, scope), data, privateKey, replace);
    // Keep a non-secret identifier with the pairing through restarts and welcome updates.
    record.set(asset.Tag.DATA_LABEL_NORMAL_3, utf8Encode(guard.review));
    asset.addSync(record);
    const alias = hostAssetAliasForScope(scope, host.id);
    hostVersions.set(alias, guard.review);
    guard.committed?.();
  } finally {
    // A crash or an unavailable store leaves only a disposable staging slot.
    void discardPending(guard.review).catch((): void => {});
  }
}

/** Native host service. Credentials are retained in the OS Asset Store after approval. */
export class LiveHost {
  private pendingReview = '';
  private reviewWarning: (id: string, uncertain: boolean) => void = () => {};
  private committed = false;
  private discarding: Promise<void> | null = null;
  private connection: HostConnection | null = null;
  private pairingCalls: HostSessions | null = null;
  private attachState: 'idle' | 'checking' | 'verified' | 'sent' = 'idle';
  private link: HostLink | null = null;
  private foreground: boolean = true;
  private desktopLocked: boolean = false;
  private cellularOnly: boolean | null = null;
  private generation: number = 0;
  private busy: boolean = false;
  private readonly options: LiveHostOptions;
  private readonly callbacks: NativeHostCallbacks;

  constructor(options: LiveHostOptions, callbacks: NativeHostCallbacks) {
    this.options = options;
    this.callbacks = callbacks;
    registerHarmonyCrypto();
  }

  /** Each computer has a record of its own: one that cannot be read is left as it is, and the
   * others are listed. Throws when the store itself cannot be read. */
  static async loadPairedHosts(): Promise<StoredHosts> {
    // Only the pending group is disposable. Review reminders are never commit tokens.
    await serializeHostWrite(() => discardPending());
    return LiveHost.loadScopeStoredHosts(activeHostScopeKey);
  }

  /** Loads non-secret paired host metadata for a specific scope without mutating active scope. */
  static async loadScopeHosts(scopeKey: string): Promise<PairedHost[]> {
    const stored = await LiveHost.loadScopeStoredHosts(scopeKey);
    return stored.hosts;
  }

  private static async loadScopeStoredHosts(scopeKey: string): Promise<StoredHosts> {
    await hostWrites;
    const rows = await findAssets(assetQuery(undefined, scopeKey), false);
    const reviews = (await findAssets(reviewQuery(), false)).map((row: asset.AssetMap): string =>
      utf8Decode(row.get(asset.Tag.ALIAS) as Uint8Array).substring(REVIEW_PREFIX.length));
    const stored: StoredHosts = { hosts: [], unreadable: [], copied: [], copyProblem: '', reviews };
    for (const row of rows) {
      let host: LegacyPairing;
      try {
        host = storedHost(row) as LegacyPairing;
      } catch {
        const id = storedHostId(row, scopeKey);
        stored.unreadable.push(id);
        try {
          await copyDamaged(id, row, scopeKey);
          stored.copied.push(id);
        } catch (error) {
          stored.copyProblem = (error as Error).message;
        }
        continue;
      }
      if (host.needsPairing) continue;
      if (host.review && reviews.includes(host.review)) {
        // Mark only the exact old record before the reminder can be acknowledged.
        // A new pairing replaces it normally, without deleting an ambiguous old key.
        const query = assetQuery(storedHostId(row, scopeKey), scopeKey);
        query.set(asset.Tag.DATA_LABEL_NORMAL_2, row.get(asset.Tag.DATA_LABEL_NORMAL_2) as Uint8Array);
        const disabled: asset.AssetMap = new Map();
        host.needsPairing = true;
        disabled.set(asset.Tag.DATA_LABEL_NORMAL_2, utf8Encode(JSON.stringify(host)));
        await serializeHostWrite(() => asset.update(query, disabled));
        continue;
      }
      const alias = hostAssetAliasForScope(scopeKey, host.id);
      const version = row.get(asset.Tag.DATA_LABEL_NORMAL_3);
      if (version instanceof Uint8Array && !hostVersions.has(alias)) {
        hostVersions.set(alias, utf8Decode(version));
      }
      stored.hosts.push(host);
    }
    return stored;
  }

  static pairingKey(id: string): string {
    const alias = hostAssetAliasForScope(activeHostScopeKey, id);
    return JSON.stringify([activeHostScopeKey, id, hostVersions.get(alias) ?? 0]);
  }

  static async forgetHost(id: string, samePairing?: () => boolean): Promise<boolean> {
    const scope = activeHostScopeKey;
    const key = LiveHost.pairingKey(id);
    let removed = false;
    await serializeHostWrite(async (): Promise<void> => {
      // A replacement ahead of this removal can reuse both the id and the displayed pairing time.
      if (key !== LiveHost.pairingKey(id) || (samePairing && !samePairing())) return;
      try {
        await asset.remove(assetQuery(id));
      } catch (error) {
        if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw error as Error;
      }
      forgetDesktopSound(scope, id);
      removed = true;
    });
    return removed;
  }

  /** Removes every paired host stored under a non-official company server scope. */
  static async purgeScopeHosts(scopeKey: string): Promise<void> {
    if (scopeKey === 'official') return;
    if (!/^inst_[0-9a-f]{24}$/.test(scopeKey) || scopeKey === activeHostScopeKey) {
      throw new Error('Invalid host removal scope');
    }
    await serializeHostWrite(async (): Promise<void> => {
      try {
        await removeHostAssets(assetQuery(undefined, scopeKey));
        forgetDesktopSound(scopeKey);
      } finally {
        await removeCompanyAliases(scopeKey, 'damaged-host');
      }
    });
    const prefix = hostAssetAliasPrefixForScope(scopeKey);
    for (const alias of hostVersions.keys()) {
      if (alias.startsWith(prefix)) hostVersions.delete(alias);
    }
  }

  static async beginPairingReview(): Promise<string> {
    const id = encodeBase64Url(currentCryptoPrimitives().randomBytes(16));
    const attributes = reviewQuery(id);
    attributes.set(asset.Tag.SECRET, utf8Encode('review'));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    await asset.add(attributes);
    return id;
  }

  static async clearPairingReview(id: string): Promise<void> {
    try {
      await asset.remove(reviewQuery(id));
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw error as Error;
    }
  }

  static savePairedHost(host: PairedHost, privateKey: Uint8Array, guard: PairingWrite): Promise<void> {
    const scope = activeHostScopeKey;
    return serializeHostWrite(() => writePairing(host, privateKey, scope, guard));
  }

  /** Updates stored metadata for an already-paired host without touching its private key. */
  static async updatePairedHost(host: PairedHost): Promise<void> {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.DATA_LABEL_NORMAL_2, utf8Encode(JSON.stringify(host)));
    const query = assetQuery(host.id);
    const alias = hostAssetAliasForScope(activeHostScopeKey, host.id);
    const version = hostVersions.get(alias);
    await serializeHostWrite(async (): Promise<void> => {
      if (hostVersions.get(alias) === version) await asset.update(query, attributes);
    });
  }

  /** `previous`: what this device already keeps for the computer the link names. */
  async pair(link: string, previous: PairedHost | undefined, current: () => boolean,
    warn: (id: string, uncertain: boolean) => void): Promise<PairedHost> {
    const payload = parsePairingLink(link);
    if (payload === null) throw new Error('Invalid pairing link');
    const generation = this.begin();
    try {
      const key = await currentCryptoPrimitives().generateX25519KeyPair();
      const connection = this.createConnection(generation);
      this.reviewWarning = warn;
      const active = (): boolean => this.generation === generation && this.busy && current() &&
        connection.relayCurrent &&
        (connection.origin === undefined || connection.isOwnRelay || this.options.isOfficialRelayAllowed?.() !== false);
      const host = await connection.pair(payload, key, async (): Promise<void> => {
        if (!active()) throw new Error('Pairing cancelled');
        const id = await LiveHost.beginPairingReview();
        if (!active()) {
          await LiveHost.clearPairingReview(id).catch((): void => warn(id, false));
          throw new Error('Pairing cancelled');
        }
        this.pendingReview = id;
      });
      if (!active() || host.id !== encodeBase64Url(payload.hostKey) || host.hostKey !== host.id) {
        throw new Error('Pairing cancelled');
      }
      this.checkActive(generation);
      keepDeviceLocalState(host, previous);
      await LiveHost.savePairedHost(host, key.privateKey, {
        review: this.pendingReview, current: active,
        committed: (): void => {
          this.committed = true;
          connection.commitPairing();
          const id = this.pendingReview;
          this.pendingReview = '';
          void LiveHost.clearPairingReview(id).catch((): void => warn(id, false));
        },
      });
      this.checkActive(generation);
      if (connection.pairingDaemon !== null) {
        // The pairing socket owns both calls. A HostLink could replay them on a later connection.
        this.pairingCalls = new HostSessions(host.id, host.name,
          (raw: string): Promise<void> => connection.send(raw), (): void => {});
        this.attachState = 'idle';
      }
      return host;
    } catch (error) {
      await this.discardPairing();
      throw error as Error;
    }
  }

  async connect(host: PairedHost): Promise<void> {
    const generation = this.begin();
    try {
      await hostWrites;
      this.checkActive(generation);
      const query = assetQuery(host.id);
      query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
      const rows = await asset.query(query);
      if (rows.length !== 1) throw new Error('Paired host credentials are unavailable');
      const privateKey = rows[0].get(asset.Tag.SECRET) as Uint8Array;
      const key: X25519KeyPair = await currentCryptoPrimitives().importX25519KeyPair(privateKey);
      this.checkActive(generation);
      let known = JSON.stringify(host);
      const options: LiveHostOptions = {
        uploadNow: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
        appVersion: this.options.appVersion,
        osVersion: this.options.osVersion,
        device: this.options.device,
        account: this.options.account,
        getAccount: this.options.getAccount,
        rdAccess: relayRegions,
        ownRelayAccess: this.options.ownRelayAccess,
        getRelayToken: this.options.getRelayToken,
        getMainRelayToken: this.options.getMainRelayToken,
        getRelayPin: this.options.getRelayPin,
        getSponsorNode: this.options.getSponsorNode,
        isRelayBarred: this.options.isRelayBarred,
        prepareRelayToken: this.options.prepareRelayToken,
        relayCredentialCheck: this.options.relayCredentialCheck,
        resolveRelayTargets: this.options.resolveRelayTargets,
        isOfficialRelayAllowed: this.options.isOfficialRelayAllowed,
        onRelayAttempted: this.options.onRelayAttempted,
        onRelayFailed: this.options.onRelayFailed,
        onRelayStable: this.options.onRelayStable,
        getRelayPenalty: this.options.getRelayPenalty,
        keepaliveTimings: this.options.keepaliveTimings,
        resolveRelayEndpoints: this.options.resolveRelayEndpoints,
        onRelayDrain: this.options.onRelayDrain,
        features: this.options.features,
        hasRelayPreference: (): boolean =>
          relayRegions.preferredRelayOriginForHost(host.id, host.relay, host.relayPreference) !== null,
        getPreferredRelayOrigin: (relay: HostRelay, hostId: string, routePref?: HostRelayRoutePreference,
          currentOrigin?: string): string | null =>
          relayRegions.preferredRelayOriginForHost(hostId, relay, routePref, currentOrigin),
        matchesRelayPreference: (origin: string, relay: HostRelay): boolean => relayRegions.matchesPreference(origin, relay),
        getRelayGroup: (origin: string): RelayGroup | 'main' => relayRegions.cloudRelayGroup(origin),
        resolveEffectivePolicy: (
          relay: HostRelay,
          hostId: string,
          routePref?: HostRelayRoutePreference,
        ): EffectiveRelayPolicy => relayRegions.resolveEffectivePolicyForHost(relay, hostId, routePref),
        isOwnRelayConnected: (hostId: string, origin: string): boolean | null =>
          relayRegions.isOwnRelayConnected(hostId, origin) ?? null,
      };
      const peers = new LibDataChannelPeerSystem((): ReadonlyArray<string> => relayRegions.stunServers());
      const link = new HostLink(regionPinningDialer(), options, {
        onReceive: (raw: string): void => this.callbacks.onReceive(raw),
        onAnswering: (requestId: number): void => this.callbacks.onAnswering?.(requestId),
        onState: (signal: HostSignal, reason?: string): void => this.callbacks.onState(signal, reason),
        onRoundMissed: (): void => this.callbacks.onRoundMissed?.(),
        onConnected: (next: PairedHost, resumed: boolean, deviceId: string): void => {
          this.callbacks.onConnected(next, resumed, deviceId);
          const encoded = JSON.stringify(next);
          if (known === encoded) return;
          known = encoded;
          if (this.generation === generation && this.busy) {
            void LiveHost.updatePairedHost(next).catch((): void => {});
          }
        },
        onComputerLiveReady: (): void => {
          this.callbacks.onComputerLiveReady?.();
        },
      }, new HarmonyChannelCompression(), peers);
      this.link = link;
      link.setDesktopLocked(this.desktopLocked);
      link.setForeground(this.foreground);
      link.networkChanged(this.cellularOnly);
      link.start(host, key);
    } catch (error) {
      this.fail(generation, error as Error);
      throw error as Error;
    }
  }

  confirmPairing(matches: boolean): void {
    if (this.connection === null) throw new Error('Pairing has not started');
    this.connection.confirmPairing(matches);
  }

  get pairingDaemon(): DaemonClientInfo | null {
    if (this.pairingCalls === null ||
      (this.options.getAccount !== undefined && this.options.getAccount() !== this.options.account)) return null;
    return this.connection?.pairingDaemon ?? null;
  }

  private async pairingCall(calls: HostSessions, request: LiveSessionRequest): Promise<LiveSessionUpdate | null> {
    const timer = setTimeout((): void => calls.close(), 15000);
    try {
      const update = await calls.call(request);
      return this.pairingCalls === calls && this.pairingDaemon !== null ? update : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async pairingSignedOut(): Promise<boolean> {
    const calls = this.pairingCalls;
    if (calls === null || this.pairingDaemon === null || this.attachState === 'checking' || this.attachState === 'sent') {
      return false;
    }
    this.attachState = 'checking';
    const update = await this.pairingCall(calls, calls.wire.remoteStatus());
    if (this.pairingCalls !== calls) return false;
    const status = update?.result as PairingStatus | undefined;
    const signedOut = status?.state === 'on' && status.service === true && status.account === null;
    this.attachState = signedOut ? 'verified' : 'idle';
    return signedOut;
  }

  async attachPairedDaemon(grant: DelegatedDaemon): Promise<boolean> {
    const calls = this.pairingCalls;
    const owner = grant.account.id;
    const family = grant.familyId;
    if (calls === null || this.pairingDaemon === null || this.attachState !== 'verified' ||
      owner.length === 0 || family.length === 0 || this.options.account !== owner) return false;
    // Even a lost reply may mean the host committed the attachment.
    this.attachState = 'sent';
    const update = await this.pairingCall(calls, calls.wire.accountAttach(grant));
    const result = update?.result as PairingReceipt | undefined;
    return this.pairingCalls === calls && (result?.status === 'attached' || result?.status === 'already_signed_in') &&
      result.accountId === owner && (result.clientId === null || result.clientId === family);
  }

  /** The ms until it dials the computer, see `HostLink.timeToDial`: 0 also while it reads the key to dial with. */
  get timeToDial(): number | null {
    if (this.link !== null) return this.link.timeToDial;
    return this.busy ? 0 : null;
  }

  get carriesBytes(): boolean {
    return this.link?.carriesBytes === true;
  }

  get terminalAllowed(): boolean {
    return this.link?.terminalAllowed === true;
  }

  get pushSupported(): boolean {
    return this.link?.pushSupported === true;
  }

  get accountAttachSupported(): boolean {
    return this.link?.accountAttachSupported === true;
  }

  get loadSupported(): boolean {
    return this.link?.loadSupported === true;
  }

  get sessionListDeltaSupported(): boolean {
    return this.link?.sessionListDeltaSupported === true;
  }

  get personalAgentSupported(): boolean {
    return this.link !== null && hostHasPersonalAgentFeature(this.link.welcomeFeatures);
  }

  get queueReorderSupported(): boolean {
    return this.link?.queueReorderSupported === true;
  }

  get welcomeFeatures(): string[] {
    return this.link !== null ? this.link.welcomeFeatures : [];
  }

  get connectionGeneration(): number {
    return this.link !== null ? this.link.connectionGeneration : 0;
  }

  get welcomeGeneration(): number {
    return this.link !== null ? this.link.welcomeGeneration : 0;
  }

  get isOwnRelay(): boolean {
    return this.link?.isOwnRelay === true;
  }

  async send(
    rawJson: string,
    upload?: Uint8Array,
    onRawResponse?: (bytes: Uint8Array) => void,
    canSend?: HostSendCheck,
    mode?: HostSendMode,
    uploadGate?: UploadGate,
    writeArchive?: ArchiveWriter,
  ): Promise<void> {
    if (this.link === null) throw new Error('offline');
    await this.link.send(rawJson, upload, onRawResponse, canSend, mode, uploadGate, writeArchive);
  }

  cancelRequest(id: number): void {
    this.link?.cancelRequest(id);
  }

  async sendControl(rawJson: string): Promise<void> {
    if (this.link === null) throw new Error('offline');
    await this.link.sendControl(rawJson);
  }

  desktopConnection(hostId: string, onEvent: (event: DesktopEvent) => void,
    onDisconnect: (why: DesktopEnd) => void): DesktopConnection | undefined {
    return this.link?.desktopConnection(hostId, onEvent, onDisconnect);
  }

  computerLiveConnection(
    hostId: string,
    requestId: string,
    sessionId: string,
    onStatus: (status: ComputerLiveStatus) => void,
    onDisconnect: () => void,
  ): ComputerLiveConnection | undefined {
    return this.link?.computerLiveConnection(hostId, requestId, sessionId, onStatus, onDisconnect);
  }

  async openPeerData(signal?: CancelSignal, bypassBackoff: boolean = false): Promise<FrameTransport> {
    if (this.link === null) throw new P2pPunchError('closed');
    return this.link.openPeerData(signal, bypassBackoff);
  }

  setDesktopLocked(locked: boolean): void {
    this.desktopLocked = locked;
    this.link?.setDesktopLocked(locked);
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground;
    this.link?.setForeground(foreground);
  }

  networkChanged(cellularOnly: boolean | null): void {
    this.cellularOnly = cellularOnly;
    this.link?.networkChanged(cellularOnly);
  }

  accountChanged(): void {
    this.link?.accountChanged();
    this.link?.relayChanged();
  }

  relayChanged(picked: boolean = false): void {
    this.link?.relayChanged(picked);
  }

  relayRegionsChanged(): void {
    this.link?.relayRegionsChanged();
  }

  relayDrained(origin: string): void {
    this.link?.relayDrained(origin);
  }

  setRelayPreference(preference: HostRelayRoutePreference): void {
    this.link?.setRelayPreference(preference);
  }

  updateHostRelay(relay: HostRelay, lastRelay?: string, lastRelayOwn?: boolean): void {
    this.link?.updateHostRelay(relay, lastRelay, lastRelayOwn);
  }

  retry(): void {
    this.link?.retry();
  }

  discardPairing(): Promise<void> {
    if (this.discarding !== null) return this.discarding;
    this.discarding = this.discardOriginal();
    return this.discarding;
  }

  private async discardOriginal(): Promise<void> {
    const connection = this.connection;
    if (connection === null || this.committed) {
      this.disconnect();
      return;
    }
    this.generation++;
    this.busy = false;
    const result = await connection.abandonPairing(this.attachState === 'sent');
    this.disconnect();
    await hostWrites;
    const id = this.pendingReview;
    this.pendingReview = '';
    if (id.length === 0) return;
    if (result === 'unknown') this.reviewWarning(id, true);
    else await LiveHost.clearPairingReview(id).catch((): void => this.reviewWarning(id, false));
  }

  disconnect(): void {
    this.generation++;
    this.busy = false;
    this.pairingCalls?.close();
    this.pairingCalls = null;
    this.link?.close();
    this.link = null;
    const connection = this.connection;
    this.connection = null;
    connection?.disconnect();
  }

  private begin(): number {
    if (this.busy) throw new Error('Host connection is already active');
    this.busy = true;
    return ++this.generation;
  }

  private checkActive(generation: number): void {
    if (this.generation !== generation || !this.busy) throw new Error('Connection cancelled');
  }

  private createConnection(generation: number): HostConnection {
    this.checkActive(generation);
    const callbacks: LiveHostCallbacks = {
      onResponseFailure: (id: number, cause: string): void => {
        if (this.generation === generation) this.pairingCalls?.cancelRequest(id, cause);
      },
      onReceive: (json: string): void => {
        if (this.generation !== generation) return;
        if (this.pairingCalls !== null) this.pairingCalls.receive(json);
        else this.callbacks.onReceive(json);
      },
      onVerificationCode: (code: string): void => this.callbacks.onVerificationCode(code),
      onDisconnect: (error: Error): void => {
        if (this.generation === generation) {
          this.pairingCalls?.close();
          this.pairingCalls = null;
          this.busy = false;
          this.callbacks.onDisconnect(error);
        }
      },
    };
    const connection = new HostConnection(regionPinningDialer(), this.options, callbacks,
      new HarmonyChannelCompression());
    this.connection = connection;
    return connection;
  }

  private fail(generation: number, error: Error): void {
    if (this.generation === generation) {
      this.busy = false;
      this.connection?.disconnect(error);
    }
  }
}
