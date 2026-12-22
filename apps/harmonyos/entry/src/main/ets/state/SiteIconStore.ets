// 1:1 port of Kettu for iOS SiteIconStore.swift + SiteIcons.swift:
// Fetches site favicons from Google's s2 favicon endpoint for privacy-validated public hosts
// (subdomain -> registrable domain fallback), caps responses at 16 KiB, caches positive hits
// for 30 days and 0-byte negative sentinels for 1 day under `deviceCache.linkIconCacheRoot()`,
// and applies 30s..600s exponential backoff on network errors.

import { http } from '@kit.NetworkKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import {
  SITE_ICON_KEPT_MS,
  SITE_ICON_MAX_BYTES,
  SITE_ICON_MAX_MEMORY,
  SITE_ICON_MISSING_MS,
  siteIconCandidates,
  siteIconCandidatesForHost,
  siteIconRetryDelayMs,
  siteIconServiceUrlForSite,
} from '@yuyu/kit';
import { linkIconCacheRoot } from './DeviceCacheStore';

interface FailedFetch {
  at: number;
  count: number;
}

type FetchOutcomeKind = 'found' | 'missing' | 'unreachable';

interface FetchOutcome {
  kind: FetchOutcomeKind;
  dataUrl?: string;
  bytes?: Uint8Array;
}

const base64Helper = new util.Base64Helper();

function safeFileName(host: string): string {
  return host.replace(/[^a-z0-9.-]/g, '_');
}

function sniffImageMime(bytes: Uint8Array, headerMime: string): string {
  const lower = headerMime.toLowerCase();
  if (lower.startsWith('image/')) {
    const semi = lower.indexOf(';');
    return semi > 0 ? lower.slice(0, semi).trim() : lower.trim();
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return 'image/x-icon';
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return 'image/png';
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const b64 = base64Helper.encodeToStringSync(bytes);
  return `data:${mime};base64,${b64}`;
}

function ensureDir(dir: string): void {
  if (dir.length === 0) return;
  try {
    if (fileIo.accessSync(dir)) return;
  } catch { /* create */ }
  const segments: string[] = [];
  let cur = dir;
  while (cur.length > 1) {
    let ok = false;
    try { ok = fileIo.accessSync(cur); } catch { ok = false; }
    if (ok) break;
    segments.unshift(cur);
    const slash = cur.lastIndexOf('/');
    if (slash <= 0) break;
    cur = cur.substring(0, slash);
  }
  for (let i = 0; i < segments.length; i++) {
    try { fileIo.mkdirSync(segments[i]); } catch { /* ignore race */ }
  }
}

export class SiteIconStore {
  private memory: Map<string, string> = new Map();
  private missingUntil: Map<string, number> = new Map();
  private failed: Map<string, FailedFetch> = new Map();
  private inFlight: Map<string, Promise<string | null>> = new Map();
  private generation: number = 0;
  private externalFetchAllowed: () => boolean = (): boolean => true;

  /** Registers an instance-policy gate; when false, no third-party favicon requests leave the device. */
  setExternalFetchAllowed(predicate: () => boolean): void {
    this.externalFetchAllowed = predicate;
  }

  /** Synchronously returns a cached data URL if already loaded in memory. */
  cachedForUrl(rawUrl: string): string | null {
    const candidates = siteIconCandidates(rawUrl);
    return this.cachedFromCandidates(candidates);
  }

  /** Synchronously returns a cached data URL for a raw host string (e.g. MCP server site). */
  cachedForHost(rawHost: string): string | null {
    const candidates = siteIconCandidatesForHost(rawHost);
    return this.cachedFromCandidates(candidates);
  }

  private cachedFromCandidates(candidates: string[]): string | null {
    for (let i = 0; i < candidates.length; i++) {
      const hit = this.memory.get(candidates[i]);
      if (hit !== undefined) {
        // Refresh LRU order
        this.memory.delete(candidates[i]);
        this.memory.set(candidates[i], hit);
        return hit;
      }
    }
    return null;
  }

  /** Loads a favicon data URL for an http(s) URL, checking memory, disk, and Google s2 with fallback. */
  async iconForUrl(rawUrl: string): Promise<string | null> {
    const candidates = siteIconCandidates(rawUrl);
    if (candidates.length === 0) return null;
    return this.resolveCandidates(candidates);
  }

  /** Loads a favicon data URL for a raw hostname (e.g. `mcp.linear.app`). */
  async iconForHost(rawHost: string): Promise<string | null> {
    const candidates = siteIconCandidatesForHost(rawHost);
    if (candidates.length === 0) return null;
    return this.resolveCandidates(candidates);
  }

  /** Clears memory, negative cache, backoff counters, and increments generation to discard in-flight writes. */
  clear(): void {
    this.generation++;
    this.memory.clear();
    this.missingUntil.clear();
    this.failed.clear();
    this.inFlight.clear();
  }

  private rememberMemory(host: string, dataUrl: string): void {
    this.memory.delete(host);
    this.memory.set(host, dataUrl);
    if (this.memory.size > SITE_ICON_MAX_MEMORY) {
      const keys = Array.from(this.memory.keys());
      if (keys.length > 0) this.memory.delete(keys[0]);
    }
  }

  private async resolveCandidates(candidates: string[]): Promise<string | null> {
    const primary = candidates[0];
    const memHit = this.cachedFromCandidates(candidates);
    if (memHit !== null) return memHit;

    const existing = this.inFlight.get(primary);
    if (existing !== undefined) return existing;

    const gen = this.generation;
    const task = this.fetchChain(candidates, gen).finally((): void => {
      if (this.inFlight.get(primary) === task) {
        this.inFlight.delete(primary);
      }
    });
    this.inFlight.set(primary, task);
    return task;
  }

  private async fetchChain(candidates: string[], gen: number): Promise<string | null> {
    const now = Date.now();
    for (let i = 0; i < candidates.length; i++) {
      const host = candidates[i];
      const mem = this.memory.get(host);
      if (mem !== undefined) return mem;

      const missingExp = this.missingUntil.get(host);
      if (missingExp !== undefined && now < missingExp) continue;

      const failRec = this.failed.get(host);
      if (failRec !== undefined && now - failRec.at < siteIconRetryDelayMs(failRec.count)) {
        continue;
      }

      const diskHit = this.readDisk(host, now);
      if (diskHit === 'missing') {
        this.missingUntil.set(host, now + SITE_ICON_MISSING_MS);
        continue;
      }
      if (diskHit !== null) {
        if (gen === this.generation) this.rememberMemory(host, diskHit);
        return diskHit;
      }

      if (!this.externalFetchAllowed()) {
        continue;
      }

      const outcome = await this.fetchRemote(host);
      if (gen !== this.generation) return null;

      if (outcome.kind === 'found' && outcome.dataUrl !== undefined && outcome.bytes !== undefined) {
        this.failed.delete(host);
        this.missingUntil.delete(host);
        this.rememberMemory(host, outcome.dataUrl);
        this.writeDisk(host, outcome.bytes);
        return outcome.dataUrl;
      }
      if (outcome.kind === 'missing') {
        this.failed.delete(host);
        this.missingUntil.set(host, Date.now() + SITE_ICON_MISSING_MS);
        this.writeDisk(host, new Uint8Array(0));
        continue;
      }
      const prevCount = this.failed.get(host)?.count ?? 0;
      this.failed.set(host, { at: Date.now(), count: prevCount + 1 });
    }
    return null;
  }

  private diskPath(host: string): string | null {
    const root = linkIconCacheRoot();
    if (root.length === 0) return null;
    const sep = root.endsWith('/') ? '' : '/';
    return `${root}${sep}${safeFileName(host)}`;
  }

  private readDisk(host: string, now: number): string | 'missing' | null {
    const path = this.diskPath(host);
    if (path === null) return null;
    try {
      if (!fileIo.accessSync(path)) return null;
      const stat = fileIo.statSync(path);
      const ageMs = now - stat.mtime * 1000;
      if (stat.size === 0) {
        if (ageMs >= 0 && ageMs < SITE_ICON_MISSING_MS) return 'missing';
        try { fileIo.unlinkSync(path); } catch { /* ignore */ }
        return null;
      }
      if (stat.size > SITE_ICON_MAX_BYTES || ageMs < 0 || ageMs >= SITE_ICON_KEPT_MS) {
        try { fileIo.unlinkSync(path); } catch { /* ignore */ }
        return null;
      }
      const file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
      try {
        const buf = new ArrayBuffer(stat.size);
        const readLen = fileIo.readSync(file.fd, buf);
        const bytes = new Uint8Array(buf, 0, readLen);
        if (bytes.length === 0) return 'missing';
        return bytesToDataUrl(bytes, sniffImageMime(bytes, ''));
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      return null;
    }
  }

  private writeDisk(host: string, bytes: Uint8Array): void {
    const root = linkIconCacheRoot();
    const path = this.diskPath(host);
    if (root.length === 0 || path === null) return;
    try {
      ensureDir(root);
      const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        if (bytes.length > 0) {
          fileIo.writeSync(file.fd, bytes.buffer as ArrayBuffer);
        }
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      // Cache write failure is non-fatal.
    }
  }

  private async fetchRemote(host: string): Promise<FetchOutcome> {
    if (!this.externalFetchAllowed()) {
      return { kind: 'unreachable' };
    }
    const url = siteIconServiceUrlForSite(host);
    if (url === null) return { kind: 'missing' };
    const req = http.createHttp();
    try {
      const resp = await req.request(url, {
        method: http.RequestMethod.GET,
        connectTimeout: 10_000,
        readTimeout: 10_000,
        usingCache: false,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
      });
      if (resp.responseCode !== 200) {
        return { kind: 'missing' };
      }
      let contentType = '';
      const headerObj = resp.header as Record<string, string>;
      if (headerObj !== undefined && headerObj !== null) {
        const keys = Object.keys(headerObj);
        for (let i = 0; i < keys.length; i++) {
          if (keys[i].toLowerCase() === 'content-type') {
            contentType = String(headerObj[keys[i]] ?? '');
            break;
          }
        }
      }
      if (!contentType.toLowerCase().startsWith('image/')) {
        return { kind: 'missing' };
      }
      const rawBuf = resp.result as ArrayBuffer;
      if (rawBuf === undefined || rawBuf === null || rawBuf.byteLength === 0 || rawBuf.byteLength > SITE_ICON_MAX_BYTES) {
        return { kind: 'missing' };
      }
      const bytes = new Uint8Array(rawBuf);
      const mime = sniffImageMime(bytes, contentType);
      return { kind: 'found', bytes, dataUrl: bytesToDataUrl(bytes, mime) };
    } catch {
      return { kind: 'unreachable' };
    } finally {
      req.destroy();
    }
  }
}

export const siteIcons = new SiteIconStore();
