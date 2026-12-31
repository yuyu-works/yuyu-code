import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import { NoiseHandshake } from '../crypto/Noise';
import type { TransportCiphers } from '../crypto/Noise';
import type { X25519KeyPair } from '../crypto/Primitives';
import { EncryptedChannel } from '../protocol/Channel';
import type { ChannelCompression, ChannelMessage } from '../protocol/Channel';
import {
  FrameReader, IDLE_KEEPALIVE_ANSWER_MS, IDLE_KEEPALIVE_QUIET_MS, localAddress, parseHostAddresses, parseHostWelcome,
} from '../protocol/HostConnection';
import type { PairedHost } from '../protocol/HostConnection';
import { BYTES_FEATURE, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from '../protocol/ProtocolTypes';
import { hostOwnRelays, parseHostRelay, RELAY_URL } from '../protocol/Relay';
import type { RelayEndpoint } from '../protocol/RelayDial';
import { CancelController } from '../transport/Transport';
import type { CancelSignal, FrameTransport, TransportDialer } from '../transport/Transport';
import { COMPUTER_LIVE_FEATURE, DATA_LANE_FEATURE, DATA_LANE_IDLE_MS } from './DataLane';
import type { LaneTarget } from './DataLane';
import { RD_PLUGIN_ID, RD_RELAY_FEATURE, RdDenied, RdSession } from './RdRelay';
import type { RdNode } from '../protocol/RdCatalog';
import type { NodeEnd, RdControl, RdFailure, RdRequest } from './RdRelay';
import { raceViewer } from './ViewerDial';
import type { ViewerTrace } from './ViewerTrace';
import type { ViewerAttempt } from './ViewerDial';
import { StreamMux } from './StreamMux';
import type { MuxStream, OpenStreamOptions } from './StreamMux';
import { P2P_DATA_FEATURE, P2P_OPEN_TIMEOUT_MS, P2pPunchError } from './P2PProtocol';
import type { P2pFailureReason } from './P2PProtocol';

export type DirectFailure = 'noAddresses' | 'cellular' | 'localNetworkDenied' | 'unreachable' | 'timedOut' | 'handshake';
export type PeerFailure = { kind: 'offline' | 'unsupported' | 'handshake' }
  | { kind: 'negotiation'; reason: P2pFailureReason; retryAfterMs?: number; localDiagnosis?: P2pFailureReason };
export type DataLaneRoute = 'direct' | 'p2p' | 'ownRelay' | 'rdRelay';

export class DataLaneFailure extends Error {
  readonly direct?: DirectFailure;
  readonly peer?: PeerFailure;
  readonly relay: 'unavailable' | 'failed' | RdFailure;
  readonly nodeName: string;
  readonly maxStreams: number;
  readonly nodeEnd?: NodeEnd;
  readonly nodeSkipped: boolean;

  constructor(direct: DirectFailure | undefined, peer: PeerFailure | undefined, relay: 'unavailable' | 'failed' | RdFailure,
    nodeName: string = '', maxStreams: number = 0, nodeEnd?: NodeEnd, nodeSkipped: boolean = false) {
    super('No permitted desktop data route connected');
    this.direct = direct;
    this.peer = peer;
    this.relay = relay;
    this.nodeName = nodeName;
    this.maxStreams = maxStreams;
    this.nodeEnd = nodeEnd;
    this.nodeSkipped = nodeSkipped;
  }
}

export class DataLaneCancelled extends Error {}
export class DataLaneForbidden extends Error {}
export class DataLaneUnsupported extends Error {}
export class LocalNetworkDenied extends Error {}
class DialTimeout extends Error {}
class AuthenticationFailed extends Error {}

export interface DataLaneOptions {
  host: PairedHost;
  deviceKey: X25519KeyPair;
  appVersion: string;
  osVersion: string;
  dialer: TransportDialer;
  compression?: ChannelCompression;
  cellularOnly?: boolean;
  // Null denotes an offline control plane. Only advertise peer support after negotiation.
  controlFeatures: readonly string[] | null;
  openPeer?: (signal: CancelSignal, bypassBackoff: boolean) => Promise<FrameTransport>;
  bypassPeerBackoff?: boolean;
  now?: () => number;
  lastRoute?: DataLaneRoute;
  trace?: ViewerTrace;
  relayed?: boolean;
  punchFailed?: boolean;
  notePunch?: (through: boolean) => void;
  selected?: (route: DataLaneRoute) => void;
  canRetryNode?: () => boolean;
  // Already ranked by local policy. Only explicit owner entries also advertised by the host qualify.
  relayTargets?: readonly RelayEndpoint[];
  signal?: CancelSignal;
  rd?: RdControl;
  onStage?: (route: DataLaneRoute, name?: string) => void;
  onEnded?: (error: Error) => void;
  dialTimeoutMs?: number;
  welcomeTimeoutMs?: number;
  idleTimeoutMs?: number;
}

interface ViewerRequest extends RdRequest {
  attach?: (lane: ClientDataLane) => Promise<void>;
}

interface Authenticated {
  reader: FrameReader;
  ciphers: TransportCiphers;
}

type Dial = (signal: CancelSignal) => Promise<FrameTransport>;

function checkCancelled(signal?: CancelSignal): void {
  if (signal?.aborted) throw new DataLaneCancelled();
}

// A deadline owns both the dial and the IK exchange, including transports that finish after cancellation.
function authenticate(dial: Dial, options: DataLaneOptions, key: Uint8Array,
  signal: CancelSignal, timeoutMs: number): Promise<Authenticated> {
  return new Promise<Authenticated>((resolve, reject): void => {
    const attempt = new CancelController();
    let reader: FrameReader | undefined;
    let finished = false;
    let unsubscribe = (): void => {};
    const timer = setTimeout((): void => fail(new DialTimeout()), timeoutMs);
    const finish = (): void => {
      finished = true;
      clearTimeout(timer);
      unsubscribe();
    };
    const fail = (error: Error): void => {
      if (finished) return;
      finish();
      attempt.abort();
      reader?.end(error);
      reject(error);
    };
    unsubscribe = signal.onCancel((): void => fail(new DataLaneCancelled()));
    const run = async (): Promise<void> => {
      if (finished) return;
      const transport = await dial(attempt.signal);
      if (finished) {
        transport.close();
        return;
      }
      reader = new FrameReader(transport);
      if (transport.relayCurrent?.() === false) throw new AuthenticationFailed();
      const hello = await NoiseHandshake.create({
        pattern: 'IK', role: 'initiator', staticKey: options.deviceKey, remoteStaticKey: key,
      });
      const initiation = await hello.writeMessage();
      if (finished) return;
      await transport.send(initiation);
      await hello.readMessage(await reader.receive());
      const ciphers = await hello.split();
      if (finished) return;
      if (transport.relayCurrent?.() === false) throw new AuthenticationFailed();
      finish();
      resolve({ reader, ciphers });
    };
    void run().catch((error: Error): void => fail(reader ? new AuthenticationFailed() : error));
  });
}

function directRace(dials: Dial[], options: DataLaneOptions, key: Uint8Array): Promise<Authenticated> {
  const group = new CancelController();
  return new Promise<Authenticated>((resolve, reject): void => {
    let winner = false;
    let remaining = dials.length;
    let failure: DirectFailure = 'unreachable';
    const cancel = options.signal?.onCancel((): void => group.abort());
    for (const dial of dials) {
      authenticate(dial, options, key, group.signal, options.dialTimeoutMs ?? 6000).then((candidate): void => {
        if (winner || options.signal?.aborted) {
          candidate.reader.end(new DataLaneCancelled());
          if (!winner) reject(new DataLaneCancelled());
          return;
        }
        winner = true;
        cancel?.();
        group.abort();
        resolve(candidate);
      }, (error: Error): void => {
        if (winner) return;
        if (error instanceof LocalNetworkDenied) failure = 'localNetworkDenied';
        else if (failure !== 'localNetworkDenied') {
          if (error instanceof AuthenticationFailed) failure = 'handshake';
          else if (error instanceof DialTimeout && failure !== 'handshake') failure = 'timedOut';
        }
        if (--remaining === 0) {
          cancel?.();
          reject(new DirectDialError(failure));
        }
      });
    }
  });
}

class DirectDialError extends Error {
  readonly reason: DirectFailure;
  constructor(reason: DirectFailure) {
    super(reason);
    this.reason = reason;
  }
}

function ownerDials(options: DataLaneOptions): Dial[] {
  const relay = parseHostRelay(options.host.relay);
  if (!relay || (!relay.own && !relay.owns)) return [];
  const own = hostOwnRelays(relay, RELAY_URL);
  const dials: Dial[] = [];
  for (const target of options.relayTargets ?? []) {
    if (target.own !== true || target.sendsToken !== false) continue;
    const index = own.findIndex(item => item.url === target.origin && (item.pin ?? null) === target.pin);
    if (index < 0) continue;
    const endpoint = own.splice(index, 1)[0];
    dials.push((signal: CancelSignal): Promise<FrameTransport> => options.dialer.dialRelay(
      endpoint.url, relay.id, null, undefined, endpoint.pin, { signal, timeoutMs: options.dialTimeoutMs ?? 6000 },
    ));
  }
  return dials;
}

function checkRetry(error: unknown, signal?: CancelSignal): void {
  checkCancelled(signal);
  if (error instanceof DataLaneForbidden || error instanceof DataLaneCancelled || error instanceof DataLaneUnsupported) {
    throw error;
  }
}

export interface ComputerLiveStreamPair {
  readonly lane: ClientDataLane;
  readonly stream: MuxStream;
}

export interface ComputerLiveDialRequest {
  language?: string;
  consent?: (name: string) => Promise<boolean>;
}

const COMPUTER_LIVE_VIEWER_UUID_RE = /^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;

export class ClientDataLane {
  readonly route: DataLaneRoute;
  readonly nodeName: string;
  private readonly reader: FrameReader;
  private readonly rd?: RdSession;
  get node(): RdNode | undefined { return this.rd?.node; }
  get nodeViewerId(): string | undefined { return this.rd?.binding?.viewerId; }
  private readonly rdFailure?: (reason: RdFailure) => DataLaneFailure;
  private readonly computerLiveViewerId?: string;
  private computerLiveOpened = false;
  private rdStreams = 0;
  private readonly rdPair: MuxStream[] = [];
  private readonly rdOptional = new Set<string>();
  private stopRd?: () => void;
  private readonly channel: EncryptedChannel;
  private readonly mux: StreamMux;
  private readonly idleMs: number;
  private readonly onEnded?: (error: Error) => void;
  private idle?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private ended = false;
  private online = false;
  private mediaAdvertised = false;
  get supportsMedia(): boolean {
    return this.mediaAdvertised && (this.route === 'direct' || this.route === 'p2p');
  }
  private greet?: () => void;
  private rejectGreeting?: (error: Error) => void;

  /** Opens a dedicated data lane and single `computer-live` stream for one subscribed viewer. */
  static async openComputerLive(
    options: DataLaneOptions,
    viewerId: string,
    request?: ComputerLiveDialRequest,
  ): Promise<ComputerLiveStreamPair> {
    checkCancelled(options.signal);
    if (!COMPUTER_LIVE_VIEWER_UUID_RE.test(viewerId)) {
      throw new DataLaneForbidden('Invalid window viewer');
    }
    const rdRequest: RdRequest | undefined = options.rd !== undefined
      ? {
          viewerId,
          purpose: COMPUTER_LIVE_FEATURE,
          language: request?.language,
          consent: request?.consent,
        }
      : undefined;
    const lane = await ClientDataLane.dial(options, rdRequest, viewerId);
    try {
      checkCancelled(options.signal);
      const stream = await lane.openStream(
        { kind: 'core', service: 'computer-live' },
        { meta: { v: 1, viewerId }, signal: options.signal },
      );
      checkCancelled(options.signal);
      if (lane.reader.transport.relayCurrent?.() === false) throw new DataLaneCancelled();
      return { lane, stream };
    } catch (error) {
      lane.close(error instanceof Error ? error : new Error('Window stream failed'));
      throw error;
    }
  }

  static async dial(
    options: DataLaneOptions,
    viewer?: ViewerRequest,
    computerLiveViewerId?: string,
  ): Promise<ClientDataLane> {
    checkCancelled(options.signal);
    const key = decodeBase64Url(options.host.hostKey);
    if (!key || key.length !== 32 || encodeBase64Url(key) !== options.host.id) {
      throw new DataLaneForbidden('Invalid paired host');
    }
    const addresses = parseHostAddresses(options.host.addresses);
    const dials = addresses.filter(a => !options.cellularOnly || !localAddress(a.host))
      .map(a => (signal: CancelSignal): Promise<FrameTransport> => options.dialer.dialDirect(
        a.host, a.port, { signal, timeoutMs: options.dialTimeoutMs ?? 6000 },
      ));
    let direct: DirectFailure | undefined;
    let peer: PeerFailure | undefined;
    const openPeer = options.openPeer;
    const relays = ownerDials(options);
    const ways: DataLaneRoute[] = [];
    if (!viewer?.switchTo) {
      direct = addresses.length === 0 ? 'noAddresses' : 'cellular';
      peer = { kind: options.controlFeatures === null ? 'offline' : 'unsupported' };
      if (dials.length) ways.push('direct');
      else options.trace?.failed('direct', direct);
      if (openPeer && options.controlFeatures?.includes(P2P_DATA_FEATURE)) ways.push('p2p');
      else options.trace?.failed('p2p', peer.kind);
      if (relays.length) ways.push('ownRelay');
    }
    // A missing backup explains the first failure, but cannot veto a reconnect on another route.
    let skipped: RdFailure | undefined;
    if (options.rd && viewer) {
      if (computerLiveViewerId === undefined && options.lastRoute !== 'rdRelay') {
        const reason = options.rd.check();
        if (reason === 'policy' || reason === 'signed-out' || reason === 'host-signed-out' ||
          reason === 'unsupported' || reason === 'no-node') skipped = reason;
      }
      if (skipped) options.trace?.failed('rdRelay', skipped);
      else ways.push('rdRelay');
    }
    let nodeError: DataLaneFailure | undefined;
    const failure = (): DataLaneFailure => new DataLaneFailure(direct, peer,
      skipped ?? nodeError?.relay ?? (viewer?.switchTo ? 'no-node' : relays.length ? 'failed' : 'unavailable'), nodeError?.nodeName,
      nodeError?.maxStreams, nodeError?.nodeEnd, skipped !== undefined);
    const connect = async (way: DataLaneRoute, options: DataLaneOptions,
      path?: ViewerAttempt): Promise<ClientDataLane> => {
      if (way === 'direct') {
        options.onStage?.('direct');
        // A connection can still break during stream setup, after a successful welcome.
        direct = 'handshake';
        try {
          const selected = await directRace(dials, options, key);
          return await ClientDataLane.open(selected, options, 'direct', undefined, undefined, computerLiveViewerId);
        } catch (error) {
          checkRetry(error, options.signal);
          direct = error instanceof DirectDialError ? error.reason : 'handshake';
          options.trace?.failed(way, direct);
        }
      }

      if (way === 'p2p' && openPeer) {
        options.onStage?.('p2p');
        peer = { kind: 'handshake' };
        try {
          const selected = await authenticate(signal => openPeer(signal, options.bypassPeerBackoff === true),
            options, key, options.signal ?? new CancelController().signal, options.dialTimeoutMs ?? P2P_OPEN_TIMEOUT_MS + 6000);
          return await ClientDataLane.open(selected, options, 'p2p', undefined, undefined, computerLiveViewerId);
        } catch (error) {
          checkRetry(error, options.signal);
          if (error instanceof P2pPunchError) {
            peer = { kind: 'negotiation', reason: error.reason, retryAfterMs: error.retryAfterMs,
              localDiagnosis: error.localDiagnosis };
          } else if (error instanceof AuthenticationFailed) peer = { kind: 'handshake' };
          else peer = { kind: 'negotiation', reason: error instanceof DialTimeout ? 'timeout' : 'ice_failed' };
          options.trace?.failed(way, peer.kind === 'negotiation' ? peer.reason : peer.kind);
        }
      }

      if (way === 'ownRelay') options.onStage?.('ownRelay');
      if (way === 'ownRelay') for (const dial of relays) {
        try {
          const selected = await authenticate(dial, options, key,
            options.signal ?? new CancelController().signal, options.dialTimeoutMs ?? 6000);
          return await ClientDataLane.open(selected, options, 'ownRelay', undefined, undefined, computerLiveViewerId);
        } catch (error) {
          checkRetry(error, options.signal);
          options.trace?.failed(way, error instanceof DialTimeout ? 'timeout' : 'handshake');
        }
      }
      if (way === 'rdRelay' && options.rd && viewer) {
        const rd = new RdSession(options.rd);
        const failure = (reason: RdFailure): DataLaneFailure =>
          new DataLaneFailure(direct, peer, reason, rd.name, rd.maxStreams, rd.nodeEnd);
        try {
          if (!options.controlFeatures?.includes(DATA_LANE_FEATURE) ||
            !options.controlFeatures.includes(RD_RELAY_FEATURE) ||
            (viewer.purpose === COMPUTER_LIVE_FEATURE && !options.controlFeatures.includes(COMPUTER_LIVE_FEATURE))) {
            throw new RdDenied('unsupported');
          }
          if (viewer.purpose === COMPUTER_LIVE_FEATURE) options.onStage?.('rdRelay');
          if (path?.retry && viewer.freshId) viewer.viewerId = viewer.freshId();
          const transport = await rd.connect(options.host.relay?.id ?? '', viewer, options.dialer,
            options.signal, options.dialTimeoutMs, path);
          rd.check();
          const selected = await authenticate(async () => transport, options, key, rd.signal,
            options.dialTimeoutMs ?? (path ? 8000 : 6000));
          const lane = await ClientDataLane.open(selected, options, 'rdRelay', rd, failure, computerLiveViewerId);
          rd.check();
          options.onStage?.('rdRelay', rd.name);
          return lane;
        } catch (error) {
          rd.close();
          checkCancelled(options.signal);
          if (error instanceof DataLaneUnsupported || (path && error instanceof DataLaneForbidden)) throw error;
          nodeError = failure(rd.failure ?? (error instanceof RdDenied ? error.reason :
            error instanceof DataLaneForbidden ? 'forbidden' : 'node-failed'));
          options.trace?.failed(way, rd.nodeEnd ?? nodeError.relay);
          if (path && rd.nodeEnd === 'left' && await viewer.hostAnswers?.()) throw new DataLaneForbidden();
        }
      }
      throw failure();
    };
    // A window subscription keeps its original ordered fallback and viewer ID.
    if (computerLiveViewerId !== undefined) {
      for (const way of ways) {
        try { return await connect(way, options); }
        catch (error) { if (!(error instanceof DataLaneFailure)) throw error; }
      }
      throw failure();
    }
    let stage: DataLaneRoute | undefined;
    const show = (route: DataLaneRoute, name?: string): void => {
      stage = route;
      options.onStage?.(route, name);
    };
    const winner = await raceViewer(options, ways, path => {
      const attempt: DataLaneOptions = {
        host: options.host, deviceKey: options.deviceKey, dialer: options.dialer,
        appVersion: options.appVersion, osVersion: options.osVersion, compression: options.compression,
        controlFeatures: options.controlFeatures, signal: path.signal, rd: options.rd, trace: options.trace,
        bypassPeerBackoff: path.retry || options.bypassPeerBackoff, onStage: show,
        onEnded: error => path.ended(error, error instanceof DataLaneForbidden),
        dialTimeoutMs: options.dialTimeoutMs, welcomeTimeoutMs: path.way === 'rdRelay'
          ? options.welcomeTimeoutMs ?? 8000 : options.welcomeTimeoutMs, idleTimeoutMs: options.idleTimeoutMs,
      };
      return connect(path.way, attempt, path);
    }, lost => lost && !nodeError && !skipped ? lost : failure(),
      () => new DataLaneCancelled(), (error, way, connected) => {
        if (!(error instanceof DataLaneFailure)) return false;
        // Other ways can carry the same node failure in their combined diagnostics.
        if (way !== 'rdRelay') return true;
        if (connected) {
          if (error.nodeEnd === 'refused' || error.relay !== 'node-failed') {
            nodeError = error;
            options.trace?.failed('rdRelay', error.nodeEnd ?? error.relay);
          }
          return true;
        }
        const full = error.relay === 'busy' || error.relay === 'account-limit';
        return !full || options.lastRoute !== 'rdRelay';
      },
      error => error instanceof DataLaneFailure && error.relay === 'node-failed' &&
        error.nodeEnd !== 'refused' && options.canRetryNode?.() === true, viewer?.attach);
    if (stage !== winner.route) show(winner.route, winner.nodeName);
    if (winner.reader.transport.relayCurrent?.() === false) {
      winner.close();
      throw new DataLaneCancelled();
    }
    return winner;
  }

  private constructor(selected: Authenticated, options: DataLaneOptions, route: DataLaneRoute,
    rd?: RdSession, failure?: (reason: RdFailure) => DataLaneFailure, computerLiveViewerId?: string) {
    this.rd = rd;
    this.rdFailure = failure;
    this.computerLiveViewerId = computerLiveViewerId;
    this.route = route;
    this.nodeName = rd?.name ?? '';
    this.reader = selected.reader;
    this.idleMs = options.idleTimeoutMs ?? DATA_LANE_IDLE_MS;
    this.onEnded = options.onEnded;
    this.channel = new EncryptedChannel(selected.ciphers, {
      write: (bytes: Uint8Array): Promise<void> => this.reader.transport.send(bytes),
      message: (message: ChannelMessage): void => this.receive(message, options.host),
      end: (error: Error): void => this.close(error),
    }, { compression: options.compression });
    this.mux = new StreamMux({
      role: 'initiator',
      transport: {
        // Check again at dequeue. A sealed message has already advanced the
        // channel and must be written, even if its owner has since cancelled.
        send: (frame: ChannelMessage, current?: () => boolean): Promise<void> => current ?
          this.channel.send(frame, { canSend: (sealed: boolean): boolean => sealed || current() }) :
          this.channel.send(frame),
      },
      onActiveCountChange: (count: number): void => this.updateIdle(count),
      onError: (error: Error): void => this.close(error),
    });
  }

  private static async open(selected: Authenticated, options: DataLaneOptions,
    route: DataLaneRoute, rd?: RdSession, failure?: (reason: RdFailure) => DataLaneFailure,
    computerLiveViewerId?: string): Promise<ClientDataLane> {
    const lane = new ClientDataLane(selected, options, route, rd, failure, computerLiveViewerId);
    if (rd) lane.stopRd = rd.signal.onCancel(() => lane.close(new DataLaneCancelled()));
    const timer = setTimeout((): void => lane.close(new AuthenticationFailed()), options.welcomeTimeoutMs ?? 10000);
    const cancel = options.signal?.onCancel((): void => lane.close(new DataLaneCancelled()));
    const features: string[] = [BYTES_FEATURE, DATA_LANE_FEATURE];
    if (rd) features.push(RD_RELAY_FEATURE);
    if (computerLiveViewerId !== undefined) features.push(COMPUTER_LIVE_FEATURE);
    try {
      checkCancelled(options.signal);
      rd?.check();
      await new Promise<void>((resolve, reject): void => {
        lane.greet = resolve;
        lane.rejectGreeting = reject;
        void lane.channel.send({ kind: 'json', value: {
          type: 'hello', role: 'data', protocol: { min: MIN_PROTOCOL_VERSION, max: PROTOCOL_VERSION },
          client: { kind: 'harmonyos', version: options.appVersion, platform: options.osVersion },
          features,
          ...(rd ? { rd: rd.binding, account: rd.account } : {}),
        } }).catch((): void => lane.close(new AuthenticationFailed()));
        void lane.read();
      });
      checkCancelled(options.signal);
      if (selected.reader.transport.relayCurrent?.() === false) lane.close(new AuthenticationFailed());
      if (lane.closed) throw new AuthenticationFailed();
      return lane;
    } finally {
      lane.greet = undefined;
      lane.rejectGreeting = undefined;
      clearTimeout(timer);
      cancel?.();
    }
  }

  private async read(): Promise<void> {
    try {
      while (!this.ended) await this.channel.receive(await this.reader.receive());
    } catch {
      this.close(new AuthenticationFailed());
    }
  }

  private receive(message: ChannelMessage, host: PairedHost): void {
    if (this.ended) return;
    const value = message.kind === 'json' ? message.value as Record<string, unknown> : undefined;
    if (value?.type === 'closing') {
      const reason = value.reason;
      const forbidden = typeof reason === 'string' && ['removed', 'otherAccount', 'other_account',
        'remote_off', 'rejected', 'update_host', 'update_client', 'invalid'].includes(reason);
      this.close(forbidden ? new DataLaneForbidden(reason) : new AuthenticationFailed());
      return;
    }
    if (value?.type === 'ping') {
      void this.sendHeartbeat('pong').catch((): void => this.close());
    }
    if (this.online) {
      this.keepAlive();
      if (value?.type !== 'ping' && value?.type !== 'pong') this.mux.receive(message);
      return;
    }
    if (value?.type === 'ping' || value?.type === 'pong') return;
    if (value?.type !== 'welcome' || value.role !== 'owner' ||
      !Array.isArray(value.features) || !value.features.includes(DATA_LANE_FEATURE)) {
      this.close(new AuthenticationFailed());
      return;
    }
    if (this.rd && (value.account !== this.rd.account || !value.features.includes(RD_RELAY_FEATURE))) {
      this.close(value.account !== this.rd.account ? new RdDenied('forbidden') : new AuthenticationFailed());
      return;
    }
    if (this.computerLiveViewerId !== undefined && !value.features.includes(COMPUTER_LIVE_FEATURE)) {
      this.close(new DataLaneUnsupported('Host does not support computer-live-v1'));
      return;
    }
    parseHostWelcome(value, host);
    this.mediaAdvertised = value.features.includes('remote-desktop-media');
    this.online = true;
    this.updateIdle(0);
    this.keepAlive();
    this.greet?.();
  }

  private keepAlive(): void {
    clearTimeout(this.heartbeat);
    this.heartbeat = setTimeout((): void => this.ping(), IDLE_KEEPALIVE_QUIET_MS);
  }

  private sendHeartbeat(type: 'ping' | 'pong'): Promise<void> {
    return this.channel.send({ kind: 'json', value: { type } }, { priority: 'high' });
  }

  private ping(): void {
    // Bound a stalled write separately so queueing cannot consume the reply window.
    const writing = setTimeout((): void => this.close(), IDLE_KEEPALIVE_QUIET_MS);
    this.heartbeat = writing;
    void this.sendHeartbeat('ping').then((): void => {
      // Inbound traffic may already have restarted the quiet timer.
      if (this.ended || this.heartbeat !== writing) return;
      clearTimeout(writing);
      this.heartbeat = setTimeout((): void => this.close(), IDLE_KEEPALIVE_ANSWER_MS);
    }).catch((): void => this.close());
  }

  private updateIdle(count: number): void {
    clearTimeout(this.idle);
    if ((this.rd && (this.rdStreams > count || this.rdPair.some(stream => stream.closed))) ||
        (this.computerLiveOpened && count === 0)) {
      // Let the stream deliver the computer's closing reason before retiring the node.
      if (this.computerLiveOpened) this.close();
      else void Promise.resolve().then(() => this.close());
      return;
    }
    if (!this.ended && count === 0) this.idle = setTimeout((): void => this.close(), this.idleMs);
  }

  get closed(): boolean { return this.ended; }

  openStream(target: LaneTarget, options: OpenStreamOptions): Promise<MuxStream> {
    if (this.ended) return Promise.reject(new Error('Data lane closed'));
    if (this.computerLiveViewerId !== undefined) {
      if (this.computerLiveOpened || target.kind !== 'core' || target.service !== 'computer-live' ||
        options.meta?.v !== 1 || options.meta?.viewerId !== this.computerLiveViewerId) {
        return Promise.reject(new DataLaneForbidden('Stream outside this window viewer'));
      }
      this.computerLiveOpened = true;
      return this.mux.openStream(target, options).catch((error: Error) => {
        this.close(error);
        throw error;
      });
    }
    if (target.kind === 'core' && target.service === 'computer-live') {
      return Promise.reject(new DataLaneForbidden('A window needs its own connection'));
    }
    if (!this.rd) return this.mux.openStream(target, options);
    // Reserve each optional channel through its ACK. Neither stream owns the node.
    if (target.kind === 'plugin' && (target.channel === 'rd/audio' || target.channel === 'rd/clip')) {
      const channel = target.channel;
      if (this.rdPair.length !== 2 || this.rdPair.some(stream => stream.closed) || this.rdOptional.has(channel) ||
        target.pluginId !== RD_PLUGIN_ID || options.meta?.v !== 1 || options.meta.viewerId !== this.rd.binding?.viewerId) {
        return Promise.reject(new DataLaneForbidden('Stream outside this desktop viewer'));
      }
      this.rdOptional.add(channel);
      const retire = (): void => { this.rdOptional.delete(channel); };
      return this.mux.openStream(target, options).then(stream => {
        stream.onClose(retire);
        return stream;
      }, (error: Error) => {
        retire();
        throw error;
      });
    }
    const channel = this.rdStreams === 0 ? 'rd/control' : 'rd/video';
    if (this.rdStreams >= 2 || target.kind !== 'plugin' || target.pluginId !== RD_PLUGIN_ID ||
      target.channel !== channel || options.meta?.viewerId !== this.rd.binding?.viewerId) {
      return Promise.reject(new DataLaneForbidden('Stream outside this desktop viewer'));
    }
    this.rdStreams++;
    return this.mux.openStream(target, options).then(stream => {
      this.rdPair.push(stream);
      return stream;
    }).catch((error: Error) => {
      this.close(error);
      throw error;
    });
  }

  close(error: Error = new Error('Data lane closed')): void {
    if (this.ended) return;
    this.ended = true;
    if (this.rd?.failure && this.rdFailure) error = this.rdFailure(this.rd.failure);
    this.stopRd?.();
    this.rd?.close();
    clearTimeout(this.idle);
    clearTimeout(this.heartbeat);
    this.rejectGreeting?.(
      error instanceof DataLaneForbidden || error instanceof DataLaneCancelled ||
      error instanceof DataLaneUnsupported || error instanceof RdDenied
        ? error
        : new AuthenticationFailed(),
    );
    this.reader.end(error);
    this.mux.close(error);
    if (this.online) this.onEnded?.(error);
  }
}
