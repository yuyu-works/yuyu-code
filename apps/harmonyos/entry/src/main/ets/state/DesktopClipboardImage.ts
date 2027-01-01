import type {
  ClipTransfer, DesktopClipSink, DesktopEvent, IncomingClip, RemoteDesktopInputEvent,
} from '../../../../../yuyu_kit/src/main/ets/index';

export interface DesktopImageData {
  mime: string;
  width: number;
  height: number;
  bytes: Uint8Array;
}

export type DesktopImageRead = (current: () => boolean) => Promise<DesktopImageData | 'large' | undefined>;

export interface ImageDestination {
  active(): boolean;
  invalidateText(): void;
  change?(): number | undefined;
  watch?(changed: () => void): () => void;
  write(bytes: Uint8Array, current: () => boolean, written: (change: number) => void): Promise<number | undefined>;
  notice(kind: 'large' | 'stored' | 'imageFailed'): void;
  publish(): void;
}

interface ImageJob {
  owner: DesktopClipboardImage;
  start(): Promise<void>;
  skip(): void;
}

// ImageKit retains its buffers until the native call and cleanup settle. A
// cancelled viewer or a pasteboard timeout cannot release this slot early.
class DesktopImageQueue {
  private running = false;
  private waiting?: ImageJob;

  enqueue(owner: DesktopClipboardImage, work: () => Promise<void>): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      this.waiting?.skip();
      this.waiting = {
        owner,
        start: async (): Promise<void> => {
          try {
            await work();
            resolve(true);
          } catch (error) {
            reject(error as Error);
          }
        },
        skip: (): void => resolve(false),
      };
      if (!this.running) void this.drain();
    });
  }

  cancel(owner: DesktopClipboardImage): void {
    if (this.waiting?.owner !== owner) return;
    this.waiting.skip();
    this.waiting = undefined;
  }

  private async drain(): Promise<void> {
    this.running = true;
    while (this.waiting) {
      const next = this.waiting;
      this.waiting = undefined;
      await next.start();
    }
    this.running = false;
  }
}

const imageQueue = new DesktopImageQueue();

// The system's change counter avoids keeping a second copy of an image. A
// number is remembered only after the local write or the remote receipt.
export class DesktopClipboardImage implements DesktopClipSink {
  private readonly destination: ImageDestination;
  private link?: ClipTransfer;
  private both?: number;
  private offeredChange?: number;
  private sequence = 0;
  private disarmedThrough = -1;
  private receipt = 0;
  private generation = 0;
  private retiredBefore = 0;
  private blurredAt = 0;
  private focus = 0;
  private unwatch?: () => void;
  private unchanged?: () => boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private fraction = 0;
  percent?: number;

  constructor(destination: ImageDestination) {
    this.destination = destination;
  }

  connected(link?: ClipTransfer): void {
    this.reset();
    this.link = link;
    this.destination.publish();
  }

  process(work: () => Promise<void>): Promise<boolean> {
    return imageQueue.enqueue(this, work);
  }

  active(): boolean { return this.destination.active(); }
  get enabled(): boolean { return !!this.link && this.active(); }
  get target(): number { return this.focus; }
  get revision(): number { return this.generation; }

  nextOrder(): number { return ++this.sequence; }

  // Only gestures started after the receipt can repeat the paste.
  pasteAction(change: number | undefined, order: number): 'new' | 'merge' | 'shortcut' {
    if (change === undefined) return 'new';
    if (change === this.offeredChange) return 'merge';
    if (change !== this.both) return 'new';
    return order > this.receipt ? 'shortcut' : 'merge';
  }

  // Input queued behind a text paste must not invalidate that text. A blur does.
  focused(target: number): boolean { return target >= this.blurredAt; }

  // A completed tap can still be waiting for a double click. Retire only
  // earlier paste requests. The eventual input records the focus change once.
  pendingTap(): void {
    this.disarmedThrough = this.sequence;
    this.link?.disarm();
  }

  targeted(target: number, order: number): boolean {
    return target === this.focus && order > this.disarmedThrough;
  }

  blur(): void {
    this.focus++;
    this.blurredAt = this.focus;
    this.link?.disarm();
  }

  note(event: RemoteDesktopInputEvent, queued = false): void {
    if (event.kind === 'text' ||
      ((event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up')) {
      this.focus++;
      // Queued input may reach the host after the final image fragment.
      if (queued) this.link?.disarm();
    }
  }

  offered(): void {
    const before = this.destination.change?.();
    let replaced = false;
    this.unwatch = this.destination.watch?.(() => { replaced = true; });
    this.unchanged = () => !replaced && (!this.destination.change ||
      (before !== undefined && this.destination.change() === before));
    imageQueue.cancel(this);
    this.generation++;
    this.retiredBefore = this.generation;
    this.offeredChange = undefined;
    this.both = undefined;
    this.destination.invalidateText();
  }

  async image(bytes: Uint8Array, offer: IncomingClip): Promise<void> {
    const unchanged = this.unchanged;
    const live = (): boolean => offer.current() && this.active();
    const current = (): boolean => live() && !!unchanged?.();
    if (!current()) return;
    const written = (change: number): void => {
      if (live()) this.both = change;
    };
    try {
      const change = await this.destination.write(bytes, current, written);
      if (change !== undefined && current()) written(change);
    } catch {
      if (current()) this.destination.notice('imageFailed');
      throw new Error('Image write failed');
    }
  }

  large(): void { this.destination.notice('large'); }

  status(message: DesktopEvent): void {
    if (!this.enabled) return;
    const status = message.status;
    if (status === 'large' && message.id === undefined) { this.large(); return; }
    if (status !== 'large' && status !== 'stored' && status !== 'pasted') return;
    const change = this.offeredChange;
    if (typeof message.id !== 'number' || !this.link?.receipt(message.id)) return;
    if (status === 'large') { this.large(); return; }
    this.both = change;
    this.receipt = this.nextOrder();
    if (status === 'stored') this.destination.notice('stored');
  }

  progress(part: number | null): void {
    if (part === null) {
      imageQueue.cancel(this);
      this.unwatch?.();
      this.unwatch = undefined;
      this.unchanged = undefined;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.offeredChange = undefined;
      if (this.percent === undefined) return;
      this.percent = undefined;
      this.destination.publish();
      return;
    }
    // Final bytes can precede the receipt or the system pasteboard write.
    this.fraction = Math.min(99, Math.floor(part * 100));
    const show = (): void => {
      if (this.percent === this.fraction) return;
      this.percent = this.fraction;
      this.destination.publish();
    };
    if (this.timer === undefined) this.timer = setTimeout(show, 500);
    if (this.percent !== undefined) show();
  }

  // Do not hold input behind a photo conversion or behind the remote receipt.
  paste(change: number | undefined, read: DesktopImageRead, target: number, revision: number,
    order: number = this.sequence): void {
    const link = this.link;
    if (!link || !this.active() || revision < this.retiredBefore) return;
    this.reset('current');
    this.destination.invalidateText();
    const id = this.generation;
    const current = (): boolean => id === this.generation && this.active();
    this.offeredChange = change;
    this.progress(0);
    const failed = (): void => {
      if (!current()) return;
      this.cancel('current');
      this.destination.notice('imageFailed');
    };
    void this.process(async (): Promise<void> => {
      // Let other ready gestures dequeue and supersede this copy before decoding.
      await Promise.resolve();
      if (!current()) return;
      const image = await read(current);
      if (!current()) return;
      if (image === 'large') { this.cancel('current'); this.large(); return; }
      if (!image) { failed(); return; }
      if (link.offer(image.bytes, true, () => this.targeted(target, order)) === undefined) this.cancel('current');
    }).then(started => {
      if (!started && current()) this.cancel('current');
    }).catch(failed);
  }

  // Replacing a local copy or failing to decode it leaves later gestures valid.
  // An explicit cancellation or an incoming copy retires their reads too.
  cancel(scope: 'current' | 'all' = 'all'): void {
    this.generation++;
    if (scope === 'all') this.retiredBefore = this.generation;
    this.link?.cancel();
    this.progress(null);
  }

  reset(scope: 'current' | 'all' = 'all'): void {
    this.cancel(scope);
    this.both = undefined;
  }
}
