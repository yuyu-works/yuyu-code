import { CancelController } from '../transport/Transport';
import type { ClientDataLane } from './ClientDataLane';
import type { CopyClock } from './MediaCopies';
import { inlineCandidates, validCandidate } from './MediaProtocol';
import { MAX_P2P_CANDIDATES } from './P2PProtocol';
import { RD_PLUGIN_ID } from './RdRelay';
import { encodeRemoteDesktopControlMessage, RemoteDesktopControlDecoder } from './RemoteDesktopBinary';
import type { DesktopEvent } from './RemoteDesktopClient';
import type { MuxStream } from './StreamMux';

export interface DesktopMediaEvent {
  type: string;
  text: string;
  mid: string;
  data?: Uint8Array;
}

export interface DesktopMediaPeer {
  openMedia(): boolean;
  offer(): boolean;
  answer(sdp: string): boolean;
  candidate(candidate: string, mid: string): boolean;
  sendSide(data: Uint8Array): boolean;
  close(): void;
}

export interface DesktopMediaOptions {
  create(receive: (event: DesktopMediaEvent) => void): DesktopMediaPeer;
  metered?: () => boolean;
  clock?: CopyClock;
}

interface Listener {
  opened(): void;
  side(data: Uint8Array): void;
  picture(data: Uint8Array): void;
  back(overflow: boolean): void;
}

const REASONS = ['failed', 'closed', 'silent', 'stuck'];

// One attempt owns exactly one signaling stream and one native peer. Only an open
// video track can carry packets. A connected ICE pair alone is not sufficient.
export class DesktopMediaLine {
  private readonly cancel = new CancelController();
  private readonly decoder = new RemoteDesktopControlDecoder();
  private readonly clock: CopyClock;
  private readonly events: Listener;
  private peer?: DesktopMediaPeer;
  private stream?: MuxStream;
  private stopTimeout?: () => void;
  private ended = false;
  private opened = false;
  private described = false;
  private answered = false;
  private candidates = 0;
  private localCount = 0;
  private pending: DesktopEvent[] = [];

  constructor(clock: CopyClock, events: Listener) {
    this.clock = clock;
    this.events = events;
  }

  async connect(lane: ClientDataLane, viewerId: string, options: DesktopMediaOptions): Promise<void> {
    this.stopTimeout = this.clock.after(10000, () => this.finish('failed'));
    try {
      const stream = await lane.openStream({ kind: 'plugin', pluginId: RD_PLUGIN_ID, channel: 'rd/media' },
        { initWindow: 262144, meta: { viewerId }, signal: this.cancel.signal });
      if (this.ended) {
        if (!stream.closed) await stream.cancel();
        return;
      }
      this.stream = stream;
      stream.onClose(() => this.finish());
      stream.onEnd(() => this.finish());
      if (this.ended) return;
      stream.onData(bytes => {
        if (this.ended) return;
        try {
          stream.consume(bytes.length);
          const result = this.decoder.push(bytes);
          if (!result.ok) return this.finish('failed');
          for (const message of result.messages) {
            if (this.ended) break;
            this.signal(message as DesktopEvent);
          }
        } catch {
          this.finish('failed');
        }
      });
      if (this.ended) return;
      const peer = options.create(event => this.receive(event));
      if (this.ended) return peer.close();
      this.peer = peer;
      if (!peer.openMedia() || (!this.ended && !peer.offer())) this.finish('failed');
    } catch {
      this.finish('failed');
    }
  }

  private signal(message: DesktopEvent): void {
    if (message.type === 'media.back' && typeof message.reason === 'string' && REASONS.includes(message.reason)) {
      return this.finish();
    }
    if (message.type === 'media.answer' && this.described && !this.answered && typeof message.sdp === 'string') {
      const count = inlineCandidates(message.sdp);
      if (count === null || count > MAX_P2P_CANDIDATES) return this.finish('failed');
      this.candidates = count;
      this.answered = true;
      if (!this.peer?.answer(message.sdp)) this.finish('failed');
      return;
    }
    if (message.type === 'media.candidate' && this.answered && message.mid === 'v' &&
      typeof message.candidate === 'string' && validCandidate(message.candidate) &&
      ++this.candidates <= MAX_P2P_CANDIDATES && this.peer?.candidate(message.candidate, 'v')) return;
    this.finish('failed');
  }

  private receive(event: DesktopMediaEvent): void {
    if (this.ended) return;
    try {
      if (event.type === 'failed') {
        this.finish(REASONS.includes(event.text) ? event.text : 'failed', event.text === 'overflow');
      } else if (event.type === 'offer' && !this.described) {
        const count = inlineCandidates(event.text);
        if (count === null || count > MAX_P2P_CANDIDATES) return this.finish('failed');
        this.described = true;
        this.write({ type: 'media.offer', sdp: event.text });
        for (const message of this.pending) this.write(message);
        this.pending = [];
      } else if (event.type === 'candidate' && !this.opened && event.mid === 'v' &&
        this.localCount < MAX_P2P_CANDIDATES && validCandidate(event.text)) {
        this.localCount++;
        const message: DesktopEvent = { type: 'media.candidate', candidate: event.text, mid: 'v' };
        if (this.described) this.write(message);
        else this.pending.push(message);
      } else if (event.type === 'mediaOpen' && this.answered && !this.opened) {
        this.opened = true;
        this.stopTimeout?.();
        this.events.opened();
      } else if (this.opened && event.data) {
        if (event.type === 'picture') this.events.picture(event.data);
        if (event.type === 'side') this.events.side(event.data);
      }
    } catch {
      this.finish('failed');
    }
  }

  sendSide(data: Uint8Array): void {
    if (this.ended || !this.opened) return;
    try {
      this.peer?.sendSide(data);
    } catch {
      this.finish('failed');
    }
  }

  private write(message: DesktopEvent): void {
    if (!this.ended) void this.stream?.write(encodeRemoteDesktopControlMessage(message)).catch(() => this.finish());
  }

  overflow(): void {
    this.finish('failed', true);
  }

  close(): void {
    this.finish('closed');
  }

  private finish(reason?: string, overflow = false): void {
    if (this.ended) return;
    this.ended = true;
    this.stopTimeout?.();
    this.cancel.abort();
    try {
      this.peer?.close();
    } catch { /* The native peer may already be gone. */ }
    if (this.stream && !this.stream.closed) void this.retire(this.stream, reason);
    this.events.back(overflow);
  }

  private async retire(stream: MuxStream, reason?: string): Promise<void> {
    const cancel = (): void => {
      if (!stream.closed) void stream.cancel().catch(() => {});
    };
    if (reason) {
      // A peer that no longer returns credit cannot delay fallback.
      const stop = this.clock.after(1000, cancel);
      try {
        await stream.write(encodeRemoteDesktopControlMessage({ type: 'media.back', reason }));
      } catch { /* Stream cancellation also rejects outstanding writes. */ }
      stop();
    }
    cancel();
  }
}
