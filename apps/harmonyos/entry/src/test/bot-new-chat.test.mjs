// A new Bot chat and what is sent in it while older states of the Bot come late over a slow connection
// (#1152), on the app's own page, store and connection. The test speaks for the Bot's computer.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { firstMessageDraftId } from '../main/ets/state/ComposerDrafts.ts';
import { joinDraftText } from '../main/ets/state/DraftTypes.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';

const settled = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

const chat = (id, at, more = {}) =>
  ({ id, kind: 'user', sessionId: `sess-${id}`, title: `Chat ${id}`, archived: false, createdAt: at, updatedAt: at, ...more });
const MAIN = chat('main', 1000, { kind: 'main' });
const EMPTY_MAIN = { ...MAIN, sessionId: null };
const SIDE = chat('side', 2000);
const BLANK = chat('blank', 5000, { sessionId: null, title: '' });
const SENT = { ...BLANK, sessionId: 'sess-blank', title: 'Hello', updatedAt: 6000 };

/** The Bot as its own computer had it at `at`. */
const botAt = (at, chats, more = {}) => ({
  id: 'bot-busy', name: 'Busy', handle: 'busy', description: '', avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'claude-code', status: 'idle', createdAt: 1, updatedAt: at, chats,
  mainSessionId: chats[0].sessionId, defaultChatId: 'main', activeCount: 0, ...more,
});

// What the page hands to the views it opens, as it was last drawn.
let switcher;
let session;
let recording;
// What comes in between a tap and what it starts.
let meanwhile;
const starter = { icon: 'bolt', text: 'Review recent changes' };
const parts = {
  ...kit, joinDraftText, pendingErrorMessage, personalAgentCopy, scaledFont: (size) => size,
  friendlyErrorWords, LengthMetrics: { vp: size => size },
  botStarterSuggestions: () => [starter], isFullAccessMode: () => false, modeIconOf: () => 'mode',
  firstMessageDraftId,
  BotChatSwitcherSheet: (props) => { switcher = props; },
  SessionDetailPage: (props) => { session = props.sessionId; },
  VoiceRecordingBar: props => { recording = props; },
  PendingActionTracker: class extends PendingActionTracker {
    run(key, start, options) {
      return super.run(key, async () => {
        await meanwhile?.();
        await start();
      }, options);
    }
  },
};
for (const path of ['theme/BotStrings.ets', 'theme/BotV2Strings.ets', 'theme/SessionStrings.ets']) {
  Object.assign(parts, load(path, parts));
}
const { BotChatPage } = load('pages/BotChatPage.ets', parts);

/** The page of a Bot with these chats. */
async function onPage(chats = [MAIN, SIDE], prepare = () => {}, initial = {}, system = {}) {
  meanwhile = undefined;
  const { store, disk } = openApp(new Map(), {
    ...botHelpers, writeAppearancePref: () => {}, writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null },
    ...system,
  });
  for (const other of ['refreshHostAgents', 'refreshHostModelProviders', 'refreshHostProjects', 'syncRelayPrefer',
    'refreshDevices', 'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows', 'refreshSshServers',
    'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState',
    'reconcileHostUpdateOnConnect']) {
    assert.equal(typeof store[other], 'function', other);
    store[other] = async () => {};
  }
  const asked = [];
  const client = new HostSessions('h1', 'Mac', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    if (['bots.list', 'bots.newChat', 'bots.sendChat', 'bots.sendMain'].includes(method)) asked.push({ id, method, params });
    else if (method === 'attachments.held') queueMicrotask(() => client.receive({ type: 'response', id, result: params.ids }));
    else queueMicrotask(() => client.receive({ type: 'error', id, error: { code: 'unknown_method', message: 'Unknown method' } }));
  }, (update) => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);

  const phone = {
    store,
    bot: () => store.botById('h1', 'bot-busy'),
    push: (bot) => client.receive({ type: 'event', event: { type: 'bot.changed', bot } }),
    /** Answers the longest waiting call of `method` and gives what it asked for. */
    answer: (method, result) => {
      const [{ id, params }] = asked.splice(asked.findIndex((call) => call.method === method), 1);
      client.receive(result instanceof Error
        ? { type: 'error', id, error: { code: 'not_found', message: result.message } }
        : { type: 'response', id, result });
      return params;
    },
    list: (bot) => phone.answer('bots.list', { bots: [bot], requests: [], channels: [] }),
    /** The connection is back, `resumed` with what still waited on it or a new one. The app asks for the Bots. */
    connect: async (resumed) => {
      store.connected({ id: 'h1', name: 'Mac', version: '0.1.70', platform: 'darwin', route: 'direct', addresses: [] }, resumed, 'phone');
      await settled();
    },
  };
  const listed = store.refreshBots('h1');
  await settled();
  phone.list(botAt(3000, chats, initial));
  await listed;

  prepare(store, disk);
  const page = open(BotChatPage, {
    store, hostId: 'h1', botId: 'bot-busy', chatId: 'main', palette: {}, strings: { language: 'en' },
  });
  const tapSwitcher = (tap) => {
    page.switcherOpen = true;
    controls(page);
    tap(switcher);
    page.switcherOpen = false;
  };
  return Object.assign(phone, {
    page, asked, disk,
    /** The chat in view, its session once it has one, and what is typed there while it has none. */
    view: () => {
      session = '';
      const [box] = all(page, 'TextArea');
      return { chat: page.effectiveChatId(), session, typed: box === undefined ? null : page.firstDraft };
    },
    type: (words) => all(page, 'TextArea')[0].onChange[0](words),
    send: async () => {
      controls(page).find(({ label }) => label === 'send-up').press();
      await settled();
    },
    show: (id) => tapSwitcher(({ onSelectChat }) => onSelectChat(id)),
    newChat: async () => {
      tapSwitcher(({ onNewChat }) => onNewChat());
      await settled();
      phone.answer('bots.newChat', { chatId: 'blank', bot: botAt(5000, [...chats, BLANK]) });
      await settled();
    },
  });
}

const starterRows = page => all(page, 'Row').filter(row => row.onClick && row.opacity);
const starterSends = phone => phone.asked.filter(call => call.method.startsWith('bots.send'));
const photo = { id: 'photo', name: 'photo.png', type: 'image/png' };

for (const [text, attached] of [['Half written', true], ['Half written', false], ['', true]]) {
  test(`a Bot starter leaves the draft alone with text=${!!text}, photo=${attached}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const phone = await onPage([EMPTY_MAIN]);
    const { page } = phone;
    const tap = controls(page).find(button => button.label.endsWith(starter.text)).press;
    if (text) phone.type(text);
    if (attached) page.firstBox.addRecord(photo);
    tap();
    await settled();
    assert.deepEqual(starterSends(phone), []);
    assert.equal(phone.view().typed, text);
    assert.deepEqual(page.firstBox.records(), attached ? [photo] : []);
    assert.equal(starterRows(page)[0].opacity[0], 0.45);
    phone.type('');
    if (attached) page.firstBox.remove(page.firstTiles[0].key);
    assert.equal(starterRows(page)[0].opacity[0], 1);
  });
}

test('a Bot starter sends just its text once with a blank composer', async () => {
  const phone = await onPage([EMPTY_MAIN]);
  phone.type('   ');
  controls(phone.page).find(button => button.label.endsWith(starter.text)).press();
  await settled();
  assert.equal(starterSends(phone).length, 1);
  const sent = phone.answer('bots.sendChat', { sessionId: MAIN.sessionId, bot: botAt(6000, [MAIN]) });
  assert.deepEqual([sent.text, sent.content], [starter.text, undefined]);
  await settled();
});

test('a Bot starter stays dim during an upload and leaves the completed photo in place', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = await onPage([EMPTY_MAIN]);
  const client = phone.store.clients.get('h1');
  const upload = Promise.withResolvers();
  const call = client.call.bind(client);
  client.call = (req, ...args) => req.method === 'attachments.add' ? upload.promise : call(req, ...args);
  const box = phone.page.firstBox;
  const adding = box.add({ key: 'local', name: photo.name },
    async () => ({ bytes: new Uint8Array(2), mimeType: photo.type, thumb: null }));
  await settled();
  const [row] = starterRows(phone.page);
  row.onClick[0]();
  await settled();
  assert.deepEqual(starterSends(phone), []);
  upload.resolve({ attachment: photo });
  await adding;
  row.onClick[0]();
  await settled();
  assert.deepEqual(starterSends(phone), []);
  assert.deepEqual(box.records(), [photo]);
  assert.equal(row.opacity[0], 0.45);
});

test('personal starters can append to a draft while the send card stays dim', async () => {
  const phone = await onPage([EMPTY_MAIN], store => {
    store.personalAgentSupportedByHost.h1 = true;
    store.personalBotIdByHost.h1 = 'bot-busy';
  });
  phone.type('Notes');
  const rows = starterRows(phone.page);
  rows[0].onClick[0]();
  await settled();
  assert.equal(phone.view().typed, `Notes\n\n${personalAgentCopy('en').personalStarterPasteChat}\n`);
  assert.deepEqual(starterSends(phone), []);
  assert.deepEqual(rows.map(row => row.opacity[0]), [1, 1, 0.45]);
});

const week = 7 * 24 * 60 * 60_000;

// The computer ran the first message but lost its answer. Like Sends.prune, it keeps at most
// 2,000 receipts (across all targets), including a receipt exactly seven days old.
async function lostFirstReply(t, elapsed, later) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const receipts = new Map();
  const runs = [];
  const checks = [];
  const attempts = [];
  const key = firstMessageDraftId('h1', 'bot-busy', 'blank');
  const attach = (store) => {
    const client = store.clients.get('h1');
    const normal = client.send;
    client.send = async raw => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'bots.sendChat') {
        attempts.push(params);
        if (!receipts.has(params.requestId)) runs.push(params);
        receipts.set(params.requestId, Date.now());
        throw new Error('host_restarted');
      }
      if (method !== 'sessions.checkSend') return normal(raw);
      checks.push(params);
      client.receive({ type: 'response', id, result: { sent: receipts.has(params.requestId) } });
    };
  };
  const phone = await onPage([EMPTY_MAIN, BLANK], attach);
  phone.show('blank');
  phone.store.checkSend = async () => { throw new Error('offline'); };
  phone.page.pickedAgentId = 'claude-code';
  phone.page.pickedMode = 'plan';
  phone.type('Hello');
  await phone.send();
  phone.page.aboutToDisappear();
  await settled();
  const original = phone.disk.get(key);
  assert.equal(original.pending.unsure, true);
  assert.equal(original.pending.requestId, runs[0].requestId);
  t.mock.timers.setTime(Date.now() + elapsed);
  for (let i = 0; i < later; i++) receipts.set('other-' + i, Date.now());
  for (const [id, at] of receipts) {
    if (at >= Date.now() - week && receipts.size <= 2000) break;
    receipts.delete(id);
  }
  const back = await onPage([EMPTY_MAIN, BLANK], (store, disk) => {
    disk.set(key, structuredClone(original));
    attach(store);
  });
  const alerts = [];
  back.page.getUIContext = () => ({ showAlertDialog: options => alerts.push(options) });
  back.show('blank');
  await settled();
  assert.deepEqual(checks[0], { scope: 'bot-busy', requestId: runs[0].requestId });
  return { ...back, key, original, runs, attempts, alerts, receipts };
}

for (const [reason, elapsed, later] of [['expiry', week + 1, 0], ['eviction', 1, 2000]]) {
  test('first Bot receipt: no replay after ' + reason, async t => {
    const phone = await lostFirstReply(t, elapsed, later);
    await phone.send();
    assert.equal(phone.runs.length, 1);
    assert.equal(phone.attempts.length, 1);
    assert.deepEqual(phone.view(), { chat: 'blank', session: '', typed: 'Hello' });
    assert.equal(phone.page.pickedMode, 'plan');
    assert.deepEqual(phone.disk.get(phone.key), phone.original);
    assert.equal(phone.alerts.length, 1);
    phone.alerts[0].primaryButton.action();
    await phone.send();
    phone.show('main');
    phone.type('Other chat');
    phone.alerts[1].secondaryButton.action();
    await settled();
    assert.equal(phone.runs.length, 1);
    assert.equal(phone.view().typed, 'Other chat');
    assert.deepEqual(phone.disk.get(phone.key), phone.original);
  });
}

test('first Bot receipt: reconnect at the retention boundary clears only the delivered draft', async t => {
  const phone = await lostFirstReply(t, week, 1999);
  assert.equal(phone.attempts.length, 1);
  assert.equal(phone.page.firstUnsure, false);
  assert.equal(phone.view().typed, '');
  assert.equal(phone.disk.has(phone.key), false);
  phone.push(botAt(6000, [EMPTY_MAIN, SENT]));
  assert.equal(phone.view().session, 'h1/sess-blank');
});

test('first Bot receipt: a new connection checks again without resending or losing later edits', async t => {
  const phone = await lostFirstReply(t, 1, 2000);
  phone.type('Edited');
  const online = phone.store.hosts;
  phone.store.hosts = [{ ...online[0], signal: 'offline' }];
  phone.page.onStoreChanged();
  phone.receipts.set(phone.runs[0].requestId, Date.now());
  phone.store.hosts = online;
  phone.page.onStoreChanged();
  await settled();
  assert.equal(phone.page.firstUnsure, false);
  assert.equal(phone.view().typed, 'Edited');
  assert.equal(phone.runs.length, 1);
});

test('first Bot receipt: a late receipt cancels an open resend confirmation', async t => {
  const phone = await lostFirstReply(t, 1, 2000);
  await phone.send();
  assert.equal(phone.attempts.length, 1);
  phone.receipts.set(phone.runs[0].requestId, Date.now());
  t.mock.timers.tick(2000);
  await settled();
  assert.equal(phone.view().typed, '');
  phone.alerts[0].secondaryButton.action();
  await settled();
  assert.equal(phone.attempts.length, 1);
  assert.equal(phone.disk.has(phone.key), false);
});

test('first Bot receipt: the session appearing alone cannot release a stored first draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const key = firstMessageDraftId('h1', 'bot-busy', 'main');
  let delivered = false;
  const phone = await onPage([EMPTY_MAIN], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Hello', []);
    store.checkSend = async () => delivered;
    store.sendBotChat = async () => { throw new Error('host_restarted'); };
  });
  await phone.send();
  phone.push(botAt(6000, [MAIN]));
  assert.equal(phone.view().session, 'h1/sess-main');
  assert.equal(phone.store.draftIsUnsure(key), true);
  assert.equal(phone.store.draftText(key), 'Hello');
  assert.equal(phone.store.draftText('h1/sess-main'), '');
  assert.ok(textOn(phone.page).includes(personalAgentCopy('en').shareSendUnconfirmed));
  delivered = true;
  t.mock.timers.tick(2000);
  await settled();
  assert.equal(phone.page.firstUnsure, false);
  assert.equal(phone.store.draftText(key), '');
  assert.equal(phone.store.botFirstDraft('h1', 'bot-busy'), null);
});

test('first Bot receipt: only explicit confirmation replays the original request to the same chat', async t => {
  const phone = await lostFirstReply(t, week + 1, 0);
  await phone.send();
  assert.equal(phone.attempts.length, 1);
  phone.alerts[0].secondaryButton.action();
  await settled();
  assert.equal(phone.runs.length, 2);
  assert.deepEqual(phone.runs[1], phone.runs[0]);
  assert.equal(phone.view().typed, '');
});

test('first Bot receipt: a button timeout does not turn an in-flight message into a fresh draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = await onPage([EMPTY_MAIN]);
  phone.type('Hello');
  await phone.send();
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(phone.view().typed, 'Hello');
  assert.equal(phone.page.firstUnsure, true);
  assert.equal(phone.asked.filter(call => call.method === 'bots.sendChat').length, 1);
});

const mainDraft = firstMessageDraftId('h1', 'bot-busy', 'main');
const botDraft = 'h1/bot:bot-busy';

test('first Bot receipt: typing during the timeout cannot bypass confirmation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = await onPage([EMPTY_MAIN]);
  const alerts = [];
  phone.page.getUIContext = () => ({ showAlertDialog: options => alerts.push(options) });
  phone.type('One');
  await phone.send();
  phone.type('Two');
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(phone.view().typed, 'One\n\nTwo');
  await phone.send();
  const sends = phone.asked.filter(call => call.method === 'bots.sendChat');
  assert.equal(sends.length, 1);
  assert.equal(phone.disk.get(mainDraft).pending.requestId, sends[0].params.requestId);
  assert.equal(alerts.length, 1);
  phone.answer('bots.sendChat', { sessionId: 'sess-main', bot: botAt(6000, [MAIN]) });
  await settled();
  alerts[0].secondaryButton.action();
  await settled();
  assert.equal(phone.asked.some(call => call.method === 'bots.sendChat'), false);
  assert.equal(phone.store.draftIsUnsure(mainDraft), false);
  assert.equal(phone.store.draftText('h1/sess-main'), 'Two');
});

// Stop before the button times out, while the saved first send still lives in outgoing.
async function restartDuringFirstSend(t, sessionReady, failFirstRead = false, followUp = 'Two') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'a' } } } };
  const phone = await onPage([EMPTY_MAIN], undefined, {}, { accountSession });
  await phone.newChat();
  const key = firstMessageDraftId('h1', 'bot-busy', 'blank');
  const file = id => ({ id, name: id + '.txt', type: 'text/plain' });
  phone.page.pickedAgentId = 'claude-code';
  phone.page.pickedMode = 'plan';
  phone.type('One');
  if (sessionReady) phone.page.firstBox.addRecord(file('sent'));
  await phone.send();
  if (followUp) phone.type(followUp);
  if (sessionReady) phone.page.firstBox.addRecord(file('later'));
  phone.page.aboutToDisappear();
  await settled();
  const [sent] = phone.asked.filter(call => call.method === 'bots.sendChat');
  const saved = phone.disk.get(key);
  assert.equal(saved.outgoing[0].send.requestId, sent.params.requestId);
  assert.equal(saved.text, followUp);

  const checks = [];
  const receipt = Promise.withResolvers();
  const back = await onPage([EMPTY_MAIN, sessionReady ? SENT : BLANK], (store, disk) => {
    disk.set(key, structuredClone(saved));
    if (failFirstRead) {
      const read = store.draftStorage.read.bind(store.draftStorage);
      store.draftStorage.read = id => {
        if (id !== key) return read(id);
        store.draftStorage.read = read;
        throw new Error('unavailable');
      };
    }
    store.checkSend = (host, scope, id) => {
      checks.push([host, scope, id]);
      return receipt.promise;
    };
  }, {}, { accountSession });
  const alerts = [];
  back.page.getUIContext = () => ({ showAlertDialog: options => alerts.push(options) });
  back.show('blank');
  await settled();
  const sends = () => back.asked.filter(call => call.method.startsWith('bots.send'));
  return { ...back, key, file, checks, receipt, alerts, sends, accountSession, requestId: sent.params.requestId };
}

test('first Bot receipt: restart with a follow-up still requires confirmation after editing back', async t => {
  const back = await restartDuringFirstSend(t, false);
  assert.equal(back.view().typed, 'One\n\nTwo');
  assert.equal(back.page.pickedMode, 'plan');
  assert.equal(back.sends().length, 0);
  back.type('One');
  await back.send();
  assert.equal(back.sends().length, 0);
  assert.equal(back.alerts.length, 1);
  assert.deepEqual(back.checks[0], ['h1', 'bot-busy', back.requestId]);
  back.alerts[0].primaryButton.action();
  back.alerts[0].secondaryButton.action();
  await back.send();
  assert.equal(back.alerts.length, 2);
  back.accountSession.sessionGeneration++;
  back.accountSession.state.reading = { account: { id: 'b' } };
  back.alerts[1].secondaryButton.action();
  await settled();
  assert.equal(back.sends().length, 0);
  assert.equal(back.view().typed, 'One');
  assert.equal(back.page.firstUnsure, true);
  back.store.flushDraft(back.key);
  assert.equal(back.disk.get(back.key).pending.requestId, back.requestId);
});

test('first Bot receipt: clearing and retyping after restart still needs the original confirmation', async t => {
  const back = await restartDuringFirstSend(t, false);
  back.type('');
  back.store.flushDraft(back.key);
  const cleared = back.disk.get(back.key);
  back.type('One');
  await back.send();
  assert.deepEqual(back.sends(), []);
  assert.equal(cleared.text, '');
  assert.equal(cleared.pending.requestId, back.requestId);
  assert.equal(back.alerts.length, 1);
  back.alerts[0].primaryButton.action();
  await back.send();
  back.alerts[1].secondaryButton.action();
  await settled();
  assert.deepEqual(back.sends().map(call => call.params.requestId), [back.requestId]);
  // The confirmed retry owns the text again, even if its reply also comes late.
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(back.view().typed, 'One');
  back.receipt.resolve(true);
  await settled();
  assert.equal(back.view().typed, '');
  assert.equal(back.disk.has(back.key), false);
});

test('first Bot receipt: an account switch invalidates the outstanding check and retry', async t => {
  const back = await restartDuringFirstSend(t, false);
  back.type('One');
  await back.send();
  assert.equal(back.alerts.length, 1);
  back.accountSession.sessionGeneration++;
  back.accountSession.state.reading = { account: { id: 'b' } };
  back.alerts[0].secondaryButton.action();
  back.receipt.resolve(true);
  await settled();
  assert.deepEqual(back.sends(), []);
  assert.equal(back.store.draftIsUnsure(back.key), true);
  assert.equal(back.view().typed, 'One');
  await back.send();
  assert.equal(back.alerts.length, 1);
  assert.deepEqual(back.sends(), []);
  back.page.onStoreChanged();
  assert.equal(back.view().typed, '');
  assert.equal(back.page.firstUnsure, false);
  back.page.aboutToDisappear();
  await settled();
  const other = await onPage([EMPTY_MAIN, BLANK], (store, disk) => {
    disk.set(back.key, structuredClone(back.disk.get(back.key)));
    store.checkSend = async () => { back.checks.push('other'); return false; };
  }, {}, { accountSession: back.accountSession });
  other.show('blank');
  await settled();
  assert.equal(other.view().typed, '');
  assert.equal(other.page.firstUnsure, false);
  assert.equal(back.checks.includes('other'), false);
  assert.equal(other.disk.get(back.key).pending.requestId, back.requestId);
});

test('first Bot receipt: restart with only a later file retires the delivered text and file', async t => {
  const back = await restartDuringFirstSend(t, true, false, '');
  back.receipt.resolve(true);
  await settled();
  const saved = back.disk.get('h1/sess-blank');
  assert.equal(saved.text, '');
  assert.deepEqual(saved.attachments, [back.file('later')]);
  assert.equal(back.disk.has(back.key), false);
  assert.deepEqual(back.sends(), []);
});

test('first Bot receipt: restart with a follow-up keeps later edits when the open prompt goes stale', async t => {
  const back = await restartDuringFirstSend(t, false);
  back.type('One\n\nTwo edited');
  back.store.flushDraft(back.key);
  const saved = back.disk.get(back.key);
  assert.equal(saved.pending?.requestId, back.requestId);
  assert.equal(saved.pending.firstFollowUp, 'Two');
  assert.equal(saved.outgoing, undefined);
  assert.deepEqual(saved.held, []);
  await back.send();
  assert.equal(back.alerts.length, 1);
  back.receipt.resolve(true);
  await settled();
  back.alerts[0].secondaryButton.action();
  await settled();
  assert.equal(back.sends().length, 0);
  assert.equal(back.view().typed, 'Two edited');
  assert.equal(back.disk.get(back.key).text, 'Two edited');
  assert.equal(back.disk.get(back.key).pending, undefined);
});

for (const read of ['immediate', 'retried']) {
  test(`first Bot receipt: restart with a session moves only the follow-up after a late receipt (${read} read)`, async t => {
    const back = await restartDuringFirstSend(t, true, read === 'retried');
    const target = 'h1/sess-blank';
    assert.equal(back.store.activeSessionId, target);
    assert.equal(back.store.activeDraft.text, '');
    assert.equal(back.disk.has(target), false);
    assert.equal(back.store.draftIsUnsure(back.key), true);
    assert.deepEqual(back.checks, [['h1', 'bot-busy', back.requestId]]);
    back.receipt.resolve(true);
    await settled();
    back.page.syncSessionAndVisibility();
    await settled();
    assert.equal(back.store.activeDraft.text, 'Two');
    assert.equal(back.disk.get(target).text, 'Two');
    assert.deepEqual(back.disk.get(target).attachments, [back.file('later')]);
    assert.equal(back.disk.has(back.key), false);
    assert.equal(back.sends().length, 0);
  });
}

async function timedOutFollowUp(t, chatId, sent, added, prepareMain, later = 'Two') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const check = Promise.withResolvers();
  const chats = prepareMain ? [EMPTY_MAIN] : [EMPTY_MAIN, BLANK];
  const phone = await onPage(chats, store => { store.checkSend = () => check.promise; });
  const key = firstMessageDraftId('h1', 'bot-busy', chatId);
  if (prepareMain) {
    await prepareMain(phone);
    await phone.newChat();
  } else if (chatId !== 'main') phone.show(chatId);
  phone.type('One');
  if (sent) phone.page.firstBox.addRecord(sent);
  await phone.send();
  if (later) phone.type(later);
  if (added) phone.page.firstBox.addRecord(added);
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(phone.view().typed, later ? 'One\n\n' + later : 'One');
  const sends = () => phone.asked.filter(call => call.method === 'bots.sendChat');
  assert.equal(sends().length, 1);
  assert.equal(phone.disk.get(key).pending.requestId, sends()[0].params.requestId);
  return { phone, key, check, sends };
}

async function confirmFollowUp(phone, check, receipt, reply, expected) {
  const target = 'h1/' + reply.sessionId;
  if (receipt === 'late reply') {
    phone.answer('bots.sendChat', reply);
  } else {
    phone.push(reply.bot);
    phone.page.syncSessionAndVisibility();
    assert.equal(phone.store.draftText(target), '');
    check.resolve(true);
  }
  await settled();
  assert.equal(phone.store.activeSessionId, target);
  assert.equal(phone.store.activeDraft.text, expected);
  // The other answer and another appearance must not append the same draft again.
  if (receipt === 'positive check') phone.answer('bots.sendChat', reply);
  else check.resolve(true);
  await settled();
  phone.page.syncSessionAndVisibility();
  await settled();
}

test('first Bot receipt: editing the whole follow-up before a late reply keeps only the replacement', async t => {
  const { phone, key, check } = await timedOutFollowUp(t, 'blank');
  phone.type('One\n\nThree');
  const reply = { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) };
  await confirmFollowUp(phone, check, 'late reply', reply, 'Three');
  assert.equal(phone.disk.get('h1/sess-blank').text, 'Three');
  assert.equal(phone.disk.has(key), false);
});

for (const [clear, withFile] of [[true, true], [true, false], [false, true]]) {
  const edit = clear ? 'retyped text' : 'the edited follow-up';
  const files = withFile ? 'with a file' : 'without a file';
  test(`first Bot receipt: cancelling resend keeps ${edit} ${files}`, async t => {
    const added = withFile ? { id: 'next', name: 'next.txt', type: 'text/plain' } : undefined;
    const { phone, key, check, sends } = await timedOutFollowUp(t, 'blank', undefined, added);
    const alerts = [];
    phone.page.getUIContext = () => ({ showAlertDialog: options => alerts.push(options) });
    if (clear) phone.type('');
    const text = 'One\n\nThree';
    phone.type(text);
    await phone.send();
    assert.equal(alerts.length, 1);
    alerts[0].primaryButton.action();
    await settled();
    assert.equal(sends().length, 1);
    const reply = { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) };
    const expected = clear ? text : 'Three';
    await confirmFollowUp(phone, check, 'late reply', reply, expected);
    const saved = phone.disk.get('h1/sess-blank');
    assert.equal(saved.text, expected);
    assert.deepEqual(saved.attachments ?? [], added ? [added] : []);
    assert.equal(phone.disk.has(key), false);
    assert.equal(sends().length, 0);
  });
}

for (const [text, clear] of [['One', true], ['One\n\n', true], ['One\n\n', false]]) {
  const edit = clear ? 'retyping' : 'editing back to';
  test(`first Bot receipt: late reply while ${edit} ${JSON.stringify(text)} with a later file`, async t => {
    const sent = { id: 'first', name: 'first.txt', type: 'text/plain' };
    const added = { id: 'next', name: 'next.txt', type: 'text/plain' };
    const { phone, key, check } = await timedOutFollowUp(t, 'blank', sent, added);
    if (clear) phone.type('');
    phone.type(text);
    const reply = { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) };
    const expected = clear ? text : '';
    await confirmFollowUp(phone, check, 'late reply', reply, expected);
    const saved = phone.disk.get('h1/sess-blank');
    assert.equal(saved.text, expected);
    assert.deepEqual(saved.attachments, [added]);
    assert.equal(phone.disk.has(key), false);
  });
}

test('first Bot receipt: a check completing mid-edit keeps the retyped first line', async t => {
  const { phone, key, check } = await timedOutFollowUp(t, 'blank');
  phone.type('');
  phone.type('On');
  check.resolve(true);
  phone.type('One');
  await settled();
  assert.equal(phone.view().typed, 'One');
  assert.equal(phone.disk.get(key).text, 'One');
  assert.equal(phone.disk.get(key).pending, undefined);
  phone.type(phone.view().typed + '\n\nThree');
  phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) });
  await settled();
  assert.equal(phone.disk.get('h1/sess-blank').text, 'One\n\nThree');
});

test('first Bot receipt: restart keeps retyped text and its newlines through confirmation', async t => {
  const added = { id: 'next', name: 'next.txt', type: 'text/plain' };
  const { phone, key, sends } = await timedOutFollowUp(t, 'blank', undefined, added);
  phone.type('');
  phone.type('One\n\n');
  phone.page.aboutToDisappear();
  await settled();
  const receipt = Promise.withResolvers();
  const checks = [];
  const back = await onPage([EMPTY_MAIN, BLANK], (store, disk) => {
    disk.set(key, structuredClone(phone.disk.get(key)));
    store.checkSend = (host, scope, id) => {
      checks.push(id);
      return receipt.promise;
    };
  });
  back.show('blank');
  await settled();
  assert.equal(back.view().typed, 'One\n\n');
  assert.equal(back.page.firstUnsure, true);
  assert.deepEqual(checks, [sends()[0].params.requestId]);
  receipt.resolve(true);
  await settled();
  assert.equal(back.view().typed, 'One\n\n');
  assert.equal(back.disk.get(key).text, 'One\n\n');
  assert.deepEqual(back.disk.get(key).attachments, [added]);
  assert.equal(back.disk.get(key).pending, undefined);
  assert.equal(back.asked.some(call => call.method.startsWith('bots.send')), false);
});

for (const chatId of ['blank', 'main']) {
  for (const receipt of ['late reply', 'positive check']) {
    test(`first Bot receipt: ${chatId} keeps its follow-up after a ${receipt}`, async t => {
      const { phone, key, check, sends } = await timedOutFollowUp(t, chatId);
      const main = chatId === 'main';
      const target = 'h1/sess-' + chatId;
      const chats = main ? [MAIN, BLANK] : [EMPTY_MAIN, SENT];
      const shared = { id: 'shared', name: 'shared.txt', type: 'text/plain' };
      await phone.store.addToBotDraft('h1', 'bot-busy', 'Shared', [shared]);
      const reply = { sessionId: 'sess-' + chatId, bot: botAt(6000, chats) };
      const expected = main ? 'Two\n\nShared' : 'Two';
      await confirmFollowUp(phone, check, receipt, reply, expected);
      assert.equal(sends().length, 0);
      assert.equal(phone.disk.has(key), false);
      assert.equal(phone.disk.get(target).text, expected);
      assert.deepEqual(phone.disk.get(target).attachments ?? [], main ? [shared] : []);
      assert.deepEqual(phone.store.botFirstDraft('h1', 'bot-busy'),
        main ? null : { text: 'Shared', attachments: [shared] });
      phone.page.aboutToDisappear();
      const back = await onPage(chats, (_, disk) => {
        for (const [id, draft] of phone.disk) disk.set(id, structuredClone(draft));
      });
      if (!main) {
        assert.equal(back.view().typed, 'Shared');
        back.show(chatId);
      }
      await settled();
      assert.equal(back.store.activeDraft.text, expected);
      assert.equal(back.asked.some(call => call.method === 'bots.sendChat'), false);
    });
  }
}

for (const receipt of ['late reply', 'positive check']) {
  for (const original of ['Other', 'Shared']) {
    test(`first Bot receipt: changing the default after a ${receipt} keeps ${original} in main`, async t => {
      const file = id => ({ id, name: id + '.txt', type: 'text/plain' });
      const target = 'h1/sess-blank';
      const { phone, key, check, sends } = await timedOutFollowUp(t, 'blank', file('one'), file('two'), async p => {
        if (original === 'Shared') {
          await p.store.addToBotDraft('h1', 'bot-busy', original, [file('main')]);
          p.page.syncSessionAndVisibility();
        } else {
          p.type(original);
          p.page.firstBox.addRecord(file('main'));
        }
        assert.equal(p.view().typed, original);
      });
      const sent = sends()[0].params;
      assert.deepEqual([sent.chatId, sent.text, sent.content], ['blank', 'One', [
        { type: 'text', text: 'One' }, { type: 'ref', ref: { kind: 'attachment', attachment: file('one') } },
      ]]);
      const chats = [EMPTY_MAIN, SENT];
      const reply = { sessionId: SENT.sessionId, bot: botAt(6000, chats) };
      await confirmFollowUp(phone, check, receipt, reply, 'Two');

      const current = { defaultChatId: 'blank', mainSessionId: SENT.sessionId };
      phone.push(botAt(7000, chats, current));
      phone.show('main');
      await settled();
      assert.deepEqual(phone.view(), { chat: 'main', session: '', typed: original });
      phone.show('blank');
      await settled();
      assert.equal(phone.store.activeDraft.text, 'Two');
      phone.page.aboutToDisappear();
      await settled();
      assert.equal(phone.disk.has(key), false);
      assert.equal(phone.disk.has(botDraft), false);
      assert.equal(phone.disk.get(mainDraft).text, original);
      assert.deepEqual(phone.disk.get(mainDraft).attachments, [file('main')]);
      assert.deepEqual(phone.disk.get(target).attachments, [file('two')]);

      const back = await onPage(chats, (store, disk) => {
        store.sessions = [{ id: target, hostId: 'h1', title: 'One', agentId: 'claude-code' }];
        for (const [id, draft] of phone.disk) disk.set(id, structuredClone(draft));
      }, current);
      await settled();
      assert.deepEqual(back.view(), { chat: 'main', session: '', typed: original });
      assert.deepEqual(back.page.firstBox.records(), [file('main')]);
      assert.equal(back.page.firstBox.ready, true);
      back.show('blank');
      await settled();
      assert.equal(back.store.activeSessionId, target);
      assert.equal(back.store.activeDraft.text, 'Two');
      assert.deepEqual(back.store.activeTiles.map(tile => tile.record), [file('two')]);
      assert.equal(back.store.activeTiles[0].confirming, false);
      assert.equal([...phone.asked, ...back.asked].some(call => call.method.startsWith('bots.send')), false);
    });
  }
}

test('first Bot receipt: an older host with only mainSessionId still opens its session', async () => {
  const phone = await onPage([EMPTY_MAIN], undefined, {
    chats: undefined, defaultChatId: undefined, mainSessionId: 'legacy',
  });
  assert.deepEqual(phone.view(), { chat: 'main', session: 'h1/legacy', typed: null });
});

test('first Bot receipt: main stays blank when the explicit default is outside the chat list', async () => {
  const phone = await onPage([EMPTY_MAIN], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', []);
  }, { defaultChatId: 'blank', mainSessionId: SENT.sessionId });
  assert.deepEqual(phone.view(), { chat: 'main', session: '', typed: '' });
  assert.equal(phone.store.botFirstDraft('h1', 'bot-busy').text, 'Shared');
});

test('first Bot receipt: switching away while saving a share leaves it only in the original chat', async () => {
  const writing = Promise.withResolvers();
  const phone = await onPage([EMPTY_MAIN, BLANK], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', []);
    const write = store.draftStorage.write.bind(store.draftStorage);
    store.draftStorage.write = async (id, value) => {
      if (id === mainDraft) await writing.promise;
      await write(id, value);
    };
  });
  assert.equal(phone.view().typed, 'Shared');
  phone.show('blank');
  writing.resolve();
  await settled();
  phone.push(botAt(6000, [EMPTY_MAIN, BLANK], { defaultChatId: 'blank' }));
  phone.page.syncSessionAndVisibility();
  assert.equal(phone.view().typed, '');
  assert.equal(phone.disk.has(botDraft), false);
  phone.show('main');
  assert.equal(phone.view().typed, 'Shared');
});

// Use the app's serial write queue. Only the preferences under it are in memory.
function queuedDrafts(saved, flush, beforePut = () => {}) {
  let writing;
  let pending;
  const prefs = {
    hasSync: key => saved.has(key),
    getSync: (key, fallback) => saved.get(key) ?? fallback,
    putSync(key, value) {
      beforePut(key);
      writing = key;
      pending = value;
    },
    deleteSync(key) { writing = key; pending = null; },
    async flush() {
      const key = writing;
      const value = pending;
      await flush?.(key);
      if (value === null) saved.delete(key);
      else saved.set(key, value);
    },
  };
  const storage = load('state/DraftStore.ets', { ...kit, preferences: { getPreferencesSync: () => prefs } });
  storage.initializeDrafts({}, 'official', { status: 'signedOut' });
  return { PreferencesDraftStorage: storage.PreferencesDraftStorage };
}

async function switchWhileSavingShare(failFirst) {
  const chats = [EMPTY_MAIN, SENT];
  const current = { defaultChatId: 'blank', mainSessionId: SENT.sessionId };
  const target = 'h1/sess-blank';
  const shared = { id: 'shared', name: 'shared.txt', type: 'text/plain' };
  const later = { id: 'later', name: 'later.txt', type: 'text/plain' };
  const saved = new Map([
    [mainDraft, JSON.stringify({ text: 'Other', held: [] })],
    [target, JSON.stringify({ text: 'Two', held: [] })],
  ]);
  const prepare = store => {
    store.sessions = [{ id: target, hostId: 'h1', title: 'One', agentId: 'claude-code' }];
    store.connections.get('h1').setForeground = () => {};
  };
  const writing = Promise.withResolvers();
  const closing = Promise.withResolvers();
  let attempts = 0;
  const phone = await onPage(chats, store => {
    prepare(store);
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', [shared]);
  }, {}, queuedDrafts(saved, key => {
    if (key !== mainDraft) return;
    return ++attempts === 1 ? writing.promise : closing.promise;
  }));
  await settled();
  assert.equal(attempts, 1);
  assert.equal(phone.view().typed, 'Other\nShared');
  assert.deepEqual(phone.page.firstBox.records(), [shared]);
  assert.equal(JSON.parse(saved.get(botDraft)).text, 'Shared');
  phone.push(botAt(6000, chats, current));
  phone.show('blank');
  const during = { text: phone.store.activeDraft.text, files: phone.store.activeTiles.map(tile => tile.record) };
  if (failFirst) writing.reject(new Error('Disk full'));
  else writing.resolve();
  await settled();
  assert.equal(attempts, 2);
  if (failFirst) {
    assert.equal(JSON.parse(saved.get(mainDraft)).text, 'Other');
    assert.equal(JSON.parse(saved.get(botDraft)).text, 'Shared');
    assert.deepEqual(JSON.parse(saved.get(botDraft)).attachments, [shared]);
  }
  closing.resolve();
  await settled();
  assert.equal(JSON.parse(saved.get(mainDraft)).text, 'Other\nShared');
  assert.equal(await phone.store.addToBotDraft('h1', 'bot-busy', 'Later', [later]), true);
  phone.store.setForeground(false);
  phone.page.aboutToDisappear();
  await settled();

  const back = await onPage(chats, prepare, current, queuedDrafts(saved));
  await settled();
  assert.equal(back.view().typed, 'Other\nShared');
  assert.deepEqual(back.page.firstBox.records(), [shared]);
  back.show('blank');
  await settled();
  assert.equal(back.store.activeSessionId, target);
  assert.equal(back.store.activeDraft.text, 'Two\n\nLater');
  assert.deepEqual(back.store.activeTiles.map(tile => tile.record), [later]);
  assert.deepEqual(during, { text: 'Two', files: [] });
  assert.equal(saved.has(botDraft), false);
  assert.equal([...phone.asked, ...back.asked].some(call => call.method.startsWith('bots.send')), false);
}

test('first Bot receipt: a new default session cannot take a share while main is saving it', async () => {
  await switchWhileSavingShare(false);
});

test('first Bot receipt: closing main saves its share after the first flush fails', async () => {
  await switchWhileSavingShare(true);
});

test('first Bot receipt: a background retry keeps edits and retires only the saved share', async () => {
  const saved = new Map();
  const shared = { id: 'shared', name: 'shared.txt', type: 'text/plain' };
  const later = { id: 'later', name: 'later.txt', type: 'text/plain' };
  let attempts = 0;
  const phone = await onPage([EMPTY_MAIN, BLANK], store => {
    store.connections.get('h1').setForeground = () => {};
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', [shared]);
  }, {}, queuedDrafts(saved, key => {
    if (key === mainDraft && ++attempts <= 2) throw new Error('Disk full');
  }));
  await settled();
  phone.type('Edited');
  await phone.store.addToBotDraft('h1', 'bot-busy', 'Later', [later]);
  phone.page.aboutToDisappear();
  await settled();
  assert.equal(attempts, 2);
  assert.equal(saved.has(mainDraft), false);
  assert.equal(JSON.parse(saved.get(botDraft)).text, 'Shared\n\nLater');
  assert.deepEqual(JSON.parse(saved.get(botDraft)).attachments, [shared, later]);

  phone.store.setForeground(false);
  await settled();
  assert.equal(attempts, 3);
  assert.equal(JSON.parse(saved.get(mainDraft)).text, 'Edited');
  assert.deepEqual(JSON.parse(saved.get(mainDraft)).attachments, [shared]);
  assert.equal(JSON.parse(saved.get(botDraft)).text, 'Later');
  assert.deepEqual(JSON.parse(saved.get(botDraft)).attachments, [later]);
  assert.equal(phone.asked.some(call => call.method.startsWith('bots.send')), false);
});

test('first Bot receipt: a failed save retries in main and leaves only the later share for the new default', async () => {
  const saved = new Map();
  const shared = { id: 'shared', name: 'shared.txt', type: 'text/plain' };
  const later = { id: 'later', name: 'later.txt', type: 'text/plain' };
  let failing = true;
  const phone = await onPage([EMPTY_MAIN, BLANK], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', [shared]);
  }, {}, queuedDrafts(saved, undefined, key => {
    if (key === mainDraft && failing) throw new Error('Disk full');
  }));
  await settled();
  assert.equal(saved.has(mainDraft), false);
  assert.equal(JSON.parse(saved.get(botDraft)).text, 'Shared');
  phone.type('Edited');
  await phone.store.addToBotDraft('h1', 'bot-busy', 'Later', [later]);
  phone.push(botAt(6000, [EMPTY_MAIN, BLANK], { defaultChatId: 'blank' }));
  phone.show('blank');
  await settled();
  assert.equal(phone.view().typed, '');
  assert.deepEqual(phone.page.firstBox.records(), []);
  assert.equal(JSON.parse(saved.get(botDraft)).text, 'Shared\n\nLater');

  failing = false;
  phone.page.syncSessionAndVisibility();
  await settled();
  assert.equal(phone.view().typed, 'Later');
  assert.deepEqual(phone.page.firstBox.records(), [later]);
  assert.equal(saved.has(botDraft), false);
  assert.equal(JSON.parse(saved.get(mainDraft)).text, 'Edited');
  assert.deepEqual(JSON.parse(saved.get(mainDraft)).attachments, [shared]);
  assert.equal(phone.asked.some(call => call.method.startsWith('bots.send')), false);
});

for (const defaultChatId of ['main', 'blank']) {
  test('first Bot receipt: late reply while saving a checked follow-up, default ' + defaultChatId, async t => {
    const { phone, key, check } = await timedOutFollowUp(t, 'blank');
    const bot = botAt(6000, [EMPTY_MAIN, SENT]);
    phone.push(bot);
    phone.page.syncSessionAndVisibility();
    const writing = Promise.withResolvers();
    const write = phone.store.draftStorage.write.bind(phone.store.draftStorage);
    phone.store.draftStorage.write = async (id, value) => {
      if (id === key) await writing.promise;
      await write(id, value);
    };
    check.resolve(true);
    await settled();
    // Becoming the default must not make the closed editor's text an incoming share.
    const updated = botAt(7000, [EMPTY_MAIN, SENT], { defaultChatId });
    phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: updated });
    await settled();
    assert.equal(phone.store.botDefaultChatId('h1', 'bot-busy'), defaultChatId);
    writing.resolve();
    await settled();
    assert.equal(phone.store.activeDraft.text, 'Two');
    assert.equal(phone.disk.get('h1/sess-blank').text, 'Two');
    assert.equal(phone.disk.has(key), false);
  });
}

test('first Bot receipt: a follow-up keeps added files and later edits in its own session', async t => {
  const target = 'h1/sess-blank';
  const sent = { id: 'first', name: 'first.txt', type: 'text/plain' };
  const added = { id: 'next', name: 'next.txt', type: 'text/plain' };
  const { phone, key, check, sends } = await timedOutFollowUp(t, 'blank', sent, added);
  phone.type('One\n\nTwo edited');
  phone.show('main');
  phone.type('Other');
  check.resolve(true);
  await settled();
  phone.push(botAt(6000, [EMPTY_MAIN, SENT]));
  assert.equal(phone.view().typed, 'Other');
  phone.store.setDraft(target, 'Existing');
  phone.show('blank');
  await settled();
  assert.equal(phone.store.activeDraft.text, 'Existing\n\nTwo edited');
  assert.deepEqual(phone.disk.get(target).attachments, [added]);
  assert.equal(phone.disk.has(key), false);
  phone.show('main');
  phone.show('blank');
  await settled();
  assert.equal(phone.store.activeDraft.text, 'Existing\n\nTwo edited');
  assert.deepEqual(phone.disk.get(target).attachments, [added]);
  assert.equal(sends().length, 1);
});

test('first Bot receipt: a follow-up keeps a file still uploading when the reply arrives', async t => {
  const { phone, key } = await timedOutFollowUp(t, 'blank');
  const upload = Promise.withResolvers();
  const attachment = { id: 'later', name: 'later.txt', type: 'text/plain' };
  const client = phone.store.clients.get('h1');
  const call = client.call.bind(client);
  client.call = (req, ...args) => req.method === 'attachments.add' ? upload.promise : call(req, ...args);
  const adding = phone.page.firstBox.add({ key: 'local', name: attachment.name },
    async () => ({ bytes: new Uint8Array(2), mimeType: 'text/plain', thumb: null }));
  await settled();
  phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) });
  await settled();
  upload.resolve({ attachment });
  await adding;
  await settled();
  assert.equal(phone.store.activeDraft.text, 'Two');
  assert.deepEqual(phone.disk.get('h1/sess-blank').attachments, [attachment]);
  assert.equal(phone.disk.has(key), false);
});

async function unansweredShare(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const receipt = Promise.withResolvers();
  const phone = await onPage([EMPTY_MAIN, BLANK], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', []);
    store.checkSend = () => receipt.promise;
    store.sendBotChat = async () => { throw new Error('host_restarted'); };
  });
  await phone.send();
  assert.equal(phone.page.firstUnsure, true);
  return { ...phone, receipt };
}

test('first Bot receipt: confirmation off screen retires the shared copy too', async t => {
  const phone = await unansweredShare(t);
  phone.show('blank');
  phone.type('Other');
  phone.receipt.resolve(true);
  await settled();
  assert.equal(phone.view().typed, 'Other');
  phone.show('main');
  assert.equal(phone.view().typed, '');
  assert.equal(phone.disk.has(botDraft), false);
  assert.equal(phone.disk.has(mainDraft), false);
});

test('first Bot receipt: a different default chat cannot send the unanswered share', async t => {
  const phone = await unansweredShare(t);
  phone.push(botAt(6000, [EMPTY_MAIN, BLANK], { defaultChatId: 'blank' }));
  phone.show('blank');
  assert.equal(phone.store.botDefaultChatId('h1', 'bot-busy'), 'blank');
  assert.equal(phone.view().typed, '');
  phone.show('main');
  assert.equal(phone.view().typed, 'Shared');
  assert.equal(phone.page.firstUnsure, true);
});

test('first Bot receipt: an edited share survives restoration, switching away and a late reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = await onPage([EMPTY_MAIN, BLANK], store => {
    store.setBotFirstDraft('h1', 'bot-busy', 'Shared', []);
    store.checkSend = async () => false;
  });
  await phone.send();
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(phone.view().typed, 'Shared');
  phone.type('Edited');
  phone.show('blank');
  phone.answer('bots.sendChat', { sessionId: 'sess-main', bot: botAt(6000, [MAIN, BLANK]) });
  await settled();
  phone.show('main');
  await settled();
  assert.equal(phone.store.draftText('h1/sess-main'), 'Edited');
  assert.equal(phone.store.draftIsUnsure(mainDraft), false);
  assert.equal(phone.store.draftText(mainDraft), '');
});

test('first Bot receipt: edits on a reopened draft reach the session after an off-screen check', async t => {
  const phone = await unansweredShare(t);
  phone.page.aboutToDisappear();
  await settled();
  const receipt = Promise.withResolvers();
  const back = await onPage([EMPTY_MAIN, BLANK], (store, disk) => {
    for (const id of [mainDraft, botDraft]) {
      if (phone.disk.has(id)) disk.set(id, structuredClone(phone.disk.get(id)));
    }
    store.checkSend = () => receipt.promise;
  });
  assert.equal(back.view().typed, 'Shared');
  assert.equal(back.page.firstUnsure, true);
  back.type('Saved edit');
  back.show('blank');
  receipt.resolve(true);
  await settled();
  back.push(botAt(6000, [MAIN, BLANK]));
  back.show('main');
  await settled();
  assert.equal(back.store.draftText('h1/sess-main'), 'Saved edit');
  assert.equal(back.disk.has(mainDraft), false);
});

for (const when of ['before', 'after']) {
  test('first Bot receipt: keep a share appended ' + when + ' the tap', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const phone = await onPage([EMPTY_MAIN], store => {
      store.setBotFirstDraft('h1', 'bot-busy', 'Shared', []);
    });
    const file = { id: 'second', name: 'second.txt', type: 'text/plain' };
    if (when === 'after') await phone.send();
    await phone.store.addToBotDraft('h1', 'bot-busy', 'Later', [file]);
    if (when === 'before') await phone.send();
    phone.answer('bots.sendChat', { sessionId: 'sess-main', bot: botAt(6000, [MAIN]) });
    await settled();
    phone.page.syncSessionAndVisibility();
    await settled();
    const saved = phone.disk.get('h1/sess-main');
    assert.equal(saved?.text, 'Later');
    assert.deepEqual(saved.attachments, [file]);
  });
}

test('first Bot receipt: a late positive reconnect check beats a newer expired receipt', async t => {
  const phone = await lostFirstReply(t, 1, 2000);
  const online = phone.store.hosts;
  phone.store.hosts = [{ ...online[0], signal: 'offline' }];
  phone.page.onStoreChanged();
  const receipt = Promise.withResolvers();
  const requests = [];
  phone.store.checkSend = async (host, scope, id) => {
    requests.push(id);
    return requests.length === 1 ? receipt.promise : false;
  };
  phone.store.hosts = online;
  phone.page.onStoreChanged();
  await phone.send();
  assert.deepEqual(requests, [phone.runs[0].requestId, phone.runs[0].requestId]);
  receipt.resolve(true);
  await settled();
  phone.alerts[0].secondaryButton.action();
  await settled();
  assert.equal(phone.runs.length, 1);
  assert.equal(phone.view().typed, '');
  assert.equal(phone.page.firstUnsure, false);
});

test('a dictated first message uses the open chat and keeps its mode', async () => {
  const phone = await onPage();
  await phone.newChat();
  phone.page.pickedAgentId = 'claude-code';
  phone.page.pickedMode = 'plan';
  phone.page.voice = phone.page.voiceDraft();
  phone.view();
  assert.equal(recording.canSendDirectly, true);
  recording.insert('Hello', 5);
  assert.equal(phone.view().typed, 'Hello');
  assert.equal(phone.asked.some(call => call.method === 'bots.sendChat'), false);
  recording.onDirectSend('Hello');
  await settled();
  const sent = phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [MAIN, SIDE, SENT]) });
  assert.deepEqual([sent.chatId, sent.text, sent.start.mode], ['blank', 'Hello', 'plan']);
  await settled();
});

test('a new chat stays in view and gets what is sent through a hundred older states', async () => {
  const phone = await onPage();
  await phone.newChat();
  phone.type('Hello');
  for (let i = 1; i <= 100; i++) {
    // The last twenty were made in the millisecond the chat was.
    phone.push(botAt(Math.min(3000 + i * 25, 5000), [MAIN, SIDE], { activeCount: i }));
    assert.deepEqual(phone.view(), { chat: 'blank', session: '', typed: 'Hello' });
    assert.equal(phone.bot().activeCount, i);
  }
  await phone.send();
  const { chatId, text } = phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [MAIN, SIDE, SENT]) });
  assert.deepEqual([chatId, text], ['blank', 'Hello']);
  await settled();
  phone.push(botAt(5000, [MAIN, SIDE]));
  assert.deepEqual(phone.view(), { chat: 'blank', session: 'h1/sess-blank', typed: null });
});

test('a new chat stays in view and gets what is sent when a list asked for before it comes', async () => {
  const phone = await onPage();
  const listed = phone.store.refreshBots('h1');
  await settled();
  await phone.newChat();
  phone.type('Hello');
  phone.list(botAt(3000, [MAIN, SIDE], { activeCount: 7 }));
  await listed;
  assert.equal(phone.bot().activeCount, 7);
  assert.deepEqual(phone.view(), { chat: 'blank', session: '', typed: 'Hello' });
  await phone.send();
  assert.equal(phone.answer('bots.sendChat', new Error('Busy')).chatId, 'blank');
  await settled();
});

test('a new chat stays in view and gets what is sent when a list asked for since overtakes older states', async () => {
  const phone = await onPage();
  await phone.newChat();
  phone.type('Hello');
  await phone.connect(true);
  phone.list(botAt(5000, [MAIN, SIDE, BLANK]));
  await settled();
  for (const at of [3100, 4000, 5000]) phone.push(botAt(at, [MAIN, SIDE]));
  assert.deepEqual(phone.view(), { chat: 'blank', session: '', typed: 'Hello' });
  await phone.send();
  assert.equal(phone.answer('bots.sendChat', new Error('Busy')).chatId, 'blank');
  await settled();
});

test('a computer that restarted with its clock set back is followed', async () => {
  const phone = await onPage();
  await phone.newChat();
  await phone.connect(false);
  phone.list(botAt(2500, [MAIN, SIDE, BLANK]));
  await settled();
  phone.push(botAt(2600, [MAIN, BLANK]));
  assert.deepEqual(phone.bot().chats.map(({ id }) => id), ['main', 'blank']);
  phone.push(botAt(2700, [MAIN]));
  assert.equal(phone.view().chat, 'main');
});

test('the page moves to the default chat once a newer state lacks the new one', async () => {
  for (const [main, sends] of [[MAIN, false], [MAIN, true], [EMPTY_MAIN, false], [EMPTY_MAIN, true]]) {
    const phone = await onPage([main, SIDE]);
    await phone.newChat();
    phone.type('Hello');
    if (sends) {
      await phone.send();
      phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [main, SIDE, SENT]) });
      await settled();
      assert.equal(phone.store.activeSessionId, 'h1/sess-blank');
    }
    phone.push(botAt(7000, [main, SIDE]));
    if (main === MAIN) {
      assert.deepEqual(phone.view(), { chat: 'main', session: 'h1/sess-main', typed: null });
      assert.equal(phone.store.activeSessionId, 'h1/sess-main');
    } else {
      assert.deepEqual(phone.view(), { chat: 'main', session: '', typed: '' });
    }
  }
});

test('a newer state that comes right behind an answer is not undone by it', async () => {
  const phone = await onPage();
  const made = phone.store.newBotChat('h1', 'bot-busy');
  await settled();
  phone.answer('bots.newChat', { chatId: 'blank', bot: botAt(5000, [MAIN, SIDE, BLANK]) });
  phone.push(botAt(5000, [MAIN, SIDE, BLANK]));
  phone.push(botAt(6000, [MAIN]));
  await made;
  assert.deepEqual(phone.bot().chats.map(({ id }) => id), ['main']);
});

test('a message goes to the chat in view at the tap whatever comes before it leaves', async () => {
  const phone = await onPage();
  await phone.newChat();
  phone.type('Hello');
  // Deleted on another device.
  meanwhile = () => phone.push(botAt(7000, [MAIN, SIDE]));
  await phone.send();
  assert.equal(phone.view().chat, 'main');
  assert.equal(phone.answer('bots.sendChat', new Error('This chat is gone')).chatId, 'blank');
  await settled();
});

test('the answer to a message stays with its chat when the page has moved to another', async () => {
  for (const answer of [{ sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SIDE, SENT]) }, new Error('Busy')]) {
    const phone = await onPage([EMPTY_MAIN, SIDE]);
    await phone.newChat();
    phone.type('Hello');
    await phone.send();
    phone.show('main');
    phone.type('For the default chat');
    assert.equal(phone.answer('bots.sendChat', answer).chatId, 'blank');
    await settled();
    assert.deepEqual(phone.view(), { chat: 'main', session: '', typed: 'For the default chat' });
    await phone.send();
    assert.equal(phone.answer('bots.sendChat', new Error('Busy')).chatId, 'main');
    await settled();
  }
});

test('the answer to a message opens nothing over the page the user went on to', async () => {
  const phone = await onPage();
  await phone.newChat();
  phone.type('Hello');
  await phone.send();
  phone.page.aboutToDisappear();
  void phone.store.openSession('h1/sess-side');
  phone.answer('bots.sendChat', { sessionId: 'sess-blank', bot: botAt(6000, [MAIN, SIDE, SENT]) });
  await settled();
  assert.equal(phone.store.activeSessionId, 'h1/sess-side');
});

test('draft recovery: the first Bot send waits for the user to see recovered text and files', async () => {
  const key = firstMessageDraftId('h1', 'bot-busy', 'main');
  const file = { id: 'old-file', name: 'old.png', type: 'image' };
  for (const attachments of [[file], []]) {
    const phone = await onPage([EMPTY_MAIN, SIDE], (store, disk) => {
      disk.set(key, { text: 'yesterday', held: [], attachments, attachmentHost: 'h1' });
      const read = store.draftStorage.read.bind(store.draftStorage);
      let first = true;
      store.draftStorage.read = id => {
        if (id === key && first) { first = false; throw new Error('unavailable'); }
        return read(id);
      };
    });
    phone.type('today');
    assert.equal(phone.page.firstTiles.length, 0);
    await phone.send();
    const sent = phone.asked.filter(call => call.method === 'bots.sendChat');
    if (sent.length) phone.answer('bots.sendChat', new Error('Busy'));
    await settled();
    assert.equal(sent.length, 0);
    assert.equal(phone.page.firstDraft, 'today\n\nyesterday');
    assert.deepEqual(phone.page.firstTiles.map(tile => tile.record), attachments);
    phone.store.flushDraft(key);
    assert.equal(phone.disk.get(key).text, phone.page.firstDraft);
    if (!attachments.length) {
      await phone.send();
      assert.equal(phone.asked.filter(call => call.method === 'bots.sendChat').length, 1);
      phone.answer('bots.sendChat', new Error('Busy'));
      await settled();
    }
  }
});

function beginSpeech(phone, words) {
  phone.page.voice = phone.page.voiceDraft();
  phone.view();
  const bar = recording;
  let active = true;
  const leave = () => {
    if (!active) return;
    active = false;
    const { text, caret } = bar.original;
    const at = caret < 0 ? text.length : caret;
    bar.keepVoice(bar.original, text.slice(0, at) + words + text.slice(at));
    bar.onClose();
  };
  bar.onLeaveReady?.(leave);
  return leave;
}

for (const order of ['interrupt', 'receipt', 'cleared', 'edited']) {
  test('first Bot receipt keeps interrupted speech once: ' + order, async t => {
    const { phone, check, key, sends } = await timedOutFollowUp(t, 'blank', undefined, undefined, undefined,
      order === 'edited' ? 'Two' : '');
    const requestId = sends()[0].params.requestId;
    if (order === 'cleared') phone.type('');
    phone.page.firstCaret = order === 'edited' ? 6 : -1;
    const leave = beginSpeech(phone, order === 'cleared' ? 'One' : 'new');
    const expected = order === 'cleared' ? 'One' : order === 'edited' ? 'Tnewwo' : 'new';
    if (order !== 'receipt') {
      leave();
      await settled();
      assert.equal(phone.view().typed, order === 'cleared' ? expected : 'One\n\n' + expected);
      assert.equal(phone.disk.get(key).pending.requestId, requestId);
      assert.equal(phone.disk.get(key).text, phone.view().typed);
    }
    assert.equal(sends().length, 1);
    await confirmFollowUp(phone, check, order === 'edited' ? 'positive check' : 'late reply',
      { sessionId: 'sess-blank', bot: botAt(6000, [EMPTY_MAIN, SENT]) }, expected);
    leave();
    await settled();
    assert.equal(phone.store.activeDraft.text, expected);
    assert.equal(phone.disk.has(key), false);
    assert.equal(sends().length, 0);
  });
}

async function closeFixture(chats = [MAIN, BLANK]) {
  const phone = await onPage(chats);
  const alerts = [];
  const toasts = [];
  const calls = [];
  phone.page.getUIContext = () => ({ showAlertDialog: dialog => alerts.push(dialog) });
  phone.store.showToast = (...args) => toasts.push(args);
  phone.store.archiveBotChat = async (hostId, bot, id) => {
    calls.push([hostId, bot, id]);
    return { ...phone.bot(), chats: [MAIN] };
  };
  if (chats.includes(BLANK)) phone.show('blank');
  const close = async () => {
    phone.page.switcherOpen = true;
    controls(phone.page);
    switcher.onDismiss();
    switcher.onArchiveCurrent();
    await settled();
  };
  return { ...phone, alerts, toasts, calls, close };
}

for (const lang of ['en', 'zh-CN']) {
  test('closing a recording blank Bot chat offers to keep or discard speech in ' + lang, async () => {
    const phone = await closeFixture();
    phone.page.strings.language = lang;
    const key = phone.page.firstDraftId;
    beginSpeech(phone, 'spoken');
    const old = recording;
    await phone.close();
    assert.equal(phone.page.voice, null);
    assert.deepEqual(phone.calls, []);
    assert.equal(phone.disk.get(key).text, 'spoken');
    assert.equal(phone.alerts.length, 1);
    const question = phone.alerts[0];
    assert.match(question.primaryButton.value, lang === 'en' ? /Keep/ : /留下/);
    assert.match(question.secondaryButton.value, lang === 'en' ? /Discard/ : /丢/);
    question.primaryButton.action();
    assert.equal(phone.view().typed, 'spoken');
    await phone.close();
    phone.alerts[1].secondaryButton.action();
    phone.alerts[1].secondaryButton.action();
    await settled();
    assert.deepEqual(phone.calls, [['h1', 'bot-busy', 'blank']]);
    assert.equal(phone.disk.has(key), false);
    assert.equal(phone.toasts.at(-1)[2], undefined);
    phone.show('main');
    phone.push(botAt(7000, [MAIN, { ...BLANK, createdAt: 7000 }]));
    phone.show('blank');
    old.keepVoice(old.original, 'late');
    assert.equal(phone.view().typed, '');
    assert.equal(phone.store.draftText(key), '');
  });
}

test('a changed draft invalidates the close question and an unchanged last slot keeps its text', async () => {
  const phone = await closeFixture([EMPTY_MAIN]);
  phone.type('draft');
  await phone.close();
  phone.type('newer');
  phone.alerts[0].secondaryButton.action();
  await settled();
  assert.deepEqual(phone.calls, []);
  phone.store.archiveBotChat = async () => phone.bot();
  await phone.close();
  phone.alerts[1].secondaryButton.action();
  await settled();
  assert.equal(phone.view().typed, 'newer');
  assert.equal(phone.toasts.length, 0);
});

test('only a chat returned as archived offers undo', async () => {
  const blank = await closeFixture();
  await blank.close();
  assert.equal(blank.alerts.length, 0);
  assert.equal(blank.toasts.at(-1)[2], undefined);
  const archived = await closeFixture([MAIN, SIDE]);
  const restored = [];
  archived.store.archiveBotChat = async () => ({ ...archived.bot(), chats: [{ ...MAIN, archived: true }, SIDE] });
  archived.store.restoreBotChatAction = (...args) => restored.push(args);
  await archived.close();
  archived.toasts.at(-1)[2]();
  assert.deepEqual(restored, [['h1', 'bot-busy', 'main', 'en']]);
});
