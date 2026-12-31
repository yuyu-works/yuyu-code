import { CancelController } from '../transport/Transport';
import type { ClientDataLane } from './ClientDataLane';
import { LaneRequestError } from './DataLane';
import { RD_PLUGIN_ID } from './RdRelay';
import { RemoteDesktopAudioStreamDecoder } from './RemoteDesktopAudio';
import type { RemoteDesktopAudioPacket } from './RemoteDesktopAudio';

export type DesktopAudioError = 'audio_failed' | 'audio_denied' | 'audio_unsupported';

export interface DesktopAudioSink {
  opened(): void;
  packet(packet: RemoteDesktopAudioPacket): void;
  ended(code?: DesktopAudioError): void;
}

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
        { initWindow: 64 * 1024, meta: { viewerId: this.viewerId, v: 1 }, signal });
      const cancel = (): void => { void stream.cancel().catch(() => {}); };
      if (signal.aborted) { cancel(); return; }
      signal.onCancel(cancel);
      stream.onClose(closed);
      stream.onEnd(() => finish());
      if (signal.aborted) return;
      const decoder = new RemoteDesktopAudioStreamDecoder();
      sink.opened();
      stream.onData(bytes => {
        if (signal.aborted) return;
        try {
          const result = decoder.push(bytes);
          if (!result.ok) { finish(result.code); return; }
          stream.consume(bytes.length);
          for (const packet of result.packets) {
            if (signal.aborted) return;
            sink.packet(packet);
          }
        } catch {
          finish();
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
