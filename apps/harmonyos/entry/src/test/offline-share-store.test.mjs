// The copies of shared files the app keeps until they are sent (#408): whole, or not there at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { personalAgentCopy, shareFailureReason, shareFailureText, shareFailureTitle } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';

const SOURCE = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/OfflineShareStore.ets', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

/** Copies a file another app shares: `size` is what the system says of it, `parts` what can be read. */
async function stage(size, ...parts) {
  const copies = new Map();
  const rest = [...parts];
  const deps = {
    ...kit,
    util: { generateRandomUUID: () => 'token' },
    fileUri: { getUriFromPath: (path) => `file://${path}` },
    preferences: { getPreferencesSync: () => ({ getSync: () => '' }) },
    fileIo: {
      OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
      accessSync: () => true,
      listFileSync: () => [],
      unlinkSync: (path) => copies.delete(path),
      close: async () => {},
      open: async (path, mode) => {
        if (mode !== 0) copies.set(path, '');
        return { fd: path };
      },
      stat: async (fd) => ({ size: copies.has(fd) ? copies.get(fd).length : size }),
      read: async (_fd, buffer) => {
        const part = Buffer.from(rest.shift() ?? '');
        new Uint8Array(buffer).set(part);
        return part.length;
      },
      write: async (fd, buffer, options) => {
        copies.set(fd, copies.get(fd) + Buffer.from(buffer, 0, options.length).toString());
        return options.length;
      },
    },
  };
  const store = new Function(...Object.keys(deps),
    `${SOURCE}\nreturn { initializeOfflineShares, stageSharedFileUri };`)(...Object.values(deps));
  store.initializeOfflineShares({ filesDir: '/files' });
  return { staged: await store.stageSharedFileUri('file://other.app/quote.txt', 'quote.txt'), copies: [...copies.values()] };
}

test('a shared file is copied to its end, and a part of it never passes for the file', async () => {
  const whole = { stagedUri: 'file:///files/shared-intake/token-quote.txt', sizeBytes: 5, oversized: false };
  assert.deepEqual(await stage(5, 'quo', 'te'), { staged: whole, copies: ['quote'] });
  // Some apps share files whose size the system cannot tell.
  assert.deepEqual(await stage(0, 'quo', 'te'), { staged: whole, copies: ['quote'] });
  assert.deepEqual(await stage(9, 'quo', 'te'), { staged: null, copies: [] });
});

function inbox(t, hasCompany = () => true) {
  const filesDir = fs.mkdtempSync(join(tmpdir(), 'yuyu-share-'));
  t.after(() => fs.rmSync(filesDir, { recursive: true, force: true }));
  const accountSession = { state: { status: 'signedOut' } };
  const prefs = new Map();
  const context = { filesDir, preferencesDir: join(filesDir, 'preferences') };
  fs.mkdirSync(context.preferencesDir);
  let scope = 'official';
  const storage = {
    getSync: (key, fallback) => prefs.get(key) ?? fallback,
    hasSync: key => prefs.has(key),
    putSync: (key, value) => prefs.set(key, value),
    deleteSync: key => prefs.delete(key),
    flush: async () => {},
  };
  const deps = {
    ...kit, accountSession, currentHostStorageScope: () => scope,
    util: { generateRandomUUID: randomUUID },
    preferences: { getPreferencesSync: () => storage },
    fileUri: {
      getUriFromPath: (path) => pathToFileURL(path).href,
      FileUri: class { constructor(uri) { this.path = fileURLToPath(uri); } },
    },
    fileIo: {
      ...fs, OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
      accessSync: fs.existsSync, listFileSync: fs.readdirSync,
      readTextSync: (path) => {
        try { return fs.readFileSync(path, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') error.code = 13900002; throw error; }
      },
      writeSync: (fd, bytes) => fs.writeSync(fd, new Uint8Array(bytes)),
      openSync: (path) => ({ fd: fs.openSync(path, 'w') }), closeSync: (file) => fs.closeSync(file.fd),
      unlinkSync: (path) => {
        try { fs.unlinkSync(path); }
        catch (error) { if (error.code === 'ENOENT') error.code = 13900002; throw error; }
      },
      unlink: async (path) => fs.unlinkSync(path),
      open: async (path, flags) => ({ fd: fs.openSync(flags === 0 ? fileURLToPath(path) : path, flags ? 'w' : 'r') }),
      stat: async (fd) => fs.fstatSync(fd), close: async (file) => fs.closeSync(file.fd),
      read: async (fd, buffer) => fs.readSync(fd, new Uint8Array(buffer)),
      write: async (fd, buffer, { length }) => fs.writeSync(fd, new Uint8Array(buffer, 0, length)),
    },
  };
  const restart = () => {
    const store = new Function(...Object.keys(deps), SOURCE + '\nreturn { initializeOfflineShares, stageSharedFileUri,' +
      ' beginOfflineShareLoad: () => beginOfflineShareLoad(), readOfflineShares, writeOfflineShares,' +
      ' claims: () => readOfflineShareClaims(), shareOwner, pendingShares,' +
      ' purgeInstanceShares: (scope, clear) => purgeInstanceShares(scope, clear),' +
      ' beginShareIntake: owner => beginShareIntake(owner),' +
      ' savePendingShare, removePendingShare,' +
      ' stagedShareFileExists, cleanupStagedShareFiles };')(...Object.values(deps));
    store.initializeOfflineShares(context, hasCompany);
    return store;
  };
  deps.stagePath = join(filesDir, 'shared-intake');
  return { restart, filesDir, context, accountSession, switchScope: (next) => { scope = next; }, deps, storage, prefs };
}

function incoming(disk) {
  const payload = kit.normalizeIncomingShareRecords('share-one', 1, [{ content: 'Hello' }]);
  const item = { owner: disk.shareOwner(), payload, note: '', hostId: '', projectPath: '', newSession: false };
  assert.ok(disk.savePendingShare(item));
  return item;
}

function offlineApp(disk) {
  return offlinePhone(disk).store;
}

function offlinePhone(disk) {
  const app = openApp(new Map(), { ...disk, shareFailureText, readOfflineShareClaims: disk.claims });
  const { store } = app;
  store.hosts[0].signal = 'offline';
  store.connections.get('h1').setDesktopLocked = () => {};
  store.bots = [{ hostId: 'h1', id: 'bot-a', name: 'Writer', chats: [], avatar: { kind: 'preset', preset: 'owl' } }];
  store.loadOfflineBotShares();
  return app;
}

test('a missed receipt read cannot reopen a completed handoff', async (t) => {
  const { restart, deps, storage, prefs } = inbox(t);
  const first = restart();
  const { payload } = incoming(first);
  const id = JSON.stringify(['official', '', payload.id]);
  await first.writeOfflineShares([{ id, hostId: 'h1', botId: 'bot-a', promptText: 'Hello' }]);
  deps.fileIo.renameSync = () => { throw new Error('full'); };
  assert.equal(first.removePendingShare(payload.id, false), false);
  await first.writeOfflineShares([]);
  assert.equal(JSON.parse(prefs.get('claims'))[0].id, id);
  deps.fileIo.renameSync = fs.renameSync;
  const read = storage.getSync;
  let missed = false;
  storage.getSync = (key, fallback) => {
    if (key === 'claims' && !missed) {
      missed = true;
      throw new Error('unavailable');
    }
    return read(key, fallback);
  };
  const second = restart();
  assert.deepEqual(second.pendingShares(), []);
  offlineApp(second);
  assert.deepEqual(second.pendingShares(), []);
  assert.deepEqual(restart().pendingShares(), []);
});

test('queue recovery and the next handoff use the same startup snapshot', async (t) => {
  const { restart, storage, prefs } = inbox(t);
  const first = offlineApp(restart());
  await first.handOverToBot(first.bots[0], 'Hello', '', [], [], [], 'share-one');
  const read = storage.getSync;
  let reads = 0;
  storage.getSync = (key, fallback) => {
    if (key === 'queue' && ++reads === 3) throw new Error('unavailable');
    return read(key, fallback);
  };
  const disk = restart();
  const second = offlineApp(disk);
  await second.handOverToBot(second.bots[0], 'Next', '', [], [], [], 'share-two');
  assert.deepEqual(JSON.parse(prefs.get('queue')).map(item => item.promptText), ['Hello', 'Next']);
  assert.equal(reads, 1);
  assert.deepEqual(disk.readOfflineShares().map(item => item.promptText), ['Hello', 'Next']);
  // The live queue can update a recipient before its next save.
  disk.readOfflineShares()[0].accountId = 'changed';
  assert.equal(disk.readOfflineShares()[0].accountId, undefined);
});

function pauseFlush(storage) {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const flush = storage.flush;
  storage.flush = () => {
    storage.flush = flush;
    started.resolve();
    return finish.promise;
  };
  return { started: started.promise, finish };
}

function fileShare(disk, deps) {
  const path = join(deps.stagePath, '123456789abc-first.txt');
  fs.writeFileSync(path, 'copy');
  const uri = pathToFileURL(path).href;
  const payload = kit.normalizeIncomingShareRecords('share-one', 1, [
    { content: 'First' }, { uri, title: 'first.txt' },
  ]);
  const item = { owner: disk.shareOwner(), payload, note: '', hostId: '', projectPath: '', newSession: false };
  assert.ok(disk.savePendingShare(item));
  const submit = app => app.handOverToBot(app.bots[0], 'First', '', [uri], ['first.txt'], ['file'], payload.id);
  return { item, path, submit };
}

for (const timing of ['both during flush', 'load during flush', 'load after flush', 'load after removal']) {
  test('a recreated ability keeps both shares: ' + timing, async (t) => {
    const { restart, context, deps, storage } = inbox(t);
    const disk = restart();
    const first = offlineApp(disk);
    const { item, path, submit } = fileShare(disk, deps);
    const { started, finish } = pauseFlush(storage);
    const saving = submit(first);
    await started;
    disk.initializeOfflineShares(context);
    const second = app => app.handOverToBot(app.bots[0], 'Second', '', [], [], [], 'share-two');
    let next;
    if (timing === 'both during flush' || timing === 'load during flush') next = offlineApp(disk);
    const early = timing === 'both during flush' ? second(next) : undefined;
    finish.resolve();
    assert.ok(await saving);
    if (timing === 'load after flush') next = offlineApp(disk);
    first.finishBotShare(item.payload.id);
    if (timing === 'load after removal') next = offlineApp(disk);
    assert.ok(await (early ?? second(next)));
    const restored = restart();
    assert.deepEqual(restored.readOfflineShares().map(entry => entry.promptText), ['First', 'Second']);
    assert.deepEqual(next.offlineBotShares.map(entry => entry.promptText), ['First', 'Second']);
    assert.deepEqual(restored.pendingShares(), []);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  });
}

test('a recreated ability keeps the inbox editable after a failed flush', async (t) => {
  const { restart, context, deps, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  const { item, path, submit } = fileShare(disk, deps);
  const { started, finish } = pauseFlush(storage);
  const saving = submit(first);
  await started;
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  const second = next.handOverToBot(next.bots[0], 'Second', '', [], [], [], 'share-two');
  assert.equal(disk.savePendingShare({ ...item, note: 'Too soon' }), false);
  finish.reject(new Error('full'));
  await assert.rejects(saving, /full/);
  assert.ok(await second);
  assert.ok(disk.savePendingShare({ ...item, note: 'Revised' }));
  const restored = restart();
  assert.deepEqual(restored.readOfflineShares().map(entry => entry.promptText), ['Second']);
  assert.deepEqual(restored.pendingShares().map(entry => entry.note), ['Revised']);
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
});

test('a recreated ability rejects late replacements from the previous page', async (t) => {
  const { restart, context } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  await first.handOverToBot(first.bots[0], 'First', '', [], [], [], 'share-one');
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  await next.handOverToBot(next.bots[0], 'Second', '', [], [], [], 'share-two');
  assert.equal(await first.cancelOfflineBotShare(first.offlineBotShares[0].id), false);
  assert.deepEqual(restart().readOfflineShares().map(entry => entry.promptText), ['First', 'Second']);
});

test('a recreated ability cannot put a cancelled share back in the queue', async (t) => {
  const { restart, context, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  await first.handOverToBot(first.bots[0], 'First', '', [], [], [], 'share-one');
  const { started, finish } = pauseFlush(storage);
  const cancelling = first.cancelOfflineBotShare(first.offlineBotShares[0].id);
  await started;
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  finish.resolve();
  assert.ok(await cancelling);
  await next.handOverToBot(next.bots[0], 'Second', '', [], [], [], 'share-two');
  assert.deepEqual(restart().readOfflineShares().map(entry => entry.promptText), ['Second']);
});

function recordDeliveries(app) {
  const sent = [];
  app.deliverShare = async (item, dispatch) => { dispatch(); sent.push(item.promptText); };
  app.showToast = () => {};
  return sent;
}

test('a recreated page waits for both queued cancellations before reconnecting', async (t) => {
  const { restart, context, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  await first.handOverToBot(first.bots[0], 'First', '', [], [], [], 'share-one');
  await first.handOverToBot(first.bots[0], 'Second', '', [], [], [], 'share-two');
  const [one, two] = first.offlineBotShares;
  const { started, finish } = pauseFlush(storage);
  const removingOne = first.cancelOfflineBotShare(one.id);
  await started;
  const removingTwo = first.cancelOfflineBotShare(two.id);
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  const sent = recordDeliveries(next);
  finish.resolve();
  const results = await Promise.all([removingOne, removingTwo]);
  await next.shareReader.pending;
  next.hosts[0].signal = 'connected';
  await next.flushOfflineBotShares('h1');
  assert.deepEqual(sent, []);
  assert.deepEqual(results, [true, true]);
  assert.deepEqual(next.offlineBotShares, []);
  assert.deepEqual(restart().readOfflineShares(), []);
});

test('a recreated page keeps a failed cancellation stopped on reconnect', async (t) => {
  const { restart, context, deps, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  const { item, path, submit } = fileShare(disk, deps);
  await submit(first);
  first.finishBotShare(item.payload.id);
  const { started, finish } = pauseFlush(storage);
  const removing = first.cancelOfflineBotShare(first.offlineBotShares[0].id);
  await started;
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  const sent = recordDeliveries(next);
  finish.reject(new Error('full'));
  assert.equal(await removing, false);
  await next.shareReader.pending;
  next.hosts[0].signal = 'connected';
  await next.flushOfflineBotShares('h1');
  assert.deepEqual(sent, []);
  for (const queue of [next.offlineBotShares, restart().readOfflineShares()]) {
    assert.deepEqual(queue.map(row => [row.status, row.failure?.kind]), [['failed', 'cancel_failed']]);
  }
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
});

test('a recreated page keeps a failed cancellation even if the failure cannot be saved', async (t) => {
  const { restart, context, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  await first.handOverToBot(first.bots[0], 'First', '', [], [], [], 'share-one');
  const { started, finish } = pauseFlush(storage);
  const removing = first.cancelOfflineBotShare(first.offlineBotShares[0].id);
  await started;
  const backup = pauseFlush(storage);
  disk.initializeOfflineShares(context);
  const second = offlineApp(disk);
  const sent = recordDeliveries(second);
  second.hosts[0].signal = 'connected';
  finish.reject(new Error('full'));
  await backup.started;
  const next = offlineApp(disk);
  const reconnected = recordDeliveries(next);
  next.hosts[0].signal = 'connected';
  backup.finish.reject(new Error('still full'));
  assert.equal(await removing, false);
  await next.shareReader.pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...sent, ...reconnected], []);
  assert.equal(next.offlineBotShares[0].failure.kind, 'cancel_failed');
  disk.initializeOfflineShares(context);
  const recovered = offlineApp(disk);
  await recovered.handOverToBot(recovered.bots[0], 'Second', '', [], [], [], 'share-two');
  assert.deepEqual(restart().readOfflineShares().map(row => [row.promptText, row.status, row.failure?.kind]),
    [['First', 'failed', 'cancel_failed'], ['Second', 'waiting_host', undefined]]);
});

for (const failure of ['a failed pre-send save', 'an empty startup read']) {
  test('removal after ' + failure + ' blocks reconnect until explicit retry', async (t) => {
    const { restart, context, deps, storage, prefs } = inbox(t);
    const disk = restart();
    const first = offlinePhone(disk);
    const { item, path, submit } = fileShare(disk, deps);
    await submit(first.store);
    first.store.finishBotShare(item.payload.id);
    const id = first.store.offlineBotShares[0].id;
    const before = new Map(prefs);
    const { flush, getSync, hasSync } = storage;
    storage.flush = async () => { throw new Error('full'); };
    if (failure === 'a failed pre-send save') {
      first.store.hosts[0].signal = 'connected';
      await first.store.flushOfflineBotShares('h1');
      assert.equal(first.store.offlineBotShares[0].failure.kind, 'not_saved');
    } else {
      storage.getSync = (_, fallback) => fallback;
      storage.hasSync = () => false;
      disk.initializeOfflineShares(context);
      assert.equal(disk.readOfflineShares(), undefined);
    }
    deps.fileIo.renameSync = () => { throw new Error('full'); };
    assert.equal(await first.store.cancelOfflineBotShare(id), false);
    assert.deepEqual(prefs, before);
    assert.deepEqual(first.calls, []);
    Object.assign(storage, { flush, getSync, hasSync });
    deps.fileIo.renameSync = fs.renameSync;
    if (failure === 'a failed pre-send save') disk.initializeOfflineShares(context);
    const { store, calls } = offlinePhone(disk);
    await store.shareReader.pending;
    store.hosts[0].signal = 'connected';
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(calls.map(call => call.method), []);
    assert.deepEqual(store.offlineBotShares.map(row => [row.id, row.status, row.failure?.kind]),
      [[id, 'failed', 'cancel_failed']]);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
    await store.retryOfflineBotShare(id);
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(calls.map(call => call.method), ['attachments.add', 'bots.sendMain']);
    assert.deepEqual(restart().readOfflineShares(), []);
    assert.equal(fs.existsSync(path), false);
  });
}

for (const initial of ['not_saved', 'waiting_host']) {
  for (const lang of ['zh', 'en']) {
    test(`the open share card warns when removal fails from ${initial} (${lang})`, async (t) => {
      const { restart, deps, storage } = inbox(t);
      const disk = restart();
      const { store, calls } = offlinePhone(disk);
      const { item, path, submit } = fileShare(disk, deps);
      await submit(store);
      store.finishBotShare(item.payload.id);
      const { flush } = storage;
      storage.flush = async () => { throw new Error('full'); };
      if (initial === 'not_saved') {
        store.hosts[0].signal = 'connected';
        await store.flushOfflineBotShares('h1');
      }
      const { BotShareQueueCard } = load('components/BotShareQueueCard.ets', {
        personalAgentCopy, shareFailureReason, shareFailureTitle, scaledFont: size => size,
      });
      const card = open(BotShareQueueCard, { store, palette: {}, lang, shares: store.offlineBotShares });
      const words = personalAgentCopy(lang);
      const press = label => {
        const button = controls(card).find(control => control.label === label);
        assert.ok(button, label);
        button.press();
      };
      const cancel = t.mock.method(store, 'cancelOfflineBotShare');
      const retry = t.mock.method(store, 'retryOfflineBotShare', async () => {});
      const [share] = card.shares;
      assert.equal(share.failure?.kind ?? share.status, initial);
      if (initial === 'not_saved') assert.ok(textOn(card).includes(words.shareNotStored));

      const { openSync } = deps.fileIo;
      deps.fileIo.openSync = () => { throw new Error('full'); };
      press(initial === 'not_saved' ? words.shareQueueRemove : words.shareQueueCancel);
      assert.equal(await cancel.mock.calls[0].result, false);
      card.shares = store.offlineBotShares;
      assert.equal(card.shares[0].failure.kind, 'cancel_failed');
      const shown = textOn(card);
      assert.ok(!shown.includes(words.shareNotStored));
      assert.ok(shown.includes(words.shareCancelFailed));
      assert.match(words.shareCancelFailed, lang === 'zh' ? /取消.*未保存.*重启.*可能.*自动发送.*再次.*移除/ :
        /cancellation wasn’t saved.*may be sent automatically.*app restarts.*Tap Remove again/i);
      assert.equal(fs.existsSync(path), true);
      assert.equal(retry.mock.callCount(), 0);
      press(lang === 'zh' ? '重试' : 'Retry');
      assert.deepEqual(retry.mock.calls[0].arguments, [share.id]);
      assert.equal(cancel.mock.callCount(), 1);

      deps.fileIo.openSync = openSync;
      deps.fileIo.renameSync = () => { throw new Error('full'); };
      press(words.shareQueueRemove);
      assert.equal(await cancel.mock.calls[1].result, false);
      card.shares = store.offlineBotShares;
      assert.ok(textOn(card).includes(words.shareCancelStopped));
      assert.ok(!textOn(card).includes(words.shareCancelFailed));
      storage.flush = flush;
      deps.fileIo.renameSync = fs.renameSync;
      press(lang === 'zh' ? '移除' : 'Remove');
      assert.equal(await cancel.mock.calls[2].result, true);
      assert.equal(retry.mock.callCount(), 1);
      card.shares = store.offlineBotShares;
      assert.equal(textOn(card), '');
      assert.deepEqual(restart().readOfflineShares(), []);
      assert.deepEqual(calls, []);
    });
  }
}

for (const recovery of ['file only', 'queue only', 'queue after removal fails', 'rename still fails']) {
  test('repeating an unsaved removal before restart: ' + recovery, async (t) => {
    const { restart, deps, storage, prefs, filesDir } = inbox(t);
    const disk = restart();
    const { store, calls } = offlinePhone(disk);
    const { item, path, submit } = fileShare(disk, deps);
    await submit(store);
    store.finishBotShare(item.payload.id);
    const [{ id }] = store.offlineBotShares;
    const before = new Map(prefs);
    const marker = join(filesDir, 'shared-cancellations.json');
    const { flush } = storage;
    const { openSync } = deps.fileIo;
    storage.flush = async () => { throw new Error('full'); };
    const denied = () => { throw new Error('full'); };
    if (recovery === 'rename still fails') deps.fileIo.renameSync = denied;
    else deps.fileIo.openSync = denied;
    assert.equal(await store.cancelOfflineBotShare(id), false);
    assert.equal(store.offlineBotShares[0].failure.kind, 'cancel_failed');
    assert.deepEqual(prefs, before);
    assert.equal(fs.existsSync(marker), false);
    if (recovery !== 'rename still fails') assert.equal(fs.existsSync(marker + '.tmp'), false);

    deps.fileIo.openSync = openSync;
    if (recovery === 'queue only') storage.flush = flush;
    if (recovery === 'queue after removal fails') {
      storage.flush = async () => { storage.flush = flush; throw new Error('still full'); };
    }
    const removed = recovery === 'queue only';
    assert.equal(await store.cancelOfflineBotShare(id), removed);
    assert.equal(fs.existsSync(path), !removed);
    if (recovery === 'file only' || recovery === 'rename still fails') assert.deepEqual(prefs, before);
    storage.flush = flush;
    deps.fileIo.renameSync = fs.renameSync;
    store.hosts[0].signal = 'connected';
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(calls, []);

    const restored = restart();
    const cold = offlinePhone(restored);
    cold.store.hosts[0].signal = 'connected';
    await cold.store.flushOfflineBotShares('h1');
    assert.deepEqual(cold.calls.map(call => call.method), []);
    assert.deepEqual(cold.store.offlineBotShares.map(row => [row.id, row.status, row.failure?.kind]),
      removed ? [] : [[id, 'failed', 'cancel_failed']]);
    if (recovery === 'file only' || recovery === 'rename still fails') {
      const stopFile = recovery === 'file only' ? marker : marker + '.tmp';
      assert.deepEqual(JSON.parse(fs.readFileSync(stopFile, 'utf8')), [id]);
      // A newer page can explicitly resume the share. The old page cannot stop it again.
      const latest = offlineApp(restored);
      await latest.shareReader.pending;
      await latest.retryOfflineBotShare(id);
      assert.equal(await cold.store.cancelOfflineBotShare(id), false);
      assert.equal(fs.existsSync(marker), false);
      assert.equal(fs.existsSync(marker + '.tmp'), false);
      assert.deepEqual(restart().readOfflineShares().map(row => [row.id, row.status]), [[id, 'waiting_host']]);
    }
  });
}

test('a stop held only in memory protects the next page until the queue can save it', async t => {
  const { restart, deps, storage, prefs, filesDir } = inbox(t);
  const disk = restart();
  const first = offlinePhone(disk);
  const { item, path, submit } = fileShare(disk, deps);
  await submit(first.store);
  first.store.finishBotShare(item.payload.id);
  const [{ id }] = first.store.offlineBotShares;
  const original = new Map(prefs);
  const { flush } = storage;
  const { openSync } = deps.fileIo;
  storage.flush = async () => { throw new Error('full'); };
  deps.fileIo.openSync = () => { throw new Error('read-only'); };
  assert.equal(await first.store.cancelOfflineBotShare(id), false);
  const next = offlinePhone(disk);
  await next.store.shareReader.pending;
  next.store.hosts[0].signal = 'connected';
  await next.store.flushOfflineBotShares('h1');
  assert.deepEqual([...first.calls, ...next.calls], []);
  assert.deepEqual(prefs, original);
  assert.deepEqual(fs.readdirSync(filesDir).filter(name => name.startsWith('shared-cancellations')), []);
  const reason = () => shareFailureReason(next.store.offlineBotShares[0], 'Writer', 'en');
  assert.equal(reason(), personalAgentCopy('en').shareCancelFailed);
  storage.flush = flush;
  deps.fileIo.openSync = openSync;
  next.store.hosts[0].signal = 'offline';
  await next.store.handOverToBot(next.store.bots[0], 'Second', '', [], [], [], 'share-two');
  assert.equal(reason(), personalAgentCopy('en').shareCancelStopped);
  assert.equal(restart().readOfflineShares()[0].failure.kind, 'cancel_failed');
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
});

async function unsavedStop(t, withWaiting = false) {
  const fixture = inbox(t);
  const { restart, deps, storage, prefs, filesDir, accountSession } = fixture;
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'one' } } };
  const disk = { ...restart(), accountSession, currentHostStorageScope: deps.currentHostStorageScope };
  const { store, calls } = offlinePhone(disk);
  const { item, path, submit } = fileShare(disk, deps);
  await submit(store);
  store.finishBotShare(item.payload.id);
  if (withWaiting) await store.handOverToBot(store.bots[0], 'Second', '', [], [], [], 'share-two');
  const [{ id }] = store.offlineBotShares;
  const before = new Map(prefs);
  const marker = join(filesDir, 'shared-cancellations.json');
  const { flush } = storage;
  const { openSync, renameSync, unlinkSync } = deps.fileIo;
  const deny = () => { throw new Error('read-only'); };
  storage.flush = async () => deny();
  Object.assign(deps.fileIo, { openSync: deny, renameSync: deny, unlinkSync: deny });
  assert.equal(await store.cancelOfflineBotShare(id), false);
  assert.deepEqual(prefs, before);
  assert.equal(fs.existsSync(marker) || fs.existsSync(marker + '.tmp'), false);
  const reason = () => shareFailureReason(store.offlineBotShares[0], 'Writer', 'en');
  assert.equal(reason(), personalAgentCopy('en').shareCancelFailed);
  function recover() {
    storage.flush = flush;
    Object.assign(deps.fileIo, { openSync, renameSync, unlinkSync });
  }
  return { ...fixture, disk, store, calls, id, path, marker, reason, recover, deny };
}

for (const event of ['reconnect', 'foreground', 'reconnect with only a temporary file']) {
  test('a memory-only cancellation survives restart after ' + event, async t => {
    const { disk, restart, store, storage, deps, calls, id, path, marker, reason, recover, deny } = await unsavedStop(t);
    recover();
    const payload = kit.normalizeIncomingShareRecords('share-next', 2, [{ content: 'Next' }]);
    assert.ok(disk.savePendingShare({ owner: disk.shareOwner(), payload, note: 'New note', hostId: '',
      projectPath: '', newSession: false }));
    const staged = event.includes('temporary');
    if (staged) {
      storage.flush = async () => deny();
      deps.fileIo.renameSync = deny;
    }
    if (event === 'foreground') {
      store.refreshDevices = async () => {};
      store.connections.get('h1').setForeground = () => {};
      store.setForeground(false);
      store.setForeground(true);
      await store.shareReader.writeTail;
    } else {
      store.hosts[0].signal = 'connected';
      await store.flushOfflineBotShares('h1');
    }
    assert.deepEqual(calls, []);
    recover();
    const restored = restart();
    const cold = offlinePhone({ ...restored, accountSession: disk.accountSession });
    cold.store.hosts[0].signal = 'connected';
    await cold.store.flushOfflineBotShares('h1');
    assert.deepEqual(cold.calls.map(call => call.method), []);
    assert.equal(reason(), personalAgentCopy('en').shareCancelStopped);
    assert.deepEqual(cold.store.offlineBotShares.map(row => [row.id, row.failure?.kind]), [[id, 'cancel_failed']]);
    assert.deepEqual(restored.pendingShares().map(share => share.note), ['New note']);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
    if (staged) assert.deepEqual(JSON.parse(fs.readFileSync(marker + '.tmp', 'utf8')), [id]);
    assert.ok(await cold.store.cancelOfflineBotShare(id));
    assert.deepEqual(restart().readOfflineShares(), []);
  });
}

test('a memory-only cancellation stays unsaved after concurrent reconnects on read-only storage', async t => {
  const { store, storage, prefs, calls, reason, recover, id } = await unsavedStop(t);
  const before = new Map(prefs);
  const flush = t.mock.method(storage, 'flush');
  store.hosts[0].signal = 'connected';
  await Promise.all([store.flushOfflineBotShares('h1'), store.flushOfflineBotShares('h1')]);
  await new Promise(setImmediate);
  assert.equal(flush.mock.callCount(), 1);
  assert.deepEqual(prefs, before);
  assert.deepEqual(calls, []);
  assert.equal(reason(), personalAgentCopy('en').shareCancelFailed);
  recover();
  assert.ok(await store.cancelOfflineBotShare(id));
});

test('a memory-only cancellation cannot be saved by a different owner or a replaced page', async t => {
  const { disk, accountSession, switchScope, store, storage, recover } = await unsavedStop(t);
  recover();
  const flush = t.mock.method(storage, 'flush');
  store.hosts[0].signal = 'connected';
  const original = accountSession.state;
  for (const state of [{ status: 'loading' }, { status: 'signedIn', reading: { account: { id: 'two' } } }]) {
    accountSession.state = state;
    await store.flushOfflineBotShares('h1');
  }
  accountSession.state = original;
  switchScope('company');
  await store.flushOfflineBotShares('h1');
  switchScope('official');
  const next = offlineApp(disk);
  await next.shareReader.pending;
  await store.flushOfflineBotShares('h1');
  assert.equal(flush.mock.callCount(), 0);
  next.hosts[0].signal = 'connected';
  await next.flushOfflineBotShares('h1');
  await next.flushOfflineBotShares('h1');
  assert.equal(flush.mock.callCount(), 1);
});

test('saving a memory-only cancellation cannot undo a later removal or overwrite a new share', async t => {
  const { restart, store, storage, calls, id, path, reason, recover } = await unsavedStop(t);
  recover();
  const { started, finish } = pauseFlush(storage);
  store.hosts[0].signal = 'connected';
  const reconnect = store.flushOfflineBotShares('h1');
  assert.ok(store.shareReader.writeTail);
  await started;
  assert.equal(reason(), personalAgentCopy('en').shareCancelFailed);
  store.hosts[0].signal = 'offline';
  const removing = store.cancelOfflineBotShare(id);
  const adding = store.handOverToBot(store.bots[0], 'New', '', [], [], [], 'share-new');
  finish.resolve();
  await reconnect;
  assert.ok(await removing);
  assert.ok(await adding);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(path), false);
  assert.deepEqual(restart().readOfflineShares().map(row => [row.promptText, row.status]), [['New', 'waiting_host']]);
});

test('a memory-only cancellation leaves ordinary delivery to the current page exactly once', async t => {
  const { disk, restart, store, storage, calls, id, recover } = await unsavedStop(t, true);
  recover();
  const { started, finish } = pauseFlush(storage);
  store.hosts[0].signal = 'connected';
  const reconnect = store.flushOfflineBotShares('h1');
  await started;
  const next = offlinePhone(disk);
  next.store.hosts[0].signal = 'connected';
  finish.resolve();
  await reconnect;
  await next.store.shareReader.pending;
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  assert.deepEqual(next.calls.map(call => call.method), ['bots.sendMain']);
  assert.deepEqual(restart().readOfflineShares().map(row => [row.id, row.failure?.kind]), [[id, 'cancel_failed']]);
});

for (const failure of ['none', 'rename', 'pre-send and rename']) {
  test('cold reconnect after a share stop: ' + failure, async (t) => {
    const { restart, deps, storage, prefs } = inbox(t);
    const disk = restart();
    const first = offlinePhone(disk);
    const { item, path, submit } = fileShare(disk, deps);
    assert.ok(await submit(first.store));
    first.store.finishBotShare(item.payload.id);
    const [{ id }] = first.store.offlineBotShares;
    const payload = kit.normalizeIncomingShareRecords('share-two', 2, [{ content: 'Next' }]);
    assert.ok(disk.savePendingShare({ ...item, payload, note: 'Revised' }));
    const before = new Map(prefs);
    const { flush } = storage;
    const cancelled = failure !== 'none';
    if (cancelled) {
      storage.flush = async () => { throw new Error('full'); };
      deps.fileIo.renameSync = () => { throw new Error('full'); };
      if (failure === 'pre-send and rename') {
        first.store.hosts[0].signal = 'connected';
        await first.store.flushOfflineBotShares('h1');
        assert.equal(first.store.offlineBotShares[0].failure.kind, 'not_saved');
      }
      assert.equal(await first.store.cancelOfflineBotShare(id), false);
      first.store.hosts[0].signal = 'connected';
      await first.store.flushOfflineBotShares('h1');
    }
    assert.deepEqual(first.calls, []);
    assert.deepEqual(prefs, before);
    storage.flush = flush;
    deps.fileIo.renameSync = fs.renameSync;
    const restored = restart();
    const cold = offlinePhone(restored);
    cold.store.hosts[0].signal = 'connected';
    await cold.store.flushOfflineBotShares('h1');
    if (cancelled) {
      assert.deepEqual(cold.calls.map(call => call.method), []);
      assert.equal(cold.store.offlineBotShares[0].failure.kind, 'cancel_failed');
      assert.equal(shareFailureReason(cold.store.offlineBotShares[0], 'Writer', 'en'),
        personalAgentCopy('en').shareCancelStopped);
      assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
      await cold.store.retryOfflineBotShare(id);
    }
    await cold.store.flushOfflineBotShares('h1');
    assert.deepEqual(cold.calls.map(call => call.method), ['attachments.add', 'bots.sendMain']);
    assert.equal(fs.existsSync(path), false);
    const again = restart();
    assert.deepEqual(again.readOfflineShares(), []);
    assert.deepEqual(again.pendingShares().map(share => share.note), ['Revised']);
  });
}

for (const partial of [false, true]) {
  test('a second stop preserves the first staged stop, short write: ' + partial, async t => {
    const { restart, deps, storage, filesDir } = inbox(t);
    const disk = restart();
    const first = offlinePhone(disk);
    const { item, path, submit } = fileShare(disk, deps);
    await submit(first.store);
    first.store.finishBotShare(item.payload.id);
    await first.store.handOverToBot(first.store.bots[0], 'Second', '', [], [], [], 'share-two');
    await first.store.handOverToBot(first.store.bots[0], 'Third', '', [], [], [], 'share-three');
    const [one, two] = first.store.offlineBotShares;
    const { flush } = storage;
    const { writeSync } = deps.fileIo;
    storage.flush = async () => { throw new Error('full'); };
    deps.fileIo.renameSync = () => { throw new Error('full'); };
    assert.equal(await first.store.cancelOfflineBotShare(one.id), false);
    if (partial) deps.fileIo.writeSync = (fd, bytes) => writeSync(fd, bytes.slice(0, 1));
    assert.equal(await first.store.cancelOfflineBotShare(two.id), false);
    assert.deepEqual(first.calls, []);
    assert.equal(first.store.offlineBotShares[1].failure.stopSaved === true, !partial);
    assert.deepEqual(JSON.parse(fs.readFileSync(join(filesDir, 'shared-cancellations.json.tmp'), 'utf8')), [one.id]);
    deps.fileIo.writeSync = writeSync;
    if (partial) {
      // A short write left the second stop in memory. Repeat Remove while only the file works.
      assert.equal(await first.store.cancelOfflineBotShare(two.id), false);
      assert.equal(first.store.offlineBotShares[1].failure.stopSaved, true);
    }
    storage.flush = flush;
    deps.fileIo.renameSync = fs.renameSync;
    const restored = restart();
    const cold = offlinePhone(restored);
    assert.deepEqual(cold.store.offlineBotShares.map(row => row.failure?.kind),
      ['cancel_failed', 'cancel_failed', undefined]);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
    cold.store.hosts[0].signal = 'connected';
    await cold.store.flushOfflineBotShares('h1');
    assert.deepEqual(cold.calls.map(call => call.method), ['bots.sendMain']);
    assert.deepEqual(restart().readOfflineShares().map(row => row.id), [one.id, two.id]);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  });
}

test('a failed removal survives restart when only the inbox file writer still works', async (t) => {
  const { restart, deps, storage, prefs } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  const { item, path, submit } = fileShare(disk, deps);
  await submit(first);
  first.finishBotShare(item.payload.id);
  await first.handOverToBot(first.bots[0], 'Second', '', [], [], [], 'share-two');
  const [one, two] = first.offlineBotShares;
  const before = new Map(prefs);
  const { flush } = storage;
  storage.flush = async () => { throw new Error('full'); };
  assert.equal(await first.cancelOfflineBotShare(one.id), false);
  assert.deepEqual(prefs, before);
  storage.flush = flush;

  const next = offlineApp(restart());
  assert.deepEqual(next.offlineBotShares.map(row => [row.id, row.status, row.failure?.kind]),
    [[one.id, 'failed', 'cancel_failed'], [two.id, 'waiting_host', undefined]]);
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  await next.retryOfflineBotShare(one.id);
  const { store, calls } = offlinePhone(restart());
  store.hosts[0].signal = 'connected';
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(calls.map(call => call.method), ['attachments.add', 'bots.sendMain', 'bots.sendMain']);
  assert.deepEqual(restart().readOfflineShares(), []);
});

test('an unreadable cancellation record keeps the queue and files untouched until recovery', async (t) => {
  const { restart, deps, storage, prefs } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  const { item, path, submit } = fileShare(disk, deps);
  await submit(first);
  first.finishBotShare(item.payload.id);
  const before = new Map(prefs);
  const { flush } = storage;
  storage.flush = async () => { throw new Error('full'); };
  assert.equal(await first.cancelOfflineBotShare(first.offlineBotShares[0].id), false);
  storage.flush = flush;
  const read = deps.fileIo.readTextSync;
  deps.fileIo.readTextSync = path => path.endsWith('shared-cancellations.json') ? '{' : read(path);
  const next = restart();
  assert.equal(next.readOfflineShares(), undefined);
  await assert.rejects(next.writeOfflineShares([]));
  deps.fileIo.readTextSync = path => path.endsWith('shared-cancellations.json.tmp') ? '[' : read(path);
  assert.equal(next.readOfflineShares(), undefined);
  await assert.rejects(next.writeOfflineShares([]));
  assert.deepEqual(prefs, before);
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  deps.fileIo.readTextSync = read;
  assert.equal(next.readOfflineShares()[0].failure.kind, 'cancel_failed');
});

test('a recreated ability and its predecessor dispatch the same handoff only once', async (t) => {
  const { restart, context, deps, storage } = inbox(t);
  const disk = restart();
  const first = offlineApp(disk);
  const { path, submit } = fileShare(disk, deps);
  const { started, finish } = pauseFlush(storage);
  const saving = submit(first);
  await started;
  disk.initializeOfflineShares(context);
  const next = offlineApp(disk);
  const repeated = submit(next);
  const sent = [];
  for (const app of [first, next]) {
    app.deliverShare = async (item, dispatch) => { dispatch(); sent.push([app === next, item.promptText]); };
    app.showToast = () => {};
  }
  next.hosts[0].signal = 'connected';
  await next.flushOfflineBotShares('h1');
  assert.deepEqual(sent, []);
  finish.resolve();
  assert.ok(await saving);
  assert.ok(await repeated);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [[true, 'First']]);
  first.hosts[0].signal = 'connected';
  await first.flushOfflineBotShares('h1');
  assert.equal(sent.length, 1);
  assert.deepEqual(restart().readOfflineShares(), []);
  assert.equal(fs.existsSync(path), false);
});

for (const miss of ['queue', 'file', 'cache']) {
  test('a default read of the ' + miss + ' preserves queued files until recovery', async (t) => {
    const { restart, deps, context, prefs, storage } = inbox(t);
    const original = restart();
    const first = offlineApp(original);
    const file = join(deps.stagePath, '123456789abc-kept.txt');
    fs.writeFileSync(file, 'copy');
    await first.handOverToBot(first.bots[0], 'Hello', '', [pathToFileURL(file).href], ['kept.txt'], ['file'], 'share-one');
    const before = new Map(prefs);
    const { getSync, hasSync } = storage;
    if (miss === 'file') {
      // During a failed XML load even key lookups see an empty cache.
      fs.writeFileSync(join(context.preferencesDir, 'kettu-offline-bot-shares'),
        '<preferences version="1.0"><string key="queue">' + prefs.get('queue') + '</string></preferences>');
    }
    if (miss !== 'queue') storage.hasSync = () => false;
    storage.getSync = (key, fallback) => miss !== 'queue' || key === 'queue' ? fallback : getSync(key, fallback);
    const disk = miss === 'cache' ? original : restart();
    if (miss === 'cache') disk.initializeOfflineShares(context);
    const app = offlineApp(disk);
    assert.equal(fs.readFileSync(file, 'utf8'), 'copy');
    assert.equal(disk.readOfflineShares(), undefined);
    await assert.rejects(app.handOverToBot(app.bots[0], 'Next', '', [], [], [], 'share-two'));
    assert.deepEqual(prefs, before);
    Object.assign(storage, { getSync, hasSync });
    app.loadOfflineBotShares();
    await app.handOverToBot(app.bots[0], 'Next', '', [], [], [], 'share-two');
    assert.deepEqual(restart().readOfflineShares().map(item => item.promptText), ['Hello', 'Next']);
    assert.equal(fs.readFileSync(file, 'utf8'), 'copy');
  });
}

test('a default receipt read cannot reopen a completed share', (t) => {
  const { restart, prefs, storage } = inbox(t);
  const share = incoming(restart());
  const id = JSON.stringify(['official', '', share.payload.id]);
  prefs.set('claims', JSON.stringify([{ id, hostId: 'h1', botId: 'bot-a' }]));
  const read = storage.getSync;
  storage.getSync = (key, fallback) => key === 'claims' ? fallback : read(key, fallback);
  const disk = restart();
  assert.deepEqual(disk.pendingShares(), []);
  assert.equal(disk.removePendingShare(share.payload.id, true), false);
  storage.getSync = read;
  assert.deepEqual(disk.readOfflineShares(), []);
  assert.deepEqual(disk.pendingShares(), []);
});

test('both new and previously drained preferences accept a first share', async (t) => {
  const { restart, context } = inbox(t);
  assert.deepEqual(restart().readOfflineShares(), []);
  fs.writeFileSync(join(context.preferencesDir, 'kettu-offline-bot-shares'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<preferences version="1.0"/>\n');
  const disk = restart();
  assert.deepEqual(disk.readOfflineShares(), []);
  await disk.writeOfflineShares([{ id: 'first', hostId: 'h1', botId: 'bot-a' }]);
  assert.equal(restart().readOfflineShares()[0].id, 'first');
  await disk.writeOfflineShares([]);
  assert.deepEqual(restart().readOfflineShares(), []);
});

test('a failed handoff cannot claim an edited note on same-process initialization', async (t) => {
  const { restart, context, storage, prefs } = inbox(t);
  const disk = restart();
  const item = incoming(disk);
  const app = offlineApp(disk);
  await app.handOverToBot(app.bots[0], 'Previous', '', [], [], [], 'share-previous');
  const before = new Map(prefs);
  const flush = storage.flush;
  storage.flush = async () => { throw new Error('full'); };
  await assert.rejects(app.handOverToBot(app.bots[0], 'Hello', '', [], [], [], item.payload.id));
  assert.ok(disk.savePendingShare({ ...item, note: 'Revised' }));
  storage.flush = flush;
  disk.initializeOfflineShares(context);
  assert.deepEqual(disk.pendingShares().map(entry => entry.note), ['Revised']);
  assert.deepEqual(prefs, before);
  const reloaded = restart();
  assert.deepEqual(reloaded.pendingShares().map(entry => entry.note), ['Revised']);
  const retry = offlineApp(reloaded);
  await retry.handOverToBot(retry.bots[0], 'Revised', '', [], [], [], item.payload.id);
  assert.deepEqual(restart().readOfflineShares().map(entry => entry.promptText), ['Previous', 'Revised']);
});

test('a tentative claim stays out of the inbox during flush and after a failed rollback', async (t) => {
  const { restart, context, deps, storage, prefs } = inbox(t);
  const disk = restart();
  const item = incoming(disk);
  const id = JSON.stringify(['official', '', item.payload.id]);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  storage.flush = () => { started.resolve(); return finish.promise; };
  const save = disk.writeOfflineShares([{ id, hostId: 'h1', botId: 'bot-a' }]);
  await started.promise;
  disk.initializeOfflineShares(context);
  assert.deepEqual(disk.readOfflineShares(), []);
  assert.equal(disk.savePendingShare({ ...item, note: 'Too soon' }), false);
  storage.deleteSync = () => { throw new Error('unavailable'); };
  finish.reject(new Error('full'));
  await assert.rejects(save, /full/);
  assert.ok(disk.savePendingShare({ ...item, note: 'Revised' }));
  deps.preferences.removePreferencesFromCacheSync = () => prefs.clear();
  disk.initializeOfflineShares(context);
  assert.deepEqual(disk.readOfflineShares(), []);
  assert.deepEqual(disk.pendingShares().map(entry => entry.note), ['Revised']);
});

test('a failed drain rolls back the receipt together with the queue', async (t) => {
  const { restart, prefs, storage } = inbox(t);
  const disk = restart();
  const item = incoming(disk);
  const id = JSON.stringify(['official', '', item.payload.id]);
  await disk.writeOfflineShares([{ id, hostId: 'h1', botId: 'bot-a' }]);
  const before = new Map(prefs);
  storage.flush = async () => { throw new Error('full'); };
  await assert.rejects(disk.writeOfflineShares([]), /full/);
  assert.deepEqual(prefs, before);
  assert.equal(restart().readOfflineShares()[0].id, id);
});

for (const missing of ['queue', 'claims']) {
  test('unreadable ' + missing + ' keeps the inbox, preferences and staged files intact', async (t) => {
    const { restart, deps, prefs, storage, filesDir } = inbox(t);
    const first = restart();
    const item = incoming(first);
    const file = join(deps.stagePath, '123456789abc-kept.txt');
    fs.writeFileSync(file, 'copy');
    const path = join(filesDir, 'shared-inbox.json');
    const original = fs.readFileSync(path, 'utf8');
    prefs.set('queue', JSON.stringify([{ id: 'older', hostId: 'h1', botId: 'bot-a' }]));
    const before = new Map(prefs);
    const read = storage.getSync;
    storage.getSync = (key, fallback) => key === missing ? '{' : read(key, fallback);
    const second = restart();
    const app = offlineApp(second);
    assert.deepEqual(second.pendingShares(), []);
    assert.equal(second.savePendingShare({ ...item, note: 'changed' }), false);
    assert.equal(second.removePendingShare(item.payload.id, true), false);
    await assert.rejects(app.handOverToBot(app.bots[0], 'Next', '', [], [], [], 'share-two'));
    assert.deepEqual(prefs, before);
    assert.equal(fs.readFileSync(path, 'utf8'), original);
    assert.equal(fs.readFileSync(file, 'utf8'), 'copy');
    const payload = kit.normalizeIncomingShareRecords('share-new', 2, [{ content: 'Next' }]);
    assert.ok(second.savePendingShare({ ...item, payload }));
    assert.deepEqual(second.pendingShares().map(entry => entry.payload.id), ['share-new']);
    storage.getSync = read;
    app.loadOfflineBotShares();
    assert.deepEqual(second.pendingShares().map(entry => entry.payload.id), ['share-one', 'share-new']);
    assert.deepEqual(second.readOfflineShares().map(entry => entry.id), ['older']);
  });
}

function sharePage(disk, store, payload) {
  const { Index } = load('pages/Index.ets', {
    ...kit, ...disk, backSteps: { notifyCover() {} }, emptyInstanceSnapshot: () => ({}),
    emptySecuritySnapshot: () => ({ locked: false }), $rawfile: () => '',
  });
  const index = Object.assign(new Index.struct(), { store, isGated: () => false });
  index.shareIntake.arrived({ seq: 1, owner: disk.shareOwner(), loading: false, payload });
  const { SystemShareSheet } = load('components/SystemShareSheet.ets', {
    ...kit, personalAgentCopy, scaledFont: size => size,
  });
  const sheet = () => open(SystemShareSheet, {
    store, palette: {}, lang: 'en', payload: index.shareView.payload,
    saved: id => index.savedShare(id), save: disk.savePendingShare,
    onBusyChange: busy => index.shareIntake.setBusy(busy),
    onClose: (ending, id) => index.closeShare(ending, id),
  });
  return { index, sheet };
}

test('an old draft completion keeps a newer inbox revision open', async (t) => {
  const { restart } = inbox(t);
  const disk = restart();
  const item = incoming(disk);
  const store = offlineApp(disk);
  const { index, sheet } = sharePage(disk, store, item.payload);
  const finish = Promise.withResolvers();
  store.saveSharedToDraft = () => finish.promise;
  const first = sheet();
  const pending = first.submitSaveDraft();
  assert.ok(first.submitting);
  first.aboutToDisappear();
  assert.ok(disk.savePendingShare({ ...item, note: 'Revised' }));
  const second = sheet();
  finish.resolve();
  await pending;
  assert.ok(index.shareView.open);
  assert.equal(second.noteText, 'Revised');
  assert.equal(restart().pendingShares()[0].note, 'Revised');
});

for (const fail of [false, true]) {
  test('a rebuilt sheet waits for the original handoff to ' + (fail ? 'fail' : 'finish'), async (t) => {
    const { restart, storage } = inbox(t);
    const disk = restart();
    const { payload } = incoming(disk);
    const store = offlineApp(disk);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    storage.flush = async () => {
      started.resolve();
      await finish.promise;
      if (fail) throw new Error('full');
    };
    const { index, sheet } = sharePage(disk, store, payload);
    const first = sheet();
    const pending = first.submitHandToIt();
    await started.promise;
    store.setDesktopLocked(true);
    first.aboutToDisappear();
    store.setDesktopLocked(false);
    const second = sheet();
    const [input] = all(second, 'TextInput');
    input.onChange[0]('Late edit');
    const before = [input.enabled[0], second.canSaveDraft(), second.canSubmitNow(), disk.pendingShares()[0].note];
    const replaced = disk.savePendingShare({ ...disk.pendingShares()[0], note: 'Stale input' });
    finish.resolve();
    await pending;
    assert.deepEqual(before, [false, false, false, '']);
    assert.equal(replaced, false);
    assert.equal(index.shareView.open, fail);
    if (fail) {
      const [retry] = all(second, 'TextInput');
      assert.equal(retry.enabled[0], true);
      retry.onChange[0]('Keep this edit');
      assert.equal(disk.pendingShares()[0].note, 'Keep this edit');
      storage.flush = async () => {};
      await second.submitHandToIt();
      assert.match(store.offlineBotShares[0].promptText, /Keep this edit/);
      assert.equal(index.shareView.open, false);
    } else {
      assert.deepEqual(disk.pendingShares(), []);
      assert.deepEqual(store.offlineBotShares.map(item => item.promptText), ['Hello']);
    }
  });
}

test('the inbox survives a sweep, belongs to one account and server, and deletes only on discard', async (t) => {
  const { restart, filesDir, accountSession, switchScope } = inbox(t);
  const store = restart();
  const original = join(filesDir, 'a b.txt');
  fs.writeFileSync(original, 'quote');
  const file = await store.stageSharedFileUri(pathToFileURL(original).href, 'a b.txt');
  fs.unlinkSync(original);
  const payload = kit.normalizeIncomingShareRecords('share-one', 1, [
    { content: 'Hello' }, { uri: file.stagedUri, content: 'caption', title: 'a b.txt' },
  ]);
  const record = { payload, owner: store.shareOwner(), note: '', hostId: '', projectPath: '', newSession: false };
  assert.equal(store.savePendingShare(record), true);
  const target = { ...record, note: '改过', hostId: 'h2', projectPath: '/p', newSession: true, agentId: 'pi' };
  assert.equal(store.savePendingShare(target), true);
  assert.equal(store.savePendingShare({ ...target, agentId: 7 }), false);
  const second = restart();
  assert.equal(fs.readFileSync(new URL(file.stagedUri), 'utf8'), 'quote');
  assert.equal(second.stagedShareFileExists(file.stagedUri), true);
  const [restored] = second.pendingShares();
  assert.equal(restored.agentId, 'pi');
  assert.deepEqual([restored.note, restored.hostId, restored.projectPath, restored.payload.combinedText],
    ['改过', 'h2', '/p', 'Hello\n\ncaption']);
  switchScope('company');
  assert.deepEqual(second.pendingShares(), []);
  switchScope('official');
  accountSession.state = { status: 'loading' };
  assert.equal(second.shareOwner(), '');
  assert.equal(second.savePendingShare({ ...record, owner: '', payload: kit.normalizeIncomingShareRecords('share-unknown', 1, [{ content: 'private' }]) }), false);
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'new' } } };
  assert.deepEqual(restart().pendingShares(), []);
  accountSession.state = { status: 'signedOut' };
  assert.equal(second.removePendingShare('share-one', true), true);
  assert.equal(second.stagedShareFileExists(file.stagedUri), false);
  assert.equal(fs.existsSync(new URL(file.stagedUri)), false);
  assert.deepEqual(restart().pendingShares(), []);
});

test('a failed inbox removal keeps the Bot claim across delivery and another restart', async (t) => {
  const { restart, filesDir, deps, accountSession } = inbox(t);
  const first = restart();
  const payload = JSON.parse(JSON.stringify(kit.normalizeIncomingShareRecords('share-one', 1, [{ content: 'Hello' }])));
  const record = { payload, owner: first.shareOwner(), note: '', hostId: '', projectPath: '', newSession: false };
  assert.ok(first.savePendingShare(record));
  const id = JSON.stringify(['official', '', payload.id]);
  await first.writeOfflineShares([{ id, scope: 'official', hostId: 'h1', botId: 'bot-a', promptText: 'Hello' }]);
  deps.fileIo.renameSync = () => { throw new Error('full'); };
  assert.equal(first.removePendingShare(payload.id, false), false);
  assert.deepEqual(first.pendingShares(), []);
  const second = restart();
  assert.deepEqual(second.pendingShares(), []);
  assert.deepEqual(second.readOfflineShares().map(item => item.id), [id]);
  await second.writeOfflineShares([]);
  const third = restart();
  assert.deepEqual(third.readOfflineShares(), []);
  assert.deepEqual(third.pendingShares(), []);
  assert.deepEqual(third.claims().map(item => [item.id, item.botId, item.promptText]), [[id, 'bot-a', 'Hello']]);
  const path = join(filesDir, 'shared-inbox.json');
  assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).length, 1);
  deps.fileIo.renameSync = fs.renameSync;
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'two' } } };
  const other = { ...record, owner: third.shareOwner(), note: 'Another account' };
  assert.ok(third.savePendingShare(other));
  assert.deepEqual(JSON.parse(fs.readFileSync(path, 'utf8')), [record, other]);
  const recovered = restart();
  assert.deepEqual(recovered.pendingShares(), [other]);
  assert.deepEqual(recovered.claims(), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path, 'utf8')), [other]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deps.preferences.getPreferencesSync().getSync('claims', ''), '');
});

test('startup removes ownerless shares and their copies only after saving the remaining inbox', (t) => {
  const { restart, filesDir, deps } = inbox(t);
  const store = restart();
  const path = join(filesDir, 'shared-inbox.json');
  const record = (name, owner) => {
    const file = join(deps.stagePath, '123456789abc-' + name + '.txt');
    fs.writeFileSync(file, name);
    const payload = kit.normalizeIncomingShareRecords('share-' + name, 1, [{ uri: pathToFileURL(file).href }]);
    return { owner, payload, note: '', newSession: false, hostId: '', projectPath: '' };
  };
  const keep = record('mine', store.shareOwner());
  const other = record('other', 'another');
  const unknown = record('unknown', '');
  const old = JSON.stringify([keep, unknown, other]);
  fs.writeFileSync(path, old);
  deps.fileIo.renameSync = () => { throw new Error('full'); };
  restart();
  assert.equal(fs.readFileSync(path, 'utf8'), old);
  assert.equal(fs.readdirSync(deps.stagePath).length, 3);
  deps.fileIo.renameSync = fs.renameSync;
  assert.deepEqual(restart().pendingShares().map((item) => item.payload.id), ['share-mine']);
  assert.equal(fs.readFileSync(path, 'utf8'), JSON.stringify([keep, other]));
  assert.deepEqual(fs.readdirSync(deps.stagePath).sort(), ['123456789abc-mine.txt', '123456789abc-other.txt']);
});

test('unreadable share metadata prevents sweeping or overwriting copies', (t) => {
  const { restart, filesDir, deps } = inbox(t);
  restart();
  const path = join(filesDir, 'shared-intake', 'keep.jpg');
  fs.writeFileSync(path, 'photo');
  deps.fileIo.readTextSync = () => '{';
  const store = restart();
  assert.equal(fs.readFileSync(path, 'utf8'), 'photo');
  assert.equal(store.savePendingShare({ owner: '', payload: { id: 'other', fileItems: [] } }), false);
});

function shareReceiver(t, afterCopy = () => {}) {
  const { restart, deps, accountSession, filesDir, switchScope } = inbox(t);
  const store = restart();
  const source = readFileSync(new URL('../main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');
  const code = stripTypeScriptTypes('class Ability { shareSeq = 0;\n' + source.slice(source.indexOf('  private isOtherAppsFile(')));
  const events = [];
  const opened = [];
  const scope = {
    ...deps, ...store, canIUse: () => true, PENDING_SYSTEM_SHARE_KEY: 'share', nextShareSequence: () => events.length + 1,
    systemShare: { getSharedData: async (want) => ({ getRecords: () => want.records ?? [] }) },
    AppStorage: { setOrCreate: (_, raw) => events.push(JSON.parse(raw)) },
    stageSharedFileUri: async (uri, name) => {
      opened.push(uri);
      if (uri.endsWith('denied')) return null;
      const sizeBytes = kit.SHARED_ATTACHMENT_MAX_BYTES + Number(uri.endsWith('large'));
      if (sizeBytes <= kit.SHARED_ATTACHMENT_MAX_BYTES) {
        fs.writeFileSync(join(deps.stagePath, '123456789abc-' + name), 'copy');
        await afterCopy(accountSession);
      }
      return { sizeBytes, oversized: sizeBytes > kit.SHARED_ATTACHMENT_MAX_BYTES,
        stagedUri: 'file://' + deps.stagePath + '/123456789abc-' + name };
    },
  };
  const ability = new Function(...Object.keys(scope), code + '\nreturn new Ability()')(...Object.values(scope));
  ability.context = { abilityInfo: { bundleName: 'own.app' } };
  const capture = async (want) => { await ability.captureSystemShare(want); return events.at(-1).payload; };
  return { capture, opened, events, accountSession, deps, filesDir, switchScope, store };
}

const removedScope = 'inst_' + 'a'.repeat(24);

for (const broken of ['shared-inbox.json', 'shared-inbox.json.tmp', 'shared-cancellations.json',
  'shared-cancellations.json.tmp', 'queue', 'claims']) {
  test('removal can finish after a persistent partial write to ' + broken, async t => {
    const { restart, switchScope, deps, filesDir, prefs } = inbox(t);
    const first = restart();
    const other = 'inst_' + 'b'.repeat(24);
    const queued = (scope, name) => {
      const copy = join(deps.stagePath, '123456789abc-' + name);
      fs.writeFileSync(copy, name);
      return { id: name, scope, hostId: 'h1', botId: 'bot-a', status: 'waiting_host',
        fileUris: [pathToFileURL(copy).href] };
    };
    const personal = queued('official', 'personal');
    const company = queued(other, 'other');
    const old = queued(removedScope, 'removed');
    await first.writeOfflineShares([personal, company, old]);
    const { path } = fileShare(first, deps);
    switchScope(removedScope);
    incoming(first);
    const raw = '[{"cut":"original-' + broken;
    if (broken.startsWith('shared-')) fs.writeFileSync(join(filesDir, broken), raw);
    else prefs.set(broken, raw);
    const unknown = join(deps.stagePath, '123456789abc-unidentified');
    fs.writeFileSync(unknown, 'unknown');
    let cleared = 0;
    const remove = disk => disk.purgeInstanceShares(removedScope, async scope => {
      assert.equal(scope, removedScope);
      cleared++;
    });
    if (!broken.endsWith('.tmp')) await assert.rejects(remove(restart()));
    await remove(restart());
    assert.ok(cleared > 0);
    await remove(restart());
    const cold = restart();
    assert.deepEqual(cold.pendingShares(), []);
    const rows = cold.readOfflineShares();
    assert.ok(rows);
    if (broken === 'queue') assert.deepEqual(rows, []);
    else {
      assert.deepEqual(rows.map(row => row.id), ['personal', 'other']);
      if (broken.startsWith('shared-cancellations')) {
        assert.deepEqual(rows.map(row => row.failure?.kind), ['cancel_failed', 'cancel_failed']);
      }
      assert.ok(!cold.stagedShareFileExists(old.fileUris[0]));
    }
    // Unknown files cannot be classified as orphans while a reference might be missing.
    if (!broken.startsWith('shared-cancellations')) assert.equal(fs.readFileSync(unknown, 'utf8'), 'unknown');
    for (const row of [personal, company]) assert.ok(cold.stagedShareFileExists(row.fileUris[0]));
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
    assert.ok(fs.readdirSync(filesDir, { recursive: true }).some(name => {
      const file = join(filesDir, name);
      return fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8') === raw;
    }), 'original bytes saved separately');
    switchScope('official');
    if (!['shared-inbox.json', 'queue', 'claims'].includes(broken)) {
      assert.equal(cold.pendingShares()[0].payload.id, 'share-one');
    }
    const next = { ...personal, id: 'new-share', fileUris: [] };
    await cold.writeOfflineShares([...rows, next]);
    assert.equal(restart().readOfflineShares().at(-1).id, next.id);
  });
}

test('an interrupted inbox ending inside a UTF-8 character preserves the original bytes', async t => {
  const { restart, filesDir } = inbox(t);
  const item = incoming(restart());
  const partial = Buffer.concat([Buffer.from('[{"note":"'), Buffer.from([0xe4])]);
  const path = join(filesDir, 'shared-inbox.json.tmp');
  fs.writeFileSync(path, partial);
  await restart().purgeInstanceShares(removedScope, async () => {});
  assert.equal(fs.existsSync(path), false);
  assert.ok(fs.readdirSync(filesDir).some(name => {
    const file = join(filesDir, name);
    return fs.statSync(file).isFile() && fs.readFileSync(file).equals(partial);
  }));
  assert.equal(restart().pendingShares()[0].payload.id, item.payload.id);
});

test('an interrupted inbox replacement keeps the other owner and never reopens a handoff', async t => {
  const { restart, filesDir, switchScope, deps } = inbox(t);
  const disk = restart();
  const { item, path } = fileShare(disk, deps);
  const other = { ...item, note: 'pending edit' };
  switchScope(removedScope);
  const removed = incoming(disk);
  const main = join(filesDir, 'shared-inbox.json');
  fs.writeFileSync(main, JSON.stringify([removed]));
  fs.writeFileSync(main + '.tmp', JSON.stringify([removed, other]));
  const second = restart();
  await second.purgeInstanceShares(removedScope, async () => {});
  switchScope('official');
  const cold = restart();
  assert.deepEqual(cold.pendingShares(), []);
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  assert.deepEqual(JSON.parse(fs.readFileSync(main + '.tmp', 'utf8')), JSON.parse(JSON.stringify([other])));
  incoming(cold);
  assert.equal(restart().pendingShares()[0].note, '');
  assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
});

for (const missing of ['read', 'key']) {
  test('a transient ' + missing + ' failure is never repaired as a damaged share record', async t => {
    const { restart, storage, prefs, deps } = inbox(t);
    const first = restart();
    const { path } = fileShare(first, deps);
    await first.writeOfflineShares([{ id: 'personal', scope: 'official', hostId: 'h1', botId: 'bot-a' }]);
    const saved = new Map(prefs);
    const { getSync } = storage;
    const { readTextSync } = deps.fileIo;
    if (missing === 'read') deps.fileIo.readTextSync = name => {
      if (name.endsWith('shared-inbox.json')) throw new Error('busy');
      return readTextSync(name);
    };
    else storage.getSync = (key, fallback) => key === 'queue' ? fallback : getSync(key, fallback);
    for (let i = 0; i < 2; i++) await assert.rejects(restart().purgeInstanceShares(removedScope, async () => {}));
    assert.deepEqual(prefs, saved);
    storage.getSync = getSync;
    deps.fileIo.readTextSync = readTextSync;
    const cold = restart();
    assert.equal(cold.readOfflineShares()[0].id, 'personal');
    assert.equal(cold.pendingShares()[0].payload.id, 'share-one');
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
  });
}

test('company share removal keeps other owners, their draft IDs and every referenced copy', async (t) => {
  const { restart, switchScope, accountSession, filesDir, deps, prefs } = inbox(t);
  const disk = restart();
  switchScope(removedScope);
  const { path, item } = fileShare(disk, deps);
  const copy = name => {
    const file = join(deps.stagePath, '123456789abc-' + name + '.txt');
    fs.writeFileSync(file, name);
    return pathToFileURL(file).href;
  };
  const shared = copy('inbox');
  const queued = copy('queue');
  const onlyBot = copy('bot');
  const outside = join(filesDir, '123456789abc-user.txt');
  fs.writeFileSync(outside, 'original');
  const payload = kit.normalizeIncomingShareRecords('share-both', 2, [{ uri: shared }]);
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'two' } } };
  assert.ok(disk.savePendingShare({ ...item, payload, owner: disk.shareOwner() }));
  switchScope('official');
  const personal = { ...item, payload, owner: disk.shareOwner() };
  assert.ok(disk.savePendingShare(personal));

  const bot = { hostId: 'h1', botId: 'bot-a', status: 'waiting_host' };
  const receipt = { ...bot, id: JSON.stringify([removedScope, '', item.payload.id]), scope: removedScope };
  const legacy = { ...bot, id: 'old', pairingKey: JSON.stringify([removedScope, 'h1', 0]),
    fileUris: [shared, queued, onlyBot, pathToFileURL(outside).href] };
  const other = { ...bot, id: 'other', scope: 'inst_' + 'b'.repeat(24), fileUris: [queued] };
  await disk.writeOfflineShares([receipt, legacy, other]);
  await disk.writeOfflineShares([legacy, other]);
  assert.equal(disk.claims().length, 1);
  const stops = join(filesDir, 'shared-cancellations.json');
  fs.writeFileSync(stops, JSON.stringify([legacy.id, other.id]));
  fs.writeFileSync(stops + '.tmp', JSON.stringify([receipt.id]));
  const inboxFile = join(filesDir, 'shared-inbox.json');
  const cleared = [];
  await disk.purgeInstanceShares(removedScope, async (scope, ids) => {
    assert.equal(scope, removedScope);
    assert.equal(JSON.parse(fs.readFileSync(inboxFile, 'utf8')).length, 3);
    cleared.push(...ids);
  });
  assert.deepEqual(cleared, [item.payload.id]);
  assert.deepEqual(disk.claims(), []);
  assert.ok(!prefs.get('claims'));
  assert.equal(fs.existsSync(path), false);
  assert.equal(disk.stagedShareFileExists(onlyBot), false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'original');
  for (const file of [stops, stops + '.tmp']) {
    if (fs.existsSync(file)) assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).every(id => id === other.id));
  }
  const cold = restart();
  assert.deepEqual(cold.pendingShares(), JSON.parse(JSON.stringify([personal])));
  assert.deepEqual(cold.readOfflineShares().map(row => [row.id, row.failure?.kind]), [[other.id, 'cancel_failed']]);
  assert.ok(cold.stagedShareFileExists(shared) && cold.stagedShareFileExists(queued));
  switchScope(removedScope);
  assert.deepEqual(cold.pendingShares(), []);
  accountSession.state = { status: 'signedOut' };
  assert.deepEqual(cold.pendingShares(), []);
});

test('company share removal waits for a Bot handoff and the live queue cannot put it back', async (t) => {
  const { restart, switchScope, deps, storage } = inbox(t);
  switchScope(removedScope);
  const disk = restart();
  const app = offlineApp({ ...disk, currentHostStorageScope: deps.currentHostStorageScope,
    LiveHost: { pairingKey: id => JSON.stringify([deps.currentHostStorageScope(), id, 0]) } });
  const { submit, path } = fileShare(disk, deps);
  const { started, finish } = pauseFlush(storage);
  const saving = submit(app);
  await started;
  switchScope('official');
  const removing = disk.purgeInstanceShares(removedScope, async () => {});
  finish.resolve();
  await Promise.all([saving, removing]);
  assert.equal(fs.existsSync(path), false);
  assert.equal(app.botShareClaims.size, 0);
  assert.deepEqual(app.queuedBotShares, []);
  assert.ok(await app.handOverToBot(app.bots[0], 'Personal', '', [], [], [], 'share-one'));
  assert.deepEqual(restart().readOfflineShares().map(row => row.promptText), ['Personal']);
});

for (const failure of ['read', 'draft', 'unlink', 'flush']) {
  test('company share removal retries after a failed ' + failure, async (t) => {
    const { restart, switchScope, deps, storage, prefs } = inbox(t);
    switchScope(removedScope);
    const first = restart();
    const { path } = fileShare(first, deps);
    await first.writeOfflineShares([{ id: 'old', scope: removedScope, hostId: 'h1', botId: 'bot-a' }]);
    const { unlinkSync } = deps.fileIo;
    const { flush } = storage;
    const queue = prefs.get('queue');
    if (failure === 'read') prefs.set('queue', '{');
    const disk = restart();
    if (failure === 'unlink') deps.fileIo.unlinkSync = file => {
      if (file === path) throw new Error('busy');
      unlinkSync(file);
    };
    if (failure === 'flush') storage.flush = async () => { throw new Error('full'); };
    switchScope('official');
    await assert.rejects(disk.purgeInstanceShares(removedScope, async () => {
      if (failure === 'draft') throw new Error('locked');
    }));
    if (failure === 'read') prefs.set('queue', queue);
    deps.fileIo.unlinkSync = unlinkSync;
    storage.flush = flush;
    const retry = failure === 'read' ? disk : restart();
    await retry.purgeInstanceShares(removedScope, async () => {});
    switchScope(removedScope);
    const cold = restart();
    assert.deepEqual(cold.pendingShares(), []);
    assert.deepEqual(cold.readOfflineShares(), []);
    assert.equal(fs.existsSync(path), false);
  });
}

test('company share removal invalidates a late system copy even on return to the same account', async (t) => {
  const copied = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { switchScope, capture, store, deps } = shareReceiver(t, () => {
    copied.resolve();
    return resume.promise;
  });
  const personal = store.beginShareIntake(store.shareOwner());
  switchScope(removedScope);
  const reading = capture({ uri: 'file://other/late.txt', parameters: { text: 'private' } });
  await copied.promise;
  switchScope('official');
  const removing = store.purgeInstanceShares(removedScope, async () => {});
  switchScope(removedScope);
  resume.resolve();
  await removing;
  assert.equal(await reading, null);
  assert.deepEqual(store.pendingShares(), []);
  assert.deepEqual(fs.readdirSync(deps.stagePath), []);
  switchScope('official');
  assert.ok(personal());
});

test('company share removal retries a discarded file and clears an interrupted inbox write', async t => {
  const { restart, switchScope, deps, filesDir } = inbox(t);
  switchScope(removedScope);
  const disk = restart();
  const { path, item } = fileShare(disk, deps);
  const unlink = deps.fileIo.unlinkSync;
  deps.fileIo.unlinkSync = file => {
    if (file === path) throw new Error('busy');
    unlink(file);
  };
  assert.ok(disk.removePendingShare(item.payload.id, true));
  const temp = join(filesDir, 'shared-inbox.json.tmp');
  switchScope('official');
  const personal = incoming(disk);
  fs.writeFileSync(temp, JSON.stringify([item]));
  await assert.rejects(disk.purgeInstanceShares(removedScope, async () => {}), /busy/);
  deps.fileIo.unlinkSync = unlink;
  await disk.purgeInstanceShares(removedScope, async () => {});
  assert.equal(fs.existsSync(path), false);
  assert.equal(fs.existsSync(temp), false);
  assert.deepEqual(disk.pendingShares(), [personal]);
});

test('company share removal waits for the original owner’s copy and retries an unfiled deletion', async (t) => {
  const { restart, switchScope, deps, filesDir } = inbox(t);
  const disk = restart();
  const source = join(filesDir, 'note.txt');
  fs.writeFileSync(source, 'original');
  const copying = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { read, unlinkSync } = deps.fileIo;
  deps.fileIo.read = async (fd, buffer) => {
    copying.resolve();
    await resume.promise;
    return read(fd, buffer);
  };
  switchScope(removedScope);
  const owner = disk.shareOwner();
  switchScope('official');
  const staging = disk.stageSharedFileUri(pathToFileURL(source).href, 'note.txt', owner);
  await copying.promise;
  deps.fileIo.unlinkSync = () => { throw new Error('busy'); };
  const removing = disk.purgeInstanceShares(removedScope, async () => {});
  const rejected = assert.rejects(removing, /busy/);
  resume.resolve();
  const file = await staging;
  await rejected;
  assert.ok(disk.stagedShareFileExists(file.stagedUri));
  deps.fileIo.unlinkSync = unlinkSync;
  await disk.purgeInstanceShares(removedScope, async () => { incoming(disk); });
  assert.equal(disk.stagedShareFileExists(file.stagedUri), false);
  assert.equal(fs.readFileSync(source, 'utf8'), 'original');
  assert.equal(restart().pendingShares()[0].payload.combinedText, 'Hello');
});

test('unknown account rejects a share before reading it or removes copies if ownership becomes unknown', async (t) => {
  const { capture, opened, events, accountSession, deps, filesDir } = shareReceiver(t, (session) => {
    session.state = { status: 'loading' };
  });
  const want = { uri: 'file://other/quote.pdf', parameters: { text: 'private' } };
  accountSession.state = { status: 'signingIn' };
  assert.equal(await capture(want), null);
  assert.deepEqual(opened, []);
  assert.equal(events.at(-1).error, 'login');
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'one' } } };
  assert.equal(await capture(want), null);
  assert.deepEqual(opened, [want.uri]);
  assert.equal(events.at(-1).error, 'login');
  assert.doesNotMatch(JSON.stringify(events), /private|quote/);
  assert.deepEqual(fs.readdirSync(deps.stagePath), []);
  assert.equal(fs.existsSync(join(filesDir, 'shared-inbox.json')), false);
});

test('ShareKit and direct Wants keep unique links, captions and only complete private files', async (t) => {
  const { capture, opened } = shareReceiver(t);
  const url = 'https://example.org/page';
  assert.equal((await capture({ uri: url })).combinedText, url);
  assert.equal(await capture({ uri: '/private/local' }), null);
  assert.equal(await capture({ uri: 'https:///bad' }), null);
  assert.equal((await capture({ parameters: { text: 'plain' } })).combinedText, 'plain');
  const direct = await capture({ uri: 'file://other/quote.pdf', type: 'application/pdf', parameters: { text: 'note' } });
  assert.deepEqual([direct.fileItems[0].title, direct.fileItems[0].kind, direct.combinedText], ['quote.pdf', 'file', 'note']);
  assert.equal(direct.fileItems[0].sizeBytes, 20 * 1024 * 1024);
  const mixed = await capture({ uri: url, records: [
    { uri: url, utd: 'general.hyperlink' }, { uri: 'file://other/a.jpg', content: 'caption' },
    { uri: 'file://other/denied' }, { uri: 'file://other/large' }, { uri: 'file://own.app/secret' },
    ...Array.from({ length: 20 }, (_, i) => ({ uri: 'file://other/' + i + '.jpg' })),
  ] });
  assert.equal(mixed.combinedText, url + '\n\ncaption');
  assert.deepEqual(mixed.unreadableNames, ['denied', 'secret']);
  assert.deepEqual(mixed.oversizedNames, ['large']);
  assert.deepEqual(mixed.droppedNames, ['19.jpg']);
  assert.equal(mixed.imageCount, 20);
  assert.equal(mixed.fileItems[0].title, 'a.jpg');
  assert.ok(!opened.includes('file://own.app/secret') && !JSON.stringify(mixed).includes('file://other/'));
});

test('even a parseable but incomplete file list prevents a sweep', (t) => {
  const { restart, filesDir, deps } = inbox(t);
  restart();
  const path = join(filesDir, 'shared-intake', '123456789abc-kept.jpg');
  fs.writeFileSync(path, 'photo');
  const payload = kit.normalizeIncomingShareRecords('share-one', 1, [{ uri: pathToFileURL(path).href }]);
  payload.fileItems = [];
  deps.fileIo.readTextSync = () => JSON.stringify([{ owner: 'a', note: '', newSession: false, projectPath: '', hostId: '', payload }]);
  restart();
  assert.equal(fs.readFileSync(path, 'utf8'), 'photo');
});

for (const damaged of ['claims', 'queue']) {
  test('an uncertain handoff can be recovered as a draft or discarded after repairing ' + damaged, async t => {
    const { restart, filesDir, prefs, deps } = inbox(t);
    const { item, path } = fileShare(restart(), deps);
    prefs.set(damaged, '[{"id":');
    const purge = () => restart().purgeInstanceShares(removedScope, async () => {});
    await assert.rejects(purge());
    await purge();
    const cold = restart();
    const pending = cold.pendingShares();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].reviewHandoff, true);
    assert.equal(pending[0].payload.combinedText, item.payload.combinedText);
    const app = offlineApp(cold);
    app.hosts[0].signal = 'connected';
    app.canUpload = () => true;
    const sheet = sharePage(cold, app, pending[0].payload).sheet();
    assert.ok(sheet.canSaveDraft());
    assert.equal(sheet.canSubmitNow(), false);
    await sheet.submitHandToIt();
    // A submission queued before the repair may still finish after the sheet closes.
    const id = JSON.stringify(['official', '', item.payload.id]);
    await assert.rejects(cold.writeOfflineShares([{ id, hostId: 'h1', botId: 'bot-a', promptText: 'First' }]));
    assert.deepEqual(cold.readOfflineShares(), []);
    assert.equal(fs.readFileSync(path, 'utf8'), 'copy');
    assert.ok(cold.removePendingShare(item.payload.id, true));
    assert.deepEqual(restart().pendingShares(), []);
    assert.equal(fs.existsSync(path), false);
    assert.ok(!fs.readFileSync(join(filesDir, 'shared-inbox.json.held'), 'utf8').includes(item.payload.id));
  });
}

test('personal inbox overwrites interrupted staging and sweeps unattached copies', t => {
  const { restart, filesDir, deps } = inbox(t, () => false);
  const { path } = fileShare(restart(), deps);
  const main = join(filesDir, 'shared-inbox.json');
  fs.writeFileSync(main, '[]');
  fs.writeFileSync(main + '.tmp', '[{"note":');
  const read = deps.fileIo.readTextSync;
  const extra = [];
  deps.fileIo.readTextSync = p => {
    if (p === main + '.tmp' || p === main + '.held') extra.push(p);
    return read(p);
  };
  const cold = restart();
  assert.ok(!fs.existsSync(path));
  incoming(cold);
  assert.ok(!fs.existsSync(main + '.tmp'));
  assert.equal(restart().pendingShares()[0].payload.combinedText, 'Hello');
  assert.deepEqual(extra, []);
});

test('an empty review list does not protect a later personal temporary file', t => {
  const { restart, filesDir, deps } = inbox(t, () => false);
  const main = join(filesDir, 'shared-inbox.json');
  fs.writeFileSync(main + '.held', '[]');
  fs.writeFileSync(main + '.tmp', '[{');
  const orphan = join(deps.stagePath, '123456789abc-unused.txt');
  fs.mkdirSync(deps.stagePath, { recursive: true });
  fs.writeFileSync(orphan, 'unused');
  const cold = restart();
  incoming(cold);
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(fs.existsSync(main + '.tmp'), false);
});
