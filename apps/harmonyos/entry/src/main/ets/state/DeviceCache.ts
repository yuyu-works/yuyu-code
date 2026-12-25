// Disk cache of host session lists and recent threads, ported from Kettu for iOS DeviceCache.swift:
// the phone draws lists and an offline host's last conversations before any host answers, and the
// Storage settings screen measures and clears it. File access goes through CacheFileOps so the
// logic itself is plain TypeScript the Node tests drive with in-memory files.

import type {
  ArtifactSummary, BotChannelView, BotRequest, BotRoutingMode, BotView, NoProject, Project, SessionSummary, SessionThread, TaskSummary, ThreadEntry,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { PictureStore } from './PictureCache';

export interface CacheFileOps {
  read(path: string): string | undefined;
  write(path: string, text: string): void;
  remove(path: string, recursive: boolean): void;
  list(path: string): string[];
  size(path: string): number;
}

export interface CachedLists {
  savedAt: number;
  sessions: SessionSummary[];
  subSessions?: SessionSummary[];
  archivedSessions?: SessionSummary[];
  projects?: Project[];
  noProject?: NoProject;
  tasks?: TaskSummary[];
  taskSessions?: SessionSummary[];
  artifacts?: ArtifactSummary[];
  bots?: BotView[];
  botRequests?: BotRequest[];
  botChannels?: BotChannelView[];
  personalBotId?: string | null;
  personalRoutingMode?: BotRoutingMode;
  personalAgentSupported?: boolean;
  botOrder?: string[];
}

export interface CachedThread {
  savedAt: number;
  thread: SessionThread;
}

interface Envelope {
  version: number;
  savedAt: number;
}

interface PendingSave {
  hostId: string;
  generation: number;
  cleared: number;
  kind: 'lists' | 'thread';
  // The thread file hashes this caller-given key, never thread.sessionId: threads in memory carry
  // their full host-prefixed id, while callers key the cache by the host's own raw one.
  key: string;
  read: () => CachedLists | CachedThread | undefined;
}

export interface DeviceCacheLimits {
  threadsPerHost: number;
  entriesPerThread: number;
  bytesPerThread: number;
}

const DEFAULT_LIMITS: DeviceCacheLimits = {
  threadsPerHost: 10,
  entriesPerThread: 500,
  bytesPerThread: 512 * 1024,
};

// Ids come from the host, so they never name a file directly; a 32-bit FNV-1a digest is enough
// for the few dozen files a host keeps.
function fileName(id: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code < 0xdc00 ? 4 : 3;
    if (code >= 0xd800 && code < 0xdc00) index++;
  }
  return bytes;
}

// Kettu for iOS ByteCountFormatStyle.file: decimal units, '4 kB' / '11.7 MB' / '0 B'.
export function formatBytes(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const rounded = value >= 100 ? Math.round(value).toString() : (Math.round(value * 10) / 10).toString();
  return `${rounded} ${units[unit]}`;
}

export class DeviceCache {
  /** The pictures of the same computers, which take a folder of their own. */
  pictures: PictureStore | undefined;
  private readonly folder: string;
  private readonly files: CacheFileOps;
  private readonly limits: DeviceCacheLimits;
  private readonly delay: number;
  private readonly longestWait: number;
  private pending: Map<string, PendingSave> = new Map();
  private generations: Map<string, number> = new Map();
  private cleared: number = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private firstSaveAt: number = 0;

  constructor(folder: string, files: CacheFileOps, limits: DeviceCacheLimits = DEFAULT_LIMITS,
    delay: number = 2000, longestWait: number = 10000) {
    this.folder = folder;
    this.files = files;
    this.limits = limits;
    this.delay = delay;
    this.longestWait = Math.max(delay, longestWait);
  }

  private hostFolder(hostId: string): string {
    return this.folder + '/' + fileName(hostId);
  }

  private listsFile(hostId: string): string {
    return this.hostFolder(hostId) + '/lists.json';
  }

  private threadsFolder(hostId: string): string {
    return this.hostFolder(hostId) + '/threads';
  }

  private threadFile(hostId: string, sessionId: string, savedAt: number): string {
    return this.threadsFolder(hostId) + '/' + savedAt + '-' + fileName(sessionId) + '.json';
  }

  // MARK: Reading

  lists(hostId: string): CachedLists | undefined {
    const pending = this.pending.get(this.listsFile(hostId));
    if (pending !== undefined) {
      const cached = pending.read();
      if (cached !== undefined && 'sessions' in cached) return cached;
    }
    return this.decode<CachedLists>(this.files.read(this.listsFile(hostId)));
  }

  thread(hostId: string, sessionId: string): CachedThread | undefined {
    const key = fileName(sessionId);
    const folder = this.threadsFolder(hostId);
    for (const path of this.files.list(folder)) {
      if (!path.endsWith('-' + key + '.json')) continue;
      const cached = this.decode<CachedThread>(this.files.read(path));
      if (cached !== undefined) return cached;
    }
    return undefined;
  }

  private decode<T extends CachedLists | CachedThread>(raw: string | undefined): T | undefined {
    if (raw === undefined || raw.length === 0) return undefined;
    try {
      const value = JSON.parse(raw) as Envelope & { content?: T };
      if (value.version !== 1 || typeof value.savedAt !== 'number' || value.content === undefined) {
        return undefined;
      }
      return value.content;
    } catch {
      return undefined;
    }
  }

  // MARK: Saving

  saveLists(hostId: string, read: () => CachedLists | undefined): void {
    this.put(this.listsFile(hostId), { hostId, generation: this.generation(hostId), cleared: this.cleared,
      kind: 'lists', key: '', read });
  }

  saveThread(hostId: string, sessionId: string, read: () => CachedThread | undefined): void {
    // All writes of one thread share the lists slot's sibling naming; the file itself is named at
    // write time, so pending keeps only a marker path under the thread's key.
    this.put(this.threadsFolder(hostId) + '/pending-' + fileName(sessionId), {
      hostId, generation: this.generation(hostId), cleared: this.cleared, kind: 'thread',
      key: sessionId, read });
  }

  private generation(hostId: string): number {
    return this.generations.get(hostId) ?? 0;
  }

  private put(key: string, save: PendingSave): void {
    this.pending.set(key, save);
    if (this.firstSaveAt === 0) this.firstSaveAt = Date.now();
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== undefined || this.pending.size === 0) return;
    const wait = Math.min(this.delay, Math.max(0, this.firstSaveAt + this.longestWait - Date.now()));
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      this.writePending();
      if (this.pending.size > 0) this.schedule();
    }, wait);
  }

  // Writes what is waiting now, as before the app is suspended.
  flush(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.writePending();
  }

  private writePending(): void {
    if (this.pending.size === 0) {
      this.firstSaveAt = 0;
      return;
    }
    const work = Array.from(this.pending.entries());
    this.pending.clear();
    this.firstSaveAt = 0;
    for (const [key, save] of work) {
      if (save.generation !== this.generation(save.hostId) || save.cleared !== this.cleared) continue;
      try {
        const cached = save.read();
        if (cached === undefined) continue;
        if (save.kind === 'lists') {
          this.writeJson(this.listsFile(save.hostId), cached.savedAt, cached);
        } else {
          const trimmed = this.trimmed(cached as CachedThread);
          if (trimmed === undefined) continue;
          const folder = this.threadsFolder(save.hostId);
          const key16 = fileName(save.key);
          // Drop the thread's previous copy first: the timestamped name would orphan it.
          for (const path of this.files.list(folder)) {
            if (path.endsWith('-' + key16 + '.json')) this.files.remove(path, false);
          }
          const target = this.threadFile(save.hostId, save.key, trimmed.savedAt);
          this.writeJson(target, trimmed.savedAt, trimmed);
          this.evictThreads(folder);
        }
      } catch {
        // A cache that cannot write is a miss later, never a failure of the app.
      }
    }
  }

  private writeJson(file: string, savedAt: number, content: CachedLists | CachedThread): void {
    this.files.write(file, JSON.stringify({ version: 1, savedAt, content }));
  }

  // The thread's latest entries within the limits, or undefined when none of them fits. Optimistic
  // bubbles are never persisted, streaming and render marks do not survive a restart.
  private trimmed(cached: CachedThread): CachedThread | undefined {
    const entries: ThreadEntry[] = [];
    let bytes = 0;
    const source = cached.thread.entries;
    for (let index = source.length - 1; index >= 0 && entries.length < this.limits.entriesPerThread; index--) {
      const entry = source[index];
      if (entry.id.startsWith('optimistic:')) continue;
      const cleaned: ThreadEntry = { ...entry };
      delete cleaned.renderId;
      delete cleaned.streaming;
      const size = utf8Length(JSON.stringify(cleaned));
      if (bytes + size > this.limits.bytesPerThread) break;
      bytes += size;
      entries.unshift(cleaned);
    }
    if (entries.length === 0 && source.length > 0) return undefined;
    const thread: SessionThread = { ...cached.thread, entries };
    delete thread.suggestion;
    return { savedAt: cached.savedAt, thread };
  }

  private evictThreads(folder: string): void {
    const files = this.files.list(folder);
    if (files.length <= this.limits.threadsPerHost) return;
    // Names start with their savedAt, so oldest-first is a plain sort.
    const sorted = files.sort((a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0);
    for (const file of sorted.slice(0, files.length - this.limits.threadsPerHost)) {
      this.files.remove(file, false);
    }
  }

  // Deletes all this device saved of the host, and what was still waiting to be written.
  remove(hostId: string): void {
    this.generations.set(hostId, this.generation(hostId) + 1);
    for (const [key, save] of this.pending) {
      if (save.hostId === hostId) this.pending.delete(key);
    }
    void this.pictures?.of(hostId).clearAll();
    try {
      this.files.remove(this.hostFolder(hostId), true);
    } catch {
      // Already gone.
    }
  }

  // Deletes everything saved, as when the user clears it from Storage settings.
  removeAll(): void {
    this.cleared += 1;
    this.pending.clear();
    this.firstSaveAt = 0;
    try {
      this.files.remove(this.folder, true);
    } catch {
      // Already gone.
    }
  }

  // The bytes the saved lists and threads take on disk.
  size(): number {
    return this.files.size(this.folder);
  }

  // Stops timers; the cache itself stays usable for reads.
  close(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
