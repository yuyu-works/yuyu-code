import { CLIP_CHANNEL, CLIP_WINDOW, ClipPace, HEADER, OFFER } from './RemoteDesktopClip';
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
  private pendingInput?: Promise<void>;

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
      // Leave room for the peer's credit threshold even with a smaller ACK.
      if (stream.sendCredit < 256) { this.close(); return; }
      const failed = (): void => { if (this.stream === stream) this.close(); };
      const link = new ClipTransfer({
        pace: this.pace, waitForReceipt: true, aim: this.aim, nextId: this.nextId,
        active: () => this.sink.active(),
        maxPart: Math.floor(stream.sendCredit / 2) - HEADER,
        write: (bytes, current, last) => this.write(stream, bytes, current, last),
        large: () => this.sink.large(),
        offered: () => this.sink.offered(),
        progress: part => this.sink.progress(part),
        failed,
        image: (bytes, offer) => this.sink.image(bytes, offer),
      });
      this.link = link;
      this.sink.connected(link);
      stream.onClose(failed);
      stream.onEnd(failed);
      stream.onData(bytes => {
        if (this.closed || this.stream !== stream) return;
        try {
          stream.consume(bytes.length);
          link.read(bytes);
        } catch { this.close(); }
      });
    } catch { this.close(); }
  }

  // Control writes are ordered. The newest one covers the earlier inputs too.
  input(sent: Promise<void>): void {
    this.pendingInput = sent;
    const clear = (): void => { if (this.pendingInput === sent) this.pendingInput = undefined; };
    void sent.then(clear, clear);
  }

  private async write(stream: MuxStream, bytes: Uint8Array, current?: () => boolean,
    committingLast?: () => void): Promise<void> {
    const ordered = !!committingLast || bytes[1] === OFFER;
    let yieldToInput = false;
    do {
      while (ordered && this.pendingInput) await this.pendingInput;
      yieldToInput = false;
      await stream.write(bytes, {
        current: (): boolean => {
          if (this.closed || this.stream !== stream || (current && !current())) return false;
          yieldToInput = ordered && !!this.pendingInput;
          return !yieldToInput;
        },
        committing: committingLast,
        partial: (): void => this.reopen(stream),
      });
    } while (yieldToInput && !this.closed && this.stream === stream && (!current || current()));
  }

  // Never append a CANCEL header to an incomplete frame. Retire only this
  // stream and ignore its late callbacks, including errors from queued writes.
  private reopen(stream: MuxStream): void {
    if (this.closed || this.stream !== stream) return;
    this.stream = undefined;
    this.link?.close();
    this.link = undefined;
    this.sink.connected();
    this.started = false;
    void stream.cancel().then(() => this.connect()).catch(() => this.close());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.stream && !this.stream.closed) void this.stream.cancel().catch(() => {});
    this.link?.close();
    this.sink.connected();
  }
}
