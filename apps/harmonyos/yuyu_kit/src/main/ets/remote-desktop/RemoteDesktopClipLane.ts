import { CLIP_CHANNEL, CLIP_WINDOW, ClipPace } from './RemoteDesktopClip';
import { ClipTransfer } from './RemoteDesktopClipTransfer';
import type { IncomingClip } from './RemoteDesktopClipTransfer';
import type { ClientDataLane } from './ClientDataLane';
import type { MuxStream } from './StreamMux';
import { RD_PLUGIN_ID } from './RdRelay';

export interface DesktopClipSink {
  active(): boolean;
  connected(link?: ClipTransfer): void;
  offered(): void;
  image(bytes: Uint8Array, offer: IncomingClip): Promise<void>;
  progress(part: number | null): void;
  large(): void;
}

// Ready and the two mandatory ACKs can arrive in either order. Failures here
// retire this channel for the rest of the session, never the control stream.
export class RemoteDesktopClipLane {
  private readonly lane: ClientDataLane;
  private readonly viewerId: string;
  private readonly sink: DesktopClipSink;
  private readonly aim: (id: number) => Promise<void>;
  private readonly nextId: () => number;
  readonly pace: ClipPace;
  private started = false;
  private closed = false;
  private stream?: MuxStream;
  private link?: ClipTransfer;

  constructor(lane: ClientDataLane, viewerId: string, sink: DesktopClipSink,
    now: () => number, aim: (id: number) => Promise<void>, nextId: () => number) {
    this.lane = lane;
    this.viewerId = viewerId;
    this.sink = sink;
    this.aim = aim;
    this.nextId = nextId;
    this.pace = new ClipPace(now);
  }

  async connect(): Promise<void> {
    if (this.started || this.closed) return;
    this.started = true;
    try {
      const stream = await this.lane.openStream({ kind: 'plugin', pluginId: RD_PLUGIN_ID, channel: CLIP_CHANNEL },
        { meta: { viewerId: this.viewerId, v: 1 }, initWindow: CLIP_WINDOW });
      if (this.closed) { await stream.cancel(); return; }
      this.stream = stream;
      const link = new ClipTransfer({
        pace: this.pace, waitForReceipt: true, aim: this.aim, nextId: this.nextId,
        active: () => this.sink.active(),
        write: bytes => stream.write(bytes),
        large: () => this.sink.large(),
        offered: () => this.sink.offered(),
        progress: part => this.sink.progress(part),
        failed: () => this.close(),
        image: (bytes, offer) => this.sink.image(bytes, offer),
      });
      this.link = link;
      this.sink.connected(link);
      stream.onClose(() => this.close());
      stream.onEnd(() => this.close());
      stream.onData(bytes => {
        if (this.closed) return;
        try {
          stream.consume(bytes.length);
          link.read(bytes);
        } catch { this.close(); }
      });
    } catch { this.close(); }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.stream && !this.stream.closed) void this.stream.cancel().catch(() => {});
    this.link?.close();
    this.sink.connected();
  }
}
