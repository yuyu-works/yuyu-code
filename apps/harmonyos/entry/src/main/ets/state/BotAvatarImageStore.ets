// Process-wide decoded PixelMap + disk cache for custom Bot photo avatars.
// Decodes and downscales off the UI thread, keys versions by filename + updatedAt, writes disk
// asynchronously, seeds uploaded photos while invalidating in-flight loads, reconciles deletions
// and non-image switches, trims RAM under memory pressure, and retries offline failures.

import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { utf8Decode, utf8Encode } from '@yuyu/kit';
import { fitAvatarDecodeSize } from './AccountAvatarCache';
import { ellipsesAsPaths, isMarkup } from './AvatarSvg';
import {
  BOT_AVATAR_DECODE_MAX_PX,
  BOT_AVATAR_MAX_BYTES,
  BOT_AVATAR_MAX_DISK_BYTES,
  BOT_AVATAR_MAX_DISK_FILES,
  BOT_AVATAR_MAX_INLINE_MEMORY,
  BOT_AVATAR_MAX_MEMORY,
  BotAvatarImageCache,
  InlineAvatarCache,
  botAvatarBotPrefix,
  botAvatarContentHash,
  botAvatarDiskFileName,
  botAvatarHostPrefix,
  botAvatarVersion,
  parseImageDataUrl,
  selectBotAvatarDiskPrune,
} from './BotAvatarImageCache';
import type {
  BotAvatarDisplay,
  BotAvatarFetcher,
  BotAvatarImageBridge,
  BotAvatarLoadToken,
  DiskCacheFileEntry,
} from './BotAvatarImageCache';
import { botAvatarCacheRoot } from './DeviceCacheStore';

export type { BotAvatarDisplay, BotAvatarFetcher, BotAvatarImageBridge };

export const BOT_AVATAR_REV_KEY: string = 'yuyu_bot_avatar_rev';

const base64Helper = new util.Base64Helper();

async function ensureDirAsync(dir: string): Promise<void> {
  if (dir.length === 0) return;
  try {
    if (await fileIo.access(dir)) return;
  } catch { /* create */ }
  const segments: string[] = [];
  let cur = dir;
  while (cur.length > 1) {
    let ok = false;
    try { ok = await fileIo.access(cur); } catch { ok = false; }
    if (ok) break;
    segments.unshift(cur);
    const slash = cur.lastIndexOf('/');
    if (slash <= 0) break;
    cur = cur.substring(0, slash);
  }
  for (let i = 0; i < segments.length; i++) {
    try { await fileIo.mkdir(segments[i]); } catch { /* ignore race */ }
  }
}

async function removeDirAsync(dir: string): Promise<void> {
  if (dir.length === 0) return;
  try {
    if (!(await fileIo.access(dir))) return;
    const names = await fileIo.listFile(dir);
    const sep = dir.endsWith('/') ? '' : '/';
    for (let i = 0; i < names.length; i++) {
      const child = `${dir}${sep}${names[i]}`;
      try {
        const st = await fileIo.stat(child);
        if (st.isDirectory()) {
          await removeDirAsync(child);
        } else {
          await fileIo.unlink(child);
        }
      } catch {
        try { await fileIo.unlink(child); } catch {}
      }
    }
    try { await fileIo.rmdir(dir); } catch {}
  } catch {
    // Non-fatal cleanup error.
  }
}

function deferReleasePixelMap(pm: image.PixelMap): void {
  setTimeout((): void => {
    try {
      void pm.release().catch((): void => {});
    } catch {
      // Ignore already-disposed PixelMaps.
    }
  }, 500);
}

function copyBytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** The picture as the decoder gets it. What is kept on disk stays as the computer sent it. */
function forDecoder(buf: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(buf);
  if (!isMarkup(bytes)) return buf;
  try {
    const svg = utf8Decode(bytes);
    const drawable = ellipsesAsPaths(svg);
    return drawable === svg ? buf : copyBytesToArrayBuffer(utf8Encode(drawable));
  } catch {
    // Not UTF-8: the decoder tells whether it reads it.
    return buf;
  }
}

/** An SVG is drawn at the size asked for, so a small one is asked for large enough to stay sharp. */
const SVG_AVATAR_EDGE_PX: number = 256;

async function decodeResizedAsync(buf: ArrayBuffer, maxEdgePx: number): Promise<image.PixelMap | null> {
  const source = image.createImageSource(forDecoder(buf));
  try {
    let opts: image.DecodingOptions | undefined = undefined;
    try {
      const info = await source.getImageInfo();
      const longest = Math.max(info.size.width, info.size.height);
      const target = fitAvatarDecodeSize(info.size.width, info.size.height, maxEdgePx);
      if (info.mimeType === 'image/svg+xml' && longest > 0 && longest < SVG_AVATAR_EDGE_PX) {
        const scale = SVG_AVATAR_EDGE_PX / longest;
        opts = {
          desiredSize: {
            width: Math.max(1, Math.round(info.size.width * scale)),
            height: Math.max(1, Math.round(info.size.height * scale)),
          },
        };
      } else if (target !== null) {
        opts = { desiredSize: { width: target.width, height: target.height } };
      }
    } catch {
      // Fall back to full-size decode when image info cannot be read ahead of decoding.
    }
    return opts !== undefined ? await source.createPixelMap(opts) : await source.createPixelMap();
  } catch {
    return null;
  } finally {
    try {
      await source.release();
    } catch {}
  }
}

class BotAvatarImageStore implements BotAvatarImageBridge {
  private readonly cache: BotAvatarImageCache<image.PixelMap>;
  private readonly inlineCache: InlineAvatarCache<image.PixelMap>;
  private fetcher: BotAvatarFetcher | null = null;
  private diskQueue: Promise<void> = Promise.resolve();
  private tmpSeq: number = 0;

  constructor() {
    this.cache = new BotAvatarImageCache<image.PixelMap>(BOT_AVATAR_MAX_MEMORY, deferReleasePixelMap);
    this.inlineCache = new InlineAvatarCache<image.PixelMap>(BOT_AVATAR_MAX_INLINE_MEMORY, deferReleasePixelMap);
  }

  ensureStorageInitialized(): void {
    try {
      if (!AppStorage.has(BOT_AVATAR_REV_KEY)) {
        AppStorage.setOrCreate<number>(BOT_AVATAR_REV_KEY, this.cache.getRevision() + this.inlineCache.getRevision());
      }
    } catch {}
  }

  private publishRevision(): void {
    try {
      AppStorage.setOrCreate<number>(BOT_AVATAR_REV_KEY, this.cache.getRevision() + this.inlineCache.getRevision());
    } catch {}
  }

  private enqueueDisk(op: () => Promise<void>): Promise<void> {
    this.diskQueue = this.diskQueue.then(op, op);
    return this.diskQueue;
  }

  /** An atomic rename for the previous server can still be running after the switch. */
  pendingDiskWrites(): Promise<void> {
    return this.diskQueue;
  }

  setFetcher(fetcher: BotAvatarFetcher): void {
    this.fetcher = fetcher;
  }

  resolve(
    hostId: string, botId: string, file: string, updatedAt: number, saved: boolean = true,
  ): BotAvatarDisplay<image.PixelMap> {
    const h = hostId.trim();
    const b = botId.trim();
    const v = botAvatarVersion(file, updatedAt);
    const current = this.cache.resolve(h, b, v);
    if (h.length > 0 && b.length > 0 && this.cache.needsLoad(h, b, v)) {
      this.startLoad(h, b, v, true, file, saved);
    }
    return current;
  }

  /**
   * A pack's picture for the Bot's state. The main one stands in while it loads and when it is missing.
   * A Bot has one picture on disk, which stays the main one.
   */
  resolvePack(
    hostId: string, botId: string, stateFile: string, mainFile: string, updatedAt: number,
  ): BotAvatarDisplay<image.PixelMap> {
    if (stateFile !== mainFile) {
      const own = this.resolve(hostId, botId, stateFile, updatedAt, false);
      if (own.kind === 'ready' && !own.stale) return own;
    }
    return this.resolve(hostId, botId, mainFile, updatedAt);
  }

  /** Decodes and caches an unsaved local data URL off the UI thread (e.g. picker preview before upload). */
  resolveInlineDataUrl(dataUrl: string): BotAvatarDisplay<image.PixelMap> {
    const trimmed = dataUrl.trim();
    if (trimmed.length === 0) {
      const fb: BotAvatarDisplay<image.PixelMap> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }
    const current = this.inlineCache.resolve(trimmed);
    if (current.kind !== 'loading') return current;
    const parsed = parseImageDataUrl(trimmed);
    if (parsed === null) {
      this.inlineCache.markInvalid(trimmed);
      const fb: BotAvatarDisplay<image.PixelMap> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }
    const gen = this.inlineCache.beginLoad(trimmed);
    if (gen !== null) {
      void this.decodeInlineAsync(trimmed, parsed.base64, gen);
    }
    return current;
  }

  private async decodeInlineAsync(dataUrl: string, base64: string, gen: number): Promise<void> {
    try {
      const bytes = await base64Helper.decode(base64);
      if (!this.inlineCache.isGenerationCurrent(gen)) return;
      if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_MAX_BYTES) {
        if (this.inlineCache.failLoad(dataUrl, gen)) this.publishRevision();
        return;
      }
      const pm = await decodeResizedAsync(copyBytesToArrayBuffer(bytes), BOT_AVATAR_DECODE_MAX_PX);
      if (!this.inlineCache.isGenerationCurrent(gen)) {
        if (pm !== null) deferReleasePixelMap(pm);
        return;
      }
      if (pm === null) {
        if (this.inlineCache.failLoad(dataUrl, gen)) this.publishRevision();
      } else if (this.inlineCache.finishLoad(dataUrl, gen, pm)) {
        this.publishRevision();
      }
    } catch {
      if (this.inlineCache.failLoad(dataUrl, gen)) this.publishRevision();
    }
  }

  warmFromDisk(hostId: string, botId: string, file: string, updatedAt: number): void {
    const h = hostId.trim();
    const b = botId.trim();
    const v = botAvatarVersion(file, updatedAt);
    if (h.length === 0 || b.length === 0 || !this.cache.needsLoad(h, b, v)) return;
    this.startLoad(h, b, v, false, file);
  }

  prefetch(hostId: string, botId: string, file: string, updatedAt: number): void {
    const h = hostId.trim();
    const b = botId.trim();
    const v = botAvatarVersion(file, updatedAt);
    if (h.length === 0 || b.length === 0 || !this.cache.needsLoad(h, b, v)) return;
    this.startLoad(h, b, v, true, file);
  }

  async seedFromBase64(
    hostId: string,
    botId: string,
    file: string,
    updatedAt: number,
    dataBase64: string,
  ): Promise<boolean> {
    const h = hostId.trim();
    const b = botId.trim();
    const v = botAvatarVersion(file, updatedAt);
    const cleanBase64 = dataBase64.trim();
    if (h.length === 0 || b.length === 0 || cleanBase64.length === 0) return false;
    // Immediately invalidate any older in-flight host fetch for this Bot before awaiting decode.
    const token = this.cache.beginAuthoritativeSeed(h, b, v);
    try {
      const bytes = await base64Helper.decode(cleanBase64);
      if (!this.cache.isTokenCurrent(h, b, token)) return false;
      if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_MAX_BYTES) {
        this.cache.cancelLoad(h, b, v, token);
        return false;
      }
      const ab = copyBytesToArrayBuffer(bytes);
      const pm = await decodeResizedAsync(ab, BOT_AVATAR_DECODE_MAX_PX);
      if (!this.cache.isTokenCurrent(h, b, token)) {
        if (pm !== null) deferReleasePixelMap(pm);
        return false;
      }
      if (pm === null) {
        this.cache.cancelLoad(h, b, v, token);
        return false;
      }
      const hash = botAvatarContentHash(cleanBase64);
      if (!this.cache.finishLoad(h, b, v, token, pm, hash)) {
        return false;
      }
      this.publishRevision();
      this.scheduleWriteDiskAndPruneOldVersions(h, b, v, ab, token);
      return true;
    } catch {
      this.cache.cancelLoad(h, b, v, token);
      return false;
    }
  }

  reconcileHost(hostId: string, liveImageBotIds: string[]): void {
    const h = hostId.trim();
    if (h.length === 0) return;
    const evicted = this.cache.reconcileHost(h, liveImageBotIds);
    const hostPrefix = botAvatarHostPrefix(h);
    const keepBotPrefixes: string[] = [];
    for (let i = 0; i < liveImageBotIds.length; i++) {
      keepBotPrefixes.push(botAvatarBotPrefix(h, liveImageBotIds[i]));
    }
    this.enqueueDisk(async (): Promise<void> => {
      await this.pruneHostDiskFilesAsync(hostPrefix, keepBotPrefixes);
    });
    if (evicted.length > 0) this.publishRevision();
  }

  retryHost(hostId: string): void {
    if (this.cache.retryHost(hostId)) {
      this.publishRevision();
    }
  }

  evictBot(hostId: string, botId: string): void {
    const h = hostId.trim();
    const b = botId.trim();
    const changed = this.cache.evictBot(h, b);
    const prefix = botAvatarBotPrefix(h, b);
    this.enqueueDisk(async (): Promise<void> => {
      await this.removeDiskByPrefixAsync(prefix);
    });
    if (changed) this.publishRevision();
  }

  evictHost(hostId: string): void {
    const h = hostId.trim();
    const changed = this.cache.evictHost(h);
    const prefix = botAvatarHostPrefix(h);
    this.enqueueDisk(async (): Promise<void> => {
      await this.removeDiskByPrefixAsync(prefix);
    });
    if (changed) this.publishRevision();
  }

  /** Releases in-memory PixelMaps under OS memory pressure while keeping the disk cache intact. */
  clearMemory(): void {
    this.inlineCache.clear();
    this.cache.clearAll();
    this.publishRevision();
  }

  /** Clears both memory and disk caches asynchronously on the serialized disk queue. */
  clearCache(): Promise<void> {
    this.inlineCache.clear();
    this.cache.clearAll();
    this.publishRevision();
    const root = botAvatarCacheRoot();
    if (root.length === 0) return this.diskQueue;
    return this.enqueueDisk(async (): Promise<void> => {
      await removeDirAsync(root);
    });
  }

  private diskPath(hostId: string, botId: string, version: string): string {
    const root = botAvatarCacheRoot();
    if (root.length === 0) return '';
    const sep = root.endsWith('/') ? '' : '/';
    return `${root}${sep}${botAvatarDiskFileName(hostId, botId, version)}`;
  }

  private async readDiskAsync(hostId: string, botId: string, version: string): Promise<ArrayBuffer | null> {
    await this.diskQueue;
    const path = this.diskPath(hostId, botId, version);
    if (path.length === 0) return null;
    try {
      if (!(await fileIo.access(path))) return null;
      const stat = await fileIo.stat(path);
      if (stat.size <= 0 || stat.size > BOT_AVATAR_MAX_BYTES) {
        try { await fileIo.unlink(path); } catch {}
        return null;
      }
      const file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
      try {
        const buf = new ArrayBuffer(stat.size);
        const readLen = await fileIo.read(file.fd, buf);
        if (readLen <= 0) {
          try { await fileIo.unlink(path); } catch {}
          return null;
        }
        return readLen === buf.byteLength ? buf : buf.slice(0, readLen);
      } finally {
        try { await fileIo.close(file); } catch {}
      }
    } catch {
      return null;
    }
  }

  private async removeDiskByPrefixAsync(prefix: string, keepFileName: string = ''): Promise<void> {
    const root = botAvatarCacheRoot();
    if (root.length === 0 || prefix.length === 0) return;
    try {
      if (!(await fileIo.access(root))) return;
      const names = await fileIo.listFile(root);
      const sep = root.endsWith('/') ? '' : '/';
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (name.startsWith(prefix) && name !== keepFileName) {
          try { await fileIo.unlink(`${root}${sep}${name}`); } catch {}
        }
      }
    } catch {
      // Ignore cleanup failures.
    }
  }

  private async pruneHostDiskFilesAsync(hostPrefix: string, keepBotPrefixes: string[]): Promise<void> {
    const root = botAvatarCacheRoot();
    if (root.length === 0 || hostPrefix.length === 0) return;
    try {
      if (!(await fileIo.access(root))) return;
      const names = await fileIo.listFile(root);
      const sep = root.endsWith('/') ? '' : '/';
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (!name.startsWith(hostPrefix)) continue;
        let kept = false;
        for (let j = 0; j < keepBotPrefixes.length; j++) {
          if (name.startsWith(keepBotPrefixes[j])) {
            kept = true;
            break;
          }
        }
        if (!kept) {
          try { await fileIo.unlink(`${root}${sep}${name}`); } catch {}
        }
      }
    } catch {
      // Ignore cleanup failures.
    }
  }

  private async pruneGlobalDiskQuotaAsync(root: string, keepFileName: string): Promise<void> {
    try {
      if (!(await fileIo.access(root))) return;
      const names = await fileIo.listFile(root);
      const sep = root.endsWith('/') ? '' : '/';
      const entries: DiskCacheFileEntry[] = [];
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (name !== keepFileName && name.includes('.tmp.')) {
          entries.push({ name, size: 0, mtime: 0 });
          continue;
        }
        try {
          const st = await fileIo.stat(`${root}${sep}${name}`);
          if (!st.isDirectory()) {
            entries.push({ name, size: st.size, mtime: st.mtime });
          }
        } catch {
          // Ignore vanished files.
        }
      }
      const victims = selectBotAvatarDiskPrune(
        entries,
        keepFileName,
        BOT_AVATAR_MAX_DISK_FILES,
        BOT_AVATAR_MAX_DISK_BYTES,
      );
      for (let i = 0; i < victims.length; i++) {
        try { await fileIo.unlink(`${root}${sep}${victims[i]}`); } catch {}
      }
    } catch {
      // Ignore cleanup failures.
    }
  }

  private scheduleWriteDiskAndPruneOldVersions(
    hostId: string,
    botId: string,
    version: string,
    buf: ArrayBuffer,
    token: BotAvatarLoadToken,
  ): void {
    const root = botAvatarCacheRoot();
    const fileName = botAvatarDiskFileName(hostId, botId, version);
    const path = this.diskPath(hostId, botId, version);
    if (root.length === 0 || path.length === 0 || buf.byteLength <= 0) return;
    const tmpPath = `${path}.tmp.${++this.tmpSeq}`;
    const botPrefix = botAvatarBotPrefix(hostId, botId);
    this.enqueueDisk(async (): Promise<void> => {
      if (!this.cache.isTokenCurrent(hostId, botId, token)) return;
      try {
        await ensureDirAsync(root);
        if (!this.cache.isTokenCurrent(hostId, botId, token)) return;
        const file = await fileIo.open(
          tmpPath,
          fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE,
        );
        try {
          await fileIo.write(file.fd, buf);
        } finally {
          try { await fileIo.close(file); } catch {}
        }
        if (!this.cache.isTokenCurrent(hostId, botId, token)) {
          try { await fileIo.unlink(tmpPath); } catch {}
          return;
        }
        await fileIo.rename(tmpPath, path);
        await this.removeDiskByPrefixAsync(botPrefix, fileName);
        await this.pruneGlobalDiskQuotaAsync(root, fileName);
      } catch {
        try { await fileIo.unlink(tmpPath); } catch {}
      }
    });
  }

  private startLoad(
    hostId: string, botId: string, version: string, allowRemoteFetch: boolean, file: string, saved: boolean = true,
  ): void {
    if (allowRemoteFetch && this.fetcher === null) {
      // Still allow warming from disk even before a host fetcher is registered.
      allowRemoteFetch = false;
    }
    const token = this.cache.beginLoad(hostId, botId, version);
    if (token === null) return;
    void this.loadFromDiskOrRemote(hostId, botId, version, token, allowRemoteFetch, file, saved);
  }

  private async loadFromDiskOrRemote(
    hostId: string,
    botId: string,
    version: string,
    token: BotAvatarLoadToken,
    allowRemoteFetch: boolean,
    file: string,
    saved: boolean,
  ): Promise<void> {
    const diskBuf = await this.readDiskAsync(hostId, botId, version);
    if (!this.cache.isTokenCurrent(hostId, botId, token)) return;
    if (diskBuf !== null) {
      const pm = await decodeResizedAsync(diskBuf, BOT_AVATAR_DECODE_MAX_PX);
      if (!this.cache.isTokenCurrent(hostId, botId, token)) {
        if (pm !== null) deferReleasePixelMap(pm);
        return;
      }
      if (pm !== null) {
        if (this.cache.finishLoad(hostId, botId, version, token, pm)) {
          this.publishRevision();
        }
        return;
      }
      const badPath = this.diskPath(hostId, botId, version);
      if (badPath.length > 0) {
        this.enqueueDisk(async (): Promise<void> => {
          try { await fileIo.unlink(badPath); } catch {}
        });
      }
    }

    const fetcher = this.fetcher;
    if (!allowRemoteFetch || fetcher === null) {
      this.cache.cancelLoad(hostId, botId, version, token);
      return;
    }

    try {
      const res = await fetcher(hostId, botId, file);
      if (!this.cache.isTokenCurrent(hostId, botId, token)) return;
      if (res.kind === 'transient') {
        if (this.cache.failLoad(hostId, botId, version, token, true)) this.publishRevision();
        return;
      }
      if (res.kind === 'missing') {
        if (this.cache.failLoad(hostId, botId, version, token, false)) this.publishRevision();
        return;
      }
      const parsed = parseImageDataUrl(res.dataUrl);
      if (parsed === null) {
        if (this.cache.failLoad(hostId, botId, version, token, false)) this.publishRevision();
        return;
      }
      const hash = botAvatarContentHash(parsed.base64);
      const bytes = await base64Helper.decode(parsed.base64);
      if (!this.cache.isTokenCurrent(hostId, botId, token)) return;
      if (bytes.byteLength === 0 || bytes.byteLength > BOT_AVATAR_MAX_BYTES) {
        if (this.cache.failLoad(hostId, botId, version, token, false)) this.publishRevision();
        return;
      }
      const ab = copyBytesToArrayBuffer(bytes);
      if (this.cache.tryReuseUnchanged(hostId, botId, version, token, hash)) {
        this.publishRevision();
        if (saved) this.scheduleWriteDiskAndPruneOldVersions(hostId, botId, version, ab, token);
        return;
      }
      const pm = await decodeResizedAsync(ab, BOT_AVATAR_DECODE_MAX_PX);
      if (!this.cache.isTokenCurrent(hostId, botId, token)) {
        if (pm !== null) deferReleasePixelMap(pm);
        return;
      }
      if (pm === null) {
        if (this.cache.failLoad(hostId, botId, version, token, false)) this.publishRevision();
        return;
      }
      if (this.cache.finishLoad(hostId, botId, version, token, pm, hash)) {
        this.publishRevision();
      }
      if (saved) this.scheduleWriteDiskAndPruneOldVersions(hostId, botId, version, ab, token);
    } catch {
      if (this.cache.failLoad(hostId, botId, version, token, true)) this.publishRevision();
    }
  }
}

export const botAvatarImageStore: BotAvatarImageStore = new BotAvatarImageStore();
