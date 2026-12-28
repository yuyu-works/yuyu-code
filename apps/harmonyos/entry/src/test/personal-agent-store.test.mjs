// What the app store keeps of content shared to a Bot (#408): drafts on disk and files on the computer.

import test from 'node:test';
import assert from 'node:assert/strict';

import { ATTACHMENT_COUNT } from '../main/ets/state/AttachmentDraft.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { HostCallError, HostRequestNotStarted, HostSessions } from '../main/ets/state/HostSessions.ts';
import { mayHaveArrived } from '../main/ets/state/PendingSend.ts';
import { shareRefusal } from '../main/ets/yuyu/YuyuBotRefusalText.ts';
import { shareFailureText } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';
import { BOT_SHARE_QUEUE_MAX, parseStoredBotShares } from '../../../yuyu_kit/src/main/ets/index.ts';

const bot = (overrides = {}) => parseBotView({
  id: 'bot-pa', name: 'My Assistant', handle: 'me', agentId: 'claude-code', targets: [],
  scope: { level: 'commands', web: false }, status: 'idle', createdAt: 1, updatedAt: 1, ...overrides,
}, 'h1');
const chat = { id: 'main', kind: 'main', sessionId: 's-1', title: 'Main', archived: false, createdAt: 1, updatedAt: 1 };
const share = (store, botId, sessionId, text, ...names) => store.saveSharedToDraft(
  'h1', botId, sessionId, text, names.map((name) => `file:///staged/${name}`), names, names.map(() => 'file'));
const names = (records) => records.map((record) => record.name);

test('what is shared to a Bot without a chat outlives the app and moves into its chat', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = openApp();
  first.store.bots = [bot()];
  await share(first.store, 'bot-pa', '', 'Quote for Li', 'a.pdf');
  await share(first.store, 'bot-pa', '', 'and this', 'b.pdf');

  const { store, disk, removed } = openApp(first.disk);
  store.bots = [bot()];
  const stored = store.botFirstDraft('h1', 'bot-pa');
  assert.equal(stored.text, 'Quote for Li\n\nand this');
  assert.deepEqual(names(stored.attachments), ['a.pdf', 'b.pdf']);

  store.bots = [bot({ mainSessionId: 's-1', chats: [chat] })];
  store.setDraft('h1/s-1', 'Hello');
  store.moveBotFirstDraft('h1', 'bot-pa', 'h1/s-1');
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.botFirstDraft('h1', 'bot-pa'), null);
  assert.deepEqual([...disk.keys()], ['h1/s-1']);
  assert.equal(disk.get('h1/s-1').text, 'Hello\n\nQuote for Li\n\nand this');
  assert.deepEqual(names(disk.get('h1/s-1').attachments), ['a.pdf', 'b.pdf']);
  assert.deepEqual(removed, []);
});

test('a share adds to a draft and leaves its files alone, also one still on its way', async () => {
  const { store, disk } = openApp();
  store.bots = [bot({ mainSessionId: 's-1', chats: [chat] })];
  disk.set('h1/s-1', {
    text: 'Before', held: [], attachments: [{ id: 'old', name: 'old.pdf', type: 'text/plain' }], attachmentHost: 'h1',
  });
  let picked;
  const upload = store.attachmentBox('h1/s-1', 'h1').add(
    { key: 'k', name: 'picked.pdf' }, () => new Promise((resolve) => { picked = resolve; }));

  await share(store, 'bot-pa', '', 'Shared', 'new.pdf');
  picked({ bytes: new Uint8Array(1), mimeType: 'text/plain', thumb: null });
  await upload;
  await store.persistDraft('h1/s-1');
  assert.equal(disk.get('h1/s-1').text, 'Before\n\nShared');
  assert.deepEqual(names(disk.get('h1/s-1').attachments), ['old.pdf', 'picked.pdf', 'new.pdf']);
});

test('files that do not fit into the draft are refused before they are sent', () => {
  const { store } = openApp();
  store.bots = [bot({ mainSessionId: 's-1', chats: [chat] })];
  const box = store.attachmentBox('h1/s-1', 'h1');
  for (let i = 0; i < ATTACHMENT_COUNT - 1; i++) box.addRecord({ id: `r-${i}`, name: 'x', type: 'text/plain' });
  assert.equal(store.sharedDraftStateFor('h1', 'bot-pa', '', 1), 'ready');
  assert.equal(store.sharedDraftStateFor('h1', 'bot-pa', '', 2), 'full');
  assert.equal(store.sharedDraftStateFor('h1', '', 'h1/s-1', 2), 'full');
  assert.equal(store.sharedDraftStateFor('h1', '', 'h1/s-2', 2), 'ready');
  store.hosts = [{ ...store.hosts[0], signal: 'connecting' }];
  assert.equal(store.sharedDraftStateFor('h1', 'bot-pa', '', 1), 'connecting');
});

test('a share is sent to its end when the user goes back to the other app', async () => {
  const { store, calls } = openApp();
  const target = bot();
  store.bots = [target];
  await store.handOverToBot(target, 'Quote for Li', 'a.pdf', ['file:///staged/a.pdf'], ['a.pdf'], ['file']);
  for (let i = 0; i < 20 && store.offlineBotShares.length > 0; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(store.offlineBotShares, []);
  await share(store, 'bot-pa', '', 'and this', 'b.pdf');
  assert.deepEqual(calls.map((call) => `${call.method} ${call.background}`), [
    'attachments.add true', 'bots.sendMain true', 'attachments.add true',
  ]);
});

test('a draft for a Bot goes away with the Bot and with its computer', async () => {
  for (const remove of [(store) => store.removeBotLocal('h1', 'bot-pa'), (store) => store.discardHostDrafts('h1')]) {
    const { disk } = await (async () => {
      const app = openApp();
      app.store.bots = [bot()];
      await share(app.store, 'bot-pa', '', 'Quote for Li');
      return app;
    })();
    assert.equal(disk.size, 1);
    const { store } = openApp(disk);
    store.bots = [bot()];
    remove(store);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(disk.size, 0);
  }
});

test('undo gives a job back and then forgets the rule, but not when the computer kept the job', async () => {
  const { store, calls, answers } = openApp();
  const job = (id) => ({ id, hostId: 'h1', botId: 'bot-b', status: 'queued', createdAt: 1, updatedAt: 1 });
  const undo = () => store.undoBotReassign(
    'h1', { request: job('req-2'), rememberedMemoryId: 'rule-1' }, { kind: 'bot', botId: 'bot-a' }, 'bot-pa');
  const asked = () => calls.splice(0).filter(({ method }) => ['bots.reassign', 'memory.remove'].includes(method))
    .map(({ method, params }) => [method, params]);
  const giveBack = ['bots.reassign', { requestId: 'req-2', target: { kind: 'bot', botId: 'bot-a' }, rememberRule: false }];

  answers['bots.reassign'] = { botReassignResult: { request: job('req-3'), rememberedMemoryId: null } };
  assert.equal(await undo(), true);
  assert.deepEqual(asked(), [giveBack, ['memory.remove', { scope: { layer: 'bot', botId: 'bot-pa' }, id: 'rule-1' }]]);

  answers['bots.reassign'] = { botReassignResult: { originalPromptUnavailable: true, rememberedMemoryId: null } };
  assert.equal(await undo(), false);
  assert.deepEqual(asked(), [giveBack]);
});

test('an artifact is read through its Bot only on a computer that knows personal assistants', () => {
  const { store } = openApp();
  const through = (deliverableSourceHostId) => store.proxyScopeForArtifact(
    { id: 'art_1', hostId: 'h1', version: 1, deliverableSourceHostId, deliverableSessionId: 'h1/s-1' });
  assert.deepEqual(through('h2'), { hostId: 'h2', sessionId: 's-1' });
  // The computer refuses to be asked to go through itself.
  assert.deepEqual(through('h1'), { hostId: null, sessionId: 's-1' });
  assert.deepEqual(through(null), { hostId: null, sessionId: 's-1' });
  assert.equal(through(undefined), undefined);
  store.connections.set('h1', { carriesBytes: true, personalAgentSupported: false });
  store.personalAgentSupportedByHost = { h1: false };
  assert.equal(through('h2'), undefined);
});

test('a computer keeps its assistant while its link changes path', () => {
  const { store } = openApp();
  const assistant = bot();
  store.personalBotIdByHost = { h1: assistant.id };
  // The path it moves to has not said yet what the computer can do.
  store.connections.set('h1', { carriesBytes: true, personalAgentSupported: false });
  assert.equal(store.isPersonalBot(assistant), true);
});

for (const problem of ['read', 'write', 'flush']) {
  test('draft recovery: a failed Bot transfer keeps its source and retries once after ' + problem, async () => {
    const { store, disk } = openApp(new Map(), { pendingShares: () => [] });
    const from = store.botFirstDraftId('h1', 'bot-pa');
    const to = 'h1/s-1';
    store.bots = [bot()];
    await store.saveSharedToDraft('h1', 'bot-pa', '', 'Quote', ['file:///staged/a.pdf'], ['a.pdf'], ['file'], 'one');
    const original = structuredClone(disk.get(from));
    store.bots = [bot({ mainSessionId: 's-1', chats: [chat] })];
    disk.set(to, { text: 'Hello', held: [] });
    const storage = store.draftStorage;
    const read = storage.read.bind(storage);
    const write = storage.write.bind(storage);
    storage.read = key => {
      if (key === to && problem === 'read') throw new Error('unavailable');
      return read(key);
    };
    storage.write = async (key, value) => {
      if (key === to) {
        if (problem === 'flush') await write(key, value);
        throw new Error(problem);
      }
      await write(key, value);
    };
    await store.moveBotFirstDraft('h1', 'bot-pa', to);
    await new Promise(setImmediate);
    assert.deepEqual(disk.get(from), original);
    if (problem === 'read') assert.equal(store.draftText(to), '');
    storage.read = read;
    storage.write = write;
    const retry = problem === 'flush' ? openApp(disk).store : store;
    await retry.moveBotFirstDraft('h1', 'bot-pa', to);
    await new Promise(setImmediate);
    assert.equal(disk.has(from), false);
    assert.equal(disk.get(to).text, 'Hello\n\nQuote');
    assert.deepEqual(names(disk.get(to).attachments), ['a.pdf']);
  });
}

test('draft recovery: a later edit to a Bot draft survives the target write', async () => {
  const { store, disk } = openApp();
  const from = store.botFirstDraftId('h1', 'bot-pa');
  store.setBotFirstDraft('h1', 'bot-pa', 'Quote', []);
  const gate = Promise.withResolvers();
  const write = store.draftStorage.write.bind(store.draftStorage);
  store.draftStorage.write = async (key, value) => {
    if (key === 'h1/s-1') await gate.promise;
    await write(key, value);
  };
  const moving = store.moveBotFirstDraft('h1', 'bot-pa', 'h1/s-1');
  assert.equal(disk.get(from)?.text, 'Quote');
  store.setBotFirstDraft('h1', 'bot-pa', 'Later', []);
  gate.resolve();
  await moving;
  assert.equal(disk.get(from).text, 'Later');
});

const settleShares = () => new Promise(resolve => setImmediate(resolve));

test('a queued share stays local until the lock notification and resumes once', async () => {
  const saved = [];
  const securityLock = { isLocked: true, canProcessShares: false };
  const { store, calls } = openApp(new Map(), {
    securityLock, writeOfflineShares: async items => { saved.push(structuredClone(items)); },
  });
  store.connections.get('h1').setDesktopLocked = () => {};
  store.setDesktopLocked(true);
  const target = bot();
  store.bots = [target];
  await store.handOverToBot(target, 'First', 'one', ['file:///staged/a.pdf'], ['a.pdf'], ['file']);
  await store.handOverToBot(target, 'Second', 'two', [], [], []);
  await store.flushOfflineBotShares('h1');
  await settleShares();
  assert.deepEqual(calls, []);
  assert.deepEqual(saved.at(-1).map(item => item.status), ['waiting_host', 'waiting_host']);
  securityLock.isLocked = false;
  securityLock.canProcessShares = true;
  store.setDesktopLocked(false);
  store.setDesktopLocked(false);
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'bots.sendMain', 'bots.sendMain']);
  assert.deepEqual(saved.at(-1), []);
});

function sharingApp(system = {}) {
  const securityLock = { isLocked: false, canProcessShares: true, snapshot: () => ({ enabled: true }) };
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'one' } } }, sessionGeneration: 1 };
  const toasts = [];
  const snapshots = [];
  const app = openApp(new Map(), {
    securityLock, accountSession, HostRequestNotStarted, shareFailureText, shareRefusal, mayHaveArrived,
    SharedFileError: class extends Error {},
    readOfflineShareClaims: () => [],
    writeOfflineShares: async items => snapshots.push(structuredClone(items)), ...system,
  });
  const { store } = app;
  store.signedInAccount = 'one';
  store.connections.get('h1').setDesktopLocked = () => {};
  store.bots = [bot()];
  store.showToast = text => toasts.push(text);
  const client = store.clients.get('h1');
  return {
    ...app, client, toasts, snapshots,
    lock(locked) {
      securityLock.isLocked = locked;
      securityLock.canProcessShares = !locked;
      store.setDesktopLocked(locked);
    },
    remove(what) {
      if (what === 'account') {
        accountSession.state.reading.account.id = 'two';
        accountSession.sessionGeneration++;
        store.botShareQueue().accountChanged();
      } else store.botShareQueue().removeHost('h1');
    },
    hand(text, ...names) {
      return store.handOverToBot(store.bots[0], text, text,
        names.map(name => 'file:///staged/' + name), names, names.map(() => 'file'));
    },
  };
}

test('a restored share with a saved queue entry is accepted only once', async () => {
  const first = sharingApp();
  const send = store => store.handOverToBot(store.bots[0], 'Copy', 'Copy', [], [], [], 'restored');
  first.store.hosts[0].signal = 'offline';
  const pending = send(first.store);
  assert.equal(send(first.store), pending);
  await pending;
  const next = sharingApp({ readOfflineShares: () => first.snapshots.at(-1) });
  next.store.loadOfflineBotShares();
  assert.equal(await send(next.store), true);
  await next.store.flushOfflineBotShares('h1');
  await settleShares();
  assert.deepEqual(next.calls.map(call => call.method), ['bots.sendMain']);
});

async function restoreBotShare() {
  const first = sharingApp();
  first.store.hosts[0].signal = 'offline';
  await first.store.handOverToBot(bot(), 'Original', 'Copy', [], [], [], 'share-copy');
  const next = sharingApp({ readOfflineShares: () => first.snapshots.at(-1) });
  next.store.hosts[0].signal = 'offline';
  next.store.loadOfflineBotShares();
  return next;
}

test('a restored Bot claim survives delivery before the inbox is closed', async () => {
  const { store, calls } = await restoreBotShare();
  const claims = structuredClone(store.offlineBotShares);
  store.hosts[0].signal = 'connected';
  await store.flushOfflineBotShares('h1');
  await settleShares();
  assert.equal(store.queuedBotShares.length, 0);
  assert.equal(await store.handOverToBot(bot(), 'Original', 'Copy', [], [], [], 'share-copy'), true);
  await settleShares();
  assert.deepEqual(calls.map(call => call.method), ['bots.sendMain']);

  const again = sharingApp({ readOfflineShares: () => [], readOfflineShareClaims: () => claims });
  again.store.loadOfflineBotShares();
  assert.equal(await again.store.handOverToBot(bot(), 'Original', 'Copy', [], [], [], 'share-copy'), true);
  await settleShares();
  assert.deepEqual(again.calls, []);
});

test('a restored Bot claim cannot confirm another target, note or attachment', async () => {
  const { store } = await restoreBotShare();
  const other = bot({ id: 'bot-b', name: 'Another' });
  store.bots = [bot(), other];
  const send = (target, text) => store.handOverToBot(target, text, 'Copy', [], [], [], 'share-copy');
  await assert.rejects(send(other, 'Edited'), /share_claim_changed/);
  await assert.rejects(send(other, 'Original'), /share_claim_changed/);
  await assert.rejects(send(bot(), 'Edited'), /share_claim_changed/);
  await assert.rejects(store.handOverToBot(bot(), 'Original', 'Copy',
    ['file:///staged/a.pdf'], ['a.pdf'], ['file'], 'share-copy'), /share_claim_changed/);
  assert.deepEqual(store.queuedBotShares.map(item => [item.botId, item.promptText]), [['bot-pa', 'Original']]);
});

test('a delivered Bot claim is released only after the inbox confirms removal', async () => {
  let writable = false;
  const { store, calls } = sharingApp({ removePendingShare: () => writable });
  const send = text => store.handOverToBot(bot(), text, 'Copy', [], [], [], 'share-copy');
  await send('Original');
  await settleShares();
  store.finishBotShare('share-copy');
  await assert.rejects(send('Edited'), /share_claim_changed/);
  writable = true;
  store.finishBotShare('share-copy');
  assert.equal(store.botShareClaims.size, 0);
  assert.deepEqual(calls.map(call => call.method), ['bots.sendMain']);
});

test('a share released by a change of owner before saving can be submitted again', async () => {
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'one' } } }, sessionGeneration: 1 };
  const { store, snapshots } = sharingApp({ accountSession });
  const send = () => store.handOverToBot(store.bots[0], 'Copy', 'Copy', [], [], [], 'one');
  const pending = send();
  accountSession.sessionGeneration++;
  accountSession.state.reading.account.id = 'two';
  store.botShareQueue().accountChanged();
  await assert.rejects(pending);
  assert.deepEqual(snapshots, []);
  accountSession.state.reading.account.id = 'one';
  assert.ok(await send());
  await settleShares();
});

test('the incoming share ID belongs to its original server and phone account', async () => {
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'one' } } } };
  let scope = 'official';
  const { store, calls } = sharingApp({ accountSession, currentHostStorageScope: () => scope });
  const submit = () => store.handOverToBot(store.bots[0], 'Note', 'Note', [], [], [], 'one-share');
  for (const [server, account] of [['official', 'one'], ['private', 'one'], ['private', 'two']]) {
    scope = server;
    accountSession.state.reading.account.id = account;
    store.botShareQueue().accountChanged();
    await submit();
    await settleShares();
    await submit();
    await settleShares();
  }
  assert.deepEqual(calls.map(call => call.method), Array(3).fill('bots.sendMain'));
});

test('sharing keeps finished attachments across a pause and preserves order', async () => {
  const app = sharingApp();
  const { client, calls, store, lock, hand } = app;
  const call = client.call;
  client.call = async (request, bytes, current, mode, _answering, gate) => {
    const answer = await call(request);
    if (calls.length === 1) {
      lock(true);
      app.gate = gate;
    }
    return answer;
  };
  await hand('first', 'one', 'two');
  await settleShares();
  await hand('second');
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add']);
  assert.equal(app.gate.paused(), true);
  lock(false);
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'attachments.add', 'bots.sendMain', 'bots.sendMain']);
  assert.deepEqual(calls.slice(0, 2).map(c => c.params.source.name), ['one', 'two']);
  assert.deepEqual(store.offlineBotShares, []);
});

test('a locked share reuses confirmed uploads across connection generations', async () => {
  const prepared = [];
  const { client, calls, store, lock } = sharingApp({
    prepareSharedFile: async uri => {
      prepared.push(uri);
      return { bytes: Uint8Array.of(1), mimeType: 'text/plain', thumb: null };
    },
  });
  const call = client.call;
  client.call = async (request, bytes, current, mode) => {
    assert.equal(mode, 'noReplay');
    assert.ok(current());
    const answer = await call(request);
    if (calls.length === 2) lock(true);
    if (request.method === 'attachments.held') return { heldAttachments: ['up-2'] };
    return answer;
  };
  const uris = ['file:///staged/a', 'file:///staged/b', 'file:///staged/c'];
  await store.handOverToBot(store.bots[0], 'Quote', 'Quote', uris, Array(3).fill('same.pdf'), Array(3).fill('file'));
  await settleShares();
  assert.deepEqual(prepared, uris.slice(0, 2));
  store.connections.get('h1').connectionGeneration = 1;
  lock(false);
  await settleShares();
  assert.equal(store.offlineBotShares[0].status, 'waiting_host');
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(calls.map(c => c.method), [
    'attachments.add', 'attachments.add', 'attachments.held', 'attachments.add', 'attachments.add', 'bots.sendMain',
  ]);
  assert.deepEqual(calls[2].params.ids, ['up-1', 'up-2']);
  assert.deepEqual(prepared, [uris[0], uris[1], uris[0], uris[2]]);
  assert.deepEqual(calls.at(-1).params.content.slice(1).map(part => part.ref.attachment.id), ['up-3', 'up-2', 'up-4']);
  assert.deepEqual(store.offlineBotShares, []);
});

// The first computer confirmed both files but the connection changed before the message left.
async function shareWithReceipts(system) {
  const { client, store, hand, snapshots, calls } = sharingApp(system);
  const call = client.call;
  client.call = async request => {
    const answer = await call(request);
    if (calls.length === 2) store.connections.get('h1').connectionGeneration = 1;
    answer.attachment.thumb = 'preview';
    return answer;
  };
  await hand('First', 'one', 'two');
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'attachments.add']);
  assert.equal(snapshots.at(-1)[0].status, 'waiting_host');
  assert.ok(!JSON.stringify(snapshots).includes('"thumb"'));
  return snapshots;
}

function restoreWithReceipts(snapshot, held) {
  const app = sharingApp({ readOfflineShares: () => parseStoredBotShares(JSON.stringify(snapshot)) });
  app.answers['attachments.held'] = { heldAttachments: held };
  const call = app.client.call;
  app.client.call = async (request, bytes, current, mode) => {
    assert.equal(mode, 'noReplay');
    assert.ok(current());
    const answer = await call(request);
    if (answer.attachment) answer.attachment.id = 'new-' + answer.attachment.id;
    return answer;
  };
  app.store.loadOfflineBotShares();
  return app;
}

test('restored uploads survive an unanswered held check and are sent in file order', async () => {
  const disk = JSON.stringify((await shareWithReceipts()).at(-1));
  const { client, store, calls } = sharingApp({ readOfflineShares: () => parseStoredBotShares(disk) });
  store.loadOfflineBotShares();
  const call = client.call;
  const checks = [];
  client.call = async (request, bytes, current, mode) => {
    assert.equal(mode, 'noReplay');
    assert.ok(current());
    if (request.method !== 'attachments.held') return call(request);
    checks.push(request.params.ids);
    if (checks.length === 1) throw new Error('timeout');
    if (checks.length === 2) return {};
    return { heldAttachments: ['up-2', 'up-1'] };
  };
  for (let n = 0; n < 2; n++) {
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(calls, []);
    assert.equal(store.offlineBotShares[0].status, 'waiting_host');
  }
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(checks, Array(3).fill(['up-1', 'up-2']));
  assert.deepEqual(calls.map(c => c.method), ['bots.sendMain']);
  assert.deepEqual(calls[0].params.content.slice(1).map(part => part.ref.attachment.id), ['up-1', 'up-2']);
});

test('a saved upload cannot follow a share to another account, server or pairing', async () => {
  const disk = JSON.stringify((await shareWithReceipts()).at(-1));
  for (const change of ['account', 'server', 'pairing', 'computer account']) {
    let scope = 'official';
    const app = sharingApp({ currentHostStorageScope: () => scope, readOfflineShares: () => parseStoredBotShares(disk) });
    const { store, calls } = app;
    store.loadOfflineBotShares();
    const id = store.offlineBotShares[0].id;
    if (change === 'account') app.remove('account');
    if (change === 'server') scope = 'elsewhere';
    if (change === 'pairing') store.hostPairingKey = () => JSON.stringify(['official', 'h1', 2]);
    if (change === 'computer account') store.savedHosts.set('h1', { id: 'h1', account: 'two' });
    await store.flushOfflineBotShares('h1');
    await store.retryOfflineBotShare(id);
    assert.deepEqual(calls, [], change);
  }
});

test('a local share cannot reuse uploads after acquiring a phone account', async () => {
  const saved = await shareWithReceipts({ accountSession: { state: { status: 'signedOut' } } });
  const { store, calls } = restoreWithReceipts(saved.at(-1), ['up-1', 'up-2']);
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'attachments.add', 'bots.sendMain']);
});

test('a restart between uploads still needs confirmation before reusing the first file', async () => {
  const snapshots = await shareWithReceipts();
  const checkpoint = snapshots.find(items => items[0]?.status === 'sending' && items[0].uploads);
  const { store, calls } = restoreWithReceipts(checkpoint, ['up-1']);
  await store.flushOfflineBotShares('h1');
  const [item] = store.offlineBotShares;
  assert.equal(item.failure.kind, 'uncertain');
  assert.deepEqual(calls, []);
  await store.retryOfflineBotShare(item.id);
  assert.deepEqual(calls.map(c => c.method), ['attachments.held', 'attachments.add', 'bots.sendMain']);
  assert.deepEqual(calls[0].params.ids, ['up-1']);
  assert.equal(calls[1].params.source.name, 'two');
  assert.deepEqual(calls[2].params.content.slice(1).map(part => part.ref.attachment.id), ['up-1', 'new-up-1']);
});

test('a receipt is bound to the original share, recipient and staged file slot', async () => {
  const [saved] = (await shareWithReceipts()).at(-1);
  const restore = item => parseStoredBotShares(JSON.stringify([item]))[0].uploads.files.map(f => f.record?.id);
  for (const field of ['accountId', 'scope', 'pairingKey', 'hostAccountId', 'hostId', 'botId', 'id']) {
    assert.deepEqual(restore({ ...saved, [field]: 'different' }), [undefined, undefined], field);
  }
  assert.deepEqual(restore({ ...saved, fileUris: ['file:///staged/another', saved.fileUris[1]] }), [undefined, 'up-2']);
  assert.deepEqual(restore({ ...saved, fileNames: ['one', 'renamed'] }), ['up-1', undefined]);
  assert.deepEqual(restore({ ...saved, uploads: { ...saved.uploads, files: [null, {}] } }), [undefined, undefined]);
});

for (const lost of ['attachments.add', 'bots.sendMain']) {
  test('lost ' + lost + ' after an upload never replays the share, even across restart', async () => {
    const first = sharingApp();
    const call = first.client.call;
    first.client.call = async (request, bytes, current) => {
      assert.ok(current());
      const answer = await call(request);
      if (request.method === lost && first.calls.length > 1) throw new Error('Request cancelled');
      return answer;
    };
    await first.hand('First', 'one', 'two');
    await settleShares();
    await first.store.flushOfflineBotShares('h1');
    const message = lost === 'bots.sendMain';
    assert.deepEqual(first.calls.map(c => c.method), message ?
      ['attachments.add', 'attachments.add', 'bots.sendMain'] : ['attachments.add', 'attachments.add']);
    const confirmed = message ? ['up-1', 'up-2'] : ['up-1'];
    const next = restoreWithReceipts(first.snapshots.at(-1), confirmed);
    await next.store.flushOfflineBotShares('h1');
    assert.deepEqual(next.calls, []);
    const [stopped] = next.store.offlineBotShares;
    assert.equal(stopped.failure.kind, message ? 'uncertain' : 'attachment_uncertain');
    await next.store.retryOfflineBotShare(stopped.id);
    assert.deepEqual(next.calls[0].params.ids, confirmed);
    assert.deepEqual(next.calls.map(c => c.method), message ?
      ['attachments.held', 'bots.sendMain'] : ['attachments.held', 'attachments.add', 'bots.sendMain']);
    assert.deepEqual(next.store.offlineBotShares, []);
  });
}

test('a share still waiting for the first write uses its uploaded file when access returns', async () => {
  const app = sharingApp();
  const { client, calls, store, lock, hand } = app;
  const call = client.call;
  let waiting = true;
  client.call = async (request, bytes, current) => {
    if (request.method === 'bots.sendMain' && waiting) {
      waiting = false;
      lock(true);
      if (current && !current()) throw new Error('offline');
    }
    return call(request);
  };
  await hand('one', 'photo');
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add']);
  lock(false);
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'bots.sendMain']);
  assert.deepEqual(store.offlineBotShares, []);
});

for (const outcome of ['success', 'refused', 'timeout', 'internal', 'host_restarted', 'disconnect', 'host_offline', 'unavailable']) {
  test('a Bot receipt during a pause is settled only once after return: ' + outcome, async () => {
    const { client, store, lock, hand, toasts } = sharingApp();
    const pending = Promise.withResolvers();
    const sent = [];
    store.bots = [bot({ mainSessionId: 's-1', chats: [chat] })];
    const answer = { botSendMain: { bot: store.bots[0], sessionId: 's-1' } };
    client.call = (request, bytes, current, mode) => {
      if (current && !current()) throw new Error('offline');
      sent.push([request.method, mode]);
      return pending.promise;
    };
    await hand('first');
    await settleShares();
    lock(true);
    if (outcome === 'success') pending.resolve(answer);
    else if (outcome === 'disconnect') pending.reject(new Error('Request cancelled'));
    else pending.reject(new HostCallError(outcome === 'refused' ? 'conflict' : outcome, outcome));
    await settleShares();
    assert.deepEqual(toasts, []);
    assert.equal(store.offlineBotShares[0].status, 'sending');
    lock(false);
    await settleShares();
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(sent, [['bots.sendChat', 'noReplay']]);
    if (outcome === 'success') assert.deepEqual(store.offlineBotShares, []);
    else {
      assert.equal(store.offlineBotShares[0].status, 'failed');
      assert.equal(store.offlineBotShares[0].failure.kind, outcome === 'refused' ? 'refused' : 'uncertain');
    }
    assert.equal(toasts.length, 1);
  });
}

for (const change of ['account', 'host']) {
  for (const stage of ['upload', 'receipt']) {
    test('a paused share releases its files and ignores a late ' + stage + ' after removing the ' + change, async () => {
      const discarded = [];
      const { client, store, lock, hand, remove, toasts } = sharingApp({
        cleanupStagedShareFiles: uris => discarded.push(...uris),
      });
      const pending = Promise.withResolvers();
      const sent = [];
      const call = client.call;
      client.call = (request, bytes, current) => {
        if (current && !current()) throw new Error('offline');
        sent.push(request.method);
        return sent.length === (stage === 'upload' ? 1 : 2) ? pending.promise : call(request);
      };
      await hand('first', 'photo');
      await hand('second', 'video');
      await settleShares();
      lock(true);
      remove(change);
      pending.resolve(stage === 'upload' ? { attachment: { id: 'a', name: 'photo' } } :
        { botSendMain: { bot: bot({ name: 'Late' }), sessionId: 's' } });
      await settleShares();
      lock(false);
      await settleShares();
      assert.deepEqual(sent, stage === 'upload' ? ['attachments.add'] : ['attachments.add', 'bots.sendMain']);
      assert.deepEqual(discarded, ['file:///staged/photo', 'file:///staged/video']);
      assert.deepEqual(store.offlineBotShares, []);
      assert.equal(store.bots[0].name, 'My Assistant');
      assert.deepEqual(toasts, []);
    });
  }
}

test('sharing waits through file preparation and does not cross into a different sign-in', async () => {
  for (const change of [false, true]) {
    const file = Promise.withResolvers();
    const app = sharingApp({ prepareSharedFile: () => file.promise });
    await app.hand('first', 'photo');
    await settleShares();
    app.lock(true);
    file.resolve({ bytes: Uint8Array.of(1), mimeType: 'text/plain', thumb: null });
    await settleShares();
    assert.deepEqual(app.calls, []);
    if (change) app.remove('account');
    app.lock(false);
    await settleShares();
    assert.deepEqual(app.calls.map(c => c.method), change ? [] : ['attachments.add', 'bots.sendMain']);
    assert.deepEqual(app.store.offlineBotShares, []);
  }
});

test('a receipt for a shared Bot message is checked before publishing to the store', async () => {
  const { store, lock, hand, toasts } = sharingApp();
  const published = [];
  let request;
  const client = new HostSessions('h1', 'Mac', async (raw, bytes, onRaw, current) => {
    if (current && !current()) throw new Error('offline');
    request = JSON.parse(raw);
  }, update => published.push(update));
  store.clients.set('h1', client);
  await hand('message');
  await settleShares();
  lock(true);
  client.receive({ type: 'response', id: request.id, result: { bot: bot({ name: 'Returned' }), sessionId: 's-1' } });
  await settleShares();
  assert.equal(published.filter(u => u.botChanged).length, 0);
  assert.equal(store.bots[0].name, 'My Assistant');
  assert.deepEqual(toasts, []);
  lock(false);
  await settleShares();
  assert.equal(store.bots[0].name, 'Returned');
  assert.equal(toasts.length, 1);
  assert.deepEqual(store.offlineBotShares, []);
  client.close();
});

test('a share saved to an existing draft does not start a file transfer while paused', async () => {
  const { store, lock, calls } = sharingApp();
  lock(true);
  const pending = share(store, 'bot-pa', '', 'Quote', 'article.pdf');
  await settleShares();
  assert.deepEqual(calls, []);
  lock(false);
  await pending;
  assert.deepEqual(calls.map(c => c.method), ['attachments.add']);
});

test('sharing in the background still runs immediately with app lock off', async () => {
  const { store, calls, hand } = sharingApp({ securityLock: {
    isLocked: false, canProcessShares: true, snapshot: () => ({ enabled: false }),
  } });
  store.foreground = false;
  await hand('first', 'photo');
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['attachments.add', 'bots.sendMain']);
  assert.deepEqual(store.offlineBotShares, []);
});

test('a share that never reached the wire waits for its computer', async () => {
  const { client, store, hand, calls } = sharingApp();
  const send = client.call;
  client.call = async () => { throw new HostRequestNotStarted('offline'); };
  await hand('first');
  await settleShares();
  assert.equal(store.offlineBotShares[0].status, 'waiting_host');
  client.call = send;
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(calls.map(c => c.method), ['bots.sendMain']);
  assert.deepEqual(store.offlineBotShares, []);
});

test('a missing attachment receipt cannot produce a message or another automatic upload', async () => {
  const { client, store, hand, lock } = sharingApp();
  const sent = [];
  client.call = async (request, bytes, current) => {
    if (current && !current()) throw new Error('offline');
    sent.push(request.method);
    lock(true);
    throw new Error('Request cancelled');
  };
  await hand('first', 'photo');
  await settleShares();
  lock(false);
  await settleShares();
  await store.flushOfflineBotShares('h1');
  assert.deepEqual(sent, ['attachments.add']);
  assert.equal(store.offlineBotShares[0].failure.kind, 'attachment_uncertain');
});

for (const code of ['internal', 'timeout', 'conflict']) {
  test('shared file delivery handles the computer response ' + code, async () => {
    const { client, store, hand } = sharingApp();
    client.call = async () => { throw new HostCallError(code, 'Upload failed'); };
    await hand('first', 'photo');
    await settleShares();
    assert.equal(store.offlineBotShares[0].failure.kind, code === 'conflict' ? 'refused' : 'attachment_uncertain');
  });
}

test('a queued share holds its place across a background grace period', async () => {
  const securityLock = { isLocked: false, canProcessShares: false, snapshot: () => ({ enabled: true }) };
  const { store, calls, hand } = sharingApp({ securityLock });
  store.foreground = false;
  await hand('first');
  await settleShares();
  assert.deepEqual(calls, []);
  securityLock.canProcessShares = true;
  store.setDesktopLocked(false);
  await settleShares();
  assert.deepEqual(calls, []);
  store.foreground = true;
  store.setDesktopLocked(false);
  await settleShares();
  assert.deepEqual(calls.map(c => c.method), ['bots.sendMain']);
});

for (const change of ['same', 'login', 'logout', 'logout before hosts', 'computer account', 'server', 'pairing']) {
  test('an offline local Bot share stays with its original owner after ' + change, async () => {
    const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
    let scope = 'official';
    let pairing = 'original';
    let disk;
    const make = () => {
      const app = sharingApp({
        accountSession, currentHostStorageScope: () => scope,
        LiveHost: { pairingKey: id => JSON.stringify([scope, id, pairing]) },
        readOfflineShares: () => parseStoredBotShares(disk),
        writeOfflineShares: async items => { disk = JSON.stringify(items); },
      });
      app.store.savedHosts.set('h1', { id: 'h1', account: 'one' });
      return app;
    };
    const first = make();
    first.store.hosts[0].signal = 'offline';
    await first.hand('offline');
    assert.deepEqual(first.calls, []);
    if (change === 'logout before hosts') first.store.savedHosts.clear();
    if (change === 'login' || change.startsWith('logout')) {
      accountSession.state = { status: 'signedIn', reading: { account: { id: 'one' } } };
      first.store.botShareQueue().accountChanged();
      await settleShares();
    }
    if (change.startsWith('logout')) {
      accountSession.state = { status: 'signedOut' };
      first.store.botShareQueue().accountChanged();
      await settleShares();
    }
    if (change === 'server') scope = 'private';
    if (change === 'pairing') pairing = 'replacement';
    const next = make();
    next.store.loadOfflineBotShares();
    if (change === 'computer account' || change === 'logout') {
      next.store.savedHosts.get('h1').account = 'two';
      accountSession.state = { status: 'signedIn', reading: { account: { id: 'two' } } };
      next.store.botShareQueue().accountChanged();
    }
    await next.store.flushOfflineBotShares('h1');
    assert.deepEqual(next.calls.map(call => call.method), ['same', 'login'].includes(change) ? ['bots.sendMain'] : []);
    if (change === 'pairing') {
      assert.deepEqual(next.store.offlineBotShares.map(item => [item.promptText, item.status]), [['offline', 'failed']]);
      const [stale] = next.store.offlineBotShares;
      await next.store.retryOfflineBotShare(stale.id);
      assert.deepEqual(next.calls, []);
      assert.equal(await next.store.cancelOfflineBotShare(stale.id), true);
      assert.deepEqual(parseStoredBotShares(disk), []);
    }
    assert.deepEqual(next.store.offlineBotShares, []);
    if (change.startsWith('logout')) assert.deepEqual(parseStoredBotShares(disk), []);
  });
}

function storedShare(id, accountId = 'one', scope = 'official') {
  return { id, hostId: 'h1', botId: 'bot-pa', accountId, hostAccountId: 'one',
    pairingKey: JSON.stringify([scope, 'h1', 'original']), promptText: id, status: 'waiting_host' };
}

function restoredShares(items, status = 'signedIn') {
  const accountSession = { state: { status, reading: { account: { id: 'one' } } } };
  const state = { disk: JSON.stringify(items), scope: 'official', version: 'original', removed: [] };
  const app = sharingApp({
    accountSession, currentHostStorageScope: () => state.scope,
    LiveHost: { pairingKey: id => JSON.stringify([state.scope, id, state.version]) },
    readOfflineShares: () => parseStoredBotShares(state.disk),
    writeOfflineShares: async shares => { state.disk = JSON.stringify(shares); },
    cleanupStagedShareFiles: files => state.removed.push(...files),
  });
  app.store.hosts[0].signal = 'offline';
  const host = { id: 'h1', account: 'one' };
  app.store.savedHosts.set('h1', host);
  return { ...app, state, accountSession, host };
}

for (const change of ['computer account', 'pairing', 'legacy']) {
  test('a changed recipient stays visible and removable after ' + change, async () => {
    const old = storedShare('original note');
    old.fileUris = ['file:///staged/old.png'];
    if (change === 'legacy') {
      delete old.pairingKey;
      delete old.hostAccountId;
    }
    const { store, state, host, calls } = restoredShares([old]);
    if (change === 'pairing') state.version = 'new';
    if (change === 'computer account') host.account = 'two';
    store.loadOfflineBotShares();
    await settleShares();
    assert.deepEqual(store.offlineBotShares.map(item => [item.promptText, item.status]), [['original note', 'failed']]);
    const [item] = parseStoredBotShares(state.disk);
    assert.equal(item.status, 'failed');
    assert.deepEqual(state.removed, []);
    state.version = 'original';
    host.account = 'one';
    store.loadOfflineBotShares();
    store.hosts[0].signal = 'connected';
    await store.flushOfflineBotShares('h1');
    await store.retryOfflineBotShare(item.id);
    assert.deepEqual(calls, []);
    assert.equal(store.offlineBotShares[0].status, 'failed');
    assert.equal(await store.cancelOfflineBotShare(item.id), true);
    assert.deepEqual(state.removed, old.fileUris);
    assert.deepEqual(parseStoredBotShares(state.disk), []);
  });
}

test('a new pairing keeps the warning to check an unconfirmed message before sharing again', async () => {
  const { store, state, calls } = restoredShares([{ ...storedShare('sent'), status: 'sending' }]);
  state.version = 'new';
  store.loadOfflineBotShares();
  const [item] = store.offlineBotShares;
  assert.equal(item.failure.kind, 'uncertain');
  assert.match(shareFailureText(item, 'Assistant', 'en'), /Check the conversation/);
  assert.match(shareFailureText(item, 'Assistant', 'zh'), /先看看对话/);
  await store.retryOfflineBotShare(item.id);
  assert.equal(store.offlineBotShares[0].status, 'failed');
  assert.deepEqual(calls, []);
  await settleShares();
});

for (const wait of ['phone', 'hosts']) {
  test('a changed pairing waits for the ' + wait + ' to load before reporting a failure', async () => {
    const { store, accountSession, host, state } = restoredShares([storedShare('first')], wait === 'phone' ? 'loading' : 'signedIn');
    state.version = 'new';
    if (wait === 'hosts') store.savedHosts.clear();
    store.loadOfflineBotShares();
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(store.offlineBotShares, []);
    assert.equal(parseStoredBotShares(state.disk)[0].status, 'waiting_host');
    store.savedHosts.set('h1', host);
    accountSession.state.status = 'signedIn';
    store.botShareQueue().accountChanged();
    assert.deepEqual(store.offlineBotShares.map(item => item.status), ['failed']);
  });
}

test('a new phone account clears its own server only and leaves the other server intact', async () => {
  const { store, state } = restoredShares([storedShare('mine'), storedShare('old', 'two'), storedShare('other', 'two', 'private')]);
  store.loadOfflineBotShares();
  await settleShares();
  assert.deepEqual(store.offlineBotShares.map(item => item.id), ['mine']);
  assert.deepEqual(parseStoredBotShares(state.disk).map(item => item.id), ['mine', 'other']);
});

test('only visible items fill the queue, including local shares awaiting removal', async () => {
  const foreign = Array.from({ length: BOT_SHARE_QUEUE_MAX }, (_, index) => storedShare('item-' + index, 'one', 'private'));
  const { store, hand, state, calls } = restoredShares(foreign);
  store.loadOfflineBotShares();
  assert.deepEqual(store.offlineBotShares, []);
  assert.equal(await hand('local'), true);
  store.botShareQueue().removeHost('h1');
  await settleShares();
  state.scope = 'private';
  state.version = 'new';
  store.loadOfflineBotShares();
  assert.equal(store.offlineBotShares.length, BOT_SHARE_QUEUE_MAX);
  assert.ok(store.offlineBotShares.every(item => item.status === 'failed'));
  assert.equal(await hand('full'), false);
  assert.equal(await store.cancelOfflineBotShare('item-0'), true);
  assert.equal(await hand('fits'), true);
  assert.deepEqual(calls, []);
  state.scope = 'official';
  assert.deepEqual(store.offlineBotShares, []);
  state.scope = 'private';
  assert.equal(store.offlineBotShares.length, BOT_SHARE_QUEUE_MAX);
});

for (const status of ['signedOut', 'loading', 'storage', 'signedIn']) {
  test('a paired local share respects the phone account while ' + status, async () => {
    const state = status === 'storage' ? { status: 'signedOut', error: 'storage' } :
      status === 'signedIn' ? { status, reading: { account: { id: 'other' } } } : { status };
    const accountSession = { state, sessionGeneration: 1 };
    const securityLock = { isLocked: false, canProcessShares: true, snapshot: () => ({ enabled: false }) };
    const { hand, store, calls } = sharingApp({ accountSession, securityLock });
    store.savedHosts.set('h1', { id: 'h1', account: 'owner' });
    store.signedInAccount = state.reading?.account.id;
    await hand('local');
    await settleShares();
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(calls.map(call => call.method), status === 'signedOut' ? ['bots.sendMain'] : []);
    if (status === 'loading' || status === 'storage') {
      accountSession.state = { status: 'signedOut' };
      store.accountChanged();
      await settleShares();
      assert.deepEqual(calls.map(call => call.method), ['bots.sendMain']);
    }
    if (status !== 'signedIn') assert.deepEqual(store.offlineBotShares, []);
  });
}
