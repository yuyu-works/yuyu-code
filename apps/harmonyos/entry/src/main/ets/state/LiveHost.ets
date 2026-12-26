import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  CancelSignal, currentCryptoPrimitives, DaemonClientInfo, decodeBase64Url, DelegatedDaemon,
  EffectiveRelayPolicy, FrameTransport, HostConnection, hostHasPersonalAgentFeature, HostLink,
  HarmonyChannelCompression, HarmonyTransportDialer, HostRelay, HostRelayRoutePreference, HostSignal,
  keepDeviceLocalState, LiveHostCallbacks, LiveHostOptions, P2pPunchError, PairedHost, parseHostRelayRoutePreference, parsePairingLink,
  registerHarmonyCrypto, RelayGroup, utf8Decode, utf8Encode, X25519KeyPair,
} from '@yuyu/kit';
import type { ComputerLiveConnection, ComputerLiveStatus, DesktopConnection, DesktopEnd, DesktopEvent } from '@yuyu/kit';
import { LibDataChannelPeerSystem } from './LibDataChannelPeerSystem';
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
  unreadable: string[];
  /** The unreadable ones a copy was stored of, which can be removed. */
  copied: string[];
  /** Why there is no copy of the others; empty when there is one of each. */
  copyProblem: string;
}

export interface NativeHostCallbacks extends LiveHostCallbacks {
  onState: (signal: HostSignal, reason?: string) => void;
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
  await asset.add(copy);
}

/** Native host service. Credentials are retained in the OS Asset Store after approval. */
export class LiveHost {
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
    return LiveHost.loadScopeStoredHosts(activeHostScopeKey);
  }

  /** Loads non-secret paired host metadata for a specific scope without mutating active scope. */
  static async loadScopeHosts(scopeKey: string): Promise<PairedHost[]> {
    const stored = await LiveHost.loadScopeStoredHosts(scopeKey);
    return stored.hosts;
  }

  private static async loadScopeStoredHosts(scopeKey: string): Promise<StoredHosts> {
    const query = assetQuery(undefined, scopeKey);
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ATTRIBUTES);
    let rows: asset.AssetMap[];
    try {
      rows = await asset.query(query);
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) {
        return { hosts: [], unreadable: [], copied: [], copyProblem: '' };
      }
      throw error as Error;
    }
    const stored: StoredHosts = { hosts: [], unreadable: [], copied: [], copyProblem: '' };
    for (const row of rows) {
      try {
        stored.hosts.push(storedHost(row));
      } catch {
        const id = storedHostId(row, scopeKey);
        stored.unreadable.push(id);
        try {
          await copyDamaged(id, row, scopeKey);
          stored.copied.push(id);
        } catch (error) {
          stored.copyProblem = (error as Error).message;
        }
      }
    }
    return stored;
  }

  static async forgetHost(id: string): Promise<void> {
    try {
      await asset.remove(assetQuery(id));
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw error as Error;
    }
  }

  /** Removes every paired host stored under a non-official company server scope. */
  static async purgeScopeHosts(scopeKey: string): Promise<void> {
    const normalized = normalizeHostScope(scopeKey);
    if (normalized === 'official') {
      return;
    }
    try {
      await asset.remove(assetQuery(undefined, normalized));
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
        // Best-effort purge when removing a company server.
      }
    }
  }

  /** Persists a paired host and the private key its connections use, the same
   * store write `pair` does; account discovery pairing saves its host through it. */
  static async savePairedHost(host: PairedHost, privateKey: Uint8Array): Promise<void> {
    const attributes = assetQuery(host.id);
    attributes.set(asset.Tag.SECRET, privateKey);
    attributes.set(asset.Tag.DATA_LABEL_NORMAL_2, utf8Encode(JSON.stringify(host)));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attributes.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(attributes);
  }

  /** Updates stored metadata for an already-paired host without touching its private key. */
  static async updatePairedHost(host: PairedHost): Promise<void> {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.DATA_LABEL_NORMAL_2, utf8Encode(JSON.stringify(host)));
    await asset.update(assetQuery(host.id), attributes);
  }

  /** `previous`: what this device already keeps for the computer the link names. */
  async pair(link: string, previous?: PairedHost): Promise<PairedHost> {
    const payload = parsePairingLink(link);
    if (payload === null) throw new Error('Invalid pairing link');
    const generation = this.begin();
    try {
      const key = await currentCryptoPrimitives().generateX25519KeyPair();
      const connection = this.createConnection(generation);
      const host = await connection.pair(payload, key);
      this.checkActive(generation);
      keepDeviceLocalState(host, previous);
      await LiveHost.savePairedHost(host, key.privateKey);
      this.checkActive(generation);
      if (connection.pairingDaemon !== null) {
        // The pairing socket owns both calls. A HostLink could replay them on a later connection.
        this.pairingCalls = new HostSessions(host.id, host.name,
          (raw: string): Promise<void> => connection.send(raw), (): void => {});
        this.attachState = 'idle';
      }
      return host;
    } catch (error) {
      this.fail(generation, error as Error);
      throw error as Error;
    }
  }

  async connect(host: PairedHost): Promise<void> {
    const generation = this.begin();
    try {
      const query = assetQuery(host.id);
      query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
      const rows = await asset.query(query);
      if (rows.length !== 1) throw new Error('Paired host credentials are unavailable');
      const privateKey = rows[0].get(asset.Tag.SECRET) as Uint8Array;
      const key: X25519KeyPair = await currentCryptoPrimitives().importX25519KeyPair(privateKey);
      this.checkActive(generation);
      let known = JSON.stringify(host);
      const options: LiveHostOptions = {
        appVersion: this.options.appVersion,
        osVersion: this.options.osVersion,
        device: this.options.device,
        account: this.options.account,
        getAccount: this.options.getAccount,
        rdAccess: relayRegions,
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
        getRelayPenalty: this.options.getRelayPenalty,
        keepaliveTimings: this.options.keepaliveTimings,
        resolveRelayEndpoints: this.options.resolveRelayEndpoints,
        onRelayDrain: this.options.onRelayDrain,
        features: this.options.features,
        hasRelayPreference: (): boolean =>
          relayRegions.preferredRelayOriginForHost(host.id, host.relay, host.relayPreference) !== null,
        getPreferredRelayOrigin: (relay: HostRelay, hostId: string, routePref?: HostRelayRoutePreference): string | null =>
          relayRegions.preferredRelayOriginForHost(hostId, relay, routePref),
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
        onState: (signal: HostSignal, reason?: string): void => this.callbacks.onState(signal, reason),
        onConnected: (next: PairedHost, resumed: boolean, deviceId: string): void => {
          this.callbacks.onConnected(next, resumed, deviceId);
          const encoded = JSON.stringify(next);
          if (known === encoded) return;
          known = encoded;
          const attributes: asset.AssetMap = new Map();
          attributes.set(asset.Tag.DATA_LABEL_NORMAL_2, utf8Encode(encoded));
          void asset.update(assetQuery(host.id), attributes).catch((): void => {});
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

  get isOwnRelay(): boolean {
    return this.link?.isOwnRelay === true;
  }

  async send(
    rawJson: string,
    upload?: Uint8Array,
    onRawResponse?: (bytes: Uint8Array) => void,
    canSend?: () => boolean,
  ): Promise<void> {
    if (this.link === null) throw new Error('offline');
    await this.link.send(rawJson, upload, onRawResponse, canSend);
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
