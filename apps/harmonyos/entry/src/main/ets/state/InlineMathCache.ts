
export type InlineMathStatus = 'pending' | 'ready' | 'failed';

export const MAX_INLINE_MATH_TRANSIENT_RETRIES = 3;

export interface InlineMathRequest {
  key: string;
  tex: string;
  colorHex: string;
  fontSizeVp: number;
  dark: boolean;
  attempts?: number;
}

export interface InlineMathCacheEntry<TImage> {
  status: InlineMathStatus;
  image?: TImage;
  widthVp: number;
  heightVp: number;
  errorStart: number;
  isParseError: boolean;
}

export function argbHexToCssColor(hex: string): string {
  const clean = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    return clean;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(clean)) {
    const a = parseInt(clean.slice(1, 3), 16);
    const r = parseInt(clean.slice(3, 5), 16);
    const g = parseInt(clean.slice(5, 7), 16);
    const b = parseInt(clean.slice(7, 9), 16);
    const alpha = Math.round((a / 255) * 1000) / 1000;
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return '#1F1F1F';
}

export function buildInlineMathKey(
  tex: string,
  colorHex: string,
  fontSizeVp: number,
  dark: boolean,
): string {
  const bucketSize = Math.max(8, Math.round(fontSizeVp * 2) / 2);
  return `${dark ? '1' : '0'}|${colorHex}|${bucketSize}|${tex}`;
}

export function fitInlineMathSize(
  widthVp: number,
  heightVp: number,
  maxWidthVp: number,
): { width: number; height: number } {
  const safeW = Math.max(4, widthVp);
  const safeH = Math.max(8, heightVp);
  const limit = Math.max(48, maxWidthVp);
  if (safeW <= limit) {
    return { width: safeW, height: safeH };
  }
  const scale = limit / safeW;
  return {
    width: Math.max(4, Math.round(safeW * scale * 10) / 10),
    height: Math.max(8, Math.round(safeH * scale * 10) / 10),
  };
}

export class InlineMathCache<TImage> {
  private readonly maxKept: number;
  private readonly onDisposeImage?: (img: TImage) => void;
  private readonly entries: Map<string, InlineMathCacheEntry<TImage>> = new Map();
  private readonly requestSpecs: Map<string, InlineMathRequest> = new Map();
  private readonly pendingQueue: InlineMathRequest[] = [];
  private readonly queuedKeys: Set<string> = new Set();
  private readonly refCounts: Map<string, number> = new Map();
  private revision: number = 0;

  constructor(maxKept: number = 96, onDisposeImage?: (img: TImage) => void) {
    this.maxKept = Math.max(16, maxKept);
    this.onDisposeImage = onDisposeImage;
  }

  getRevision(): number {
    return this.revision;
  }

  hasPending(): boolean {
    return this.pendingQueue.length > 0;
  }

  peek(key: string): InlineMathCacheEntry<TImage> | undefined {
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  request(tex: string, colorHex: string, fontSizeVp: number, dark: boolean): boolean {
    const cleanTex = tex.trim();
    if (cleanTex.length === 0) return false;
    const key = buildInlineMathKey(cleanTex, colorHex, fontSizeVp, dark);
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      // Genuine KaTeX syntax errors (`isParseError: true`), in-flight pending items, and ready
      // bitmaps hit the cache; transient snapshot timeouts (`isParseError: false`) are re-queued.
      if (existing.status !== 'failed' || existing.isParseError) {
        this.entries.delete(key);
        this.entries.set(key, existing);
        return false;
      }
      this.entries.delete(key);
    }
    const normalizedSize = Math.max(8, Math.round(fontSizeVp * 2) / 2);
    const spec: InlineMathRequest = {
      key,
      tex: cleanTex,
      colorHex,
      fontSizeVp: normalizedSize,
      dark,
      attempts: 0,
    };
    this.requestSpecs.set(key, spec);
    this.entries.set(key, {
      status: 'pending',
      widthVp: 0,
      heightVp: 0,
      errorStart: -1,
      isParseError: false,
    });
    if (!this.queuedKeys.has(key)) {
      this.queuedKeys.add(key);
      this.pendingQueue.push(spec);
    }
    return true;
  }

  isRetained(key: string): boolean {
    return (this.refCounts.get(key) ?? 0) > 0;
  }

  /**
   * Restores or cleans up a claimed in-flight request when the off-screen host tears down
   * before `resolveReady` or `resolveFailed` settles it, preventing stranded `pending` entries.
   */
  requeueInFlight(req: InlineMathRequest): boolean {
    const cur = this.entries.get(req.key);
    if (cur === undefined || cur.status !== 'pending') {
      return false;
    }
    if (this.isRetained(req.key)) {
      if (!this.queuedKeys.has(req.key)) {
        this.queuedKeys.add(req.key);
        this.pendingQueue.unshift(req);
      }
      return true;
    }
    this.entries.delete(req.key);
    this.requestSpecs.delete(req.key);
    return false;
  }

  /**
   * Re-enqueues a still-retained formula after a bounded transient failure backoff so already-mounted
   * `MarkdownText` views heal automatically without requiring prop changes.
   */
  requeueForRetry(req: InlineMathRequest): boolean {
    if (!this.isRetained(req.key)) {
      return false;
    }
    const nextAttempt = (req.attempts ?? 0) + 1;
    if (nextAttempt > MAX_INLINE_MATH_TRANSIENT_RETRIES) {
      return false;
    }
    const cur = this.entries.get(req.key);
    if (cur === undefined || cur.status !== 'failed' || cur.isParseError) {
      return false;
    }
    this.entries.set(req.key, {
      status: 'pending',
      widthVp: 0,
      heightVp: 0,
      errorStart: -1,
      isParseError: false,
    });
    if (!this.queuedKeys.has(req.key)) {
      this.queuedKeys.add(req.key);
      this.pendingQueue.push({
        key: req.key,
        tex: req.tex,
        colorHex: req.colorHex,
        fontSizeVp: req.fontSizeVp,
        dark: req.dark,
        attempts: nextAttempt,
      });
    }
    return true;
  }

  /** Re-enqueues all currently retained transient-failed formulas (e.g. when returning to foreground). */
  retryRetainedTransientFailures(): boolean {
    let queuedAny = false;
    const retainedKeys = Array.from(this.refCounts.keys());
    for (let i = 0; i < retainedKeys.length; i++) {
      const key = retainedKeys[i];
      if ((this.refCounts.get(key) ?? 0) <= 0) continue;
      const cur = this.entries.get(key);
      if (cur === undefined || cur.status !== 'failed' || cur.isParseError) continue;
      const spec = this.requestSpecs.get(key);
      if (spec === undefined) continue;
      this.entries.set(key, {
        status: 'pending',
        widthVp: 0,
        heightVp: 0,
        errorStart: -1,
        isParseError: false,
      });
      if (!this.queuedKeys.has(key)) {
        this.queuedKeys.add(key);
        this.pendingQueue.push({
          key: spec.key,
          tex: spec.tex,
          colorHex: spec.colorHex,
          fontSizeVp: spec.fontSizeVp,
          dark: spec.dark,
          attempts: 0,
        });
      }
      queuedAny = true;
    }
    return queuedAny;
  }

  nextPending(): InlineMathRequest | undefined {
    const item = this.pendingQueue.shift();
    if (item !== undefined) {
      this.queuedKeys.delete(item.key);
    }
    return item;
  }

  resolveReady(key: string, img: TImage, widthVp: number, heightVp: number): number {
    const prev = this.entries.get(key);
    if (prev !== undefined && prev.image !== undefined && prev.image !== img && this.onDisposeImage !== undefined) {
      this.onDisposeImage(prev.image);
    }
    this.entries.delete(key);
    this.entries.set(key, {
      status: 'ready',
      image: img,
      widthVp: Math.max(4, widthVp),
      heightVp: Math.max(8, heightVp),
      errorStart: -1,
      isParseError: false,
    });
    this.evictIfNeeded();
    this.revision += 1;
    return this.revision;
  }

  resolveFailed(key: string, errorStart: number, isParseError: boolean): number {
    const prev = this.entries.get(key);
    if (prev !== undefined && prev.image !== undefined && this.onDisposeImage !== undefined) {
      this.onDisposeImage(prev.image);
    }
    this.entries.delete(key);
    this.entries.set(key, {
      status: 'failed',
      widthVp: 0,
      heightVp: 0,
      errorStart,
      isParseError,
    });
    this.evictIfNeeded();
    this.revision += 1;
    return this.revision;
  }

  retain(keys: string[]): void {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      this.refCounts.set(k, (this.refCounts.get(k) ?? 0) + 1);
    }
  }

  release(keys: string[]): void {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const next = (this.refCounts.get(k) ?? 0) - 1;
      if (next <= 0) {
        this.refCounts.delete(k);
      } else {
        this.refCounts.set(k, next);
      }
    }
    this.evictIfNeeded();
  }

  size(): number {
    return this.entries.size;
  }

  private evictIfNeeded(): void {
    if (this.entries.size <= this.maxKept) return;
    const keys = Array.from(this.entries.keys());
    for (let i = 0; i < keys.length && this.entries.size > this.maxKept; i++) {
      const k = keys[i];
      if ((this.refCounts.get(k) ?? 0) > 0) continue;
      const entry = this.entries.get(k);
      if (entry === undefined || entry.status === 'pending') continue;
      this.entries.delete(k);
      this.requestSpecs.delete(k);
      if (entry.image !== undefined && this.onDisposeImage !== undefined) {
        this.onDisposeImage(entry.image);
      }
    }
  }
}
