import {
  REMOTE_DESKTOP_MAX_CURSOR_IMAGES,
  isRemoteDesktopCursorImageId,
} from './RemoteDesktopCursorImage';
import type { RemoteDesktopCursorImage, RemoteDesktopCursorState } from './RemoteDesktopCursorImage';

export interface ReleasableCursorBitmap {
  release(): Promise<void> | void;
}

export interface DecodedCursorPicture<T> {
  readonly id: string;
  readonly bitmap: T;
  readonly width: number;
  readonly height: number;
  readonly hotX: number;
  readonly hotY: number;
}

export interface RemoteDesktopCursorCacheOptions<T> {
  decode: (image: RemoteDesktopCursorImage) => Promise<T | null | undefined>;
  release?: (bitmap: T, published: boolean) => void;
  onChange?: () => void;
  maxEntries?: number;
}

interface CacheEntry<T> {
  state: 'decoding' | 'ready' | 'failed';
  picture?: DecodedCursorPicture<T>;
  published: boolean;
}

interface PendingRelease<T> {
  bitmap: T;
  published: boolean;
}

function defaultRelease(bitmap: unknown): void {
  if (!bitmap || typeof bitmap !== 'object') return;
  const releaser = (bitmap as Partial<ReleasableCursorBitmap>).release;
  if (typeof releaser !== 'function') return;
  try {
    void Promise.resolve(releaser.call(bitmap)).catch((): void => {});
  } catch {
    // Ignore errors from an already-disposed bitmap.
  }
}

export class RemoteDesktopCursorCache<T> {
  private readonly decode: (image: RemoteDesktopCursorImage) => Promise<T | null | undefined>;
  private readonly releaseOption?: (bitmap: T, published: boolean) => void;
  private readonly onChange?: () => void;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly order: string[] = [];
  private generation = 0;
  private viewerId?: string;
  private supported = false;
  private activeVisible = false;
  private activeImageId?: string;
  private lastShown?: DecodedCursorPicture<T>;

  constructor(options: RemoteDesktopCursorCacheOptions<T>) {
    this.decode = options.decode;
    this.releaseOption = options.release;
    this.onChange = options.onChange;
    this.maxEntries = options.maxEntries !== undefined && options.maxEntries > 0
      ? options.maxEntries
      : REMOTE_DESKTOP_MAX_CURSOR_IMAGES;
  }

  get enabled(): boolean {
    return this.supported;
  }

  get size(): number {
    return this.entries.size;
  }

  ready(viewerId: string, supported: boolean): void {
    if (this.viewerId !== viewerId || this.supported !== supported) {
      this.reset();
    }
    this.viewerId = viewerId;
    this.supported = supported;
  }

  reset(): void {
    this.generation++;
    const toRelease: PendingRelease<T>[] = [];
    for (const entry of this.entries.values()) {
      if (entry.picture !== undefined) {
        toRelease.push({ bitmap: entry.picture.bitmap, published: entry.published });
      }
    }
    const hadShown = this.lastShown !== undefined;
    this.entries.clear();
    this.order.length = 0;
    this.viewerId = undefined;
    this.supported = false;
    this.activeVisible = false;
    this.activeImageId = undefined;
    this.lastShown = undefined;
    if (hadShown) this.onChange?.();
    for (let i = 0; i < toRelease.length; i++) {
      this.disposeBitmap(toRelease[i].bitmap, toRelease[i].published);
    }
  }

  clearSelection(): void {
    const hadShown = this.lastShown !== undefined;
    this.activeVisible = false;
    this.activeImageId = undefined;
    this.lastShown = undefined;
    if (hadShown) this.onChange?.();
  }

  add(image: RemoteDesktopCursorImage): Promise<void> | undefined {
    const id = image.id;
    if (!this.supported || this.entries.has(id)) return undefined;
    if (this.order.length >= this.maxEntries) {
      const oldest = this.order.shift();
      if (oldest !== undefined) {
        const removed = this.entries.get(oldest);
        this.entries.delete(oldest);
        if (this.lastShown?.id === oldest) {
          this.lastShown = undefined;
          this.onChange?.();
        }
        if (removed?.picture !== undefined) {
          this.disposeBitmap(removed.picture.bitmap, removed.published);
        }
      }
    }
    const entry: CacheEntry<T> = { state: 'decoding', published: false };
    this.order.push(id);
    this.entries.set(id, entry);
    const generation = this.generation;
    return this.decodeEntry(image, entry, generation);
  }

  select(visible: boolean, imageId?: string): DecodedCursorPicture<T> | undefined {
    this.activeVisible = visible;
    this.activeImageId = this.supported && visible && imageId !== undefined && isRemoteDesktopCursorImageId(imageId)
      ? imageId
      : undefined;
    const resolved = this.resolveCurrent();
    this.lastShown = resolved;
    return resolved;
  }

  current(): DecodedCursorPicture<T> | undefined {
    const resolved = this.resolveCurrent();
    this.lastShown = resolved;
    return resolved;
  }

  pictureFor(state: Pick<RemoteDesktopCursorState, 'visible' | 'image'>): DecodedCursorPicture<T> | undefined {
    if (!this.supported || !state.visible || state.image === undefined) return undefined;
    const entry = this.entries.get(state.image);
    if (!entry?.picture) return undefined;
    entry.published = true;
    return entry.picture;
  }

  private resolveCurrent(): DecodedCursorPicture<T> | undefined {
    if (!this.supported || !this.activeVisible || this.activeImageId === undefined) return undefined;
    const entry = this.entries.get(this.activeImageId);
    if (!entry?.picture) return undefined;
    entry.published = true;
    return entry.picture;
  }

  private async decodeEntry(
    image: RemoteDesktopCursorImage,
    entry: CacheEntry<T>,
    generation: number,
  ): Promise<void> {
    let bitmap: T | null | undefined = undefined;
    try {
      bitmap = await this.decode(image);
    } catch {
      bitmap = undefined;
    }
    if (generation !== this.generation || this.entries.get(image.id) !== entry) {
      if (bitmap !== null && bitmap !== undefined) {
        this.disposeBitmap(bitmap, false);
      }
      return;
    }
    if (bitmap === null || bitmap === undefined) {
      entry.state = 'failed';
      return;
    }
    entry.state = 'ready';
    entry.picture = {
      id: image.id,
      bitmap,
      width: image.displayWidth,
      height: image.displayHeight,
      hotX: image.displayHotX,
      hotY: image.displayHotY,
    };
    if (this.activeVisible && this.activeImageId === image.id) {
      entry.published = true;
      this.lastShown = entry.picture;
      this.onChange?.();
    }
  }

  private disposeBitmap(bitmap: T, published: boolean): void {
    if (this.releaseOption !== undefined) {
      try {
        this.releaseOption(bitmap, published);
      } catch {
        // Ignore release errors from an already-disposed bitmap.
      }
      return;
    }
    defaultRelease(bitmap);
  }
}
