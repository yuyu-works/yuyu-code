// Pure queue, LRU cache, font-size scaling, and snapshot verification state machine for off-screen KaTeX rendering
// (covers both inline and display math blocks, with reference counting to keep on-screen bitmaps alive).

export type InlineMathStatus = 'pending' | 'ready' | 'failed';
export type SnapshotPixelFormat = 'bgra' | 'rgba';
export type SnapshotVerifyResult = 'ok' | 'stale' | 'blank';

export const MAX_INLINE_MATH_TRANSIENT_RETRIES = 3;
export const DEFAULT_USER_MATH_WIDTH_VP = 300;
export const DEFAULT_BLOCK_MATH_WIDTH_VP = 320;
export const MAX_MATH_SNAPSHOT_PIXELS = 8_000_000;
export const MAX_MATH_SNAPSHOT_WIDTH_PX = 8192;
export const MAX_MATH_SNAPSHOT_HEIGHT_PX = 4096;

export interface MathSnapshotSize {
  pxW: number;
  pxTotalH: number;
}

export interface SentinelRgb {
  r: number;
  g: number;
  b: number;
}

export interface InlineMathRequest {
  key: string;
  tex: string;
  colorHex: string;
  fontSizeVp: number;
  dark: boolean;
  display?: boolean;
  attempts?: number;
}

export interface InlineMathCacheEntry<TImage> {
  status: InlineMathStatus;
  image?: TImage;
  widthVp: number;
  heightVp: number;
  errorStart: number;
  isParseError: boolean;
  sourceFallback?: boolean;
  errorMessage?: string;
}

/**
 * Converts ArkUI hex colors (`#RRGGBB` or `#AARRGGBB`) into standard CSS colors so `#AARRGGBB`
 * (such as `#CC000000`) is never misparsed by Chromium as `#RRGGBBAA`.
 */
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

/**
 * Computes the effective `vp` font size matching ArkUI `fp` text rendering (`scaledFp * systemFontScale`).
 * When text size follows the system, `scaledFp` is unscaled and `systemFontScale` enlarges it;
 * when pinned in Appearance, `scaledFp` compensates by `1 / systemFontScale`, so multiplying back yields exact `vp`.
 */
export function computeEffectiveFontVp(scaledFp: number, systemFontScale: number): number {
  const safeFp = Number.isFinite(scaledFp) && scaledFp > 0 ? scaledFp : 16;
  const safeScale = Number.isFinite(systemFontScale) && systemFontScale > 0 ? systemFontScale : 1;
  return Math.max(8, Math.round(safeFp * safeScale * 10) / 10);
}

/**
 * Builds a normalized math cache key. Font sizes bucket to 0.5vp to avoid duplicate renders from float jitter,
 * and display blocks carry a `D|` prefix so inline and display renders never collide.
 */
export function buildInlineMathKey(
  tex: string,
  colorHex: string,
  fontSizeVp: number,
  dark: boolean,
  display: boolean = false,
): string {
  const bucketSize = Math.max(8, Math.round(fontSizeVp * 2) / 2);
  const prefix = display ? 'D|' : '';
  return `${prefix}${dark ? '1' : '0'}|${colorHex}|${bucketSize}|${tex}`;
}

/** Returns whether a TeX formula is expected to draw visible ink (false only for pure whitespace / spacing commands). */
export function formulaExpectsVisibleInk(tex: string): boolean {
  let stripped = tex.replace(/\\(?:qquad|quad|enspace|thinspace|medspace|thickspace|negthinspace|space|phantom\{[^{}]*\}|hphantom\{[^{}]*\}|vphantom\{[^{}]*\}|hspace\*?\{[^{}]*\}|mkern\s*[^\s]+|kern\s*[^\s]+|[,;:! ])/g, '');
  stripped = stripped.replace(/[\s~{}]+/g, '');
  return stripped.length > 0;
}

const SENTINEL_PALETTE: SentinelRgb[] = [
  { r: 224, g: 48, b: 48 },
  { r: 40, g: 184, b: 64 },
  { r: 48, g: 96, b: 224 },
  { r: 216, g: 144, b: 24 },
  { r: 168, g: 48, b: 208 },
  { r: 24, g: 176, b: 192 },
  { r: 224, g: 64, b: 152 },
  { r: 120, g: 176, b: 32 },
];

/** Deterministic high-contrast sentinel color per render token so consecutive renders always differ. */
export function sentinelRgbForToken(token: number): SentinelRgb {
  const idx = Math.abs(Math.floor(token)) % SENTINEL_PALETTE.length;
  return SENTINEL_PALETTE[idx];
}

/**
 * Verifies an off-screen math snapshot buffer before cropping and caching:
 * 1. Confirms the paint sentinel pixel below the formula matches the current render token (prevents stale-frame mix-ups).
 * 2. Confirms the formula region `[0, cropHeight)` contains visible ink when `expectsInk` is true (prevents blank caches).
 */
export function verifyMathSnapshotBuffer(
  bytes: Uint8Array,
  width: number,
  height: number,
  cropHeight: number,
  pixelFormat: SnapshotPixelFormat,
  sentinelX: number,
  sentinelY: number,
  expectedSentinel: SentinelRgb,
  expectsInk: boolean,
): SnapshotVerifyResult {
  if (width <= 0 || height <= 0 || cropHeight <= 0 || bytes.length < width * height * 4) {
    return 'blank';
  }
  const sx = Math.max(0, Math.min(width - 1, Math.floor(sentinelX)));
  const sy = Math.max(0, Math.min(height - 1, Math.floor(sentinelY)));
  const so = (sy * width + sx) * 4;
  const r = pixelFormat === 'bgra' ? bytes[so + 2] : bytes[so];
  const g = bytes[so + 1];
  const b = pixelFormat === 'bgra' ? bytes[so] : bytes[so + 2];
  const a = bytes[so + 3];
  const tol = 20;
  if (
    a < 200 ||
    Math.abs(r - expectedSentinel.r) > tol ||
    Math.abs(g - expectedSentinel.g) > tol ||
    Math.abs(b - expectedSentinel.b) > tol
  ) {
    return 'stale';
  }
  if (!expectsInk) {
    return 'ok';
  }
  const safeCropH = Math.min(height, cropHeight);
  const stepX = width > 200 ? 2 : 1;
  const stepY = safeCropH > 120 ? 2 : 1;
  for (let y = 0; y < safeCropH; y += stepY) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += stepX) {
      if (bytes[rowOff + x * 4 + 3] > 12) {
        return 'ok';
      }
    }
  }
  // Fall back to a full stride-1 scan on sparse single-pixel strokes before declaring blank.
  if (stepX > 1 || stepY > 1) {
    for (let y = 0; y < safeCropH; y++) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (bytes[rowOff + x * 4 + 3] > 12) {
          return 'ok';
        }
      }
    }
  }
  return 'blank';
}

/**
 * Resolves the available horizontal layout width for math sizing:
 * - An explicit outer `availableWidthVp` always wins when valid.
 * - User bubbles (`user === true`) size to `auto`, so their own measured width reflects current
 *   content rather than available space and falls back to `DEFAULT_USER_MATH_WIDTH_VP` when no
 *   outer width is passed.
 * - Full-width blocks (`user === false`) use their own measured container width.
 */
export function resolveMathContainerWidthVp(
  user: boolean,
  measuredWidthVp: number,
  availableWidthVp: number = 0,
): number {
  if (Number.isFinite(availableWidthVp) && availableWidthVp >= 120) {
    return availableWidthVp;
  }
  if (user) {
    return DEFAULT_USER_MATH_WIDTH_VP;
  }
  return Number.isFinite(measuredWidthVp) && measuredWidthVp >= 120
    ? measuredWidthVp
    : DEFAULT_BLOCK_MATH_WIDTH_VP;
}

/** Computes the maximum inline math width inside a container with the given horizontal indent. */
export function maxInlineMathWidthVp(containerWidthVp: number, indentVp: number): number {
  return Math.max(100, Math.floor(containerWidthVp - indentVp));
}

/** Quantizes container width into 8vp buckets so minor sub-pixel jitter does not rebuild math blocks. */
export function mathWidthBucket(widthVp: number): number {
  const safe = Number.isFinite(widthVp) && widthVp > 0 ? widthVp : 0;
  return Math.round(safe / 8);
}

/**
 * Appends the container width bucket ONLY when `spansToken` is non-empty (meaning the paragraph
 * contains inline math), so plain text paragraphs do not rebuild on layout width changes.
 */
export function appendInlineMathWidthBucket(spansToken: string, containerWidthVp: number): string {
  if (spansToken.length === 0) return '';
  return `${spansToken}|W:${mathWidthBucket(containerWidthVp)}`;
}

/**
 * Computes physical snapshot pixel dimensions for an off-screen math formula.
 * Returns `undefined` when the snapshot would exceed the pixel or edge budget so the host
 * falls back cleanly to readable source text instead of allocating oversized bitmaps.
 */
export function computeMathSnapshotSize(
  widthVp: number,
  totalHeightVp: number,
  density: number,
  maxPixels: number = MAX_MATH_SNAPSHOT_PIXELS,
): MathSnapshotSize | undefined {
  if (!Number.isFinite(widthVp) || !Number.isFinite(totalHeightVp) || widthVp <= 0 || totalHeightVp <= 0) {
    return undefined;
  }
  const safeDensity = Number.isFinite(density) && density > 0 ? Math.max(1, Math.min(4, density)) : 2;
  const pxW = Math.max(1, Math.ceil(widthVp * safeDensity));
  const pxTotalH = Math.max(1, Math.ceil(totalHeightVp * safeDensity));
  if (
    pxW > MAX_MATH_SNAPSHOT_WIDTH_PX ||
    pxTotalH > MAX_MATH_SNAPSHOT_HEIGHT_PX ||
    pxW * pxTotalH > maxPixels
  ) {
    return undefined;
  }
  return { pxW, pxTotalH };
}

/** Scales an inline math image proportionally to fit within `maxWidthVp`. */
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

/**
 * Off-screen math cache and serial render queue:
 * - Reference counting keeps on-screen bitmaps protected from LRU eviction.
 * - Off-screen entries beyond `maxKept` evict in LRU order and invoke `onDisposeImage`.
 */
export class InlineMathCache<TImage> {
  private readonly maxKept: number;
  private readonly onDisposeImage?: (img: TImage) => void;
  private readonly entries: Map<string, InlineMathCacheEntry<TImage>> = new Map();
  private readonly requestSpecs: Map<string, InlineMathRequest> = new Map();
  private readonly pendingQueue: InlineMathRequest[] = [];
  private readonly queuedKeys: Set<string> = new Set();
  private readonly refCounts: Map<string, number> = new Map();
  private revision: number = 0;

  constructor(maxKept: number = 128, onDisposeImage?: (img: TImage) => void) {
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

  /** Requests an off-screen math render; returns true if queued and the host should be woken. */
  request(
    tex: string,
    colorHex: string,
    fontSizeVp: number,
    dark: boolean,
    display: boolean = false,
  ): boolean {
    const cleanTex = tex.trim();
    if (cleanTex.length === 0) return false;
    const key = buildInlineMathKey(cleanTex, colorHex, fontSizeVp, dark, display);
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      // Genuine KaTeX syntax errors (`isParseError: true`), deliberate source fallbacks (e.g.
      // oversized pixel budget), in-flight pending items, and ready bitmaps hit the cache;
      // transient snapshot timeouts (`isParseError: false` without `sourceFallback`) are re-queued.
      if (existing.status !== 'failed' || existing.isParseError || existing.sourceFallback === true) {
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
      display,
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
    if (cur === undefined || cur.status !== 'failed' || cur.isParseError || cur.sourceFallback === true) {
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
        display: req.display === true,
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
      if (cur === undefined || cur.status !== 'failed' || cur.isParseError || cur.sourceFallback === true) continue;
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
          display: spec.display === true,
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

  resolveFailed(key: string, errorStart: number, isParseError: boolean, errorMessage?: string): number {
    const prev = this.entries.get(key);
    if (prev !== undefined && prev.image !== undefined && this.onDisposeImage !== undefined) {
      this.onDisposeImage(prev.image);
    }
    this.entries.delete(key);
    const failedEntry: InlineMathCacheEntry<TImage> = {
      status: 'failed',
      widthVp: 0,
      heightVp: 0,
      errorStart,
      isParseError,
    };
    if (errorMessage !== undefined && errorMessage.length > 0) {
      failedEntry.errorMessage = errorMessage;
    }
    this.entries.set(key, failedEntry);
    this.evictIfNeeded();
    this.revision += 1;
    return this.revision;
  }

  /** Settles a formula into a non-retrying readable source fallback (e.g. when exceeding the snapshot pixel budget). */
  resolveSourceFallback(key: string): number {
    const prev = this.entries.get(key);
    if (prev !== undefined && prev.image !== undefined && this.onDisposeImage !== undefined) {
      this.onDisposeImage(prev.image);
    }
    this.entries.delete(key);
    const entry: InlineMathCacheEntry<TImage> = {
      status: 'failed',
      widthVp: 0,
      heightVp: 0,
      errorStart: -1,
      isParseError: false,
      sourceFallback: true,
    };
    this.entries.set(key, entry);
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
