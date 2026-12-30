// Bounded in-memory LRU cache, in-flight request deduplication, and concurrency limiter
// for local images rendered inside `ui gallery` reply cards.

import { canonicalMediaFileKey, utf8Decode } from '../../../../../yuyu_kit/src/main/ets/index';
import { mediaBytesToDataUrl } from './MediaProtocol';
import type { MediaReadResult } from './MediaProtocol';

export interface LoadedGalleryImage {
  dataUrl: string;
  mimeType: string;
  width?: number;
  height?: number;
  size?: number;
}

export type GalleryImageErrorReason = 'not_found' | 'forbidden' | 'not_media' | 'failed';

export interface GalleryImageLoadResult {
  status: 'ready' | 'error' | 'non_image';
  image?: LoadedGalleryImage;
  retryable?: boolean;
  reason?: GalleryImageErrorReason;
}

export interface ReplyGalleryLoader {
  /** Synchronously returns a cached image for `path` if already loaded in memory. */
  peek(path: string): LoadedGalleryImage | undefined;
  /** Loads (or joins an in-flight load of) the image at `path`. `force` bypasses cache. */
  load(path: string, force?: boolean): Promise<GalleryImageLoadResult>;
  /** Removes a cached entry for `path` so the next load re-reads from the host. */
  invalidate(path: string): void;
}

export type GalleryMediaReader = (
  hostId: string,
  projectPath: string,
  path: string,
  sessionId?: string,
) => Promise<MediaReadResult>;

export type GallerySvgRasterizer = (svgText: string) => Promise<string>;

export interface ReplyGalleryCacheOptions {
  maxEntries?: number;
  maxChars?: number;
  maxConcurrent?: number;
}

interface QueueWaiter {
  resolve: () => void;
}

const DEFAULT_MAX_ENTRIES = 48;
const DEFAULT_MAX_CHARS = 24 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT = 3;
const EXTERNAL_WEB_RE = /^https?:\/\//i;

export function isGalleryExternalUrl(path: string): boolean {
  return EXTERNAL_WEB_RE.test(path.trim());
}

export function isGallerySvg(path: string, mimeType?: string): boolean {
  const mime = (mimeType ?? '').trim().toLowerCase();
  if (mime.includes('svg')) return true;
  const clean = path.split(/[?#]/)[0].trim().toLowerCase();
  return clean.endsWith('.svg');
}

export function inferGalleryImageMime(path: string, reportedMime?: string): string {
  const mime = (reportedMime ?? '').trim().toLowerCase();
  if (mime.startsWith('image/')) {
    const semi = mime.indexOf(';');
    return semi > 0 ? mime.slice(0, semi).trim() : mime;
  }
  const clean = path.split(/[?#]/)[0].trim().toLowerCase();
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  if (clean.endsWith('.bmp')) return 'image/bmp';
  if (clean.endsWith('.avif')) return 'image/avif';
  if (clean.endsWith('.ico')) return 'image/x-icon';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  return 'image/png';
}

export class ReplyGalleryCache {
  private readonly reader: GalleryMediaReader;
  private readonly svgRasterizer?: GallerySvgRasterizer;
  private readonly maxEntries: number;
  private readonly maxChars: number;
  private readonly maxConcurrent: number;
  private readonly entries: Map<string, LoadedGalleryImage> = new Map();
  private readonly inFlight: Map<string, Promise<GalleryImageLoadResult>> = new Map();
  private readonly loaders: Map<string, ReplyGalleryLoader> = new Map();
  private readonly waiters: QueueWaiter[] = [];
  private activeLoads: number = 0;
  private totalChars: number = 0;

  constructor(
    reader: GalleryMediaReader,
    svgRasterizer?: GallerySvgRasterizer,
    options?: ReplyGalleryCacheOptions,
  ) {
    this.reader = reader;
    this.svgRasterizer = svgRasterizer;
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxChars = Math.max(1024, options?.maxChars ?? DEFAULT_MAX_CHARS);
    this.maxConcurrent = Math.max(1, options?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  }

  private cacheKey(hostId: string, projectPath: string, path: string, sessionId?: string): string {
    const canonical = canonicalMediaFileKey(path, projectPath);
    return `${hostId}\n${projectPath}\n${sessionId ?? ''}\n${canonical}`;
  }

  private peekByKey(key: string): LoadedGalleryImage | undefined {
    const hit = this.entries.get(key);
    if (hit === undefined) return undefined;
    // Refresh LRU recency.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  private deleteByKey(key: string): void {
    const existing = this.entries.get(key);
    if (existing === undefined) return;
    this.entries.delete(key);
    this.totalChars = Math.max(0, this.totalChars - existing.dataUrl.length);
  }

  private storeByKey(key: string, image: LoadedGalleryImage): void {
    this.deleteByKey(key);
    const cost = image.dataUrl.length;
    if (cost > this.maxChars) return;
    while (this.entries.size >= this.maxEntries || this.totalChars + cost > this.maxChars) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.deleteByKey(oldest.value);
    }
    this.entries.set(key, image);
    this.totalChars += cost;
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeLoads < this.maxConcurrent) {
      this.activeLoads++;
      return;
    }
    await new Promise<void>((resolve: () => void): void => {
      this.waiters.push({ resolve });
    });
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next !== undefined) {
      next.resolve();
      return;
    }
    this.activeLoads = Math.max(0, this.activeLoads - 1);
  }

  peek(hostId: string, projectPath: string, path: string, sessionId?: string): LoadedGalleryImage | undefined {
    if (hostId.length === 0 || path.length === 0 || isGalleryExternalUrl(path)) return undefined;
    return this.peekByKey(this.cacheKey(hostId, projectPath, path, sessionId));
  }

  invalidate(hostId: string, projectPath: string, path: string, sessionId?: string): void {
    if (hostId.length === 0 || path.length === 0) return;
    this.deleteByKey(this.cacheKey(hostId, projectPath, path, sessionId));
  }

  async load(
    hostId: string,
    projectPath: string,
    path: string,
    sessionId?: string,
    force: boolean = false,
  ): Promise<GalleryImageLoadResult> {
    if (hostId.length === 0 || path.length === 0 || isGalleryExternalUrl(path)) {
      return { status: 'error', retryable: false, reason: 'not_found' };
    }
    const key = this.cacheKey(hostId, projectPath, path, sessionId);
    if (force) {
      this.deleteByKey(key);
    } else {
      const cached = this.peekByKey(key);
      if (cached !== undefined) {
        return { status: 'ready', image: cached };
      }
    }
    const existing = this.inFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const task: Promise<GalleryImageLoadResult> = this.runFetch(key, hostId, projectPath, path, sessionId)
      .finally((): void => {
        if (this.inFlight.get(key) === task) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, task);
    return task;
  }

  private async runFetch(
    key: string,
    hostId: string,
    projectPath: string,
    path: string,
    sessionId?: string,
  ): Promise<GalleryImageLoadResult> {
    await this.acquireSlot();
    try {
      const res = await this.reader(hostId, projectPath, path, sessionId);
      if (res.kind !== 'granted') {
        if (res.kind === 'not_found') {
          return { status: 'error', retryable: true, reason: 'not_found' };
        }
        if (res.kind === 'forbidden') {
          return { status: 'error', retryable: true, reason: 'forbidden' };
        }
        if (res.kind === 'not_media') {
          return { status: 'error', retryable: false, reason: 'not_media' };
        }
        return { status: 'error', retryable: true, reason: 'failed' };
      }

      if (res.media !== undefined && res.media.kind !== 'image') {
        return { status: 'non_image', retryable: false };
      }

      if (isGallerySvg(path, res.media?.mimeType)) {
        if (this.svgRasterizer !== undefined && res.bytes !== undefined && res.bytes.byteLength > 0) {
          try {
            const pngUrl = await this.svgRasterizer(utf8Decode(res.bytes));
            if (pngUrl.length > 0) {
              const svgImg: LoadedGalleryImage = {
                dataUrl: pngUrl,
                mimeType: 'image/png',
                width: res.media?.width,
                height: res.media?.height,
                size: res.media?.size ?? res.length,
              };
              this.storeByKey(key, svgImg);
              return { status: 'ready', image: svgImg };
            }
          } catch {
            // Fall through to error state if SVG rasterization fails.
          }
        }
        return { status: 'error', retryable: false, reason: 'not_media' };
      }

      if (res.bytesBase64 !== undefined && res.bytesBase64.length > 0) {
        const mime = inferGalleryImageMime(path, res.media?.mimeType);
        const dataUrl = mediaBytesToDataUrl(res.bytesBase64, mime);
        const loaded: LoadedGalleryImage = {
          dataUrl,
          mimeType: mime,
          width: res.media?.width,
          height: res.media?.height,
          size: res.media?.size ?? res.length,
        };
        this.storeByKey(key, loaded);
        return { status: 'ready', image: loaded };
      }
      return { status: 'error', retryable: true, reason: 'failed' };
    } catch {
      return { status: 'error', retryable: true, reason: 'failed' };
    } finally {
      this.releaseSlot();
    }
  }

  /** Returns a stable session-scoped loader handle for `ReplyGalleryCard`. */
  loaderFor(hostId: string, projectPath: string, sessionId?: string): ReplyGalleryLoader {
    const scopeKey = `${hostId}\n${projectPath}\n${sessionId ?? ''}`;
    const existing = this.loaders.get(scopeKey);
    if (existing !== undefined) return existing;
    const loader: ReplyGalleryLoader = {
      peek: (path: string): LoadedGalleryImage | undefined =>
        this.peek(hostId, projectPath, path, sessionId),
      load: (path: string, force?: boolean): Promise<GalleryImageLoadResult> =>
        this.load(hostId, projectPath, path, sessionId, force === true),
      invalidate: (path: string): void =>
        this.invalidate(hostId, projectPath, path, sessionId),
    };
    if (this.loaders.size >= 32) {
      const oldest = this.loaders.keys().next();
      if (oldest.done !== true) this.loaders.delete(oldest.value);
    }
    this.loaders.set(scopeKey, loader);
    return loader;
  }

  size(): number {
    return this.entries.size;
  }

  clearAll(): void {
    this.entries.clear();
    this.totalChars = 0;
  }
}
