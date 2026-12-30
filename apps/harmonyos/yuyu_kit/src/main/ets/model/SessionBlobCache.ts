// Bounded in-memory LRU cache for session image data URLs (`${fullSessionId}:${hash}`).
// Tracks both entry count and character length of each data URL, keeps the currently
// displayed session protected from eviction, and exposes plain Record snapshots for ArkUI.

export const DEFAULT_MAX_SESSION_BLOBS: number = 64;
export const DEFAULT_MAX_SESSION_BLOB_BYTES: number = 24 * 1024 * 1024;

export interface SessionBlobDropResult {
  changed: boolean;
  snapshot: Record<string, string>;
}

export class SessionBlobCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly entries: Map<string, string> = new Map<string, string>();
  private totalBytes: number = 0;
  private currentSnapshot: Record<string, string> = {};

  constructor(maxEntries: number = DEFAULT_MAX_SESSION_BLOBS, maxBytes: number = DEFAULT_MAX_SESSION_BLOB_BYTES) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.maxBytes = Math.max(1, Math.floor(maxBytes));
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  snapshot(): Record<string, string> {
    return this.currentSnapshot;
  }

  /** Reconciles internal LRU state if external code replaced the published snapshot reference. */
  syncExternal(record: Record<string, string>): void {
    if (record === this.currentSnapshot) return;
    this.entries.clear();
    this.totalBytes = 0;
    const keys: string[] = Object.keys(record);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const value = record[key];
      if (typeof value === 'string' && value.length > 0) {
        this.entries.set(key, value);
        this.totalBytes += value.length;
      }
    }
    this.currentSnapshot = record;
  }

  /** Marks a cached entry as most recently used without allocating a new snapshot. */
  touch(key: string): string | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  get(key: string): string | undefined {
    return this.touch(key);
  }

  /**
   * Stores `dataUrl` under `key`, promotes it to most recently used, and evicts the
   * least recently used entries outside `protectedPrefix` until within count and byte caps.
   */
  set(key: string, dataUrl: string, protectedPrefix?: string): Record<string, string> {
    if (dataUrl.length === 0) return this.currentSnapshot;
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.totalBytes -= previous.length;
      this.entries.delete(key);
    }
    this.entries.set(key, dataUrl);
    this.totalBytes += dataUrl.length;
    this.evict(key, protectedPrefix);
    this.currentSnapshot = this.buildSnapshot();
    return this.currentSnapshot;
  }

  /** Drops all entries whose key begins with `prefix` (e.g. `${fullSessionId}:` or `${hostId}/`). */
  dropPrefix(prefix: string): SessionBlobDropResult {
    if (prefix.length === 0 || this.entries.size === 0) {
      return { changed: false, snapshot: this.currentSnapshot };
    }
    const keys: string[] = Array.from(this.entries.keys());
    let changed = false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key.startsWith(prefix)) continue;
      const value = this.entries.get(key);
      if (value !== undefined) {
        this.totalBytes -= value.length;
        this.entries.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.currentSnapshot = this.buildSnapshot();
    }
    return { changed, snapshot: this.currentSnapshot };
  }

  clear(): Record<string, string> {
    this.entries.clear();
    this.totalBytes = 0;
    this.currentSnapshot = {};
    return this.currentSnapshot;
  }

  private evict(keepKey: string, protectedPrefix?: string): void {
    const guard = protectedPrefix !== undefined && protectedPrefix.length > 0 ? protectedPrefix : '';
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const victim = this.oldestEvictableKey(keepKey, guard);
      if (victim === undefined) break;
      const removed = this.entries.get(victim);
      if (removed !== undefined) {
        this.totalBytes -= removed.length;
      }
      this.entries.delete(victim);
    }
  }

  private oldestEvictableKey(keepKey: string, protectedPrefix: string): string | undefined {
    const keys: string[] = Array.from(this.entries.keys());
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === keepKey) continue;
      if (protectedPrefix.length > 0 && key.startsWith(protectedPrefix)) continue;
      return key;
    }
    return undefined;
  }

  private buildSnapshot(): Record<string, string> {
    const next: Record<string, string> = {};
    this.entries.forEach((value: string, key: string): void => {
      next[key] = value;
    });
    return next;
  }
}
