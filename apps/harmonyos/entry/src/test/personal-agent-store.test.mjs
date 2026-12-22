// What the app store keeps of content shared to a Bot (#408): drafts on disk and files on the computer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { ATTACHMENT_COUNT, AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { joinDraftText, normalizeLoadedDraft, serializeDraftForStorage } from '../main/ets/state/DraftTypes.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';

const SOURCE = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
  .replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

/** The app store on a disk that outlives it, connected to the computer `h1`. */
function openApp(disk = new Map()) {
  const app = { disk, calls: [], background: 0, uploads: 0, removed: [], answers: {} };
  const deps = {
    ...kit, ATTACHMENT_COUNT, AttachmentDraft, HostCallError, HostSessions, joinDraftText, normalizeLoadedDraft,
    personalAgentCopy, restoredTile, SessionSendCoordinator, withSessionChanges, withThread,
    util: { generateRandomUUID: randomUUID },
    accountSession: { state: { status: 'signedOut' } },
    showAppToast: () => {},
    readDraft: (id) => structuredClone(disk.get(id) ?? { text: '', held: [] }),
    writeDraft: async (id, draft) => {
      const stored = serializeDraftForStorage(draft);
      if (stored.text.length === 0 && stored.attachments === undefined) disk.delete(id);
      else disk.set(id, structuredClone(stored));
    },
    writeOfflineShares: async () => {},
    cleanupStagedShareFiles: () => {},
    attachmentName: (uri) => uri.split('/').pop(),
    prepareSharedFile: async () => ({ bytes: new Uint8Array(3), mimeType: 'text/plain', thumb: null }),
    finishInBackground: async (work) => {
      app.background++;
      try {
        return await work();
      } finally {
        app.background--;
      }
    },
  };
  const store = new Function(...Object.keys(deps), `${SOURCE}\nreturn new AppStore();`)(...Object.values(deps));
  store.effectiveAppLanguage = () => 'en';
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  store.connections.set('h1', { carriesBytes: true, personalAgentSupported: true });
  store.personalAgentSupportedByHost = { h1: true };
  store.clients.set('h1', {
    wire: new LiveSessions('h1', 'Mac'),
    async call(req) {
      app.calls.push({ method: req.method, params: req.params, background: app.background > 0 });
      if (req.method === 'attachments.add') {
        const name = req.params.source.name;
        return { attachment: { id: `up-${++app.uploads}`, name, type: 'text/plain' } };
      }
      if (req.method === 'attachments.remove') app.removed.push(req.params.id);
      if (req.method === 'bots.sendMain') return { botSendMain: { bot: store.bots[0], sessionId: 's-new' } };
      return app.answers[req.method] ?? {};
    },
  });
  app.store = store;
  return app;
}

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
