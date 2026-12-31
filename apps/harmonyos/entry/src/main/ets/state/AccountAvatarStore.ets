// Process-wide decoded PixelMap + disk cache for signed-in account avatars.
// Decodes and downscales off the UI thread, renders cached PixelMaps synchronously via
// Image(pixelMap).syncLoad(true), keeps the previous image visible during same-account URL
// updates, writes disk asynchronously, trims RAM under memory pressure, and purges memory + disk
// on account switch or sign-out.

import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { http } from '@kit.NetworkKit';
import type { AccountViewState } from '@yuyu/kit';
import {
  ACCOUNT_AVATAR_DECODE_MAX_PX,
  ACCOUNT_AVATAR_MAX_BYTES,
  ACCOUNT_AVATAR_MAX_MEMORY,
  AccountAvatarCache,
  accountAvatarDiskFileName,
  fitAvatarDecodeSize,
  isFetchableAccountAvatarUrl,
  selectAccountAvatarDiskRemovals,
} from './AccountAvatarCache';
import type { AccountAvatarDisplay } from './AccountAvatarCache';
import { accountAvatarCacheRoot } from './DeviceCacheStore';

export type { AccountAvatarDisplay };

export const ACCOUNT_AVATAR_REV_KEY: string = 'yuyu_account_avatar_rev';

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

async function clearDirFilesAsync(dir: string, removeRoot: boolean = false): Promise<void> {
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
          await clearDirFilesAsync(child, true);
        } else {
          await fileIo.unlink(child);
        }
      } catch {
        try { await fileIo.unlink(child); } catch {}
      }
    }
    if (removeRoot) {
      try { await fileIo.rmdir(dir); } catch {}
    }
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

async function decodeResizedAsync(buf: ArrayBuffer, maxEdgePx: number): Promise<image.PixelMap | null> {
  const source = image.createImageSource(buf);
  try {
    let opts: image.DecodingOptions | undefined = undefined;
    try {
      const info = await source.getImageInfo();
      const target = fitAvatarDecodeSize(info.size.width, info.size.height, maxEdgePx);
      if (target !== null) {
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

class AccountAvatarStore {
  private readonly cache: AccountAvatarCache<image.PixelMap>;
  private urlAllowed: (url: string) => boolean = (): boolean => true;
  private diskQueue: Promise<void> = Promise.resolve();
  private tmpSeq: number = 0;

  constructor() {
    this.cache = new AccountAvatarCache<image.PixelMap>(ACCOUNT_AVATAR_MAX_MEMORY, deferReleasePixelMap);
  }

  /** Registers an instance-policy gate; blocks external/official avatar requests on private instances. */
  setUrlAllowed(predicate: (url: string) => boolean): void {
    this.urlAllowed = predicate;
  }

  /** Clears in-memory PixelMaps on instance switch without deleting the previous instance's disk cache. */
  onInstanceSwitched(): void {
    this.cache.resetForInstanceSwitch();
    this.publishRevision();
  }

  ensureStorageInitialized(): void {
    try {
      if (!AppStorage.has(ACCOUNT_AVATAR_REV_KEY)) {
        AppStorage.setOrCreate<number>(ACCOUNT_AVATAR_REV_KEY, this.cache.getRevision());
      }
    } catch {
      // Ignore outside UIAbility stage lifecycle.
    }
  }

  private publishRevision(): void {
    try {
      AppStorage.setOrCreate<number>(ACCOUNT_AVATAR_REV_KEY, this.cache.getRevision());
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

  onAccountState(state: AccountViewState): void {
    if (state.status === 'loading') return;
    const account = state.status === 'signedIn' ? (state.reading?.account ?? null) : null;
    const accountId: string | null = account !== null ? account.id : null;
    const sync = this.cache.syncAccount(accountId);
    if (sync.shouldPurgeDisk) {
      const root = accountAvatarCacheRoot();
      if (root.length > 0) {
        this.enqueueDisk(async (): Promise<void> => {
          await clearDirFilesAsync(root);
        });
      }
    }
    if (sync.changed) {
      this.publishRevision();
    }
    if (account === null) return;

    const url = (account.avatarUrl ?? '').trim();
    if (url.length === 0) return;

    // A fresh profile check clears prior transient failures so offline avatars recover once online.
    if (!state.busy && state.error.length === 0 && this.cache.clearFailures()) {
      this.publishRevision();
    }

    if (!this.cache.needsLoad(account.id, url)) return;
    this.startLoad(account.id, url);
  }

  resolve(accountId: string, url: string): AccountAvatarDisplay<image.PixelMap> {
    const cleanAcct = accountId.trim() || (this.cache.getActiveAccountId() ?? '');
    const cleanUrl = url.trim();
    const current = this.cache.resolve(cleanAcct, cleanUrl);
    if (cleanAcct.length > 0 && cleanUrl.length > 0 && this.cache.needsLoad(cleanAcct, cleanUrl)) {
      this.startLoad(cleanAcct, cleanUrl);
    }
    return current;
  }

  /** Releases in-memory PixelMaps under OS memory pressure while keeping the disk cache intact. */
  clearMemory(): void {
    this.cache.clearAll();
    this.publishRevision();
  }

  /** Clears both memory and disk caches asynchronously on the serialized disk queue. */
  clearCache(): Promise<void> {
    this.cache.clearAll();
    this.publishRevision();
    const root = accountAvatarCacheRoot();
    if (root.length === 0) return this.diskQueue;
    return this.enqueueDisk(async (): Promise<void> => {
      await clearDirFilesAsync(root, true);
    });
  }

  private diskPath(accountId: string, url: string): string {
    const root = accountAvatarCacheRoot();
    if (root.length === 0) return '';
    const sep = root.endsWith('/') ? '' : '/';
    return `${root}${sep}${accountAvatarDiskFileName(accountId, url)}`;
  }

  private async readDiskAsync(accountId: string, url: string): Promise<ArrayBuffer | null> {
    // Wait for any prior queued purge/write so disk reads see a consistent directory.
    await this.diskQueue;
    const path = this.diskPath(accountId, url);
    if (path.length === 0) return null;
    try {
      if (!(await fileIo.access(path))) return null;
      const stat = await fileIo.stat(path);
      if (stat.size <= 0 || stat.size > ACCOUNT_AVATAR_MAX_BYTES) {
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

  private async pruneDiskAfterWriteAsync(root: string, keepFileName: string): Promise<void> {
    try {
      if (!(await fileIo.access(root))) return;
      const names = await fileIo.listFile(root);
      const removals = selectAccountAvatarDiskRemovals(names, keepFileName);
      const sep = root.endsWith('/') ? '' : '/';
      for (let i = 0; i < removals.length; i++) {
        try { await fileIo.unlink(`${root}${sep}${removals[i]}`); } catch {}
      }
    } catch {
      // Non-fatal cleanup error.
    }
  }

  private scheduleWriteDisk(accountId: string, url: string, buf: ArrayBuffer, gen: number): void {
    const root = accountAvatarCacheRoot();
    const fileName = accountAvatarDiskFileName(accountId, url);
    const path = this.diskPath(accountId, url);
    if (root.length === 0 || path.length === 0 || buf.byteLength <= 0) return;
    const tmpPath = `${path}.tmp.${++this.tmpSeq}`;
    this.enqueueDisk(async (): Promise<void> => {
      if (gen !== this.cache.getGeneration()) return;
      try {
        await ensureDirAsync(root);
        if (gen !== this.cache.getGeneration()) return;
        const file = await fileIo.open(
          tmpPath,
          fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE,
        );
        try {
          await fileIo.write(file.fd, buf);
        } finally {
          try { await fileIo.close(file); } catch {}
        }
        if (gen !== this.cache.getGeneration()) {
          try { await fileIo.unlink(tmpPath); } catch {}
          return;
        }
        await fileIo.rename(tmpPath, path);
        await this.pruneDiskAfterWriteAsync(root, fileName);
      } catch {
        try { await fileIo.unlink(tmpPath); } catch {}
      }
    });
  }

  private startLoad(accountId: string, url: string): void {
    const gen = this.cache.beginLoad(accountId, url);
    if (gen === null) return;
    if (!isFetchableAccountAvatarUrl(url) || !this.urlAllowed(url)) {
      if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
      return;
    }
    void this.loadFromDiskOrRemote(accountId, url, gen);
  }

  private async loadFromDiskOrRemote(accountId: string, url: string, gen: number): Promise<void> {
    const diskBuf = await this.readDiskAsync(accountId, url);
    if (gen !== this.cache.getGeneration()) return;
    if (diskBuf !== null) {
      const pm = await decodeResizedAsync(diskBuf, ACCOUNT_AVATAR_DECODE_MAX_PX);
      if (gen !== this.cache.getGeneration()) {
        if (pm !== null) deferReleasePixelMap(pm);
        return;
      }
      if (pm !== null) {
        if (this.cache.finishLoad(accountId, url, gen, pm)) {
          this.publishRevision();
        }
        return;
      }
      const badPath = this.diskPath(accountId, url);
      if (badPath.length > 0) {
        this.enqueueDisk(async (): Promise<void> => {
          try { await fileIo.unlink(badPath); } catch {}
        });
      }
    }

    if (!this.urlAllowed(url)) {
      if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
      return;
    }

    const req = http.createHttp();
    try {
      const resp = await req.request(url, {
        method: http.RequestMethod.GET,
        connectTimeout: 10_000,
        readTimeout: 10_000,
        maxLimit: ACCOUNT_AVATAR_MAX_BYTES,
        usingCache: false,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
      });
      if (gen !== this.cache.getGeneration()) return;
      if (resp.responseCode !== 200) {
        if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
        return;
      }
      const rawBuf = resp.result as ArrayBuffer;
      if (rawBuf === undefined || rawBuf === null || rawBuf.byteLength === 0 || rawBuf.byteLength > ACCOUNT_AVATAR_MAX_BYTES) {
        if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
        return;
      }
      const pm = await decodeResizedAsync(rawBuf, ACCOUNT_AVATAR_DECODE_MAX_PX);
      if (gen !== this.cache.getGeneration()) {
        if (pm !== null) deferReleasePixelMap(pm);
        return;
      }
      if (pm === null) {
        if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
        return;
      }
      if (this.cache.finishLoad(accountId, url, gen, pm)) {
        this.publishRevision();
      }
      this.scheduleWriteDisk(accountId, url, rawBuf, gen);
    } catch {
      if (this.cache.failLoad(accountId, url, gen)) this.publishRevision();
    } finally {
      req.destroy();
    }
  }
}

export const accountAvatarStore: AccountAvatarStore = new AccountAvatarStore();
