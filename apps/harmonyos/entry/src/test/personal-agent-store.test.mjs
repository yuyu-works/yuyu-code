// What the app store keeps of content shared to a Bot (#408): drafts on disk and files on the computer.

import test from 'node:test';
import assert from 'node:assert/strict';

import { ATTACHMENT_COUNT } from '../main/ets/state/AttachmentDraft.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { openApp } from './app-store.mjs';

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
