// Disk cache of host session lists and recent threads, ported from Kettu for iOS DeviceCache.swift:
// the phone draws lists and an offline host's last conversations before any host answers, and the
// Storage settings screen measures and clears it. File access goes through CacheFileOps so the
// logic itself is plain TypeScript the Node tests drive with in-memory or real files.

import type {
  ArtifactSummary, BotAvatarDiskCache, BotChannelView, BotPinEntry, BotRequest, BotRoutingMode, BotView, NoProject, Project, ProjectFolderList,
  SessionSummary, SessionThread, TaskSummary, ThreadEntry,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { decodeReadAheadSnapshotBytes } from './LiveSessions';
import type { HostFileList } from './LiveSessions';
import type { PictureStore } from './PictureCache';
import { currentCryptoPrimitives, encodeHex, utf8Encode } from '../../../../../yuyu_kit/src/main/ets/index';

export interface UsageFile {
  valid(): boolean;
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  clear(): Promise<void>;
}

async function usageDigest(id: string): Promise<string> {
  return encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(id)));
}

export interface CacheFileOps {
  exists?(path: string): boolean;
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
  botPins?: Record<string, BotPinEntry>;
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

interface CachedProjectTree {
  savedAt: number;
  identity: string;
  list: HostFileList;
  reads: Array<[string, ProjectFolderList]>;
}

type CacheSnapshot = CachedLists | CachedThread | CachedProjectTree;

function fileNames(value: string[]): boolean {
  return Array.isArray(value) && value.every((item: string): boolean => typeof item === 'string');
}

function validTree(tree: CachedProjectTree, identity: string): boolean {
  const list = tree.list;
  return tree.identity === identity && !!list && fileNames(list.paths) &&
    (list.folders === undefined || fileNames(list.folders)) &&
    (list.ignored === undefined || fileNames(list.ignored)) &&
    (list.ignoredFolders === undefined || fileNames(list.ignoredFolders)) &&
    Array.isArray(tree.reads) && tree.reads.every((entry: [string, ProjectFolderList]): boolean =>
      Array.isArray(entry) && typeof entry[0] === 'string' && !!entry[1] &&
        fileNames(entry[1].files) && fileNames(entry[1].folders));
}

/** Raw UTF-8 JSON bytes of a streamed `sessions.snapshot` result for off-UI-thread decoding. */
export interface RawReadAheadSnapshot {
  readonly rawBytes: Uint8Array;
}

export type ReadAheadPayload = SessionThread | RawReadAheadSnapshot;

export function isRawReadAheadSnapshot(payload: ReadAheadPayload): payload is RawReadAheadSnapshot {
  return 'rawBytes' in payload;
}

/** What tells whether a session changed on its computer since a copy came here (host clocks only). */
export interface CachedThreadNote {
  sessionId: string;
  listedAt: number;
  updatedAt: number;
  waits: boolean;
}

export interface NoteEntry {
  key: string;
  note: CachedThreadNote;
}

/** Snapshot of a thread copy's state taken before reading ahead from its host. */
export interface ThreadReading {
  readonly hostId: string;
  readonly sessionId: string;
  readonly key: string;
  readonly generation: number;
  readonly cleared: number;
  readonly change: number;
  readonly deletion: number;
}

export interface DeviceCacheLimits {
  threadsPerHost: number;
  threadsAheadPerHost?: number;
  entriesPerThread: number;
  bytesPerThread: number;
}

export interface ResolvedDeviceCacheLimits {
  threadsPerHost: number;
  threadsAheadPerHost: number;
  entriesPerThread: number;
  bytesPerThread: number;
}

export interface NotesLoadResult {
  unreadable: boolean;
  notes: NoteEntry[];
}

export interface ReadAheadWriteInput {
  threadsFolder: string;
  notesFile: string;
  hostId: string;
  sessionId: string;
  key: string;
  savedAt: number;
  waitingOpenedAt: number;
  thread?: SessionThread;
  rawSnapshotBytes?: Uint8Array;
  listedAt: number;
  listedWaits: boolean;
  limits: ResolvedDeviceCacheLimits;
  expectedKeys: string[];
  knownNotes: NoteEntry[] | null;
}

export interface ReadAheadWriteResult {
  kept: boolean;
  writtenPath?: string;
  overwroteOpened?: boolean;
  notes?: NoteEntry[];
  bytesWritten: number;
}

export interface OpenedThreadWriteInput {
  threadsFolder: string;
  notesFile: string;
  hostId: string;
  key: string;
  targetPath: string;
  payload: string;
  savedAt: number;
  note: CachedThreadNote | null;
  limits: ResolvedDeviceCacheLimits;
  expectedKeys: string[];
  knownNotes: NoteEntry[] | null;
}

export interface OpenedThreadWriteResult {
  ok: boolean;
  writtenPath?: string;
  notes?: NoteEntry[];
  bytesWritten: number;
}

export interface BackgroundFileWriteInput {
  path: string;
  payload: string;
  treeFolder?: string;
  treeSuffix?: string;
  keepTrees?: number;
}

export interface BackgroundFileWriteResult {
  ok: boolean;
  writtenPath?: string;
  bytesWritten: number;
}

/** Offloads cache disk I/O and fsync work off the UI thread (TaskPool on HarmonyOS). */
export interface CacheBackgroundOps {
  loadNotes(hostFolder: string, threadsFolder: string, notesFile: string, hostId: string): Promise<NotesLoadResult>;
  writeReadAhead(input: ReadAheadWriteInput): Promise<ReadAheadWriteResult>;
  removeSessions(
    hostFolder: string,
    threadsFolder: string,
    notesFile: string,
    hostId: string,
    keys: string[],
    knownNotes: NoteEntry[] | null,
  ): Promise<NotesLoadResult>;
  writeOpenedThread?(input: OpenedThreadWriteInput): Promise<OpenedThreadWriteResult>;
  writeFile?(input: BackgroundFileWriteInput): Promise<BackgroundFileWriteResult>;
}

interface Envelope {
  version: number;
  savedAt: number;
}

interface PendingSave {
  hostId: string;
  generation: number;
  cleared: number;
  change: number;
  seq: number;
  queuedAt: number;
  kind: 'lists' | 'thread' | 'tree';
  // The thread file hashes this caller-given key, never thread.sessionId: threads in memory carry
  // their full host-prefixed id, while callers key the cache by the host's own raw one.
  key: string;
  read: () => CacheSnapshot | undefined;
  frozen?: boolean;
  snapshot?: CacheSnapshot;
}

interface ParsedThreadFile {
  path: string;
  key: string;
  openedAt: number;
}

interface AheadCandidate {
  file: ParsedThreadFile;
  expected: number;
  updatedAt: number;
}

const DEFAULT_LIMITS: ResolvedDeviceCacheLimits = {
  threadsPerHost: 10,
  threadsAheadPerHost: 30,
  entriesPerThread: 500,
  bytesPerThread: 512 * 1024,
};

function resolveLimits(limits?: DeviceCacheLimits): ResolvedDeviceCacheLimits {
  if (limits === undefined) return { ...DEFAULT_LIMITS };
  return {
    threadsPerHost: limits.threadsPerHost,
    threadsAheadPerHost: limits.threadsAheadPerHost ?? DEFAULT_LIMITS.threadsAheadPerHost,
    entriesPerThread: limits.entriesPerThread,
    bytesPerThread: limits.bytesPerThread,
  };
}

/** Largest avatar data URL read or written (4 MiB raw image base64-encoded plus header). */
const MAX_AVATAR_DATA_URL_CHARS = 6 * 1024 * 1024;

/** Written after an avatar data URL so a truncated write (or legacy file) is treated as absent. */
const AVATAR_END_MARKER = '\n';

// Ids come from the host, so they never name a file directly; a 32-bit FNV-1a digest is enough
// for the few dozen files a host keeps.
export function cacheFileKey(id: string): string {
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

export function rawSessionId(sessionId: string, hostId: string): string {
  const prefix = hostId + '/';
  return sessionId.startsWith(prefix) ? sessionId.substring(prefix.length) : sessionId;
}

/** Whether a listed session currently waits for user input (permission, question, or plan). */
export function sessionWaits(summary: SessionSummary): boolean {
  return summary.pendingRequestCount > 0 || summary.attention === 'permission' ||
    summary.status === 'awaiting_permission';
}

export function makeCachedThreadNote(
  hostId: string,
  cached: CachedThread,
  listed?: SessionSummary,
): CachedThreadNote | undefined {
  const id = rawSessionId(cached.thread.sessionId, hostId);
  if (id.length === 0) return undefined;
  const updatedAt = typeof cached.thread.updatedAt === 'number' && Number.isFinite(cached.thread.updatedAt)
    ? cached.thread.updatedAt
    : 0;
  const listedAt = listed !== undefined ? listed.updatedAt : updatedAt;
  const waits = listed !== undefined
    ? sessionWaits(listed)
    : cached.thread.status === 'awaiting_permission';
  return { sessionId: id, listedAt, updatedAt, waits };
}

function makeNoteFromListed(
  hostId: string,
  sessionId: string,
  cached: CachedThread,
  listedAt: number,
  listedWaits: boolean,
): CachedThreadNote {
  const id = rawSessionId(sessionId, hostId);
  const updatedAt = typeof cached.thread.updatedAt === 'number' && Number.isFinite(cached.thread.updatedAt)
    ? cached.thread.updatedAt
    : 0;
  return { sessionId: id, listedAt, updatedAt, waits: listedWaits };
}

/** Whether the saved copy still matches the session as its host lists it. */
export function isNoteCurrent(note: CachedThreadNote, summary: SessionSummary): boolean {
  const low = Math.min(note.listedAt, note.updatedAt);
  const high = Math.max(note.listedAt, note.updatedAt);
  return summary.updatedAt >= low && summary.updatedAt <= high && note.waits === sessionWaits(summary);
}

function parseThreadFilePath(path: string): ParsedThreadFile | undefined {
  const slash = path.lastIndexOf('/');
  const base = slash >= 0 ? path.substring(slash + 1) : path;
  if (!base.endsWith('.json')) return undefined;
  const stem = base.substring(0, base.length - 5);
  const dash = stem.indexOf('-');
  if (dash <= 0 || dash >= stem.length - 1) return undefined;
  const openedAt = Number(stem.substring(0, dash));
  if (!Number.isFinite(openedAt) || openedAt < 0) return undefined;
  const key = stem.substring(dash + 1);
  if (key.length === 0) return undefined;
  return { path, key, openedAt };
}

function decodeEnvelope<T>(raw: string | undefined): T | undefined {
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

function decodeNotesRecord(raw: string | undefined): Map<string, CachedThreadNote> | undefined {
  const content = decodeEnvelope<Record<string, CachedThreadNote>>(raw);
  if (content === undefined || typeof content !== 'object' || content === null || Array.isArray(content)) {
    return undefined;
  }
  const map = new Map<string, CachedThreadNote>();
  for (const key of Object.keys(content)) {
    const item = content[key];
    if (item !== undefined && item !== null &&
        typeof item.sessionId === 'string' &&
        typeof item.listedAt === 'number' &&
        typeof item.updatedAt === 'number' &&
        typeof item.waits === 'boolean') {
      map.set(key, {
        sessionId: item.sessionId,
        listedAt: item.listedAt,
        updatedAt: item.updatedAt,
        waits: item.waits,
      });
    }
  }
  return map;
}

function encodeNotesRecord(notes: Map<string, CachedThreadNote>, savedAt: number): string {
  const content: Record<string, CachedThreadNote> = {};
  for (const [key, note] of notes.entries()) {
    content[key] = note;
  }
  return JSON.stringify({ version: 1, savedAt, content });
}

function notesEqual(a: Map<string, CachedThreadNote>, b: Map<string, CachedThreadNote>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, na] of a.entries()) {
    const nb = b.get(key);
    if (nb === undefined) return false;
    if (na.sessionId !== nb.sessionId || na.listedAt !== nb.listedAt ||
        na.updatedAt !== nb.updatedAt || na.waits !== nb.waits) {
      return false;
    }
  }
  return true;
}

function entriesFromNotesMap(notes: Map<string, CachedThreadNote>): NoteEntry[] {
  const out: NoteEntry[] = [];
  for (const [key, note] of notes.entries()) {
    out.push({ key, note });
  }
  return out;
}

function notesMapFromEntries(entries: NoteEntry[]): Map<string, CachedThreadNote> {
  const out = new Map<string, CachedThreadNote>();
  for (let i = 0; i < entries.length; i++) {
    out.set(entries[i].key, entries[i].note);
  }
  return out;
}

// The thread's latest entries within the limits, or undefined when none of them fits. Optimistic
// bubbles are never persisted, streaming and render marks do not survive a restart.
export function trimCachedThread(
  cached: CachedThread,
  limits: ResolvedDeviceCacheLimits,
): CachedThread | undefined {
  const entries: ThreadEntry[] = [];
  let bytes = 0;
  const source = cached.thread.entries;
  for (let index = source.length - 1; index >= 0 && entries.length < limits.entriesPerThread; index--) {
    const entry = source[index];
    if (entry.id.startsWith('optimistic:')) continue;
    const cleaned: ThreadEntry = { ...entry };
    delete cleaned.renderId;
    delete cleaned.streaming;
    const size = utf8Length(JSON.stringify(cleaned));
    if (bytes + size > limits.bytesPerThread) break;
    bytes += size;
    entries.unshift(cleaned);
  }
  if (entries.length === 0 && source.length > 0) return undefined;
  const thread: SessionThread = { ...cached.thread, entries };
  delete thread.suggestion;
  return { savedAt: cached.savedAt, thread };
}

function evictThreadFiles(
  files: CacheFileOps,
  threadsFolder: string,
  limits: ResolvedDeviceCacheLimits,
  expectedKeys: ReadonlyArray<string>,
  notes: Map<string, CachedThreadNote> | undefined,
): string[] {
  const rawPaths = files.list(threadsFolder);
  const byKey = new Map<string, ParsedThreadFile>();
  const duplicates: string[] = [];
  for (let i = 0; i < rawPaths.length; i++) {
    const parsed = parseThreadFilePath(rawPaths[i]);
    if (parsed === undefined) continue;
    const prev = byKey.get(parsed.key);
    if (prev === undefined) {
      byKey.set(parsed.key, parsed);
    } else if (parsed.openedAt >= prev.openedAt) {
      duplicates.push(prev.path);
      byKey.set(parsed.key, parsed);
    } else {
      duplicates.push(parsed.path);
    }
  }
  for (let i = 0; i < duplicates.length; i++) {
    try { files.remove(duplicates[i], false); } catch { /* Best-effort cleanup. */ }
  }

  const unique = Array.from(byKey.values());
  if (unique.length <= Math.min(limits.threadsPerHost, limits.threadsAheadPerHost)) {
    return [];
  }
  const newestFirst = unique.sort((a: ParsedThreadFile, b: ParsedThreadFile): number => {
    if (a.openedAt !== b.openedAt) return b.openedAt - a.openedAt;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  let openedCount = 0;
  while (openedCount < newestFirst.length && newestFirst[openedCount].openedAt > 0) {
    openedCount++;
  }
  const keepOpened = Math.min(openedCount, limits.threadsPerHost);
  const expectedSet = new Set<string>(expectedKeys);
  const old: ParsedThreadFile[] = [];
  const ahead: AheadCandidate[] = [];
  for (let i = keepOpened; i < newestFirst.length; i++) {
    const item = newestFirst[i];
    const isExpected = expectedSet.has(item.key);
    if (isExpected || item.openedAt <= 0) {
      ahead.push({
        file: item,
        expected: isExpected ? 1 : 0,
        updatedAt: notes?.get(item.key)?.updatedAt ?? 0,
      });
    } else {
      old.push(item);
    }
  }
  if (notes !== undefined) {
    ahead.sort((a: AheadCandidate, b: AheadCandidate): number => {
      if (a.expected !== b.expected) return b.expected - a.expected;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
      return a.file.key < b.file.key ? -1 : a.file.key > b.file.key ? 1 : 0;
    });
    for (let i = limits.threadsAheadPerHost; i < ahead.length; i++) {
      old.push(ahead[i].file);
    }
  }
  const evictedKeys: string[] = [];
  for (let i = 0; i < old.length; i++) {
    try { files.remove(old[i].path, false); } catch { /* Keep going. */ }
    evictedKeys.push(old[i].key);
  }
  return evictedKeys;
}

/** Loads host thread notes, rebuilding missing entries from older-version thread files. */
export function loadNotesFromFiles(
  files: CacheFileOps,
  threadsFolder: string,
  notesFile: string,
  hostId: string,
): NotesLoadResult {
  const rawNotes = files.read(notesFile);
  if (rawNotes === undefined && files.exists !== undefined && files.exists(notesFile)) {
    return { unreadable: true, notes: [] };
  }
  const saved = decodeNotesRecord(rawNotes) ?? new Map<string, CachedThreadNote>();
  const notes = new Map<string, CachedThreadNote>();
  const paths = files.list(threadsFolder);
  for (let i = 0; i < paths.length; i++) {
    const parsed = parseThreadFilePath(paths[i]);
    if (parsed === undefined) continue;
    const existing = saved.get(parsed.key);
    if (existing !== undefined) {
      notes.set(parsed.key, existing);
      continue;
    }
    const rawThread = files.read(parsed.path);
    if (rawThread === undefined) {
      // Listed on disk but unreadable (e.g. while device is locked): unknown is not empty.
      return { unreadable: true, notes: [] };
    }
    const cached = decodeEnvelope<CachedThread>(rawThread);
    if (cached !== undefined) {
      const note = makeCachedThreadNote(hostId, cached);
      if (note !== undefined) notes.set(parsed.key, note);
    }
  }
  if (!notesEqual(notes, saved)) {
    try {
      files.write(notesFile, encodeNotesRecord(notes, Date.now()));
    } catch {
      // Notes can be rebuilt next time.
    }
  }
  return { unreadable: false, notes: entriesFromNotesMap(notes) };
}

/** Trims, writes, evicts, and updates notes for a single read-ahead thread (stateless for TaskPool). */
export function writeReadAheadToFiles(
  files: CacheFileOps,
  input: ReadAheadWriteInput,
): ReadAheadWriteResult {
  let resolvedThread: SessionThread | undefined = input.thread;
  if (input.rawSnapshotBytes !== undefined) {
    resolvedThread = decodeReadAheadSnapshotBytes(input.rawSnapshotBytes, input.sessionId);
  }
  if (resolvedThread === undefined) {
    return { kept: false, bytesWritten: 0 };
  }
  const trimmed = trimCachedThread({ savedAt: input.savedAt, thread: resolvedThread }, input.limits);
  if (trimmed === undefined) {
    return { kept: false, bytesWritten: 0 };
  }
  let existingOpenedAt = 0;
  const existingPaths: string[] = [];
  for (const path of files.list(input.threadsFolder)) {
    const parsed = parseThreadFilePath(path);
    if (parsed === undefined || parsed.key !== input.key) continue;
    existingPaths.push(parsed.path);
    if (parsed.openedAt > existingOpenedAt) existingOpenedAt = parsed.openedAt;
  }
  const overwroteOpened = existingOpenedAt > 0;
  const openedAt = input.waitingOpenedAt > 0
    ? Math.max(1, Math.trunc(input.waitingOpenedAt))
    : existingOpenedAt;
  const target = input.threadsFolder + '/' + openedAt + '-' + input.key + '.json';
  const payload = JSON.stringify({ version: 1, savedAt: trimmed.savedAt, content: trimmed });
  const bytesWritten = utf8Length(payload);
  try {
    files.write(target, payload);
  } catch {
    return { kept: false, bytesWritten: 0 };
  }
  for (let i = 0; i < existingPaths.length; i++) {
    if (existingPaths[i] !== target) {
      try { files.remove(existingPaths[i], false); } catch { /* Best-effort cleanup. */ }
    }
  }
  let notes: Map<string, CachedThreadNote> | undefined;
  if (input.knownNotes !== null) {
    notes = notesMapFromEntries(input.knownNotes);
  } else {
    const loaded = loadNotesFromFiles(files, input.threadsFolder, input.notesFile, input.hostId);
    notes = loaded.unreadable ? undefined : notesMapFromEntries(loaded.notes);
  }
  if (notes !== undefined) {
    const note = makeNoteFromListed(input.hostId, input.sessionId, trimmed, input.listedAt, input.listedWaits);
    notes.set(input.key, note);
    const evicted = evictThreadFiles(files, input.threadsFolder, input.limits, input.expectedKeys, notes);
    for (let i = 0; i < evicted.length; i++) notes.delete(evicted[i]);
    try {
      files.write(input.notesFile, encodeNotesRecord(notes, trimmed.savedAt));
    } catch {
      // Notes can be rebuilt next time.
    }
    return {
      kept: notes.has(input.key),
      writtenPath: target,
      overwroteOpened,
      notes: entriesFromNotesMap(notes),
      bytesWritten,
    };
  }
  // Notes file exists but could not be read: keep existing read-ahead files untouched.
  evictThreadFiles(files, input.threadsFolder, input.limits, input.expectedKeys, undefined);
  return {
    kept: false,
    writtenPath: target,
    overwroteOpened,
    notes: undefined,
    bytesWritten,
  };
}

/** Removes all timestamped files for the given hashed session keys and updates threads.json. */
export function removeSessionsFromFiles(
  files: CacheFileOps,
  threadsFolder: string,
  notesFile: string,
  hostId: string,
  keys: ReadonlyArray<string>,
  knownNotes: NoteEntry[] | null,
): NotesLoadResult {
  const keySet = new Set<string>(keys);
  for (const path of files.list(threadsFolder)) {
    const parsed = parseThreadFilePath(path);
    if (parsed !== undefined && keySet.has(parsed.key)) {
      try { files.remove(parsed.path, false); } catch { /* Best-effort cleanup. */ }
    }
  }
  let notes: Map<string, CachedThreadNote> | undefined;
  if (knownNotes !== null) {
    notes = notesMapFromEntries(knownNotes);
  } else {
    const loaded = loadNotesFromFiles(files, threadsFolder, notesFile, hostId);
    if (loaded.unreadable) return { unreadable: true, notes: [] };
    notes = notesMapFromEntries(loaded.notes);
  }
  let changed = false;
  for (let i = 0; i < keys.length; i++) {
    if (notes.delete(keys[i])) changed = true;
  }
  if (changed) {
    try {
      files.write(notesFile, encodeNotesRecord(notes, Date.now()));
    } catch {
      // Notes can be rebuilt next time.
    }
  }
  return { unreadable: false, notes: entriesFromNotesMap(notes) };
}

/** Writes a pre-serialized opened thread, prunes stale copies, evicts, and updates threads.json (stateless for TaskPool). */
export function writeOpenedThreadToFiles(
  files: CacheFileOps,
  input: OpenedThreadWriteInput,
): OpenedThreadWriteResult {
  const stalePaths: string[] = [];
  for (const path of files.list(input.threadsFolder)) {
    const parsed = parseThreadFilePath(path);
    if (parsed !== undefined && parsed.key === input.key && parsed.path !== input.targetPath) {
      stalePaths.push(parsed.path);
    }
  }
  const bytesWritten = utf8Length(input.payload);
  try {
    files.write(input.targetPath, input.payload);
  } catch {
    return { ok: false, bytesWritten: 0 };
  }
  for (let i = 0; i < stalePaths.length; i++) {
    try { files.remove(stalePaths[i], false); } catch { /* Keep going. */ }
  }
  let notes: Map<string, CachedThreadNote> | undefined;
  if (input.knownNotes !== null) {
    notes = notesMapFromEntries(input.knownNotes);
  } else {
    const loaded = loadNotesFromFiles(files, input.threadsFolder, input.notesFile, input.hostId);
    notes = loaded.unreadable ? undefined : notesMapFromEntries(loaded.notes);
  }
  if (notes !== undefined) {
    if (input.note !== null) notes.set(input.key, input.note);
    const evicted = evictThreadFiles(files, input.threadsFolder, input.limits, input.expectedKeys, notes);
    for (let i = 0; i < evicted.length; i++) notes.delete(evicted[i]);
    try {
      files.write(input.notesFile, encodeNotesRecord(notes, input.savedAt));
    } catch {
      // Notes can be rebuilt next time.
    }
    return {
      ok: true,
      writtenPath: input.targetPath,
      notes: entriesFromNotesMap(notes),
      bytesWritten,
    };
  }
  evictThreadFiles(files, input.threadsFolder, input.limits, input.expectedKeys, undefined);
  return {
    ok: true,
    writtenPath: input.targetPath,
    notes: undefined,
    bytesWritten,
  };
}

/** Writes a pre-serialized lists or project tree file off the UI thread (stateless for TaskPool). */
export function writeFileToFiles(
  files: CacheFileOps,
  input: BackgroundFileWriteInput,
): BackgroundFileWriteResult {
  const bytesWritten = utf8Length(input.payload);
  try {
    files.write(input.path, input.payload);
  } catch {
    return { ok: false, bytesWritten: 0 };
  }
  if (input.treeFolder !== undefined && input.treeSuffix !== undefined && input.keepTrees !== undefined) {
    let kept = 1;
    for (const file of files.list(input.treeFolder).sort().reverse()) {
      if (file === input.path) continue;
      if (!file.endsWith(input.treeSuffix) && kept < input.keepTrees) {
        kept++;
        continue;
      }
      try { files.remove(file, false); } catch { /* Best-effort cleanup. */ }
    }
  }
  return { ok: true, writtenPath: input.path, bytesWritten };
}

interface InFlightSave {
  save: PendingSave;
  snapshot: CacheSnapshot;
}

export class DeviceCache implements BotAvatarDiskCache {
  /** The pictures of the same computers, which take a folder of their own. */
  pictures: PictureStore | undefined;
  private readonly folder: string;
  private readonly files: CacheFileOps;
  private readonly background: CacheBackgroundOps | undefined;
  private readonly limits: ResolvedDeviceCacheLimits;
  private readonly delay: number;
  private readonly longestWait: number;
  private pending: Map<string, PendingSave> = new Map();
  private generations: Map<string, number> = new Map();
  private cleared: number = 0;
  private changes: Map<string, number> = new Map();
  private deletions: Map<string, number> = new Map();
  private notesCache: Map<string, Map<string, CachedThreadNote>> = new Map();
  private expected: Map<string, Set<string>> = new Map();
  private bytesWrittenCount: number = 0;
  private queue: Promise<void> = Promise.resolve();
  private queueDepth: number = 0;
  private inFlightBackground: number = 0;
  private busyThreadHosts: Map<string, number> = new Map();
  private busyFileHosts: Map<string, number> = new Map();
  private fileChanges: Map<string, number> = new Map();
  private inFlightSaves: Map<string, InFlightSave> = new Map();
  private pendingRemoveHostCounts: Map<string, number> = new Map();
  private pendingClearAllCount: number = 0;
  private saveSeq: number = 0;
  private queuedFlushUpToSeq: number = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private firstSaveAt: number = 0;
  private retired: boolean = false;

  constructor(
    folder: string,
    files: CacheFileOps,
    limits?: DeviceCacheLimits,
    delay: number = 2000,
    longestWait: number = 10000,
    background?: CacheBackgroundOps,
  ) {
    this.folder = folder;
    this.files = files;
    this.limits = resolveLimits(limits);
    this.delay = delay;
    this.longestWait = Math.max(delay, longestWait);
    this.background = background;
  }

  /** How many times everything was removed since this cache was made. */
  get clearings(): number {
    return this.cleared;
  }

  /** Total JSON bytes written since this cache was made. */
  get bytesWritten(): number {
    return this.bytesWrittenCount;
  }

  private hostFolder(hostId: string): string {
    return this.folder + '/' + cacheFileKey(hostId);
  }

  private usageOwner?: string;
  private usageKey?: Promise<string>;
  private usageResets: Map<string, number> = new Map();
  private blockedUsage: Set<string> = new Set();

  selectUsageOwner(owner: string): void {
    if (this.retired) return;
    if (owner === this.usageOwner && this.usageKey) return;
    const switching = this.usageOwner !== undefined && owner !== this.usageOwner;
    this.usageOwner = owner;
    const key = usageDigest(owner).catch((): string => '');
    this.usageKey = key;
    void this.enqueue(async (): Promise<void> => {
      const digest = await key;
      if (!digest && this.usageKey === key) this.usageKey = undefined;
      if (!digest && !switching) return;
      for (const host of this.files.list(this.folder)) {
        for (const dir of this.files.list(host)) {
          if (dir.startsWith(host + '/usage-') && (switching || dir !== host + '/usage-' + digest)) {
            this.files.remove(dir, true);
          }
        }
      }
    });
  }

  // Capture ownership and both removal counters before the network request.
  usageFile(hostId: string): UsageFile {
    const revision = this.projectTreeRevision(hostId);
    const owner = this.usageKey;
    const reset = this.usageResets.get(hostId);
    const sameHost = (): boolean => !this.retired && owner !== undefined && owner === this.usageKey &&
      revision === this.projectTreeRevision(hostId);
    const valid = (): boolean => sameHost() && reset === this.usageResets.get(hostId);
    const path = async (): Promise<string> => {
      const key = await owner;
      if (!key) throw new Error('No usage cache owner');
      return this.hostFolder(hostId) + '/usage-' + key + '/' + await usageDigest(hostId) + '.json';
    };
    return {
      valid,
      read: async (): Promise<string | undefined> => {
        try {
          const file = await path();
          return valid() && !this.blockedUsage.has(hostId) ? this.files.read(file) : undefined;
        } catch { return undefined; }
      },
      write: (text: string): Promise<void> => this.enqueue(async (): Promise<void> => {
        try {
          const file = await path();
          if (!valid()) return;
          if (this.pictures) await this.pictures.files.write(file, utf8Encode(text));
          else this.files.write(file, text);
          if (valid()) this.blockedUsage.delete(hostId);
        } catch { /* The network reading remains usable. */ }
      }),
      clear: async (): Promise<void> => {
        if (!sameHost()) return;
        // Retire every open page's reads before waiting for pending disk writes.
        this.usageResets.set(hostId, (this.usageResets.get(hostId) ?? 0) + 1);
        this.blockedUsage.add(hostId);
        await this.enqueue(async (): Promise<void> => {
          const file = await path();
          if (!sameHost()) return;
          try { this.files.remove(file, false); } catch { /* Fall back to invalidating the contents. */ }
          if (this.files.exists?.(file) ?? this.files.read(file) !== undefined) this.files.write(file, '');
        }).catch((): void => { /* Keep the old file blocked until a new reading is saved. */ });
      },
    };
  }

  private listsFile(hostId: string): string {
    return this.hostFolder(hostId) + '/lists.json';
  }

  private threadsFolder(hostId: string): string {
    return this.hostFolder(hostId) + '/threads';
  }

  private notesFile(hostId: string): string {
    return this.hostFolder(hostId) + '/threads.json';
  }

  private threadPendingKey(hostId: string, sessionId: string): string {
    return this.threadsFolder(hostId) + '/pending-' + cacheFileKey(sessionId);
  }

  private threadChangeKey(hostId: string, key: string): string {
    return hostId + '\n' + key;
  }

  private generation(hostId: string): number {
    return this.generations.get(hostId) ?? 0;
  }

  private changeOf(hostId: string, key: string): number {
    return this.changes.get(this.threadChangeKey(hostId, key)) ?? 0;
  }

  private bumpChange(hostId: string, key: string): number {
    const ck = this.threadChangeKey(hostId, key);
    const next = (this.changes.get(ck) ?? 0) + 1;
    this.changes.set(ck, next);
    return next;
  }

  private deletionOf(hostId: string, key: string): number {
    return this.deletions.get(this.threadChangeKey(hostId, key)) ?? 0;
  }

  private bumpDeletion(hostId: string, key: string): number {
    const ck = this.threadChangeKey(hostId, key);
    const next = (this.deletions.get(ck) ?? 0) + 1;
    this.deletions.set(ck, next);
    return next;
  }

  private fileChangeOf(pendingKey: string): number {
    return this.fileChanges.get(pendingKey) ?? 0;
  }

  private bumpFileChange(pendingKey: string): number {
    const next = (this.fileChanges.get(pendingKey) ?? 0) + 1;
    this.fileChanges.set(pendingKey, next);
    return next;
  }

  private addHostCount(counts: Map<string, number>, hostId: string, delta: number): void {
    const next = (counts.get(hostId) ?? 0) + delta;
    if (next <= 0) counts.delete(hostId);
    else counts.set(hostId, next);
  }

  private isReadingCurrent(reading: ThreadReading): boolean {
    return !this.retired && this.generation(reading.hostId) === reading.generation &&
      this.cleared === reading.cleared &&
      this.changeOf(reading.hostId, reading.key) === reading.change;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.queueDepth++;
    const done = this.queue.then(async (): Promise<T> => {
      try {
        return await work();
      } finally {
        this.queueDepth--;
      }
    });
    this.queue = done.then((): void => {}, (): void => {});
    return done;
  }

  private async runLoadNotes(hostId: string): Promise<NotesLoadResult> {
    if (this.background !== undefined) {
      return await this.background.loadNotes(
        this.hostFolder(hostId),
        this.threadsFolder(hostId),
        this.notesFile(hostId),
        hostId,
      );
    }
    return loadNotesFromFiles(this.files, this.threadsFolder(hostId), this.notesFile(hostId), hostId);
  }

  private async runWriteReadAhead(input: ReadAheadWriteInput): Promise<ReadAheadWriteResult> {
    if (this.background !== undefined) {
      return await this.background.writeReadAhead(input);
    }
    return writeReadAheadToFiles(this.files, input);
  }

  private async runRemoveSessions(
    hostId: string,
    keys: string[],
    knownNotes: NoteEntry[] | null,
  ): Promise<NotesLoadResult> {
    if (this.background !== undefined) {
      return await this.background.removeSessions(
        this.hostFolder(hostId),
        this.threadsFolder(hostId),
        this.notesFile(hostId),
        hostId,
        keys,
        knownNotes,
      );
    }
    return removeSessionsFromFiles(
      this.files,
      this.threadsFolder(hostId),
      this.notesFile(hostId),
      hostId,
      keys,
      knownNotes,
    );
  }

  private avatarFolder(hostId: string, botId: string): string {
    return this.hostFolder(hostId) + '/avatars/' + cacheFileKey(botId);
  }

  private avatarFile(hostId: string, botId: string, file: string): string {
    return this.avatarFolder(hostId, botId) + '/' + cacheFileKey(file);
  }

  // MARK: Reading

  projectTreeRevision(hostId: string): string {
    return this.cleared + ':' + this.generation(hostId);
  }

  projectTree(hostId: string, owner: string, project: string): CachedProjectTree | undefined {
    const identity = JSON.stringify([owner, hostId, project]);
    const key = cacheFileKey(identity);
    const folder = this.hostFolder(hostId) + '/trees';
    const pendingKey = folder + '/pending-' + key;
    const pending = this.pending.get(pendingKey);
    if (pending !== undefined) {
      const latest = this.readPending(pending);
      return latest && 'identity' in latest && latest.identity === identity ? latest : undefined;
    }
    const inFlight = this.inFlightSaves.get(pendingKey);
    if (inFlight !== undefined &&
        inFlight.save.generation === this.generation(hostId) &&
        inFlight.save.cleared === this.cleared &&
        'identity' in inFlight.snapshot && inFlight.snapshot.identity === identity) {
      return inFlight.snapshot;
    }
    try {
      const file = this.files.list(folder).filter((path: string): boolean => path.endsWith('-' + key + '.json')).sort().pop();
      if (file === undefined) return undefined;
      const saved = decodeEnvelope<CachedProjectTree>(this.files.read(file));
      return saved && validTree(saved, identity) ? saved : undefined;
    } catch {
      return undefined;
    }
  }

  // MARK: Bots' pictures

  // A Bot's avatar data URL as this device last saved it from the host.
  avatar(hostId: string, botId: string, file: string): string | undefined {
    if (file.length === 0) return undefined;
    try {
      const raw = this.files.read(this.avatarFile(hostId, botId, file));
      if (raw === undefined || raw.length <= AVATAR_END_MARKER.length ||
        raw.length > MAX_AVATAR_DATA_URL_CHARS + AVATAR_END_MARKER.length ||
        !raw.endsWith(AVATAR_END_MARKER)) {
        return undefined;
      }
      return raw.slice(0, -AVATAR_END_MARKER.length);
    } catch {
      return undefined;
    }
  }

  // Keeps a Bot's avatar data URL beside its computer's saved lists for the next launch.
  saveAvatar(hostId: string, botId: string, file: string, dataUrl: string): void {
    if (file.length === 0 || dataUrl.length === 0) return;
    const clean = (dataUrl.includes('\n') || dataUrl.includes('\r'))
      ? dataUrl.replace(/[\r\n]+/g, '')
      : dataUrl;
    if (clean.length === 0 || clean.length > MAX_AVATAR_DATA_URL_CHARS) return;
    try {
      this.files.write(this.avatarFile(hostId, botId, file), clean + AVATAR_END_MARKER);
    } catch {
      // A cache that cannot write is a miss later, never a failure of the app.
    }
  }

  // Deletes a Bot's avatar files except `except`, the ones its avatar still uses.
  removeAvatars(hostId: string, botId: string, except: string[] = []): void {
    const folder = this.avatarFolder(hostId, botId);
    try {
      if (except.length === 0) {
        this.files.remove(folder, true);
        return;
      }
      const kept = new Set<string>();
      for (let i = 0; i < except.length; i++) {
        if (except[i].length > 0) kept.add(cacheFileKey(except[i]));
      }
      const paths = this.files.list(folder);
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        const slash = path.lastIndexOf('/');
        const base = slash >= 0 ? path.substring(slash + 1) : path;
        if (!kept.has(base)) this.files.remove(path, true);
      }
    } catch {
      // Already gone or unreadable.
    }
  }

  lists(hostId: string): CachedLists | undefined {
    const key = this.listsFile(hostId);
    const pending = this.pending.get(key);
    if (pending !== undefined) {
      const cached = this.readPending(pending);
      if (cached !== undefined && 'sessions' in cached) return cached;
    }
    const inFlight = this.inFlightSaves.get(key);
    if (inFlight !== undefined &&
        inFlight.save.generation === this.generation(hostId) &&
        inFlight.save.cleared === this.cleared &&
        'sessions' in inFlight.snapshot) {
      return inFlight.snapshot;
    }
    return decodeEnvelope<CachedLists>(this.files.read(key));
  }

  thread(hostId: string, sessionId: string): CachedThread | undefined {
    const pendingKey = this.threadPendingKey(hostId, sessionId);
    const key = cacheFileKey(sessionId);
    const pending = this.pending.get(pendingKey);
    if (pending !== undefined && pending.kind === 'thread' &&
        pending.generation === this.generation(hostId) &&
        pending.cleared === this.cleared &&
        pending.change === this.changeOf(hostId, key)) {
      const cached = this.readPending(pending);
      if (cached !== undefined && 'thread' in cached) {
        const trimmed = trimCachedThread(cached, this.limits);
        if (trimmed !== undefined) return trimmed;
      }
    }
    const inFlight = this.inFlightSaves.get(pendingKey);
    if (inFlight !== undefined &&
        inFlight.save.kind === 'thread' &&
        inFlight.save.generation === this.generation(hostId) &&
        inFlight.save.cleared === this.cleared &&
        inFlight.save.change === this.changeOf(hostId, key) &&
        'thread' in inFlight.snapshot) {
      return inFlight.snapshot;
    }
    const folder = this.threadsFolder(hostId);
    let best: ParsedThreadFile | undefined;
    for (const path of this.files.list(folder)) {
      const parsed = parseThreadFilePath(path);
      if (parsed === undefined || parsed.key !== key) continue;
      if (best === undefined || parsed.openedAt >= best.openedAt) best = parsed;
    }
    if (best === undefined) return undefined;
    return decodeEnvelope<CachedThread>(this.files.read(best.path));
  }

  /** Known notes of each saved thread of `hostId`, keyed by raw sessionId; undefined when unreadable. */
  notes(hostId: string): Promise<Map<string, CachedThreadNote> | undefined> {
    if (this.retired) return Promise.resolve(undefined);
    this.addHostCount(this.busyThreadHosts, hostId, 1);
    return this.enqueue(async (): Promise<Map<string, CachedThreadNote> | undefined> => {
      try {
        const cached = this.notesCache.get(hostId);
        if (cached !== undefined) {
          return this.notesBySessionId(cached);
        }
        const gen = this.generation(hostId);
        const cleared = this.cleared;
        this.inFlightBackground++;
        let loaded: NotesLoadResult;
        try {
          loaded = await this.runLoadNotes(hostId);
        } catch {
          return undefined;
        } finally {
          this.inFlightBackground--;
        }
        if (loaded.unreadable) return undefined;
        if (this.generation(hostId) !== gen || this.cleared !== cleared) {
          return new Map<string, CachedThreadNote>();
        }
        const map = notesMapFromEntries(loaded.notes);
        this.notesCache.set(hostId, map);
        return this.notesBySessionId(map);
      } finally {
        this.addHostCount(this.busyThreadHosts, hostId, -1);
      }
    });
  }

  private notesBySessionId(byKey: Map<string, CachedThreadNote>): Map<string, CachedThreadNote> {
    const out = new Map<string, CachedThreadNote>();
    for (const note of byKey.values()) {
      out.set(note.sessionId, { ...note });
    }
    return out;
  }

  // MARK: Saving

  // Only directory listings go to disk. Never retain file contents, queries or result snippets.
  saveProjectTree(hostId: string, owner: string, project: string, list: HostFileList,
    reads: Map<string, ProjectFolderList>): void {
    const identity = JSON.stringify([owner, hostId, project]);
    const key = cacheFileKey(identity);
    const snapshot: CachedProjectTree = { savedAt: Date.now(), identity, list, reads: Array.from(reads.entries()) };
    const pendingKey = this.hostFolder(hostId) + '/trees/pending-' + key;
    const change = this.bumpFileChange(pendingKey);
    this.put(pendingKey, {
      hostId, generation: this.generation(hostId), cleared: this.cleared, change,
      seq: ++this.saveSeq, queuedAt: snapshot.savedAt, kind: 'tree', key,
      read: (): CachedProjectTree => snapshot,
    });
  }

  private writeTree(hostId: string, key: string, tree: CachedProjectTree): void {
    const folder = this.hostFolder(hostId) + '/trees';
    const suffix = '-' + key + '.json';
    const target = folder + '/' + tree.savedAt + suffix;
    this.writeJson(target, tree.savedAt, tree);
    // Retain the latest listing for up to eight projects per computer.
    let kept = 1;
    for (const file of this.files.list(folder).sort().reverse()) {
      if (file === target) continue;
      if (!file.endsWith(suffix) && kept < 8) {
        kept++;
        continue;
      }
      try { this.files.remove(file, false); } catch { /* Best-effort cleanup. */ }
    }
  }

  saveLists(hostId: string, read: () => CachedLists | undefined): void {
    const pendingKey = this.listsFile(hostId);
    const change = this.bumpFileChange(pendingKey);
    this.put(pendingKey, {
      hostId,
      generation: this.generation(hostId),
      cleared: this.cleared,
      change,
      seq: ++this.saveSeq,
      queuedAt: Date.now(),
      kind: 'lists',
      key: '',
      read,
    });
  }

  saveThread(hostId: string, sessionId: string, read: () => CachedThread | undefined): void {
    const key = cacheFileKey(sessionId);
    const change = this.bumpChange(hostId, key);
    this.put(this.threadPendingKey(hostId, sessionId), {
      hostId,
      generation: this.generation(hostId),
      cleared: this.cleared,
      change,
      seq: ++this.saveSeq,
      queuedAt: Date.now(),
      kind: 'thread',
      key: sessionId,
      read,
    });
  }

  /** Captures the copy's current state before a read-ahead request starts. */
  reading(hostId: string, sessionId: string): ThreadReading {
    const key = cacheFileKey(sessionId);
    return {
      hostId,
      sessionId,
      key,
      generation: this.generation(hostId),
      cleared: this.cleared,
      change: this.changeOf(hostId, key),
      deletion: this.deletionOf(hostId, key),
    };
  }

  /** Saves a read-ahead thread (or raw streamed snapshot bytes) off the UI thread; returns whether it was kept. */
  saveReadAhead(
    hostId: string,
    sessionId: string,
    payload: ReadAheadPayload,
    reading: ThreadReading,
    listed: SessionSummary,
    savedAt: number = Date.now(),
  ): Promise<boolean> {
    if (!this.isReadingCurrent(reading)) {
      return Promise.resolve(false);
    }
    this.addHostCount(this.busyThreadHosts, hostId, 1);
    return this.enqueue(async (): Promise<boolean> => {
      try {
        if (!this.isReadingCurrent(reading)) return false;
        const pendingKey = this.threadPendingKey(hostId, sessionId);
        const pending = this.pending.get(pendingKey);
        let waitingOpenedAt = 0;
        if (pending !== undefined && pending.kind === 'thread' && pending.change === reading.change) {
          const pendingCached = this.readPending(pending);
          waitingOpenedAt = pendingCached !== undefined && 'savedAt' in pendingCached && pendingCached.savedAt > 0
            ? pendingCached.savedAt
            : Math.max(1, pending.queuedAt);
        }
        const existingNotes = this.notesCache.get(hostId);
        const input: ReadAheadWriteInput = isRawReadAheadSnapshot(payload)
          ? {
            threadsFolder: this.threadsFolder(hostId),
            notesFile: this.notesFile(hostId),
            hostId,
            sessionId,
            key: reading.key,
            savedAt,
            waitingOpenedAt,
            rawSnapshotBytes: payload.rawBytes,
            listedAt: listed.updatedAt,
            listedWaits: sessionWaits(listed),
            limits: this.limits,
            expectedKeys: Array.from(this.expected.get(hostId) ?? []),
            knownNotes: existingNotes !== undefined ? entriesFromNotesMap(existingNotes) : null,
          }
          : {
            threadsFolder: this.threadsFolder(hostId),
            notesFile: this.notesFile(hostId),
            hostId,
            sessionId,
            key: reading.key,
            savedAt,
            waitingOpenedAt,
            thread: payload,
            listedAt: listed.updatedAt,
            listedWaits: sessionWaits(listed),
            limits: this.limits,
            expectedKeys: Array.from(this.expected.get(hostId) ?? []),
            knownNotes: existingNotes !== undefined ? entriesFromNotesMap(existingNotes) : null,
          };
        this.inFlightBackground++;
        let result: ReadAheadWriteResult;
        try {
          result = await this.runWriteReadAhead(input);
        } catch {
          if (this.generation(hostId) === reading.generation && this.cleared === reading.cleared) {
            this.notesCache.delete(hostId);
          }
          return false;
        } finally {
          this.inFlightBackground--;
        }
        this.bytesWrittenCount += result.bytesWritten;
        if (!this.isReadingCurrent(reading)) {
          // Host was removed, cache was cleared, or session was saved/deleted mid-write.
          if (result.writtenPath === undefined && result.notes === undefined) {
            return false;
          }
          const hostAlive = this.generation(hostId) === reading.generation && this.cleared === reading.cleared;
          const deletedMeanwhile = this.deletionOf(hostId, reading.key) !== reading.deletion;
          const keepOpenedFile = hostAlive && !deletedMeanwhile && result.overwroteOpened === true;
          if (!keepOpenedFile && result.writtenPath !== undefined) {
            try { this.files.remove(result.writtenPath, false); } catch { /* Best-effort cleanup. */ }
          }
          if (hostAlive) {
            if (result.notes !== undefined) {
              const nextNotes = notesMapFromEntries(result.notes);
              if (!keepOpenedFile) {
                nextNotes.delete(reading.key);
              }
              this.notesCache.set(hostId, nextNotes);
              if (!keepOpenedFile) {
                try {
                  this.files.write(this.notesFile(hostId), encodeNotesRecord(nextNotes, Date.now()));
                } catch { /* Notes can be rebuilt next time. */ }
              }
            } else {
              this.notesCache.delete(hostId);
              if (!keepOpenedFile) {
                try { this.files.remove(this.notesFile(hostId), false); } catch { /* Best-effort cleanup. */ }
              }
            }
          }
          return false;
        }
        const latestPending = this.pending.get(pendingKey);
        if (latestPending !== undefined && latestPending.change === reading.change) {
          this.pending.delete(pendingKey);
        }
        if (result.notes !== undefined) {
          this.notesCache.set(hostId, notesMapFromEntries(result.notes));
        }
        return result.kept;
      } finally {
        this.addHostCount(this.busyThreadHosts, hostId, -1);
      }
    });
  }

  /** Records the sessions worth keeping ready for `hostId`, whose read-ahead files go last. */
  expect(hostId: string, sessionIds: ReadonlyArray<string>): void {
    const keys = new Set<string>();
    for (let i = 0; i < sessionIds.length; i++) {
      keys.add(cacheFileKey(sessionIds[i]));
    }
    this.expected.set(hostId, keys);
  }

  private put(key: string, save: PendingSave): void {
    if (this.retired) return;
    this.pending.set(key, save);
    if (this.firstSaveAt === 0) this.firstSaveAt = Date.now();
    this.schedule();
  }

  private hasUnqueuedPending(): boolean {
    for (const save of this.pending.values()) {
      if (save.seq > this.queuedFlushUpToSeq) return true;
    }
    return false;
  }

  private schedule(): void {
    if (this.retired || this.timer !== undefined || !this.hasUnqueuedPending()) return;
    if (this.firstSaveAt === 0) this.firstSaveAt = Date.now();
    const wait = Math.min(this.delay, Math.max(0, this.firstSaveAt + this.longestWait - Date.now()));
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      this.writePending(true);
      if (this.hasUnqueuedPending()) this.schedule();
    }, wait);
  }

  // Writes what is waiting now, as before the app is suspended.
  flush(): void {
    if (this.retired) return;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.writePending(false);
  }

  /** Flushes pending saves and waits until every queued disk operation has settled. */
  flushAsync(): Promise<void> {
    this.flush();
    return this.queue;
  }

  /** A previous company session can still hold this cache after the next one has opened. */
  retire(): Promise<void> {
    this.flush();
    this.retired = true;
    this.pictures?.retire();
    return this.queue;
  }

  private freezePending(save: PendingSave): void {
    if (save.frozen) return;
    try {
      save.snapshot = save.read();
    } catch {
      save.snapshot = undefined;
    }
    save.frozen = true;
  }

  private readPending(save: PendingSave): CacheSnapshot | undefined {
    if (save.frozen) return save.snapshot;
    return save.read();
  }

  private canOffloadSave(save: PendingSave): boolean {
    if (this.background === undefined) return false;
    return save.kind === 'thread'
      ? this.background.writeOpenedThread !== undefined
      : this.background.writeFile !== undefined;
  }

  private canWriteImmediately(save: PendingSave): boolean {
    if (this.pendingClearAllCount > 0) return false;
    if ((this.pendingRemoveHostCounts.get(save.hostId) ?? 0) > 0) return false;
    if (save.kind === 'thread') {
      return (this.busyThreadHosts.get(save.hostId) ?? 0) === 0;
    }
    return (this.busyFileHosts.get(save.hostId) ?? 0) === 0;
  }

  private writePending(preferBackground: boolean = false): void {
    if (this.pending.size === 0) {
      this.firstSaveAt = 0;
      return;
    }
    const immediate: Array<[string, PendingSave]> = [];
    const offloaded: Array<[string, PendingSave]> = [];
    let deferredMaxSeq = 0;
    const deferredThreadHosts = new Set<string>();
    const deferredFileHosts = new Set<string>();
    for (const [pendingKey, save] of Array.from(this.pending.entries())) {
      const threadKey = save.kind === 'thread' ? cacheFileKey(save.key) : '';
      if (save.generation !== this.generation(save.hostId) || save.cleared !== this.cleared ||
          (save.kind === 'thread' && save.change !== this.changeOf(save.hostId, threadKey)) ||
          (save.kind !== 'thread' && save.change !== this.fileChangeOf(pendingKey))) {
        this.pending.delete(pendingKey);
        continue;
      }
      if (preferBackground && save.seq <= this.queuedFlushUpToSeq) {
        continue;
      }
      if (preferBackground && this.canOffloadSave(save)) {
        offloaded.push([pendingKey, save]);
        this.pending.delete(pendingKey);
      } else if (this.canWriteImmediately(save)) {
        immediate.push([pendingKey, save]);
        this.pending.delete(pendingKey);
      } else {
        this.freezePending(save);
        if (save.seq > deferredMaxSeq) deferredMaxSeq = save.seq;
        if (save.kind === 'thread') deferredThreadHosts.add(save.hostId);
        else deferredFileHosts.add(save.hostId);
      }
    }
    if (deferredMaxSeq > this.queuedFlushUpToSeq) {
      this.queuedFlushUpToSeq = deferredMaxSeq;
      const upToSeq = deferredMaxSeq;
      const threadHosts = Array.from(deferredThreadHosts);
      const fileHosts = Array.from(deferredFileHosts);
      for (let i = 0; i < threadHosts.length; i++) this.addHostCount(this.busyThreadHosts, threadHosts[i], 1);
      for (let i = 0; i < fileHosts.length; i++) this.addHostCount(this.busyFileHosts, fileHosts[i], 1);
      void this.enqueue(async (): Promise<void> => {
        try {
          this.writePendingNow(upToSeq);
        } finally {
          for (let i = 0; i < threadHosts.length; i++) this.addHostCount(this.busyThreadHosts, threadHosts[i], -1);
          for (let i = 0; i < fileHosts.length; i++) this.addHostCount(this.busyFileHosts, fileHosts[i], -1);
          if (this.queuedFlushUpToSeq === upToSeq) this.queuedFlushUpToSeq = 0;
          if (!this.retired && this.hasUnqueuedPending()) this.schedule();
        }
      });
    }
    if (offloaded.length > 0) {
      this.writeWorkBackground(offloaded);
    }
    if (!this.hasUnqueuedPending()) {
      this.firstSaveAt = 0;
    }
    if (immediate.length > 0) {
      this.writeWork(immediate);
    }
  }

  private writeWorkBackground(work: Array<[string, PendingSave]>): void {
    work.sort((a, b): number => a[1].queuedAt - b[1].queuedAt || a[1].seq - b[1].seq);
    for (let idx = 0; idx < work.length; idx++) {
      const pendingKey = work[idx][0];
      const save = work[idx][1];
      const hostId = save.hostId;
      const threadKey = save.kind === 'thread' ? cacheFileKey(save.key) : '';
      if (save.generation !== this.generation(hostId) || save.cleared !== this.cleared) continue;
      if (save.kind === 'thread' && save.change !== this.changeOf(hostId, threadKey)) continue;
      if (save.kind !== 'thread' && save.change !== this.fileChangeOf(pendingKey)) continue;
      let cached: CacheSnapshot | undefined;
      try {
        cached = this.readPending(save);
      } catch {
        const stillSame = save.generation === this.generation(hostId) &&
          save.cleared === this.cleared &&
          (save.kind === 'thread'
            ? save.change === this.changeOf(hostId, threadKey)
            : save.change === this.fileChangeOf(pendingKey));
        if (!this.retired && stillSame && !this.pending.has(pendingKey)) {
          this.pending.set(pendingKey, save);
        }
        continue;
      }
      if (cached === undefined) continue;
      save.snapshot = cached;
      save.frozen = true;

      if (save.kind === 'thread') {
        const bgWriteThread = this.background?.writeOpenedThread;
        if (bgWriteThread === undefined) continue;
        const trimmed = trimCachedThread(cached as CachedThread, this.limits);
        if (trimmed === undefined) continue;
        const folder = this.threadsFolder(hostId);
        const openedAt = Math.max(1, Math.trunc(trimmed.savedAt));
        const targetPath = folder + '/' + openedAt + '-' + threadKey + '.json';
        // JSON.stringify remains on the caller thread; only disk I/O and fsync go off-thread.
        const payload = JSON.stringify({ version: 1, savedAt: trimmed.savedAt, content: trimmed });
        const note = makeCachedThreadNote(hostId, trimmed) ?? null;
        const deletionAtStart = this.deletionOf(hostId, threadKey);
        this.inFlightSaves.set(pendingKey, { save, snapshot: trimmed });
        this.addHostCount(this.busyThreadHosts, hostId, 1);
        void this.enqueue(async (): Promise<void> => {
          try {
            if (save.generation !== this.generation(hostId) ||
                save.cleared !== this.cleared ||
                save.change !== this.changeOf(hostId, threadKey)) {
              return;
            }
            const known = this.notesCache.get(hostId);
            const input: OpenedThreadWriteInput = {
              threadsFolder: folder,
              notesFile: this.notesFile(hostId),
              hostId,
              key: threadKey,
              targetPath,
              payload,
              savedAt: trimmed.savedAt,
              note,
              limits: this.limits,
              expectedKeys: Array.from(this.expected.get(hostId) ?? []),
              knownNotes: known !== undefined ? entriesFromNotesMap(known) : null,
            };
            this.inFlightBackground++;
            let result: OpenedThreadWriteResult;
            try {
              result = await bgWriteThread(input);
            } catch {
              result = { ok: false, bytesWritten: 0 };
            } finally {
              this.inFlightBackground--;
            }
            if (result.ok) {
              this.bytesWrittenCount += result.bytesWritten;
            }
            const hostAlive = this.generation(hostId) === save.generation && this.cleared === save.cleared;
            const deletedMeanwhile = this.deletionOf(hostId, threadKey) !== deletionAtStart;
            const supersededMeanwhile = this.changeOf(hostId, threadKey) !== save.change;
            if (!hostAlive) {
              if (result.writtenPath !== undefined) {
                try { this.files.remove(result.writtenPath, false); } catch { /* Best-effort cleanup. */ }
              }
              return;
            }
            if (deletedMeanwhile) {
              if (result.writtenPath !== undefined) {
                try { this.files.remove(result.writtenPath, false); } catch { /* Best-effort cleanup. */ }
              }
              if (result.notes !== undefined) {
                const cleanedNotes = notesMapFromEntries(result.notes);
                cleanedNotes.delete(threadKey);
                this.notesCache.set(hostId, cleanedNotes);
                try {
                  this.files.write(this.notesFile(hostId), encodeNotesRecord(cleanedNotes, Date.now()));
                } catch { /* Notes can be rebuilt next time. */ }
              } else {
                this.notesCache.delete(hostId);
              }
              return;
            }
            if (result.ok) {
              if (result.notes !== undefined) {
                this.notesCache.set(hostId, notesMapFromEntries(result.notes));
              }
            } else if (!this.retired && !supersededMeanwhile && !this.pending.has(pendingKey)) {
              this.pending.set(pendingKey, save);
              this.schedule();
            }
          } finally {
            if (this.inFlightSaves.get(pendingKey)?.save === save) {
              this.inFlightSaves.delete(pendingKey);
            }
            this.addHostCount(this.busyThreadHosts, hostId, -1);
          }
        });
      } else {
        const bgWriteFile = this.background?.writeFile;
        if (bgWriteFile === undefined) continue;
        let targetPath: string;
        let treeFolder: string | undefined;
        let treeSuffix: string | undefined;
        let keepTrees: number | undefined;
        if (save.kind === 'lists') {
          targetPath = this.listsFile(hostId);
        } else {
          treeFolder = this.hostFolder(hostId) + '/trees';
          treeSuffix = '-' + save.key + '.json';
          targetPath = treeFolder + '/' + cached.savedAt + treeSuffix;
          keepTrees = 8;
        }
        const payload = JSON.stringify({ version: 1, savedAt: cached.savedAt, content: cached });
        this.inFlightSaves.set(pendingKey, { save, snapshot: cached });
        this.addHostCount(this.busyFileHosts, hostId, 1);
        void this.enqueue(async (): Promise<void> => {
          try {
            if (save.generation !== this.generation(hostId) ||
                save.cleared !== this.cleared ||
                save.change !== this.fileChangeOf(pendingKey)) {
              return;
            }
            const input: BackgroundFileWriteInput = {
              path: targetPath,
              payload,
              treeFolder,
              treeSuffix,
              keepTrees,
            };
            this.inFlightBackground++;
            let result: BackgroundFileWriteResult;
            try {
              result = await bgWriteFile(input);
            } catch {
              result = { ok: false, bytesWritten: 0 };
            } finally {
              this.inFlightBackground--;
            }
            if (result.ok) {
              this.bytesWrittenCount += result.bytesWritten;
            }
            const hostAlive = this.generation(hostId) === save.generation && this.cleared === save.cleared;
            const supersededMeanwhile = this.fileChangeOf(pendingKey) !== save.change;
            if (!hostAlive) {
              if (result.writtenPath !== undefined) {
                try { this.files.remove(result.writtenPath, false); } catch { /* Best-effort cleanup. */ }
              }
              return;
            }
            if (!this.retired && !result.ok && !supersededMeanwhile && !this.pending.has(pendingKey)) {
              this.pending.set(pendingKey, save);
              this.schedule();
            }
          } finally {
            if (this.inFlightSaves.get(pendingKey)?.save === save) {
              this.inFlightSaves.delete(pendingKey);
            }
            this.addHostCount(this.busyFileHosts, hostId, -1);
          }
        });
      }
    }
  }

  private writePendingNow(upToSeq: number): void {
    const work: Array<[string, PendingSave]> = [];
    for (const [pendingKey, save] of Array.from(this.pending.entries())) {
      if (save.seq <= upToSeq) {
        work.push([pendingKey, save]);
        this.pending.delete(pendingKey);
      }
    }
    if (this.pending.size === 0 || !this.hasUnqueuedPending()) {
      this.firstSaveAt = 0;
    }
    if (work.length === 0) return;
    this.writeWork(work);
  }

  private writeWork(work: Array<[string, PendingSave]>): void {
    work.sort((a, b): number => a[1].queuedAt - b[1].queuedAt || a[1].seq - b[1].seq);
    for (const [pendingKey, save] of work) {
      const threadKey = save.kind === 'thread' ? cacheFileKey(save.key) : '';
      if (save.generation !== this.generation(save.hostId) || save.cleared !== this.cleared) continue;
      if (save.kind === 'thread' && save.change !== this.changeOf(save.hostId, threadKey)) continue;
      if (save.kind !== 'thread' && save.change !== this.fileChangeOf(pendingKey)) continue;
      try {
        const cached = this.readPending(save);
        if (cached === undefined) continue;
        if (save.kind === 'lists') {
          this.writeJson(this.listsFile(save.hostId), cached.savedAt, cached);
        } else if (save.kind === 'tree') {
          this.writeTree(save.hostId, save.key, cached as CachedProjectTree);
        } else {
          const trimmed = trimCachedThread(cached as CachedThread, this.limits);
          if (trimmed === undefined) continue;
          const folder = this.threadsFolder(save.hostId);
          const openedAt = Math.max(1, Math.trunc(trimmed.savedAt));
          const target = folder + '/' + openedAt + '-' + threadKey + '.json';
          const stalePaths: string[] = [];
          for (const path of this.files.list(folder)) {
            const parsed = parseThreadFilePath(path);
            if (parsed !== undefined && parsed.key === threadKey && parsed.path !== target) {
              stalePaths.push(parsed.path);
            }
          }
          this.writeJson(target, trimmed.savedAt, trimmed);
          for (let i = 0; i < stalePaths.length; i++) {
            try { this.files.remove(stalePaths[i], false); } catch { /* Keep going. */ }
          }
          const notes = this.loadNotesSyncForWrite(save.hostId);
          if (notes !== undefined) {
            const note = makeCachedThreadNote(save.hostId, trimmed);
            if (note !== undefined) notes.set(threadKey, note);
            const evicted = evictThreadFiles(
              this.files,
              folder,
              this.limits,
              Array.from(this.expected.get(save.hostId) ?? []),
              notes,
            );
            for (let i = 0; i < evicted.length; i++) notes.delete(evicted[i]);
            this.notesCache.set(save.hostId, notes);
            try {
              this.files.write(this.notesFile(save.hostId), encodeNotesRecord(notes, trimmed.savedAt));
            } catch {
              // Notes can be rebuilt next time.
            }
          } else {
            evictThreadFiles(
              this.files,
              folder,
              this.limits,
              Array.from(this.expected.get(save.hostId) ?? []),
              undefined,
            );
          }
        }
      } catch {
        // Keep failed save for the next write unless superseded or removed meanwhile.
        const stillSame = !this.retired &&
          save.generation === this.generation(save.hostId) &&
          save.cleared === this.cleared &&
          (save.kind === 'thread'
            ? save.change === this.changeOf(save.hostId, threadKey)
            : save.change === this.fileChangeOf(pendingKey));
        if (stillSame && !this.pending.has(pendingKey)) {
          this.pending.set(pendingKey, save);
        }
      }
    }
  }

  private loadNotesSyncForWrite(hostId: string): Map<string, CachedThreadNote> | undefined {
    const existing = this.notesCache.get(hostId);
    if (existing !== undefined) return existing;
    const loaded = loadNotesFromFiles(this.files, this.threadsFolder(hostId), this.notesFile(hostId), hostId);
    if (loaded.unreadable) return undefined;
    const map = notesMapFromEntries(loaded.notes);
    this.notesCache.set(hostId, map);
    return map;
  }

  private writeJson(file: string, savedAt: number, content: CacheSnapshot): void {
    const encoded = JSON.stringify({ version: 1, savedAt, content });
    this.files.write(file, encoded);
    this.bytesWrittenCount += utf8Length(encoded);
  }

  // MARK: Deleting

  /** Deletes cached threads for the given sessions, voiding pending saves and in-flight read-aheads. */
  removeSessions(hostId: string, sessionIds: ReadonlyArray<string>): void {
    if (this.retired || sessionIds.length === 0) return;
    const keys: string[] = [];
    const seen = new Set<string>();
    const cachedNotes = this.notesCache.get(hostId);
    for (let i = 0; i < sessionIds.length; i++) {
      const sid = sessionIds[i];
      const key = cacheFileKey(sid);
      const pKey = this.threadPendingKey(hostId, sid);
      this.pending.delete(pKey);
      this.inFlightSaves.delete(pKey);
      this.bumpChange(hostId, key);
      this.bumpDeletion(hostId, key);
      cachedNotes?.delete(key);
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
    const gen = this.generation(hostId);
    const cleared = this.cleared;
    this.addHostCount(this.busyThreadHosts, hostId, 1);
    void this.enqueue(async (): Promise<void> => {
      try {
        if (this.generation(hostId) !== gen || this.cleared !== cleared) return;
        const latestNotes = this.notesCache.get(hostId);
        this.inFlightBackground++;
        let result: NotesLoadResult;
        try {
          result = await this.runRemoveSessions(
            hostId,
            keys,
            latestNotes !== undefined ? entriesFromNotesMap(latestNotes) : null,
          );
        } catch {
          if (this.generation(hostId) === gen && this.cleared === cleared) {
            this.notesCache.delete(hostId);
          }
          return;
        } finally {
          this.inFlightBackground--;
        }
        if (!result.unreadable && this.generation(hostId) === gen && this.cleared === cleared) {
          this.notesCache.set(hostId, notesMapFromEntries(result.notes));
        }
      } finally {
        this.addHostCount(this.busyThreadHosts, hostId, -1);
      }
    });
  }

  // Deletes all this device saved of the host, and what was still waiting to be written.
  remove(hostId: string): void {
    if (this.retired) return;
    const nextGen = this.generation(hostId) + 1;
    this.generations.set(hostId, nextGen);
    for (const [key, save] of this.pending) {
      if (save.hostId === hostId) this.pending.delete(key);
    }
    for (const [key, inflight] of this.inFlightSaves) {
      if (inflight.save.hostId === hostId) this.inFlightSaves.delete(key);
    }
    if (!this.hasUnqueuedPending()) this.firstSaveAt = 0;
    this.notesCache.delete(hostId);
    this.expected.delete(hostId);
    void this.pictures?.of(hostId).clearAll();
    const target = this.hostFolder(hostId);
    const hasQueued = this.inFlightBackground > 0 || this.queueDepth > 0;
    try {
      this.files.remove(target, true);
    } catch {
      // Already gone.
    }
    if (hasQueued) {
      const cleared = this.cleared;
      this.addHostCount(this.pendingRemoveHostCounts, hostId, 1);
      void this.enqueue(async (): Promise<void> => {
        try {
          if (this.generation(hostId) === nextGen && this.cleared === cleared) {
            this.notesCache.delete(hostId);
            try { this.files.remove(target, true); } catch { /* Already gone. */ }
          }
        } finally {
          this.addHostCount(this.pendingRemoveHostCounts, hostId, -1);
        }
      });
    }
  }

  // Deletes everything saved, as when the user clears it from Storage settings.
  removeAll(): void {
    if (this.retired) return;
    const nextCleared = this.cleared + 1;
    this.cleared = nextCleared;
    this.pending.clear();
    this.inFlightSaves.clear();
    this.notesCache.clear();
    this.expected.clear();
    this.firstSaveAt = 0;
    const hasQueued = this.inFlightBackground > 0 || this.queueDepth > 0;
    try {
      this.files.remove(this.folder, true);
    } catch {
      // Already gone.
    }
    if (hasQueued) {
      this.pendingClearAllCount++;
      void this.enqueue(async (): Promise<void> => {
        try {
          if (this.cleared === nextCleared) {
            this.notesCache.clear();
            try { this.files.remove(this.folder, true); } catch { /* Already gone. */ }
          }
        } finally {
          this.pendingClearAllCount--;
        }
      });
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
