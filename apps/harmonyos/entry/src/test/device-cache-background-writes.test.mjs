// Verifies off-UI-thread background timer writes for DeviceCache and DeviceCacheStore:
// ordering, flush-on-background/exit, mid-write session deletion and host/account removal,
// in-flight read visibility, TaskPool wiring, and 500-sequence equivalence against sync writes.

import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import {
  DeviceCache,
  loadNotesFromFiles,
  removeSessionsFromFiles,
  writeFileToFiles,
  writeOpenedThreadToFiles,
  writeReadAheadToFiles,
} from '../main/ets/state/DeviceCache.ts';
import { PictureStore, PICTURE_CACHE_BYTES, removePictures } from '../main/ets/state/PictureCache.ts';

/** Pure in-memory fake CacheFileOps with write/fsync call counters. */
function makeFakeFiles() {
  const store = new Map();
  const calls = [];
  const norm = (p) => p.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  const ops = {
    store,
    calls,
    exists(path) {
      const n = norm(path);
      calls.push({ op: 'exists', path: n });
      if (store.has(n)) return true;
      const prefix = n + '/';
      for (const k of store.keys()) {
        if (k.startsWith(prefix)) return true;
      }
      return false;
    },
    read(path) {
      const n = norm(path);
      calls.push({ op: 'read', path: n });
      return store.get(n);
    },
    write(path, text) {
      const n = norm(path);
      calls.push({ op: 'write', path: n, bytes: Buffer.byteLength(text, 'utf8') });
      store.set(n, text);
    },
    remove(path, recursive) {
      const n = norm(path);
      calls.push({ op: 'remove', path: n, recursive });
      store.delete(n);
      if (recursive) {
        const prefix = n + '/';
        for (const k of Array.from(store.keys())) {
          if (k.startsWith(prefix)) store.delete(k);
        }
      }
    },
    list(path) {
      const n = norm(path);
      calls.push({ op: 'list', path: n });
      const prefix = n + '/';
      const children = new Set();
      for (const k of store.keys()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        const slash = rest.indexOf('/');
        children.add(slash >= 0 ? prefix + rest.slice(0, slash) : k);
      }
      return Array.from(children);
    },
    size(path) {
      const n = norm(path);
      calls.push({ op: 'size', path: n });
      if (store.has(n)) return Buffer.byteLength(store.get(n), 'utf8');
      const prefix = n + '/';
      let total = 0;
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) total += Buffer.byteLength(v, 'utf8');
      }
      return total;
    },
    clearCalls() {
      calls.length = 0;
    },
    jsonPaths() {
      return Array.from(store.keys()).filter((k) => k.endsWith('.json')).sort();
    },
  };
  return ops;
}

/** Wraps fake files so foreground calls are tracked separately from background calls. */
function makeTrackedForeground(baseFiles) {
  const fgCalls = [];
  const fg = {
    fgCalls,
    exists(p) { fgCalls.push({ op: 'exists', path: p }); return baseFiles.exists(p); },
    read(p) { fgCalls.push({ op: 'read', path: p }); return baseFiles.read(p); },
    write(p, text) { fgCalls.push({ op: 'write', path: p }); return baseFiles.write(p, text); },
    remove(p, r) { fgCalls.push({ op: 'remove', path: p, recursive: r }); return baseFiles.remove(p, r); },
    list(p) { fgCalls.push({ op: 'list', path: p }); return baseFiles.list(p); },
    size(p) { fgCalls.push({ op: 'size', path: p }); return baseFiles.size(p); },
    clearFgCalls() { fgCalls.length = 0; },
  };
  return fg;
}

/** Controllable async background ops that can pause any task until explicitly released. */
function makeControllableBg(files, opts = {}) {
  let pauseAll = opts.pauseAll === true;
  const paused = [];
  const log = [];
  const waiters = [];

  const notify = () => {
    while (waiters.length > 0 && paused.length > 0) {
      const resolve = waiters.shift();
      resolve(paused[0]);
    }
  };

  const gate = async (kind, input) => {
    log.push({ kind, input });
    if (!pauseAll) return;
    let release;
    const p = new Promise((resolve) => { release = resolve; });
    paused.push({ kind, input, release });
    notify();
    await p;
  };

  const bg = {
    async loadNotes(_hostFolder, threadsFolder, notesFile, hostId) {
      await gate('loadNotes', { threadsFolder, notesFile, hostId });
      return loadNotesFromFiles(files, threadsFolder, notesFile, hostId);
    },
    async writeReadAhead(input) {
      await gate('writeReadAhead', input);
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(_hostFolder, threadsFolder, notesFile, hostId, keys, knownNotes) {
      await gate('removeSessions', { threadsFolder, notesFile, hostId, keys });
      return removeSessionsFromFiles(files, threadsFolder, notesFile, hostId, keys, knownNotes);
    },
    async writeOpenedThread(input) {
      await gate('writeOpenedThread', input);
      return writeOpenedThreadToFiles(files, input);
    },
    async writeFile(input) {
      await gate('writeFile', input);
      return writeFileToFiles(files, input);
    },
  };

  return {
    bg,
    log,
    paused,
    setPause(value) { pauseAll = value; },
    waitForPaused() {
      if (paused.length > 0) return Promise.resolve(paused[0]);
      return new Promise((resolve) => { waiters.push(resolve); });
    },
    releaseNext() {
      const item = paused.shift();
      assert.ok(item, 'expected a paused background task to release');
      item.release();
      return item;
    },
    releaseAll() {
      pauseAll = false;
      while (paused.length > 0) {
        paused.shift().release();
      }
    },
  };
}

function makeSummary(id, updatedAt = 1) {
  return {
    id,
    hostId: 'mac',
    hostName: 'Mac',
    title: 'Title ' + id,
    projectName: 'demo',
    projectPath: '/demo',
    agentId: 'codex',
    agentName: 'Codex',
    model: 'gpt-5',
    effort: 'medium',
    permissionMode: 'default',
    phase: 'idle',
    status: 'ready',
    attention: 'none',
    pendingRequestCount: 0,
    contextPercent: 0,
    updatedAt,
    unread: false,
    origin: 'user',
  };
}

function makeThread(id, text, updatedAt = 1, hostPrefix = 'mac') {
  return {
    sessionId: `${hostPrefix}/${id}`,
    title: 'Title ' + id,
    agentId: 'codex',
    projectPath: '/demo',
    status: 'ready',
    updatedAt,
    origin: 'user',
    entries: [{ id: 'e:1', kind: 'user', text }],
    queuedMessages: [],
  };
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const HOST = 'mac';
const ROOT = '/fake-cache';

test('timer save offloads disk write and fsync off foreground files while keeping JSON.stringify on caller thread', async (t) => {
  const disk = makeFakeFiles();
  const fg = makeTrackedForeground(disk);
  const ctrl = makeControllableBg(disk, { pauseAll: false });
  const cache = new DeviceCache(ROOT, fg, undefined, 15, 30, ctrl.bg);
  t.after(() => cache.close());

  cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('s1', 10)] }));
  cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'hello-timer', 10) }));
  cache.saveProjectTree(HOST, 'owner', '/demo', { paths: ['a.ts'], truncated: false }, new Map());

  await waitMs(40);
  await cache.flushAsync();

  // Zero foreground disk operations during timer-driven saves.
  assert.equal(fg.fgCalls.length, 0);
  assert.deepEqual(
    ctrl.log.map((e) => e.kind).sort(),
    ['writeFile', 'writeFile', 'writeOpenedThread'],
  );

  // Payloads were already JSON-serialized on the caller thread before hitting background ops.
  const threadOp = ctrl.log.find((e) => e.kind === 'writeOpenedThread');
  assert.equal(typeof threadOp.input.payload, 'string');
  const parsedThread = JSON.parse(threadOp.input.payload);
  assert.equal(parsedThread.version, 1);
  assert.equal(parsedThread.content.thread.entries[0].text, 'hello-timer');

  const listsOp = ctrl.log.find((e) => e.kind === 'writeFile' && e.input.path.endsWith('/lists.json'));
  assert.equal(typeof listsOp.input.payload, 'string');
  assert.equal(JSON.parse(listsOp.input.payload).content.sessions[0].id, 's1');

  // Persisted state is readable by a fresh cache instance.
  const reloaded = new DeviceCache(ROOT, disk);
  t.after(() => reloaded.close());
  assert.equal(reloaded.thread(HOST, 's1')?.thread.entries[0].text, 'hello-timer');
  assert.equal(reloaded.lists(HOST)?.sessions[0].id, 's1');
  assert.deepEqual(reloaded.projectTree(HOST, 'owner', '/demo')?.list.paths, ['a.ts']);
  assert.equal((await reloaded.notes(HOST)).get('s1')?.updatedAt, 10);
});

test('same-file ordering: newer timer or flush writes never get overwritten by an earlier in-flight write', async (t) => {
  const disk = makeFakeFiles();
  const fg = makeTrackedForeground(disk);
  const ctrl = makeControllableBg(disk, { pauseAll: true });
  const cache = new DeviceCache(ROOT, fg, undefined, 15, 30, ctrl.bg);
  t.after(() => cache.close());

  // 1. Trigger v1 via timer and pause it inside writeOpenedThread and writeFile.
  cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'v1', 1) }));
  cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('v1', 1)] }));

  const firstPaused = await ctrl.waitForPaused();
  assert.ok(firstPaused.kind === 'writeOpenedThread' || firstPaused.kind === 'writeFile');

  // In-flight reads immediately see v1 before disk write completes.
  assert.equal(cache.thread(HOST, 's1')?.thread.entries[0].text, 'v1');
  assert.equal(cache.lists(HOST)?.sessions[0].id, 'v1');

  // 2. While v1 is paused in flight, v2 arrives and its timer fires, then v3 arrives and flushes.
  cache.saveThread(HOST, 's1', () => ({ savedAt: 2000, thread: makeThread('s1', 'v2', 2) }));
  cache.saveLists(HOST, () => ({ savedAt: 2000, sessions: [makeSummary('v2', 2)] }));
  await waitMs(40); // v2 timer enqueues behind v1

  cache.saveThread(HOST, 's1', () => ({ savedAt: 3000, thread: makeThread('s1', 'v3', 3) }));
  cache.saveLists(HOST, () => ({ savedAt: 3000, sessions: [makeSummary('v3', 3)] }));

  // Latest pending snapshot is visible immediately.
  assert.equal(cache.thread(HOST, 's1')?.thread.entries[0].text, 'v3');
  assert.equal(cache.lists(HOST)?.sessions[0].id, 'v3');

  const drained = cache.flushAsync();
  // Release all paused tasks in FIFO order.
  ctrl.releaseAll();
  await drained;

  // Verify v3 won on disk, notes match v3, and no stale timestamp files for s1 remain.
  const reloaded = new DeviceCache(ROOT, disk);
  t.after(() => reloaded.close());
  assert.equal(reloaded.thread(HOST, 's1')?.thread.entries[0].text, 'v3');
  assert.equal(reloaded.lists(HOST)?.sessions[0].id, 'v3');
  assert.equal((await reloaded.notes(HOST)).get('s1')?.updatedAt, 3);
  const threadFiles = disk.jsonPaths().filter((p) => p.includes('/threads/'));
  assert.equal(threadFiles.length, 1);

  // Confirm v2 (which was superseded before starting on the queue) was skipped cleanly.
  const threadPayloads = ctrl.log
    .filter((e) => e.kind === 'writeOpenedThread')
    .map((e) => JSON.parse(e.input.payload).content.thread.entries[0].text);
  assert.deepEqual(threadPayloads, ['v1']);
});

test('flush on backgrounding or exit writes synchronously when idle and chains cleanly behind in-flight writes', async (t) => {
  const disk = makeFakeFiles();
  const fg = makeTrackedForeground(disk);
  const ctrl = makeControllableBg(disk, { pauseAll: true });
  const cache = new DeviceCache(ROOT, fg, undefined, 2000, 10000, ctrl.bg);
  t.after(() => cache.close());

  // Idle flush: writes synchronously on the spot without background ops.
  cache.saveThread(HOST, 'sync-s', () => ({ savedAt: 1000, thread: makeThread('sync-s', 'sync-body', 1) }));
  cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('sync-s', 1)] }));
  cache.saveProjectTree(HOST, 'owner', '/demo', { paths: ['sync.ts'], truncated: false }, new Map());
  cache.flush();

  assert.equal(ctrl.log.length, 0);
  assert.ok(fg.fgCalls.some((c) => c.op === 'write' && c.path.endsWith('/lists.json')));
  const immediateReload = new DeviceCache(ROOT, disk);
  t.after(() => immediateReload.close());
  assert.equal(immediateReload.thread(HOST, 'sync-s')?.thread.entries[0].text, 'sync-body');
  assert.equal(immediateReload.lists(HOST)?.sessions[0].id, 'sync-s');
  assert.deepEqual(immediateReload.projectTree(HOST, 'owner', '/demo')?.list.paths, ['sync.ts']);

  // Now start a background timer write on HOST, then mutate HOST + OTHER_HOST and call flush().
  const shortCache = new DeviceCache(ROOT, fg, undefined, 15, 30, ctrl.bg);
  t.after(() => shortCache.close());
  shortCache.saveThread(HOST, 'bg-s', () => ({ savedAt: 2000, thread: makeThread('bg-s', 'bg-v1', 2) }));
  await ctrl.waitForPaused();

  let mutableText = 'flushed-v2';
  shortCache.saveThread(HOST, 'bg-s', () => ({ savedAt: 3000, thread: makeThread('bg-s', mutableText, 3) }));
  shortCache.saveThread('other', 'o1', () => ({ savedAt: 3000, thread: makeThread('o1', 'other-sync', 3, 'other') }));
  const flushDone = shortCache.flushAsync();
  // Clearing caller memory right after flush must preserve frozen snapshot.
  mutableText = 'MUTATED-AFTER-FLUSH';

  // Non-conflicting host ('other') already landed synchronously on disk.
  const checkOther = new DeviceCache(ROOT, disk);
  t.after(() => checkOther.close());
  assert.equal(checkOther.thread('other', 'o1')?.thread.entries[0].text, 'other-sync');

  // Even if another save arrives and its timer fires before bg-v1 completes,
  // flushDone must NOT resolve before flushed-v2 is written.
  shortCache.saveThread(HOST, 'another-s', () => ({ savedAt: 4000, thread: makeThread('another-s', 'later-s', 4) }));
  await waitMs(40);
  ctrl.releaseAll();
  await flushDone;

  const afterFlush = new DeviceCache(ROOT, disk);
  t.after(() => afterFlush.close());
  assert.equal(afterFlush.thread(HOST, 'bg-s')?.thread.entries[0].text, 'flushed-v2');
  await shortCache.flushAsync();
  assert.equal(new DeviceCache(ROOT, disk).thread(HOST, 'another-s')?.thread.entries[0].text, 'later-s');
});

test('deleting a session while its timer write is in flight never brings it back, and re-creating keeps only the new copy', async (t) => {
  // Subcase A: delete while in flight -> stays deleted.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'keep', () => ({ savedAt: 500, thread: makeThread('keep', 'stay', 1) }));
    cache.flush();

    cache.saveThread(HOST, 'victim', () => ({ savedAt: 1000, thread: makeThread('victim', 'doom', 2) }));
    await ctrl.waitForPaused();
    assert.equal(cache.thread(HOST, 'victim')?.thread.entries[0].text, 'doom');

    cache.removeSessions(HOST, ['victim']);
    assert.equal(cache.thread(HOST, 'victim'), undefined);

    ctrl.releaseAll();
    await cache.flushAsync();

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 'victim'), undefined);
    assert.equal(reloaded.thread(HOST, 'keep')?.thread.entries[0].text, 'stay');
    const notes = await reloaded.notes(HOST);
    assert.equal(notes.has('victim'), false);
    assert.equal(notes.has('keep'), true);
  }

  // Subcase B: delete while in flight, then immediately re-create same session -> only v2 survives.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'old-v1', 1) }));
    await ctrl.waitForPaused();

    cache.removeSessions(HOST, ['s1']);
    cache.saveThread(HOST, 's1', () => ({ savedAt: 2000, thread: makeThread('s1', 'reborn-v2', 2) }));
    cache.flush();

    ctrl.releaseAll();
    await cache.flushAsync();

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 's1')?.thread.entries[0].text, 'reborn-v2');
    assert.equal((await reloaded.notes(HOST)).get('s1')?.updatedAt, 2);
  }
});

test('removing host, clearing all, or switching account mid-write never resurrects old threads or lists', async (t) => {
  // Subcase A: remove(HOST) while thread + lists are in flight -> host folder completely empty.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'old-s', () => ({ savedAt: 1000, thread: makeThread('old-s', 'stale', 1) }));
    cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('old-s', 1)] }));
    await ctrl.waitForPaused();

    cache.remove(HOST);
    assert.equal(cache.thread(HOST, 'old-s'), undefined);
    assert.equal(cache.lists(HOST), undefined);

    ctrl.releaseAll();
    await cache.flushAsync();

    assert.deepEqual(disk.jsonPaths(), []);
    assert.equal((await cache.notes(HOST)).size, 0);
  }

  // Subcase B: remove(HOST) then immediately reconnect same HOST and save new data -> only new data survives.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'old-s', () => ({ savedAt: 1000, thread: makeThread('old-s', 'old-acct', 1) }));
    cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('old-s', 1)] }));
    await ctrl.waitForPaused();

    cache.remove(HOST);
    cache.saveThread(HOST, 'new-s', () => ({ savedAt: 2000, thread: makeThread('new-s', 'new-acct', 2) }));
    cache.saveLists(HOST, () => ({ savedAt: 2000, sessions: [makeSummary('new-s', 2)] }));
    cache.flush();

    ctrl.releaseAll();
    await cache.flushAsync();

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 'old-s'), undefined);
    assert.equal(reloaded.thread(HOST, 'new-s')?.thread.entries[0].text, 'new-acct');
    assert.deepEqual(reloaded.lists(HOST)?.sessions.map((s) => s.id), ['new-s']);
  }

  // Subcase C: removeAll() mid-write -> entire cache folder completely empty.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'wipe-me', 1) }));
    cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('s1', 1)] }));
    cache.saveProjectTree(HOST, 'owner', '/demo', { paths: ['wipe.ts'], truncated: false }, new Map());
    await ctrl.waitForPaused();

    cache.removeAll();
    assert.equal(cache.thread(HOST, 's1'), undefined);
    assert.equal(cache.lists(HOST), undefined);
    assert.equal(cache.projectTree(HOST, 'owner', '/demo'), undefined);

    ctrl.releaseAll();
    await cache.flushAsync();

    assert.deepEqual(disk.jsonPaths(), []);
  }

  // Subcase D: retire() (instance switch) drains in-flight + pending writes, then rejects further writes.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    const cache = new DeviceCache(ROOT, disk, undefined, 15, 30, ctrl.bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'v1', 1) }));
    await ctrl.waitForPaused();
    cache.saveThread(HOST, 's1', () => ({ savedAt: 2000, thread: makeThread('s1', 'v2-on-retire', 2) }));

    const retiring = cache.retire();
    ctrl.releaseAll();
    await retiring;

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 's1')?.thread.entries[0].text, 'v2-on-retire');

    // Removing folder after retire and attempting saves must never recreate it.
    disk.remove(ROOT, true);
    cache.saveThread(HOST, 's2', () => ({ savedAt: 3000, thread: makeThread('s2', 'ignored', 3) }));
    await cache.flushAsync();
    assert.deepEqual(disk.jsonPaths(), []);
  }
});

test('DeviceCacheStore routes timer writes through TaskPool with atomic tmp + fsync + rename', async (t) => {
  const disk = makeFakeFiles();
  const fsyncPaths = [];
  const renameLog = [];
  const taskpoolCalls = [];
  const openFds = new Map();
  let nextFd = 1;

  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4, READ_ONLY: 8 },
    accessSync(p) { return disk.exists(p); },
    mkdirSync() {},
    readTextSync(p) {
      const v = disk.read(p);
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
    openSync(p) {
      const fd = nextFd++;
      openFds.set(fd, { path: p, buf: '' });
      return { fd };
    },
    writeSync(fd, text) {
      const rec = openFds.get(fd);
      rec.buf += text;
      disk.write(rec.path, rec.buf);
      return Buffer.byteLength(text, 'utf8');
    },
    fsyncSync(fd) {
      fsyncPaths.push(openFds.get(fd).path);
    },
    closeSync(file) {
      openFds.delete(file.fd);
    },
    renameSync(from, to) {
      renameLog.push({ from, to });
      const data = disk.read(from);
      disk.write(to, data);
      disk.remove(from, false);
    },
    unlinkSync(p) { disk.remove(p, false); },
    rmdirSync(p) { disk.remove(p, true); },
    statSync(p) {
      return { isDirectory: () => !disk.store.has(p), size: disk.size(p) };
    },
    listFileSync(dir) {
      const prefix = dir.endsWith('/') ? dir : dir + '/';
      return disk.list(dir).map((p) => p.slice(prefix.length));
    },
  };
  const taskpool = {
    async execute(fn, ...args) {
      taskpoolCalls.push(fn.name);
      return fn(...args);
    },
  };

  const storage = load('state/DeviceCacheStore.ets', {
    fileIo,
    taskpool,
    util: { Base64Helper: class {} },
    DeviceCache,
    loadNotesFromFiles,
    removeSessionsFromFiles,
    writeFileToFiles,
    writeOpenedThreadToFiles,
    writeReadAheadToFiles,
    PictureStore,
    PICTURE_CACHE_BYTES,
    removePictures,
  });

  storage.initializeDeviceCache('/store-root');
  const cache = storage.deviceCache();
  t.after(() => cache.close());

  cache.saveThread(HOST, 'tp-1', () => ({ savedAt: 5000, thread: makeThread('tp-1', 'taskpool-body', 5) }));
  cache.saveLists(HOST, () => ({ savedAt: 5000, sessions: [makeSummary('tp-1', 5)] }));

  // Trigger the internal timer path directly without waiting 2000ms.
  cache.writePending(true);
  await cache.flushAsync();

  assert.ok(taskpoolCalls.includes('runWriteOpenedThreadTask'));
  assert.ok(taskpoolCalls.includes('runWriteFileTask'));
  assert.ok(fsyncPaths.length >= 3); // thread file + threads.json + lists.json
  assert.ok(fsyncPaths.every((p) => p.endsWith('.tmp')));
  assert.equal(renameLog.length, fsyncPaths.length);
  assert.equal(cache.thread(HOST, 'tp-1')?.thread.entries[0].text, 'taskpool-body');
  assert.equal(cache.lists(HOST)?.sessions[0].id, 'tp-1');
});

test('500 seeded random operation sequences produce identical persisted state between background-offloaded and legacy sync writes', async () => {
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const rand = mulberry32(0x5eed0006);
  const hosts = ['h1', 'h2'];
  const sessions = ['s1', 's2', 's3', 's4'];
  const limits = { threadsPerHost: 2, threadsAheadPerHost: 2, entriesPerThread: 50, bytesPerThread: 64 * 1024 };

  // Part A: 500 quiescent timer-tick sequences — exact byte-for-byte state parity against sync legacy DeviceCache.
  for (let trial = 0; trial < 500; trial++) {
    const legacyFiles = makeFakeFiles();
    const newFiles = makeFakeFiles();
    const legacyBg = {
      async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(legacyFiles, tf, nf, hid); },
      async writeReadAhead(input) { return writeReadAheadToFiles(legacyFiles, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(legacyFiles, tf, nf, hid, keys, known); },
    };
    const newBg = {
      async loadNotes(_h, tf, nf, hid) { await Promise.resolve(); return loadNotesFromFiles(newFiles, tf, nf, hid); },
      async writeReadAhead(input) { await Promise.resolve(); return writeReadAheadToFiles(newFiles, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { await Promise.resolve(); return removeSessionsFromFiles(newFiles, tf, nf, hid, keys, known); },
      async writeOpenedThread(input) { await Promise.resolve(); return writeOpenedThreadToFiles(newFiles, input); },
      async writeFile(input) { await Promise.resolve(); return writeFileToFiles(newFiles, input); },
    };

    const legacy = new DeviceCache('/c', legacyFiles, limits, 60_000, 120_000, legacyBg);
    const next = new DeviceCache('/c', newFiles, limits, 60_000, 120_000, newBg);

    let clock = 1000;
    const steps = 8 + Math.floor(rand() * 14);
    for (let step = 0; step < steps; step++) {
      clock += 100;
      const op = rand();
      const host = hosts[Math.floor(rand() * hosts.length)];
      const sid = sessions[Math.floor(rand() * sessions.length)];
      const savedAt = clock;
      const updatedAt = step + 1;

      if (op < 0.34) {
        const text = `t${trial}-s${step}-${sid}`;
        legacy.saveThread(host, sid, () => ({ savedAt, thread: makeThread(sid, text, updatedAt, host) }));
        next.saveThread(host, sid, () => ({ savedAt, thread: makeThread(sid, text, updatedAt, host) }));
      } else if (op < 0.50) {
        const list = [makeSummary(sid, updatedAt)];
        legacy.saveLists(host, () => ({ savedAt, sessions: list }));
        next.saveLists(host, () => ({ savedAt, sessions: list }));
      } else if (op < 0.62) {
        const proj = `/p${Math.floor(rand() * 3)}`;
        const tree = { paths: [`${step}.ts`], truncated: false };
        legacy.saveProjectTree(host, 'own', proj, tree, new Map());
        next.saveProjectTree(host, 'own', proj, tree, new Map());
      } else if (op < 0.76) {
        legacy.writePending(true);
        next.writePending(true);
        await legacy.queue;
        await next.queue;
      } else if (op < 0.84) {
        legacy.flush();
        next.flush();
        await legacy.queue;
        await next.queue;
      } else if (op < 0.92) {
        legacy.removeSessions(host, [sid]);
        next.removeSessions(host, [sid]);
        await legacy.queue;
        await next.queue;
      } else if (op < 0.97) {
        legacy.remove(host);
        next.remove(host);
        await legacy.queue;
        await next.queue;
      } else {
        legacy.removeAll();
        next.removeAll();
        await legacy.queue;
        await next.queue;
      }
    }

    await legacy.flushAsync();
    await next.flushAsync();
    legacy.close();
    next.close();

    const legacyDisk = new DeviceCache('/c', legacyFiles, limits);
    const nextDisk = new DeviceCache('/c', newFiles, limits);
    for (const host of hosts) {
      assert.deepEqual(nextDisk.lists(host), legacyDisk.lists(host), `trial ${trial} lists(${host})`);
      for (const sid of sessions) {
        assert.deepEqual(nextDisk.thread(host, sid), legacyDisk.thread(host, sid), `trial ${trial} thread(${host}, ${sid})`);
      }
      for (let p = 0; p < 3; p++) {
        const proj = `/p${p}`;
        const lt = legacyDisk.projectTree(host, 'own', proj);
        const nt = nextDisk.projectTree(host, 'own', proj);
        assert.deepEqual(nt?.list, lt?.list, `trial ${trial} projectTree(${host}, ${proj})`);
      }
      assert.deepEqual(await nextDisk.notes(host), await legacyDisk.notes(host), `trial ${trial} notes(${host})`);
    }
    legacyDisk.close();
    nextDisk.close();
  }

  // Part B: 500 concurrent racy sequences without waiting between steps — verifies no stale overwrite,
  // no resurrected deleted session/host, consistent notes, and exact lists/projectTree parity.
  const randRace = mulberry32(0x5eed0066);
  for (let trial = 0; trial < 500; trial++) {
    const newFiles = makeFakeFiles();
    const newBg = {
      async loadNotes(_h, tf, nf, hid) { await Promise.resolve(); return loadNotesFromFiles(newFiles, tf, nf, hid); },
      async writeReadAhead(input) { await Promise.resolve(); return writeReadAheadToFiles(newFiles, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { await Promise.resolve(); return removeSessionsFromFiles(newFiles, tf, nf, hid, keys, known); },
      async writeOpenedThread(input) { await Promise.resolve(); return writeOpenedThreadToFiles(newFiles, input); },
      async writeFile(input) { await Promise.resolve(); return writeFileToFiles(newFiles, input); },
    };
    const cache = new DeviceCache('/c', newFiles, limits, 60_000, 120_000, newBg);

    // Track logical model of live state for invariant checks.
    const liveLists = new Map();
    const liveThreads = new Map(); // `${host}/${sid}` -> { savedAt, text, updatedAt }
    const deletedThreads = new Set(); // `${host}/${sid}` deleted and not re-saved
    let clock = 1000;
    const steps = 8 + Math.floor(randRace() * 14);
    for (let step = 0; step < steps; step++) {
      clock += 100;
      const op = randRace();
      const host = hosts[Math.floor(randRace() * hosts.length)];
      const sid = sessions[Math.floor(randRace() * sessions.length)];
      const savedAt = clock;
      const updatedAt = step + 1;
      const key = `${host}/${sid}`;

      if (op < 0.36) {
        const text = `r${trial}-s${step}-${sid}`;
        cache.saveThread(host, sid, () => ({ savedAt, thread: makeThread(sid, text, updatedAt, host) }));
        liveThreads.set(key, { savedAt, text, updatedAt });
        deletedThreads.delete(key);
      } else if (op < 0.52) {
        const list = [makeSummary(sid, updatedAt)];
        cache.saveLists(host, () => ({ savedAt, sessions: list }));
        liveLists.set(host, { savedAt, id: sid, updatedAt });
      } else if (op < 0.72) {
        cache.writePending(true);
      } else if (op < 0.82) {
        cache.flush();
      } else if (op < 0.92) {
        cache.removeSessions(host, [sid]);
        liveThreads.delete(key);
        deletedThreads.add(key);
      } else if (op < 0.97) {
        cache.remove(host);
        liveLists.delete(host);
        for (const s of sessions) {
          liveThreads.delete(`${host}/${s}`);
          deletedThreads.add(`${host}/${s}`);
        }
      } else {
        cache.removeAll();
        liveLists.clear();
        liveThreads.clear();
        for (const h of hosts) for (const s of sessions) deletedThreads.add(`${h}/${s}`);
      }
    }

    await cache.flushAsync();
    cache.close();

    const disk = new DeviceCache('/c', newFiles, limits);
    for (const host of hosts) {
      const expectedList = liveLists.get(host);
      const actualList = disk.lists(host);
      if (expectedList === undefined) {
        assert.equal(actualList, undefined, `race trial ${trial} lists(${host}) resurrected`);
      } else {
        assert.equal(actualList?.savedAt, expectedList.savedAt, `race trial ${trial} lists(${host}) stale`);
        assert.equal(actualList?.sessions?.[0]?.id, expectedList.id);
      }
      const notes = await disk.notes(host);
      const liveForHost = sessions
        .filter((s) => liveThreads.has(`${host}/${s}`))
        .sort((a, b) => liveThreads.get(`${host}/${b}`).savedAt - liveThreads.get(`${host}/${a}`).savedAt);
      const mustSurvive = new Set(liveForHost.slice(0, limits.threadsPerHost));
      for (const sid of sessions) {
        const key = `${host}/${sid}`;
        const actual = disk.thread(host, sid);
        if (deletedThreads.has(key)) {
          assert.equal(actual, undefined, `race trial ${trial} deleted thread(${key}) resurrected`);
          assert.equal(notes.has(sid), false, `race trial ${trial} deleted note(${key}) resurrected`);
        } else if (mustSurvive.has(sid)) {
          const exp = liveThreads.get(key);
          assert.equal(actual?.savedAt, exp.savedAt, `race trial ${trial} thread(${key}) overwritten by stale write`);
          assert.equal(actual?.thread?.entries?.[0]?.text, exp.text);
          assert.equal(notes.get(sid)?.updatedAt, exp.updatedAt);
        } else if (actual !== undefined) {
          const exp = liveThreads.get(key);
          assert.equal(actual.savedAt, exp?.savedAt, `race trial ${trial} unexpected stale thread(${key})`);
        }
      }
      // Every surviving session on disk must have at most 1 file (no orphan timestamps).
      const folderPrefix = `/c/`;
      const threadFiles = newFiles.jsonPaths().filter((p) => p.startsWith(folderPrefix) && p.includes('/threads/'));
      const seenKeysPerDir = new Set();
      for (const tf of threadFiles) {
        const dir = tf.slice(0, tf.lastIndexOf('/'));
        const base = tf.slice(tf.lastIndexOf('/') + 1);
        const hashKey = base.slice(base.indexOf('-') + 1);
        const uniq = `${dir}/${hashKey}`;
        assert.equal(seenKeysPerDir.has(uniq), false, `race trial ${trial} duplicate thread file ${tf}`);
        seenKeysPerDir.add(uniq);
      }
    }
    disk.close();
  }
});


test('failed background timer writes and deferred flushes automatically retry after one interval and persist on recovery', async (t) => {
  // Subcase A: thread, lists, and project tree fail once on background write, then succeed on automatic timer retry.
  {
    const disk = makeFakeFiles();
    const attempts = { thread: 0, lists: 0, tree: 0 };
    const bg = {
      async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(disk, tf, nf, hid); },
      async writeReadAhead(input) { return writeReadAheadToFiles(disk, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(disk, tf, nf, hid, keys, known); },
      async writeOpenedThread(input) {
        attempts.thread++;
        if (attempts.thread === 1) return { ok: false, bytesWritten: 0 };
        return writeOpenedThreadToFiles(disk, input);
      },
      async writeFile(input) {
        const isLists = input.path.endsWith('/lists.json');
        if (isLists) {
          attempts.lists++;
          if (attempts.lists === 1) return { ok: false, bytesWritten: 0 };
        } else {
          attempts.tree++;
          if (attempts.tree === 1) return { ok: false, bytesWritten: 0 };
        }
        return writeFileToFiles(disk, input);
      },
    };
    const cache = new DeviceCache(ROOT, disk, undefined, 25, 60, bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'retry-s', () => ({ savedAt: 1000, thread: makeThread('retry-s', 'recovered-thread', 1) }));
    cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('retry-s', 1)] }));
    cache.saveProjectTree(HOST, 'owner', '/demo', { paths: ['retry.ts'], truncated: false }, new Map());

    // Wait > 2 intervals without calling flush() or any new save.
    await waitMs(110);
    await cache.queue;

    assert.equal(attempts.thread, 2);
    assert.equal(attempts.lists, 2);
    assert.equal(attempts.tree, 2);

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 'retry-s')?.thread.entries[0].text, 'recovered-thread');
    assert.equal(reloaded.lists(HOST)?.sessions[0].id, 'retry-s');
    assert.deepEqual(reloaded.projectTree(HOST, 'owner', '/demo')?.list.paths, ['retry.ts']);
  }

  // Subcase B: deferred writePendingNow fails once while queued behind an in-flight write, then retries via timer.
  {
    const disk = makeFakeFiles();
    const ctrl = makeControllableBg(disk, { pauseAll: true });
    let failSyncOnce = true;
    const flakyFg = {
      exists: (p) => disk.exists(p),
      read: (p) => disk.read(p),
      write: (p, text) => {
        if (failSyncOnce) {
          failSyncOnce = false;
          throw new Error('ENOSPC');
        }
        disk.write(p, text);
      },
      remove: (p, r) => disk.remove(p, r),
      list: (p) => disk.list(p),
      size: (p) => disk.size(p),
    };
    const cache = new DeviceCache(ROOT, flakyFg, undefined, 25, 60, ctrl.bg);
    t.after(() => cache.close());

    // Hold HOST thread queue with an in-flight background write.
    cache.saveThread(HOST, 'holder', () => ({ savedAt: 1000, thread: makeThread('holder', 'hold', 1) }));
    await ctrl.waitForPaused();

    // Queue a newer thread via flush() so it runs in writePendingNow, which fails once synchronously.
    cache.saveThread(HOST, 'deferred', () => ({ savedAt: 2000, thread: makeThread('deferred', 'retry-deferred', 2) }));
    cache.flush();
    ctrl.releaseAll();

    // Wait for automatic retry timer after writePendingNow resets queuedFlushUpToSeq.
    await waitMs(100);
    await cache.queue;

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 'deferred')?.thread.entries[0].text, 'retry-deferred');
  }
});

test('persistent write failure retries once per interval without tight-loop spinning', async (t) => {
  const disk = makeFakeFiles();
  const realSetTimeout = globalThis.setTimeout;
  const scheduledWaits = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    scheduledWaits.push(ms);
    return realSetTimeout(fn, ms, ...args);
  });

  let attempts = 0;
  const failingBg = {
    async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(disk, tf, nf, hid); },
    async writeReadAhead(input) { return writeReadAheadToFiles(disk, input); },
    async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(disk, tf, nf, hid, keys, known); },
    async writeOpenedThread() {
      attempts++;
      return { ok: false, bytesWritten: 0 };
    },
    async writeFile() {
      return { ok: false, bytesWritten: 0 };
    },
  };

  // delay = 35ms, longestWait = 70ms: run for 160ms (> 2x longestWait) to prove retries never collapse to 0ms.
  const cache = new DeviceCache(ROOT, disk, undefined, 35, 70, failingBg);
  t.after(() => cache.close());

  cache.saveThread(HOST, 'always-fail', () => ({ savedAt: 1000, thread: makeThread('always-fail', 'body', 1) }));
  await new Promise((resolve) => realSetTimeout(resolve, 160));
  cache.close();

  assert.ok(attempts >= 2 && attempts <= 6, `expected ~1 retry per interval, got ${attempts}`);
  assert.ok(scheduledWaits.length >= 2);
  assert.ok(scheduledWaits.every((ms) => ms >= 25), `retry waits must respect delay interval, got ${scheduledWaits.join(', ')}`);
});

test('deleting session or switching account after a failed write prevents retry from writing it back', async (t) => {
  // Subcase A: delete session after failure -> disk recovers -> retry never writes it back.
  {
    const disk = makeFakeFiles();
    let fail = true;
    const bg = {
      async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(disk, tf, nf, hid); },
      async writeReadAhead(input) { return writeReadAheadToFiles(disk, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(disk, tf, nf, hid, keys, known); },
      async writeOpenedThread(input) {
        if (fail) return { ok: false, bytesWritten: 0 };
        return writeOpenedThreadToFiles(disk, input);
      },
      async writeFile(input) {
        if (fail) return { ok: false, bytesWritten: 0 };
        return writeFileToFiles(disk, input);
      },
    };
    const cache = new DeviceCache(ROOT, disk, undefined, 25, 60, bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'gone-s', () => ({ savedAt: 1000, thread: makeThread('gone-s', 'do-not-revive', 1) }));
    await waitMs(45); // first attempt fails and schedules retry
    cache.removeSessions(HOST, ['gone-s']);
    fail = false; // disk recovers
    await waitMs(70);
    await cache.flushAsync();

    const reloaded = new DeviceCache(ROOT, disk);
    t.after(() => reloaded.close());
    assert.equal(reloaded.thread(HOST, 'gone-s'), undefined);
    assert.equal((await reloaded.notes(HOST)).has('gone-s'), false);
  }

  // Subcase B: remove(HOST) / removeAll() (account switch / clear) after failure -> never writes back.
  for (const resetMode of ['removeHost', 'removeAll']) {
    const disk = makeFakeFiles();
    let fail = true;
    const bg = {
      async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(disk, tf, nf, hid); },
      async writeReadAhead(input) { return writeReadAheadToFiles(disk, input); },
      async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(disk, tf, nf, hid, keys, known); },
      async writeOpenedThread(input) {
        if (fail) return { ok: false, bytesWritten: 0 };
        return writeOpenedThreadToFiles(disk, input);
      },
      async writeFile(input) {
        if (fail) return { ok: false, bytesWritten: 0 };
        return writeFileToFiles(disk, input);
      },
    };
    const cache = new DeviceCache(ROOT, disk, undefined, 25, 60, bg);
    t.after(() => cache.close());

    cache.saveThread(HOST, 'old-s', () => ({ savedAt: 1000, thread: makeThread('old-s', 'old-account', 1) }));
    cache.saveLists(HOST, () => ({ savedAt: 1000, sessions: [makeSummary('old-s', 1)] }));
    await waitMs(45);
    if (resetMode === 'removeHost') cache.remove(HOST);
    else cache.removeAll();
    fail = false;
    await waitMs(70);
    await cache.flushAsync();

    assert.deepEqual(disk.jsonPaths(), [], `${resetMode} must leave zero files after recovery`);
  }
});

test('retire clears existing timers and leaves no timer behind even when in-flight writes fail', async (t) => {
  const disk = makeFakeFiles();
  let releaseFail;
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const bg = {
    async loadNotes(_h, tf, nf, hid) { return loadNotesFromFiles(disk, tf, nf, hid); },
    async writeReadAhead(input) { return writeReadAheadToFiles(disk, input); },
    async removeSessions(_h, tf, nf, hid, keys, known) { return removeSessionsFromFiles(disk, tf, nf, hid, keys, known); },
    async writeOpenedThread() {
      started?.();
      await new Promise((resolve) => { releaseFail = resolve; });
      return { ok: false, bytesWritten: 0 };
    },
    async writeFile() {
      return { ok: false, bytesWritten: 0 };
    },
  };

  let failFg = true;
  const flakyFg = {
    exists: (p) => disk.exists(p),
    read: (p) => disk.read(p),
    write: (p, text) => {
      if (failFg) throw new Error('ENOSPC');
      disk.write(p, text);
    },
    remove: (p, r) => disk.remove(p, r),
    list: (p) => disk.list(p),
    size: (p) => disk.size(p),
  };

  const cache = new DeviceCache(ROOT, flakyFg, undefined, 20, 40, bg);
  t.after(() => cache.close());

  // 1. Trigger an in-flight background write that will fail, plus a second pending save for deferred writePendingNow.
  cache.saveThread(HOST, 's1', () => ({ savedAt: 1000, thread: makeThread('s1', 'in-flight', 1) }));
  await startedPromise;
  cache.saveThread(HOST, 's2', () => ({ savedAt: 2000, thread: makeThread('s2', 'deferred-fail', 2) }));
  cache.saveLists(HOST, () => ({ savedAt: 2000, sessions: [makeSummary('s2', 2)] }));

  const realSetTimeout = globalThis.setTimeout;
  let timersAfterRetire = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    timersAfterRetire++;
    return realSetTimeout(fn, ms, ...args);
  });

  const retiring = cache.retire();
  releaseFail();
  await retiring;

  assert.equal(cache.timer, undefined, 'no timer may remain after retire()');
  assert.equal(timersAfterRetire, 0, 'retire() must never schedule retry timers on failure');
});
