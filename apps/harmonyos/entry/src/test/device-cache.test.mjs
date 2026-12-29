// Mirrors apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/DeviceCacheTests.swift one-for-one,
// plus HarmonyOS background-task offloading checks for DeviceCache.

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { PictureStore, PICTURE_CACHE_BYTES, removePictures } from '../main/ets/state/PictureCache.ts';

import {
  DeviceCache,
  isNoteCurrent,
  makeCachedThreadNote,
} from '../main/ets/state/DeviceCache.ts';

/** Real filesystem CacheFileOps matching HarmonyCacheFiles semantics, including exists() and read errors. */
function diskFiles() {
  const ops = {
    exists(path) {
      return existsSync(path);
    },
    read(path) {
      try {
        if (!existsSync(path)) return undefined;
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    write(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, 'utf8');
    },
    remove(path, recursive) {
      if (!existsSync(path)) return;
      rmSync(path, { recursive, force: true });
    },
    list(path) {
      if (!existsSync(path)) return [];
      try {
        return readdirSync(path).map((name) => join(path, name));
      } catch {
        return [];
      }
    },
    size(path) {
      if (!existsSync(path)) return 0;
      try {
        const st = statSync(path);
        if (!st.isDirectory()) return st.size;
        let total = 0;
        for (const child of ops.list(path)) total += ops.size(child);
        return total;
      } catch {
        return 0;
      }
    },
  };
  return ops;
}

function makeFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harmony-device-cache-'));
  t.after(() => {
    try {
      // Restore permissions if a test locked any file inside.
      const unlock = (p) => {
        if (!existsSync(p)) return;
        const st = statSync(p);
        if (st.isDirectory()) {
          chmodSync(p, 0o700);
          for (const name of readdirSync(p)) unlock(join(p, name));
        } else {
          chmodSync(p, 0o600);
        }
      };
      unlock(dir);
    } catch {
      // Best-effort cleanup.
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function jsonFilesUnder(dir) {
  const out = [];
  const walk = (p, rel) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (!st.isDirectory()) return;
    for (const name of readdirSync(p)) {
      const full = join(p, name);
      const nextRel = rel ? `${rel}/${name}` : name;
      const cst = statSync(full);
      if (cst.isDirectory()) walk(full, nextRel);
      else if (name.endsWith('.json')) out.push(nextRel);
    }
  };
  walk(dir, '');
  return out;
}

export function listedSummary(id, opts = {}) {
  const status = opts.status ?? 'ready';
  const attention = opts.attention ?? 'none';
  const permissionCount = opts.pendingRequestCount ?? (attention === 'permission' ? 1 : 0);
  return {
    id,
    hostId: opts.hostId ?? 'mac',
    hostName: 'Mac',
    title: 'Title',
    projectName: 'project',
    projectPath: '/tmp/project',
    agentId: 'codex',
    agentName: 'Codex',
    model: 'gpt-5',
    effort: 'medium',
    permissionMode: 'default',
    phase: status === 'running' ? 'running' : 'idle',
    status,
    attention,
    pendingRequestCount: permissionCount,
    contextPercent: 0,
    updatedAt: opts.updatedAt ?? 1,
    unread: attention === 'unread',
    parentId: opts.parentId,
    origin: opts.origin ?? 'user',
    archivedAt: opts.archivedAt,
    bot: opts.botId ? { botId: opts.botId, role: opts.botRole ?? 'main' } : undefined,
    prepared: opts.prepared ? true : undefined,
  };
}

export function makeThread(id, opts = {}) {
  return {
    sessionId: opts.qualifiedHost ? `${opts.qualifiedHost}/${id}` : id,
    title: 'Title',
    agentId: 'codex',
    projectPath: '/tmp/project',
    status: opts.status ?? 'ready',
    updatedAt: opts.updatedAt ?? 1,
    origin: opts.origin ?? 'user',
    entries: opts.entries ?? [{
      id: 'e:1',
      kind: 'user',
      text: opts.text ?? 'Hi',
    }],
    queuedMessages: [],
  };
}

function threadText(cache, host, id) {
  return cache.thread(host, id)?.thread?.entries?.[0]?.text;
}

async function readAhead(cache, host, id, opts = {}) {
  const updatedAt = opts.updatedAt ?? 1;
  const reading = cache.reading(host, id);
  return await cache.saveReadAhead(
    host,
    id,
    makeThread(id, { ...opts, updatedAt }),
    reading,
    listedSummary(id, { ...opts, updatedAt }),
    opts.savedAt ?? Date.now(),
  );
}

const HOST = 'mac';

test('a company cache retries media cleanup without touching exports, code, or personal files', async (t) => {
  const dir = makeFolder(t);
  const scope = 'inst_' + 'a'.repeat(24);
  const root = join(dir, 'instances', scope);
  const media = join(root, 'media-tmp', 'movie');
  const keep = [join(dir, 'media-tmp', 'movie'), join(root, 'exports', 'archive'), join(root, 'code', 'main.ts')];
  const files = diskFiles();
  for (const file of [media, ...keep]) files.write(file, 'saved');
  let locked = true;
  const fileIo = {
    access: existsSync, stat: statSync, listFile: readdirSync, rmdir: (path) => rmSync(path, { recursive: true }),
    unlink(path) {
      if (locked && path === media) throw new Error('locked');
      rmSync(path);
    },
  };
  const storage = load('state/DeviceCacheStore.ets', {
    fileIo, util: { Base64Helper: class {} }, DeviceCache, PictureStore, PICTURE_CACHE_BYTES, removePictures,
  });
  storage.initializeDeviceCache(dir);
  await assert.rejects(storage.purgeInstanceCache(scope));
  assert.equal(existsSync(media), true);
  locked = false;
  await storage.purgeInstanceCache(scope);
  assert.equal(existsSync(media), false);
  assert.ok(keep.every((file) => files.read(file) === 'saved'));
});

test('a retired company cache finishes old writes and never recreates a removed folder', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const cache = new DeviceCache(folder, files);
  const reading = cache.reading(HOST, 's');
  cache.saveThread(HOST, 's', () => ({ savedAt: 1, thread: makeThread('s') }));
  await cache.retire();
  assert.ok(jsonFilesUnder(folder).length > 0);
  files.remove(folder, true);
  cache.saveThread(HOST, 's', () => ({ savedAt: 2, thread: makeThread('s') }));
  assert.equal(await cache.saveReadAhead(HOST, 's', makeThread('s'), reading, listedSummary('s')), false);
  await cache.flushAsync();
  assert.equal(existsSync(folder), false);
});

test('project listings restore by owner and path and disappear with the paired computer', t => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  const list = { paths: ['src/main.ts'], ignoredFolders: ['out'], truncated: false };
  const reads = new Map([['out', { files: ['out/file'], folders: [], truncated: true }]]);
  cache.saveProjectTree(HOST, 'alice', '/demo', list, reads);
  reads.clear();
  assert.equal(cache.projectTree(HOST, 'alice', '/demo').reads.length, 1);
  cache.flush();
  const next = new DeviceCache(folder, diskFiles());
  assert.deepEqual(next.projectTree(HOST, 'alice', '/demo').list, list);
  assert.equal(next.projectTree(HOST, 'bob', '/demo'), undefined);
  assert.equal(next.projectTree(HOST, 'alice', '/other'), undefined);
  const revision = next.projectTreeRevision(HOST);
  next.saveProjectTree(HOST, 'alice', '/other', list, reads);
  next.remove(HOST);
  next.flush();
  assert.notEqual(next.projectTreeRevision(HOST), revision);
  assert.equal(next.projectTree(HOST, 'alice', '/demo'), undefined);
  assert.equal(next.projectTree(HOST, 'alice', '/other'), undefined);
});

test('project listing storage is bounded and malformed or misaddressed snapshots stay hidden', t => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  for (let n = 0; n < 10; n++) {
    cache.saveProjectTree(HOST, 'alice', '/p' + n, { paths: ['a'], truncated: false }, new Map());
  }
  cache.flush();
  const files = jsonFilesUnder(folder);
  assert.equal(files.length, 8);
  assert.ok(cache.projectTree(HOST, 'alice', '/p9'));
  for (const relative of files) {
    const path = join(folder, relative);
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    saved.content.identity = 'other';
    writeFileSync(path, JSON.stringify(saved));
  }
  assert.equal(cache.projectTree(HOST, 'alice', '/p9'), undefined);
  cache.saveProjectTree(HOST, 'alice', '/p9', { paths: [null] }, new Map());
  cache.flush();
  assert.equal(cache.projectTree(HOST, 'alice', '/p9'), undefined);
});

// 1. iOS: neitherOpenedThreadsNorThoseReadAheadPushOutTheOthers
test('neither opened threads nor those read ahead push out the others', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  const start = 100_000;
  for (let i = 0; i < 12; i++) {
    const savedAt = start + i * 1000;
    cache.saveThread(HOST, `opened-${i}`, () => ({ savedAt, thread: makeThread(`opened-${i}`) }));
  }
  cache.flush();
  for (let i = 0; i < 35; i++) {
    await readAhead(cache, HOST, `ahead-${i}`, { updatedAt: i });
  }

  const opened = Array.from({ length: 12 }, (_, i) => i).filter((i) => cache.thread(HOST, `opened-${i}`) !== undefined);
  const ahead = Array.from({ length: 35 }, (_, i) => i).filter((i) => cache.thread(HOST, `ahead-${i}`) !== undefined);
  assert.deepEqual(opened, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(ahead, Array.from({ length: 30 }, (_, i) => i + 5));

  // Opening a previously read-ahead thread takes the place of the oldest opened one.
  cache.saveThread(HOST, 'ahead-34', () => ({ savedAt: start + 50_000, thread: makeThread('ahead-34') }));
  cache.flush();
  assert.equal(cache.thread(HOST, 'opened-2'), undefined);
  for (let i = 3; i < 12; i++) assert.notEqual(cache.thread(HOST, `opened-${i}`), undefined);
  for (let i = 5; i < 35; i++) assert.notEqual(cache.thread(HOST, `ahead-${i}`), undefined);
  cache.close();
});

// 2. iOS: theSessionsExpectedToBeOpenedGoLast
test('the sessions expected to be opened go last', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles(), {
    threadsPerHost: 1,
    threadsAheadPerHost: 2,
    entriesPerThread: 500,
    bytesPerThread: 512 * 1024,
  });
  cache.expect(HOST, ['old', 'left']);
  cache.saveThread(HOST, 'left', () => ({ savedAt: 1000, thread: makeThread('left') }));
  cache.saveThread(HOST, 'last', () => ({ savedAt: 2000, thread: makeThread('last') }));
  cache.flush();
  assert.equal(await readAhead(cache, HOST, 'old', { updatedAt: 1 }), true);
  // Not expected: evicted immediately and reports false so it is not asked repeatedly.
  assert.equal(await readAhead(cache, HOST, 'new', { updatedAt: 9 }), false);
  const kept = ['left', 'last', 'old', 'new'].filter((id) => cache.thread(HOST, id) !== undefined);
  assert.deepEqual(kept, ['left', 'last', 'old']);
  cache.close();
});

// 3. iOS: aDeletedThreadDoesNotComeBack
test('a deleted thread does not come back', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  cache.saveThread(HOST, 'written', () => ({ savedAt: 1000, thread: makeThread('written') }));
  cache.saveThread(HOST, 'kept', () => ({ savedAt: 2000, thread: makeThread('kept') }));
  cache.flush();
  cache.saveThread(HOST, 'written', () => ({ savedAt: 3000, thread: makeThread('written', { text: 'Later' }) }));
  cache.saveThread(HOST, 'waiting', () => ({ savedAt: 4000, thread: makeThread('waiting') }));
  const reading = cache.reading(HOST, 'read');
  cache.removeSessions(HOST, ['written', 'waiting', 'read']);
  assert.equal(
    await cache.saveReadAhead(HOST, 'read', makeThread('read'), reading, listedSummary('read')),
    false,
  );
  cache.flush();

  const notes = await cache.notes(HOST);
  assert.deepEqual(Array.from(notes.keys()), ['kept']);
  const next = new DeviceCache(folder, diskFiles());
  const remaining = ['written', 'waiting', 'read', 'kept'].filter((id) => next.thread(HOST, id) !== undefined);
  assert.deepEqual(remaining, ['kept']);
  cache.close();
  next.close();
});

// 4. iOS: aDeletedThreadThatCouldNotBeWrittenIsNotTriedAgain
test('a deleted thread that could not be written is not tried again', async (t) => {
  const root = makeFolder(t);
  const folder = join(root, 'blocked');
  writeFileSync(folder, ''); // File where directory belongs so every write fails.
  const cache = new DeviceCache(folder, diskFiles());
  cache.saveThread(HOST, 'deleted', () => ({ savedAt: 1000, thread: makeThread('deleted') }));
  cache.saveThread(HOST, 'kept', () => ({ savedAt: 2000, thread: makeThread('kept') }));
  cache.flush();
  cache.removeSessions(HOST, ['deleted']);
  rmSync(folder);
  cache.flush();
  const kept = ['deleted', 'kept'].filter((id) => cache.thread(HOST, id) !== undefined);
  assert.deepEqual(kept, ['kept']);
  cache.close();
});

// 5. iOS: aThreadDeletedWhileItIsBeingWrittenDoesNotComeBack
test('a thread deleted while it is being written in the background does not come back', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  let releaseWrite;
  let writeStarted;
  const writeStartedPromise = new Promise((resolve) => { writeStarted = resolve; });
  const slowBg = {
    async loadNotes(hostFolder, threadsFolder, notesFile, hostId) {
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(files, threadsFolder, notesFile, hostId);
    },
    async writeReadAhead(input) {
      writeStarted();
      await new Promise((resolve) => { releaseWrite = resolve; });
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(hostFolder, threadsFolder, notesFile, hostId, keys, knownNotes) {
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(files, threadsFolder, notesFile, hostId, keys, knownNotes);
    },
  };
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, slowBg);
  const reading = cache.reading(HOST, 's');
  const saving = cache.saveReadAhead(HOST, 's', makeThread('s'), reading, listedSummary('s'));
  await writeStartedPromise;
  // Delete the session right while background write is in flight.
  cache.removeSessions(HOST, ['s']);
  releaseWrite();
  assert.equal(await saving, false);
  // Queue barrier: once queued removal finishes, file and note are both gone.
  const notes = await cache.notes(HOST);
  assert.equal(notes.has('s'), false);
  assert.equal(cache.thread(HOST, 's'), undefined);
  cache.close();
});

// 6. iOS: aThreadReadBeforeTheUserOpenedItIsDropped
test('a thread read before the user opened it is dropped', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  const reading = cache.reading(HOST, 's');
  cache.saveThread(HOST, 's', () => ({ savedAt: 2000, thread: makeThread('s', { updatedAt: 2, text: 'Open' }) }));
  const kept = await cache.saveReadAhead(
    HOST, 's', makeThread('s', { updatedAt: 1, text: 'Older' }), reading, listedSummary('s', { updatedAt: 1 }),
  );
  assert.equal(kept, false);
  cache.flush();
  const next = new DeviceCache(folder, diskFiles());
  assert.equal(threadText(next, HOST, 's'), 'Open');
  cache.close();
  next.close();
});

// 7. iOS: aThreadReadAfterItWasLastOpenReplacesASaveStillWaiting
test('a thread read after it was last open replaces a save still waiting', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  cache.saveThread(HOST, 's', () => ({ savedAt: 1000, thread: makeThread('s', { updatedAt: 1, text: 'Open' }) }));
  const reading = cache.reading(HOST, 's');
  const kept = await cache.saveReadAhead(
    HOST, 's', makeThread('s', { updatedAt: 2, text: 'Newer' }), reading, listedSummary('s', { updatedAt: 2 }),
  );
  assert.equal(kept, true);
  cache.flush();
  assert.equal(threadText(cache, HOST, 's'), 'Newer');
  const notes = await cache.notes(HOST);
  assert.equal(notes.get('s')?.updatedAt, 2);
  cache.close();
});

// 8. iOS: removingAHostLeavesNothingOfIt
test('removing a host leaves nothing of it', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  cache.saveThread(HOST, 'opened', () => ({ savedAt: 1000, thread: makeThread('opened') }));
  cache.flush();
  await readAhead(cache, HOST, 'ahead');
  assert.equal(jsonFilesUnder(folder).length, 3); // opened + ahead + threads.json
  const reading = cache.reading(HOST, 'late');
  cache.saveThread(HOST, 'waiting', () => ({ savedAt: 2000, thread: makeThread('waiting') }));
  cache.remove(HOST);
  assert.equal(
    await cache.saveReadAhead(HOST, 'late', makeThread('late'), reading, listedSummary('late')),
    false,
  );
  cache.flush();
  assert.deepEqual(jsonFilesUnder(folder), []);
  assert.equal((await cache.notes(HOST)).size, 0);
  cache.close();
});

// 9. iOS: clearingEverythingVoidsWhatIsBeingRead
test('clearing everything voids what is being read', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  await readAhead(cache, HOST, 'ahead');
  const reading = cache.reading(HOST, 'late');
  cache.removeAll();
  assert.equal(cache.clearings, 1);
  assert.equal(
    await cache.saveReadAhead(HOST, 'late', makeThread('late'), reading, listedSummary('late')),
    false,
  );
  assert.deepEqual(jsonFilesUnder(folder), []);
  assert.equal((await cache.notes(HOST)).size, 0);
  cache.close();
});

// 10. iOS: knowsHowOldEachThreadIsAfterALaunchAndFromAnOlderVersion
test('knows how old each thread is after a launch and from an older version', async (t) => {
  const folder = makeFolder(t);
  const cache = new DeviceCache(folder, diskFiles());
  // AppStore saves opened threads with qualified hostId/sessionId inside thread.sessionId.
  cache.saveThread(HOST, 'opened', () => ({
    savedAt: 1000,
    thread: makeThread('opened', { updatedAt: 5, qualifiedHost: HOST }),
  }));
  cache.flush();
  await readAhead(cache, HOST, 'ahead', { updatedAt: 7 });
  const notes = await cache.notes(HOST);
  assert.equal(notes.get('opened')?.updatedAt, 5);
  assert.equal(notes.get('ahead')?.updatedAt, 7);

  const reloaded = new DeviceCache(folder, diskFiles());
  const reloadedNotes = await reloaded.notes(HOST);
  assert.deepEqual(reloadedNotes, notes);

  // Simulate upgrade from an older version without threads.json.
  const notesRel = jsonFilesUnder(folder).find((f) => f.endsWith('threads.json'));
  assert.ok(notesRel);
  rmSync(join(folder, notesRel));
  const upgraded = new DeviceCache(folder, diskFiles());
  const rebuilt = await upgraded.notes(HOST);
  assert.deepEqual(rebuilt, notes);

  // Also verify an even older pre-1305 file without thread.updatedAt stays readable and marked stale (updatedAt=0).
  const legacyFolder = makeFolder(t);
  const legacyCache = new DeviceCache(legacyFolder, diskFiles());
  const legacyThread = makeThread('legacy', { qualifiedHost: HOST });
  delete legacyThread.updatedAt;
  legacyCache.saveThread(HOST, 'legacy', () => ({ savedAt: 1000, thread: legacyThread }));
  legacyCache.flush();
  const legacyNotesRel = jsonFilesUnder(legacyFolder).find((f) => f.endsWith('threads.json'));
  if (legacyNotesRel) rmSync(join(legacyFolder, legacyNotesRel));
  const upgradedLegacy = new DeviceCache(legacyFolder, diskFiles());
  assert.notEqual(upgradedLegacy.thread(HOST, 'legacy'), undefined);
  const legacyNotes = await upgradedLegacy.notes(HOST);
  assert.equal(legacyNotes.get('legacy')?.updatedAt, 0);
  assert.equal(isNoteCurrent(legacyNotes.get('legacy'), listedSummary('legacy', { updatedAt: 500 })), false);

  cache.close();
  reloaded.close();
  upgraded.close();
  legacyCache.close();
  upgradedLegacy.close();
});

// 11. iOS: whatCannotBeReadNowIsNotTakenForMissing
test('what cannot be read now is not taken for missing', async (t) => {
  const folder = makeFolder(t);
  const limits = { threadsPerHost: 1, threadsAheadPerHost: 1, entriesPerThread: 500, bytesPerThread: 512 * 1024 };
  const cache = new DeviceCache(folder, diskFiles(), limits);
  await readAhead(cache, HOST, 'ahead');
  const notesRel = jsonFilesUnder(folder).find((f) => f.endsWith('threads.json'));
  assert.ok(notesRel);
  const notesPath = join(folder, notesRel);
  chmodSync(notesPath, 0o000);

  // Privileged test runners can read mode 000. Model the same temporary read failure there.
  const locked = diskFiles();
  const read = locked.read;
  locked.read = path => path === notesPath && !(statSync(path).mode & 0o444) ? undefined : read(path);
  const next = new DeviceCache(folder, locked, limits);
  assert.equal(await next.notes(HOST), undefined);
  await readAhead(next, HOST, 'more');
  // Cannot read notes -> must not evict the existing read-ahead thread.
  assert.notEqual(next.thread(HOST, 'ahead'), undefined);
  assert.notEqual(next.thread(HOST, 'more'), undefined);

  chmodSync(notesPath, 0o600);
  const afterUnlock = new DeviceCache(folder, diskFiles(), limits);
  assert.equal((await afterUnlock.notes(HOST)).size, 2);
  cache.close();
  next.close();
  afterUnlock.close();
});

// 12. iOS: aSessionThatChangedWhileItWasReadIsReadOnce
test('a session that changed while it was read is read once', () => {
  const cached = { savedAt: 1000, thread: makeThread('s', { updatedAt: 8 }) };
  const note = makeCachedThreadNote(HOST, cached, listedSummary('s', { updatedAt: 5 }));
  assert.ok(note);
  assert.equal(isNoteCurrent(note, listedSummary('s', { updatedAt: 5 })), true);
  assert.equal(isNoteCurrent(note, listedSummary('s', { updatedAt: 8 })), true);
  assert.equal(isNoteCurrent(note, listedSummary('s', { updatedAt: 9 })), false);
  assert.equal(isNoteCurrent(note, listedSummary('s', { updatedAt: 8, attention: 'permission' })), false);
});

// 13. HarmonyOS-specific: old timestamped copies of the same session are all removed on delete
test('removing a session deletes all old timestamped files for that session', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const cache = new DeviceCache(folder, files);
  cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1') }));
  cache.flush();
  // Plant an orphaned older timestamp file for the same session hash.
  const existing = jsonFilesUnder(folder).find((f) => f.includes('threads/'));
  assert.ok(existing);
  const suffix = existing.substring(existing.indexOf('-'));
  const orphan = join(folder, existing.substring(0, existing.lastIndexOf('/')), `500${suffix}`);
  writeFileSync(orphan, readFileSync(join(folder, existing)));

  cache.removeSessions(HOST, ['s1']);
  await cache.notes(HOST);
  const remaining = jsonFilesUnder(folder).filter((f) => f.includes('threads/'));
  assert.deepEqual(remaining, []);
  cache.close();
});

// 14. HarmonyOS-specific: read-ahead path performs all file I/O and JSON work via background ops (TaskPool)
test('read-ahead disk I/O and JSON serialization stay off the foreground CacheFileOps when background ops are supplied', async (t) => {
  const folder = makeFolder(t);
  const realFiles = diskFiles();
  let foregroundCalls = 0;
  const trackedUiFiles = {
    exists(p) { foregroundCalls++; return realFiles.exists(p); },
    read(p) { foregroundCalls++; return realFiles.read(p); },
    write(p, text) { foregroundCalls++; return realFiles.write(p, text); },
    remove(p, r) { foregroundCalls++; return realFiles.remove(p, r); },
    list(p) { foregroundCalls++; return realFiles.list(p); },
    size(p) { foregroundCalls++; return realFiles.size(p); },
  };
  const bgCalls = [];
  const bgOps = {
    async loadNotes(hostFolder, threadsFolder, notesFile, hostId) {
      bgCalls.push('loadNotes');
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(realFiles, threadsFolder, notesFile, hostId);
    },
    async writeReadAhead(input) {
      bgCalls.push('writeReadAhead');
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(realFiles, input);
    },
    async removeSessions(hostFolder, threadsFolder, notesFile, hostId, keys, knownNotes) {
      bgCalls.push('removeSessions');
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(realFiles, threadsFolder, notesFile, hostId, keys, knownNotes);
    },
  };
  const cache = new DeviceCache(folder, trackedUiFiles, undefined, 2000, 10000, bgOps);
  assert.equal((await cache.notes(HOST)).size, 0);
  assert.equal(await readAhead(cache, HOST, 's1', { updatedAt: 10 }), true);
  cache.removeSessions(HOST, ['s1']);
  assert.equal((await cache.notes(HOST)).size, 0);
  assert.equal(foregroundCalls, 0);
  assert.deepEqual(bgCalls, ['loadNotes', 'writeReadAhead', 'removeSessions']);
  cache.close();
});

/** Deterministic controllable background ops: pauses writeReadAhead until released, no timers. */
function controllableBg(files) {
  let releaseWrite = null;
  let notifyStarted = null;
  const startedPromise = new Promise((resolve) => { notifyStarted = resolve; });
  const bg = {
    async loadNotes(_hostFolder, threadsFolder, notesFile, hostId) {
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(files, threadsFolder, notesFile, hostId);
    },
    async writeReadAhead(input) {
      notifyStarted?.();
      await new Promise((resolve) => { releaseWrite = resolve; });
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(_hostFolder, threadsFolder, notesFile, hostId, keys, knownNotes) {
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(files, threadsFolder, notesFile, hostId, keys, knownNotes);
    },
  };
  return {
    bg,
    started: () => startedPromise,
    release: () => { releaseWrite?.(); },
  };
}

// 15. Part 2: clearing storage and resaving while a background read-ahead write is in flight keeps the resaved data
test('clearing cache and resaving while read-ahead writes in background preserves resaved lists and threads', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  const reading = cache.reading(HOST, 'ahead-old');
  const bgWrite = cache.saveReadAhead(
    HOST, 'ahead-old', makeThread('ahead-old', { updatedAt: 1, text: 'stale-ahead' }), reading, listedSummary('ahead-old', { updatedAt: 1 }),
  );
  await ctrl.started();

  // Mirrors SettingsPage clearStoragePart('sessions'): removeAll -> resaveCache -> flush.
  cache.removeAll();
  cache.saveLists(HOST, () => ({ savedAt: 5000, sessions: [listedSummary('open-1', { updatedAt: 5 })] }));
  cache.saveThread(HOST, 'open-1', () => ({ savedAt: 5000, thread: makeThread('open-1', { updatedAt: 5, text: 'open-live' }) }));
  cache.flush();

  // While queued behind the background write, pending lists and thread remain readable immediately.
  assert.equal(cache.lists(HOST)?.sessions?.[0]?.id, 'open-1');
  assert.equal(threadText(cache, HOST, 'open-1'), 'open-live');

  ctrl.release();
  assert.equal(await bgWrite, false);
  // Queue barrier: drains deferred removeAll and queued writePending.
  const notes = await cache.notes(HOST);
  assert.equal(notes.has('ahead-old'), false);
  assert.equal(notes.get('open-1')?.updatedAt, 5);

  const reloaded = new DeviceCache(folder, files);
  t.after(() => reloaded.close());
  assert.equal(reloaded.lists(HOST)?.sessions?.[0]?.id, 'open-1');
  assert.equal(threadText(reloaded, HOST, 'open-1'), 'open-live');
  assert.equal(reloaded.thread(HOST, 'ahead-old'), undefined);
});

// 16. Part 2: opening and saving a thread while read-ahead writes it in background never lets the stale write win
test('opening and saving a thread while read-ahead writes in background keeps the newer opened copy and notes', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  // Seed another session first so threads.json exists before the concurrent write.
  cache.saveThread(HOST, 'seed', () => ({ savedAt: 1000, thread: makeThread('seed', { updatedAt: 1, text: 'seed' }) }));
  cache.flush();
  await cache.notes(HOST);

  const reading = cache.reading(HOST, 's1');
  const bgWrite = cache.saveReadAhead(
    HOST, 's1', makeThread('s1', { updatedAt: 2, text: 'stale-read-ahead' }), reading, listedSummary('s1', { updatedAt: 2 }),
  );
  await ctrl.started();

  // User opens s1 (newer content) and also saves s2 on the same host, then flushes while background write is running.
  cache.saveThread(HOST, 's1', () => ({ savedAt: 9000, thread: makeThread('s1', { updatedAt: 9, text: 'fresh-opened' }) }));
  cache.saveThread(HOST, 's2', () => ({ savedAt: 9500, thread: makeThread('s2', { updatedAt: 10, text: 'other-opened' }) }));
  cache.flush();

  // Pending saves stay readable while queued.
  assert.equal(threadText(cache, HOST, 's1'), 'fresh-opened');
  assert.equal(threadText(cache, HOST, 's2'), 'other-opened');

  ctrl.release();
  assert.equal(await bgWrite, false);
  const notes = await cache.notes(HOST);
  assert.equal(notes.get('s1')?.updatedAt, 9);
  assert.equal(notes.get('s2')?.updatedAt, 10);

  const reloaded = new DeviceCache(folder, files);
  t.after(() => reloaded.close());
  assert.equal(threadText(reloaded, HOST, 's1'), 'fresh-opened');
  assert.equal(threadText(reloaded, HOST, 's2'), 'other-opened');
  assert.equal((await reloaded.notes(HOST)).get('s1')?.updatedAt, 9);
  assert.equal((await reloaded.notes(HOST)).get('s2')?.updatedAt, 10);
  // Stale 0-<key>.json must not remain alongside the opened timestamped file.
  const threadFiles = jsonFilesUnder(folder).filter((f) => f.includes('threads/'));
  assert.equal(threadFiles.length, 3); // seed, s1, s2
});

// 17. Part 2: removing a host while read-ahead is in flight and reconnecting immediately keeps the new host data
test('removing a host during a background write and reconnecting immediately keeps the new data without stale leftovers', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  const reading = cache.reading(HOST, 'old-s');
  const bgWrite = cache.saveReadAhead(
    HOST, 'old-s', makeThread('old-s', { updatedAt: 1, text: 'old-host-data' }), reading, listedSummary('old-s', { updatedAt: 1 }),
  );
  await ctrl.started();

  // Remove the host, then immediately pair/reconnect the same hostId and save new lists + thread.
  cache.remove(HOST);
  cache.saveLists(HOST, () => ({ savedAt: 8000, sessions: [listedSummary('new-s', { updatedAt: 8 })] }));
  cache.saveThread(HOST, 'new-s', () => ({ savedAt: 8000, thread: makeThread('new-s', { updatedAt: 8, text: 'reconnected-data' }) }));
  cache.flush();

  assert.equal(cache.lists(HOST)?.sessions?.[0]?.id, 'new-s');
  assert.equal(threadText(cache, HOST, 'new-s'), 'reconnected-data');

  ctrl.release();
  assert.equal(await bgWrite, false);
  const notes = await cache.notes(HOST);
  assert.equal(notes.has('old-s'), false);
  assert.equal(notes.get('new-s')?.updatedAt, 8);

  const reloaded = new DeviceCache(folder, files);
  t.after(() => reloaded.close());
  assert.equal(reloaded.lists(HOST)?.sessions?.[0]?.id, 'new-s');
  assert.equal(threadText(reloaded, HOST, 'new-s'), 'reconnected-data');
  assert.equal(reloaded.thread(HOST, 'old-s'), undefined);
});


// 18. Flush freezes snapshots before instance switch, writes non-conflicting saves synchronously, and drains via flushAsync
test('flush freezes pending snapshots before instance switch, writes non-conflicting saves synchronously, and flushAsync drains queued writes', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  // Seed existing old-server lists on disk.
  cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [listedSummary('old-1', { updatedAt: 1 })] }));
  cache.flush();

  // Pause a background read-ahead on HOST.
  const reading = cache.reading(HOST, 'ahead-bg');
  const bgWrite = cache.saveReadAhead(
    HOST, 'ahead-bg', makeThread('ahead-bg', { updatedAt: 2, text: 'ahead' }), reading, listedSummary('ahead-bg', { updatedAt: 2 }),
  );
  await ctrl.started();

  // Mutable AppStore-like in-memory state.
  let liveSessions = [listedSummary('old-1', { updatedAt: 1 }), listedSummary('old-2', { updatedAt: 5 })];
  let liveThreads = { s2: makeThread('s2', { updatedAt: 9, text: 'just-opened' }) };

  cache.saveLists(HOST, () => ({ savedAt: 5000, sessions: liveSessions.slice() }));
  cache.saveThread(HOST, 's2', () => (liveThreads.s2 ? { savedAt: 5000, thread: liveThreads.s2 } : undefined));
  cache.saveThread('other-host', 'o1', () => ({ savedAt: 5000, thread: makeThread('o1', { updatedAt: 3, text: 'other-host-sync' }) }));
  cache.flush();

  // Non-conflicting saves (HOST lists.json and another host's thread) are already on disk synchronously right after flush().
  const rightAfterFlush = new DeviceCache(folder, files);
  t.after(() => rightAfterFlush.close());
  assert.deepEqual(rightAfterFlush.lists(HOST)?.sessions?.map((s) => s.id), ['old-1', 'old-2']);
  assert.equal(threadText(rightAfterFlush, 'other-host', 'o1'), 'other-host-sync');

  // Simulate handleInstanceSwitched immediately clearing AppStore memory right after flush().
  liveSessions = [];
  liveThreads = {};

  const drained = cache.flushAsync();
  ctrl.release();
  await bgWrite;
  await drained;

  const reloaded = new DeviceCache(folder, files);
  t.after(() => reloaded.close());
  assert.deepEqual(reloaded.lists(HOST)?.sessions?.map((s) => s.id), ['old-1', 'old-2']);
  assert.equal(threadText(reloaded, HOST, 's2'), 'just-opened');
});

// 19. flushAsync waits for deferred removeAll and resaved writes before measuring storage size
test('flushAsync waits for deferred removeAll and resaved writes before measuring storage size', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  const reading = cache.reading(HOST, 'ahead-old');
  const bgWrite = cache.saveReadAhead(
    HOST, 'ahead-old', makeThread('ahead-old', { updatedAt: 1, text: 'stale' }), reading, listedSummary('ahead-old', { updatedAt: 1 }),
  );
  await ctrl.started();

  let resavedSessions = [listedSummary('resaved-1', { updatedAt: 6 })];
  cache.removeAll();
  cache.saveLists(HOST, () => ({ savedAt: 6000, sessions: resavedSessions.slice() }));
  cache.saveThread(HOST, 'resaved-1', () => ({ savedAt: 6000, thread: makeThread('resaved-1', { updatedAt: 6, text: 'resaved-body' }) }));

  let flushed = false;
  const flushing = cache.flushAsync().then(() => { flushed = true; });
  // Even clearing mutable memory right after flushAsync() must preserve the deferred lists snapshot.
  resavedSessions = [];
  await Promise.resolve();
  assert.equal(flushed, false);

  ctrl.release();
  await flushing;
  await bgWrite;

  assert.ok(cache.size() > 0);
  const reloaded = new DeviceCache(folder, files);
  t.after(() => reloaded.close());
  assert.deepEqual(reloaded.lists(HOST)?.sessions?.map((s) => s.id), ['resaved-1']);
  assert.equal(threadText(reloaded, HOST, 'resaved-1'), 'resaved-body');
});

// 20. Background task failures and cancellations resolve safely without unhandled rejections
test('background task failures and cancellations return safe fallbacks without unhandled rejections', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const failingBg = {
    async loadNotes() { throw new Error('TaskPool task cancelled by system'); },
    async writeReadAhead() { throw new Error('TaskPool task cancelled by system'); },
    async removeSessions() { throw new Error('TaskPool task cancelled by system'); },
  };
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, failingBg);
  t.after(() => cache.close());

  assert.equal(await cache.notes(HOST), undefined);
  const reading = cache.reading(HOST, 's1');
  assert.equal(
    await cache.saveReadAhead(HOST, 's1', makeThread('s1', { updatedAt: 1 }), reading, listedSummary('s1', { updatedAt: 1 })),
    false,
  );
  cache.removeSessions(HOST, ['s1']);
  await cache.notes(HOST);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(unhandled, []);
});

// 21. Stale read-ahead cleanup after evicting an older session must not resurrect the evicted session
test('stale read-ahead cleanup after evicting an older thread does not resurrect the evicted session', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const limits = { threadsPerHost: 1, threadsAheadPerHost: 1, entriesPerThread: 500, bytesPerThread: 512 * 1024 };
  let pauseNext = false;
  let releaseWrite = null;
  let notifyStarted = null;
  const startedPromise = new Promise((resolve) => { notifyStarted = resolve; });
  const bg = {
    async loadNotes(_h, tf, nf, hid) {
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(files, tf, nf, hid);
    },
    async writeReadAhead(input) {
      if (pauseNext) {
        pauseNext = false;
        notifyStarted?.();
        await new Promise((resolve) => { releaseWrite = resolve; });
      }
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(_h, tf, nf, hid, keys, known) {
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(files, tf, nf, hid, keys, known);
    },
  };
  const cache = new DeviceCache(folder, files, limits, 2000, 10000, bg);
  t.after(() => cache.close());

  // Seed s1 via read-ahead and warm notesCache.
  assert.equal(await readAhead(cache, HOST, 's1', { updatedAt: 1, text: 'ahead-s1' }), true);
  assert.equal((await cache.notes(HOST)).has('s1'), true);

  // Expect only s2 so writing s2 evicts 0-<s1>.json on disk.
  cache.expect(HOST, ['s2']);
  pauseNext = true;
  const reading = cache.reading(HOST, 's2');
  const bgWrite = cache.saveReadAhead(
    HOST, 's2', makeThread('s2', { updatedAt: 2, text: 'ahead-s2' }), reading, listedSummary('s2', { updatedAt: 2 }),
  );
  await startedPromise;

  // User opens s2 and flushes while background write for s2 is running.
  cache.saveThread(HOST, 's2', () => ({ savedAt: 5000, thread: makeThread('s2', { updatedAt: 5, text: 'opened-s2' }) }));
  cache.flush();

  releaseWrite();
  assert.equal(await bgWrite, false);
  const memNotes = await cache.notes(HOST);

  // s1 was evicted from disk and must NOT resurrect in notesCache or threads.json.
  assert.equal(cache.thread(HOST, 's1'), undefined);
  assert.equal(memNotes.has('s1'), false);
  assert.equal(memNotes.get('s2')?.updatedAt, 5);

  const reloaded = new DeviceCache(folder, files, limits);
  t.after(() => reloaded.close());
  const diskNotes = await reloaded.notes(HOST);
  assert.equal(diskNotes.has('s1'), false);
  assert.equal(diskNotes.get('s2')?.updatedAt, 5);
  assert.equal(threadText(reloaded, HOST, 's2'), 'opened-s2');
});

// 22. Stale read-ahead preserves a previously opened cache file on saveThread conflict and deletes it on removeSessions
test('stale read-ahead preserves a previously opened cache file on saveThread conflict and deletes it on removeSessions', async (t) => {
  // Subcase A: saveThread conflict keeps the opened file on disk even if saveThread has not flushed / returns undefined.
  {
    const folder = makeFolder(t);
    const files = diskFiles();
    const ctrl = controllableBg(files);
    const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', { updatedAt: 1, text: 'opened-v1' }) }));
    cache.flush();
    await cache.notes(HOST);

    const reading = cache.reading(HOST, 's1');
    const bgWrite = cache.saveReadAhead(
      HOST, 's1', makeThread('s1', { updatedAt: 2, text: 'ahead-v2' }), reading, listedSummary('s1', { updatedAt: 2 }),
    );
    await ctrl.started();

    // Foreground opens s1 (bumps change) but returns undefined / fails to persist.
    cache.saveThread(HOST, 's1', () => undefined);
    ctrl.release();
    assert.equal(await bgWrite, false);

    const reloaded = new DeviceCache(folder, files);
    t.after(() => reloaded.close());
    assert.notEqual(reloaded.thread(HOST, 's1'), undefined);
  }

  // Subcase B: removeSessions conflict MUST delete the file even if it was previously opened.
  {
    const folder = makeFolder(t);
    const files = diskFiles();
    const ctrl = controllableBg(files);
    const cache = new DeviceCache(folder, files, undefined, 2000, 10000, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 's2', () => ({ savedAt: 1000, thread: makeThread('s2', { updatedAt: 1, text: 'opened-s2' }) }));
    cache.flush();
    await cache.notes(HOST);

    const reading = cache.reading(HOST, 's2');
    const bgWrite = cache.saveReadAhead(
      HOST, 's2', makeThread('s2', { updatedAt: 2, text: 'ahead-s2' }), reading, listedSummary('s2', { updatedAt: 2 }),
    );
    await ctrl.started();

    cache.removeSessions(HOST, ['s2']);
    ctrl.release();
    assert.equal(await bgWrite, false);
    await cache.notes(HOST);

    const reloaded = new DeviceCache(folder, files);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 's2'), undefined);
    assert.equal((await reloaded.notes(HOST)).has('s2'), false);
  }
});

// 23. Debounce timer does not spin at 0ms when background queue runs past longestWait
test('debounce timer does not spin at 0ms when background queue holds past longestWait', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const ctrl = controllableBg(files);
  const cache = new DeviceCache(folder, files, undefined, 10, 20, ctrl.bg);
  t.after(() => cache.close());

  const reading = cache.reading(HOST, 'slow-bg');
  const bgWrite = cache.saveReadAhead(
    HOST, 'slow-bg', makeThread('slow-bg', { updatedAt: 1, text: 'bg' }), reading, listedSummary('slow-bg', { updatedAt: 1 }),
  );
  await ctrl.started();

  const realSetTimeout = globalThis.setTimeout;
  let scheduledCount = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    scheduledCount++;
    return realSetTimeout(fn, ms, ...args);
  });

  cache.saveThread(HOST, 's1', () => ({ savedAt: 5000, thread: makeThread('s1', { updatedAt: 5, text: 'pending-s1' }) }));

  // Wait 80ms (> longestWait = 20ms) while background work still holds the queue.
  await new Promise((resolve) => realSetTimeout(resolve, 80));
  assert.equal(scheduledCount, 1, 'debounce timer must not re-arm in a 0ms spin loop');

  ctrl.release();
  await bgWrite;
  await cache.notes(HOST);
  assert.equal(threadText(cache, HOST, 's1'), 'pending-s1');
});

test('usage caches only daily numbers, restores before the new answer and retires old owners and writes', async t => {
  const { UsageFeed } = await import('../main/ets/state/UsageFeed.ts');
  const { setCryptoPrimitives } = await import('@yuyu/kit');
  const { createHash } = await import('node:crypto');
  const { setImmediate: settle } = await import('node:timers/promises');
  const crypto = { sha256: async bytes => createHash('sha256').update(bytes).digest() };
  const previous = setCryptoPrimitives(crypto);
  t.after(() => setCryptoPrimitives(previous));
  const folder = makeFolder(t);
  const files = diskFiles();
  const host = { id: 'private-id', name: 'private-host', online: true };
  const now = new Date(2026, 11, 29, 11).getTime();
  const make = (owner = 'private-owner') => {
    const cache = new DeviceCache(folder, files);
    cache.selectUsageOwner(owner);
    return cache;
  };
  const open = (cache, amount, time = now, days = 1) => {
    let state;
    const feed = new UsageFeed(async (id, method, params) => {
      if (method !== 'usage.summary') return null;
      const agentId = 'private-agent';
      const row = { day: params.dayStarts.length - 2, agentId, input: await amount, cost: 7,
        currencies: [{ currency: 'EUR', cost: 7 }] };
      return { days: [row, { ...row, agentId: 'other', input: 3 }], models: [{ ...row, model: 'private-model' }],
        projects: [{ ...row, project: '/secret' }], sources: {}, agents: [agentId], pricesAsOf: '', first: params.from };
    }, next => { state = next; }, undefined, () => time, cache);
    feed.setRange({ kind: 'days', days });
    feed.open([host]);
    t.after(() => feed.close());
    return { feed, state: () => state };
  };
  const cache = make();
  const first = open(cache, 27, now, 30);
  await settle();
  const file = cache.usageFile(host.id);
  const saved = await file.read();
  assert.match(saved, /^[0-9.,[\]\-]+$/);
  first.feed.setScope('kettu');
  await settle();
  assert.equal(await file.read(), saved);
  first.feed.close();

  setCryptoPrimitives({ sha256: async () => { throw Error('temporarily unavailable'); } });
  const next = make();
  await settle();
  assert.equal(await next.usageFile(host.id).read(), undefined);
  setCryptoPrimitives(crypto);
  next.selectUsageOwner('private-owner');
  assert.equal(await next.usageFile(host.id).read(), saved);
  const gate = Promise.withResolvers();
  const otherRange = open(next, gate.promise, now + 60000, 7);
  await settle();
  assert.equal(otherRange.state().page, null, 'a 30-day reading cannot stand in for seven days');
  otherRange.feed.updateHosts([{ ...host, online: false }]);
  otherRange.feed.setRange({ kind: 'days', days: 30 });
  await settle();
  assert.equal(otherRange.state().page?.summary.days[0].parts.input, 30, 'selecting the saved dates works offline');
  otherRange.feed.setRange({ kind: 'days', days: 1 });
  assert.equal(otherRange.state().page, null);
  otherRange.feed.close();
  const fresh = open(next, gate.promise, now + 60000, 30);
  await settle();
  assert.equal(fresh.state().hosts[0].readAt, now);
  assert.equal(fresh.state().page.cached, true);
  assert.equal(fresh.state().page.summary.days[0].parts.input, 30);
  assert.equal(fresh.state().page.summary.days[0].parts.cost, null);
  assert.deepEqual(fresh.state().page.summary.agents, []);
  gate.resolve(50);
  await settle();
  assert.equal(fresh.state().page.cached, false);
  assert.equal(fresh.state().page.summary.days[0].parts.input, 50);
  fresh.feed.close();

  const missing = Promise.withResolvers();
  const tomorrow = open(next, missing.promise, now + 86400000);
  await settle();
  assert.equal(tomorrow.state().page, null);
  tomorrow.feed.close();
  for (const text of ['[', '[[999]]', '[[1,1],[-1]]']) {
    await file.write(text);
    const invalid = open(next, missing.promise);
    await settle();
    assert.equal(invalid.state().page, null);
    invalid.feed.close();
  }
  for (const reset of [() => next.remove(host.id), () => next.removeAll(), () => next.selectUsageOwner('signed out')]) {
    const old = next.usageFile(host.id);
    await old.write(saved);
    assert.equal(await old.read(), saved);
    const pending = Promise.withResolvers();
    const reading = open(next, pending.promise);
    await settle();
    reset();
    pending.resolve(999);
    await settle();
    reading.feed.close();
    assert.equal(await next.usageFile(host.id).read(), undefined);
    assert.equal(files.size(folder), 0);
  }
});
