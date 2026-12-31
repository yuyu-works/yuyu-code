import type { ClientDataLane } from './ClientDataLane';
import { DesktopMediaLine } from './DesktopMediaLine';
import type { DesktopMediaOptions } from './DesktopMediaLine';
import { CursorGate, InputCopies } from './MediaCopies';
import type { CopyClock } from './MediaCopies';
import { MediaDisplay } from './MediaProtocol';
import type { RemoteDesktopVideoPacket } from './RemoteDesktopBinary';
import type { DesktopEvent } from './RemoteDesktopClient';

interface MediaSink {
  now(): number;
  ping(id: number): void;
  cursor(message: DesktopEvent): void;
  show(packet: RemoteDesktopVideoPacket): void;
  changed(active: boolean): void;
  overflow(): void;
}

const RETRIES = [30000, 60000, 120000, 300000];

// A viewer keeps its picture serial, cursor gate and reliable input counter
// across attempts. A replacement data connection gets a new viewer.
export class RemoteDesktopMedia {
  private readonly lane: ClientDataLane;
  private readonly viewerId: string;
  private readonly options: DesktopMediaOptions;
  private readonly sink: MediaSink;
  private readonly clock: CopyClock;
  private readonly inputs: InputCopies;
  private readonly cursors = new CursorGate();
  private readonly display: MediaDisplay;
  private line?: DesktopMediaLine;
  private cancel?: () => void;
  private serial = 0;
  private awaiting?: number;
  private sent = 0;
  private samples = 0;
  private shortest = Infinity;
  private switched?: number;
  private shortRuns = 0;
  private failures = 0;
  private lastAck = -Infinity;
  private ready = false;
  private shown = false;
  private paused = false;
  private closed = false;
  private testing = false;
  private controller = '';

  constructor(lane: ClientDataLane, viewerId: string, options: DesktopMediaOptions, sink: MediaSink) {
    this.lane = lane;
    this.viewerId = viewerId;
    this.options = options;
    this.sink = sink;
    this.clock = options.clock ?? {
      now: sink.now,
      after: (ms: number, run: () => void): (() => void) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    };
    this.inputs = new InputCopies(this.clock, data => this.line?.sendSide(data));
    this.display = new MediaDisplay(packet => {
      if (this.display.source === 'media' && this.switched === undefined) {
        this.switched = this.clock.now();
        this.lastAck = -Infinity;
        sink.changed(true);
      }
      sink.show(packet);
    });
  }

  video(packet: RemoteDesktopVideoPacket): void {
    this.display.video(packet);
  }

  presented(): void {
    if (this.display.source !== 'video' || this.paused) return;
    this.shown = true;
    this.tryMedia();
  }

  get active(): boolean { return this.switched !== undefined; }

  reportDecode(): boolean {
    if (!this.active) return true;
    const now = this.clock.now();
    if (now - this.lastAck < 500) return false;
    this.lastAck = now;
    return true;
  }

  take(message: DesktopEvent): DesktopEvent {
    return this.inputs.take(message);
  }

  control(message: DesktopEvent): boolean {
    if (message.type === 'session.pong' && typeof message.id === 'number' && message.id < 0) {
      if (message.id === this.awaiting) this.sample(true);
      return false;
    }
    if (message.type === 'cursor.image' && typeof message.id === 'string') this.cursors.image(message.id);
    if (message.type === 'cursor.state') return this.cursors.reliable(message);
    if (message.type === 'session.ready' || message.type === 'mode.changed') {
      const id = (message.activeController as DesktopEvent | undefined)?.viewerId;
      const controller = typeof id === 'string' ? id : '';
      if (message.type === 'mode.changed' || (this.ready && this.controller !== controller)) this.reset();
      this.controller = controller;
      if (message.type === 'session.ready') {
        this.ready = message.codec === 'h264' && Array.isArray(message.capabilities) &&
          message.capabilities.includes('video.rate');
        if (!this.ready) this.reset();
        else this.tryMedia();
      }
    }
    return true;
  }

  private tryMedia(): void {
    if (this.testing || !this.ready || !this.shown || this.paused || this.closed) return;
    this.testing = true;
    this.samples = 0;
    this.shortest = Infinity;
    this.probe();
  }

  private probe(): void {
    this.awaiting = --this.serial;
    this.sent = this.clock.now();
    this.cancel = this.clock.after(2000, () => this.sample(false));
    this.sink.ping(this.awaiting);
  }

  private sample(answered: boolean): void {
    this.cancel?.();
    this.awaiting = undefined;
    if (answered) this.shortest = Math.min(this.shortest, this.clock.now() - this.sent);
    if (++this.samples < 3) this.cancel = this.clock.after(200, () => this.probe());
    else if (this.shortest >= 25) this.connect();
  }

  private connect(): void {
    if (!this.testing || this.closed || this.line || this.lane.closed) return;
    const line = new DesktopMediaLine(this.clock, {
      opened: () => this.inputs.setOpen(true),
      picture: bytes => this.display.media(bytes),
      side: bytes => {
        const cursor = this.cursors.copy(bytes);
        if (cursor) this.sink.cursor(cursor);
      },
      back: overflow => this.back(overflow),
    });
    this.line = line;
    void line.connect(this.lane, this.viewerId, this.options);
  }

  overflow(): void {
    if (this.active) this.line?.overflow();
  }

  private back(overflow: boolean): void {
    this.line = undefined;
    this.inputs.setOpen(false);
    this.display.disconnect(overflow);
    const ran = this.switched === undefined ? 0 : this.clock.now() - this.switched;
    if (this.active) {
      this.switched = undefined;
      this.sink.changed(false);
    }
    if (overflow && !this.closed) this.sink.overflow();
    if (!this.testing || this.closed || this.lane.closed) return;
    if (ran >= 60000) {
      this.shortRuns = 0;
      this.failures = 0;
    } else this.shortRuns++;
    const wait = ran >= 10000 && this.shortRuns < 3 ? 3000 :
      RETRIES[Math.min(this.failures++, RETRIES.length - 1)];
    this.cancel = this.clock.after(wait, () => this.connect());
  }

  pause(paused: boolean): void {
    this.paused = paused;
    if (paused) this.reset();
  }

  reset(): void {
    this.testing = false;
    this.shown = false;
    this.awaiting = undefined;
    this.cancel?.();
    this.cancel = undefined;
    this.line?.close();
  }

  replaceVideo(): void {
    this.reset();
    this.display.replaceVideo();
  }

  close(): void {
    this.closed = true;
    this.reset();
    this.display.close();
  }
}
