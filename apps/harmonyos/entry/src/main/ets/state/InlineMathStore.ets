// ArkUI AppStorage bridge for off-screen KaTeX math rendering (inline and display blocks) and PixelMap caching.

import { image } from '@kit.ImageKit';
import {
  appendInlineMathWidthBucket,
  argbHexToCssColor,
  buildInlineMathKey,
  computeEffectiveFontVp,
  computeMathSnapshotSize,
  fitInlineMathSize,
  formulaExpectsVisibleInk,
  InlineMathCache,
  InlineMathCacheEntry,
  InlineMathRequest,
  MAX_INLINE_MATH_TRANSIENT_RETRIES,
  MAX_MATH_SNAPSHOT_PIXELS,
  mathWidthBucket,
  maxInlineMathWidthVp,
  resolveMathContainerWidthVp,
  sentinelRgbForToken,
  verifyMathSnapshotBuffer,
} from './InlineMathCache';
import type { MathSnapshotSize, SentinelRgb, SnapshotPixelFormat, SnapshotVerifyResult } from './InlineMathCache';

export {
  appendInlineMathWidthBucket,
  argbHexToCssColor,
  buildInlineMathKey,
  computeEffectiveFontVp,
  computeMathSnapshotSize,
  fitInlineMathSize,
  formulaExpectsVisibleInk,
  MAX_MATH_SNAPSHOT_PIXELS,
  mathWidthBucket,
  maxInlineMathWidthVp,
  resolveMathContainerWidthVp,
  sentinelRgbForToken,
  verifyMathSnapshotBuffer,
};
export type {
  InlineMathCacheEntry,
  InlineMathRequest,
  MathSnapshotSize,
  SentinelRgb,
  SnapshotPixelFormat,
  SnapshotVerifyResult,
};

export const INLINE_MATH_REVISION_KEY = 'kettu_inline_math_revision';
export const INLINE_MATH_ACTIVE_KEY = 'kettu_inline_math_active';
const TRANSIENT_RETRY_BASE_MS = 350;

class InlineMathStore {
  private readonly cache: InlineMathCache<image.PixelMap>;
  private readonly retryTimers: Map<string, number> = new Map();
  private wakeupHandler: (() => void) | undefined = undefined;

  constructor() {
    this.cache = new InlineMathCache<image.PixelMap>(128, (pm: image.PixelMap): void => {
      try {
        void pm.release().catch((): void => {});
      } catch {
        // Ignore duplicate release errors on already-disposed PixelMaps.
      }
    });
  }

  ensureStorageInitialized(): void {
    try {
      if (!AppStorage.has(INLINE_MATH_ACTIVE_KEY)) {
        AppStorage.setOrCreate<boolean>(INLINE_MATH_ACTIVE_KEY, false);
      }
      if (!AppStorage.has(INLINE_MATH_REVISION_KEY)) {
        AppStorage.setOrCreate<number>(INLINE_MATH_REVISION_KEY, this.cache.getRevision());
      }
    } catch {
      // Ignore outside UIAbility stage lifecycle (e.g. pure unit tests).
    }
  }

  setWakeupHandler(handler: (() => void) | undefined): void {
    this.wakeupHandler = handler;
    if (handler !== undefined && this.cache.hasPending()) {
      handler();
    }
  }

  peek(key: string): InlineMathCacheEntry<image.PixelMap> | undefined {
    return this.cache.peek(key);
  }

  private notifyWakeup(): void {
    this.ensureStorageInitialized();
    try {
      AppStorage.setOrCreate<boolean>(INLINE_MATH_ACTIVE_KEY, true);
    } catch {
      // Ignore outside UIAbility stage lifecycle.
    }
    setTimeout((): void => {
      try {
        AppStorage.setOrCreate<boolean>(INLINE_MATH_ACTIVE_KEY, true);
      } catch {}
      if (this.wakeupHandler !== undefined) {
        this.wakeupHandler();
      }
    }, 0);
    if (this.wakeupHandler !== undefined) {
      this.wakeupHandler();
    }
  }

  private clearRetryTimer(key: string): void {
    const timer = this.retryTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.retryTimers.delete(key);
    }
  }

  request(
    tex: string,
    colorHex: string,
    fontSizeVp: number,
    dark: boolean,
    display: boolean = false,
  ): string {
    const cleanTex = tex.trim();
    const key = buildInlineMathKey(cleanTex, colorHex, fontSizeVp, dark, display);
    if (cleanTex.length === 0) return key;
    const queued = this.cache.request(cleanTex, colorHex, fontSizeVp, dark, display);
    if (queued) {
      this.clearRetryTimer(key);
      this.notifyWakeup();
    }
    return key;
  }

  retain(keys: string[]): void {
    this.cache.retain(keys);
  }

  release(keys: string[]): void {
    this.cache.release(keys);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!this.cache.isRetained(key)) {
        this.clearRetryTimer(key);
      }
    }
  }

  nextPending(): InlineMathRequest | undefined {
    return this.cache.nextPending();
  }

  requeueInFlight(req: InlineMathRequest): void {
    if (this.cache.requeueInFlight(req)) {
      this.notifyWakeup();
    }
  }

  retryRetainedFailures(): void {
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    const retried = this.cache.retryRetainedTransientFailures();
    if (retried || this.cache.hasPending()) {
      this.notifyWakeup();
    }
  }

  resolveReady(key: string, pixelMap: image.PixelMap, widthVp: number, heightVp: number): void {
    this.clearRetryTimer(key);
    const rev = this.cache.resolveReady(key, pixelMap, widthVp, heightVp);
    try {
      AppStorage.setOrCreate<number>(INLINE_MATH_REVISION_KEY, rev);
    } catch {}
  }

  resolveFailed(key: string, errorStart: number, isParseError: boolean, errorMessage?: string): void {
    if (isParseError) {
      this.clearRetryTimer(key);
    }
    const rev = this.cache.resolveFailed(key, errorStart, isParseError, errorMessage);
    try {
      AppStorage.setOrCreate<number>(INLINE_MATH_REVISION_KEY, rev);
    } catch {}
  }

  resolveSourceFallback(key: string): void {
    this.clearRetryTimer(key);
    const rev = this.cache.resolveSourceFallback(key);
    try {
      AppStorage.setOrCreate<number>(INLINE_MATH_REVISION_KEY, rev);
    } catch {}
  }

  resolveTransientFailure(req: InlineMathRequest): void {
    this.resolveFailed(req.key, -1, false);
    const attempt = req.attempts ?? 0;
    if (attempt >= MAX_INLINE_MATH_TRANSIENT_RETRIES || !this.cache.isRetained(req.key)) {
      return;
    }
    this.clearRetryTimer(req.key);
    const delayMs = TRANSIENT_RETRY_BASE_MS * (attempt + 1);
    const timer = setTimeout((): void => {
      this.retryTimers.delete(req.key);
      if (this.cache.requeueForRetry(req)) {
        this.notifyWakeup();
      }
    }, delayMs);
    this.retryTimers.set(req.key, timer);
  }
}

export const inlineMathStore = new InlineMathStore();
