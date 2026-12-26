import type { PunchTrace, ViewerTrace } from './ViewerTrace';
import { encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { CancelSignal, FrameTransport } from '../transport/Transport';
import {
  MAX_P2P_CANDIDATES, P2P_DATA_LABEL, P2P_LABEL, P2P_OPEN_TIMEOUT_MS, P2pBackoff, P2pPunchError,
  diagnoseNatFromCandidates, onlyDataSection, parseP2p, selectStunServers,
} from './P2PProtocol';
import type { P2pChannelLabel, P2pFailureReason, P2pMessage } from './P2PProtocol';
import { SharedPeerConnection } from './P2PTransport';
import type { PeerDataChannel } from './P2PTransport';

export * from './P2PProtocol';
export type { ChannelCallbacks, PeerDataChannel } from './P2PTransport';

export interface PeerCallbacks {
  onLocalOffer: (sdp: string) => void;
  onIceCandidate: (candidate: string, mid: string) => void;
  onDataChannel: (channel: PeerDataChannel) => void;
  onFailure: (reason: 'closed' | 'ice_failed') => void;
}

export interface PeerConnection {
  readonly isClosed: boolean;
  setCallbacks(callbacks: PeerCallbacks | null): void;
  createDataChannel(label: P2pChannelLabel, ordered: boolean): PeerDataChannel;
  createOffer(): void;
  setRemoteAnswer(sdp: string): void;
  addIceCandidate(candidate: string, mid: string): void;
  close(): void;
}

export interface PeerSystem {
  /** Snapshot from the verified region list. */
  stunServers(): ReadonlyArray<string>;
  createPeerConnection(iceServers: string[]): PeerConnection;
}

export interface PeerOfferOptions {
  system: PeerSystem;
  /** Enqueue signaling on this host's authenticated, ordered control connection. */
  send: (message: P2pMessage) => void | Promise<void>;
  onDataChannel?: (transport: FrameTransport, label: P2pChannelLabel) => void;
  timeoutMs?: number;
  backoff?: P2pBackoff;
}

interface RemoteCandidate {
  candidate: string;
  mid: string;
}

// Some adapters finish gathering before handing off the local description.
function embeddedCandidates(sdp: string): string[] {
  const candidates: string[] = [];
  for (const raw of sdp.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (/^a=candidate:/i.test(line)) candidates.push(line.slice(2));
  }
  return candidates;
}

class PeerAttempt {
  private readonly id = encodeHex(currentCryptoPrimitives().randomBytes(16));
  private readonly options: PeerOfferOptions;
  private readonly timeoutMs: number;
  private readonly pc: PeerConnection;
  private readonly shared: SharedPeerConnection;
  private readonly hadStun: boolean;
  private readonly candidates: string[] = [];
  private readonly localQueue: P2pMessage[] = [];
  private readonly remoteQueue: RemoteCandidate[] = [];
  private remoteCount = 0;
  private offerSent = false;
  private answered = false;
  private failure?: P2pPunchError;
  private connected = false;
  private trace?: PunchTrace;

  constructor(options: PeerOfferOptions) {
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? P2P_OPEN_TIMEOUT_MS;
    const servers = selectStunServers(options.system.stunServers());
    this.hadStun = servers.length > 0;
    this.pc = options.system.createPeerConnection(servers);
    this.shared = new SharedPeerConnection((): void => {
      if (this.connected) this.close();
    });
  }

  get closed(): boolean {
    return this.failure !== undefined;
  }

  // Without STUN servers here, the host's timeout or ICE failure most likely means the devices are on
  // different networks, which P2P cannot cross without them.
  private peerReason(reason: P2pFailureReason): P2pFailureReason {
    if (this.hadStun) return reason;
    return reason === 'timeout' || reason === 'ice_failed' ? 'no_stun' : reason;
  }

  private diagnose(fallback: 'timeout' | 'ice_failed'): P2pPunchError {
    return new P2pPunchError(diagnoseNatFromCandidates(this.candidates, this.hadStun, fallback));
  }

  async start(label: P2pChannelLabel, signal?: CancelSignal, trace?: ViewerTrace): Promise<FrameTransport> {
    this.trace = trace?.punch();
    try {
      this.pc.setCallbacks({
        onLocalOffer: (sdp: string): void => this.localOffer(sdp),
        onIceCandidate: (candidate: string, mid: string): void => this.localCandidate(candidate, mid),
        onDataChannel: (channel: PeerDataChannel): void => this.incoming(channel),
        onFailure: (reason): void => this.close(reason === 'closed' ? new P2pPunchError(reason) : this.diagnose(reason)),
      });
      if (this.closed || this.pc.isClosed || signal?.aborted) throw new P2pPunchError('closed');
      const channel = this.pc.createDataChannel(label, true);
      const opening = this.shared.openChannel(channel, label, this.timeoutMs, signal, (): void => {
        // A second channel can arrive in the same dispatch as the initial open.
        this.connected = this.answered;
      });
      try {
        if (!this.closed && !channel.isClosed && !signal?.aborted) this.pc.createOffer();
      } catch {
        this.close(new P2pPunchError('ice_failed'));
      }
      const transport = await opening;
      if (!this.connected || this.closed || this.pc.isClosed || channel.isClosed || signal?.aborted) {
        throw new P2pPunchError('closed');
      }
      this.trace?.finish('open');
      this.trace = undefined;
      return transport;
    } catch (error) {
      let failure = error instanceof P2pPunchError ? error : new P2pPunchError('ice_failed');
      if (failure.reason === 'timeout' || failure.reason === 'ice_failed') failure = this.diagnose(failure.reason);
      if (signal?.aborted) this.trace?.finish('canceled');
      this.close(failure);
      throw this.failure ?? failure;
    }
  }

  async openChannel(label: P2pChannelLabel, signal?: CancelSignal): Promise<FrameTransport> {
    if (this.closed || this.pc.isClosed || signal?.aborted) throw new P2pPunchError('closed');
    if (!this.connected || this.shared.has(label)) throw new P2pPunchError('rate_limited');
    try {
      const channel = this.pc.createDataChannel(label, true);
      return await this.shared.openChannel(channel, label, this.timeoutMs, signal);
    } catch (error) {
      if (error instanceof P2pPunchError) throw error;
      throw new P2pPunchError('ice_failed');
    }
  }

  private incoming(channel: PeerDataChannel): void {
    const label = channel.label;
    const accept = this.options.onDataChannel;
    if (!this.connected || this.closed || !accept || (label !== P2P_LABEL && label !== P2P_DATA_LABEL)) {
      channel.close();
      return;
    }
    void this.shared.openChannel(channel, label, this.timeoutMs).then((transport: FrameTransport): void => {
      if (this.closed || channel.isClosed) {
        transport.close();
        return;
      }
      try { accept(transport, label); } catch { transport.close(); }
    }, (): void => {});
  }

  receive(message: P2pMessage): void {
    if (message.id !== this.id || !this.offerSent || this.closed || this.connected) return;
    if (message.type === 'p2p.close') {
      this.trace?.finish('host', message.reason ?? 'closed');
      const reason = this.peerReason(message.reason ?? 'closed');
      const local = reason === 'ice_failed' ? this.diagnose(reason).reason : undefined;
      this.close(new P2pPunchError(reason, undefined, local === reason ? undefined : local), false);
    } else if (message.type === 'p2p.candidate' && this.remoteCount < MAX_P2P_CANDIDATES) {
      this.trace?.found(false, message.candidate);
      this.remoteCount++;
      if (this.answered) this.addCandidate(message);
      else this.remoteQueue.push(message);
    } else if (message.type === 'p2p.answer' && !this.answered) {
      this.answered = true;
      const embedded = embeddedCandidates(message.sdp);
      this.trace?.described(false, embedded);
      this.remoteCount = embedded.length;
      try {
        this.pc.setRemoteAnswer(message.sdp);
        for (const candidate of this.remoteQueue) {
          if (this.remoteCount >= MAX_P2P_CANDIDATES) break;
          this.remoteCount++;
          this.addCandidate(candidate);
        }
        this.remoteQueue.length = 0;
      } catch {
        this.close(new P2pPunchError('ice_failed'));
      }
    }
  }

  private addCandidate(candidate: RemoteCandidate): void {
    if (this.closed) return;
    try {
      this.pc.addIceCandidate(candidate.candidate, candidate.mid);
    } catch {
      // A single ICE candidate can be unsupported even when another path works.
    }
  }

  private send(message: P2pMessage): void {
    if (this.closed || this.connected) return;
    try {
      Promise.resolve(this.options.send(message)).catch((): void => {
        if (!this.connected) this.close(new P2pPunchError('closed'), false);
      });
    } catch {
      this.close(new P2pPunchError('closed'), false);
    }
  }

  private localOffer(sdp: string): void {
    if (this.closed || this.offerSent) return;
    if (!onlyDataSection(sdp)) {
      this.close(new P2pPunchError('ice_failed'));
      return;
    }
    this.candidates.length = 0;
    const embedded = embeddedCandidates(sdp);
    this.trace?.described(true, embedded);
    for (const line of embedded) this.candidates.push(line);
    this.offerSent = true;
    this.send({ type: 'p2p.offer', id: this.id, sdp });
    for (const message of this.localQueue) {
      if (this.candidates.length >= MAX_P2P_CANDIDATES) break;
      if (message.type === 'p2p.candidate' && !this.candidates.includes(message.candidate)) {
        this.candidates.push(message.candidate);
        this.send(message);
      }
    }
    this.localQueue.length = 0;
  }

  private localCandidate(candidate: string, mid: string): void {
    if (this.closed || this.connected || this.candidates.length >= MAX_P2P_CANDIDATES) return;
    const message = parseP2p({ type: 'p2p.candidate', id: this.id, candidate, mid: mid || '0' });
    if (message?.type !== 'p2p.candidate') return;
    this.trace?.found(true, message.candidate);
    this.candidates.push(message.candidate);
    if (this.offerSent) this.send(message);
    else this.localQueue.push(message);
  }

  close(error: P2pPunchError = new P2pPunchError('closed'), notify = true): void {
    if (this.closed) return;
    this.trace?.finish('phone', error.reason);
    this.trace = undefined;
    this.failure = error;
    if (notify && this.offerSent && !this.connected) {
      try {
        Promise.resolve(this.options.send({ type: 'p2p.close', id: this.id, reason: error.reason })).catch((): void => {});
      } catch { /* The control connection may have closed first. */ }
    }
    try { this.pc.setCallbacks(null); } catch { /* Already disposed. */ }
    this.shared.close(error);
    try { this.pc.close(); } catch { /* Already disposed. */ }
  }
}

/** One instance per authenticated host connection. Handshake each returned transport independently. */
export class PeerOffer {
  private readonly options: PeerOfferOptions;
  private readonly backoff: P2pBackoff;
  private attempt?: PeerAttempt;
  private closed = false;

  constructor(options: PeerOfferOptions) {
    this.options = options;
    this.backoff = options.backoff ?? new P2pBackoff();
  }

  openData(signal?: CancelSignal, bypassBackoff = false, trace?: ViewerTrace): Promise<FrameTransport> {
    return this.open(P2P_DATA_LABEL, signal, bypassBackoff, trace);
  }

  openControl(signal?: CancelSignal, bypassBackoff = false): Promise<FrameTransport> {
    return this.open(P2P_LABEL, signal, bypassBackoff);
  }

  private async open(label: P2pChannelLabel, signal?: CancelSignal, bypassBackoff = false,
    trace?: ViewerTrace): Promise<FrameTransport> {
    if (this.closed || signal?.aborted) throw new P2pPunchError('closed');
    if (this.attempt && !this.attempt.closed) return this.attempt.openChannel(label, signal);
    const wait = this.backoff.retryAfterMs();
    if (!bypassBackoff && wait > 0) throw new P2pPunchError('rate_limited', wait);
    let attempt: PeerAttempt;
    try {
      attempt = new PeerAttempt(this.options);
    } catch {
      throw new P2pPunchError('unsupported');
    }
    this.attempt = attempt;
    try {
      const transport = await attempt.start(label, signal, trace);
      this.backoff.recordSuccess();
      return transport;
    } catch (error) {
      if (this.closed || signal?.aborted) throw new P2pPunchError('closed');
      const failure = error instanceof P2pPunchError ? error : new P2pPunchError('ice_failed');
      const delay = this.backoff.recordFailure(failure.reason);
      throw new P2pPunchError(failure.reason, delay, failure.localDiagnosis);
    }
  }

  receive(value: unknown): void {
    const message = parseP2p(value);
    if (message) this.attempt?.receive(message);
  }

  close(): void {
    this.closed = true;
    this.attempt?.close();
  }
}
