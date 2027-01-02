import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import { NoiseHandshake } from '../crypto/Noise';
import type { RdRelayAccess } from '../remote-desktop/RdRelay';
import type { X25519KeyPair } from '../crypto/Primitives';
import { EncryptedChannel } from './Channel';
import { ConnectionPings, HostUploadError, HostUploads } from './HostUploads';
import type { UploadGate, UploadRequest } from './HostUploads';
import { findStreamPlaceholders, HostDownloads } from './HostDownloads';
import type { ArchiveWriter, RawResponseHandler, ResponseFailure, StreamResponseHandler } from './HostDownloads';
import { isValidListEpoch } from './ListAnswers';
import type { DaemonClientInfo, RdCredential } from './AccountClient';
import type { ChannelCompression, ChannelMessage, ChannelSendCheck } from './Channel';
import { linkPairingCode } from './Pairing';
import type { PairingPayload } from './Pairing';
import {
  ACCOUNT_ATTACH_FEATURE, buildHarmonyHello, BYTES_FEATURE, LIST_ETAG_FEATURE, LOAD_FEATURE, MAX_UPLOAD_BYTES,
  MIN_PROTOCOL_VERSION, PROTOCOL_VERSION, PUSH_FEATURE, QUEUE_REORDER_FEATURE, RESUME_VERSION,
  SESSION_LIST_DELTA_FEATURE, STANDBY_FEATURE,
} from './ProtocolTypes';
import type {
  AckMessage, DeviceDescriptor, DirectAddress, HostRelay, HostRelayRoutePreference, OwnRelayEndpoint, PaceMessage,
  RelayGroup, RelayRoutingMode, ResumeRequest,
} from './ProtocolTypes';
import { normalizeHostRelayRoute, parseHostRelayRoutePreference } from './ProtocolTypes';
import { PaddedPings, PATH_TRIAL_FEATURE } from './PathTrial';
import { failurePenalty, LOAD_BYTES, PathPings, PathTimes } from './PathTimes';
import type { PathRef } from './PathTimes';
import {
  hostOwnRelays, isOwnRelay, parseHostRelay, PRIORITY_TIER_STAGGER_MS, RELAY_STAGGER_MS, RELAY_URL,
  relayOriginsForHost, relayTokenNode, trustedRelay,
} from './Relay';
import { dialRelays, HostClosedError, RelayDialCancelledError, RelayDialCredentials, waitForRelayToken } from './RelayDial';
import type { RelayAttempt, RelayCredentialCheck, RelayDialResult, RelayEndpoint } from './RelayDial';
import type { EffectiveRelayPolicy } from './RelayRegions';
import { isCloudRelayGroupAllowed, ownRelayEndpoint, relaySlotTierIndex, resolveEffectiveRelayPolicy } from './RelayRegions';
import { CancelController } from '../transport/Transport';
import type { CancelSignal, FrameTransport, SponsorTarget, TransportDialer } from '../transport/Transport';
import { dialOwnRelay } from '../transport/OwnRelayAccess';
import type { OwnRelayAccess } from '../transport/OwnRelayAccess';

export type { ArchiveWriter } from './HostDownloads';

export { HostClosedError } from './RelayDial';

/** Local lookup failure, not a refusal by the computer or a relay. */
export class AccountUnreachableError extends Error {}

/** Idle keepalive quiet interval before sending a ping (10s). */
export const IDLE_KEEPALIVE_QUIET_MS = 10000;
/** Idle keepalive answer timeout after a ping before disconnecting (5s). */
export const IDLE_KEEPALIVE_ANSWER_MS = 5000;
/** Direct path waiting-for-request-answer quiet interval before ping (2s). */
export const DIRECT_WAITING_QUIET_MS = 2000;
/** Direct path waiting-for-request-answer answer timeout after ping (3s; 5s total). */
export const DIRECT_WAITING_ANSWER_MS = 3000;
/** Relay waiting-for-request-answer quiet interval before ping (3s). */
export const RELAY_WAITING_QUIET_MS = 3000;
/** Relay waiting-for-request-answer delay after ping before non-destructive early compare (+2s; 5s total). */
export const RELAY_WAITING_EARLY_COMPARE_MS = 2000;
/** Relay waiting-for-request-answer answer timeout after ping before hard disconnect (+12s; 15s total). */
export const RELAY_WAITING_ANSWER_MS = 12000;
/** How long a host hears nothing from a device before it gives the connection up (15s, then 5s for an answer). */
export const HOST_SILENCE_MS = 20000;

export interface HostKeepaliveTimings {
  quietMs: number;
  answerMs: number;
  waitingQuietMs: number;
  waitingAnswerMs: number;
  relayWaitingQuietMs: number;
  relayWaitingEarlyCompareMs: number;
  relayWaitingAnswerMs: number;
}

export interface HostKeepaliveOverrides {
  quietMs?: number;
  answerMs?: number;
  waitingQuietMs?: number;
  waitingAnswerMs?: number;
  relayWaitingQuietMs?: number;
  relayWaitingEarlyCompareMs?: number;
  relayWaitingAnswerMs?: number;
}

export const DEFAULT_HOST_KEEPALIVE_TIMINGS: HostKeepaliveTimings = {
  quietMs: IDLE_KEEPALIVE_QUIET_MS,
  answerMs: IDLE_KEEPALIVE_ANSWER_MS,
  waitingQuietMs: DIRECT_WAITING_QUIET_MS,
  waitingAnswerMs: DIRECT_WAITING_ANSWER_MS,
  relayWaitingQuietMs: RELAY_WAITING_QUIET_MS,
  relayWaitingEarlyCompareMs: RELAY_WAITING_EARLY_COMPARE_MS,
  relayWaitingAnswerMs: RELAY_WAITING_ANSWER_MS,
};

export interface ResolveRelayOptions {
  includeOfficial: boolean;
  excluding?: string;
  lastRelay?: string;
  hostId?: string;
  routePreference?: HostRelayRoutePreference;
}

/** A sponsor node this device may dial now. */
export interface SponsorNode extends SponsorTarget, RdCredential {
  /** This node's grant is still good after the main credential ran out. */
  independent?: boolean;
  sessionGeneration?: number;
  refused?: () => boolean;
}

// The owner can finish while the account is still silent. A failure on either side
// leaves the other in the race, and two simultaneous joins must not leak a socket.
function firstRelayJoined(own: Promise<RelayDialResult>, official: Promise<RelayDialResult>): Promise<RelayDialResult> {
  return new Promise<RelayDialResult>((resolve, reject): void => {
    let joined = false;
    const accept = (result: RelayDialResult): void => {
      if (result.kind !== 'joined') return;
      if (joined) result.transport.close();
      else resolve(result);
      joined = true;
    };
    void own.then(accept, reject);
    void official.then(accept, reject);
    void Promise.all([own, official]).then(results => {
      resolve(results[1].kind === 'unreachable' ? results[0] : results[1]);
    }, reject);
  });
}

export interface PrepareRelayOptions {
  excluding?: string;
  excludeOrigins?: Set<string>;
  timeoutMs: number;
  /** Only dial targets matching the active manual preference (prevents faster unrequested relays
   * from staggering in at 2s and cancelling an explicit switch to a slower node). */
  preferredOnly?: boolean;
  /** Host-scoped preferred origin to target when `preferredOnly` is set. */
  preferredOrigin?: string;
  /** Optional explicit allowlist of origins to probe (e.g. higher-priority tiers during failback). */
  onlyOrigins?: Set<string>;
  /** Only relays that the last comparison left in doubt. */
  onlyInDoubt?: boolean;
  /** What the session's path scores: a relay that would beat it goes before those that only rank higher. */
  beating?: number;
}

export interface PairedHost {
  id: string;
  hostKey: string;
  name: string;
  platform: string;
  version: string;
  route: 'direct' | 'relay';
  addresses: DirectAddress[];
  relay?: HostRelay;
  /** The account id the host's welcome named, when it is signed in to one. */
  account?: string;
  /** The relay origin the last connection went through, when it did. */
  lastRelay?: string;
  /** Whether the relay origin of the last connection was owner-hosted (`sendsToken === false`). */
  lastRelayOwn?: boolean;
  /** Per-host relay route preference (`auto` | `own` | `official`), defaulting to `auto`. */
  relayPreference?: HostRelayRoutePreference;
  /** The name this device alone uses for the computer, given while the computer could not be reached. */
  localName?: string;
}

/** The name this device shows for a computer. */
export function shownHostName(host: PairedHost): string {
  return host.localName ?? host.name;
}

/** Pairing again with a computer keeps what was set for it on this device. */
export function keepDeviceLocalState(host: PairedHost, previous: PairedHost | undefined): void {
  if (previous === undefined || previous.hostKey !== host.hostKey) return;
  if (host.localName === undefined && previous.localName !== undefined) host.localName = previous.localName;
  if (host.relayPreference === undefined && previous.relayPreference !== undefined) {
    host.relayPreference = previous.relayPreference;
  }
  if (host.relay === undefined && previous.relay !== undefined) host.relay = previous.relay;
}

export interface LiveHostOptions {
  rdAccess?: RdRelayAccess;
  ownRelayAccess?: OwnRelayAccess;
  appVersion: string;
  osVersion: string;
  device: DeviceDescriptor;
  account?: string;
  /** A relay token for the account's relays; `refused` forces a fresh one after a 4403. */
  getRelayToken?: (refused?: string) => Promise<string | null>;
  /** Legacy account credentials are accepted only by the fixed main relay. */
  getMainRelayToken?: (refused?: string) => Promise<string | null>;
  /** Reads the current account for each hello, including after sign-out. */
  getAccount?: () => string | undefined;
  /** The relay endpoints to dial for a host in the order to try them, replacing the
   * welcome's url order; absent keeps the previous behavior. */
  resolveRelayEndpoints?: (relay: HostRelay) => string[];
  /** Whether a manual relay preference is active, and which endpoint matches it. */
  hasRelayPreference?: () => boolean;
  matchesRelayPreference?: (origin: string, relay: HostRelay) => boolean;
  /** Host-scoped preferred relay origin, or null when global preference does not apply to this host. */
  getPreferredRelayOrigin?: (relay: HostRelay, hostId: string, routePreference?: HostRelayRoutePreference,
    currentOrigin?: string) => string | null;
  /** Official pins from a verified region list, never from host metadata or pairing codes. */
  getRelayPin?: (origin: string) => string | null;
  /** The sponsor node at an origin with the token made for it alone, or null when it may not be dialed. */
  getSponsorNode?: (origin: string) => SponsorNode | null;
  /** Whether the user has turned off the sponsor nodes, of which `origin` is one. */
  isRelayBarred?: (origin: string) => boolean;
  /** Unified relay token lookup (iOS RelayRegionService.token): checks features and obtains
   * a scoped relay token before resolving endpoints. */
  prepareRelayToken?: (refused?: string, onIndependent?: () => void) => Promise<string | null>;
  relayCredentialCheck: (token: string) => RelayCredentialCheck;
  /** Resolves ranked RelayEndpoints (origin, pin, sendsToken) after token preparation. */
  resolveRelayTargets?: (relay: HostRelay, options: ResolveRelayOptions) => RelayEndpoint[];
  /** Whether official Kettu relays may be dialed (signed in and relay enabled). */
  isOfficialRelayAllowed?: () => boolean;
  /** Reports each official relay dial attempt outcome (iOS RelayRegionService.dialed). */
  onRelayAttempted?: (origin: string, attempt: RelayAttempt, sent?: SponsorNode) => void;
  /** Reports a relay drop, keepalive timeout, welcome/handshake timeout, or failed move/probe. */
  onRelayFailed?: (origin: string, unexpected: boolean) => void;
  /** A live relay session has been stable since this Unix millisecond timestamp. */
  onRelayStable?: (origin: string, since: number) => void;
  /** Server-reported load penalty in milliseconds for an official relay origin (0 for own/unknown). */
  getRelayPenalty?: (origin: string) => number;
  /** Resolves the cloud relay tier (`'official' | 'community' | 'main'`) for a cloud relay origin. */
  getRelayGroup?: (origin: string) => RelayGroup | 'main';
  /** Resolves effective routing policy (`mode`, `order`) for a host, overriding default resolution when supplied. */
  resolveEffectivePolicy?: (relay: HostRelay, hostId: string, routePreference?: HostRelayRoutePreference) => EffectiveRelayPolicy;
  /** Optional live own-relay connection flag from `relay.own` (`false` skips dead own relays during failback probes). */
  isOwnRelayConnected?: (hostId: string, origin: string) => boolean | null;
  /** Anti-flap cooldown in milliseconds before failing back to a higher-priority relay tier (default 60s). */
  failbackCooldownMs?: number;
  /** Optional clock override (primarily for deterministic failback timing tests). */
  now?: () => number;
  /** Monotonic milliseconds for upload pacing, independent of the wall clock. */
  uploadNow?: () => number;
  /** Optional keepalive timing overrides; omitted fields default to DEFAULT_HOST_KEEPALIVE_TIMINGS. */
  keepaliveTimings?: HostKeepaliveOverrides;
  /** A relay region reports it drains: the session should move off it. `official` is false for own relays. */
  onRelayDrain?: (origin: string, official?: boolean, probe?: boolean) => void;
  /** Extra channel features this client implements, appended to the hello's feature list
   * (e.g. `relay-regions`). Declare only features whose messages are both parsed and used. */
  features?: string[];
}

export interface LiveHostCallbacks {
  onReceive: (rawJson: string) => void;
  onStreamResponse?: StreamResponseHandler;
  expectsResponse?: (id: number) => boolean;
  onResponseFailure?: (id: number, cause: ResponseFailure) => void;
  onAnswering?: (requestId: number) => void;
  onDisconnect: (error: Error) => void;
  onVerificationCode: (code: string) => void;
  /** Reports a round trip measured while no PathPings times the path, as on a standby. */
  onRoundTrip?: (ms: number) => void;
  onUploadReady?: () => void;
  onPong?: () => void;
  trialAllowed?: () => boolean;
  /** Called once per waiting-request relay ping after relayWaitingEarlyCompareMs without dropping the socket. */
  onEarlyCompare?: () => void;
  /** Whether this device left after `time`. How a dial begun before that ends says nothing of its relay. */
  hasLeft?: (time: number) => boolean;
  /** Reports an unreachable relay dial attempt during staggered dialing. */
  onRelayDialUnreachable?: (origin: string, sendsToken: boolean) => void;
  /** Reports a handshake failure on an already-joined relay route before greeting. */
  onPathFailed?: (pathKey: string, origin?: string) => void;
}

interface ConnectionOptions {
  resume?: ResumeRequest;
  nextUploadStream?: number;
  cellularOnly: boolean;
  standby?: 'keep' | 'join';
  holdMessages?: boolean;
  attemptTimeoutMs?: number;
  onTokenWait?: (waiting: boolean) => void;
}

/** A paused transfer keeps its stream and position until access returns or the source goes away. */
export type { UploadGate } from './HostUploads';
export { HostUploadError } from './HostUploads';

/** The request reached the host, but the reply was lost or unreadable here. */
export class HostResponseError extends Error {
  readonly code: ResponseFailure;

  constructor(code: ResponseFailure) {
    super(code);
    this.code = code;
  }
}

export interface HostRoute {
  key: string;
  kind: 'direct' | 'relay';
  address?: DirectAddress;
  delay: number;
  /** The relay origin the route dials, for `lastRelay` of the host it reaches. */
  origin?: string;
  /** Whether this relay route sends a Kettu account/relay token (false for own/pinned host relays). */
  sendsToken?: boolean;
  dial(signal?: CancelSignal, timeoutMs?: number): Promise<FrameTransport>;
}

interface AuthenticatedRoute {
  key: string;
  rtt: number;
  kind: 'direct' | 'relay';
  address?: DirectAddress;
  /** The relay origin of a relay route, undefined for a direct one. */
  origin?: string;
  /** Whether this relay route sends a Kettu account/relay token (`false` for owner-hosted relays). */
  sendsToken?: boolean;
  reader: FrameReader;
  handshake: NoiseHandshake;
}

interface JoinedRoute {
  route: HostRoute;
  transport: FrameTransport;
}

interface FallbackEndpointEntry {
  endpoint: RelayEndpoint;
  cooling: boolean;
  penalty: number;
  order: number;
}

interface FallbackRouteEntry {
  route: HostRoute;
  cooling: boolean;
  penalty: number;
  order: number;
}

export class FrameReader {
  readonly transport: FrameTransport;
  private frames: Uint8Array[] = [];
  private bytes: number = 0;
  private error: Error | null = null;
  private resolve: ((frame: Uint8Array) => void) | null = null;
  private reject: ((error: Error) => void) | null = null;

  constructor(transport: FrameTransport) {
    this.transport = transport;
    transport.onClose((code: number): void => this.end(new Error(`Connection closed (${code})`)));
    transport.onFrame((frame: Uint8Array): void => {
      if (this.error !== null) return;
      if (this.resolve !== null) {
        const resolve = this.resolve;
        this.resolve = null;
        this.reject = null;
        resolve(frame);
      } else {
        this.bytes += frame.length;
        if (this.bytes > 32 * 1024 * 1024 || this.frames.length >= 1024) {
          this.end(new Error('Receive queue exceeded its limit'));
          return;
        }
        this.frames.push(frame);
      }
    });
  }

  async receive(timeout?: number): Promise<Uint8Array> {
    if (this.error !== null) throw this.error;
    const queued = this.frames.shift();
    if (queued !== undefined) {
      this.bytes -= queued.length;
      return queued;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Uint8Array>((resolve, reject): void => {
        this.resolve = resolve;
        this.reject = reject;
        if (timeout !== undefined) {
          timer = setTimeout((): void => this.end(new Error('Host response timed out')), timeout);
        }
      });
    } finally {
      clearTimeout(timer);
    }
  }

  end(error: Error): void {
    if (this.error !== null) return;
    this.error = error;
    this.frames = [];
    this.bytes = 0;
    const reject = this.reject;
    this.reject = null;
    this.resolve = null;
    this.transport.close();
    reject?.(error);
  }
}

export function localAddress(host: string): boolean {
  const address = host.toLowerCase().replace(/^::ffff:/, '');
  return /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address) ||
    /^(?:f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/.test(address) || address === '::1' ||
    address === 'localhost' || address.endsWith('.local');
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

// Only copy the reported client fields. Neither the approval nor its device ID comes from the host.
function pairingDaemonInfo(daemon: Object | null): DaemonClientInfo | null {
  const report = objectValue(daemon);
  if (report?.ownRelayOnly !== false) return null;
  const info = objectValue(report.clientInfo);
  if (info === null || info.kind !== 'daemon') return null;
  const name = info.name;
  const os = info.os;
  const arch = info.arch;
  const version = info.version;
  const user = info.user;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 100 ||
    typeof os !== 'string' || os.trim().length === 0 || os.length > 64 ||
    typeof arch !== 'string' || arch.trim().length === 0 || arch.length > 64 ||
    (version !== null && (typeof version !== 'string' || version.trim().length === 0 || version.length > 64)) ||
    (user !== undefined && (typeof user !== 'string' || user.trim().length === 0 || user.length > 64))) return null;
  const client: DaemonClientInfo = { name, os, arch, version: typeof version === 'string' ? version : null };
  if (typeof user === 'string') client.user = user;
  return client;
}

export function parseHostAddresses(value: unknown): DirectAddress[] {
  const addresses: DirectAddress[] = [];
  if (!Array.isArray(value)) return addresses;
  for (const raw of value.slice(0, 64)) {
    const address = objectValue(raw);
    if (address !== null && typeof address.host === 'string' &&
      /^[A-Za-z0-9.:_-]{1,253}$/.test(address.host) && typeof address.port === 'number' &&
      Number.isInteger(address.port) && address.port > 0 && address.port <= 65535) {
      addresses.push({ host: address.host, port: address.port });
    }
  }
  return addresses;
}

export function parseHostWelcome(raw: unknown, endpoint: PairedHost): PairedHost {
  const message = objectValue(raw);
  const host = objectValue(message?.host);
  const protocol = message?.protocol;
  if (message?.type !== 'welcome' || typeof protocol !== 'number' ||
    !Number.isInteger(protocol) || protocol < MIN_PROTOCOL_VERSION || protocol > PROTOCOL_VERSION ||
    host === null || typeof host.name !== 'string' || host.name.length === 0 || host.name.length > 256 ||
    typeof host.platform !== 'string' || host.platform.length === 0 || host.platform.length > 64 ||
    typeof host.version !== 'string' || host.version.length === 0 || host.version.length > 64) {
    throw new Error('Invalid host welcome');
  }
  const addresses = parseHostAddresses(message.addresses);
  const relay = parseHostRelay(message.relay) ?? endpoint.relay;
  const out: PairedHost = {
    id: endpoint.id, hostKey: endpoint.hostKey,
    name: host.name, platform: host.platform, version: host.version,
    addresses: addresses.length > 0 ? addresses : endpoint.addresses,
    relay, route: endpoint.route,
  };
  if (typeof message.account === 'string' && message.account.length > 0) {
    out.account = message.account;
  }
  if (endpoint.lastRelay !== undefined) {
    out.lastRelay = endpoint.lastRelay;
  }
  if (endpoint.lastRelayOwn !== undefined) {
    out.lastRelayOwn = endpoint.lastRelayOwn;
  }
  const routePreference = parseHostRelayRoutePreference(endpoint.relayPreference);
  if (routePreference !== 'follow') {
    out.relayPreference = routePreference;
  }
  if (endpoint.localName !== undefined) {
    out.localName = endpoint.localName;
  }
  return out;
}

const ROLLBACK_FEATURE = 'pairing-rollback-v2';
const ROLLBACK_ID = 2147483647;
export type PairingCleanup = 'removed' | 'preserved' | 'unknown' | 'clear';

/** One authenticated connection. Create another instance to reconnect. */
export class HostConnection {
  private beforePairingHello?: () => Promise<void>;
  private rollbackChannel: EncryptedChannel | null = null;
  private cleanup: Promise<PairingCleanup> | null = null;
  private resolveCleanup: ((result: PairingCleanup) => void) | null = null;
  private rollbackSent: boolean = false;
  private awaitingPairing: boolean = false;
  private reader: FrameReader | null = null;
  private channel: EncryptedChannel | null = null;
  private ended: Error | null = null;
  private started: boolean = false;
  private online: boolean = false;
  private pairing: boolean = false;
  private onTokenWait?: (waiting: boolean) => void;
  private compared: boolean = false;
  private codeShown: boolean = false;
  private welcome: PairedHost | null = null;
  private sentLogin?: string;

  get helloAccount(): string | undefined { return this.sentLogin; }
  private resolveWelcome: ((host: PairedHost) => void) | null = null;
  private rejectWelcome: ((error: Error) => void) | null = null;
  private candidates: Set<FrameReader> = new Set();
  private routeTimers: ReturnType<typeof setTimeout>[] = [];
  private rejectRoutes: ((error: Error) => void) | null = null;
  private dialCancel: CancelController = new CancelController();
  private attemptTimedOut: boolean = false;
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private earlyCompareTimer: ReturnType<typeof setTimeout> | undefined;
  private ackTimer: ReturnType<typeof setTimeout> | undefined;
  private foreground: boolean = true;
  private waiting: boolean = false;
  private waitingSince: number = 0;
  private lastRead: number = 0;
  /** When the host last answered here: its welcome, then each pong. Before that, when the dial began. */
  answeredAt: number = Date.now();
  private pingAt: number = 0;
  /**
   * When something first came after the last ping, or 0 until then: a ping goes `quietMs` later
   * whatever is read, as a host that keeps sending would hide that the path got slow.
   */
  private pingAnsweredAt: number = 0;
  private framePingAt: number = 0;
  private pingFrom: number = 0;
  private incomingBytes: number = 0;
  private beforeHello: boolean = false;
  readonly padded: PaddedPings = new PaddedPings(async (pad: number, cut: CancelSignal): Promise<void> => {
    if (cut.aborted || this.ended !== null || this.channel === null || (!this.beforeHello && !this.isStandby)) {
      throw new Error('Path trial ended');
    }
    await this.channel.send({ kind: 'json', value: { type: 'ping', pad } }, {
      priority: 'high',
      canSend: (): boolean => !cut.aborted && (this.beforeHello || this.isStandby) &&
        this.callbacks.trialAllowed?.() === true,
    });
  });
  private pingSending: boolean = false;
  private pingEarlyCompared: boolean = false;
  /** Times the path by this connection's pings, once the session is here. */
  private pings: PathPings | null = null;
  private protocol: number = 1;
  private received: number = 0;
  private unacked: number = 0;
  private resume: ResumeRequest | undefined;
  private resumeToken: string | undefined;
  private bytesSupported: boolean = false;
  private terminalPermitted: boolean = false;
  private pushPermitted: boolean = false;
  private accountAttachPermitted: boolean = false;
  private daemonInfo: DaemonClientInfo | null = null;
  private loadPermitted: boolean = false;
  private sessionListDeltaPermitted: boolean = false;
  private queueReorderPermitted: boolean = false;
  private hostFeatures: string[] = [];
  private hostListEpoch: string | undefined = undefined;
  // Saved relay addresses help redial, but cannot authorize a desktop on the new connection.
  private offeredRelay = false;
  get advertisesRelay(): boolean { return this.offeredRelay; }
  private nextStream: number = 1;
  private readonly uploads = new HostUploads(
    (): void => this.callbacks.onUploadReady?.(),
    (stream: number): Promise<void> => this.control({ type: 'stream.cancel', stream }),
    (): Error | null => this.ended,
  );
  private readonly probes = new ConnectionPings();
  private sharedRelay = false;
  private downloads: HostDownloads;
  private prepared: AuthenticatedRoute | null = null;
  private probeOrigin: string | undefined;
  private endpoint: PairedHost | null = null;
  private held: boolean = false;
  private heldMessage: ChannelMessage | null = null;
  private resumeRead: (() => void) | null = null;
  private holdAfterWelcome: boolean = false;
  private aside: boolean = false;
  private standing: boolean = false;
  private promoting: boolean = false;
  private standbySupported: boolean = false;
  pathKey: string = '';
  address: DirectAddress | undefined;
  origin: string | undefined;
  private routeKind: 'direct' | 'relay' | undefined;
  private routeSendsToken: boolean | undefined;
  roundTrip: number = 0;
  resumedRequest: number | undefined;
  deviceId: string = '';
  private readonly dialer: TransportDialer;
  private readonly options: LiveHostOptions;
  private readonly callbacks: LiveHostCallbacks;
  private readonly compression?: ChannelCompression;
  private readonly pathTimes?: PathTimes;
  private readonly helloFeatures: string[];
  private readonly keepaliveTimings: HostKeepaliveTimings;

  constructor(
    dialer: TransportDialer,
    options: LiveHostOptions,
    callbacks: LiveHostCallbacks,
    compression?: ChannelCompression,
    pathTimes?: PathTimes,
    linkFeatures: string[] = [],
  ) {
    this.dialer = dialer;
    this.options = options;
    this.callbacks = callbacks;
    this.compression = compression;
    this.pathTimes = pathTimes;
    this.helloFeatures = (options.features ?? []).concat(linkFeatures);
    const custom = options.keepaliveTimings;
    this.keepaliveTimings = {
      quietMs: custom?.quietMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.quietMs,
      answerMs: custom?.answerMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.answerMs,
      waitingQuietMs: custom?.waitingQuietMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.waitingQuietMs,
      waitingAnswerMs: custom?.waitingAnswerMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.waitingAnswerMs,
      relayWaitingQuietMs: custom?.relayWaitingQuietMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.relayWaitingQuietMs,
      relayWaitingEarlyCompareMs: custom?.relayWaitingEarlyCompareMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.relayWaitingEarlyCompareMs,
      relayWaitingAnswerMs: custom?.relayWaitingAnswerMs ?? DEFAULT_HOST_KEEPALIVE_TIMINGS.relayWaitingAnswerMs,
    };
    this.downloads = new HostDownloads(
      (raw: string): void => this.callbacks.onReceive(raw),
      (stream: number): void => { void this.control({ type: 'stream.cancel', stream }); },
      compression,
      (id: number, cause: ResponseFailure): void => this.callbacks.onResponseFailure?.(id, cause),
      this.callbacks.onStreamResponse !== undefined
        ? (id: number, result: unknown, rawBytes: Uint8Array, etag?: string): void =>
          this.callbacks.onStreamResponse?.(id, result, rawBytes, etag)
        : undefined,
    );
  }

  pair(payload: PairingPayload, key: X25519KeyPair, beforeHello?: () => Promise<void>): Promise<PairedHost> {
    this.beforePairingHello = beforeHello;
    const hostKey = encodeBase64Url(payload.hostKey);
    const endpoint: PairedHost = {
      id: hostKey, hostKey, name: '', platform: '', version: '', route: 'direct',
      addresses: payload.addresses, relay: payload.relay,
    };
    const ownCount = payload.relay !== undefined ? hostOwnRelays(payload.relay, RELAY_URL).length : 0;
    const baseRelayCount = (payload.relay?.urls.length ?? 0) + ownCount;
    const relayCount = payload.relay !== undefined && this.options.resolveRelayTargets !== undefined
      ? Math.min(8, Math.max(baseRelayCount + 3, 4))
      : baseRelayCount;
    const attemptTimeoutMs = 10000 + Math.max(0, relayCount - 1) * RELAY_STAGGER_MS;
    return this.open(endpoint, key, payload.secret, false, attemptTimeoutMs);
  }

  connect(host: PairedHost, key: X25519KeyPair, options?: ConnectionOptions): Promise<PairedHost> {
    this.resume = options?.resume;
    this.nextStream = options?.nextUploadStream ?? 1;
    this.holdAfterWelcome = options?.holdMessages ?? false;
    this.onTokenWait = options?.onTokenWait;
    return this.open(host, key, undefined, options?.cellularOnly ?? false, options?.attemptTimeoutMs ?? 10000);
  }

  get carriesBytes(): boolean {
    return this.online && this.bytesSupported;
  }

  get terminalAllowed(): boolean {
    return this.online && this.terminalPermitted;
  }

  get pushSupported(): boolean {
    return this.online && this.pushPermitted;
  }

  get accountAttachSupported(): boolean {
    return this.online && this.accountAttachPermitted;
  }

  /** This identity belongs to one authenticated pairing and is never persisted with the host. */
  get pairingDaemon(): DaemonClientInfo | null {
    return this.pairing && this.compared && this.accountAttachSupported && !this.isOwnRelay
      ? this.daemonInfo : null;
  }

  get loadSupported(): boolean {
    return this.online && this.loadPermitted;
  }

  get sessionListDeltaSupported(): boolean {
    return this.online && this.sessionListDeltaPermitted;
  }

  get queueReorderSupported(): boolean {
    return this.online && this.queueReorderPermitted;
  }

  get welcomeFeatures(): string[] {
    return this.online ? this.hostFeatures.slice() : [];
  }

  get listEpoch(): string | undefined {
    return this.online && this.hostFeatures.includes(LIST_ETAG_FEATURE) ? this.hostListEpoch : undefined;
  }

  get pacedUploads(): boolean { return this.uploads.paced; }
  canStartUpload(): boolean { return this.uploads.canStart(); }

  get nextUploadStream(): number {
    // Resuming keeps the host's last opened stream ID.
    return this.nextStream;
  }

  get resumeCursor(): ResumeRequest | undefined {
    return this.resumeToken === undefined ? undefined : { token: this.resumeToken, received: this.received };
  }

  get supportsPathTrial(): boolean { return this.hostFeatures.includes(PATH_TRIAL_FEATURE); }
  get receivedBytes(): number { return this.incomingBytes; }
  get trialClosed(): CancelSignal { return this.dialCancel.signal; }
  get backlogMs(): number { return this.pings?.backlogMs ?? 0; }
  countMore(): () => number { return this.pings?.countMore() ?? ((): number => 0); }

  get supportsStandby(): boolean { return this.standbySupported; }
  get isStandby(): boolean { return this.standing && this.ended === null; }
  get isDirect(): boolean { return this.online && this.routeKind === 'direct'; }
  get isOwnRelay(): boolean { return this.routeKind === 'relay' && this.routeSendsToken === false; }
  get relayCurrent(): boolean {
    return this.reader?.transport.relayCurrent?.() !== false;
  }
  /** When the ping went that ends the connection unless something comes, or 0 when none is out. */
  get desktopProbePending(): boolean { return this.pingSending || this.pingAt !== 0; }
  get pendingPingAt(): number { return this.pingSending ? 0 : this.pingAt; }
  get isPingPending(): boolean { return this.pendingPingAt !== 0; }
  /** Whether the host has been quiet for so long that this side takes the connection for given up. */
  get isSilent(): boolean {
    return this.online && this.protocol >= 3 && Date.now() - this.lastRead >= HOST_SILENCE_MS;
  }
  get failure(): Error | null { return this.ended; }

  /** Has `pings` time the path from now on, as the session begins here. */
  timePath(pings: PathPings): void {
    if (!this.online || this.protocol < 3) return;
    this.pings = pings;
    pings.begin();
  }

  /** Resolves once the path's last round trip is not being checked. */
  async pathChecked(): Promise<void> {
    await this.pings?.checked();
  }

  /** Sends a ping that only times the path: the heartbeat alone ends a silent connection. */
  sendPing(): void {
    void this.sendProbe(this.pings);
  }

  private sendProbe(path?: PathPings | null): Promise<void> {
    this.probes.sent(path, this.uploads);
    return this.control({ type: 'ping' });
  }

  /** Freeze the delivery cursor before a resume hello can move the host's outbox. */
  hold(): void {
    this.held = true;
    this.uploads.hold();
    this.pings?.stop();
    clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
  }

  release(): void {
    this.held = false;
    this.uploads.resume();
    const message = this.heldMessage;
    this.heldMessage = null;
    if (message !== null && this.endpoint !== null && this.ended === null) {
      void this.receive(message, this.endpoint);
    }
    this.resumeRead?.();
    this.resumeRead = null;
    this.pingAt = 0;
    this.pingEarlyCompared = false;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    if (this.lastRead === 0) {
      this.lastRead = Date.now();
    }
    this.pingAnsweredAt = this.lastRead;
    this.scheduleHeartbeat();
  }

  finishDownloads(): void { this.downloads.close(); }

  cancelDownload(request: number): void { this.downloads.cancelRequest(request); }

  cancelUpload(request: number): void {
    this.uploads.cancel(request);
  }

  expectArchive(request: number, write: ArchiveWriter): void {
    this.downloads.expectArchive(request, write);
  }

  expectRawResponse(request: number, onBytes: RawResponseHandler): void {
    this.downloads.expectRawResponse(request, onBytes);
  }

  clearRawResponse(request: number): void {
    this.downloads.clearRawResponse(request);
  }

  keepAsStandby(): void {
    this.pings = null;
    this.aside = true;
    this.standing = false;
    this.uploads.close();
    this.release();
  }

  async promote(resume: ResumeRequest, nextUploadStream: number): Promise<PairedHost> {
    if (this.ended !== null) throw this.ended;
    if (!this.relayCurrent) throw new RelayDialCancelledError();
    this.resume = resume;
    this.uploads.close();
    this.nextStream = nextUploadStream;
    this.resumedRequest = undefined;
    this.welcome = null;
    this.hostListEpoch = undefined;
    this.online = false;
    this.aside = false;
    this.standing = false;
    this.promoting = true;
    this.holdAfterWelcome = true;
    const ready = this.waitForWelcome();
    this.release();
    void this.control({ type: 'standby.promote', received: resume.received });
    return ready;
  }

  setWaiting(waiting: boolean): void {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    if (!waiting) {
      this.waitingSince = 0;
    } else if (this.uploads.sending === 0 && this.waitingSince === 0) {
      this.waitingSince = Date.now();
    }
    this.scheduleHeartbeat();
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!this.online) return;
    if (foreground && this.isSilent) {
      this.disconnect(new Error('Host connection became idle in the background'));
      return;
    }
    this.pingAt = 0;
    this.pingAnsweredAt = this.lastRead;
    this.pingEarlyCompared = false;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    if (this.protocol >= RESUME_VERSION) {
      const pace: PaceMessage = { type: 'pace', ms: foreground ? 0 : 1000 };
      void this.control(pace);
    }
    this.scheduleHeartbeat();
  }

  networkChanged(): void {
    this.pings?.networkChanged();
  }

  probe(): void {
    if (!this.online || !this.foreground || this.protocol < 3) return;
    const quickLimit = this.keepaliveTimings.waitingAnswerMs;
    if (this.pingAt === 0 && !this.pingSending) {
      void this.ping(quickLimit, null, false);
    } else if (this.pingAt !== 0 && !this.pingSending) {
      clearTimeout(this.earlyCompareTimer);
      this.earlyCompareTimer = undefined;
      const remaining = Math.max(0, this.pingAt + quickLimit - Date.now());
      clearTimeout(this.heartbeat);
      this.heartbeat = setTimeout((): void => this.disconnect(new Error('Host heartbeat timed out')), remaining);
    }
  }

  commitPairing(): void {
    this.rollbackChannel = null;
    this.awaitingPairing = false;
  }

  /** A pairing owner is a single socket. Never queue this call through a resumable HostLink. */
  abandonPairing(attachSent: boolean): Promise<PairingCleanup> {
    if (this.cleanup !== null) return this.cleanup;
    const channel = this.rollbackChannel;
    this.rollbackChannel = null;
    const original = this.pairing && !this.beforeHello && !this.aside && this.resume === undefined;
    if (!original || attachSent || this.ended !== null || channel === null || channel !== this.channel) {
      // Stop a pending pairing hello immediately. Never tear down a trial or a live session here.
      if (original && this.welcome === null) this.disconnect();
      return Promise.resolve(this.awaitingPairing ? 'unknown' : 'clear');
    }
    this.cleanup = new Promise<PairingCleanup>((resolve): void => {
      const timer = setTimeout((): void => this.disconnect(), 2000);
      this.resolveCleanup = (result: PairingCleanup): void => {
        clearTimeout(timer);
        this.resolveCleanup = null;
        resolve(result);
      };
      void channel.send({ kind: 'json', value: {
        type: 'request', id: ROLLBACK_ID, method: 'pairing.rollback', params: {},
      } }).then((): void => {
        this.rollbackSent = true;
      }).catch((): void => this.disconnect());
    });
    return this.cleanup;
  }

  confirmPairing(matches: boolean): void {
    if (!this.pairing || !this.codeShown || this.ended !== null) {
      throw new Error('Pairing is not waiting for verification');
    }
    if (!matches || !this.relayCurrent) {
      this.disconnect(new Error('Pairing verification rejected'));
      return;
    }
    // Link pairing is approved on the host. pair-confirm belongs to account discovery.
    this.compared = true;
    this.finishWelcome();
  }

  async send(rawJson: string, upload?: Uint8Array, canSend?: ChannelSendCheck, gate?: UploadGate,
    submitId?: () => number): Promise<void> {
    if (!this.online || this.channel === null || this.ended !== null) {
      throw this.ended ?? new Error('Host is not connected');
    }
    const value = objectValue(JSON.parse(rawJson));
    if (value === null) throw new Error('A host message must be a JSON object');
    if (upload === undefined) {
      if (value.type === 'ping' && value.pad === undefined) {
        await this.channel.send({ kind: 'json', value }, { canSend: (writing: boolean): boolean => {
          if (canSend && !canSend(writing)) return false;
          if (!writing) this.probes.sent(undefined, this.uploads);
          return true;
        } });
      } else {
        await this.channel.send({ kind: 'json', value }, canSend ? { canSend } : undefined);
      }
      return;
    }
    const params = objectValue(value.params);
    const source = objectValue(params?.source);
    const isSourceUpload = (value.method === 'attachments.add' || value.method === 'files.upload') &&
      source !== null && source.bytes === null;
    const isBotSpaceUpload = value.method === 'bots.spaceAdd' && params !== null && params.bytes === null;
    if (value.type !== 'request' || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) ||
      value.id <= 0 || (!isSourceUpload && !isBotSpaceUpload)) {
      throw new HostUploadError(
        'An upload requires files.upload or attachments.add with source.bytes set to null, or bots.spaceAdd with params.bytes set to null',
      );
    }
    if (!this.carriesBytes) throw new HostUploadError('Host does not support byte uploads');
    if (upload.length > MAX_UPLOAD_BYTES) throw new HostUploadError('An upload is at most 20 MiB');
    if (!Number.isInteger(this.nextStream) || this.nextStream < 1 || this.nextStream > 0xffffffff ||
      this.nextStream % 2 !== 1) throw new HostUploadError('Upload stream IDs exhausted');
    const stream = this.nextStream;
    this.nextStream += 2;
    if (isSourceUpload && source !== null) {
      source.bytes = { $stream: stream };
    } else if (isBotSpaceUpload && params !== null) {
      params.bytes = { $stream: stream };
    }
    this.waitingSince = 0;
    const request: UploadRequest = {
      id: value.id, draft: value.method === 'attachments.add', message: value,
      submitId: submitId ? (): number => {
        const id = submitId();
        value.id = id;
        return id;
      } : undefined,
    };
    const sending = this.uploads.send(this.channel, stream, request, upload, canSend, gate);
    this.scheduleHeartbeat();
    try {
      await sending;
    } finally {
      if (this.uploads.sending === 0 && this.waiting && this.waitingSince === 0) {
        this.waitingSince = Date.now();
      }
      this.scheduleHeartbeat();
    }
  }

  timeoutAttempt(error: Error): void {
    if (this.ended !== null) return;
    this.attemptTimedOut = true;
    this.disconnect(error);
  }

  disconnect(error: Error = new Error('Disconnected')): void {
    if (this.ended !== null) return;
    this.ended = error;
    this.resolveCleanup?.('unknown');
    this.release();
    this.pings?.stop();
    this.online = false;
    this.downloads.close();
    this.uploads.close();
    clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    this.pingAt = 0;
    this.pingEarlyCompared = false;
    this.waitingSince = 0;
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    for (const timer of this.routeTimers) clearTimeout(timer);
    this.routeTimers = [];
    this.dialCancel.abort();
    this.rejectRoutes?.(error);
    this.rejectRoutes = null;
    this.reader?.end(error);
    for (const reader of this.candidates) reader.end(error);
    this.candidates.clear();
    this.rejectWelcome?.(error);
    this.rejectWelcome = null;
    this.resolveWelcome = null;
    this.callbacks.onDisconnect(error);
  }

  routes(endpoint: PairedHost, cellularOnly: boolean): HostRoute[] {
      const routes: HostRoute[] = [];
      for (const address of endpoint.addresses) {
        if (cellularOnly && localAddress(address.host)) continue;
        routes.push({
          key: `direct ${address.host}:${address.port}`, address,
          kind: 'direct', delay: 0,
          dial: (signal?: CancelSignal, timeoutMs?: number): Promise<FrameTransport> =>
            this.dialer.dialDirect(address.host, address.port,
              signal !== undefined || timeoutMs !== undefined ? { signal, timeoutMs } : undefined),
        });
      }
      const relay = endpoint.relay;
      if (relay !== undefined) {
        const official = (url: string): boolean => trustedRelay(url, RELAY_URL) ||
          (this.options.getRelayPin?.(url) ?? null) !== null;
        const groupsAllowed = relay.groups === undefined || relay.groups.length > 0;
        const officialAllowed = groupsAllowed && (this.options.isOfficialRelayAllowed !== undefined
          ? this.options.isOfficialRelayAllowed() : true);
        const owns = hostOwnRelays(relay, RELAY_URL);
        const ownByUrl: Map<string, OwnRelayEndpoint> = new Map();
        // Always include explicit `relay.own` / `relay.owns` entries (even if pointing at a Kettu
        // origin with an explicit pin) so an owner-supplied endpoint can NEVER receive account tokens.
        if (relay.owns !== undefined) {
          for (let i = 0; i < relay.owns.length; i++) {
            ownByUrl.set(relay.owns[i].url, relay.owns[i]);
          }
        }
        if (relay.own !== undefined && !ownByUrl.has(relay.own.url)) {
          ownByUrl.set(relay.own.url, relay.own);
        }
        for (let i = 0; i < owns.length; i++) {
          if (!ownByUrl.has(owns[i].url)) {
            ownByUrl.set(owns[i].url, owns[i]);
          }
        }
        const own = owns.length > 0 ? owns[0] : (relay.own ?? null);
        let urls: string[] = [];
        if (relay.pin !== undefined && ownByUrl.size === 0) {
          urls = relay.urls.slice(0, 1);
        } else if (this.options.resolveRelayEndpoints !== undefined) {
          urls = this.options.resolveRelayEndpoints(relay).filter((url: string) =>
            (officialAllowed && official(url)) || ownByUrl.has(url));
        } else {
          urls = officialAllowed
            ? relay.urls.slice()
            : relay.urls.filter((url: string): boolean => !official(url));
          if (endpoint.lastRelay !== undefined) {
            const lastIdx = urls.indexOf(endpoint.lastRelay);
            if (lastIdx > 0) {
              urls.splice(lastIdx, 1);
              urls.unshift(endpoint.lastRelay);
            }
          }
        }
        ownByUrl.forEach((_entry: OwnRelayEndpoint, ownUrl: string): void => {
          if (!urls.includes(ownUrl)) {
            urls.push(ownUrl);
          }
        });
        const effective = this.options.resolveEffectivePolicy !== undefined
          ? this.options.resolveEffectivePolicy(relay, endpoint.id, endpoint.relayPreference)
          : resolveEffectiveRelayPolicy(relay, endpoint.relayPreference, undefined, undefined, RELAY_URL);
        if (effective.mode === 'priority') {
          const cloudGroupOf = (origin: string): RelayGroup | 'main' => {
            if (origin === RELAY_URL) return 'main';
            return this.options.getRelayGroup !== undefined ? this.options.getRelayGroup(origin) : 'community';
          };
          const tagged = urls.map((url: string, idx: number) => {
            const isOwnUrl = ownByUrl.has(url);
            const tier = relaySlotTierIndex(url, isOwnUrl, isOwnUrl ? 'community' : cloudGroupOf(url), effective.order);
            return { url, tier, idx };
          });
          tagged.sort((a, b) => a.tier !== b.tier ? a.tier - b.tier : a.idx - b.idx);
          urls = tagged.map((item) => item.url);
        } else if (own !== null) {
          const pref = normalizeHostRelayRoute(endpoint.relayPreference);
          const ownIdx = urls.indexOf(own.url);
          if (pref === 'own' && ownIdx > 0) {
            urls.splice(ownIdx, 1);
            urls.unshift(own.url);
          } else if (pref === 'official' && ownIdx >= 0 && ownIdx < urls.length - 1) {
            urls.splice(ownIdx, 1);
            urls.push(own.url);
          }
        }
        for (let index = 0; index < urls.length; index++) {
          const url = urls[index];
          const matchedOwn = ownByUrl.get(url);
          const pin = matchedOwn !== undefined ? matchedOwn.pin : url === relay.urls[0] ? relay.pin : undefined;
          const takes = matchedOwn === undefined && pin === undefined && official(url);
          if (!takes && this.options.ownRelayAccess?.allows(url) === false) continue;
          routes.push({
            key: `relay ${url}`,
            kind: 'relay', delay: index * RELAY_STAGGER_MS, origin: url, sendsToken: takes,
            dial: async (signal?: CancelSignal, timeoutMs?: number): Promise<FrameTransport> => {
              const getToken = url === RELAY_URL
                ? this.options.getMainRelayToken ?? this.options.getRelayToken : this.options.getRelayToken;
              // A host-provided endpoint or pin never grants access to account credentials.
              let token = takes && getToken !== undefined
                ? await (getToken as (refused?: string) => Promise<string | null>)() : null;
              if (this.ended !== null) throw this.ended;
              if (signal?.aborted) throw new RelayDialCancelledError();
              const dialOpts = signal !== undefined || timeoutMs !== undefined ? { signal, timeoutMs } : undefined;
              if (!takes && this.options.ownRelayAccess) {
                return dialOwnRelay(this.options.ownRelayAccess, this.dialer, url, relay.id,
                  (origin: string): void => this.relayDrained(origin, false), pin, dialOpts);
              }
              try {
                return await this.dialer.dialRelay(url, relay.id, token,
                  (origin: string): void => this.relayDrained(origin, takes), pin, dialOpts);
              } catch (error) {
                // An official relay that refused the token as forbidden or unauthorized gets one retry with a fresh one.
                if (!(error instanceof HostClosedError) ||
                  (error.reason !== 'forbidden' && error.reason !== 'unauthorized') ||
                  !takes || token === null || getToken === undefined) {
                  throw error;
                }
                const fresh = await getToken(token);
                if (fresh === null || fresh === token) throw error;
                if (this.ended !== null) throw this.ended;
                if (signal?.aborted) throw new RelayDialCancelledError();
                return this.dialer.dialRelay(url, relay.id, fresh,
                  (origin: string): void => this.relayDrained(origin, takes), pin, dialOpts);
              }
            },
          });
        }
      }
      return routes;
  }

  /** Authenticate a candidate without a hello, leaving the current session at its host. */
  async prepare(endpoint: PairedHost, key: X25519KeyPair, routes: HostRoute[]): Promise<void> {
    if (this.started) throw new Error('Connection has already been started');
    this.started = true;
    const publicKey = decodeBase64Url(endpoint.hostKey);
    if (publicKey === null || publicKey.length !== 32) throw new Error('Invalid host public key');
    const joined = routes.length > 1 ? await this.dialLegacyRelays(routes, 10000, this.dialCancel.signal) : undefined;
    const selected = await this.authenticateRoute(joined?.route ?? routes[0], key, publicKey, undefined, joined?.transport);
    this.prepared = selected;
    this.reader = selected.reader;
    this.endpoint = endpoint;
    this.pathKey = selected.key;
    this.address = selected.address;
    this.origin = selected.origin;
    this.routeKind = selected.kind;
    this.routeSendsToken = selected.sendsToken;
    this.roundTrip = selected.rtt;
  }

  /** Async relay-only probe matching iOS RemoteChannel.relayRoute(): fetches token first, resolves
   * ranked endpoints after, staggers via dialRelays, and runs one Noise handshake on the winner. */
  async prepareRelay(endpoint: PairedHost, key: X25519KeyPair, options: PrepareRelayOptions): Promise<boolean> {
    if (this.started) throw new Error('Connection has already been started');
    this.started = true;
    const publicKey = decodeBase64Url(endpoint.hostKey);
    if (publicKey === null || publicKey.length !== 32) throw new Error('Invalid host public key');
    const joined = await this.openRelayTransport(endpoint, options, this.dialCancel.signal);
    if (joined === null) {
      return false;
    }
    this.probeOrigin = joined.route.origin;
    const selected = await this.authenticateRoute(joined.route, key, publicKey, undefined, joined.transport);
    this.prepared = selected;
    this.reader = selected.reader;
    this.endpoint = endpoint;
    this.pathKey = selected.key;
    this.address = selected.address;
    this.origin = selected.origin;
    this.routeKind = selected.kind;
    this.routeSendsToken = selected.sendsToken;
    this.roundTrip = selected.rtt;
    return true;
  }

  private relayDrained(origin: string, official: boolean): void {
    // A comparison can dial the same relay as the live session. Only this socket is leaving.
    const probe = this.probeOrigin === origin && !this.online;
    if (probe) this.disconnect(new Error('Relay probe is draining'));
    this.options.onRelayDrain?.(origin, official, probe);
  }

  /** Owner relays and independently authorized nodes need not wait for the main token. */
  private async openRelayTransport(
    endpoint: PairedHost,
    options: PrepareRelayOptions,
    signal: CancelSignal,
  ): Promise<JoinedRoute | null> {
    const relay = endpoint.relay;
    if (relay === undefined) {
      return null;
    }
    const excluded = (origin: string): boolean =>
      origin === options.excluding ||
      (options.excludeOrigins !== undefined && options.excludeOrigins.has(origin)) ||
      (options.onlyOrigins !== undefined && !options.onlyOrigins.has(origin)) ||
      (options.onlyInDoubt === true && this.pathTimes?.inDoubt(`relay ${origin}`) !== true);
    const isOfficialOrigin = (origin: string): boolean =>
      trustedRelay(origin, RELAY_URL) || (this.options.getRelayPin?.(origin) ?? null) !== null;
    const owns = hostOwnRelays(relay, RELAY_URL);
    const ownByUrl: Map<string, OwnRelayEndpoint> = new Map();
    if (relay.owns !== undefined) {
      for (let i = 0; i < relay.owns.length; i++) {
        ownByUrl.set(relay.owns[i].url, relay.owns[i]);
      }
    }
    if (relay.own !== undefined && !ownByUrl.has(relay.own.url)) {
      ownByUrl.set(relay.own.url, relay.own);
    }
    for (let i = 0; i < owns.length; i++) {
      if (!ownByUrl.has(owns[i].url)) {
        ownByUrl.set(owns[i].url, owns[i]);
      }
    }
    const own = owns.length > 0 ? owns[0] : (relay.own ?? ownRelayEndpoint(relay, RELAY_URL));
    const effective = this.options.resolveEffectivePolicy !== undefined
      ? this.options.resolveEffectivePolicy(relay, endpoint.id, endpoint.relayPreference)
      : resolveEffectiveRelayPolicy(relay, endpoint.relayPreference, undefined, undefined, RELAY_URL);
    const cloudGroupOf = (origin: string): RelayGroup | 'main' => {
      if (origin === RELAY_URL) return 'main';
      return this.options.getRelayGroup !== undefined ? this.options.getRelayGroup(origin) : 'community';
    };

    // Only official targets depend on the token and its groups.
    if (this.options.prepareRelayToken !== undefined || this.options.resolveRelayTargets !== undefined) {
      const ownOnly = isOwnRelay(relay, RELAY_URL) || (relay.pin !== undefined && owns.length === 0) ||
        (relay.groups !== undefined &&
          !relay.groups.some((group: RelayGroup): boolean => isCloudRelayGroupAllowed(group)));
      const hasOfficial = !ownOnly &&
        (this.options.isOfficialRelayAllowed !== undefined ? this.options.isOfficialRelayAllowed() : true);
      const fetchToken = this.options.prepareRelayToken ?? this.options.getMainRelayToken ?? this.options.getRelayToken;
      const allowed = (): boolean => hasOfficial && this.options.isOfficialRelayAllowed?.() !== false;
      const deadline = Date.now() + options.timeoutMs;
      const timeout = (): number => this.pairing ? Math.max(0, deadline - Date.now()) : options.timeoutMs;

      const sortFallback = (list: RelayEndpoint[]): RelayEndpoint[] => this.sortFallbackEndpoints(list);

      const annotateTier = (ep: RelayEndpoint): RelayEndpoint => {
        if (effective.mode !== 'priority') {
          return ep;
        }
        const isOwnEp = ep.own === true || !ep.sendsToken;
        const tier = ep.tier !== undefined
          ? ep.tier
          : relaySlotTierIndex(ep.origin, isOwnEp, isOwnEp ? 'community' : cloudGroupOf(ep.origin), effective.order);
        const coolingDown = ep.coolingDown === true || (this.pathTimes?.isCoolingDown(`relay ${ep.origin}`) ?? false);
        const out: RelayEndpoint = {
          origin: ep.origin,
          pin: ep.pin,
          sendsToken: ep.sendsToken,
          own: isOwnEp ? true : undefined,
          penaltyMs: ep.penaltyMs,
          tier,
          coolingDown: coolingDown ? true : undefined,
        };
        if (ep.isSponsor === true) out.isSponsor = true;
        if (ep.node !== undefined) out.node = ep.node;
        if (ep.proPool !== undefined) out.proPool = ep.proPool;
        if (ep.isPicked === true) out.isPicked = true;
        if (ep.rttMs !== undefined) out.rttMs = ep.rttMs;
        return out;
      };

      const buildTargets = (includeOfficial: boolean): RelayEndpoint[] => {
        const out: RelayEndpoint[] = [];
        if (this.options.resolveRelayTargets !== undefined) {
          const raw = this.options.resolveRelayTargets(relay, {
            includeOfficial,
            excluding: options.excluding,
            lastRelay: endpoint.lastRelay,
            hostId: endpoint.id,
            routePreference: endpoint.relayPreference,
          });
          for (let i = 0; i < raw.length; i++) {
            const item = raw[i];
            if (excluded(item.origin)) continue;
            const matchedOwn = ownByUrl.get(item.origin);
            if (matchedOwn !== undefined || item.own === true || !item.sendsToken) {
              if (this.options.ownRelayAccess?.allows(item.origin) === false) continue;
              if (!out.some((e: RelayEndpoint): boolean => e.origin === item.origin)) {
                out.push(annotateTier({
                  origin: item.origin,
                  pin: matchedOwn?.pin ?? item.pin ?? null,
                  sendsToken: false,
                  own: true,
                  penaltyMs: 0,
                  tier: item.tier,
                  coolingDown: item.coolingDown,
                  rttMs: item.rttMs,
                }));
              }
              continue;
            }
            const sponsor = isOfficialOrigin(item.origin) || this.options.isRelayBarred?.(item.origin) === true
              ? null : this.options.getSponsorNode?.(item.origin) ?? null;
            if (item.sendsToken && includeOfficial && (sponsor !== null || isOfficialOrigin(item.origin))) {
              if (!out.some((e: RelayEndpoint): boolean => e.origin === item.origin)) {
                const verifiedPin = sponsor !== null ? sponsor.pin : this.options.getRelayPin?.(item.origin) ?? null;
                const penaltyMs = item.penaltyMs !== undefined
                  ? item.penaltyMs
                  : (this.options.getRelayPenalty?.(item.origin) ?? 0);
                const candidate: RelayEndpoint = {
                  origin: item.origin,
                  pin: verifiedPin,
                  sendsToken: true,
                  penaltyMs,
                  tier: item.tier,
                  coolingDown: item.coolingDown,
                };
                if (item.isSponsor === true || sponsor !== null) candidate.isSponsor = true;
                if (sponsor !== null) candidate.node = sponsor.id;
                if (item.proPool !== undefined) candidate.proPool = item.proPool;
                if (item.isPicked === true) candidate.isPicked = true;
                if (item.rttMs !== undefined) candidate.rttMs = item.rttMs;
                out.push(annotateTier(candidate));
              }
            }
          }
          return out;
        }
        const officialUrls = includeOfficial ? relayOriginsForHost(relay, RELAY_URL, endpoint.lastRelay) : [];
        const officialEndpoints: RelayEndpoint[] = [];
        for (let i = 0; i < officialUrls.length; i++) {
          const origin = officialUrls[i];
          if (!excluded(origin) && !officialEndpoints.some((e: RelayEndpoint): boolean => e.origin === origin)) {
            officialEndpoints.push(annotateTier({
              origin,
              pin: null,
              sendsToken: true,
              penaltyMs: this.options.getRelayPenalty?.(origin) ?? 0,
            }));
          }
        }
        const sortedOfficial = sortFallback(officialEndpoints);
        const ownEps: RelayEndpoint[] = [];
        for (let i = 0; i < owns.length; i++) {
          const ep = owns[i];
          if (!excluded(ep.url) && this.options.ownRelayAccess?.allows(ep.url) !== false) {
            ownEps.push(annotateTier({ origin: ep.url, pin: ep.pin ?? null, sendsToken: false, own: true, penaltyMs: 0 }));
          }
        }
        if (effective.mode === 'priority') {
          const combined = sortedOfficial.concat(ownEps);
          const ranked = combined.map((ep: RelayEndpoint, idx: number) => ({
            ep,
            cooling: ep.coolingDown === true || (this.pathTimes?.isCoolingDown(`relay ${ep.origin}`) ?? false),
            tier: ep.tier ?? effective.order.length,
            idx,
          }));
          ranked.sort((a, b) => {
            if (a.cooling !== b.cooling) return a.cooling ? 1 : -1;
            if (a.tier !== b.tier) return a.tier - b.tier;
            return a.idx - b.idx;
          });
          return ranked.map((r) => r.ep);
        }
        const ownEp: RelayEndpoint | null = ownEps.length > 0 ? ownEps[0] : null;
        if (endpoint.relayPreference === 'own') {
          if (ownEp !== null) {
            const other = sortedOfficial.filter((e: RelayEndpoint): boolean => e.origin !== ownEp.origin);
            if (!(this.pathTimes?.isCoolingDown(`relay ${ownEp.origin}`) ?? false)) {
              return ownEps.concat(other);
            }
            const healthyOfficial = other.filter((e: RelayEndpoint): boolean =>
              !(this.pathTimes?.isCoolingDown(`relay ${e.origin}`) ?? false));
            const restOfficial = other.filter((e: RelayEndpoint): boolean =>
              this.pathTimes?.isCoolingDown(`relay ${e.origin}`) ?? false);
            return healthyOfficial.concat(ownEps, restOfficial);
          }
          return sortedOfficial;
        }
        if (endpoint.relayPreference === 'official') {
          const combined = sortedOfficial.slice();
          for (let i = 0; i < ownEps.length; i++) {
            if (!combined.some((e: RelayEndpoint): boolean => e.origin === ownEps[i].origin)) {
              combined.push(ownEps[i]);
            }
          }
          return combined;
        }
        const combined = sortedOfficial.slice();
        for (let i = 0; i < ownEps.length; i++) {
          if (!combined.some((e: RelayEndpoint): boolean => e.origin === ownEps[i].origin)) {
            combined.push(ownEps[i]);
          }
        }
        return sortFallback(combined);
      };

      const filterPreferred = (list: RelayEndpoint[]): RelayEndpoint[] => {
        if (options.preferredOnly !== true) {
          return list;
        }
        if (options.preferredOrigin !== undefined) {
          const wanted = options.preferredOrigin;
          return list.filter((ep: RelayEndpoint): boolean => ep.origin === wanted);
        }
        if (this.options.matchesRelayPreference !== undefined) {
          const matchPref = this.options.matchesRelayPreference;
          return list.filter((ep: RelayEndpoint): boolean => matchPref(ep.origin, relay));
        }
        return list;
      };

      const worthMovingFirst = (list: RelayEndpoint[]): RelayEndpoint[] => {
        const beating = options.beating;
        const times = this.pathTimes;
        if (beating === undefined || times === undefined) {
          return list;
        }
        const worthMoving: RelayEndpoint[] = [];
        const rest: RelayEndpoint[] = [];
        for (let i = 0; i < list.length; i++) {
          const ep = list[i];
          const path: PathRef = { key: `relay ${ep.origin}`, relay: true, penaltyMs: ep.penaltyMs };
          if (ep.rttMs !== undefined && times.isWorthMoving(path, ep.rttMs, beating)) {
            ep.isWorthMoving = true;
            worthMoving.push(ep);
          } else {
            rest.push(ep);
          }
        }
        return worthMoving.concat(rest);
      };

      const ranked = (includeOfficial: boolean): RelayEndpoint[] =>
        worthMovingFirst(filterPreferred(buildTargets(includeOfficial)));
      const race = new CancelController();
      const detach = signal.onCancel((): void => race.abort());
      const prepare = async (request: Promise<string | null>): Promise<string | null> => {
        this.onTokenWait?.(true);
        try {
          const token = await waitForRelayToken(request, this.pairing ? timeout() : 60000, race.signal);
          if (race.signal.aborted || !allowed() || timeout() === 0) return null;
          return token;
        } finally {
          this.onTokenWait?.(false);
        }
      };

      const dialMode: RelayRoutingMode = options.preferredOnly === true ? 'auto' : effective.mode;
      let rejectedToken: string | undefined;
      let sameLogin: (() => boolean) | undefined;
      const runDial = (list: RelayEndpoint[], currentToken: string | null,
        limit: number = timeout()): Promise<RelayDialResult> => {
        const sent = new Map<RelayEndpoint, SponsorNode>();
        const check = currentToken === null ? undefined : this.options.relayCredentialCheck?.(currentToken);
        const grants = currentToken === null ? undefined : new RelayDialCredentials(currentToken, check);
        return dialRelays({
          endpoints: list,
          timeoutMs: limit,
          staggerMs: RELAY_STAGGER_MS,
          mode: dialMode,
          tierStaggerMs: PRIORITY_TIER_STAGGER_MS,
          isCoolingDown: this.pathTimes !== undefined
            ? (origin: string): boolean => this.pathTimes!.isCoolingDown(`relay ${origin}`)
            : undefined,
          signal: race.signal,
          timedOut: (): boolean => this.attemptTimedOut,
          credentialRefused: (target: RelayEndpoint): void => {
            grants?.refuse(target);
            rejectedToken = grants?.rejected;
            sameLogin = check?.sameLogin;
          },
          open: (target: RelayEndpoint, attemptSignal: CancelSignal): Promise<FrameTransport> => {
            // Strict zero-token-leakage invariant: own relays NEVER receive Kettu tokens.
            const sendsTok = target.own !== true && target.sendsToken;
            if (sendsTok && !allowed()) throw new RelayDialCancelledError();
            if (target.node !== undefined) return this.dialSponsor(target, relay.id, timeout(), attemptSignal, sent);
            const canSend = (): boolean => !sendsTok || (allowed() && currentToken !== null &&
              (target.origin === RELAY_URL || fetchToken !== this.options.getMainRelayToken) &&
              (!target.pin || this.options.getRelayPin?.(target.origin) === target.pin) &&
              !ownByUrl.has(target.origin) && grants !== undefined && grants.value(target) !== null);
            if (!canSend()) throw new RelayDialCancelledError();
            if (!sendsTok && this.options.ownRelayAccess) {
              return dialOwnRelay(this.options.ownRelayAccess, this.dialer, target.origin, relay.id,
                (origin: string): void => this.relayDrained(origin, false), target.pin ?? undefined,
                { timeoutMs: timeout(), signal: attemptSignal });
            }
            return this.dialer.dialRelay(
              target.origin,
              relay.id,
              sendsTok ? currentToken : null,
              (origin: string): void => this.relayDrained(origin, sendsTok),
              sendsTok ? undefined : (target.pin ?? undefined),
              {
                timeoutMs: Math.min(limit, timeout()),
                signal: attemptSignal,
                canSend,
                credential: sendsTok && grants ? (): string | null => grants.value(target) : undefined,
                officialPin: sendsTok ? (target.pin ?? undefined) : undefined,
              },
            );
          },
          attempted: (origin: string, attempt: RelayAttempt, target: RelayEndpoint): void => {
            this.relayAttempted(origin, attempt, target.own === true ? false : target.sendsToken,
              attempt === 'refusedNodeToken' ? sent.get(target) : undefined);
          },
        });
      };

      const readyWithoutMain = (): RelayEndpoint[] => {
        if (allowed() && this.options.getSponsorNode) {
          const ready = ranked(true).filter(ep => !ep.sendsToken ||
            (ep.node !== undefined && this.options.getSponsorNode?.(ep.origin)?.independent === true));
          if (ready.some(ep => ep.node !== undefined)) return ready;
        }
        return ranked(false);
      };
      const independent = (ready: RelayEndpoint[], request: Promise<string | null>): Promise<RelayDialResult> => {
        // Only pairing counts the initial credential wait against the connection budget.
        const end = this.pairing ? deadline : Date.now() + options.timeoutMs;
        const remaining = (): number => Math.max(0, end - Date.now());
        // Give independent nodes the first try. Start main immediately on failure,
        // or after a stagger if silent, leaving at least half the round to connect.
        const early = runDial(ready, null);
        const fallback = async (): Promise<RelayDialResult> => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const delay = Math.min(RELAY_STAGGER_MS, Math.floor(remaining() / 2));
            const elapsed = new Promise<null>(resolve => {
              timer = setTimeout((): void => resolve(null), delay);
            });
            if ((await Promise.race([early, elapsed]))?.kind === 'joined') return { kind: 'unreachable' };
          } finally {
            clearTimeout(timer);
          }
          if (!allowed() || race.signal.aborted || !remaining()) return { kind: 'unreachable' };
          const main = ranked(true).filter(ep => ep.sendsToken && ep.origin === RELAY_URL);
          const access = main.length ? await waitForRelayToken(request, remaining(), race.signal) : null;
          if (!access || !allowed() || race.signal.aborted || !remaining()) return { kind: 'unreachable' };
          return runDial(main, access, remaining());
        };
        return firstRelayJoined(early, fallback());
      };
      const official = async (request: Promise<string | null>, started: RelayEndpoint[],
        nodesReady: Promise<null>): Promise<RelayDialResult> => {
        const split = started.length > 0;
        const untried = (ep: RelayEndpoint): boolean => !started.some(early => early.origin === ep.origin);
        const missingCredential = (): RelayDialResult => {
          const account = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
          if (account && allowed() && !split && !race.signal.aborted && !this.pairing && !ranked(false).length) {
            throw new AccountUnreachableError('Account service unreachable');
          }
          return { kind: 'unreachable' };
        };
        const targets = (): RelayEndpoint[] => {
          const list = ranked(allowed());
          return split ? list.filter(ep => ep.sendsToken && untried(ep)) : list;
        };
        let token = await prepare(Promise.race([nodesReady, request]));
        if (token === null) {
          if (race.signal.aborted || timeout() === 0) return { kind: 'unreachable' };
          const ready = readyWithoutMain().filter(untried);
          if (ready.some(ep => ep.node !== undefined)) return independent(ready, request);
          if (ready.length) return runDial(ready, null);
          if (split) return { kind: 'unreachable' };
          if (this.options.getAccount && !this.options.getAccount()) {
            throw new Error('Signed out of Yuyu Code account');
          }
          return missingCredential();
        }
        let result = await runDial(targets(), token);
        if ((result.kind === 'forbidden' || result.kind === 'unauthorized') && token && fetchToken && allowed()) {
          if (sameLogin?.() === false) return { kind: 'unreachable' };
          const fresh = await prepare(fetchToken(rejectedToken ?? token));
          if (sameLogin?.() === false) return { kind: 'unreachable' };
          if (fresh === null) return missingCredential();
          if (fresh !== (rejectedToken ?? token)) {
            token = fresh;
            result = await runDial(targets(), token);
          }
        }
        while (result.kind === 'joined' && result.endpoint.node !== undefined &&
          this.options.isRelayBarred?.(result.relay) === true) {
          result.transport.close();
          result = await runDial(targets(), token);
        }
        return result;
      };

      let result: RelayDialResult;
      try {
        if (!hasOfficial || !fetchToken) {
          const ready = readyWithoutMain();
          if (!ready.length) return null;
          result = await runDial(ready, null);
        } else {
          // A vault read can make a sponsor usable while main is still waiting for OAuth.
          // Only wake this dial if the restored node actually serves this computer.
          let notify: (() => void) | undefined;
          const nodesReady = new Promise<null>((resolve): void => {
            notify = (): void => {
              if (!race.signal.aborted && readyWithoutMain().some(ep => ep.node !== undefined)) resolve(null);
            };
          });
          const request = this.options.prepareRelayToken
            ? this.options.prepareRelayToken(undefined, notify) : fetchToken();
          // Keep the mixed ranking when a token is in hand. Other credentials can
          // already be used if the main lookup is still pending on the next microtask.
          const pending = (owns.length > 0 || this.options.resolveRelayTargets !== undefined) &&
            await Promise.race([request, Promise.resolve(undefined)]).catch(() => null) === undefined;
          const ready = pending || this.options.getSponsorNode ? readyWithoutMain() : [];
          if (ready.some(ep => ep.node !== undefined)) {
            result = await independent(ready, request);
          } else {
            result = pending && ready.length
              ? await firstRelayJoined(runDial(ready, null), official(request, ready, nodesReady))
              : await official(request, [], nodesReady);
          }
        }
      } finally {
        detach();
        race.abort();
      }
      if (result.kind === 'joined') {
        const joinedTransport = result.transport;
        const route: HostRoute = {
          key: `relay ${result.relay}`,
          kind: 'relay',
          delay: 0,
          origin: result.relay,
          sendsToken: result.endpoint.sendsToken,
          dial: (): Promise<FrameTransport> => Promise.resolve(joinedTransport),
        };
        return { route, transport: joinedTransport };
      }
      if (result.kind === 'offline') throw new HostClosedError('offline');
      if (result.kind === 'forbidden') {
        throw new HostClosedError('forbidden');
      }
      if (result.kind === 'unauthorized') throw new HostClosedError('unauthorized');
      if (result.kind === 'refused') throw new HostClosedError(result.reason);
      throw new Error('Relay unreachable');
    }

    // Legacy compatibility path (used when tests provide resolveRelayEndpoints / getRelayToken only).
    let relayRoutes = this.routes(endpoint, false).filter((route: HostRoute): boolean =>
      route.kind === 'relay' && !excluded(route.origin ?? ''));
    if (options.preferredOnly === true) {
      if (options.preferredOrigin !== undefined) {
        const wanted = options.preferredOrigin;
        relayRoutes = relayRoutes.filter((route: HostRoute): boolean => route.origin === wanted);
      } else if (this.options.matchesRelayPreference !== undefined) {
        const matchPref = this.options.matchesRelayPreference;
        relayRoutes = relayRoutes.filter((route: HostRoute): boolean =>
          route.origin !== undefined && matchPref(route.origin, relay));
      }
    }
    if (relayRoutes.length === 0) {
      return null;
    }
    if (options.preferredOnly !== true && effective.mode !== 'priority' && relayRoutes.length > 1 && this.pathTimes !== undefined) {
      relayRoutes = this.sortFallbackRoutes(relayRoutes);
    }
    return this.dialLegacyRelays(relayRoutes, options.timeoutMs, signal, options.preferredOnly === true ? 'auto' : effective.mode, effective.order, ownByUrl);
  }

  /** Dials a sponsor node with what it may have by now, if anything: the token that names it. */
  private async dialSponsor(target: RelayEndpoint, relayId: string, timeoutMs: number,
    signal: CancelSignal, sent: Map<RelayEndpoint, SponsorNode>): Promise<FrameTransport> {
    const node = this.options.getSponsorNode?.(target.origin) ?? null;
    if (node === null || node.id !== target.node || relayTokenNode(node.token) !== node.id) {
      throw new RelayDialCancelledError();
    }
    sent.set(target, node);
    const liveNode = (): SponsorNode | null => {
      const live = this.options.getSponsorNode?.(target.origin);
      if (this.options.isOfficialRelayAllowed?.() === false || node.refused?.() === true ||
        !live || live.id !== node.id || live.pin !== node.pin || live.sessionGeneration !== node.sessionGeneration ||
        relayTokenNode(live.token) !== live.id) return null;
      return live;
    };
    const transport = await this.dialer.dialRelay(target.origin, relayId, node.token,
      (origin: string): void => this.relayDrained(origin, true), undefined,
      { timeoutMs, signal, sponsor: { id: node.id, pin: node.pin },
        canSend: (): boolean => liveNode() !== null,
        credential: (): string | null => {
          const live = liveNode();
          if (live) sent.set(target, live);
          return live?.token ?? null;
        } });
    // A node can join before the main lookup returns, including while the user disables it.
    const used = sent.get(target) ?? node;
    const route = this.options.getSponsorNode?.(target.origin);
    if (this.options.isRelayBarred?.(target.origin) === true || this.options.isOfficialRelayAllowed?.() === false ||
      used.refused?.() === true || !route || route.id !== used.id || route.pin !== used.pin ||
      route.sessionGeneration !== used.sessionGeneration) {
      transport.close();
      throw new RelayDialCancelledError();
    }
    return transport;
  }

  private sortFallbackEndpoints(list: RelayEndpoint[]): RelayEndpoint[] {
    if (this.pathTimes === undefined || list.length <= 1) {
      return list;
    }
    const times = this.pathTimes;
    const entries: FallbackEndpointEntry[] = list.map((endpoint: RelayEndpoint, order: number): FallbackEndpointEntry => {
      const key = `relay ${endpoint.origin}`;
      return {
        endpoint,
        cooling: times.isCoolingDown(key),
        penalty: failurePenalty(times.recentFailureCount(key)),
        order,
      };
    });
    entries.sort((a: FallbackEndpointEntry, b: FallbackEndpointEntry): number => {
      if (a.cooling !== b.cooling) {
        return a.cooling ? 1 : -1;
      }
      if (a.penalty !== b.penalty) {
        return a.penalty - b.penalty;
      }
      return a.order - b.order;
    });
    return entries.map((entry: FallbackEndpointEntry): RelayEndpoint => entry.endpoint);
  }

  private sortFallbackRoutes(list: HostRoute[]): HostRoute[] {
    if (this.pathTimes === undefined || list.length <= 1) {
      return list;
    }
    const times = this.pathTimes;
    const entries: FallbackRouteEntry[] = list.map((route: HostRoute, order: number): FallbackRouteEntry => ({
      route,
      cooling: times.isCoolingDown(route.key),
      penalty: failurePenalty(times.recentFailureCount(route.key)),
      order,
    }));
    entries.sort((a: FallbackRouteEntry, b: FallbackRouteEntry): number => {
      if (a.cooling !== b.cooling) {
        return a.cooling ? 1 : -1;
      }
      if (a.penalty !== b.penalty) {
        return a.penalty - b.penalty;
      }
      return a.order - b.order;
    });
    return entries.map((entry: FallbackRouteEntry): HostRoute => entry.route);
  }

  /** Staggered relay dial over legacy HostRoute[] (immediate failover on error, 2s/1.8s stagger on pending). */
  private async dialLegacyRelays(
    routes: HostRoute[],
    timeoutMs: number,
    signal: CancelSignal,
    mode: RelayRoutingMode = 'auto',
    order: ReadonlyArray<string> = [],
    ownByUrl?: Map<string, OwnRelayEndpoint>,
  ): Promise<JoinedRoute> {
    const byOrigin: Map<string, HostRoute> = new Map();
    const endpoints: RelayEndpoint[] = [];
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const origin = route.origin ?? route.key;
      if (byOrigin.has(origin)) continue;
      byOrigin.set(origin, route);
      const isOwnEp = route.sendsToken !== true || (ownByUrl !== undefined && ownByUrl.has(origin));
      const group: RelayGroup | 'main' = origin === RELAY_URL
        ? 'main'
        : (this.options.getRelayGroup !== undefined ? this.options.getRelayGroup(origin) : 'community');
      const tier = mode === 'priority' ? relaySlotTierIndex(origin, isOwnEp, group, order) : undefined;
      endpoints.push({
        origin,
        pin: null,
        sendsToken: isOwnEp ? false : true,
        own: isOwnEp ? true : undefined,
        tier,
      });
    }
    const result = await dialRelays({
      endpoints,
      timeoutMs,
      staggerMs: RELAY_STAGGER_MS,
      mode,
      tierStaggerMs: PRIORITY_TIER_STAGGER_MS,
      isCoolingDown: this.pathTimes !== undefined
        ? (origin: string): boolean => this.pathTimes!.isCoolingDown(`relay ${origin}`)
        : undefined,
      signal,
      timedOut: (): boolean => this.attemptTimedOut,
      open: (endpoint: RelayEndpoint, attemptSignal: CancelSignal): Promise<FrameTransport> => {
        const route = byOrigin.get(endpoint.origin);
        if (route === undefined) return Promise.reject(new Error('Unknown relay route'));
        return route.dial(attemptSignal, timeoutMs);
      },
      attempted: (origin: string, attempt: RelayAttempt, endpoint: RelayEndpoint): void => {
        this.relayAttempted(origin, attempt, endpoint.sendsToken);
      },
    });
    if (result.kind === 'joined') {
      const route = byOrigin.get(result.relay) as HostRoute;
      return { route, transport: result.transport };
    }
    if (result.kind === 'offline') throw new HostClosedError('offline');
    if (result.kind === 'forbidden') throw new HostClosedError('forbidden');
    if (result.kind === 'unauthorized') throw new HostClosedError('unauthorized');
    if (result.kind === 'refused') throw new HostClosedError(result.reason);
    throw new Error('Relay unreachable');
  }

  /** A relay's try ended. One that did not reach it is its failure, unless this device left meanwhile. */
  private relayAttempted(origin: string, attempt: RelayAttempt, sendsToken: boolean, sent?: SponsorNode): void {
    if (attempt === 'unreachable') {
      if (this.callbacks.hasLeft?.(this.answeredAt) === true) return;
      this.callbacks.onRelayDialUnreachable?.(origin, sendsToken);
    }
    if (sendsToken) {
      this.options.onRelayAttempted?.(origin, attempt, sent);
    }
  }

  async connectPrepared(options: ConnectionOptions): Promise<PairedHost> {
    if (this.prepared === null || this.endpoint === null) throw new Error('Path is not prepared');
    this.resume = options.resume;
    this.nextStream = options.nextUploadStream ?? 1;
    this.holdAfterWelcome = options.holdMessages ?? false;
    this.aside = options.standby === 'join';
    const host = await this.greet(this.endpoint, this.prepared, options.standby);
    this.probeOrigin = undefined;
    return host;
  }

  private async open(endpoint: PairedHost, key: X25519KeyPair, secret?: Uint8Array,
    cellularOnly: boolean = false, attemptTimeoutMs: number = 10000): Promise<PairedHost> {
    if (this.started) throw new Error('Connection has already been started');
    this.started = true;
    this.pairing = secret !== undefined;
    try {
      const publicKey = decodeBase64Url(endpoint.hostKey);
      if (publicKey === null || publicKey.length !== 32) throw new Error('Invalid host public key');
      const directRoutes = this.routes(endpoint, cellularOnly).filter((route: HostRoute): boolean => route.kind === 'direct');
      const hasRelay = endpoint.relay !== undefined;
      const noRoute = new Error('No reachable host routes');
      if (directRoutes.length === 0 && !hasRelay) throw noRoute;
      const deadline = Date.now() + attemptTimeoutMs;
      const selected = await this.selectRoute(endpoint, directRoutes, hasRelay, key, publicKey, noRoute,
        attemptTimeoutMs, secret);
      // A direct winner still owes its welcome within the original round.
      let directTimer: ReturnType<typeof setTimeout> | undefined;
      if (selected.kind === 'direct' && hasRelay && this.onTokenWait) {
        directTimer = setTimeout((): void => this.disconnect(new Error('Connection attempt timed out')),
          Math.max(0, deadline - Date.now()));
      }
      try {
        return await this.greet(endpoint, selected);
      } finally {
        clearTimeout(directTimer);
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('Host connection failed');
      this.disconnect(failure);
      throw failure;
    }
  }

  /** Only authenticated candidates can enter this phase. The same reader continues after hello. */
  async openTrial(): Promise<void> {
    if (this.prepared === null || this.endpoint === null || this.channel !== null) {
      throw new Error('Path is not prepared');
    }
    const channel = await this.attach(this.endpoint, this.prepared);
    this.beforeHello = true;
    void this.serve(this.prepared.reader, channel);
  }

  private async attach(endpoint: PairedHost, selected: AuthenticatedRoute): Promise<EncryptedChannel> {
    if (this.ended !== null) throw this.ended;
    this.pathKey = selected.key;
    this.address = selected.address;
    this.origin = selected.origin;
    this.routeKind = selected.kind;
    this.routeSendsToken = selected.sendsToken;
    this.roundTrip = selected.rtt;
    if (selected.kind === 'relay') {
      const group = selected.origin === RELAY_URL ? 'main' :
        selected.origin ? this.options.getRelayGroup?.(selected.origin) : undefined;
      this.sharedRelay = this.isOwnRelay || (group !== 'main' && group !== 'official');
    }
    const reader = selected.reader;
    const handshake = selected.handshake;
    const reached: PairedHost = {
      id: endpoint.id, hostKey: endpoint.hostKey, name: endpoint.name, platform: endpoint.platform,
      version: endpoint.version, route: selected.kind, addresses: endpoint.addresses, relay: endpoint.relay,
    };
    if (selected.kind === 'relay' && selected.origin !== undefined) {
      reached.lastRelay = selected.origin;
      reached.lastRelayOwn = selected.sendsToken === false;
    }
    if (endpoint.relayPreference !== undefined && endpoint.relayPreference !== 'follow') {
      reached.relayPreference = endpoint.relayPreference;
    }
    if (endpoint.localName !== undefined) {
      reached.localName = endpoint.localName;
    }
    this.endpoint = reached;
    const ciphers = await handshake.split();
    if (this.ended !== null) throw this.ended;
    if (reader.transport.relayCurrent?.() === false) throw new RelayDialCancelledError();
    const channel = new EncryptedChannel(ciphers, {
      write: (frame: Uint8Array): Promise<void> => {
        if (this.ended !== null) return Promise.reject(this.ended);
        return reader.transport.send(frame);
      },
      message: (message: ChannelMessage): void | Promise<void> => this.receive(message, reached),
      part: (): void => { this.heard(); this.pings?.hold(); },
      end: (error: Error): void => this.disconnect(error),
    }, { compression: this.compression });
    this.channel = channel;
    return channel;
  }

  private async greet(endpoint: PairedHost, selected: AuthenticatedRoute,
    standby?: 'keep' | 'join'): Promise<PairedHost> {
    try {
      const fromTrial = this.beforeHello;
      const channel = this.channel ?? await this.attach(endpoint, selected);
      const handshake = selected.handshake;
      const account = this.options.getAccount === undefined ? this.options.account : this.options.getAccount();
      this.sentLogin = account;
      const hello = buildHarmonyHello(this.options.appVersion, this.options.osVersion,
        this.pairing ? this.options.device : undefined, account,
        this.pairing ? this.helloFeatures.concat(ROLLBACK_FEATURE) :
          this.helloFeatures.filter(feature => feature !== ROLLBACK_FEATURE));
      if (this.resume !== undefined) {
        hello.resume = this.resume;
        if (standby !== undefined) {
          hello.standby = standby;
        }
      }
      const code = this.pairing ? await linkPairingCode(handshake.handshakeHash) : null;
      if (this.ended !== null) throw this.ended;
      if (this.pairing && this.beforePairingHello) {
        await this.beforePairingHello();
        if (this.ended !== null) throw this.ended;
      }
      if (!this.relayCurrent) throw new RelayDialCancelledError();
      const ready = this.waitForWelcome();
      this.beforeHello = false;
      this.awaitingPairing = this.pairing && !fromTrial;
      if (!fromTrial) void this.serve(selected.reader, channel);
      void channel.send({ kind: 'json', value: hello }).then((): void => {
        if (!this.relayCurrent) this.disconnect(new RelayDialCancelledError());
        if (code !== null && this.ended === null) {
          this.codeShown = true;
          this.callbacks.onVerificationCode(code);
        }
      }).catch((error: Error): void => this.disconnect(error));
      return await ready;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('Host connection failed');
      this.disconnect(failure);
      throw failure;
    }
  }

  private waitForWelcome(): Promise<PairedHost> {
    return new Promise<PairedHost>((resolve, reject): void => {
      const timer = setTimeout((): void => this.disconnect(new Error('Host response timed out')),
        this.pairing ? 300000 : 10000);
      this.resolveWelcome = (host: PairedHost): void => { clearTimeout(timer); resolve(host); };
      this.rejectWelcome = (error: Error): void => { clearTimeout(timer); reject(error); };
    });
  }

  /** Races all direct LAN addresses in parallel against one staggered relay dial -> 1 Noise handshake,
   * closing all losing direct and relay sockets as soon as the first path authenticates. */
  private selectRoute(
    endpoint: PairedHost,
    directRoutes: HostRoute[],
    hasRelay: boolean,
    key: X25519KeyPair,
    publicKey: Uint8Array,
    noRoute: Error,
    attemptTimeoutMs: number,
    secret?: Uint8Array,
  ): Promise<AuthenticatedRoute> {
    return new Promise<AuthenticatedRoute>((resolve, reject): void => {
      const roundCancel = new CancelController();
      const unsubDisconnect = this.dialCancel.signal.onCancel((): void => roundCancel.abort());
      const direct = new CancelController();
      roundCancel.signal.onCancel((): void => direct.abort());
      let settled = false;
      let directRemaining = directRoutes.length;
      let totalRemaining = directRoutes.length + (hasRelay ? 1 : 0);
      let relayStarted = false;
      let relayDelayTimer: ReturnType<typeof setTimeout> | undefined;
      let relayFailure: Error | undefined;
      let lastFailure: Error = noRoute;

      const finishReject = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(relayDelayTimer);
        unsubDisconnect();
        roundCancel.abort();
        this.rejectRoutes = null;
        reject(error);
      };

      const finishResolve = (result: AuthenticatedRoute): void => {
        if (settled || this.ended !== null || this.reader !== null) {
          result.reader.end(this.ended ?? new Error('Another route connected'));
          return;
        }
        // Reject only this contender. The direct route may still be authenticating.
        if (result.reader.transport.relayCurrent?.() === false) {
          const error = new RelayDialCancelledError();
          result.reader.end(error);
          throw error;
        }
        settled = true;
        clearTimeout(relayDelayTimer);
        unsubDisconnect();
        this.reader = result.reader;
        roundCancel.abort();
        for (const candidate of this.candidates) {
          if (candidate !== this.reader) candidate.end(new Error('Another route connected'));
        }
        this.candidates.clear();
        for (const timer of this.routeTimers) clearTimeout(timer);
        this.routeTimers = [];
        this.rejectRoutes = null;
        resolve(result);
      };

      this.rejectRoutes = (error: Error): void => finishReject(error);

      const maybeExhausted = (): void => {
        if (settled || totalRemaining > 0) return;
        finishReject(this.ended ?? relayFailure ?? lastFailure);
      };

      const startRelay = (): void => {
        if (settled || relayStarted || !hasRelay) return;
        relayStarted = true;
        clearTimeout(relayDelayTimer);
        void this.openRelayTransport(endpoint, { timeoutMs: attemptTimeoutMs }, roundCancel.signal)
          .then((joined: JoinedRoute | null): Promise<AuthenticatedRoute> => {
            if (joined === null) {
              throw noRoute;
            }
            return this.authenticateRoute(joined.route, key, publicKey, secret, joined.transport, roundCancel.signal);
          })
          .then((result: AuthenticatedRoute): void => finishResolve(result))
          .catch((error: Error): void => {
            if (error instanceof HostClosedError || error instanceof AccountUnreachableError) {
              relayFailure = error;
            } else if (error !== noRoute || directRoutes.length === 0) {
              lastFailure = error;
            }
            totalRemaining -= 1;
            maybeExhausted();
          });
      };

      if (directRoutes.length && hasRelay) {
        this.routeTimers.push(setTimeout((): void => {
          direct.abort();
          totalRemaining -= directRemaining;
          directRemaining = 0;
          maybeExhausted();
        }, attemptTimeoutMs));
      }
      for (let i = 0; i < directRoutes.length; i++) {
        const route = directRoutes[i];
        void this.authenticateRoute(route, key, publicKey, secret, undefined, direct.signal)
          .then((result: AuthenticatedRoute): void => finishResolve(result))
          .catch((error: Error): void => {
            if (direct.signal.aborted) return;
            if (lastFailure === noRoute || !(error instanceof RelayDialCancelledError)) {
              lastFailure = error;
            }
            directRemaining -= 1;
            totalRemaining -= 1;
            if (directRemaining === 0 && hasRelay && !relayStarted) {
              // All direct LAN attempts failed fast: start relay immediately.
              startRelay();
            }
            maybeExhausted();
          });
      }

      if (hasRelay) {
        if (secret !== undefined && directRoutes.length > 0) {
          // Link pairing gives direct LAN a brief 250ms head start so same-network pairing avoids
          // touching the relay or requesting tokens, while off-LAN pairing starts relay quickly.
          relayDelayTimer = setTimeout(startRelay, 250);
          this.routeTimers.push(relayDelayTimer);
        } else {
          startRelay();
        }
      }
    });
  }

  private async authenticateRoute(route: HostRoute, key: X25519KeyPair, publicKey: Uint8Array,
    secret?: Uint8Array, joined?: FrameTransport, signal?: CancelSignal): Promise<AuthenticatedRoute> {
    const transport = joined ?? await route.dial(signal, 6000);
    if (this.ended !== null || this.reader !== null || signal?.aborted || transport.relayCurrent?.() === false) {
      transport.close();
      throw this.ended ?? new Error('Another route connected');
    }
    const reader = new FrameReader(transport);
    this.candidates.add(reader);
    const remove = signal?.onCancel((): void => {
      if (this.reader !== reader) reader.end(new RelayDialCancelledError());
    });
    try {
      const handshake = await NoiseHandshake.create({
        pattern: secret === undefined ? 'IK' : 'IKpsk1', role: 'initiator',
        staticKey: key, remoteStaticKey: publicKey, psk: secret,
      });
      const started = Date.now();
      const first = await handshake.writeMessage();
      if (this.ended !== null || signal?.aborted) throw new RelayDialCancelledError();
      await transport.send(first);
      await handshake.readMessage(await reader.receive(10000));
      if (signal?.aborted || transport.relayCurrent?.() === false) throw new RelayDialCancelledError();
      return { key: route.key, rtt: Date.now() - started, kind: route.kind, address: route.address,
        origin: route.origin, sendsToken: route.sendsToken, reader, handshake };
    } catch (error) {
      this.candidates.delete(reader);
      const failure = error instanceof Error ? error : new Error('Host handshake failed');
      reader.end(failure);
      if (joined !== undefined && route.kind === 'relay' && this.ended === null &&
        this.reader === null && !signal?.aborted) {
        this.callbacks.onPathFailed?.(route.key, route.origin);
      }
      throw failure;
    } finally {
      remove?.();
    }
  }

  private async serve(reader: FrameReader, channel: EncryptedChannel): Promise<void> {
    try {
      while (this.ended === null) {
        // Pairing waits for the owner to compare the code at the computer, which takes as long
        // as it takes; the code itself expires after five minutes there, so the host closes first.
        const frame = await reader.receive(this.online ? undefined : this.pairing ? 300000 : 10000);
        if (this.held) await new Promise<void>((resolve): void => { this.resumeRead = resolve; });
        if (this.ended !== null) break;
        this.incomingBytes += frame.byteLength;
        await channel.receive(frame);
      }
    } catch (error) {
      this.disconnect(error instanceof Error ? error : new Error('Host receive failed'));
    }
  }

  /** Ordinary traffic and fragments prove liveness. A trial never acknowledges a heartbeat. */
  private heard(): void {
    this.lastRead = Date.now();
    if (this.pingAnsweredAt === 0) this.pingAnsweredAt = this.lastRead;
    this.framePingAt = this.pingAt;
    this.pingAt = 0;
    this.pingEarlyCompared = false;
    this.scheduleHeartbeat();
  }

  private receive(message: ChannelMessage, endpoint: PairedHost): void | Promise<void> {
    const value = message.kind === 'json' ? objectValue(message.value) : null;
    if (value?.type === 'pong' && typeof value.pad === 'string' && this.padded.receive(value.pad)) return;
    if (this.beforeHello && value?.type !== 'closing') throw new Error('Unexpected message before hello');
    this.heard();
    if (this.held) { this.heldMessage = message; return; }
    if (message.kind === 'bytes') {
      this.pings?.hold();
      if (!this.online || this.aside || this.promoting) return;
      const writing = this.downloads.append(message.stream, message.data);
      if (writing) return writing.then((): void => {
        if (this.ended === null && !this.aside) this.countReceived();
      });
      this.countReceived();
      return;
    }
    if (value === null || typeof value.type !== 'string') throw new Error('Invalid host message');
    if (value.type === 'closing') {
      const reason = typeof value.reason === 'string' ? value.reason : 'unknown';
      if (this.rollbackSent && reason === 'removed') this.resolveCleanup?.('removed');
      if (this.welcome === null && reason === 'rejected') this.awaitingPairing = false;
      this.disconnect(new HostClosedError(reason));
      return;
    }
    if (this.resolveCleanup !== null && value.id === ROLLBACK_ID &&
      (value.type === 'response' || value.type === 'error')) {
      this.resolveCleanup(this.rollbackSent && value.type === 'response' && value.result === 'preserved'
        ? 'preserved' : 'unknown');
      this.disconnect();
      return;
    }
    if (value.type === 'ping') {
      this.pings?.hold();
      void this.control({ type: 'pong' });
      return;
    }
    if (value.type === 'pong') {
      this.answeredAt = this.lastRead;
      this.callbacks.onPong?.();
      if (!this.probes.answered(this.pings)) return;
      const behind = typeof value.behind === 'number' && Number.isFinite(value.behind) && value.behind >= 0
        ? value.behind : undefined;
      if (this.pings !== null) this.pings.pong(this.lastRead, behind);
      else if (this.framePingAt !== 0 && this.incomingBytes - this.pingFrom < LOAD_BYTES) {
        this.callbacks.onRoundTrip?.(this.lastRead - this.framePingAt);
      }
      return;
    }
    if (this.aside) {
      if (value.type === 'standby') {
        this.standing = true;
        this.protocol = Math.max(this.protocol, 3);
        this.online = true;
        this.scheduleHeartbeat();
        this.resolveWelcome?.(endpoint);
        this.resolveWelcome = null;
        this.rejectWelcome = null;
      }
      return;
    }
    if (this.promoting && value.type !== 'welcome') return;
    if (this.welcome === null) {
      this.promoting = false;
      this.welcome = parseHostWelcome(value, endpoint);
      this.offeredRelay = parseHostRelay(value.relay) !== null;
      this.protocol = value.protocol as number;
      if (this.sharedRelay && this.protocol >= 3) this.uploads.enable((): void => { void this.sendProbe(); }, this.options.uploadNow);
      const featureList: string[] = [];
      if (Array.isArray(value.features)) {
        for (let i = 0; i < value.features.length; i++) {
          const item = value.features[i];
          if (typeof item === 'string') featureList.push(item);
        }
      }
      this.hostFeatures = featureList;
      this.hostListEpoch = featureList.includes(LIST_ETAG_FEATURE) && isValidListEpoch(value.listEpoch)
        ? value.listEpoch : undefined;
      if (this.awaitingPairing && this.resume === undefined && value.resumed === undefined &&
        featureList.includes(ROLLBACK_FEATURE)) {
        this.rollbackChannel = this.channel;
      }
      this.bytesSupported = featureList.includes(BYTES_FEATURE);
      this.terminalPermitted = value.terminal === true;
      this.pushPermitted = featureList.includes(PUSH_FEATURE);
      this.accountAttachPermitted = featureList.includes(ACCOUNT_ATTACH_FEATURE);
      if (this.pairing && this.accountAttachPermitted && value.role === 'owner' &&
        value.account === undefined && value.clientId === undefined && value.resumed === undefined) {
        this.daemonInfo = pairingDaemonInfo(objectValue(value.daemon));
      }
      this.loadPermitted = featureList.includes(LOAD_FEATURE);
      this.sessionListDeltaPermitted = featureList.includes(SESSION_LIST_DELTA_FEATURE);
      this.queueReorderPermitted = featureList.includes(QUEUE_REORDER_FEATURE);
      this.standbySupported = this.protocol >= 3 && featureList.includes(STANDBY_FEATURE);
      this.resumeToken = undefined;
      this.received = 0;
      const deviceId = objectValue(value.device)?.id;
      this.deviceId = typeof deviceId === 'string' ? deviceId : '';
      if (this.protocol >= RESUME_VERSION) {
        const token = value.resume;
        if (typeof token === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(token)) this.resumeToken = token;
        const request = objectValue(value.resumed)?.request;
        if (this.resume !== undefined && typeof request === 'number' && Number.isSafeInteger(request) && request >= 0) {
          this.resumedRequest = request;
          this.received = this.resume.received;
        }
      }
      if (this.resumedRequest === undefined) this.nextStream = 1;
      this.finishWelcome();
      return;
    }
    if (!this.online) return;
    if (value.type === 'terminal' && typeof value.allowed === 'boolean') {
      this.terminalPermitted = value.allowed;
      this.callbacks.onReceive(JSON.stringify(value));
      this.countReceived();
      return;
    }
    const placeholders = value.type === 'response' && typeof value.id === 'number' && value.result !== undefined
      ? findStreamPlaceholders(value.result)
      : [];
    if (value.type === 'response.stream' && typeof value.id === 'number') {
      const stream = typeof value.stream === 'number' ? value.stream : -1;
      const size = typeof value.size === 'number' ? value.size : -1;
      const encoding = value.encoding;
      if (this.callbacks.expectsResponse?.(value.id) === false) {
        this.downloads.rejectStream(stream);
      } else if (encoding !== undefined && encoding !== null && encoding !== 'deflate') {
        this.downloads.clearRawResponse(value.id);
        this.downloads.rejectStream(stream);
        this.callbacks.onResponseFailure?.(value.id, 'invalid_message');
      } else {
        this.callbacks.onAnswering?.(value.id);
        const etag = typeof value.etag === 'string' ? value.etag : undefined;
        this.downloads.beginResponse(value.id, stream, size, encoding === 'deflate', etag);
      }
    } else if (value.type === 'response' && typeof value.id === 'number' && placeholders.length > 0) {
      if (this.callbacks.expectsResponse?.(value.id) === false) {
        for (const placeholder of placeholders) this.downloads.rejectStream(placeholder.stream);
      } else {
        this.downloads.beginPlaceholders(value.id, value.result, placeholders);
      }
    } else if ((value.type === 'stream.end' || value.type === 'stream.cancel') &&
      typeof value.stream === 'number' && value.stream % 2 === 0) {
      const errObj = objectValue(value.error);
      const errPayload = value.type === 'stream.cancel' && errObj !== null &&
        typeof errObj.code === 'string' && typeof errObj.message === 'string'
        ? { code: errObj.code, message: errObj.message, data: errObj.data }
        : undefined;
      const done = this.downloads.end(value.stream, value.type === 'stream.end', errPayload);
      return done.then((): void => {
        if (this.ended === null && !this.aside) this.countReceived();
      });
    } else if (value.type === 'stream.cancel') {
      const stream = value.stream;
      const request = typeof stream === 'number' ? this.uploads.refused(stream) : undefined;
      if (request !== undefined) {
        const error = objectValue(value.error) ?? { code: 'cancelled', message: 'Host cancelled upload' };
        this.callbacks.onReceive(JSON.stringify({ type: 'error', id: request, error }));
      }
    } else {
      if (value.type === 'response' || value.type === 'error') {
        if (typeof value.id === 'number') {
          this.downloads.clearRawResponse(value.id);
          this.uploads.answered(value.id);
        }
      }
      this.callbacks.onReceive(JSON.stringify(value));
    }
    this.countReceived();
  }

  private countReceived(): void {
    if (this.protocol >= RESUME_VERSION) {
      this.received++;
      if (++this.unacked >= 32) {
        this.acknowledge();
      } else if (this.ackTimer === undefined) {
        this.ackTimer = setTimeout((): void => this.acknowledge(), 20);
      }
    }
  }

  private finishWelcome(): void {
    if (this.ended !== null || this.welcome === null || (this.pairing && !this.compared) || this.online) return;
    if (!this.relayCurrent) {
      this.disconnect(new RelayDialCancelledError());
      return;
    }
    this.online = true;
    if (this.lastRead === 0) {
      this.lastRead = Date.now();
    }
    this.answeredAt = this.lastRead;
    if (this.holdAfterWelcome) this.hold();
    this.scheduleHeartbeat();
    this.resolveWelcome?.(this.welcome);
    this.resolveWelcome = null;
    this.rejectWelcome = null;
  }

  private nextPingAt(awaitsAnswer: boolean): number {
    const idleAt = this.lastRead + this.keepaliveTimings.quietMs;
    if (!awaitsAnswer) {
      return idleAt;
    }
    const waitQuiet = this.routeKind === 'relay'
      ? this.keepaliveTimings.relayWaitingQuietMs
      : this.keepaliveTimings.waitingQuietMs;
    const base = this.waitingSince !== 0 ? Math.max(this.lastRead, this.waitingSince) : this.lastRead;
    return Math.min(idleAt, base + waitQuiet);
  }

  /** When a ping goes whatever was read; only to time the path a session is on. */
  private nextSteadyAt(): number {
    return this.pings === null || this.pingAnsweredAt === 0
      ? Infinity : this.pingAnsweredAt + this.keepaliveTimings.quietMs;
  }

  private scheduleHeartbeat(): void {
    if (this.pingAt !== 0 || this.pingSending) return;
    clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    if (!this.online || !this.foreground || this.held || this.protocol < 3) return;
    const awaitsAnswer = this.waiting && this.uploads.sending === 0;
    const dueAt = Math.min(this.nextPingAt(awaitsAnswer), this.nextSteadyAt());
    this.heartbeat = setTimeout((): void => {
      const stillWaiting = this.waiting && this.uploads.sending === 0;
      const quietAt = this.nextPingAt(stillWaiting);
      if (this.nextSteadyAt() < quietAt && Date.now() < quietAt) {
        // This one only times the path: the connection is given up for one after a quiet spell alone.
        this.pingAnsweredAt = 0;
        this.pings?.sent();
        this.sendPing();
        this.scheduleHeartbeat();
        return;
      }
      const isRelay = this.routeKind === 'relay';
      const answerMs = stillWaiting
        ? (isRelay ? this.keepaliveTimings.relayWaitingAnswerMs : this.keepaliveTimings.waitingAnswerMs)
        : this.keepaliveTimings.answerMs;
      const earlyMs = stillWaiting && isRelay ? this.keepaliveTimings.relayWaitingEarlyCompareMs : null;
      void this.ping(answerMs, earlyMs, this.pingAnsweredAt === 0);
    }, Math.max(0, dueAt - Date.now()));
  }

  /**
   * Ends the connection unless something comes within `timeout` of a ping that goes now. With
   * `isAsked` the last one does for it too, which still waits for its answer.
   */
  private async ping(timeout: number, earlyCompareMs: number | null, isAsked: boolean): Promise<void> {
    clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
    clearTimeout(this.earlyCompareTimer);
    this.earlyCompareTimer = undefined;
    this.pingEarlyCompared = false;
    this.pingSending = true;
    this.pingFrom = this.incomingBytes;
    this.pingAt = Date.now();
    this.pingAnsweredAt = 0;
    try {
      if (!isAsked) {
        this.pings?.sent();
        await this.sendProbe(this.pings);
      }
    } finally {
      this.pingSending = false;
    }
    if (!this.online || !this.foreground || this.held || this.ended !== null) return;
    if (this.pingAt === 0) {
      this.scheduleHeartbeat();
      return;
    }
    this.pingAt = Date.now();
    if (earlyCompareMs !== null && earlyCompareMs > 0 && earlyCompareMs < timeout) {
      this.earlyCompareTimer = setTimeout((): void => {
        this.earlyCompareTimer = undefined;
        if (!this.online || !this.foreground || this.held || this.ended !== null ||
          this.pingAt === 0 || this.pingEarlyCompared) {
          return;
        }
        this.pingEarlyCompared = true;
        this.callbacks.onEarlyCompare?.();
      }, earlyCompareMs);
    }
    this.heartbeat = setTimeout((): void => {
      clearTimeout(this.earlyCompareTimer);
      this.earlyCompareTimer = undefined;
      this.disconnect(new Error('Host heartbeat timed out'));
    }, timeout);
  }

  private async control(value: object): Promise<void> {
    try {
      await this.channel?.send({ kind: 'json', value }, { priority: 'high' });
    } catch (error) {
      this.disconnect(error instanceof Error ? error : new Error('Host send failed'));
    }
  }

  private acknowledge(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.unacked = 0;
    const ack: AckMessage = { type: 'ack', received: this.received };
    void this.control(ack);
  }
}
