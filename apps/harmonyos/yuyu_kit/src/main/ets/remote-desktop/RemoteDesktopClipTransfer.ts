import { utf8Encode } from '../crypto/BaseEncoding';
import {
  CANCEL, ClipDecoder, ClipPace, CONTENT, HEADER, OFFER, PART, WANT, clipFrame, clipOffer, imageInfo,
} from './RemoteDesktopClip';
import type { ClipFrame, ClipImage } from './RemoteDesktopClip';

export interface IncomingClip {
  id: number;
  paste: boolean;
  current(): boolean;
}

export interface ClipOptions {
  write(bytes: Uint8Array, current?: () => boolean, committingLast?: () => void): Promise<void>;
  maxPart?: number;
  image(bytes: Uint8Array, offer: IncomingClip): Promise<void>;
  offered?(id: number): void;
  aim?(id: number): Promise<void>;
  nextId?(): number;
  waitForReceipt?: boolean;
  active?(): boolean;
  progress?(fraction: number | null): void;
  large?(): void;
  pace?: ClipPace;
  failed?(): void;
}

interface Incoming {
  id: number;
  image: ClipImage;
  bytes?: Uint8Array;
  offset: number;
  paste: boolean;
}

interface Outgoing {
  id: number;
  bytes?: Uint8Array;
  announced: boolean;
  armed: boolean;
  requested: boolean;
}

export class ClipTransfer {
  private readonly options: ClipOptions;
  private readonly pace: ClipPace;
  private readonly decoder = new ClipDecoder();
  private incoming?: Incoming;
  private outgoing?: Outgoing;
  private next = -1;
  private closed = false;

  constructor(options: ClipOptions) {
    this.options = options;
    this.pace = options.pace ?? new ClipPace();
  }

  get sending(): boolean { return this.outgoing !== undefined; }
  get busy(): boolean { return this.sending || this.incoming !== undefined; }

  private active(): boolean {
    return !this.closed && (this.options.active?.() ?? true);
  }

  offer(bytes: Uint8Array, paste = false, targeted?: () => boolean): number | undefined {
    if (!this.active()) return undefined;
    const image = imageInfo(bytes);
    if (!image || image === 'large') {
      if (image === 'large') this.options.large?.();
      return undefined;
    }
    this.cancel();
    this.next = this.options.nextId?.() ?? ((this.next + 2) >>> 0);
    const item: Outgoing = { id: this.next, bytes, announced: false, armed: false, requested: false };
    this.outgoing = item;
    this.options.progress?.(0);
    void this.announce(item, image, paste, targeted).catch(() => {
      if (this.outgoing === item) this.fail();
    });
    return item.id;
  }

  private current(item: Outgoing): boolean {
    if (this.outgoing !== item) return false;
    if (this.active()) return true;
    this.cancel();
    return false;
  }

  private async announce(item: Outgoing, image: ClipImage, paste: boolean, targeted?: () => boolean): Promise<void> {
    if (!this.current(item)) return;
    // Place the target on the input stream before offering over rd/clip.
    // A newer clipboard or a loss of control can supersede a waiting write.
    if (this.options.aim) await this.options.aim(item.id);
    if (!this.current(item) || !item.bytes) return;
    item.announced = true;
    const length = item.bytes.length;
    const meta = utf8Encode(JSON.stringify(image));
    const live = (): boolean => this.outgoing === item && this.active();
    if (paste && (!targeted || targeted())) {
      item.armed = true;
      let disarmed = false;
      await this.options.write(clipFrame(OFFER, item.id, length, meta, true), (): boolean => {
        if (!live()) return false;
        disarmed = !!targeted && !targeted();
        return !disarmed;
      });
      if (!disarmed || !this.current(item)) return;
      item.armed = false;
    }
    await this.options.write(clipFrame(OFFER, item.id, length, meta), live);
  }

  // An already announced paste cannot be edited. Retire its ID while
  // preserving the copy and progress for a new, store-only offer.
  disarm(): void {
    const item = this.outgoing;
    if (!item?.armed || !item.bytes) return;
    if (!this.active()) { this.cancel(); return; }
    const bytes = item.bytes;
    item.bytes = undefined;
    this.outgoing = undefined;
    this.send(CANCEL, item.id);
    this.offer(bytes);
  }

  read(chunk: Uint8Array): void {
    if (this.closed) return;
    try {
      for (const frame of this.decoder.push(chunk)) {
        if (this.closed) return;
        if (!this.active()) {
          this.cancel();
          if (frame.kind === OFFER) this.send(CANCEL, frame.id);
        } else if (frame.kind === OFFER) {
          this.accept(frame);
        } else if (frame.kind === CANCEL) {
          if (this.incoming?.id === frame.id || this.outgoing?.id === frame.id) this.clear();
        } else if (frame.kind === WANT) {
          const item = this.outgoing;
          if (item && item.id === frame.id && item.announced && !item.requested) {
            item.requested = true;
            void this.transmit(item).catch(() => {
              if (this.outgoing === item) this.fail();
            });
          }
        } else {
          this.receive(frame);
        }
      }
    } catch {
      this.fail();
    }
  }

  private accept(frame: ClipFrame): void {
    this.cancel();
    const image = clipOffer(frame);
    if (!image) return;
    if (image === 'invalid' || image === 'large') {
      this.send(CANCEL, frame.id);
      if (image === 'large') this.options.large?.();
      return;
    }
    const item: Incoming = { id: frame.id, image, bytes: new Uint8Array(frame.value), offset: 0, paste: frame.paste };
    this.incoming = item;
    this.options.offered?.(item.id);
    if (this.incoming === item) this.options.progress?.(0);
    if (this.incoming === item) this.send(WANT, item.id, () => this.incoming === item && this.active());
  }

  private receive(frame: ClipFrame): void {
    const item = this.incoming;
    if (!item || item.id !== frame.id || !item.bytes) return;
    const bytes = item.bytes;
    if (frame.value !== item.offset || item.offset + frame.data.length > bytes.length) {
      this.cancel();
      return;
    }
    bytes.set(frame.data, item.offset);
    item.offset += frame.data.length;
    this.options.progress?.(item.offset / bytes.length);
    if (this.incoming !== item || item.offset !== bytes.length) return;
    const info = imageInfo(bytes);
    if (!info || info === 'large' || info.mime !== item.image.mime ||
        info.width !== item.image.width || info.height !== item.image.height) {
      this.cancel();
      if (info === 'large') this.options.large?.();
      return;
    }
    item.bytes = undefined;
    const offer: IncomingClip = {
      id: item.id, paste: item.paste, current: () => this.incoming === item && this.active(),
    };
    void this.options.image(bytes, offer).then(
      () => { if (this.incoming === item) this.clear(); },
      () => { if (this.incoming === item) this.cancel(); },
    );
  }

  private async transmit(item: Outgoing): Promise<void> {
    const current = (): boolean => this.current(item);
    const limit = Math.min(PART, this.options.maxPart ?? PART);
    let offset = 0;
    while (current() && item.bytes) {
      const total = item.bytes.length;
      const end = Math.min(offset + limit, total);
      await this.pace.wait(HEADER + end - offset, current);
      if (!current() || !item.bytes) return;
      const part = clipFrame(CONTENT, item.id, offset, item.bytes.subarray(offset, end));
      // Keep the original available for a store-only replacement until the
      // final frame is committed. A receipt can arrive during that write.
      const release = (): void => { item.bytes = undefined; };
      await this.options.write(part, () => this.outgoing === item && this.active(), end === total ? release : undefined);
      if (end === total) release();
      if (!current()) return;
      offset = end;
      this.options.progress?.(end / total);
    }
    if (current() && !this.options.waitForReceipt) this.clear();
  }

  receipt(id: number): boolean {
    const item = this.outgoing;
    if (!item || item.id !== id || item.bytes || !this.current(item)) return false;
    this.clear();
    return true;
  }

  private send(kind: number, id: number, current?: () => boolean): void {
    void this.options.write(clipFrame(kind, id), current).catch(() => this.fail());
  }

  private clear(): void {
    if (!this.busy) return;
    if (this.incoming) this.incoming.bytes = undefined;
    if (this.outgoing) this.outgoing.bytes = undefined;
    this.incoming = undefined;
    this.outgoing = undefined;
    this.options.progress?.(null);
  }

  cancel(): void {
    const id = this.incoming?.id ?? (this.outgoing?.announced ? this.outgoing.id : undefined);
    this.clear();
    if (!this.closed && id !== undefined) this.send(CANCEL, id);
  }

  close(): void {
    this.closed = true;
    this.clear();
  }

  private fail(): void {
    if (this.closed) return;
    this.close();
    this.options.failed?.();
  }
}
