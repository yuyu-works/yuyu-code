import type { X25519KeyPair } from '../crypto/Primitives';
import { P2P_DATA_FEATURE, P2P_FEATURE, P2pPunchError, PeerOffer } from '../remote-desktop/P2P';
import type { P2pMessage, PeerSystem } from '../remote-desktop/P2P';
import { RdControl, RD_RELAY_FEATURE } from '../remote-desktop/RdRelay';
import type { RdFailure } from '../remote-desktop/RdRelay';
import { COMPUTER_LIVE_FEATURE, DATA_LANE_FEATURE, LaneRequestError } from '../remote-desktop/DataLane';
import {
  buildComputerLiveRenew,
  buildComputerLiveSubscribe,
  buildComputerLiveUnsubscribe,
  parseComputerLiveStatus,
} from '../remote-desktop/ComputerLive';
import type { ComputerLiveStatus } from '../remote-desktop/ComputerLive';
import type { ViewerTrace } from '../remote-desktop/ViewerTrace';
import type { DataLaneOptions, DataLaneRoute } from '../remote-desktop/ClientDataLane';
import type { DesktopControlLink, DesktopEvent } from '../remote-desktop/RemoteDesktopClient';
import { CancelController } from '../transport/Transport';
import { dialOwnRelay } from '../transport/OwnRelayAccess';
import type { CancelSignal, FrameTransport, TransportDialer } from '../transport/Transport';
import type { ChannelCompression } from './Channel';
import { ChannelMessageTooLarge } from './Channel';
import {
  AccountUnreachableError, HOST_SILENCE_MS, HostClosedError, HostConnection, HostResponseError,
  HostUploadError, parseHostAddresses, RELAY_WAITING_EARLY_COMPARE_MS,
} from './HostConnection';
import type { ArchiveWriter, ResponseFailure } from './HostDownloads';
import type { HostRoute, LiveHostOptions, PairedHost, PrepareRelayOptions, UploadGate } from './HostConnection';
import { ListAnswers, parseListRawBytes } from './ListAnswers';
import type { ListRead } from './ListAnswers';
import { AWAY_COMPARE_MS, CompareTimer, PathPings, PathTimes, PROBE_TIMEOUT_MS, rankPaths,
  shouldCarry, shouldMove, UNTRIED_MS } from './PathTimes';
import { RELAY_STABLE_MS } from './RelayRest';
import { carriers, timePaths, tryPaths } from './PathTrial';
import type { TimedPath } from './PathTrial';
import type { PathRef } from './PathTimes';
import { FAILBACK_COOLDOWN_MS, hostOwnRelays, isOwnRelay, parseHostRelay, RELAY_URL } from './Relay';
import { reconnectsAfter } from './RelayDial';
import type { RelayEndpoint } from './RelayDial';
import type { EffectiveRelayPolicy } from './RelayRegions';
import {
  effectiveHostRelayPreference, isCloudRelayGroupAllowed, ownRelayEndpoint, parseRelayOwnMessage, relaySlotTierIndex,
  resolveEffectiveRelayPolicy,
} from './RelayRegions';
import type { HostRelay, HostRelayRoutePreference, OwnRelayEndpoint, RelayGroup, ResumeRequest } from './ProtocolTypes';
import { MAX_UPLOAD_BYTES, normalizeHostRelayRoute } from './ProtocolTypes';

export type HostSignal = 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'unreachable';

export interface HostLinkCallbacks {
  onState(signal: HostSignal, reason?: string): void;
  /** The signal may stay unchanged across a failed dial and its automatic retries. */
  onRoundMissed?(): void;
  onConnected(host: PairedHost, resumed: boolean, deviceId: string): void;
  onReceive(raw: string): void;
  /** An answer that comes in parts starts here, in line with the events around it; `onReceive` has it once it is whole. */
  onAnswering?: (requestId: number) => void;
  onComputerLiveReady?(): void;
}

export interface DesktopConnection {
  readonly link: DesktopControlLink;
  allowed(): boolean;
  observe(listener: (network: boolean) => void): () => void;
  readonly options: DataLaneOptions;
  dispose(): void;
}

export interface ComputerLiveConnection {
  readonly features: readonly string[];
  readonly isOfficialRelay: boolean;
  readonly options: DataLaneOptions;
  subscribe(): Promise<void>;
  renew(viewerId: string): Promise<void>;
  unsubscribe(viewerId: string): void;
  dispose(): void;
}

interface ComputerLiveBinding {
  connection: HostConnection;
  requestId: string;
  sessionId: string;
  viewerId?: string;
  retiring?: boolean;
  rd?: RdControl;
  cancel: CancelController;
  relayId?: string;
  owner?: RelayEndpoint;
  onStatus(status: ComputerLiveStatus): void;
  onDisconnect(): void;
}

interface DesktopCall {
  timer: ReturnType<typeof setTimeout>;
  resolve(result: DesktopEvent): void;
  reject(error: Error): void;
}

export type DesktopEnd = 'cut' | 'over' | 'background';

interface DesktopBinding {
  route?: DataLaneRoute;
  account?: string;
  usedRelay: boolean;
  connection: HostConnection;
  retiring?: boolean;
  rd?: RdControl;
  cancel: CancelController;
  legacy: boolean;
  legacyViewer?: string;
  relayId?: string;
  owner?: RelayEndpoint;
  calls: Map<number, DesktopCall>;
  onEvent(event: DesktopEvent): void;
  onDisconnect(why: DesktopEnd): void;
}

const LEGACY_DESKTOP_METHODS = [
  'remoteDesktop.open', 'remoteDesktop.close', 'remoteDesktop.takeOver', 'remoteDesktop.setMode',
  'remoteDesktop.selectDisplay', 'remoteDesktop.setQuality', 'remoteDesktop.pause', 'remoteDesktop.requestKeyframe',
  'remoteDesktop.ack', 'remoteDesktop.input', 'remoteDesktop.releaseAll',
];

function requireOrdinaryMessage(message: DesktopEvent): void {
  if (typeof message.type === 'string' &&
    (message.type.startsWith('rd.') || message.type.startsWith('computer.live.'))) {
    throw new Error('Reserved desktop control');
  }
  if (message.type === 'request' && typeof message.method === 'string' && message.method.startsWith('remoteDesktop.')) {
    throw new Error('Desktop requests require an active viewer binding');
  }
}

// Replaying these actions can create another copy or apply an obsolete confirmation.
// Project files.write and files.delete still use the host's normal resume cursor.
const NON_REPLAYABLE_METHODS = new Set<string>([
  'settings.update', 'notifications.set', 'memory.setEnabled', 'memory.setBotEnabled',
  'plugins.install', 'plugins.setChannelKinds',
  'plugins.linkCard', 'market.undoExtensionChange',
  'terminals.input', 'terminals.create',
  'worktrees.retrySetup', 'worktrees.skipSetup',
  'roles.save', 'roles.delete',
  'sessions.importBatch', 'storage.clean', 'usage.clearRecord', 'diagnostics.clearVerbose', 'sshVault.importServers',
  'sshVault.upsertServer', 'sshVault.upsertCredential',
  'agents.draftReport', 'host.report', 'host.submitReport',
  'fs.write', 'fs.delete', 'fs.mkdir', 'fs.rename', 'files.upload', 'genui.saveState',
]);

// A guarded request follows the normal resume cursor unless its method also forbids replay.
export type HostSendMode = 'noReplay' | 'guarded';

function isNonReplayable(message: DesktopEvent, mode?: HostSendMode): boolean {
  return mode === 'noReplay' || (typeof message.method === 'string' && NON_REPLAYABLE_METHODS.has(message.method));
}

/** Guarded writes check with writing=false while queued and true at the transport handoff. */
export type HostSendCheck = (resending?: boolean, writing?: boolean) => boolean;

interface LinkRequest {
  message: Record<string, unknown>;
  upload?: Uint8Array;
  onRawResponse?: (bytes: Uint8Array) => void;
  writeArchive?: ArchiveWriter;
  canSend?: HostSendCheck;
  awaitingWrite?: boolean;
  staging?: boolean;
  mode?: HostSendMode;
  uploadGate?: UploadGate;
  wire: number;
  unread?: boolean;
  sentOn: HostConnection | null;
  list?: ListRead;
  unconditional?: boolean;
  resolve(): void;
  reject(error: Error): void;
}

export class HostLink {
  private static readonly activeLinks: Set<HostLink> = new Set();
  readonly lists: ListAnswers = new ListAnswers();

  static trimAllListCaches(): void {
    HostLink.activeLinks.forEach((link: HostLink): void => link.trimListCache());
  }
  private readonly dialer: TransportDialer;
  private readonly options: LiveHostOptions;
  private readonly callbacks: HostLinkCallbacks;
  private readonly compression?: ChannelCompression;
  private readonly peerSystem?: PeerSystem;
  private peer: PeerOffer | null = null;
  private desktop?: DesktopBinding;
  private desktopEpoch = 0;
  private readonly desktopListeners = new Set<(network: boolean) => void>();
  private rdEnded?: string;
  private advertisesRelay = false;
  private punchFailed = false;
  private networkEpoch = 0;
  private computerLive?: ComputerLiveBinding;
  // Keep only the wire IDs. The host may finish opening after the viewer has gone away.
  private readonly legacyOpens = new Set<number>();
  private host: PairedHost | null = null;
  private key: X25519KeyPair | null = null;
  private connection: HostConnection | null = null;
  private sending: HostConnection | null = null;
  private uploadReady = false;
  private flushAgain = false;
  private resume: ResumeRequest | undefined;
  private requests: Map<number, LinkRequest> = new Map();
  private inFlight: Map<number, number> = new Map();
  private nextWire: number = 1;
  private nextUploadStream: number = 1;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** When `retryTimer` ends, or null when none runs. */
  private retryAt: number | null = null;
  private attemptTimer: ReturnType<typeof setTimeout> | undefined;
  private signalTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectDeadline: number = 0;
  private reconnectRemaining: number | undefined;
  private reconnectReason: string | undefined;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private resumeExpiresAt: number = 0;
  private foreground: boolean = true;
  /** Since when the app is in the background; undefined in the foreground. */
  private awaySince: number | undefined;
  /** When this device last changed its network, or came back after the host gave its connections up. */
  private leftAt: number = 0;
  private desktopLocked = false;
  private cellularOnly: boolean = false;
  // Until the bearer is known, allow ordinary dials but no traffic just for measuring.
  private allowTrials: boolean = false;
  private stopped: boolean = false;
  private welcomed: boolean = false;
  private failures: number = 0;
  private sentAccount: string | undefined;
  private refusedAccount: string | undefined;
  private readonly times: PathTimes = new PathTimes();
  private candidates: Set<HostConnection> = new Set();
  private standby: HostConnection | null = null;
  private moving: boolean = false;
  private comparing: boolean = false;
  private trial: CancelController | null = null;
  /** A failing path can use these handshakes without waiting for any trial. */
  private openingTrial: CancelController | null = null;
  private joining: boolean = false;
  private comparePending: boolean = false;
  private pathGeneration: number = 0;
  private readonly compares: CompareTimer = new CompareTimer((again: boolean): void => {
    void this.comparePaths(again);
  });
  /** Somebody picked a relay here, and no comparison has looked at it yet. */
  private asked: boolean = false;
  /** A comparison waits until nothing in use would end with a move. */
  private putOff: boolean = false;
  /** Leaves the path unless something comes after the ping that went at `putOffPingAt`. */
  private putOffTimer: ReturnType<typeof setTimeout> | undefined;
  private putOffPingAt: number = 0;
  private failbackTimer: ReturnType<typeof setTimeout> | undefined;
  private lastMoveAt: number = 0;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private drainingPath: string | undefined;
  private earlyCompareLink: HostConnection | null = null;
  private localDisconnect: HostConnection | null = null;
  private relaySince: number | undefined;
  private controlGeneration: number = 0;
  private welcomedGeneration: number = 0;
  signal: HostSignal = 'connecting';
  private signalReason: string | undefined;

  constructor(dialer: TransportDialer, options: LiveHostOptions, callbacks: HostLinkCallbacks,
    compression?: ChannelCompression, peerSystem?: PeerSystem) {
    this.dialer = dialer;
    this.peerSystem = peerSystem;
    this.options = options;
    this.callbacks = callbacks;
    this.compression = compression;
  }

  start(host: PairedHost, key: X25519KeyPair): void {
    HostLink.activeLinks.add(this);
    this.host = host;
    this.key = key;
    this.callbacks.onState(this.signal);
    this.dial();
  }

  /** Releases cached conditional list bytes under memory pressure without disturbing in-flight reads. */
  trimListCache(): void {
    this.lists.trimMemory();
  }

  /**
   * The ms until it dials the computer: 0 while it does or is connected, null when it does not plan to. `signal`
   * does not tell: after the first try it keeps saying how the last one ended.
   */
  get timeToDial(): number | null {
    if (this.connection !== null) return 0;
    return this.retryAt === null ? null : Math.max(0, this.retryAt - Date.now());
  }

  get carriesBytes(): boolean {
    return this.welcomed && this.connection?.carriesBytes === true;
  }

  get terminalAllowed(): boolean {
    return this.welcomed && this.connection?.terminalAllowed === true;
  }

  get pushSupported(): boolean {
    return this.welcomed && this.connection?.pushSupported === true;
  }

  get accountAttachSupported(): boolean {
    return this.welcomed && this.connection?.accountAttachSupported === true;
  }

  get loadSupported(): boolean {
    return this.welcomed && this.connection?.loadSupported === true;
  }

  get sessionListDeltaSupported(): boolean {
    return this.welcomed && this.connection?.sessionListDeltaSupported === true;
  }

  get queueReorderSupported(): boolean {
    return this.welcomed && this.connection?.queueReorderSupported === true;
  }

  get welcomeFeatures(): string[] {
    return this.welcomed && this.connection !== null ? this.connection.welcomeFeatures : [];
  }

  get connectionGeneration(): number {
    return this.controlGeneration;
  }

  get welcomeGeneration(): number {
    return this.welcomedGeneration;
  }

  get isOwnRelay(): boolean {
    return this.welcomed && this.connection?.isOwnRelay === true;
  }

  /** A fire-and-forget channel message with no request lifecycle (e.g. `relay.prefer`).
   * Nothing is retransmitted across reconnects; the caller decides when to resend. */
  async sendControl(raw: string): Promise<void> {
    const message = JSON.parse(raw) as Record<string, unknown>;
    if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid host message');
    requireOrdinaryMessage(message);
    if (!this.welcomed || this.connection === null || this.moving) throw new Error('offline');
    await this.connection.send(raw);
  }

  /** Only the active authenticated control path may negotiate a new data transport. */
  async openPeerData(signal?: CancelSignal, bypassBackoff = false, trace?: ViewerTrace): Promise<FrameTransport> {
    const link = this.connection;
    if (!link || link.failure !== null || !this.welcomed || this.moving || this.stopped || !this.foreground ||
      this.desktopLocked || signal?.aborted) throw new P2pPunchError('closed');
    if (!this.peerSystem || !link.welcomeFeatures.includes(P2P_DATA_FEATURE)) throw new P2pPunchError('unsupported');
    if (!this.peer) {
      const offer: PeerOffer = new PeerOffer({
        system: this.peerSystem,
        send: (message: P2pMessage): Promise<void> => {
          if (this.connection !== link || this.peer !== offer) throw new P2pPunchError('closed');
          return this.sendControl(JSON.stringify(message));
        },
      });
      this.peer = offer;
    }
    const peer = this.peer;
    const transport = await peer.openData(signal, bypassBackoff, trace);
    if (this.peer !== peer || this.connection !== link || signal?.aborted) {
      transport.close();
      throw new P2pPunchError('closed');
    }
    return transport;
  }

  /** Only an established, independent data lane can outlive its authenticated control path. */
  desktopConnection(hostId: string, onEvent: (event: DesktopEvent) => void,
    onDisconnect: (why: DesktopEnd) => void): DesktopConnection | undefined {
    const connection = this.connection;
    const host = this.host;
    const key = this.key;
    if (this.desktop || !host || host.id !== hostId || !key || !connection || connection.failure !== null ||
      !this.welcomed || this.stopped || this.moving || !this.foreground || this.desktopLocked ||
      this.belongsElsewhere()) return undefined;
    const features = connection.welcomeFeatures;
    const snapshot: PairedHost = {
      id: host.id, hostKey: host.hostKey, name: host.name, platform: host.platform, version: host.version,
      route: host.route, addresses: parseHostAddresses(host.addresses), relay: parseHostRelay(host.relay) ?? undefined,
      lastRelay: host.lastRelay, relayPreference: host.relayPreference,
    };
    const relayTargets = this.desktopRelays(snapshot);
    const own = connection.isOwnRelay ? relayTargets.find(ep => ep.origin === connection.origin) : undefined;
    const legacy = (connection.isDirect || own !== undefined) && !features.includes(DATA_LANE_FEATURE);
    const binding: DesktopBinding = {
      account: connection.helloAccount, usedRelay: !connection.isDirect && !connection.isOwnRelay,
      connection, cancel: new CancelController(), calls: new Map(), legacy, onEvent, onDisconnect,
      relayId: snapshot.relay?.id, owner: legacy ? own : undefined,
    };
    const desktopEpoch = this.desktopEpoch;
    const original = (): boolean => this.desktop === binding && this.connection === connection &&
      this.welcomed && !this.moving && !connection.failure && this.foreground && !this.desktopLocked;
    const link: DesktopControlLink = {
      hostAnswers: async (): Promise<boolean> => {
        if (!original()) return false;
        connection.probe();
        while (original() && connection.desktopProbePending) {
          await new Promise<void>(resolve => { setTimeout(resolve, 50); });
        }
        return original();
      },
      hostId, features, route: connection.isDirect ? 'direct' : own ? 'ownRelay' : 'cloud',
      request: (method, params) => this.desktopRequest(binding, method, params),
    };
    let candidate: RelayEndpoint | undefined;
    const epoch = this.networkEpoch;
    const dialer: TransportDialer = {
      dialDirect: (address, port, opts) => {
        if (this.desktop !== binding) return Promise.reject(new Error('offline'));
        return this.dialer.dialDirect(address, port, opts);
      },
      dialRelay: (origin, id, token, _drain, pin, opts) => {
        // Direct and ICE attempts can outlive a host relay update. Recheck before contacting an owner.
        const target = this.desktopRelays(host).find(ep => ep.origin === origin && ep.pin === (pin ?? null));
        if (this.desktop !== binding || token !== null || host.relay?.id !== id || !target) {
          return Promise.reject(new Error('Desktop relay unavailable'));
        }
        candidate = target;
        return dialOwnRelay(this.options.ownRelayAccess, this.dialer, origin, id, undefined, pin, opts);
      },
    };
    const options: DataLaneOptions = {
      host: snapshot, deviceKey: key, dialer, compression: this.compression, relayTargets,
      appVersion: this.options.appVersion, osVersion: this.options.osVersion, cellularOnly: this.cellularOnly,
      controlFeatures: features, signal: binding.cancel.signal,
      now: () => this.currentNow(), relayed: !connection.isDirect, punchFailed: this.punchFailed,
      notePunch: through => {
        if (this.networkEpoch === epoch && this.desktop === binding && this.connection === connection &&
          !connection.failure) this.punchFailed = !through;
      },
      canRetryNode: () => this.connection === connection && !connection.failure && !binding.rd?.check(),
      selected: route => {
        if (this.desktop !== binding || legacy) return;
        binding.route = route;
        binding.owner = route === 'ownRelay' ? candidate : undefined;
        this.checkDesktopRelay();
      },
    };
    const access = this.options.rdAccess;
    if (access && !legacy) {
      const account = connection.helloAccount;
      const check = (): RdFailure | undefined => {
        const current = this.host;
        if (this.desktop !== binding || binding.retiring || this.stopped || !current ||
          !this.foreground || this.desktopLocked) return 'policy';
        if (!binding.route && (this.connection !== connection || this.moving || connection.failure)) return 'node-failed';
        const local = this.options.getAccount ? this.options.getAccount() : this.options.account;
        if (!local || !/^[!-~]{1,64}$/.test(local) || !access.rdAccountCurrent(local)) return 'signed-out';
        if (!features.includes(DATA_LANE_FEATURE) || !features.includes(RD_RELAY_FEATURE)) return 'unsupported';
        if (!current.account) return 'host-signed-out';
        if (local !== account || current.account !== local) return 'forbidden';
        if (!this.advertisesRelay || !current.relay || current.relay.id !== binding.relayId) return 'no-node';
        if (current.relay.groups && !current.relay.groups.includes('community')) return 'policy';
        if (!access.allowsRdRelay(hostId, current.relay) || this.options.isOfficialRelayAllowed?.() === false) return 'policy';
        return undefined;
      };
      binding.rd = new RdControl(access, account ?? '', check, async raw => {
        // Preparation cannot move. Once open, only cancellation is sent, on the resumed session.
        if (binding.route === 'rdRelay' && (binding.connection.failure || this.moving ||
          !this.welcomed || binding.connection !== this.connection)) {
          if (this.resume) this.rdEnded = raw;
          return;
        }
        await binding.connection.send(raw);
      });
      options.rd = binding.rd;
      dialer.dialRdRelay = (id, grant, opts) => {
        if (check() || id !== binding.relayId || !this.dialer.dialRdRelay || !access.isRdGrantCurrent(grant)) {
          return Promise.reject(new Error('Desktop relay unavailable'));
        }
        return this.dialer.dialRdRelay(id, grant, opts);
      };
    }
    if (this.peerSystem) {
      options.openPeer = async (signal: CancelSignal, bypass: boolean): Promise<FrameTransport> => {
        if (this.desktop !== binding || this.connection !== connection) throw new P2pPunchError('closed');
        return this.openPeerData(signal, bypass, options.trace);
      };
    }
    this.desktop = binding;
    return {
      link, options,
      allowed: () => {
        if (this.stopped || this.desktopLocked || desktopEpoch !== this.desktopEpoch ||
          !this.host || this.host.id !== hostId || this.belongsElsewhere()) return false;
        if (binding.owner) return this.advertisesRelay && this.host.relay?.id === binding.relayId &&
          this.desktopRelays(this.host).some(ep => ep.origin === binding.owner?.origin && ep.pin === binding.owner?.pin);
        if (binding.route === 'rdRelay') {
          const relay = this.host.relay;
          return !!relay && this.advertisesRelay && relay.id === binding.relayId &&
            this.options.isOfficialRelayAllowed?.() !== false && access?.allowsRdRelay(hostId, relay) === true &&
            !!binding.account && access.rdAccountCurrent(binding.account) && this.host.account === binding.account &&
            (!this.welcomed || this.connection?.welcomeFeatures.includes(RD_RELAY_FEATURE) === true);
        }
        return binding.route !== 'p2p' || !binding.usedRelay || this.options.isOfficialRelayAllowed?.() !== false;
      },
      observe: listener => {
        this.desktopListeners.add(listener);
        return (): void => { this.desktopListeners.delete(listener); };
      },
      dispose: (): void => {
        if (this.desktop === binding) this.retireDesktop(false);
      },
    };
  }

  /** One Computer Live window subscription per authenticated path; retires on lock, background, account, or route loss. */
  computerLiveConnection(
    hostId: string,
    requestId: string,
    sessionId: string,
    onStatus: (status: ComputerLiveStatus) => void,
    onDisconnect: () => void,
  ): ComputerLiveConnection | undefined {
    const connection = this.connection;
    const host = this.host;
    const key = this.key;
    if (!host || host.id !== hostId || !key || !connection || connection.failure !== null ||
      !this.welcomed || this.stopped || this.moving || !this.foreground || this.desktopLocked ||
      this.belongsElsewhere()) return undefined;
    if (this.computerLive !== undefined) this.retireComputerLive(false);
    const features = connection.welcomeFeatures;
    const snapshot: PairedHost = {
      id: host.id, hostKey: host.hostKey, name: host.name, platform: host.platform, version: host.version,
      route: host.route, addresses: parseHostAddresses(host.addresses), relay: parseHostRelay(host.relay) ?? undefined,
      lastRelay: host.lastRelay, relayPreference: host.relayPreference,
    };
    const relayTargets = this.desktopRelays(snapshot);
    const own = connection.isOwnRelay ? relayTargets.find(ep => ep.origin === connection.origin) : undefined;
    const isOfficialRelay = !connection.isDirect && own === undefined;
    const binding: ComputerLiveBinding = {
      connection, requestId, sessionId, cancel: new CancelController(), onStatus, onDisconnect,
      relayId: snapshot.relay?.id,
    };
    const dialer: TransportDialer = {
      dialDirect: (address, port, opts) => {
        if (this.computerLive !== binding) return Promise.reject(new Error('offline'));
        binding.owner = undefined;
        return this.dialer.dialDirect(address, port, opts);
      },
      dialRelay: (origin, id, token, _drain, pin, opts) => {
        const target = this.desktopRelays(host).find(ep => ep.origin === origin && ep.pin === (pin ?? null));
        if (this.computerLive !== binding || token !== null || host.relay?.id !== id || !target) {
          return Promise.reject(new Error('Desktop relay unavailable'));
        }
        binding.owner = target;
        return dialOwnRelay(this.options.ownRelayAccess, this.dialer, origin, id, undefined, pin, opts);
      },
    };
    const options: DataLaneOptions = {
      host: snapshot, deviceKey: key, dialer, compression: this.compression, relayTargets,
      appVersion: this.options.appVersion, osVersion: this.options.osVersion, cellularOnly: this.cellularOnly,
      controlFeatures: features, signal: binding.cancel.signal,
    };
    const access = this.options.rdAccess;
    if (access) {
      const account = connection.helloAccount;
      const check = (): RdFailure | undefined => {
        if (this.computerLive !== binding || this.connection !== connection || binding.retiring || connection.failure ||
          this.stopped || this.moving || !this.foreground || this.desktopLocked) return 'node-failed';
        const local = this.options.getAccount ? this.options.getAccount() : this.options.account;
        if (!local || !/^[!-~]{1,64}$/.test(local) || !access.rdAccountCurrent(local)) return 'signed-out';
        if (!features.includes(DATA_LANE_FEATURE) || !features.includes(RD_RELAY_FEATURE) ||
          !features.includes(COMPUTER_LIVE_FEATURE)) return 'unsupported';
        if (!host.account) return 'host-signed-out';
        if (local !== account || host.account !== local) return 'forbidden';
        if (!host.relay || host.relay.id !== binding.relayId) return 'no-node';
        if (!access.allowsRdRelay(hostId, host.relay) || this.options.isOfficialRelayAllowed?.() === false) return 'policy';
        return undefined;
      };
      binding.rd = new RdControl(access, account ?? '', check, raw => connection.send(raw));
      options.rd = binding.rd;
      dialer.dialRdRelay = (id, grant, opts) => {
        if (check() || id !== binding.relayId || !this.dialer.dialRdRelay || !access.isRdGrantCurrent(grant)) {
          return Promise.reject(new Error('Desktop relay unavailable'));
        }
        binding.owner = undefined;
        return this.dialer.dialRdRelay(id, grant, opts);
      };
    }
    if (this.peerSystem) {
      options.openPeer = async (signal: CancelSignal, bypass: boolean): Promise<FrameTransport> => {
        if (this.computerLive !== binding || this.connection !== connection) throw new P2pPunchError('closed');
        binding.owner = undefined;
        return this.openPeerData(signal, bypass);
      };
    }
    this.computerLive = binding;
    const ensureLive = (): HostConnection => {
      if (this.computerLive !== binding || this.connection !== connection || binding.retiring ||
        connection.failure !== null || this.stopped || this.moving || !this.foreground || this.desktopLocked) {
        throw new Error('offline');
      }
      return connection;
    };
    return {
      features,
      isOfficialRelay,
      options,
      subscribe: async (): Promise<void> => {
        const active = ensureLive();
        await active.send(buildComputerLiveSubscribe(requestId, sessionId));
      },
      renew: async (viewerId: string): Promise<void> => {
        const active = ensureLive();
        binding.viewerId = viewerId;
        await active.send(buildComputerLiveRenew(viewerId));
      },
      unsubscribe: (viewerId: string): void => {
        if (binding.viewerId === viewerId) binding.viewerId = undefined;
        if (connection.failure === null && this.connection === connection) {
          void connection.send(buildComputerLiveUnsubscribe(viewerId)).catch((): void => {});
        }
      },
      dispose: (): void => {
        if (this.computerLive === binding) this.retireComputerLive(false);
      },
    };
  }

  private desktopRelays(host: PairedHost): RelayEndpoint[] {
    const relay = host.relay;
    if (!relay || (!relay.own && !relay.owns)) return [];
    const owners = hostOwnRelays(relay, RELAY_URL).filter(ep =>
      this.options.ownRelayAccess?.allows(ep.url) !== false &&
      (relay.own?.url === ep.url || relay.owns?.some(item => item.url === ep.url)) &&
      !this.options.rdAccess?.isSponsorOrigin(ep.url) && (this.options.getRelayPin?.(ep.url) ?? null) === null);
    const ranked = this.options.resolveRelayTargets?.(relay, {
      includeOfficial: false, hostId: host.id, lastRelay: host.lastRelay, routePreference: host.relayPreference,
    }) ?? owners.map((ep): RelayEndpoint => ({ origin: ep.url, pin: ep.pin ?? null, sendsToken: false }));
    const targets: RelayEndpoint[] = [];
    for (const target of ranked) {
      if (target.sendsToken !== false || target.own === false) continue;
      const index = owners.findIndex(ep => ep.url === target.origin && (ep.pin ?? null) === target.pin);
      if (index < 0) continue;
      owners.splice(index, 1);
      targets.push({ origin: target.origin, pin: target.pin, sendsToken: false, own: true });
    }
    return targets;
  }

  private carryDesktop(link: HostConnection): void {
    const binding = this.desktop;
    if (binding?.route) {
      binding.connection = link;
      if (link.helloAccount !== binding.account || this.belongsElsewhere() ||
        !link.welcomeFeatures.includes(DATA_LANE_FEATURE) ||
        (binding.route === 'rdRelay' && !link.welcomeFeatures.includes(RD_RELAY_FEATURE))) this.retireDesktop();
      else this.checkDesktopRelay();
    }
    if (this.rdEnded) {
      const raw = this.rdEnded;
      this.rdEnded = undefined;
      void link.send(raw).catch(() => {});
    }
  }

  private checkDesktopRelay(): void {
    if (this.desktop?.route === 'p2p' && this.desktop.usedRelay &&
      this.options.isOfficialRelayAllowed?.() === false) this.retireDesktop();
    const rd = this.desktop?.rd;
    const denied = rd?.bindingActive && rd.check();
    if (rd && denied) {
      if (this.desktop?.route === 'rdRelay') this.retireDesktop();
      else rd.withdraw(denied);
    }
    const owner = this.desktop?.owner;
    const host = this.host;
    if (owner) {
      if (!this.advertisesRelay || !host || host.relay?.id !== this.desktop?.relayId ||
        !this.desktopRelays(host).some(ep => ep.origin === owner.origin && ep.pin === owner.pin)) {
        this.retireDesktop();
      }
    }
    if (this.computerLive?.rd?.bindingActive && this.computerLive.rd.check()) this.retireComputerLive();
    const liveOwner = this.computerLive?.owner;
    if (liveOwner) {
      if (!host || host.relay?.id !== this.computerLive?.relayId ||
        !this.desktopRelays(host).some(ep => ep.origin === liveOwner.origin && ep.pin === liveOwner.pin)) {
        this.retireComputerLive();
      }
    }
  }

  // Share the ordered wire counter with normal requests, but keep these out of the replay queue.
  private async desktopRequest(binding: DesktopBinding, method: string, params: DesktopEvent): Promise<DesktopEvent> {
    const event = params.event as DesktopEvent | undefined;
    const cleanup = method === 'remoteDesktop.close' || method === 'remoteDesktop.releaseAll' ||
      (method === 'remoteDesktop.input' && event?.kind === 'key' && event.action === 'up');
    if (this.desktop !== binding || this.connection !== binding.connection || ((this.moving || binding.retiring) && !cleanup) ||
      binding.connection.failure !== null) throw new Error('offline');
    if (method !== 'remoteDesktop.status' && (!binding.legacy || !LEGACY_DESKTOP_METHODS.includes(method))) {
      throw new Error('Desktop operation unavailable on this route');
    }
    const opening = method === 'remoteDesktop.open';
    if (binding.calls.size >= 256 || (opening && this.legacyOpens.size >= 256)) {
      throw new Error('Too many pending desktop requests');
    }
    const id = this.nextWire++;
    const raw = JSON.stringify({ type: 'request', id, method, params });
    if (opening) this.legacyOpens.add(id);
    if (method === 'remoteDesktop.close' && binding.legacyViewer === params.viewerId) binding.legacyViewer = undefined;
    return new Promise<DesktopEvent>((resolve, reject): void => {
      const fail = (error: Error): void => {
        const call = binding.calls.get(id);
        if (!call) return;
        clearTimeout(call.timer);
        binding.calls.delete(id);
        reject(error);
      };
      const timer = setTimeout((): void => fail(new Error('Desktop request timed out')), 10000);
      binding.calls.set(id, { timer, resolve, reject });
      void binding.connection.send(raw).catch(fail);
    });
  }

  private closeLegacyViewer(link: HostConnection, viewerId: string): void {
    if (link.failure !== null || (!link.isDirect && !link.isOwnRelay)) return;
    const close = { type: 'request', id: this.nextWire++, method: 'remoteDesktop.close', params: { viewerId } };
    void link.send(JSON.stringify(close)).catch((error: Error) => link.disconnect(error));
  }

  private retireDesktop(notify: boolean = true, why: DesktopEnd = 'over'): void {
    const binding = this.desktop;
    if (binding?.retiring) return;
    if (binding && notify) {
      // Allow synchronous release and close on this connection before invalidating the viewer.
      binding.retiring = true;
      try { binding.onDisconnect(why); } catch { /* Viewer teardown cannot interrupt host recovery. */ }
    }
    binding?.rd?.cancel();
    this.desktop = undefined;
    if (this.computerLive === undefined) {
      this.peer?.close();
      this.peer = null;
    }
    if (!binding) return;
    // The reply may already be decoded while the viewer still awaits its open promise.
    if (binding.legacyViewer) this.closeLegacyViewer(binding.connection, binding.legacyViewer);
    binding.cancel.abort();
    for (const call of binding.calls.values()) {
      clearTimeout(call.timer);
      call.reject(new Error('offline'));
    }
    binding.calls.clear();
    this.useEnded();
  }

  private retireComputerLive(notify: boolean = true): void {
    const binding = this.computerLive;
    if (binding?.retiring) return;
    if (binding && notify) {
      binding.retiring = true;
      try { binding.onDisconnect(); } catch { /* Viewer teardown cannot interrupt host recovery. */ }
    }
    binding?.rd?.cancel();
    this.computerLive = undefined;
    if (this.desktop === undefined) {
      this.peer?.close();
      this.peer = null;
    }
    if (!binding) return;
    if (binding.viewerId !== undefined && binding.connection.failure === null && this.connection === binding.connection) {
      void binding.connection.send(buildComputerLiveUnsubscribe(binding.viewerId)).catch((): void => {});
    }
    binding.cancel.abort();
    this.useEnded();
  }

  async send(
    raw: string,
    upload?: Uint8Array,
    onRawResponse?: (bytes: Uint8Array) => void,
    canSend?: HostSendCheck,
    mode?: HostSendMode,
    uploadGate?: UploadGate,
    writeArchive?: ArchiveWriter,
  ): Promise<void> {
    const message = JSON.parse(raw) as Record<string, unknown>;
    if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid host request');
    requireOrdinaryMessage(message);
    const id = message.id;
    if (message.type !== 'request' || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
      this.requests.has(id)) throw new Error('Invalid host request');
    if (this.stopped || this.signal === 'offline' || this.signal === 'unreachable') throw new Error('offline');
    const noReplay = isNonReplayable(message, mode);
    if ((!this.welcomed || this.connection === null || this.moving) && noReplay) throw new Error('offline');
    if (upload !== undefined && upload.length > MAX_UPLOAD_BYTES) throw new HostUploadError('An upload is at most 20 MiB');
    const sent = new Promise<void>((resolve, reject): void => {
      this.requests.set(id, { message, upload: upload?.slice(), onRawResponse, canSend, mode, uploadGate, writeArchive,
        wire: 0, sentOn: null, resolve, reject });
      void this.flush();
    });
    return noReplay && upload !== undefined ? sent.finally((): void => this.useEnded()) : sent;
  }

  cancelRequest(id: number): void {
    this.cancelPending(id, 'Request cancelled');
  }

  private cancelPending(id: number, reason: string): void {
    const request = this.requests.get(id);
    if (request === undefined) return;
    this.requests.delete(id);
    this.inFlight.delete(request.wire);
    request.reject(new Error(reason));
    if (request.upload !== undefined) request.sentOn?.cancelUpload(request.wire);
    request.sentOn?.cancelDownload(request.wire);
    this.connection?.setWaiting(this.requests.size > 0);
  }

  setDesktopLocked(locked: boolean): void {
    const unlocking = this.desktopLocked && !locked;
    this.desktopLocked = locked;
    if (locked) {
      this.desktopEpoch++;
      this.retireDesktop();
      this.retireComputerLive();
    } else if (unlocking && this.welcomed && !this.moving && this.foreground && !this.stopped) {
      this.callbacks.onComputerLiveReady?.();
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    this.networkEpoch++;
    this.punchFailed = false;
    if (!foreground) {
      this.trial?.abort();
      this.awaySince = Date.now();
      this.retireDesktop(true, 'background');
      this.retireComputerLive();
    } else {
      // A connection silent by now closes itself below, even after a shorter time away.
      if (this.isGivenUp || this.connection?.isSilent === true) this.leftAt = Date.now();
      this.awaySince = undefined;
    }
    if (this.welcomed) {
      this.connection?.setForeground(foreground);
      this.standby?.setForeground(foreground);
      if (foreground) {
        this.compareSoon();
        if (!this.moving && !this.desktopLocked && !this.stopped) {
          this.callbacks.onComputerLiveReady?.();
        }
      }
    } else if (!foreground) {
      this.cancelDial();
    } else {
      this.dial();
    }
  }

  /** This device changed its network. No path is held back any more for what failed on the one before. */
  networkChanged(cellularOnly: boolean | null): void {
    this.networkEpoch++;
    this.punchFailed = false;
    this.cellularOnly = cellularOnly === true;
    this.allowTrials = cellularOnly === false;
    this.desktopListeners.forEach(listener => listener(true));
    this.leftAt = Date.now();
    this.trial?.abort();
    this.times.clearFailures();
    this.times.networkChanged();
    this.connection?.networkChanged();
    this.checkPaths();
  }

  /** Has the connection answer within seconds and compares the paths, or dials again without one. */
  private checkPaths(): void {
    if (!this.desktop?.route) this.retireDesktop(true, 'cut');
    this.retireComputerLive();
    if (this.welcomed) {
      this.controlGeneration++;
      this.connection?.probe();
      this.compareSoon();
      if (!this.moving && this.foreground && !this.desktopLocked && !this.stopped) {
        this.callbacks.onComputerLiveReady?.();
      }
    }
    else {
      this.failures = 0;
      this.cancelDial();
      this.dial();
    }
  }

  accountChanged(): void {
    this.lists.clear();
    this.trial?.abort();
    this.desktopEpoch++;
    if (this.stopped) return;
    this.retireDesktop();
    this.retireComputerLive();
    if (this.belongsElsewhere()) {
      this.welcomed = false;
      this.cancelDial();
      this.endSession();
      this.setSignal('unreachable', 'other_account');
    } else if (!this.welcomed) {
      this.failures = 0;
      this.cancelDial();
      this.setSignal('connecting');
      this.dial();
    }
  }

  setRelayPreference(preference: HostRelayRoutePreference): void {
    if (this.host === null) return;
    const normalized = normalizeHostRelayRoute(preference) ?? 'follow';
    const next = normalized === 'follow' ? undefined : normalized;
    if (this.host.relayPreference === next) return;
    this.host.relayPreference = next;
    // User-initiated preference changes bypass automatic failback anti-flap cooldown.
    this.lastMoveAt = 0;
    this.relayChanged(true);
  }

  /** Updates offline host relay metadata from account discovery and triggers reconnect. */
  updateHostRelay(relay: HostRelay, lastRelay?: string, lastRelayOwn?: boolean): void {
    if (this.host === null || this.welcomed) return;
    this.host.relay = relay;
    this.host.lastRelay = lastRelay;
    this.host.lastRelayOwn = lastRelay !== undefined ? lastRelayOwn : undefined;
    this.retry();
  }

  /** Includes owner routes withdrawn by the company and sponsor nodes disabled by the user. */
  private isBarred(link: HostConnection): boolean {
    if (!link.relayCurrent) return true;
    return link.origin !== undefined && !link.isOwnRelay && link.pathKey.startsWith('relay ') &&
      this.options.isRelayBarred?.(link.origin) === true;
  }

  /** The relays this device may take changed; `picked` when somebody chose one of them here. */
  relayChanged(picked: boolean = false): void {
    this.options.ownRelayAccess?.refresh();
    this.trial?.abort();
    if (picked) this.asked = true;
    this.checkDesktopRelay();
    const host = this.host;
    const current = this.connection;
    const officialBlocked = this.options.isOfficialRelayAllowed !== undefined &&
      !this.options.isOfficialRelayAllowed();
    // Sever any disallowed standby relay immediately (e.g. official standby while on direct LAN).
    if (this.standby !== null && !this.isStandbyAllowed(this.standby)) {
      const standby = this.standby;
      this.standby = null;
      standby.disconnect();
    }
    for (const link of Array.from(this.candidates)) {
      if (this.isBarred(link)) link.disconnect();
    }
    if (current !== null && this.isBarred(current)) {
      this.localDisconnect = current;
      current.disconnect(new Error('Relay is no longer allowed'));
      return;
    }
    if (!this.welcomed) {
      this.checkPaths();
      return;
    }
    const currentIsRelay = host?.route === 'relay' || current?.pathKey.startsWith('relay ') === true;
    if (currentIsRelay && current !== null) {
      const currentOrigin = current.origin ?? host?.lastRelay;
      const isOfficialConnection = !current.isOwnRelay;
      const disallowed = (officialBlocked && isOfficialConnection) ||
        host?.relay === undefined ||
        (currentOrigin !== undefined && !this.isRelayOriginAllowed(currentOrigin, host.relay));
      if (disallowed) {
        // Immediately sever a disallowed official relay (sign-out or official relay switch off)
        // while preserving direct LAN and owner-hosted relay connections.
        if (officialBlocked && isOfficialConnection) {
          this.localDisconnect = current;
          current.disconnect(new Error('Official relay disabled'));
          return;
        }
        if (current.resumeCursor !== undefined) {
          this.compareSoon();
        } else {
          this.localDisconnect = current;
          current.disconnect(new Error('Relay is no longer allowed'));
        }
        return;
      }
    }
    this.compareSoon();
  }

  /** Whether a relay may be kept as the standby by the choices as they are now. */
  private isStandbyAllowed(standby: HostConnection): boolean {
    if (this.isBarred(standby)) return false;
    const relay = this.host?.relay;
    if (relay === undefined) return false;
    if (!standby.isOwnRelay && this.options.isOfficialRelayAllowed !== undefined &&
      !this.options.isOfficialRelayAllowed()) return false;
    const origin = standby.origin ??
      (standby.pathKey.startsWith('relay ') ? standby.pathKey.slice(6) : undefined);
    return origin === undefined || this.isRelayOriginAllowed(origin, relay);
  }

  private currentNow(): number {
    return this.options.now !== undefined ? this.options.now() : Date.now();
  }

  private effectivePolicyForHost(host: PairedHost): EffectiveRelayPolicy {
    if (host.relay !== undefined && this.options.resolveEffectivePolicy !== undefined) {
      return this.options.resolveEffectivePolicy(host.relay, host.id, host.relayPreference);
    }
    return resolveEffectiveRelayPolicy(host.relay, host.relayPreference, undefined, undefined, RELAY_URL);
  }

  private cloudGroupOfOrigin(origin: string): RelayGroup | 'main' {
    if (origin === RELAY_URL) {
      return 'main';
    }
    return this.options.getRelayGroup !== undefined ? this.options.getRelayGroup(origin) : 'community';
  }

  private relayTierForHost(host: PairedHost, origin: string | undefined, isOwn: boolean): number | null {
    if (origin === undefined || origin.length === 0) {
      return null;
    }
    const effective = this.effectivePolicyForHost(host);
    if (effective.mode !== 'priority') {
      return null;
    }
    return relaySlotTierIndex(origin, isOwn, isOwn ? 'community' : this.cloudGroupOfOrigin(origin), effective.order);
  }

  private scheduleFailbackCheck(): void {
    if (this.stopped || !this.foreground || this.failbackTimer !== undefined) {
      return;
    }
    const cooldown = this.options.failbackCooldownMs ?? FAILBACK_COOLDOWN_MS;
    const elapsed = this.currentNow() - this.lastMoveAt;
    const delay = Math.max(0, cooldown - elapsed);
    this.failbackTimer = setTimeout((): void => {
      this.failbackTimer = undefined;
      if (!this.stopped && this.welcomed) {
        this.compareSoon(0);
      }
    }, delay);
  }

  private hasOfficialRelay(host: PairedHost): boolean {
    if (host.relay === undefined || isOwnRelay(host.relay, RELAY_URL)) {
      return false;
    }
    if (host.relay.groups !== undefined &&
      !host.relay.groups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group))) {
      return false;
    }
    if (this.options.isOfficialRelayAllowed !== undefined) {
      return this.options.isOfficialRelayAllowed();
    }
    return true;
  }

  private preferredOriginForHost(host: PairedHost, currentOrigin?: string): string | null {
    const relay = host.relay;
    if (relay === undefined) {
      return null;
    }
    const owns = hostOwnRelays(relay, RELAY_URL);
    const own = owns.length > 0 ? owns[0] : ownRelayEndpoint(relay, RELAY_URL);
    const routePref = effectiveHostRelayPreference(host.relayPreference);
    if (routePref.startsWith('prefer:own:')) {
      const targetOrigin = routePref.slice('prefer:own:'.length);
      const matched = owns.find((ep: OwnRelayEndpoint): boolean => ep.url === targetOrigin);
      // A host may still advertise a withdrawn choice. It cannot displace an allowed standby.
      if (matched === undefined || this.options.ownRelayAccess?.allows(matched.url) === false ||
        this.times.isCoolingDown(`relay ${matched.url}`)) {
        return null;
      }
      return matched.url;
    }
    if (routePref === 'follow' && (currentOrigin === undefined || this.options.getPreferredRelayOrigin === undefined)) {
      const effective = this.effectivePolicyForHost(host);
      // Only the host-scoped resolver can check a pick against the current relay's tier.
      if (effective.hasHostPolicy && effective.mode === 'priority') {
        return null;
      }
    }
    if (this.options.getPreferredRelayOrigin !== undefined) {
      const resolved = this.options.getPreferredRelayOrigin(relay, host.id, host.relayPreference, currentOrigin);
      if (routePref === 'official' && resolved !== null && owns.some((ep: OwnRelayEndpoint): boolean => ep.url === resolved)) {
        return null;
      }
      if (resolved !== null && this.times.isCoolingDown(`relay ${resolved}`)) {
        return null;
      }
      return resolved;
    }
    if (routePref === 'own') {
      if (own === null || this.times.isCoolingDown(`relay ${own.url}`)) {
        return null;
      }
      return own.url;
    }
    if (this.options.hasRelayPreference?.() === true && this.options.matchesRelayPreference !== undefined) {
      const matchPref = this.options.matchesRelayPreference;
      const candidates: string[] = [];
      if (this.options.resolveRelayTargets !== undefined) {
        const targets = this.options.resolveRelayTargets(relay, {
          includeOfficial: this.hasOfficialRelay(host),
          lastRelay: host.lastRelay,
          hostId: host.id,
          routePreference: host.relayPreference,
        });
        for (let i = 0; i < targets.length; i++) {
          candidates.push(targets[i].origin);
        }
      } else if (this.options.resolveRelayEndpoints !== undefined) {
        const origins = this.options.resolveRelayEndpoints(relay);
        for (let i = 0; i < origins.length; i++) {
          candidates.push(origins[i]);
        }
      } else {
        for (let i = 0; i < relay.urls.length; i++) {
          candidates.push(relay.urls[i]);
        }
      }
      for (let i = 0; i < owns.length; i++) {
        if (!candidates.includes(owns[i].url)) {
          candidates.push(owns[i].url);
        }
      }
      for (let i = 0; i < candidates.length; i++) {
        const origin = candidates[i];
        if (!this.isRelayOriginAllowed(origin, relay)) {
          continue;
        }
        if (routePref === 'official' && owns.some((ep: OwnRelayEndpoint): boolean => ep.url === origin)) {
          continue;
        }
        if (matchPref(origin, relay)) {
          return this.times.isCoolingDown(`relay ${origin}`) ? null : origin;
        }
      }
    }
    return null;
  }

  private isRelayOriginAllowed(origin: string, relay: HostRelay): boolean {
    const owns = hostOwnRelays(relay, RELAY_URL);
    for (let i = 0; i < owns.length; i++) {
      if (owns[i].url === origin) {
        return this.options.ownRelayAccess?.allows(origin) !== false;
      }
    }
    if (isOwnRelay(relay, RELAY_URL) || this.options.isRelayBarred?.(origin) === true) {
      return false;
    }
    if (relay.groups !== undefined) {
      if (relay.groups.length === 0) {
        return false;
      }
      const group = this.cloudGroupOfOrigin(origin);
      if (group === 'official' && !relay.groups.includes('official')) {
        return false;
      }
      if (group !== 'official' && !relay.groups.includes('community')) {
        return false;
      }
    }
    if (this.options.isOfficialRelayAllowed !== undefined) {
      return this.options.isOfficialRelayAllowed();
    }
    if (this.options.resolveRelayEndpoints !== undefined) {
      return this.options.resolveRelayEndpoints(relay).includes(origin);
    }
    return true;
  }

  relayRegionsChanged(): void {
    this.checkDesktopRelay();
    if (this.host?.route === 'relay') this.compareSoon(3000);
    else this.joinSoon(0);
  }

  relayDrained(origin: string): void {
    const path = `relay ${origin}`;
    this.times.failed(path);
    const keepOpening = this.connection?.pathKey === path && this.openingTrial?.signal.aborted === false;
    if (!keepOpening && this.connection?.pathKey === path) this.trial?.abort();
    for (const link of Array.from(this.candidates)) {
      if (link.pathKey === path) this.discard(link);
    }
    if (this.standby?.pathKey === path) {
      const standby = this.standby;
      this.standby = null;
      standby.disconnect();
      this.joinSoon(0);
    }
    const current = this.connection;
    if (!this.welcomed || current?.pathKey !== path) return;
    if (current.resumeCursor === undefined) {
      this.localDisconnect = current;
      current.disconnect(new Error('Relay region is draining'));
      return;
    }
    this.drainingPath = path;
    if (!keepOpening) this.compareSoon();
  }

  private belongsElsewhere(): boolean {
    const account = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
    return account !== undefined && (this.refusedAccount === account ||
      (this.host?.account !== undefined && this.host.account !== account));
  }

  retry(): void {
    if (this.welcomed) {
      this.connection?.probe();
      return;
    }
    this.stopped = false;
    this.failures = 0;
    this.cancelDial();
    this.setSignal('connecting');
    this.dial();
  }

  close(): void {
    HostLink.activeLinks.delete(this);
    this.lists.clear();
    this.desktopEpoch++;
    this.stopped = true;
    this.welcomed = false;
    this.clearReconnectTimer();
    this.cancelDial();
    this.endSession();
    this.failRequests('offline', false);
  }

  private clearReconnectTimer(): void {
    clearTimeout(this.signalTimer);
    this.signalTimer = undefined;
    this.reconnectRemaining = undefined;
    this.reconnectReason = undefined;
  }

  private resumeReconnectTimer(): void {
    const ms = this.reconnectRemaining;
    if (ms === undefined) return;
    this.reconnectRemaining = undefined;
    this.reconnectDeadline = Date.now() + ms;
    this.signalTimer = setTimeout((): void => this.setSignal('unreachable', this.reconnectReason), ms);
  }

  private dial(): void {
    const host = this.host;
    const key = this.key;
    if (host === null || key === null || this.connection !== null || this.stopped || !this.foreground) return;
    clearTimeout(this.retryTimer);
    this.retryAt = null;
    const account = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
    if (this.desktop?.route && this.desktop.account !== account) this.retireDesktop();
    if (this.belongsElsewhere()) {
      this.setSignal('unreachable', 'other_account');
      return;
    }
    this.sentAccount = account;
    const link = this.makeConnection();
    this.connection = link;
    const ownCount = host.relay !== undefined ? hostOwnRelays(host.relay, RELAY_URL).length : 0;
    const baseRelayCount = (host.relay?.urls.length ?? 0) + ownCount;
    // When async region resolution is active, reserve room for staggered regional candidates without
    // resolving targets before prepareRelayToken() has obtained a scoped relay token.
    const relayCount = host.relay !== undefined && this.options.resolveRelayTargets !== undefined
      ? Math.min(8, Math.max(baseRelayCount, 3))
      : baseRelayCount;
    const attemptTimeoutMs = 10000 + Math.max(0, relayCount - 1) * 2000;
    const arm = (): void => {
      this.attemptTimer = setTimeout((): void => link.timeoutAttempt(new Error('Connection attempt timed out')),
        attemptTimeoutMs);
    };
    arm();
    void link.connect(host, key, {
      onTokenWait: (waiting: boolean): void => {
        if (this.connection !== link || this.welcomed) return;
        clearTimeout(this.attemptTimer);
        if (waiting) {
          if (this.signal !== 'reconnecting') {
            this.setSignal('connecting');
          } else if (this.signalTimer !== undefined) {
            clearTimeout(this.signalTimer);
            this.signalTimer = undefined;
            this.reconnectRemaining = Math.max(0, this.reconnectDeadline - Date.now());
          }
        } else {
          arm();
          this.reconnectReason = undefined;
          this.resumeReconnectTimer();
        }
      },
      resume: this.resume, nextUploadStream: this.nextUploadStream, cellularOnly: this.cellularOnly,
      holdMessages: true, attemptTimeoutMs,
    }).then((next: PairedHost): void => {
      if (!link.relayCurrent) {
        link.disconnect(new Error('Relay is no longer allowed'));
        return;
      }
      if (this.connection === link) this.connected(link, next);
    }).catch((error: Error): void => link.disconnect(error));
  }

  /** Whether the app has been away for as long as a host waits to hear from it before it gives up. */
  private get isGivenUp(): boolean {
    return this.awaySince !== undefined && Date.now() - this.awaySince >= HOST_SILENCE_MS;
  }

  /**
   * Whether this device left after `time`, for another network or for the background until the host
   * gave its connections up. What last answered or was dialed before ended with that, which says
   * nothing of its path.
   */
  private left(time: number): boolean {
    return this.isGivenUp || time < this.leftAt;
  }

  /**
   * Counts a failure of the path, which is tried after the others for a while, unless this device
   * left since `alive`, when its connection last answered or its dial began.
   */
  private recordPathFailure(pathKey: string, origin: string | undefined, alive: number, unexpected: boolean = false): void {
    if (pathKey.length === 0 || this.left(alive)) {
      return;
    }
    this.times.failed(pathKey);
    const relayOrigin = origin ?? (pathKey.startsWith('relay ') ? pathKey.slice(6) : undefined);
    if (relayOrigin !== undefined && relayOrigin.length > 0 && !this.stopped) {
      this.options.onRelayFailed?.(relayOrigin, unexpected);
    }
  }

  private makePathRef(link: HostConnection): PathRef {
    const relay = link.pathKey.startsWith('relay ');
    const origin = link.origin ?? (relay ? link.pathKey.slice(6) : undefined);
    const rawPenalty = relay && !link.isOwnRelay && origin !== undefined
      ? (this.options.getRelayPenalty?.(origin) ?? 0)
      : 0;
    const penaltyMs = Number.isFinite(rawPenalty) && rawPenalty > 0 ? rawPenalty : 0;
    return { key: link.pathKey, relay, penaltyMs };
  }

  private makeConnection(): HostConnection {
    const features: string[] = [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE];
    if (this.peerSystem) features.push(P2P_FEATURE, P2P_DATA_FEATURE);
    if (this.options.rdAccess) features.push(RD_RELAY_FEATURE, 'relay-sponsors');
    const link = new HostConnection(this.dialer, this.options, {
      // Desktop calls share the wire counter. A late open still needs its viewer closed.
      expectsResponse: (id: number): boolean => this.connection === link &&
        (this.inFlight.has(id) || this.desktop?.calls.has(id) === true || this.legacyOpens.has(id)),
      onResponseFailure: (wire: number, cause: ResponseFailure): void => this.responseFailed(link, wire, cause),
      onStreamResponse: (wire: number, result: unknown, rawBytes: Uint8Array, etag?: string): void => {
        if (this.connection === link) this.receiveStreamResponse(wire, result, rawBytes, etag);
      },
      onReceive: (raw: string): void => {
        if (this.connection === link) this.receive(raw);
      },
      onUploadReady: (): void => {
        if (this.connection !== link) return;
        if (this.sending === link) this.uploadReady = true;
        else void this.flush();
      },
      onPong: (): void => this.confirmRelayStability(link),
      onAnswering: (wire: number): void => {
        const id = this.connection === link ? this.inFlight.get(wire) : undefined;
        if (id !== undefined) this.callbacks.onAnswering?.(id);
      },
      onDisconnect: (error: Error): void => {
        if (this.connection === link) this.confirmRelayStability(link, true);
        if (this.standby === link) {
          this.standby = null;
          this.joinSoon();
        }
        if (!this.moving) this.dropped(link, error);
      },
      onVerificationCode: (): void => {},
      trialAllowed: (): boolean => this.foreground && this.allowTrials && this.connection?.supportsPathTrial === true &&
        this.canUse(this.connection, true) && this.canUse(link, true),
      onRoundTrip: (ms: number): void => { this.times.sample(link.pathKey, ms); },
      onEarlyCompare: (): void => {
        if (this.connection === link && this.welcomed && !this.stopped) this.compareEarly(link);
      },
      hasLeft: (time: number): boolean => this.left(time),
      onRelayDialUnreachable: (origin: string, sendsToken: boolean): void => {
        this.times.failed(`relay ${origin}`);
        if (!this.stopped && (!sendsToken || this.options.onRelayAttempted === undefined)) {
          // Own relays still get a short cooldown. A cloud dial reported above must not count twice.
          this.options.onRelayFailed?.(origin, sendsToken);
        }
      },
      onPathFailed: (pathKey: string, origin?: string): void => {
        this.recordPathFailure(pathKey, origin, link.answeredAt);
      },
    }, this.compression, this.times, features);
    return link;
  }

  // Once handed to the transport the outcome is uncertain, even if the next welcome reports it as unread.
  private cancelNonReplayableRequests(): void {
    for (const [id, request] of this.requests) {
      if (!isNonReplayable(request.message, request.mode)) continue;
      this.cancelPending(id, request.wire === 0 || request.awaitingWrite ? 'offline' : 'Request cancelled');
    }
  }

  /** A standby, a trial and time on the previous relay cannot confirm this session. */
  private confirmRelayStability(link: HostConnection | null, ending: boolean = false): void {
    if (link === null || this.connection !== link || this.relaySince === undefined) return;
    const since = this.relaySince;
    const stable = Date.now() - since >= RELAY_STABLE_MS && !this.isGivenUp;
    if (ending || stable) this.relaySince = undefined;
    if (stable && link.origin !== undefined) this.options.onRelayStable?.(link.origin, since);
  }

  private connected(link: HostConnection, next: PairedHost): void {
      this.cancelNonReplayableRequests();
      this.confirmRelayStability(this.connection, true);
      this.relaySince = link.origin !== undefined && !link.isOwnRelay ? Date.now() : undefined;
      this.connection = link;
      if (link.pathKey !== this.drainingPath) this.drainingPath = undefined;
      clearTimeout(this.attemptTimer);
      clearTimeout(this.resumeTimer);
      this.resumeExpiresAt = 0;
      this.failures = 0;
      this.welcomed = true;
      this.host = next;
      this.lists.welcome(next.id, link.deviceId, next.account, link.helloAccount, link.welcomeFeatures, link.listEpoch);
      this.advertisesRelay = link.advertisesRelay;
      this.lastMoveAt = this.currentNow();
      clearTimeout(this.failbackTimer);
      this.failbackTimer = undefined;
      this.clearPutOff();
      this.times.sample(link.pathKey, link.roundTrip);
      this.refusedAccount = undefined;
      const read = link.resumedRequest;
      if (read === undefined) {
        this.resume = undefined;
        if (this.desktop) this.retireDesktop(true, 'cut');
        this.rdEnded = undefined;
        this.legacyOpens.clear();
        this.failRequests('host_restarted', true);
        this.nextWire = 1;
      } else {
        for (const id of this.legacyOpens) if (id > read) this.legacyOpens.delete(id);
        for (const [id, request] of this.requests.entries()) {
          if (request.sentOn === null) continue;
          const previous = request.sentOn;
          if (!request.staging && request.wire <= read) {
            if (previous !== link) previous.clearRawResponse(request.wire);
            request.sentOn = link;
            this.bindRawResponse(link, id, request);
          } else {
            previous.clearRawResponse(request.wire);
            request.unread = true;
            request.sentOn = null;
          }
        }
      }
      this.resume = link.resumeCursor;
      if (read !== undefined) this.carryDesktop(link);
      this.controlGeneration++;
      this.welcomedGeneration++;
      this.setSignal('connected');
      this.callbacks.onConnected(next, read !== undefined, link.deviceId);
      this.desktopListeners.forEach(listener => listener(false));
      link.setForeground(this.foreground);
      link.release();
      link.timePath(new PathPings(this.times, link.pathKey, (): void => link.sendPing(),
        (since: number, risen: boolean): void => this.slowPings(link, since, risen), {
          relay: link.pathKey.startsWith('relay '),
          received: (): number => link.receivedBytes,
          backlog: (): void => {
            // Without rate trials, wait for the one-minute fallback.
            if ((!link.supportsPathTrial || !this.allowTrials) && link.backlogMs < UNTRIED_MS) return;
            if (this.connection === link && this.foreground && !this.comparing) this.compares.backlog();
          },
          heldUp: (since: number): void => {
            if (this.connection === link && this.foreground && !this.comparing && this.allowTrials && link.supportsPathTrial &&
              this.preferredOriginForHost(next, link.origin) === null && this.times.question(link.pathKey)) this.compares.worse(since);
          },
        }));
      void this.flush();
      // Mirror iOS RemoteChannel: on relay, probe faster LAN/regional paths 3s later; on direct, join standby.
      if (next.route === 'relay') {
        this.compareSoon(3000);
      } else {
        this.joinSoon(0);
      }
      // Turned off while this path was being opened.
      if (this.isBarred(link)) this.relayChanged();
  }

  private compareSoon(delay: number = 0): void {
    const isDraining = this.drainingPath !== undefined && this.connection?.pathKey === this.drainingPath;
    const isEarly = this.earlyCompareLink !== null && this.earlyCompareLink === this.connection;
    if (this.stopped || (!this.foreground && !isDraining && !isEarly)) return;
    if (this.comparing || this.moving || this.sending !== null) {
      this.comparePending = true;
      return;
    }
    this.compares.soon(delay);
  }

  /** Compares the paths as a ping on `link` is late, without waiting for the check it may be. */
  private compareEarly(link: HostConnection): void {
    this.earlyCompareLink = link;
    if (this.openingTrial?.signal.aborted === false) return;
    this.trial?.abort();
    this.compareSoon(0);
  }

  /** A voluntary move would also lose the receipt of a non-replayable upload. */
  private get inUse(): boolean {
    if (this.desktop !== undefined || this.computerLive !== undefined) return true;
    for (const request of this.requests.values()) {
      if (request.upload !== undefined && isNonReplayable(request.message, request.mode)) return true;
    }
    return false;
  }

  /**
   * Has the paths compared once nothing is in use, rather than now. No path is tried meanwhile,
   * however often a comparison is asked for.
   */
  private putOffCompare(link: HostConnection): void {
    this.putOff = true;
    const pingAt = link.pendingPingAt;
    if (pingAt === 0 || pingAt === this.putOffPingAt) return;
    // As after the network changed: a connection that went is left before its ping is given up.
    this.putOffPingAt = pingAt;
    clearTimeout(this.putOffTimer);
    this.putOffTimer = setTimeout((): void => {
      if (this.connection === link && link.pendingPingAt === pingAt) this.compareEarly(link);
    }, this.options.keepaliveTimings?.relayWaitingEarlyCompareMs ?? RELAY_WAITING_EARLY_COMPARE_MS);
  }

  /** Something in use may have ended: a comparison put off begins, unless more is in use. */
  private useEnded(): void {
    if (!this.putOff || this.inUse || this.moving || !this.welcomed || this.connection === null ||
      this.connection.failure !== null) return;
    this.clearPutOff();
    this.compareSoon();
  }

  private clearPutOff(): void {
    this.putOff = false;
    clearTimeout(this.putOffTimer);
    this.putOffTimer = undefined;
    this.putOffPingAt = 0;
  }

  /** Pings from `since` on were slow on the path `link` takes: another may do better now. */
  private slowPings(link: HostConnection, since: number, risen: boolean): void {
    // A comparison under way goes by them already.
    if (this.connection !== link || this.stopped || !this.foreground || this.comparing) return;
    if (risen) this.compares.worse(since);
    else this.compares.slow(since);
  }

  private probeRoute(host: PairedHost, route: HostRoute, cut: CancelSignal, beside: boolean = false):
    Promise<HostConnection | null> {
    return this.probe(PROBE_TIMEOUT_MS, async (candidate: HostConnection): Promise<boolean> => {
      await candidate.prepare(host, this.key as X25519KeyPair, [route]);
      return true;
    }, cut, beside, route);
  }

  private probeRelay(host: PairedHost, options: PrepareRelayOptions, cut?: CancelSignal,
    beside: boolean = false): Promise<HostConnection | null> {
    return this.probe(options.timeoutMs, (candidate: HostConnection): Promise<boolean> =>
      candidate.prepareRelay(host, this.key as X25519KeyPair, options), cut, beside);
  }

  private async probe(timeoutMs: number, open: (candidate: HostConnection) => Promise<boolean>,
    cut?: CancelSignal, beside: boolean = false, route?: HostRoute): Promise<HostConnection | null> {
    if (cut?.aborted) return null;
    const candidate = this.makeConnection();
    this.candidates.add(candidate);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let detach: (() => void) | undefined;
    try {
      const stopped = new Promise<boolean>((resolve, reject): void => {
        timer = setTimeout((): void => reject(new Error('Path probe timed out')), timeoutMs);
        detach = cut?.onCancel((): void => { candidate.disconnect(); resolve(false); });
      });
      const prepared = await Promise.race([open(candidate), stopped]);
      if (prepared && !cut?.aborted && candidate.failure === null && candidate.relayCurrent) {
        if (!beside) this.times.sample(candidate.pathKey, candidate.roundTrip);
        return candidate;
      }
    } catch {
      if (route !== undefined && !beside && !cut?.aborted) this.recordPathFailure(route.key, route.origin, candidate.answeredAt);
    } finally {
      clearTimeout(timer);
      detach?.();
    }
    this.discard(candidate);
    return null;
  }

  private discard(link: HostConnection): void {
    this.candidates.delete(link);
    link.disconnect();
  }

  private canUse(link: HostConnection, trial: boolean = false): boolean {
    if (link.failure !== null) return false;
    if (!link.pathKey.startsWith('relay ')) return true;
    if (!this.isStandbyAllowed(link)) return false;
    const host = this.host;
    if (!trial || this.options.resolveRelayTargets === undefined) return true;
    if (host?.relay === undefined || link.origin === undefined) return false;
    // The resolver also applies this device's own-relay allowlist, which can change during a trial.
    const active = this.connection?.origin;
    const targets = this.options.resolveRelayTargets(host.relay, {
      includeOfficial: this.options.isOfficialRelayAllowed?.() !== false,
      excluding: link.origin === active ? undefined : active,
      lastRelay: host.lastRelay, hostId: host.id, routePreference: host.relayPreference,
    });
    return targets.some((ep: RelayEndpoint): boolean =>
      ep.origin === link.origin && (ep.own === true || !ep.sendsToken) === link.isOwnRelay);
  }

  private async measurePaths(current: HostConnection, opened: HostConnection[], beside: HostConnection | null,
    backlog: boolean, cut: CancelSignal): Promise<void> {
    const trials: TimedPath[] = [];
    let own: TimedPath | null = null;
    const connections = opened.slice();
    if (beside !== null) connections.push(beside);
    if (this.standby?.isStandby) connections.push(this.standby);
    for (const link of connections) {
      if (cut.aborted) return;
      if (!this.canUse(link, true)) continue;
      if (!link.isStandby) {
        try {
          await link.openTrial();
        } catch {
          this.discard(link);
          continue;
        }
      }
      const ref = this.makePathRef(link);
      const path: TimedPath = { key: ref.key, relay: ref.relay, penaltyMs: ref.penaltyMs, channel: link };
      if (link === beside) {
        path.burst = current.countMore();
        own = path;
      } else trials.push(path);
    }
    if (cut.aborted || !this.canUse(current, true)) return;
    if (backlog) await tryPaths(this.times, trials, cut);
    else await timePaths(this.times, this.makePathRef(current), trials, own, cut);
  }

  /**
   * Opens the other paths and moves to a better one; `again` tries only those left in doubt. While a
   * move would cut off something in use, only a failing path is left, or one for the relay somebody
   * just picked; any other comparison waits.
   */
  private async comparePaths(again: boolean): Promise<void> {
    const current = this.connection;
    const host = this.host;
    const draining = current !== null && current.pathKey === this.drainingPath;
    const isEarlyCompare = current !== null && this.earlyCompareLink === current && current.isPingPending;
    if ((!this.foreground && !draining && !isEarlyCompare) || !this.welcomed || current === null || host === null ||
      this.key === null || current.resumeCursor === undefined) return;
    if (this.moving || this.comparing || this.sending !== null) {
      this.comparePending = true;
      return;
    }
    if (this.earlyCompareLink === current) {
      this.earlyCompareLink = null;
    }
    if (!again) this.comparePending = false;
    this.comparing = true;
    const generation = this.pathGeneration;
    const trial = new CancelController();
    const cut = trial.signal;
    const superseded = (): boolean => cut.aborted || generation !== this.pathGeneration || this.connection !== current ||
      (!this.foreground && !draining && !isEarlyCompare) || this.moving || this.sending !== null;
    const directRoutes = current.routes(host, this.cellularOnly)
      .filter((route: HostRoute): boolean => route.kind === 'direct');
    const currentIsRelay = current.pathKey.startsWith('relay ');
    const currentOrigin = current.origin ?? (currentIsRelay ? current.pathKey.slice(6) : undefined);
    const officialBlocked = this.options.isOfficialRelayAllowed !== undefined &&
      !this.options.isOfficialRelayAllowed();
    const allowed = currentIsRelay
      ? (!(officialBlocked && !current.isOwnRelay) && host.relay !== undefined &&
        currentOrigin !== undefined && this.isRelayOriginAllowed(currentOrigin, host.relay))
      : directRoutes.some((route: HostRoute): boolean => route.key === current.pathKey);
    const suspect = draining || !allowed || isEarlyCompare;
    // One off a failing path takes the best there is, whatever was picked.
    let picked = false;
    if (!suspect) {
      this.trial = trial;
      const interrupted = new Promise<void>((resolve): void => { cut.onCancel(resolve); });
      await Promise.race([current.pathChecked(), interrupted]);
      if (superseded() || this.comparePending) {
        if (this.trial === trial) this.trial = null;
        if (generation === this.pathGeneration) this.comparing = false;
        if (this.sending !== null) this.comparePending = true;
        // One asked for meanwhile may be to leave a failing path, which waits for no check.
        if (this.comparePending) this.compareSoon();
        return;
      }
      picked = this.asked;
      this.asked = false;
      if (!picked && this.inUse) {
        this.trial = null;
        this.comparing = false;
        this.putOffCompare(current);
        return;
      }
    }
    this.compares.started();
    const owns = host.relay !== undefined ? hostOwnRelays(host.relay, RELAY_URL) : [];
    const own = owns.length > 0 ? owns[0] : null;
    const effective = this.effectivePolicyForHost(host);
    const currentTier = currentIsRelay && effective.mode === 'priority'
      ? this.relayTierForHost(host, currentOrigin, current.isOwnRelay)
      : null;
    const failbackCooldown = this.options.failbackCooldownMs ?? FAILBACK_COOLDOWN_MS;
    const nowMs = this.currentNow();
    const failbackReady = currentTier !== null && currentTier > 0 && nowMs - this.lastMoveAt >= failbackCooldown;
    if (!suspect && currentTier !== null && currentTier > 0 && !failbackReady) {
      this.scheduleFailbackCheck();
    }
    const preferredOrigin = suspect ? null : this.preferredOriginForHost(host, currentOrigin);
    const hasScopedPreference = preferredOrigin !== null;
    const preferred = (link: HostConnection): boolean =>
      preferredOrigin !== null && link.pathKey === `relay ${preferredOrigin}`;
    const locked = !suspect && preferred(current);
    const automatic = !suspect && !hasScopedPreference && currentTier === null;
    let backlogMs = automatic && !picked && !again ? current.backlogMs : 0;
    const mayTry = automatic && this.allowTrials && current.supportsPathTrial && !picked;
    const officialAvailable = this.hasOfficialRelay(host);
    const onUnwantedOwn = host.route === 'relay' && !suspect &&
      host.relayPreference === 'official' &&
      (current.isOwnRelay || (currentOrigin !== undefined && owns.some((ep: OwnRelayEndpoint): boolean => ep.url === currentOrigin))) &&
      officialAvailable;
    const kept = this.standby;
    if (kept !== null) {
      const keptOrigin = kept.pathKey.startsWith('relay ') ? kept.pathKey.slice(6) : undefined;
      const keptAllowed = keptOrigin !== undefined && host.relay !== undefined &&
        this.isRelayOriginAllowed(keptOrigin, host.relay);
      const shouldRotateStandby =
        (preferredOrigin !== null && keptOrigin !== preferredOrigin) ||
        (host.relayPreference === 'official' && keptOrigin !== undefined && owns.some((ep: OwnRelayEndpoint): boolean => ep.url === keptOrigin) && officialAvailable);
      if (!keptAllowed || shouldRotateStandby) {
        this.standby = null;
        kept.disconnect();
      }
    }
    const probes = directRoutes
      .filter((route: HostRoute): boolean => route.key !== current.pathKey && route.key !== this.standby?.pathKey &&
        (!again || this.times.inDoubt(route.key)))
      .map((route: HostRoute): Promise<HostConnection | null> => this.probeRoute(host, route, cut));
    if (host.relay !== undefined && !locked && (host.route === 'relay' || this.standby === null || backlogMs > 0)) {
      const excludeOrigins: Set<string> = new Set();
      if (this.standby?.pathKey.startsWith('relay ')) {
        excludeOrigins.add(this.standby.pathKey.slice(6));
      }
      if (!suspect && host.relayPreference === 'official' && officialAvailable) {
        for (let i = 0; i < owns.length; i++) {
          excludeOrigins.add(owns[i].url);
        }
      }
      let onlyOrigins: Set<string> | undefined = undefined;
      let skipRelayProbe = false;
      const priorityProbe = !suspect && !hasScopedPreference && host.route === 'relay' &&
        effective.mode === 'priority' && currentTier !== null;
      const candidateOrigins: string[] = [];
      if (priorityProbe || (backlogMs > 0 && effective.mode !== 'priority')) {
        if (this.options.resolveRelayTargets !== undefined) {
          const resolved = this.options.resolveRelayTargets(host.relay, {
            includeOfficial: officialAvailable,
            excluding: currentOrigin,
            lastRelay: host.lastRelay,
            hostId: host.id,
            routePreference: host.relayPreference,
          });
          for (let i = 0; i < resolved.length; i++) {
            candidateOrigins.push(resolved[i].origin);
          }
        } else {
          const allRoutes = current.routes(host, false);
          for (let i = 0; i < allRoutes.length; i++) {
            const o = allRoutes[i].origin;
            if (allRoutes[i].kind === 'relay' && o !== undefined && o !== currentOrigin) {
              candidateOrigins.push(o);
            }
          }
        }
      }
      if (priorityProbe && currentTier !== null) {
        // In priority mode while healthy:
        // - If on a fallback tier (currentTier > 0) and 60s anti-flap cooldown passed, probe higher-priority healthy tiers.
        // - Otherwise only probe same-tier endpoints (never downgrade to a lower priority tier while healthy).
        const allowedProbe: Set<string> = new Set();
        for (let i = 0; i < candidateOrigins.length; i++) {
          const orig = candidateOrigins[i];
          if (orig === currentOrigin || excludeOrigins.has(orig)) continue;
          const isOwnOrig = owns.some((ep: OwnRelayEndpoint): boolean => ep.url === orig);
          const tier = this.relayTierForHost(host, orig, isOwnOrig);
          if (tier === null) continue;
          if (tier < currentTier) {
            if (!failbackReady && !onUnwantedOwn) continue;
            if (this.times.isCoolingDown(`relay ${orig}`)) continue;
            if (isOwnOrig && this.options.isOwnRelayConnected?.(host.id, orig) === false) continue;
            allowedProbe.add(orig);
          } else if (tier === currentTier && !this.times.isCoolingDown(`relay ${orig}`)) {
            allowedProbe.add(orig);
          }
        }
        if (allowedProbe.size > 0) {
          onlyOrigins = allowedProbe;
        } else {
          skipRelayProbe = true;
        }
      }
      if (backlogMs > 0 && effective.mode !== 'priority') {
        // A staggered dial only authenticates its first winner. Compare each carrier separately.
        const allowed = candidateOrigins.filter((origin: string): boolean => !excludeOrigins.has(origin));
        for (const origin of carriers(this.times, allowed, current.pathKey, this.standby?.pathKey)) {
          probes.push(this.probeRelay(host, {
            excluding: currentOrigin, onlyOrigins: new Set<string>([origin]), timeoutMs: PROBE_TIMEOUT_MS,
          }, cut));
        }
      } else if (!skipRelayProbe && backlogMs === 0) {
        const preferredOnly = host.route === 'relay' && !suspect && hasScopedPreference;
        probes.push(this.probeRelay(host, {
          excluding: currentOrigin,
          excludeOrigins: excludeOrigins.size > 0 ? excludeOrigins : undefined,
          onlyOrigins,
          onlyInDoubt: again,
          timeoutMs: preferredOnly ? 8000 : PROBE_TIMEOUT_MS,
          preferredOnly,
          preferredOrigin: preferredOnly ? preferredOrigin : undefined,
          // One that would beat it goes before those that only rank higher, as few are tried. Off a
          // failing path any will do.
          beating: suspect || !currentIsRelay || backlogMs > 0 ? undefined :
            this.times.score(this.makePathRef(current)) ?? undefined,
        }, cut));
      }
    }
    let measuringCurrent = false;
    if (mayTry && backlogMs === 0 && (probes.length > 0 || this.standby?.isStandby) &&
      this.times.inQuestion(current.pathKey)) {
      const same = directRoutes.find((route: HostRoute): boolean => route.key === current.pathKey);
      if (same !== undefined) {
        probes.push(this.probeRoute(host, same, cut, true));
        measuringCurrent = true;
      } else if (currentIsRelay && currentOrigin !== undefined) {
        probes.push(this.probeRelay(host, {
          onlyOrigins: new Set<string>([currentOrigin]), timeoutMs: PROBE_TIMEOUT_MS,
        }, cut, true));
        measuringCurrent = true;
      }
    }
    if (mayTry) this.openingTrial = trial;
    const probed = await Promise.all(probes);
    if (this.openingTrial === trial) this.openingTrial = null;
    const skip = current.pathKey === this.drainingPath || this.earlyCompareLink === current;
    if (skip) backlogMs = 0;
    const beside = measuringCurrent ? probed.pop() ?? null : null;
    const opened: HostConnection[] = [];
    for (const link of probed) { if (link !== null) opened.push(link); }
    try {
      if (mayTry && !skip && !superseded() && !this.inUse) {
        await this.measurePaths(current, opened, beside, backlogMs > 0, cut);
      }
    } finally {
      if (beside !== null) this.discard(beside);
      if (this.trial === trial) this.trial = null;
      if (generation === this.pathGeneration) this.comparing = false;
    }
    if (superseded()) {
      for (const link of opened) this.discard(link);
      if (generation !== this.pathGeneration || this.connection !== current) return;
      if (this.sending !== null) this.comparePending = true;
      if (picked) this.asked = true;
      if (this.comparePending || this.asked) this.compareSoon();
      return;
    }
    for (let i = opened.length - 1; i >= 0; i--) {
      if (!this.canUse(opened[i], mayTry)) this.discard(opened.splice(i, 1)[0]);
    }
    const failing = !allowed || current.pathKey === this.drainingPath;
    const effectiveFailing = failing || ((isEarlyCompare || skip) && current.isPingPending);
    if (this.earlyCompareLink === current) this.earlyCompareLink = null;
    const paths = [current].concat(opened);
    if (this.standby?.isStandby && this.canUse(this.standby, mayTry)) paths.push(this.standby);
    const linkByKey: Map<string, HostConnection> = new Map();
    const refs: PathRef[] = [];
    for (let i = 0; i < paths.length; i++) {
      const candidate = paths[i];
      const ref = this.makePathRef(candidate);
      refs.push(ref);
      if (!linkByKey.has(ref.key)) {
        linkByKey.set(ref.key, candidate);
      }
    }
    const currentRef = refs[0];
    const rankedRefs = rankPaths(refs, this.times);
    const bestRef = backlogMs > 0
      ? shouldCarry(currentRef, refs, this.times, backlogMs)
      : rankedRefs.find((ref: PathRef): boolean => shouldMove(currentRef, ref, this.times, effectiveFailing));
    const moveTarget = bestRef ? linkByKey.get(bestRef.key) : undefined;
    let target: HostConnection | undefined = moveTarget;
    if (moveTarget !== undefined && !moveTarget.pathKey.startsWith('relay ')) {
      target = moveTarget;
    } else if (host.route === 'relay' && !effectiveFailing && hasScopedPreference) {
      target = paths.find((link: HostConnection): boolean => link !== current && preferred(link));
    } else if (!effectiveFailing && effective.mode === 'priority' && currentTier !== null) {
      // Priority mode: fail back to highest recovered tier once 60s anti-flap cooldown passes;
      // otherwise only optimize within the same tier and never downgrade to a lower tier.
      let failbackCandidate: HostConnection | undefined = undefined;
      let bestFailbackTier = currentTier;
      if (failbackReady || onUnwantedOwn) {
        for (let i = 0; i < opened.length; i++) {
          const cand = opened[i];
          if (!cand.pathKey.startsWith('relay ')) continue;
          const candOrigin = cand.origin ?? cand.pathKey.slice(6);
          const candTier = this.relayTierForHost(host, candOrigin, cand.isOwnRelay);
          if (candTier !== null && candTier < bestFailbackTier) {
            bestFailbackTier = candTier;
            failbackCandidate = cand;
          }
        }
      }
      if (failbackCandidate !== undefined) {
        target = failbackCandidate;
      } else if (moveTarget !== undefined && moveTarget.pathKey.startsWith('relay ')) {
        const moveOrigin = moveTarget.origin ?? moveTarget.pathKey.slice(6);
        const moveTier = this.relayTierForHost(host, moveOrigin, moveTarget.isOwnRelay);
        if (moveTier === null || moveTier > currentTier) {
          target = undefined;
        }
      }
    } else if (!effectiveFailing && onUnwantedOwn) {
      const allowedRef = rankedRefs.find((ref: PathRef): boolean => {
        if (ref.key === currentRef.key) return false;
        const candidate = linkByKey.get(ref.key);
        const isOwnCandidate = candidate?.isOwnRelay === true ||
          owns.some((ep: OwnRelayEndpoint): boolean => ref.key === `relay ${ep.url}`);
        return !ref.relay || !isOwnCandidate;
      });
      target = allowedRef !== undefined ? linkByKey.get(allowedRef.key) : undefined;
    }
    // The path answered after all, or its use began during the handshakes.
    const waits = target !== undefined && !effectiveFailing && !picked && this.inUse;
    if (waits) target = undefined;
    for (const link of opened) {
      if (link === target) continue;
      this.candidates.delete(link);
      link.disconnect();
      if (!again && backlogMs === 0 && this.times.doubt(this.makePathRef(link), this.makePathRef(target ?? current))) this.compares.again();
    }
    if (waits) {
      this.putOffCompare(current);
    } else if (target === undefined && (probes.length > 0 || paths.length > 1)) {
      this.times.settled(current.pathKey);
    }
    const moved = target !== undefined && await this.move(current, target, target === this.standby);
    if (moved && automatic && !skip && target) this.times.moved(current.pathKey, target.pathKey, backlogMs > 0);
    if (this.connection && this.times.awayFrom(this.connection.pathKey)) this.compareSoon(AWAY_COMPARE_MS);
    if (moved && !failing && effectiveFailing) {
      this.recordPathFailure(current.pathKey, currentOrigin, current.answeredAt);
    }
    if (!moved && failing && this.connection === current) {
      this.localDisconnect = current;
      current.disconnect(new Error(current.pathKey === this.drainingPath ? 'Relay region is draining' : 'Path is no longer allowed'));
    }
    this.joinSoon(0);
    if (this.comparePending || this.asked) this.compareSoon();
  }

  /** Requests and the old receive cursor stay frozen until a welcome decides ownership. */
  private async move(from: HostConnection, target: HostConnection, promote: boolean): Promise<boolean> {
    const resume = from.resumeCursor;
    if (this.connection !== from || this.moving || resume === undefined || !target.relayCurrent) {
      if (target === this.standby) this.standby = null;
      this.candidates.delete(target);
      target.disconnect();
      return false;
    }
    const generation = this.pathGeneration;
    this.moving = true;
    this.cancelNonReplayableRequests();
    if (!this.desktop?.route) this.retireDesktop(true, 'cut');
    this.retireComputerLive();
    from.hold();
    this.candidates.add(target);
    if (target === this.standby) this.standby = null;
    const keep = from.supportsStandby && from.pathKey.startsWith('relay ') && target.pathKey.startsWith('direct ');
    try {
      const next = promote ? await target.promote(resume, from.nextUploadStream) : await target.connectPrepared({
        resume, nextUploadStream: from.nextUploadStream, cellularOnly: this.cellularOnly,
        standby: keep ? 'keep' : undefined, holdMessages: true,
      });
      if (generation !== this.pathGeneration || this.connection !== from) return false;
      if (target.failure !== null) throw target.failure;
      if (!target.relayCurrent) throw new Error('Relay is no longer allowed');
      this.candidates.delete(target);
      this.moving = false;
      from.finishDownloads();
      if (keep && from.failure === null && from.relayCurrent && target.resumedRequest !== undefined) {
        this.standby?.disconnect();
        this.standby = from;
        from.keepAsStandby();
      }
      this.connected(target, next);
      if (this.standby !== from) from.disconnect();
      return true;
    } catch {
      this.recordPathFailure(target.pathKey, target.origin, target.answeredAt);
      this.candidates.delete(target);
      target.disconnect();
      if (generation !== this.pathGeneration || this.connection !== from) return false;
      if (from.failure === null && from.supportsStandby) {
        try {
          const reclaimed = await from.promote(resume, from.nextUploadStream);
          if (generation !== this.pathGeneration || this.connection !== from) return false;
          if (from.failure !== null) throw from.failure;
          if (!from.relayCurrent) throw new Error('Relay is no longer allowed');
          this.moving = false;
          this.connected(from, reclaimed);
        } catch {
          this.moving = false;
          this.dropped(from, from.failure ?? new Error('Path reclaim failed'));
        }
      } else {
        this.moving = false;
        from.release();
        if (from.failure !== null) this.dropped(from, from.failure);
        else {
          this.controlGeneration++;
          this.carryDesktop(from);
          this.useEnded();
          void this.flush();
          if (this.welcomed && this.foreground && !this.desktopLocked && !this.stopped) {
            this.callbacks.onComputerLiveReady?.();
          }
        }
      }
      return false;
    } finally {
      if (generation !== this.pathGeneration) target.disconnect();
      if (this.comparePending) this.compareSoon();
    }
  }

  private joinSoon(delay: number = 10000): void {
    if (this.stopped || !this.foreground || this.standby !== null || this.joinTimer !== undefined) return;
    this.joinTimer = setTimeout((): void => {
      this.joinTimer = undefined;
      void this.joinStandby();
    }, delay);
  }

  private async joinStandby(): Promise<void> {
    const current = this.connection;
    const host = this.host;
    if (!this.foreground || !this.welcomed || current === null || host === null || this.key === null ||
      host.relay === undefined || !current.pathKey.startsWith('direct ') || !current.supportsStandby ||
      current.resumeCursor === undefined || this.moving || this.comparing || this.joining || this.standby !== null) {
      return;
    }
    const generation = this.pathGeneration;
    this.joining = true;
    const rejected: Set<string> = new Set();
    const preferredOrigin = this.preferredOriginForHost(host);
    const own = ownRelayEndpoint(host.relay, RELAY_URL);
    const preferOfficial = host.relayPreference === 'official' && own !== null && this.hasOfficialRelay(host);
    let preferredTried = preferredOrigin === null;
    let attempted = false;
    try {
      while (generation === this.pathGeneration && this.connection === current &&
        this.foreground && !this.moving && this.standby === null) {
        const tryingPreferred = !preferredTried && preferredOrigin !== null && !rejected.has(preferredOrigin);
        const excludeOrigins: Set<string> = new Set(rejected);
        if (!tryingPreferred && preferOfficial && own !== null && !rejected.has(own.url)) {
          excludeOrigins.add(own.url);
        }
        const candidate = await this.probeRelay(host, {
          excludeOrigins: excludeOrigins.size > 0 ? excludeOrigins : undefined,
          timeoutMs: 10000,
          preferredOnly: tryingPreferred ? true : undefined,
          preferredOrigin: tryingPreferred && preferredOrigin !== null ? preferredOrigin : undefined,
        });
        const active = generation === this.pathGeneration && this.connection === current &&
          this.foreground && !this.moving && this.standby === null;
        if (candidate === null) {
          if (tryingPreferred && preferredOrigin !== null) {
            preferredTried = true;
            rejected.add(preferredOrigin);
            continue;
          }
          break;
        }
        if (tryingPreferred) {
          preferredTried = true;
        }
        attempted = true;
        // The official relay may have been turned off, or the account signed out, while this one joined.
        if (!active || !this.isStandbyAllowed(candidate)) {
          this.candidates.delete(candidate);
          candidate.disconnect();
          return;
        }
        try {
          await candidate.connectPrepared({
            resume: current.resumeCursor, cellularOnly: this.cellularOnly, standby: 'join',
          });
          if (candidate.isStandby && generation === this.pathGeneration && this.connection === current && !this.moving &&
            !this.isBarred(candidate) && this.isStandbyAllowed(candidate)) {
            this.standby = candidate;
            candidate.setForeground(this.foreground);
            return;
          }
        } catch {
          this.recordPathFailure(candidate.pathKey, candidate.origin, candidate.answeredAt);
        } finally {
          this.candidates.delete(candidate);
          if (this.standby !== candidate) {
            const origin = candidate.origin ?? (candidate.pathKey.startsWith('relay ') ? candidate.pathKey.slice(6) : undefined);
            if (origin !== undefined) rejected.add(origin);
            candidate.disconnect();
          }
        }
        if (rejected.size >= 8) break;
      }
    } finally {
      if (generation === this.pathGeneration) {
        this.joining = false;
        if ((attempted || host.relay !== undefined) && this.standby === null) this.joinSoon();
      }
    }
  }

  private cancelPaths(): void {
    this.trial?.abort();
    this.trial = null;
    this.openingTrial = null;
    this.pathGeneration++;
    this.drainingPath = undefined;
    this.earlyCompareLink = null;
    this.clearPutOff();
    this.compares.stop();
    clearTimeout(this.failbackTimer);
    clearTimeout(this.joinTimer);
    this.failbackTimer = undefined;
    this.joinTimer = undefined;
    this.comparePending = false;
    this.comparing = false;
    this.joining = false;
    this.moving = false;
    const standby = this.standby;
    this.standby = null;
    standby?.disconnect();
    const candidates = Array.from(this.candidates);
    this.candidates.clear();
    for (const candidate of candidates) candidate.disconnect();
  }

  private receive(raw: string): void {
    const message = JSON.parse(raw) as Record<string, unknown>;
    // HostConnection advances the outbox cursor even for unknown or stale signaling.
    if (typeof message.type === 'string' && message.type.startsWith('rd.')) {
      this.desktop?.rd?.receive(message);
      this.computerLive?.rd?.receive(message);
      return;
    }
    if (message.type === 'computer.live.status') {
      const status = parseComputerLiveStatus(message);
      const binding = this.computerLive;
      if (status !== null && binding !== undefined && status.requestId === binding.requestId) {
        if (status.viewerId !== undefined) binding.viewerId = status.viewerId;
        try { binding.onStatus(status); } catch { this.retireComputerLive(); }
      }
      return;
    }
    if (typeof message.type === 'string' && message.type.startsWith('p2p.')) {
      this.peer?.receive(message);
      return;
    }
    if (message.type === 'event') {
      const event = message.event as DesktopEvent | undefined;
      if (typeof event?.type === 'string' && event.type.startsWith('remoteDesktop.')) {
        if (this.desktop?.legacy) {
          try { this.desktop.onEvent(event); } catch { this.retireDesktop(); }
        }
        return;
      }
    }
    if ((message.type === 'response' || message.type === 'error') && typeof message.id === 'number') {
      const wireId = message.id;
      const binding = this.desktop;
      const desktopCall = binding?.calls.get(wireId);
      if (this.legacyOpens.delete(wireId)) {
        // A resumed session keeps the host's desktop port. Never replay open or revive its binding.
        const viewerId = (message.result as DesktopEvent | undefined)?.viewerId;
        if (message.type === 'response' && typeof viewerId === 'string' && viewerId) {
          if (binding && desktopCall) binding.legacyViewer = viewerId;
          else if (this.connection) this.closeLegacyViewer(this.connection, viewerId);
        }
        if (!desktopCall) return;
      }
      if (desktopCall) {
        this.desktop?.calls.delete(wireId);
        clearTimeout(desktopCall.timer);
        if (message.type === 'response') desktopCall.resolve(message.result as DesktopEvent);
        else {
          const error = message.error as DesktopEvent | undefined;
          const detail = typeof error?.message === 'string' ? error.message : 'Desktop request failed';
          desktopCall.reject(error?.code === 'forbidden' ?
            new LaneRequestError({ code: 'forbidden', message: detail }) : new Error(detail));
        }
        return;
      }
      const id = this.inFlight.get(wireId);
      if (id === undefined) return;
      const request = this.requests.get(id);
      this.inFlight.delete(wireId);
      this.requests.delete(id);
      if (request === undefined) {
        this.connection?.setWaiting(this.requests.size > 0);
        return;
      }
      const list = request.list;
      if (message.type === 'response' && message.notModified === true) {
        if (request.onRawResponse !== undefined) {
          const restored = list !== undefined ? this.lists.restoreBytes(list, message.etag) : undefined;
          if (restored === undefined) {
            if (list !== undefined && !request.unconditional && this.lists.current(list) &&
              this.connection !== null && this.welcomed && !this.moving) {
              this.retryUnconditional(id, request);
              return;
            }
            request.reject(new HostResponseError('invalid_message'));
            this.connection?.setWaiting(this.requests.size > 0);
            return;
          }
          const onRaw = request.onRawResponse;
          this.connection?.setWaiting(this.requests.size > 0);
          try {
            onRaw(restored);
          } catch (error) {
            request.reject(error instanceof Error ? error : new HostResponseError('invalid_message'));
            return;
          }
          request.resolve();
          return;
        }
        const restored = list !== undefined ? this.lists.restore(list, message.etag) : undefined;
        if (restored === undefined) {
          if (list !== undefined && !request.unconditional && this.lists.current(list) &&
            this.connection !== null && this.welcomed && !this.moving) {
            this.retryUnconditional(id, request);
            return;
          }
          request.reject(new HostResponseError('invalid_message'));
          this.connection?.setWaiting(this.requests.size > 0);
          return;
        }
        this.callbacks.onReceive(JSON.stringify({ type: 'response', id, result: restored }));
        request.resolve();
        this.connection?.setWaiting(this.requests.size > 0);
        return;
      }
      if (message.type === 'response' && list !== undefined && message.result !== undefined) {
        this.lists.saveJson(list, message.etag, message.result);
      }
      if ('etag' in message) delete message.etag;
      message.id = id;
      this.callbacks.onReceive(JSON.stringify(message));
      request.resolve();
      this.connection?.setWaiting(this.requests.size > 0);
    } else {
      this.remember(message);
      this.callbacks.onReceive(raw);
    }
  }

  private retryUnconditional(id: number, request: LinkRequest): void {
    request.unconditional = true;
    request.list = undefined;
    request.sentOn = null;
    request.unread = false;
    this.requests.set(id, request);
    if (this.sending === this.connection) {
      this.flushAgain = true;
    } else {
      void this.flush();
    }
  }

  private receiveStreamResponse(wireId: number, result: unknown, rawBytes: Uint8Array, etag?: string): void {
    if (this.legacyOpens.has(wireId) || this.desktop?.calls.has(wireId)) {
      this.receive(JSON.stringify({ type: 'response', id: wireId, result }));
      return;
    }
    const id = this.inFlight.get(wireId);
    if (id === undefined) return;
    const request = this.requests.get(id);
    this.inFlight.delete(wireId);
    this.requests.delete(id);
    if (request === undefined) {
      this.connection?.setWaiting(this.requests.size > 0);
      return;
    }
    if (request.list !== undefined && result !== undefined) {
      this.lists.save(request.list, etag, rawBytes);
    }
    this.callbacks.onReceive(JSON.stringify({ type: 'response', id, result }));
    request.resolve();
    this.connection?.setWaiting(this.requests.size > 0);
  }

  private remember(message: Record<string, unknown>): void {
    const host = this.host;
    if (host === null || this.connection === null) return;
    let compareDelay: number | null = 0;
    if (message.type === 'addresses') {
      host.addresses = parseHostAddresses(message.addresses);
      const address = this.connection.address;
      if (address !== undefined && !host.addresses.some((item): boolean =>
        item.host === address.host && item.port === address.port)) host.addresses.push(address);
      compareDelay = host.route === 'relay' ? 3000 : null;
    } else if (message.type === 'relay') {
      const relay = parseHostRelay(message.relay);
      if (message.relay !== null && relay === null) return;
      host.relay = relay ?? undefined;
      this.advertisesRelay = relay !== null;
      // Preserve the active relay origin and ownership while this connection remains live.
      const liveOrigin = this.connection.origin;
      host.lastRelay = liveOrigin;
      host.lastRelayOwn = liveOrigin !== undefined ? this.connection.isOwnRelay : undefined;
      compareDelay = 0;
    } else if (message.type === 'relay.own' && host.relay !== undefined) {
      const update = parseRelayOwnMessage(message, RELAY_URL);
      if (update === null) return;
      if (update.owns !== undefined) {
        const nextOwns: OwnRelayEndpoint[] = [];
        for (let i = 0; i < update.owns.length; i++) {
          const item = update.owns[i];
          const ep: OwnRelayEndpoint = { url: item.url };
          if (item.id !== undefined) ep.id = item.id;
          if (item.name !== undefined) ep.name = item.name;
          if (item.pin !== null) ep.pin = item.pin;
          nextOwns.push(ep);
        }
        host.relay.owns = nextOwns.length > 0 ? nextOwns : undefined;
        host.relay.own = nextOwns.length > 0 ? nextOwns[0] : undefined;
      } else {
        host.relay.own = update.own === null
          ? undefined
          : (update.own.pin !== null ? { url: update.own.url, pin: update.own.pin } : { url: update.own.url });
        if (update.own === null) {
          host.relay.owns = undefined;
        }
      }
      if (update.groups !== undefined) {
        host.relay.groups = update.groups.slice();
      }
      if (update.policy !== undefined) {
        host.relay.policy = { mode: update.policy.mode, order: update.policy.order.slice() };
      }
      if (this.connection.origin !== undefined) {
        host.lastRelay = this.connection.origin;
        host.lastRelayOwn = this.connection.isOwnRelay;
      }
      // AppStore adopts hostOwn RTTs and notifies relayRegionsChanged() once timed; also schedule 3s compare on relay.
      compareDelay = host.route === 'relay' ? 3000 : null;
    } else if (message.type === 'host.renamed') {
      const nextName = message.name;
      if (typeof nextName !== 'string' || nextName.length === 0 || nextName.length > 256) return;
      host.name = nextName;
      compareDelay = null;
    } else {
      return;
    }
    if (message.type === 'relay' || message.type === 'relay.own') this.checkDesktopRelay();
    // LiveHost's normal connected callback persists the new metadata without resetting sessions.
    this.callbacks.onConnected(host, true, this.connection.deviceId);
    if (compareDelay !== null) {
      this.compareSoon(compareDelay);
    }
  }

  private responseFailed(link: HostConnection, wire: number, cause: ResponseFailure): void {
    if (link === this.connection) {
      this.legacyOpens.delete(wire);
      const call = this.desktop?.calls.get(wire);
      if (call) {
        this.desktop?.calls.delete(wire);
        clearTimeout(call.timer);
        call.reject(new HostResponseError(cause));
        return;
      }
    }
    const id = this.inFlight.get(wire);
    if (id === undefined) return;
    const request = this.requests.get(id);
    if (request?.sentOn !== link || request.wire !== wire) return;
    this.inFlight.delete(wire);
    // The resume cursor already covers the stream header. Only a new read can replace it.
    if (cause === 'transport' && request.message.method === 'sessions.snapshot' && !this.stopped) {
      request.sentOn = null;
      return;
    }
    this.requests.delete(id);
    request.reject(new HostResponseError(cause));
    link.setWaiting(this.requests.size > 0);
  }

  private bindRawResponse(link: HostConnection, id: number, request: LinkRequest): void {
    if (request.message.method === 'file.archive' && request.writeArchive) {
      link.expectArchive(request.wire, request.writeArchive);
    }
    const onRaw = request.onRawResponse;
    if (onRaw === undefined) return;
    const wireId = request.wire;
    link.expectRawResponse(wireId, (bytes: Uint8Array, etag?: string): void => {
      if (this.connection !== link || this.inFlight.get(wireId) !== id) return;
      const current = this.requests.get(id);
      this.inFlight.delete(wireId);
      this.requests.delete(id);
      if (current !== request) {
        this.connection?.setWaiting(this.requests.size > 0);
        return;
      }
      const list = request.list;
      if (list !== undefined) {
        const parsed = parseListRawBytes(bytes);
        if (!parsed.ok) {
          request.reject(new HostResponseError('invalid_message'));
          this.connection?.setWaiting(this.requests.size > 0);
          return;
        }
        const cached = bytes.slice();
        try {
          onRaw(bytes);
        } catch (error) {
          request.reject(error instanceof Error ? error : new HostResponseError('invalid_message'));
          this.connection?.setWaiting(this.requests.size > 0);
          return;
        }
        this.lists.save(list, etag, cached);
        request.resolve();
        this.connection?.setWaiting(this.requests.size > 0);
        return;
      }
      request.resolve();
      this.connection?.setWaiting(this.requests.size > 0);
      onRaw(bytes);
    });
  }

  private maySend(request: LinkRequest, writing?: boolean, unread: boolean = request.unread === true): boolean {
    if (request.canSend === undefined) return true;
    try {
      return request.canSend(unread, writing);
    } catch {
      return false;
    }
  }

  private async flush(): Promise<void> {
    const link = this.connection;
    if (!this.welcomed || link === null || this.sending === link || this.moving) return;
    this.sending = link;
    this.uploadReady = false;
    try {
      link.setWaiting(this.requests.size > 0);
      for (const [id, request] of this.requests.entries()) {
        if (this.connection !== link || this.moving) break;
        if (request.sentOn === link || (request.upload !== undefined && !link.canStartUpload())) continue;
        // An upload ahead of this request can outlive the failure the user acted on.
        const guarded = request.mode !== undefined && request.canSend !== undefined &&
          (request.upload === undefined || request.uploadGate === undefined);
        if (!this.maySend(request, guarded ? false : undefined)) {
          this.cancelPending(id, request.wire === 0 || request.unread ? 'offline' : 'Request cancelled');
          continue;
        }
        this.inFlight.delete(request.wire);
        // The final frame gate must check the same resume as the queue gate.
        const unread = request.unread === true;
        request.unread = false;
        const paced = request.upload !== undefined && link.pacedUploads;
        request.staging = paced;
        request.wire = this.nextWire++;
        request.sentOn = link;
        this.inFlight.set(request.wire, id);
        const list = request.unconditional || request.upload !== undefined
          ? undefined
          : this.lists.begin(request.message.method, request.message.params);
        request.list = list;
        this.bindRawResponse(link, id, request);
        const message: Record<string, unknown> = { ...request.message, id: request.wire };
        if (list !== undefined) {
          message.ifNoneMatch = list.tag;
        } else if ('ifNoneMatch' in message) {
          delete message.ifNoneMatch;
        }
        // A ping can still be writing. Keep the original request and its confirmation through the first frame.
        const canSend = guarded ? (writing: boolean): boolean => {
          // Once the request starts, finish its remaining frames even if the app locks.
          if (!request.awaitingWrite) return true;
          if (this.connection !== link || this.requests.get(id) !== request) return false;
          if (!this.maySend(request, writing, unread)) {
            this.cancelPending(id, 'offline');
            return false;
          }
          if (writing) request.awaitingWrite = false;
          return true;
        } : undefined;
        if (guarded) request.awaitingWrite = true;
        // The resume cursor covers request IDs, not streams. A short request can pass
        // a staged upload, so give the latter a newer ID when it actually goes out.
        let wire = request.wire;
        const submitId = paced ? (): number => {
          if (this.connection !== link || request.wire !== wire || this.requests.get(id) !== request) {
            throw new HostUploadError('Upload cancelled');
          }
          request.staging = false;
          if (wire !== this.nextWire - 1) {
            this.inFlight.delete(wire);
            link.clearRawResponse(wire);
            wire = this.nextWire++;
            request.wire = wire;
            this.inFlight.set(wire, id);
            this.bindRawResponse(link, id, request);
          }
          return wire;
        } : undefined;
        const sent = link.send(JSON.stringify(message), request.upload, canSend, request.uploadGate, submitId)
          .catch((error: Error): void => {
            if (this.connection !== link || request.wire !== wire || this.requests.get(id) !== request) return;
            if (!(error instanceof ChannelMessageTooLarge) && !(error instanceof HostUploadError)) {
              link.disconnect(error);
              return;
            }
            link.clearRawResponse(wire);
            this.requests.delete(id);
            this.inFlight.delete(wire);
            request.reject(error);
            link.setWaiting(this.requests.size > 0);
          });
        if (!paced) await sent;
      }
    } catch (error) {
      link.disconnect(error as Error);
    } finally {
      if (this.sending === link) {
        this.sending = null;
        if (this.uploadReady || this.flushAgain) {
          this.flushAgain = false;
          void this.flush();
        }
      }
      if (this.comparePending) this.compareSoon();
    }
  }

  private dropped(link: HostConnection, error: Error): void {
    if (this.connection !== link) return;
    this.trial?.abort();
    this.cancelNonReplayableRequests();
    const reason = error instanceof HostClosedError ? error.reason : undefined;
    const desktopEnd = reason === undefined || reason === 'offline' || reason === 'stopping' ? 'cut' : 'over';
    if (!this.desktop?.route) this.retireDesktop(true, desktopEnd);
    this.retireComputerLive();
    const wasLocalDisconnect = this.localDisconnect === link;
    if (wasLocalDisconnect) {
      this.localDisconnect = null;
    }
    if (!wasLocalDisconnect && !this.stopped && !(error instanceof HostClosedError) && link.pathKey.length > 0) {
      const unexpected = this.welcomed && !link.isOwnRelay && link.pathKey !== this.drainingPath;
      this.recordPathFailure(link.pathKey, link.origin, link.answeredAt, unexpected);
    }
    const standby = this.standby;
    if (this.welcomed && standby?.isStandby && standby.relayCurrent && link.resumeCursor !== undefined &&
      !(error instanceof HostClosedError)) {
      this.standby = null;
      void this.move(link, standby, true);
      return;
    }
    this.cancelPaths();
    const wasOnline = this.welcomed;
    this.releaseDial();
    this.welcomed = false;
    this.controlGeneration++;
    if (!wasOnline && this.resumeExpiresAt > 0 && Date.now() >= this.resumeExpiresAt) this.endSession(desktopEnd);
    if (reason !== undefined && reason !== 'offline') {
      if (reason === 'other_account' || reason === 'removed' || !reconnectsAfter(reason)) {
        this.lists.clear();
      }
      this.endSession(desktopEnd);
      if (reason === 'other_account' && this.sentAccount !== undefined) {
        this.refusedAccount = this.sentAccount;
        this.setSignal('unreachable', reason);
        this.failRequests('offline', false);
        return;
      }
      if (!reconnectsAfter(reason)) {
        this.stopped = true;
        this.setSignal('unreachable', reason);
        this.failRequests('offline', false);
        return;
      }
    } else if (wasOnline) {
      this.resume = link.resumeCursor;
      this.nextUploadStream = link.nextUploadStream;
      if (this.resume === undefined) this.endSession('cut');
      else {
        const retention = this.foreground ? 60000 : 300000;
        this.resumeExpiresAt = Date.now() + retention;
        this.resumeTimer = setTimeout((): void => {
          if (!this.welcomed) {
            this.retireDesktop(true, 'cut');
            if (this.connection === null) this.endSession();
          }
        }, retention);
      }
    }
    if (wasOnline) {
      this.setSignal('reconnecting', reason);
      this.dial();
    } else {
      const lookup = error instanceof AccountUnreachableError ? 'account_unreachable' : undefined;
      if (reason === 'offline') {
        this.setSignal('offline');
      } else if (this.signal !== 'reconnecting') {
        this.setSignal('unreachable', reason ?? lookup);
      } else {
        this.reconnectReason = lookup;
      }
      this.callbacks.onRoundMissed?.();
      const delay = Math.min(30000, 1000 * 2 ** Math.min(this.failures++, 5));
      if (this.foreground) {
        this.retryTimer = setTimeout((): void => this.dial(), delay);
        this.retryAt = Date.now() + delay;
      }
    }
  }

  private setSignal(signal: HostSignal, reason?: string): void {
    if (this.signal === signal && this.signalReason === reason) return;
    this.signalReason = reason;
    if (this.signal !== signal) {
      if (this.signal === 'reconnecting') this.clearReconnectTimer();
      this.signal = signal;
      if (signal === 'reconnecting') {
        this.reconnectRemaining = 5000;
        this.resumeReconnectTimer();
      }
    }
    this.callbacks.onState(signal, reason);
    if (signal === 'unreachable' || signal === 'offline') {
      for (const [id, request] of this.requests.entries()) {
        if (request.sentOn !== null) continue;
        this.requests.delete(id);
        request.reject(new Error('offline'));
      }
    }
  }

  private releaseDial(): void {
    this.confirmRelayStability(this.connection, true);
    this.connection = null;
    clearTimeout(this.attemptTimer);
    // A detached dial can no longer end its token wait through onTokenWait.
    this.resumeReconnectTimer();
  }

  private cancelDial(): void {
    this.cancelNonReplayableRequests();
    this.cancelPaths();
    clearTimeout(this.retryTimer);
    this.retryAt = null;
    const link = this.connection;
    this.releaseDial();
    if (this.stopped || !this.desktop?.route) this.retireDesktop();
    this.retireComputerLive();
    link?.disconnect();
  }

  private endSession(desktopEnd: DesktopEnd = 'over'): void {
    this.retireDesktop(true, desktopEnd);
    this.rdEnded = undefined;
    this.controlGeneration++;
    this.legacyOpens.clear();
    clearTimeout(this.resumeTimer);
    this.resumeExpiresAt = 0;
    this.resume = undefined;
    this.nextUploadStream = 1;
    this.failRequests('host_restarted', true);
  }

  private failRequests(reason: string, sentOnly: boolean): void {
    for (const [id, request] of this.requests.entries()) {
      if (sentOnly && request.sentOn === null) continue;
      this.requests.delete(id);
      this.inFlight.delete(request.wire);
      request.sentOn?.clearRawResponse(request.wire);
      request.reject(new Error(reason));
    }
  }
}
