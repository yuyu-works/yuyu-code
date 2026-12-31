import { CancelController } from '../transport/Transport';
import type { ClientDataLane } from './ClientDataLane';
import { LaneRequestError } from './DataLane';
import { RD_PLUGIN_ID } from './RdRelay';
import { RemoteDesktopAudioStreamDecoder } from './RemoteDesktopAudio';
import type { RemoteDesktopAudioPacket } from './RemoteDesktopAudio';

export type DesktopAudioError = 'audio_failed' | 'audio_denied' | 'audio_unsupported';

export interface DesktopAudioSink {
  opened(): void;
  nowMs(): number;
  packet(packet: RemoteDesktopAudioPacket, done: () => void, receivedMs: number): void;
  ended(code?: DesktopAudioError): void;
}

interface WaitingPacket {
  packet: RemoteDesktopAudioPacket;
  receivedMs: number;
}

// Leave room for a full 1291-byte packet even when the mux is holding
// nearly a quarter of the window in unannounced credit.
const AUDIO_WINDOW = 16 * 1024;
const HEADER_BYTES = 16;

// A cancellation can land between a synchronous mux ACK and the continuation
// that receives the stream. Retire that stream before opening its replacement.
export class RemoteDesktopAudioLane {
  private readonly lane: ClientDataLane;
  private readonly viewerId: string;
  private wanted?: DesktopAudioSink;
  private current?: CancelController;
  private opening = false;

  constructor(lane: ClientDataLane, viewerId: string) {
    this.lane = lane;
    this.viewerId = viewerId;
  }

  listen(sink?: DesktopAudioSink): void {
    if (this.wanted === sink) return;
    this.wanted = sink;
    this.current?.abort();
    this.current = undefined;
    this.connect();
  }

  private connect(): void {
    if (!this.wanted || this.current || this.opening || this.lane.closed) return;
    const attempt = new CancelController();
    this.current = attempt;
    this.opening = true;
    void this.receive(attempt, this.wanted);
  }

  private async receive(attempt: CancelController, sink: DesktopAudioSink): Promise<void> {
    const signal = attempt.signal;
    const finish = (code?: DesktopAudioError): void => {
      if (signal.aborted || this.lane.closed) return;
      this.listen();
      sink.ended(code);
    };
    const closed = (error?: Error): void => {
      const code = error instanceof LaneRequestError ? error.code : '';
      finish(code === 'audio_unsupported' || code === 'audio_denied' || code === 'audio_failed' ? code : undefined);
    };
    try {
      const stream = await this.lane.openStream({ kind: 'plugin', pluginId: RD_PLUGIN_ID, channel: 'rd/audio' },
        { initWindow: AUDIO_WINDOW, meta: { viewerId: this.viewerId, v: 1 }, signal });
      const waiting: WaitingPacket[] = [];
      let decoding: WaitingPacket | undefined;
      const cancel = (): void => {
        waiting.length = 0;
        decoding = undefined;
        void stream.cancel().catch(() => {});
      };
      if (signal.aborted) { cancel(); return; }
      signal.onCancel(cancel);
      stream.onClose(closed);
      stream.onEnd(() => finish());
      if (signal.aborted) return;
      const decoder = new RemoteDesktopAudioStreamDecoder();
      // All undecoded bytes, including the partial packet, stay charged to
      // the mux window. Only the PCM buffer can choose a quiet frame to drop.
      let draining = false;
      const drain = (): void => {
        if (draining) return;
        draining = true;
        try {
          while (!signal.aborted && !stream.closed && !decoding) {
            const next = waiting.shift();
            if (!next) break;
            decoding = next;
            let settled = false;
            sink.packet(next.packet, (): void => {
              if (signal.aborted || stream.closed || settled) return;
              settled = true;
              // Returning credit may itself deliver more bytes. Keep this
              // packet marked busy until that synchronous call returns.
              stream.consume(HEADER_BYTES + next.packet.payload.length);
              if (decoding !== next) return;
              decoding = undefined;
              drain();
            }, next.receivedMs);
          }
        } catch {
          finish('audio_failed');
        } finally {
          draining = false;
        }
      };
      sink.opened();
      stream.onData(bytes => {
        if (signal.aborted) return;
        try {
          const receivedMs = sink.nowMs();
          const result = decoder.push(bytes);
          if (!result.ok) { finish(result.code); return; }
          let discarded = 0;
          for (const packet of result.packets) {
            if ((packet.flags & 1) !== 0) {
              // A submitted packet keeps its own credit until its callback.
              decoding = undefined;
              for (const old of waiting) discarded += HEADER_BYTES + old.packet.payload.length;
              waiting.length = 0;
            }
            waiting.push({ packet, receivedMs });
          }
          drain();
          if (discarded > 0) stream.consume(discarded);
        } catch {
          finish('audio_failed');
        }
      });
    } catch (error) {
      closed(error instanceof Error ? error : undefined);
    } finally {
      this.opening = false;
      this.connect();
    }
  }
}
