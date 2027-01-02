// fileIo-backed CacheFileOps plus the process-wide DeviceCache instance, initialized from
// EntryAbility with the app cache directory. Mirrors what Kettu for iOS keeps in Application
// Support; HarmonyOS cacheDir is the closest equivalent the system may reclaim under pressure.

import { taskpool, util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import {
  DeviceCache,
  loadNotesFromFiles,
  removeSessionsFromFiles,
  writeFileToFiles,
  writeOpenedThreadToFiles,
  writeReadAheadToFiles,
} from './DeviceCache';
import type {
  BackgroundFileWriteInput,
  BackgroundFileWriteResult,
  CacheBackgroundOps,
  CacheFileOps,
  NoteEntry,
  NotesLoadResult,
  OpenedThreadWriteInput,
  OpenedThreadWriteResult,
  ReadAheadWriteInput,
  ReadAheadWriteResult,
} from './DeviceCache';
import { PICTURE_CACHE_BYTES, PictureStore, removePictures } from './PictureCache';
import type { PictureFile, PictureFiles } from './PictureCache';

function join(folder: string, name: string): string {
  return folder.endsWith('/') ? folder + name : folder + '/' + name;
}

function exists(path: string): boolean {
  try {
    return fileIo.accessSync(path);
  } catch {
    return false;
  }
}

class HarmonyCacheFiles implements CacheFileOps {
  exists(path: string): boolean {
    return exists(path);
  }

  read(path: string): string | undefined {
    try {
      if (!exists(path)) return undefined;
      return fileIo.readTextSync(path);
    } catch {
      return undefined;
    }
  }

  // mkdirSync(recursive) still throws "File exists" on an existing directory, so create each
  // missing segment on its own.
  private mkdirs(folder: string): void {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !exists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (const segment of segments) {
      try {
        fileIo.mkdirSync(segment);
      } catch (err) {
        if (!exists(segment)) throw err as Error;
      }
    }
  }

  write(path: string, text: string): void {
    const slash = path.lastIndexOf('/');
    if (slash > 0) this.mkdirs(path.substring(0, slash));
    const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      fileIo.writeSync(file.fd, text);
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
  }

  remove(path: string, recursive: boolean): void {
    if (!exists(path)) return;
    if (recursive) {
      for (const child of this.list(path)) this.remove(child, true);
    }
    try {
      if (fileIo.statSync(path).isDirectory()) fileIo.rmdirSync(path);
      else fileIo.unlinkSync(path);
    } catch {
      // A cache file that resists deletion is measured again next time.
    }
  }

  list(path: string): string[] {
    if (!exists(path)) return [];
    try {
      const names = fileIo.listFileSync(path) as string[];
      const paths: string[] = [];
      for (const name of names) paths.push(join(path, name));
      return paths;
    } catch {
      return [];
    }
  }

  size(path: string): number {
    if (!exists(path)) return 0;
    try {
      const stat = fileIo.statSync(path);
      if (!stat.isDirectory()) return stat.size;
      let total = 0;
      for (const child of this.list(path)) total += this.size(child);
      return total;
    } catch {
      return 0;
    }
  }
}

/** The disk under the picture cache. Each call does its work off the UI thread. */
class HarmonyPictureFiles implements PictureFiles {
  private readonly base64: util.Base64Helper = new util.Base64Helper();

  async read(path: string): Promise<Uint8Array | undefined> {
    if (!(await fileIo.access(path))) return undefined;
    const file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
    try {
      const buffer = new ArrayBuffer((await fileIo.stat(file.fd)).size);
      const length = await fileIo.read(file.fd, buffer);
      if (length !== buffer.byteLength) throw new Error('Incomplete read');
      return new Uint8Array(buffer);
    } finally {
      await fileIo.close(file);
    }
  }

  // Under one name first, so that a write cut short leaves no more than one stray file.
  async write(path: string, bytes: Uint8Array): Promise<void> {
    const folder = path.substring(0, path.lastIndexOf('/'));
    if (!(await fileIo.access(folder))) await fileIo.mkdir(folder, true);
    const writing = join(folder, 'writing.tmp');
    const file = await fileIo.open(writing,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      const whole = bytes.byteLength === bytes.buffer.byteLength;
      const buffer = (whole ? bytes.buffer : bytes.slice().buffer) as ArrayBuffer;
      if (await fileIo.write(file.fd, buffer) !== bytes.byteLength) throw new Error('Incomplete write');
    } finally {
      await fileIo.close(file);
    }
    await fileIo.rename(writing, path);
  }

  async remove(path: string): Promise<void> {
    if (!(await fileIo.access(path))) return;
    if (!(await fileIo.stat(path)).isDirectory()) {
      await fileIo.unlink(path);
      return;
    }
    for (const name of await fileIo.listFile(path)) await this.remove(join(path, name));
    await fileIo.rmdir(path);
  }

  async list(folder: string): Promise<PictureFile[]> {
    if (!(await fileIo.access(folder))) return [];
    const files: PictureFile[] = [];
    for (const name of await fileIo.listFile(folder)) {
      const stat = await fileIo.stat(join(folder, name));
      // The system tells the time in seconds and takes it in milliseconds.
      files.push({ name, size: stat.size, seenAt: stat.mtime * 1000 });
    }
    return files;
  }

  async touch(path: string, seenAt: number): Promise<void> {
    fileIo.utimes(path, seenAt);
  }

  encodeBase64(bytes: Uint8Array): Promise<string> {
    return this.base64.encodeToString(bytes);
  }

  decodeBase64(text: string): Promise<Uint8Array> {
    return this.base64.decode(text);
  }
}

const PICTURES: string = 'pictures';
const pictureFiles: PictureFiles = new HarmonyPictureFiles();
let cache: DeviceCache | undefined;
let baseCacheRoot: string = '';
let activeCacheScope: string = 'official';
const retiring = new Map<string, Promise<void>>();

function normalizeCacheScope(scopeKey: string): string {
  const clean = scopeKey.trim();
  if (clean.length === 0 || clean === 'official') {
    return 'official';
  }
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function scopedCacheRoot(): string {
  if (baseCacheRoot.length === 0) {
    return '';
  }
  if (activeCacheScope === 'official') {
    return baseCacheRoot;
  }
  return join(join(baseCacheRoot, 'instances'), activeCacheScope);
}

@Concurrent
function runLoadNotesTask(threadsFolder: string, notesFile: string, hostId: string): NotesLoadResult {
  const pathExists = (p: string): boolean => {
    try { return fileIo.accessSync(p); } catch { return false; }
  };
  const mkdirs = (folder: string): void => {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !pathExists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      try {
        fileIo.mkdirSync(segments[i]);
      } catch (err) {
        if (!pathExists(segments[i])) throw err as Error;
      }
    }
  };
  const listDir = (dir: string): string[] => {
    if (!pathExists(dir)) return [];
    try {
      const names = fileIo.listFileSync(dir) as string[];
      const paths: string[] = [];
      for (let i = 0; i < names.length; i++) {
        paths.push(dir.endsWith('/') ? dir + names[i] : dir + '/' + names[i]);
      }
      return paths;
    } catch {
      return [];
    }
  };
  const ops: CacheFileOps = {
    exists: pathExists,
    read: (p: string): string | undefined => {
      try {
        if (!pathExists(p)) return undefined;
        return fileIo.readTextSync(p);
      } catch {
        return undefined;
      }
    },
    write: (p: string, text: string): void => {
      const slash = p.lastIndexOf('/');
      if (slash > 0) mkdirs(p.substring(0, slash));
      const tmp = p + '.tmp';
      const file = fileIo.openSync(tmp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, p);
    },
    remove: (p: string, _recursive: boolean): void => {
      if (!pathExists(p)) return;
      try { fileIo.unlinkSync(p); } catch { /* Best-effort cleanup. */ }
    },
    list: listDir,
    size: (_p: string): number => 0,
  };
  return loadNotesFromFiles(ops, threadsFolder, notesFile, hostId);
}

@Concurrent
function runWriteReadAheadTask(input: ReadAheadWriteInput): ReadAheadWriteResult {
  const pathExists = (p: string): boolean => {
    try { return fileIo.accessSync(p); } catch { return false; }
  };
  const mkdirs = (folder: string): void => {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !pathExists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      try {
        fileIo.mkdirSync(segments[i]);
      } catch (err) {
        if (!pathExists(segments[i])) throw err as Error;
      }
    }
  };
  const listDir = (dir: string): string[] => {
    if (!pathExists(dir)) return [];
    try {
      const names = fileIo.listFileSync(dir) as string[];
      const paths: string[] = [];
      for (let i = 0; i < names.length; i++) {
        paths.push(dir.endsWith('/') ? dir + names[i] : dir + '/' + names[i]);
      }
      return paths;
    } catch {
      return [];
    }
  };
  const ops: CacheFileOps = {
    exists: pathExists,
    read: (p: string): string | undefined => {
      try {
        if (!pathExists(p)) return undefined;
        return fileIo.readTextSync(p);
      } catch {
        return undefined;
      }
    },
    write: (p: string, text: string): void => {
      const slash = p.lastIndexOf('/');
      if (slash > 0) mkdirs(p.substring(0, slash));
      const tmp = p + '.tmp';
      const file = fileIo.openSync(tmp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, p);
    },
    remove: (p: string, _recursive: boolean): void => {
      if (!pathExists(p)) return;
      try { fileIo.unlinkSync(p); } catch { /* Best-effort cleanup. */ }
    },
    list: listDir,
    size: (_p: string): number => 0,
  };
  return writeReadAheadToFiles(ops, input);
}

@Concurrent
function runRemoveSessionsTask(
  threadsFolder: string,
  notesFile: string,
  hostId: string,
  keys: string[],
  knownNotes: NoteEntry[] | null,
): NotesLoadResult {
  const pathExists = (p: string): boolean => {
    try { return fileIo.accessSync(p); } catch { return false; }
  };
  const mkdirs = (folder: string): void => {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !pathExists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      try {
        fileIo.mkdirSync(segments[i]);
      } catch (err) {
        if (!pathExists(segments[i])) throw err as Error;
      }
    }
  };
  const listDir = (dir: string): string[] => {
    if (!pathExists(dir)) return [];
    try {
      const names = fileIo.listFileSync(dir) as string[];
      const paths: string[] = [];
      for (let i = 0; i < names.length; i++) {
        paths.push(dir.endsWith('/') ? dir + names[i] : dir + '/' + names[i]);
      }
      return paths;
    } catch {
      return [];
    }
  };
  const ops: CacheFileOps = {
    exists: pathExists,
    read: (p: string): string | undefined => {
      try {
        if (!pathExists(p)) return undefined;
        return fileIo.readTextSync(p);
      } catch {
        return undefined;
      }
    },
    write: (p: string, text: string): void => {
      const slash = p.lastIndexOf('/');
      if (slash > 0) mkdirs(p.substring(0, slash));
      const tmp = p + '.tmp';
      const file = fileIo.openSync(tmp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, p);
    },
    remove: (p: string, _recursive: boolean): void => {
      if (!pathExists(p)) return;
      try { fileIo.unlinkSync(p); } catch { /* Best-effort cleanup. */ }
    },
    list: listDir,
    size: (_p: string): number => 0,
  };
  return removeSessionsFromFiles(ops, threadsFolder, notesFile, hostId, keys, knownNotes);
}

@Concurrent
function runWriteOpenedThreadTask(input: OpenedThreadWriteInput): OpenedThreadWriteResult {
  const pathExists = (p: string): boolean => {
    try { return fileIo.accessSync(p); } catch { return false; }
  };
  const mkdirs = (folder: string): void => {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !pathExists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      try {
        fileIo.mkdirSync(segments[i]);
      } catch (err) {
        if (!pathExists(segments[i])) throw err as Error;
      }
    }
  };
  const listDir = (dir: string): string[] => {
    if (!pathExists(dir)) return [];
    try {
      const names = fileIo.listFileSync(dir) as string[];
      const paths: string[] = [];
      for (let i = 0; i < names.length; i++) {
        paths.push(dir.endsWith('/') ? dir + names[i] : dir + '/' + names[i]);
      }
      return paths;
    } catch {
      return [];
    }
  };
  const ops: CacheFileOps = {
    exists: pathExists,
    read: (p: string): string | undefined => {
      try {
        if (!pathExists(p)) return undefined;
        return fileIo.readTextSync(p);
      } catch {
        return undefined;
      }
    },
    write: (p: string, text: string): void => {
      const slash = p.lastIndexOf('/');
      if (slash > 0) mkdirs(p.substring(0, slash));
      const tmp = p + '.tmp';
      const file = fileIo.openSync(tmp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, p);
    },
    remove: (p: string, _recursive: boolean): void => {
      if (!pathExists(p)) return;
      try { fileIo.unlinkSync(p); } catch { /* Best-effort cleanup. */ }
    },
    list: listDir,
    size: (_p: string): number => 0,
  };
  return writeOpenedThreadToFiles(ops, input);
}

@Concurrent
function runWriteFileTask(input: BackgroundFileWriteInput): BackgroundFileWriteResult {
  const pathExists = (p: string): boolean => {
    try { return fileIo.accessSync(p); } catch { return false; }
  };
  const mkdirs = (folder: string): void => {
    const segments: string[] = [];
    let current = folder;
    while (current.length > 1 && !pathExists(current)) {
      segments.unshift(current);
      const slash = current.lastIndexOf('/');
      if (slash <= 0) break;
      current = current.substring(0, slash);
    }
    for (let i = 0; i < segments.length; i++) {
      try {
        fileIo.mkdirSync(segments[i]);
      } catch (err) {
        if (!pathExists(segments[i])) throw err as Error;
      }
    }
  };
  const listDir = (dir: string): string[] => {
    if (!pathExists(dir)) return [];
    try {
      const names = fileIo.listFileSync(dir) as string[];
      const paths: string[] = [];
      for (let i = 0; i < names.length; i++) {
        paths.push(dir.endsWith('/') ? dir + names[i] : dir + '/' + names[i]);
      }
      return paths;
    } catch {
      return [];
    }
  };
  const ops: CacheFileOps = {
    exists: pathExists,
    read: (p: string): string | undefined => {
      try {
        if (!pathExists(p)) return undefined;
        return fileIo.readTextSync(p);
      } catch {
        return undefined;
      }
    },
    write: (p: string, text: string): void => {
      const slash = p.lastIndexOf('/');
      if (slash > 0) mkdirs(p.substring(0, slash));
      const tmp = p + '.tmp';
      const file = fileIo.openSync(tmp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
      try {
        fileIo.writeSync(file.fd, text);
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmp, p);
    },
    remove: (p: string, _recursive: boolean): void => {
      if (!pathExists(p)) return;
      try { fileIo.unlinkSync(p); } catch { /* Best-effort cleanup. */ }
    },
    list: listDir,
    size: (_p: string): number => 0,
  };
  return writeFileToFiles(ops, input);
}

/** Runs cache disk I/O and fsync work on ArkTS TaskPool threads. */
class HarmonyCacheBackgroundOps implements CacheBackgroundOps {
  async loadNotes(
    _hostFolder: string,
    threadsFolder: string,
    notesFile: string,
    hostId: string,
  ): Promise<NotesLoadResult> {
    return await taskpool.execute(runLoadNotesTask, threadsFolder, notesFile, hostId) as NotesLoadResult;
  }

  async writeReadAhead(input: ReadAheadWriteInput): Promise<ReadAheadWriteResult> {
    return await taskpool.execute(runWriteReadAheadTask, input) as ReadAheadWriteResult;
  }

  async removeSessions(
    _hostFolder: string,
    threadsFolder: string,
    notesFile: string,
    hostId: string,
    keys: string[],
    knownNotes: NoteEntry[] | null,
  ): Promise<NotesLoadResult> {
    return await taskpool.execute(
      runRemoveSessionsTask,
      threadsFolder,
      notesFile,
      hostId,
      keys,
      knownNotes,
    ) as NotesLoadResult;
  }

  async writeOpenedThread(input: OpenedThreadWriteInput): Promise<OpenedThreadWriteResult> {
    return await taskpool.execute(runWriteOpenedThreadTask, input) as OpenedThreadWriteResult;
  }

  async writeFile(input: BackgroundFileWriteInput): Promise<BackgroundFileWriteResult> {
    return await taskpool.execute(runWriteFileTask, input) as BackgroundFileWriteResult;
  }
}

function openCache(): DeviceCache {
  const opened = new DeviceCache(
    join(scopedCacheRoot(), 'host-cache'),
    new HarmonyCacheFiles(),
    undefined,
    2000,
    10000,
    new HarmonyCacheBackgroundOps(),
  );
  opened.pictures = new PictureStore(join(scopedCacheRoot(), PICTURES), pictureFiles, PICTURE_CACHE_BYTES, pictureRoots);
  return opened;
}

/** Where every server's pictures are, as they share one limit. */
async function pictureRoots(): Promise<string[]> {
  const roots: string[] = [join(baseCacheRoot, PICTURES)];
  const instances = join(baseCacheRoot, 'instances');
  for (const scope of await pictureFiles.list(instances)) roots.push(join(join(instances, scope.name), PICTURES));
  return roots;
}

export function initializeDeviceCache(cacheDir: string, scopeKey: string = 'official'): void {
  baseCacheRoot = cacheDir;
  activeCacheScope = normalizeCacheScope(scopeKey);
  cache = openCache();
}

/** Switches the active cache root to a different server instance without touching other instances' files. */
export function setDeviceCacheScope(scopeKey: string): void {
  const nextScope = normalizeCacheScope(scopeKey);
  if (nextScope === activeCacheScope && cache !== undefined) {
    return;
  }
  const previous = activeCacheScope;
  if (cache !== undefined && /^inst_[0-9a-f]{24}$/.test(previous)) {
    // A server can be removed after several switches, with a write still in the task pool.
    const ended = cache.retire();
    const done = (retiring.get(previous) ?? Promise.resolve()).then((): Promise<void> => ended);
    retiring.set(previous, done);
    void done.then((): void => {
      if (retiring.get(previous) === done) retiring.delete(previous);
    });
  } else {
    cache?.flush();
  }
  activeCacheScope = nextScope;
  if (baseCacheRoot.length > 0) {
    cache = openCache();
  }
}

export function currentDeviceCacheScope(): string {
  return activeCacheScope;
}

export async function purgeInstanceCache(scopeKey: string): Promise<void> {
  if (scopeKey === 'official') return;
  if (baseCacheRoot.length === 0 || !/^inst_[0-9a-f]{24}$/.test(scopeKey) || scopeKey === activeCacheScope) {
    throw new Error('Cache is not ready for removal');
  }
  await retiring.get(scopeKey);
  const root = join(join(baseCacheRoot, 'instances'), scopeKey);
  let incomplete = false;
  // The picture queue also owns its marker and temporary file. Leave unrecognized paths alone.
  try { await removePictures(join(root, PICTURES), pictureFiles); } catch { incomplete = true; }
  for (const name of ['pictures.owner', 'writing.tmp', 'host-cache', 'artifact-files', 'link-icons',
    'account-avatars', 'bot-avatars', 'media-tmp']) {
    try { await pictureFiles.remove(join(root, name)); } catch { incomplete = true; }
  }
  if (incomplete) throw new Error('Cache cleanup incomplete');
}

export function deviceCache(): DeviceCache | undefined {
  return cache;
}

// Future artifact-file and link-icon disk caches (Kettu for iOS ArtifactCache / SiteIcons); the
// Storage screen measures and clears these roots even before the caches themselves land.
export function artifactCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'artifact-files') : '';
}

export function linkIconCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'link-icons') : '';
}

export function accountAvatarCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'account-avatars') : '';
}

export function botAvatarCacheRoot(): string {
  const root = scopedCacheRoot();
  return root.length > 0 ? join(root, 'bot-avatars') : '';
}

// Measures a folder that may not exist yet.
export function folderSize(path: string): number {
  return new HarmonyCacheFiles().size(path);
}

export function removeFolder(path: string): void {
  new HarmonyCacheFiles().remove(path, true);
}
