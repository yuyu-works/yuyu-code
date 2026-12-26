// A new Bot chat and what is sent in it while older states of the Bot come late over a slow connection
// (#1152), on the app's own page, store and connection. The test speaks for the Bot's computer.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { firstMessageDraftId } from '../main/ets/state/ComposerDrafts.ts';
import { joinDraftText } from '../main/ets/state/DraftTypes.ts';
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
const parts = {
  ...kit, joinDraftText, pendingErrorMessage, personalAgentCopy, scaledFont: (size) => size,
  botStarterSuggestions: () => [], isFullAccessMode: () => false, modeIconOf: () => 'mode',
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
for (const path of ['theme/BotStrings.ets', 'theme/BotV2Strings.ets']) Object.assign(parts, load(path, parts));
const { BotChatPage } = load('pages/BotChatPage.ets', parts);

/** The page of a Bot with these chats. */
async function onPage(chats = [MAIN, SIDE], prepare = () => {}) {
  meanwhile = undefined;
  const { store, disk } = openApp(new Map(), {
    ...botHelpers, writeAppearancePref: () => {}, writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null },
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
    if (['bots.list', 'bots.newChat', 'bots.sendChat'].includes(method)) asked.push({ id, method, params });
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
  phone.list(botAt(3000, chats));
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

test('a dictated first message uses the open chat and keeps its mode', async () => {
  const phone = await onPage();
  await phone.newChat();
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
