// Pure memory cache, versioning, and state machine for custom Bot photo avatars.
// Kept free of @kit.* and @yuyu/kit imports so it runs both in Node unit tests and ArkTS.

export type BotAvatarDisplayKind = 'ready' | 'loading' | 'fallback';

export interface BotAvatarDisplay<T> {
  kind: BotAvatarDisplayKind;
  image: T | undefined;
  stale: boolean;
}

export interface BotAvatarLoadToken {
  globalGen: number;
  slotGen: number;
}

export interface BotAvatarFetchOk {
  kind: 'ok';
  dataUrl: string;
}

export interface BotAvatarFetchMissing {
  kind: 'missing';
}

export interface BotAvatarFetchTransient {
  kind: 'transient';
}

export type BotAvatarFetchResult = BotAvatarFetchOk | BotAvatarFetchMissing | BotAvatarFetchTransient;

export type BotAvatarFetcher = (hostId: string, botId: string, file: string) => Promise<BotAvatarFetchResult>;

export interface BotAvatarImageBridge {
  setFetcher(fetcher: BotAvatarFetcher): void;
  warmFromDisk(hostId: string, botId: string, file: string, updatedAt: number): void;
  prefetch(hostId: string, botId: string, file: string, updatedAt: number): void;
  seedFromBase64(hostId: string, botId: string, file: string, updatedAt: number, dataBase64: string): Promise<boolean>;
  reconcileHost(hostId: string, liveImageBotIds: string[]): void;
  retryHost(hostId: string): void;
  evictBot(hostId: string, botId: string): void;
  evictHost(hostId: string): void;
}

export interface ParsedImageDataUrl {
  mimeType: string;
  base64: string;
}

export interface DiskCacheFileEntry {
  name: string;
  size: number;
  mtime: number;
}

interface BotAvatarEntry<T> {
  hostId: string;
  botId: string;
  version: string;
  image: T;
  contentHash: string;
}

export const BOT_AVATAR_MAX_MEMORY: number = 48;
export const BOT_AVATAR_MAX_INLINE_MEMORY: number = 8;
export const BOT_AVATAR_MAX_BYTES: number = 4 * 1024 * 1024;
export const BOT_AVATAR_MAX_DISK_FILES: number = 64;
export const BOT_AVATAR_MAX_DISK_BYTES: number = 32 * 1024 * 1024;
/** Max decode edge for Bot photo avatars (up to 64-80 vp with crop zoom up to 4x). */
export const BOT_AVATAR_DECODE_MAX_PX: number = 512;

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

/** Deterministic content hash for detecting identical bytes across updatedAt bumps (e.g. crop/name edits). */
export function botAvatarContentHash(base64Payload: string): string {
  return `${base64Payload.length}:${fnv1a64Hex(base64Payload)}`;
}

/**
 * Combines avatar filename (`avatar.<ext>`) and Bot `updatedAt` into a single cache version.
 * Because the host reuses fixed filenames (`avatar.png`, `avatar.jpg`), including `updatedAt`
 * guarantees same-format replacements and format round-trips invalidate stale images cleanly.
 */
export function botAvatarVersion(file: string | undefined, updatedAt: number | undefined): string {
  const cleanFile = (file ?? '').trim();
  const stamp = updatedAt !== undefined && Number.isFinite(updatedAt) && updatedAt > 0
    ? String(Math.trunc(updatedAt))
    : '';
  return `${cleanFile}\u0001${stamp}`;
}

export function botAvatarSlotKey(hostId: string, botId: string): string {
  return `${hostId}\u0000${botId}`;
}

export function botAvatarVersionKey(hostId: string, botId: string, version: string): string {
  return `${hostId}\u0000${botId}\u0000${version}`;
}

export function botAvatarHostPrefix(hostId: string): string {
  return `bot-${fnv1a32Hex(hostId, 0x811c9dc5)}-`;
}

export function botAvatarBotPrefix(hostId: string, botId: string): string {
  return `bot-${fnv1a32Hex(hostId, 0x811c9dc5)}-${fnv1a32Hex(botId, 0x811c9dc5)}-`;
}

export function botAvatarDiskFileName(hostId: string, botId: string, version: string): string {
  return `${botAvatarBotPrefix(hostId, botId)}${fnv1a64Hex(botAvatarVersionKey(hostId, botId, version))}.img`;
}

/**
 * Selects stray temp files and oldest-mtime Bot avatar disk files to prune when the directory
 * exceeds global file count or total byte quotas. Never removes `keepFileName`.
 */
export function selectBotAvatarDiskPrune(
  entries: ReadonlyArray<DiskCacheFileEntry>,
  keepFileName: string,
  maxFiles: number = BOT_AVATAR_MAX_DISK_FILES,
  maxBytes: number = BOT_AVATAR_MAX_DISK_BYTES,
): string[] {
  const safeMaxFiles = Math.max(1, maxFiles);
  const safeMaxBytes = Math.max(0, maxBytes);
  const removals: string[] = [];
  const evictable: DiskCacheFileEntry[] = [];
  let totalFiles = 0;
  let totalBytes = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.name !== keepFileName && entry.name.includes('.tmp.')) {
      removals.push(entry.name);
      continue;
    }
    totalFiles++;
    totalBytes += entry.size > 0 ? entry.size : 0;
    if (entry.name !== keepFileName) {
      evictable.push(entry);
    }
  }

  if (totalFiles <= safeMaxFiles && totalBytes <= safeMaxBytes) {
    return removals;
  }

  evictable.sort((a: DiskCacheFileEntry, b: DiskCacheFileEntry): number => {
    if (a.mtime !== b.mtime) return a.mtime - b.mtime;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });

  for (let i = 0; i < evictable.length; i++) {
    if (totalFiles <= safeMaxFiles && totalBytes <= safeMaxBytes) break;
    const victim = evictable[i];
    removals.push(victim.name);
    totalFiles--;
    totalBytes -= victim.size > 0 ? victim.size : 0;
  }

  return removals;
}

export function parseImageDataUrl(raw: string): ParsedImageDataUrl | null {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('data:image/')) return null;
  const comma = trimmed.indexOf(',');
  if (comma <= 0) return null;
  const meta = trimmed.slice(5, comma);
  const lowerMeta = meta.toLowerCase();
  const base64Marker = ';base64';
  if (!lowerMeta.endsWith(base64Marker)) return null;
  const semi = meta.indexOf(';');
  const mimeType = (semi > 0 ? meta.slice(0, semi) : meta).trim().toLowerCase();
  if (!mimeType.startsWith('image/')) return null;
  const base64 = trimmed.slice(comma + 1).trim();
  if (base64.length === 0) return null;
  const parsed: ParsedImageDataUrl = { mimeType, base64 };
  return parsed;
}

export class BotAvatarImageCache<T> {
  private readonly maxEntries: number;
  private readonly onEvict: ((image: T) => void) | undefined;
  private globalGeneration: number = 0;
  private revision: number = 0;
  private readonly slotGeneration: Map<string, number> = new Map<string, number>();
  private readonly memory: Map<string, BotAvatarEntry<T>> = new Map<string, BotAvatarEntry<T>>();
  private readonly lastReadyByBot: Map<string, BotAvatarEntry<T>> = new Map<string, BotAvatarEntry<T>>();
  private readonly loading: Map<string, string> = new Map<string, string>();
  private readonly transientFailed: Map<string, string> = new Map<string, string>();
  private readonly terminalFailed: Set<string> = new Set<string>();

  constructor(maxEntries: number = BOT_AVATAR_MAX_MEMORY, onEvict?: (image: T) => void) {
    this.maxEntries = Math.max(1, maxEntries);
    this.onEvict = onEvict;
  }

  getRevision(): number {
    return this.revision;
  }

  private safeEvict(image: T | undefined): void {
    if (image === undefined || this.onEvict === undefined) return;
    try {
      this.onEvict(image);
    } catch {
      // Never let a PixelMap release error interrupt state transitions.
    }
  }

  private isReferenced(target: T): boolean {
    let found = false;
    this.memory.forEach((entry: BotAvatarEntry<T>): void => {
      if (entry.image === target) found = true;
    });
    if (found) return true;
    this.lastReadyByBot.forEach((entry: BotAvatarEntry<T>): void => {
      if (entry.image === target) found = true;
    });
    return found;
  }

  private hasLoadingForSlot(slot: string): boolean {
    let active = false;
    this.loading.forEach((loadingSlot: string): void => {
      if (loadingSlot === slot) active = true;
    });
    return active;
  }

  private bumpSlotGeneration(slot: string): number {
    const next = (this.slotGeneration.get(slot) ?? 0) + 1;
    this.slotGeneration.set(slot, next);
    return next;
  }

  isTokenCurrent(hostId: string, botId: string, token: BotAvatarLoadToken): boolean {
    const slot = botAvatarSlotKey(hostId.trim(), botId.trim());
    return token.globalGen === this.globalGeneration && token.slotGen === (this.slotGeneration.get(slot) ?? 0);
  }

  private clearBotFailuresAndLoads(hostId: string, botId: string): void {
    const prefix = `${hostId}\u0000${botId}\u0000`;
    const loadKeys: string[] = [];
    this.loading.forEach((_slot: string, key: string): void => {
      if (key.startsWith(prefix)) loadKeys.push(key);
    });
    for (let i = 0; i < loadKeys.length; i++) this.loading.delete(loadKeys[i]);

    const transKeys: string[] = [];
    this.transientFailed.forEach((_host: string, key: string): void => {
      if (key.startsWith(prefix)) transKeys.push(key);
    });
    for (let i = 0; i < transKeys.length; i++) this.transientFailed.delete(transKeys[i]);

    const termKeys: string[] = [];
    this.terminalFailed.forEach((key: string): void => {
      if (key.startsWith(prefix)) termKeys.push(key);
    });
    for (let i = 0; i < termKeys.length; i++) this.terminalFailed.delete(termKeys[i]);
  }

  private insertEntry(hostId: string, botId: string, version: string, image: T, contentHash: string): void {
    const slot = botAvatarSlotKey(hostId, botId);
    const vKey = botAvatarVersionKey(hostId, botId, version);
    const entry: BotAvatarEntry<T> = { hostId, botId, version, image, contentHash };

    const prevMem = this.memory.get(vKey);
    const prevLast = this.lastReadyByBot.get(slot);

    this.memory.delete(vKey);
    this.memory.set(vKey, entry);
    this.lastReadyByBot.set(slot, entry);
    this.loading.delete(vKey);
    this.transientFailed.delete(vKey);
    this.terminalFailed.delete(vKey);

    const candidates: T[] = [];
    if (prevMem !== undefined && prevMem.image !== image) candidates.push(prevMem.image);
    if (prevLast !== undefined && prevLast.image !== image && !candidates.includes(prevLast.image)) {
      candidates.push(prevLast.image);
    }

    while (this.memory.size > this.maxEntries) {
      const keys = Array.from(this.memory.keys());
      if (keys.length === 0) break;
      const oldestKey = keys[0];
      const evicted = this.memory.get(oldestKey);
      this.memory.delete(oldestKey);
      if (evicted !== undefined) {
        const evictedSlot = botAvatarSlotKey(evicted.hostId, evicted.botId);
        const last = this.lastReadyByBot.get(evictedSlot);
        if (last !== undefined && last.image === evicted.image && !this.hasLoadingForSlot(evictedSlot)) {
          this.lastReadyByBot.delete(evictedSlot);
        }
        if (!candidates.includes(evicted.image)) candidates.push(evicted.image);
      }
    }

    for (let i = 0; i < candidates.length; i++) {
      if (!this.isReferenced(candidates[i])) {
        this.safeEvict(candidates[i]);
      }
    }
    this.revision++;
  }

  resolve(hostId: string, botId: string, version: string): BotAvatarDisplay<T> {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0) {
      const fb: BotAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }

    const slot = botAvatarSlotKey(h, b);
    const vKey = botAvatarVersionKey(h, b, v);
    const hit = this.memory.get(vKey);
    if (hit !== undefined) {
      this.memory.delete(vKey);
      this.memory.set(vKey, hit);
      const prevLast = this.lastReadyByBot.get(slot);
      this.lastReadyByBot.set(slot, hit);
      if (prevLast !== undefined && prevLast.image !== hit.image && !this.isReferenced(prevLast.image)) {
        this.safeEvict(prevLast.image);
      }
      const ready: BotAvatarDisplay<T> = { kind: 'ready', image: hit.image, stale: false };
      return ready;
    }

    if (this.terminalFailed.has(vKey)) {
      const fb: BotAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }

    const prev = this.lastReadyByBot.get(slot);
    if (this.transientFailed.has(vKey)) {
      if (prev !== undefined) {
        const staleReady: BotAvatarDisplay<T> = { kind: 'ready', image: prev.image, stale: true };
        return staleReady;
      }
      const fb: BotAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }

    if (prev !== undefined) {
      const staleReady: BotAvatarDisplay<T> = { kind: 'ready', image: prev.image, stale: true };
      return staleReady;
    }

    const loading: BotAvatarDisplay<T> = { kind: 'loading', image: undefined, stale: false };
    return loading;
  }

  needsLoad(hostId: string, botId: string, version: string): boolean {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0) return false;
    const vKey = botAvatarVersionKey(h, b, v);
    return !this.memory.has(vKey) &&
      !this.loading.has(vKey) &&
      !this.transientFailed.has(vKey) &&
      !this.terminalFailed.has(vKey);
  }

  beginLoad(hostId: string, botId: string, version: string): BotAvatarLoadToken | null {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (!this.needsLoad(h, b, v)) return null;
    const slot = botAvatarSlotKey(h, b);
    const vKey = botAvatarVersionKey(h, b, v);
    this.loading.set(vKey, slot);
    const token: BotAvatarLoadToken = {
      globalGen: this.globalGeneration,
      slotGen: this.slotGeneration.get(slot) ?? 0,
    };
    return token;
  }

  /**
   * Invalidates all in-flight fetches for this Bot (preserving its currently visible bitmap)
   * and returns a fresh load token for an authoritative replacement such as a local upload.
   */
  beginAuthoritativeSeed(hostId: string, botId: string, version: string): BotAvatarLoadToken {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    const slot = botAvatarSlotKey(h, b);
    const nextSlotGen = this.bumpSlotGeneration(slot);
    this.clearBotFailuresAndLoads(h, b);
    this.loading.set(botAvatarVersionKey(h, b, v), slot);
    const token: BotAvatarLoadToken = {
      globalGen: this.globalGeneration,
      slotGen: nextSlotGen,
    };
    return token;
  }

  /** Clears a pending load without marking failure (e.g. cold disk-only warm missed). */
  cancelLoad(hostId: string, botId: string, version: string, token: BotAvatarLoadToken): void {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (!this.isTokenCurrent(h, b, token)) return;
    this.loading.delete(botAvatarVersionKey(h, b, v));
  }

  /**
   * When a Bot's updatedAt changed without modifying the underlying image bytes (e.g. crop or name
   * edit), promotes the existing decoded bitmap under the new version key without re-decoding.
   */
  tryReuseUnchanged(
    hostId: string,
    botId: string,
    version: string,
    token: BotAvatarLoadToken,
    contentHash: string,
  ): boolean {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0 || contentHash.length === 0) return false;
    if (!this.isTokenCurrent(h, b, token)) return false;
    const prev = this.lastReadyByBot.get(botAvatarSlotKey(h, b));
    if (prev === undefined || prev.contentHash !== contentHash) return false;
    this.insertEntry(h, b, v, prev.image, contentHash);
    return true;
  }

  seed(hostId: string, botId: string, version: string, image: T, contentHash: string = ''): void {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0) {
      this.safeEvict(image);
      return;
    }
    const slot = botAvatarSlotKey(h, b);
    this.bumpSlotGeneration(slot);
    this.clearBotFailuresAndLoads(h, b);
    this.insertEntry(h, b, v, image, contentHash);
  }

  finishLoad(
    hostId: string,
    botId: string,
    version: string,
    token: BotAvatarLoadToken,
    image: T,
    contentHash: string = '',
  ): boolean {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0 || !this.isTokenCurrent(h, b, token)) {
      this.safeEvict(image);
      return false;
    }
    this.insertEntry(h, b, v, image, contentHash);
    return true;
  }

  failLoad(hostId: string, botId: string, version: string, token: BotAvatarLoadToken, transient: boolean): boolean {
    const h = hostId.trim();
    const b = botId.trim();
    const v = version.trim();
    if (h.length === 0 || b.length === 0 || !this.isTokenCurrent(h, b, token)) return false;
    const vKey = botAvatarVersionKey(h, b, v);
    this.loading.delete(vKey);
    if (transient) {
      this.transientFailed.set(vKey, h);
    } else {
      this.terminalFailed.add(vKey);
    }
    this.revision++;
    return true;
  }

  retryHost(hostId: string): boolean {
    const h = hostId.trim();
    if (h.length === 0) return false;
    const toClear: string[] = [];
    this.transientFailed.forEach((entryHost: string, vKey: string): void => {
      if (entryHost === h) toClear.push(vKey);
    });
    if (toClear.length === 0) return false;
    for (let i = 0; i < toClear.length; i++) {
      this.transientFailed.delete(toClear[i]);
    }
    this.revision++;
    return true;
  }

  /** Evicts any cached bots for `hostId` that are no longer in `liveImageBotIds`. */
  reconcileHost(hostId: string, liveImageBotIds: string[]): string[] {
    const h = hostId.trim();
    if (h.length === 0) return [];
    const liveSet = new Set<string>(liveImageBotIds);
    const staleBotIds: string[] = [];
    const consider = (entryHost: string, entryBot: string): void => {
      if (entryHost === h && !liveSet.has(entryBot) && !staleBotIds.includes(entryBot)) {
        staleBotIds.push(entryBot);
      }
    };
    this.memory.forEach((entry: BotAvatarEntry<T>): void => consider(entry.hostId, entry.botId));
    this.lastReadyByBot.forEach((entry: BotAvatarEntry<T>): void => consider(entry.hostId, entry.botId));
    const prefix = `${h}\u0000`;
    this.loading.forEach((_slot: string, key: string): void => {
      if (!key.startsWith(prefix)) return;
      const rest = key.slice(prefix.length);
      const sep = rest.indexOf('\u0000');
      if (sep > 0) consider(h, rest.slice(0, sep));
    });
    for (let i = 0; i < staleBotIds.length; i++) {
      this.evictBot(h, staleBotIds[i]);
    }
    return staleBotIds;
  }

  evictBot(hostId: string, botId: string): boolean {
    const h = hostId.trim();
    const b = botId.trim();
    if (h.length === 0 || b.length === 0) return false;
    const slot = botAvatarSlotKey(h, b);
    const prefix = `${h}\u0000${b}\u0000`;
    let changed = false;
    const evictedImages: T[] = [];

    const memKeys: string[] = [];
    this.memory.forEach((entry: BotAvatarEntry<T>, key: string): void => {
      if (key.startsWith(prefix)) {
        memKeys.push(key);
        if (!evictedImages.includes(entry.image)) evictedImages.push(entry.image);
      }
    });
    for (let i = 0; i < memKeys.length; i++) {
      this.memory.delete(memKeys[i]);
      changed = true;
    }

    const prevLast = this.lastReadyByBot.get(slot);
    if (prevLast !== undefined) {
      this.lastReadyByBot.delete(slot);
      if (!evictedImages.includes(prevLast.image)) evictedImages.push(prevLast.image);
      changed = true;
    }

    if (this.hasLoadingForSlot(slot)) changed = true;
    this.clearBotFailuresAndLoads(h, b);
    this.bumpSlotGeneration(slot);

    for (let i = 0; i < evictedImages.length; i++) {
      if (!this.isReferenced(evictedImages[i])) {
        this.safeEvict(evictedImages[i]);
      }
    }
    if (changed) this.revision++;
    return changed;
  }

  evictHost(hostId: string): boolean {
    const h = hostId.trim();
    if (h.length === 0) return false;
    const prefix = `${h}\u0000`;
    let changed = false;
    const evictedImages: T[] = [];

    const memKeys: string[] = [];
    this.memory.forEach((entry: BotAvatarEntry<T>, key: string): void => {
      if (entry.hostId === h) {
        memKeys.push(key);
        if (!evictedImages.includes(entry.image)) evictedImages.push(entry.image);
      }
    });
    for (let i = 0; i < memKeys.length; i++) {
      this.memory.delete(memKeys[i]);
      changed = true;
    }

    const slotKeys: string[] = [];
    this.lastReadyByBot.forEach((entry: BotAvatarEntry<T>, slot: string): void => {
      if (entry.hostId === h) {
        slotKeys.push(slot);
        if (!evictedImages.includes(entry.image)) evictedImages.push(entry.image);
      }
    });
    for (let i = 0; i < slotKeys.length; i++) {
      this.lastReadyByBot.delete(slotKeys[i]);
      changed = true;
    }

    const loadKeys: string[] = [];
    this.loading.forEach((slot: string, key: string): void => {
      if (key.startsWith(prefix)) {
        loadKeys.push(key);
        this.bumpSlotGeneration(slot);
      }
    });
    for (let i = 0; i < loadKeys.length; i++) {
      this.loading.delete(loadKeys[i]);
      changed = true;
    }

    const transKeys: string[] = [];
    this.transientFailed.forEach((entryHost: string, key: string): void => {
      if (entryHost === h) transKeys.push(key);
    });
    for (let i = 0; i < transKeys.length; i++) {
      this.transientFailed.delete(transKeys[i]);
      changed = true;
    }

    const termKeys: string[] = [];
    this.terminalFailed.forEach((key: string): void => {
      if (key.startsWith(prefix)) termKeys.push(key);
    });
    for (let i = 0; i < termKeys.length; i++) {
      this.terminalFailed.delete(termKeys[i]);
      changed = true;
    }

    for (let i = 0; i < slotKeys.length; i++) {
      this.bumpSlotGeneration(slotKeys[i]);
    }

    for (let i = 0; i < evictedImages.length; i++) {
      if (!this.isReferenced(evictedImages[i])) {
        this.safeEvict(evictedImages[i]);
      }
    }
    if (changed) this.revision++;
    return changed;
  }

  clearAll(): void {
    this.globalGeneration++;
    const evictedImages: T[] = [];
    this.memory.forEach((entry: BotAvatarEntry<T>): void => {
      if (!evictedImages.includes(entry.image)) evictedImages.push(entry.image);
    });
    this.lastReadyByBot.forEach((entry: BotAvatarEntry<T>): void => {
      if (!evictedImages.includes(entry.image)) evictedImages.push(entry.image);
    });
    this.memory.clear();
    this.lastReadyByBot.clear();
    this.loading.clear();
    this.transientFailed.clear();
    this.terminalFailed.clear();
    this.slotGeneration.clear();
    for (let i = 0; i < evictedImages.length; i++) {
      this.safeEvict(evictedImages[i]);
    }
    this.revision++;
  }
}

export class InlineAvatarCache<T> {
  private readonly maxEntries: number;
  private readonly onEvict: ((image: T) => void) | undefined;
  private readonly memory: Map<string, T> = new Map<string, T>();
  private readonly loading: Set<string> = new Set<string>();
  private readonly failed: Set<string> = new Set<string>();
  // `generation` only increments on clear() to invalidate in-flight decodes; `revision` increments
  // on UI-visible state transitions so concurrent decodes of distinct data URLs never cancel each other.
  private generation: number = 0;
  private revision: number = 0;

  constructor(maxEntries: number = BOT_AVATAR_MAX_INLINE_MEMORY, onEvict?: (image: T) => void) {
    this.maxEntries = Math.max(1, maxEntries);
    this.onEvict = onEvict;
  }

  getGeneration(): number {
    return this.generation;
  }

  getRevision(): number {
    return this.revision;
  }

  isGenerationCurrent(gen: number): boolean {
    return gen === this.generation;
  }

  private safeEvict(image: T | undefined): void {
    if (image === undefined || this.onEvict === undefined) return;
    try {
      this.onEvict(image);
    } catch {}
  }

  get(key: string): T | undefined {
    const hit = this.memory.get(key);
    if (hit !== undefined) {
      this.memory.delete(key);
      this.memory.set(key, hit);
    }
    return hit;
  }

  set(key: string, image: T): void {
    const prev = this.memory.get(key);
    this.memory.delete(key);
    this.memory.set(key, image);
    this.loading.delete(key);
    this.failed.delete(key);
    if (prev !== undefined && prev !== image) {
      this.safeEvict(prev);
    }
    while (this.memory.size > this.maxEntries) {
      const keys = Array.from(this.memory.keys());
      if (keys.length === 0) break;
      const oldestKey = keys[0];
      const evicted = this.memory.get(oldestKey);
      this.memory.delete(oldestKey);
      this.safeEvict(evicted);
    }
  }

  resolve(key: string): BotAvatarDisplay<T> {
    const hit = this.get(key);
    if (hit !== undefined) {
      const ready: BotAvatarDisplay<T> = { kind: 'ready', image: hit, stale: false };
      return ready;
    }
    if (this.failed.has(key)) {
      const fb: BotAvatarDisplay<T> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }
    const loading: BotAvatarDisplay<T> = { kind: 'loading', image: undefined, stale: false };
    return loading;
  }

  markInvalid(key: string): void {
    this.loading.delete(key);
    this.failed.add(key);
  }

  beginLoad(key: string): number | null {
    if (this.memory.has(key) || this.loading.has(key) || this.failed.has(key)) {
      return null;
    }
    this.loading.add(key);
    return this.generation;
  }

  finishLoad(key: string, gen: number, image: T): boolean {
    if (gen !== this.generation) {
      this.safeEvict(image);
      return false;
    }
    this.set(key, image);
    this.revision++;
    return true;
  }

  failLoad(key: string, gen: number): boolean {
    if (gen !== this.generation) return false;
    this.loading.delete(key);
    this.failed.add(key);
    this.revision++;
    return true;
  }

  clear(): void {
    this.generation++;
    const items: T[] = [];
    this.memory.forEach((value: T): void => {
      if (!items.includes(value)) items.push(value);
    });
    this.memory.clear();
    this.loading.clear();
    this.failed.clear();
    for (let i = 0; i < items.length; i++) {
      this.safeEvict(items[i]);
    }
    this.revision++;
  }
}
