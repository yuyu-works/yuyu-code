// Mirrors apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/DeviceCacheTests.swift one-for-one,
// plus HarmonyOS background-task offloading checks for DeviceCache.

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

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

  const next = new DeviceCache(folder, diskFiles(), limits);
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
