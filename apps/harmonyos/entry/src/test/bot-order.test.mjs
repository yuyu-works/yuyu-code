// A computer keeps the order of its own Bots (`order` of bots.list, bots.setOrder, bot.orderChanged).
// Home follows it, and a move made here is this device's until the computer has taken it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseBotList } from '../main/ets/state/BotProtocol.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';

const HOST = 'h1';

function bot(id, createdAt) {
  return { id, name: id, handle: id, description: '', avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code', status: 'idle', createdAt, updatedAt: createdAt };
}

const BOTS = [bot('bot-a', 1), bot('bot-b', 2), bot('bot-c', 3)];

function loadStoreClass(deps) {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  return new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
}

/** The app's store over a computer whose Bot list is `list`; the test answers bots.setOrder itself. */
function harness(list, saved = {}) {
  const sent = [];
  const toasts = [];
  const Store = loadStoreClass({
    ...kit, ...drafts, ...sends, HostCallError, HostSessions, SessionSendCoordinator, rpcFailureWords,
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    currentHostStorageScope: () => 'official',
    accountSession: { state: { status: 'signedOut' } },
    askLinkConfirmation: () => true,
    effectiveAppLanguageTag: () => 'en',
    showAppToast: (message) => toasts.push(message),
    util: { generateRandomUUID: randomUUID },
    writeAppearancePref: (key, value) => { saved[key] = value; },
    writeStoredStringListPref: (key, values) => { saved[key] = values; },
    APPEARANCE_KEY_HOME_BOT_ORDER: 'order',
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent',
    AttachmentDraft: class {}, restoredTile: () => null, withSessionChanges: (s) => s, withThread: (s) => s,
    buildGlobalNeedItems: () => [], isSessionPending: () => false, pendingAskReadKey: () => '',
    readDraft: () => ({ text: '', held: [] }), writeDraft: async () => {}, normalizeLoadedDraft: (d) => d,
    IOS_PARITY_UI: true, forgetBotChatOrder: () => {}, pruneBotChatOrdersForHost: () => false,
  });
  const store = new Store();
  store.homeBotOrder = saved.order ?? '';
  store.botOrderUnsentHosts = saved.unsent ?? [];
  store.hosts = [{ id: HOST, name: 'Mac', connection: 'direct', signal: 'connected' }];
  const client = new HostSessions(HOST, 'Mac', async (raw) => {
    const request = JSON.parse(raw);
    if (request.method === 'bots.setOrder') {
      sent.push(request);
      return;
    }
    queueMicrotask(() => client.receive(request.method === 'bots.list'
      ? { type: 'response', id: request.id, result: list }
      : { type: 'error', id: request.id, error: { code: 'unknown_method', message: 'Unknown method' } }));
  }, (update) => store.receiveUpdate(HOST, update));
  store.clients.set(HOST, client);
  const shown = () => kit.orderHomeBots(store.bots, store.homeBotOrder, store.keptBotOrders()).map((b) => b.id);
  return {
    client, saved, sent, shown, store, toasts,
    move: (from, to) => store.moveHomeBotByIndex(from, to, shown().map((id) => kit.homeBotOrderId(HOST, id))),
    answer: async (order) => {
      client.receive({ type: 'event', event: { type: 'bot.orderChanged', order } });
      client.receive({ type: 'response', id: sent.at(-1).id, result: { order } });
      await settled();
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test('parseBotList tells an order a computer has not set from a computer that keeps none', () => {
  assert.deepEqual(parseBotList({ bots: BOTS, order: ['bot-b', 'bot-a'] }, HOST).order, ['bot-b', 'bot-a']);
  assert.deepEqual(parseBotList({ bots: BOTS, order: [] }, HOST).order, []);
  assert.equal(parseBotList({ bots: BOTS }, HOST).order, undefined);
});

test('HostSessions passes on an order and a personal agent another device changed', () => {
  const published = [];
  const sessions = new HostSessions(HOST, 'Mac', async () => {}, (update) => published.push(update));
  sessions.receive({ type: 'event', event: { type: 'bot.orderChanged', order: ['bot-b', 'bot-a'] } });
  sessions.receive({ type: 'event', event: { type: 'bot.personalChanged', personalBotId: 'bot-pa0001', routingMode: 'auto' } });
  assert.deepEqual(published.map((update) => update.botOrder ?? update.botPersonalState?.personalBotId), [
    ['bot-b', 'bot-a'],
    'bot-pa0001',
  ]);
});

test('Home shows a computer\'s order, and a move is this device\'s until the computer has taken it', async () => {
  const h = harness({ bots: BOTS, order: ['bot-c', 'bot-a', 'bot-b'] });
  await h.store.refreshBots(HOST);
  assert.deepEqual(h.shown(), ['bot-c', 'bot-a', 'bot-b']);
  assert.equal(h.sent.length, 0);

  h.client.receive({ type: 'event', event: { type: 'bot.orderChanged', order: ['bot-b', 'bot-c', 'bot-a'] } });
  assert.deepEqual(h.shown(), ['bot-b', 'bot-c', 'bot-a']);

  h.move(0, 2);
  assert.deepEqual(h.shown(), ['bot-c', 'bot-a', 'bot-b']);
  assert.deepEqual(h.sent.at(-1).params, { order: ['bot-c', 'bot-a', 'bot-b'] });
  assert.deepEqual(h.saved.unsent, [HOST]);

  // Another device moved one meanwhile, and the answer to the move here says where they ended up.
  await h.answer(['bot-c', 'bot-b', 'bot-a']);
  assert.deepEqual(h.shown(), ['bot-c', 'bot-b', 'bot-a']);
  assert.deepEqual(h.saved.unsent, []);
  assert.equal(h.sent.length, 1);
});

test('A move whose answer never came goes again with the computer\'s next list', async () => {
  const h = harness({ bots: BOTS, order: ['bot-a', 'bot-b', 'bot-c'] });
  await h.store.refreshBots(HOST);
  h.move(2, 0);
  h.client.cancelCalls('bots.setOrder');
  await settled();
  assert.deepEqual(h.shown(), ['bot-c', 'bot-a', 'bot-b']);
  assert.deepEqual(h.saved.unsent, [HOST]);
  assert.deepEqual(h.toasts, []);

  // The app was closed in between.
  const reopened = harness({ bots: BOTS, order: ['bot-a', 'bot-b', 'bot-c'] }, h.saved);
  await reopened.store.refreshBots(HOST);
  assert.deepEqual(reopened.shown(), ['bot-c', 'bot-a', 'bot-b']);
  assert.deepEqual(reopened.sent.map((request) => request.params), [{ order: ['bot-c', 'bot-a', 'bot-b'] }]);
  await reopened.answer(['bot-c', 'bot-a', 'bot-b']);
  assert.deepEqual(reopened.saved.unsent, []);
});

test('A device hands its own order over once, and only to a computer that has none', async () => {
  const own = { order: 'h1/bot-b\nh1/bot-a\nh1/bot-c' };
  const unset = harness({ bots: BOTS, order: [] }, { ...own });
  await unset.store.refreshBots(HOST);
  assert.deepEqual(unset.shown(), ['bot-b', 'bot-a', 'bot-c']);
  assert.deepEqual(unset.sent.map((request) => request.params), [{ order: ['bot-b', 'bot-a', 'bot-c'], ifUnset: true }]);
  // Another device was first.
  await unset.answer(['bot-c', 'bot-b', 'bot-a']);
  assert.deepEqual(unset.shown(), ['bot-c', 'bot-b', 'bot-a']);

  const untouched = harness({ bots: BOTS, order: [] });
  await untouched.store.refreshBots(HOST);
  assert.equal(untouched.sent.length, 0);

  const set = harness({ bots: BOTS, order: ['bot-c', 'bot-b', 'bot-a'] }, { ...own });
  await set.store.refreshBots(HOST);
  assert.deepEqual(set.shown(), ['bot-c', 'bot-b', 'bot-a']);
  assert.equal(set.sent.length, 0);
});

test('A computer that keeps no order leaves it to this device, and one that refuses shows its own', async () => {
  const older = harness({ bots: BOTS }, { unsent: [HOST] });
  await older.store.refreshBots(HOST);
  older.move(2, 0);
  assert.deepEqual(older.shown(), ['bot-c', 'bot-a', 'bot-b']);
  assert.equal(older.sent.length, 0);
  assert.deepEqual(older.saved.unsent, []);

  const h = harness({ bots: BOTS, order: ['bot-a', 'bot-b', 'bot-c'] });
  await h.store.refreshBots(HOST);
  h.move(2, 0);
  h.client.receive({ type: 'error', id: h.sent[0].id, error: { code: 'internal', message: 'The disk is full' } });
  await settled();
  assert.deepEqual(h.shown(), ['bot-a', 'bot-b', 'bot-c']);
  assert.deepEqual(h.toasts, ['The disk is full']);
  assert.equal(h.sent.length, 1);
});

test('an unreadable order receipt neither reports a refusal nor repeats the write', async () => {
  const h = harness({ bots: BOTS, order: ['bot-a', 'bot-b', 'bot-c'] });
  await h.store.refreshBots(HOST);
  h.move(2, 0);
  h.client.receive({ type: 'response', id: h.sent[0].id, result: {} });
  await settled();
  await h.store.refreshBots(HOST);
  assert.deepEqual(h.toasts, []);
  assert.equal(h.sent.length, 1);
});
