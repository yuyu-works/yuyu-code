// Pure memory cache, decode sizing, and state machine for signed-in account avatars.
// Kept free of @kit.* and @yuyu/kit imports so it runs both in Node unit tests and ArkTS.

export type AccountAvatarDisplayKind = 'ready' | 'loading' | 'fallback';

export interface AccountAvatarDisplay<T> {
  kind: AccountAvatarDisplayKind;
  image: T | undefined;
  stale: boolean;
}

export interface AccountSyncResult {
  changed: boolean;
  shouldPurgeDisk: boolean;
}

export interface AvatarDecodeSize {
  width: number;
  height: number;
}

export const ACCOUNT_AVATAR_MAX_MEMORY: number = 16;
export const ACCOUNT_AVATAR_MAX_BYTES: number = 2 * 1024 * 1024;
/** Max decode edge for account avatars (largest UI slot is 76 vp ≈ 228 px at 3x density). */
export const ACCOUNT_AVATAR_DECODE_MAX_PX: number = 256;

function fnv1a32Hex(input: string, seed: number): string {
  let hash: number = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function fnv1a64Hex(input: string): string {
  return fnv1a32Hex(input, 0x811c9dc5) + fnv1a32Hex(input + '\u0001', 0x9e3779b9);
}

/**
 * Computes aspect-preserving downscaled decode dimensions so large photos fit the display target.
 * Returns null when the source already fits within maxEdgePx (never upscales) or has invalid size.
 */
export function fitAvatarDecodeSize(
  srcWidth: number,
  srcHeight: number,
  maxEdgePx: number,
): AvatarDecodeSize | null {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || !Number.isFinite(maxEdgePx)) {
    return null;
  }
  if (srcWidth <= 0 || srcHeight <= 0 || maxEdgePx <= 0) return null;
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxEdgePx) return null;
  const scale = maxEdgePx / longest;
  const target: AvatarDecodeSize = srcWidth >= srcHeight
    ? { width: Math.max(1, Math.round(maxEdgePx)), height: Math.max(1, Math.round(srcHeight * scale)) }
    : { width: Math.max(1, Math.round(srcWidth * scale)), height: Math.max(1, Math.round(maxEdgePx)) };
  return target;
}

/**
 * Whether a HarmonyOS AbilityConstant.MemoryLevel warrants trimming decoded avatar PixelMaps.
 * Trims on MEMORY_LEVEL_CRITICAL (2) and hidden/background levels (>= 3) regardless of foreground
 * state, and on MEMORY_LEVEL_LOW (1) only while in the background so visible foreground avatars
 * never flash blank under mild pressure.
 */
export function shouldTrimAvatarMemoryOnLevel(level: number, inForeground: boolean = false): boolean {
  if (!Number.isFinite(level) || level < 1) return false;
  if (level >= 2) return true;
  return !inForeground;
}

export function accountAvatarCacheKey(accountId: string, url: string): string {
  return `${accountId}\u0000${url}`;
}

export function accountAvatarDiskFileName(accountId: string, url: string): string {
  return `acct-${fnv1a64Hex(accountAvatarCacheKey(accountId, url))}.img`;
}

/**
 * Picks stale account avatar files and stray temp files to unlink after writing `keepFileName`.
 * Keeps only the current account's active avatar file on disk so URL rotations cannot accumulate.
 */
export function selectAccountAvatarDiskRemovals(
  fileNames: ReadonlyArray<string>,
  keepFileName: string,
): string[] {
  const removals: string[] = [];
  for (let i = 0; i < fileNames.length; i++) {
    const name = fileNames[i];
    if (name === keepFileName) continue;
    if (name.startsWith('acct-') || name.includes('.tmp.')) {
      removals.push(name);
    }
  }
  return removals;
}

export function isFetchableAccountAvatarUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  const lower = trimmed.toLowerCase();
  return lower.startsWith('https://') || lower.startsWith('http://');
}

export class AccountAvatarCache<T> {
  private readonly maxEntries: number;
  private readonly onEvict: ((image: T) => void) | undefined;
  private activeAccountId: string | null | undefined = undefined;
  private generation: number = 0;
  private revision: number = 0;
  private readonly memory: Map<string, T> = new Map<string, T>();
  private lastReadyAccountId: string | null = null;
  private lastReadyImage: T | undefined = undefined;
  private readonly loading: Set<string> = new Set<string>();
  private readonly failed: Set<string> = new Set<string>();

  constructor(maxEntries: number = ACCOUNT_AVATAR_MAX_MEMORY, onEvict?: (image: T) => void) {
    this.maxEntries = Math.max(1, maxEntries);
    this.onEvict = onEvict;
  }

  getGeneration(): number {
    return this.generation;
  }

  getRevision(): number {
    return this.revision;
  }

  getActiveAccountId(): string | null {
    return this.activeAccountId ?? null;
  }

  private safeEvict(image: T | undefined): void {
    if (image === undefined || this.onEvict === undefined) return;
    try {
      this.onEvict(image);
    } catch {
      // Never let a PixelMap release error break cache transitions.
    }
  }

  private isReferencedInMemory(target: T): boolean {
    let found = false;
    this.memory.forEach((value: T): void => {
      if (value === target) found = true;
    });
    return found;
  }

  private releaseAllImages(): void {
    const toRelease: T[] = [];
    this.memory.forEach((value: T): void => {
      if (!toRelease.includes(value)) toRelease.push(value);
    });
    if (this.lastReadyImage !== undefined && !toRelease.includes(this.lastReadyImage)) {
      toRelease.push(this.lastReadyImage);
    }
    this.memory.clear();
    this.lastReadyAccountId = null;
    this.lastReadyImage = undefined;
    this.loading.clear();
    this.failed.clear();
    for (let i = 0; i < toRelease.length; i++) {
      this.safeEvict(toRelease[i]);
    }
  }

  private resolveAccountId(accountId: string): string {
    const trimmed = accountId.trim();
    if (trimmed.length > 0) return trimmed;
    return this.activeAccountId ?? '';
  }

  private setLastReady(accountId: string, image: T): void {
    const prev = this.lastReadyImage;
    this.lastReadyAccountId = accountId;
    this.lastReadyImage = image;
    if (prev !== undefined && prev !== image && !this.isReferencedInMemory(prev)) {
      this.safeEvict(prev);
    }
  }

  private insertMemory(accountId: string, url: string, image: T): void {
    const key = accountAvatarCacheKey(accountId, url);
    const existing = this.memory.get(key);
    this.memory.delete(key);
    this.memory.set(key, image);
    this.loading.delete(key);
    this.failed.delete(key);

    if (this.activeAccountId === undefined || this.activeAccountId === accountId) {
      this.setLastReady(accountId, image);
    }

    if (existing !== undefined && existing !== image && existing !== this.lastReadyImage && !this.isReferencedInMemory(existing)) {
      this.safeEvict(existing);
    }

    while (this.memory.size > this.maxEntries) {
      const keys = Array.from(this.memory.keys());
      if (keys.length === 0) break;
      const oldestKey = keys[0];
      const evicted = this.memory.get(oldestKey);
      this.memory.delete(oldestKey);
      if (evicted !== undefined && evicted !== this.lastReadyImage && !this.isReferencedInMemory(evicted)) {
        this.safeEvict(evicted);
      }
    }
    this.revision++;
  }

  /**
   * Synchronizes the active signed-in account.
   * Cold start directly into a signed-in account preserves disk cache; switching accounts or
   * signing out purges both memory and disk caches even when two accounts share the same URL.
   */
  syncAccount(accountId: string | null): AccountSyncResult {
    const next: string | null = accountId !== null && accountId.trim().length > 0 ? accountId.trim() : null;
    if (next === this.activeAccountId) {
      const unchanged: AccountSyncResult = { changed: false, shouldPurgeDisk: false };
      return unchanged;
    }

    if (next === null) {
      this.generation++;
      this.releaseAllImages();
      this.activeAccountId = null;
      this.revision++;
      const signedOut: AccountSyncResult = { changed: true, shouldPurgeDisk: true };
      return signedOut;
    }

    if (this.activeAccountId === undefined) {
      this.activeAccountId = next;
      const coldSignIn: AccountSyncResult = { changed: true, shouldPurgeDisk: false };
      return coldSignIn;
    }

    if (this.activeAccountId === null) {
      this.generation++;
      this.releaseAllImages();
      this.activeAccountId = next;
      this.revision++;
      const freshSignIn: AccountSyncResult = { changed: true, shouldPurgeDisk: false };
      return freshSignIn;
    }

    // Switched from one signed-in account to another: purge memory + disk unconditionally.
    this.generation++;
    this.releaseAllImages();
    this.activeAccountId = next;
    this.revision++;
    const switched: AccountSyncResult = { changed: true, shouldPurgeDisk: true };
    return switched;
  }

  resolve(accountId: string, url: string): AccountAvatarDisplay<T> {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (acct.length === 0 || !isFetchableAccountAvatarUrl(cleanUrl)) {
      const fb: AccountAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }
    if (this.activeAccountId !== undefined && this.activeAccountId !== null && acct !== this.activeAccountId) {
      const fb: AccountAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }

    const key = accountAvatarCacheKey(acct, cleanUrl);
    const hit = this.memory.get(key);
    if (hit !== undefined) {
      this.memory.delete(key);
      this.memory.set(key, hit);
      this.setLastReady(acct, hit);
      const ready: AccountAvatarDisplay<T> = { kind: 'ready', image: hit, stale: false };
      return ready;
    }

    if (this.failed.has(key)) {
      const fb: AccountAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }

    if (this.lastReadyAccountId === acct && this.lastReadyImage !== undefined) {
      const staleReady: AccountAvatarDisplay<T> = { kind: 'ready', image: this.lastReadyImage, stale: true };
      return staleReady;
    }

    const loading: AccountAvatarDisplay<T> = { kind: 'loading', image: undefined, stale: false };
    return loading;
  }

  needsLoad(accountId: string, url: string): boolean {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (acct.length === 0 || !isFetchableAccountAvatarUrl(cleanUrl)) return false;
    if (this.activeAccountId !== undefined && this.activeAccountId !== null && acct !== this.activeAccountId) {
      return false;
    }
    const key = accountAvatarCacheKey(acct, cleanUrl);
    return !this.memory.has(key) && !this.loading.has(key) && !this.failed.has(key);
  }

  beginLoad(accountId: string, url: string): number | null {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (!this.needsLoad(acct, cleanUrl)) return null;
    this.loading.add(accountAvatarCacheKey(acct, cleanUrl));
    return this.generation;
  }

  seed(accountId: string, url: string, image: T): void {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (acct.length === 0 || !isFetchableAccountAvatarUrl(cleanUrl)) {
      this.safeEvict(image);
      return;
    }
    if (this.activeAccountId !== undefined && this.activeAccountId !== null && acct !== this.activeAccountId) {
      this.safeEvict(image);
      return;
    }
    this.insertMemory(acct, cleanUrl, image);
  }

  finishLoad(accountId: string, url: string, gen: number, image: T): boolean {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (gen !== this.generation || acct.length === 0 || cleanUrl.length === 0) {
      this.safeEvict(image);
      return false;
    }
    if (this.activeAccountId !== undefined && this.activeAccountId !== null && acct !== this.activeAccountId) {
      this.safeEvict(image);
      return false;
    }
    this.insertMemory(acct, cleanUrl, image);
    return true;
  }

  failLoad(accountId: string, url: string, gen: number): boolean {
    const acct = this.resolveAccountId(accountId);
    const cleanUrl = url.trim();
    if (gen !== this.generation || acct.length === 0 || cleanUrl.length === 0) return false;
    const key = accountAvatarCacheKey(acct, cleanUrl);
    this.loading.delete(key);
    this.failed.add(key);
    this.revision++;
    return true;
  }

  clearFailures(): boolean {
    if (this.failed.size === 0) return false;
    this.failed.clear();
    this.revision++;
    return true;
  }

  clearAll(): void {
    this.generation++;
    this.releaseAllImages();
    this.revision++;
  }

  /** Resets memory and active-account tracking on server switch without purging disk cache. */
  resetForInstanceSwitch(): void {
    this.generation++;
    this.releaseAllImages();
    this.activeAccountId = undefined;
    this.revision++;
  }
}
