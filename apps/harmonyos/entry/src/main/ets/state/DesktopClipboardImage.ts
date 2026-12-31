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
  write(bytes: Uint8Array, current: () => boolean): Promise<number | undefined>;
  notice(kind: 'large' | 'stored' | 'imageFailed'): void;
  publish(): void;
}

// The system's change counter avoids keeping a second copy of an image. A
// number is remembered only after the local write or the remote receipt.
export class DesktopClipboardImage implements DesktopClipSink {
  private readonly destination: ImageDestination;
  private link?: ClipTransfer;
  private both?: number;
  private offeredChange?: number;
  private generation = 0;
  private reading = false;
  private focus = 0;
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

  active(): boolean { return this.destination.active(); }
  get enabled(): boolean { return !!this.link && this.active(); }
  get target(): number { return this.focus; }
  get revision(): number { return this.generation; }

  shared(change: number): boolean { return !!change && change === this.both; }

  repeat(change?: number): boolean {
    if (!this.reading && !this.link?.sending) return false;
    if (!change || !this.offeredChange || change === this.offeredChange) return true;
    this.cancel();
    return false;
  }

  blur(): void { this.focus++; }

  note(event: RemoteDesktopInputEvent): void {
    if (event.kind === 'text' ||
      ((event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up')) this.focus++;
  }

  offered(): void {
    this.generation++;
    this.reading = false;
    this.both = undefined;
    this.destination.invalidateText();
  }

  async image(bytes: Uint8Array, offer: IncomingClip): Promise<void> {
    const current = (): boolean => offer.current() && this.active();
    try {
      const change = await this.destination.write(bytes, current);
      if (current()) this.both = change;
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
    if (status === 'stored') this.destination.notice('stored');
  }

  progress(part: number | null): void {
    if (part === null) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.offeredChange = undefined;
      if (this.percent === undefined) return;
      this.percent = undefined;
      this.destination.publish();
      return;
    }
    this.fraction = Math.floor(part * 100);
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
    shortcut: () => void): void {
    const link = this.link;
    if (!link || !this.active() || this.reading || link.sending || revision !== this.generation) return;
    if (change && change === this.both) {
      if (target === this.focus) shortcut();
      return;
    }
    this.cancel();
    this.destination.invalidateText();
    this.both = undefined;
    const id = this.generation;
    const current = (): boolean => id === this.generation && this.active();
    this.offeredChange = change;
    this.reading = true;
    this.progress(0);
    const failed = (): void => {
      if (!current()) return;
      this.cancel();
      this.destination.notice('imageFailed');
    };
    void Promise.resolve().then(() => current() ? read(current) : undefined).then(image => {
      if (!current()) return;
      this.reading = false;
      if (image === 'large') { this.cancel(); this.large(); return; }
      if (!image) { failed(); return; }
      if (link.offer(image.bytes, true, () => target === this.focus) === undefined) this.cancel();
    }).catch(failed);
  }

  cancel(): void {
    this.generation++;
    this.reading = false;
    this.link?.cancel();
    this.progress(null);
  }

  reset(): void {
    this.cancel();
    this.both = undefined;
  }
}
