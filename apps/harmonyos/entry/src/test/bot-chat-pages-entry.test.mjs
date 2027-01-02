import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { parseBotChatsResult, parseBotView } from '../main/ets/state/BotProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { botChatsView } from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import * as botModel from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listText from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import * as parityText from '../main/ets/yuyu/YuyuParityText.ts';
import * as projectList from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import { openApp } from './app-store.mjs';
import { fixture, host } from './home-route-fixture.mjs';
import { workflowParts } from './workflow-parts.mjs';

function wireChat(prefix, i, extra = {}) {
  return {
    id: prefix + String(i),
    kind: 'user',
    sessionId: 's-' + prefix + String(i),
    title: 'Chat ' + prefix + String(i),
    archived: prefix === 'a',
    createdAt: i,
    updatedAt: i,
    ...extra,
  };
}

function wireBot({
  id = 'bot-1',
  name = 'Helper',
  openStart = 2,
  openEnd = 51,
  openTotal = 91,
  openBefore = { at: 2, id: 'o2' },
  archivedStart = 2,
  archivedEnd = 21,
  archivedTotal = 35,
  archivedBefore = { at: 2, id: 'a2' },
  removed = [],
  includeChatPage = true,
  extraChats = [],
  extra = {},
} = {}) {
  const chats = [];
  for (let i = openStart; i <= openEnd; i++) chats.push(wireChat('o', i));
  for (let i = archivedStart; i <= archivedEnd; i++) chats.push(wireChat('a', i));
  chats.push(...extraChats);
  const raw = {
    id,
    name,
    handle: 'helper',
    agentId: 'codex',
    mainSessionId: 's-o' + openEnd,
    defaultChatId: 'o' + openEnd,
    chats,
    createdAt: 100,
    updatedAt: openEnd,
  };
  if (includeChatPage) {
    raw.chatPage = {
      open: { total: openTotal, before: openBefore },
      archived: { total: archivedTotal, before: archivedBefore },
      removed,
    };
  }
  Object.assign(raw, extra);
  return raw;
}

function memoryFiles() {
  const map = new Map();
  return {
    exists: p => map.has(p),
    read: p => map.get(p),
    write: (p, text) => { map.set(p, text); },
    remove: (p, recursive) => {
      if (!recursive) { map.delete(p); return; }
      for (const k of [...map.keys()]) {
        if (k === p || k.startsWith(p + '/')) map.delete(k);
      }
    },
    list: dir => [...map.keys()].filter(k => k.startsWith(dir + '/')),
    size: p => (map.get(p)?.length ?? 0),
  };
}

test('BotProtocol parses chatPage leniently, ignores malformed chatPage without breaking BotView, and parses bots.chats', () => {
  const parsed = parseBotView(wireBot(), 'h1');
  assert.ok(parsed);
  assert.deepEqual(parsed.chatPage, {
    open: { total: 91, before: { at: 2, id: 'o2' } },
    archived: { total: 35, before: { at: 2, id: 'a2' } },
    removed: [],
  });

  const malformedCases = [
    'not-an-object',
    { open: { total: 50, before: null } }, // missing archived
    { open: { total: -1, before: null }, archived: { total: 0, before: null }, removed: [] },
    { open: { total: 1.5, before: null }, archived: { total: 0, before: null }, removed: [] },
    { open: { total: 50, before: { at: 1, id: '' } }, archived: { total: 0, before: null }, removed: [] },
    { open: { total: 50, before: 'bad' }, archived: { total: 0, before: null }, removed: [] },
    { open: { total: 50, before: null }, archived: { total: 0, before: null }, removed: 'bad' },
    { open: { total: 50, before: null }, archived: { total: 0, before: null }, removed: [123] },
  ];
  for (const bad of malformedCases) {
    const bot = parseBotView(wireBot({ extra: { chatPage: bad } }), 'h1');
    assert.ok(bot, `BotView must still decode for malformed chatPage: ${JSON.stringify(bad)}`);
    assert.equal(bot.chatPage, undefined);
    assert.equal(kit.openChatCount(bot), 50);
    assert.equal(kit.archivedChatCount(bot), 20);
    assert.equal(kit.chatCursor(bot, false), null);
  }

  // LiveSessions bots.chats request encoding & response decoding
  const wire = new LiveSessions('h1', 'Mac');
  const req = wire.botChats('bot-1', true, { at: 2, id: 'a2' });
  assert.equal(req.method, 'bots.chats');
  assert.deepEqual(req.params, {
    botId: 'bot-1',
    archived: true,
    before: { at: 2, id: 'a2' },
    limit: 50,
  });
  const okUpdate = wire.receive({
    type: 'response',
    id: req.id,
    result: { chats: [wireChat('a', 1)], before: null },
  });
  assert.equal(okUpdate.botChats?.chats.length, 1);
  assert.equal(okUpdate.botChats?.chats[0].id, 'a1');
  assert.equal(okUpdate.botChats?.before, null);

  assert.equal(parseBotChatsResult({ chats: 'bad', before: null }), undefined);
  assert.equal(parseBotChatsResult({ chats: [{ id: '' }], before: null }), undefined);
  assert.equal(parseBotChatsResult({ chats: [wireChat('a', 1)], before: { at: 1, id: '' } }), undefined);
});

test('DeviceCache persists and restores BotView.chatPage for offline lists', () => {
  const files = memoryFiles();
  const cache = new DeviceCache('/cache', files, undefined, 0, 0);
  const bot = parseBotView(wireBot(), 'h1');
  cache.saveLists('h1', () => ({
    savedAt: 1000,
    sessions: [],
    bots: [bot],
  }));
  cache.flush();

  const reloaded = new DeviceCache('/cache', files, undefined, 0, 0);
  const lists = reloaded.lists('h1');
  assert.ok(lists?.bots?.length === 1);
  assert.deepEqual(lists.bots[0].chatPage, bot.chatPage);
  assert.equal(kit.openChatCount(lists.bots[0]), 91);
  assert.equal(kit.archivedChatCount(lists.bots[0]), 35);
});

test('AppStore: no requests without chatPage, mid-flight bot.changed retries within 10 steps, and appended pages normalize unread without upsertBot', async () => {
  const app = openApp();
  const { store } = app;
  const wire = new LiveSessions('h1', 'Mac');
  const sent = [];
  let onCall = async () => ({});
  store.clients.set('h1', {
    wire,
    setConnected() {},
    cancelCalls() {},
    async call(req) {
      sent.push({ method: req.method, params: req.params });
      const res = await onCall(req);
      return wire.receive({ type: 'response', id: req.id, result: res });
    },
  });

  // 1. Legacy host without chatPage -> zero bots.chats requests.
  const legacyRaw = wireBot({ includeChatPage: false });
  onCall = async (req) => (req.method === 'bots.list' ? { bots: [legacyRaw], requests: [], channels: [] } : null);
  await store.refreshBots('h1');
  sent.length = 0;
  const legacyOutcome = await store.loadBotChats('h1', 'bot-1', false, 100);
  assert.equal(legacyOutcome, 'done');
  assert.equal(sent.length, 0);

  // 2. Paged host with mid-flight bot.changed + Bot visible (unread suppressed via normalizeVisibleBot).
  const initialRaw = wireBot({ openStart: 2, openEnd: 51, openTotal: 52, openBefore: { at: 2, id: 'o2' }, extra: { unread: true } });
  onCall = async (req) => {
    if (req.method === 'bots.list') return { bots: [initialRaw], requests: [], channels: [] };
    if (req.method === 'bots.show') return null;
    if (req.method === 'bots.chats') {
      const pageNum = sent.filter(c => c.method === 'bots.chats').length;
      if (pageNum === 1) {
        // Mid-flight bot.changed adds o52, shifting cursor to o3 and total to 53.
        const changedRaw = wireBot({
          openStart: 3, openEnd: 52, openTotal: 53, openBefore: { at: 3, id: 'o3' },
          extra: { unread: true, updatedAt: 52 },
        });
        const ev = wire.receive({ type: 'event', event: { type: 'bot.changed', bot: changedRaw } });
        assert.ok(ev.botChanged, 'expected bot.changed event to decode');
        store.upsertBot(ev.botChanged, true);
        return { chats: [wireChat('o', 1)], before: null };
      }
      return { chats: [wireChat('o', 1), wireChat('o', 0)], before: null };
    }
    return null;
  };
  store.botAppear('h1', 'screen-1', 'bot-1');
  await store.flushBotScreens('h1');
  await store.refreshBots('h1');
  assert.equal(store.botById('h1', 'bot-1').unread, false);

  sent.length = 0;
  let upsertCalls = 0;
  const origUpsert = store.upsertBot.bind(store);
  store.upsertBot = (...args) => { upsertCalls++; return origUpsert(...args); };

  const outcome = await store.loadBotChats('h1', 'bot-1', false, 100);
  assert.equal(outcome, 'done');
  const chatCalls = sent.filter(c => c.method === 'bots.chats');
  assert.equal(chatCalls.length, 2);
  assert.deepEqual(chatCalls[0].params.before, { at: 2, id: 'o2' });
  assert.deepEqual(chatCalls[1].params.before, { at: 2, id: 'o2' });
  // Only the simulated bot.changed event called upsertBot; append did NOT call upsertBot.
  assert.equal(upsertCalls, 1);
  const finalBot = store.botById('h1', 'bot-1');
  assert.equal(finalBot.unread, false);
  assert.equal(kit.openChatCount(finalBot), 53);
  assert.equal(kit.chatCursor(finalBot, false), null);
  assert.ok(finalBot.chats.some(c => c.id === 'o0'));

  // 3. Archive, restore, delete, rename of older loaded chat via real AppStore keep other loaded chats & update totals.
  store.upsertBot = origUpsert;
  onCall = async (req) => {
    if (req.method === 'bots.archiveChat') {
      const archived = wireChat('o', 0, { archived: true, updatedAt: 200 });
      return wireBot({
        openStart: 3, openEnd: 52, openTotal: 52, openBefore: { at: 3, id: 'o3' },
        archivedStart: 3, archivedEnd: 21, archivedTotal: 36, archivedBefore: { at: 3, id: 'a3' },
        extraChats: [archived],
        extra: { updatedAt: 200 },
      });
    }
    if (req.method === 'bots.restoreChat') {
      const restored = wireChat('o', 0, { archived: false, updatedAt: 201 });
      return wireBot({
        openStart: 4, openEnd: 52, openTotal: 53, openBefore: { at: 4, id: 'o4' },
        archivedStart: 2, archivedEnd: 21, archivedTotal: 35, archivedBefore: { at: 2, id: 'a2' },
        extraChats: [restored],
        extra: { updatedAt: 201 },
      });
    }
    if (req.method === 'bots.renameChat') {
      const restored = wireChat('o', 0, { archived: false, updatedAt: 201 });
      const renamed = wireChat('o', 1, { title: 'Renamed 1', updatedAt: 202 });
      return wireBot({
        openStart: 5, openEnd: 52, openTotal: 53, openBefore: { at: 5, id: 'o5' },
        extraChats: [restored, renamed],
        extra: { updatedAt: 202 },
      });
    }
    if (req.method === 'bots.deleteChat') {
      const restored = wireChat('o', 0, { archived: false, updatedAt: 201 });
      const renamed = wireChat('o', 1, { title: 'Renamed 1', updatedAt: 202 });
      return wireBot({
        openStart: 5, openEnd: 52, openTotal: 52, openBefore: { at: 5, id: 'o5' },
        extraChats: [restored, renamed],
        removed: ['o2'],
        extra: { updatedAt: 203 },
      });
    }
    return null;
  };
  await store.archiveBotChat('h1', 'bot-1', 'o0');
  assert.equal(kit.openChatCount(store.botById('h1', 'bot-1')), 52);
  assert.equal(kit.archivedChatCount(store.botById('h1', 'bot-1')), 36);
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o1'));

  await store.restoreBotChat('h1', 'bot-1', 'o0');
  assert.equal(kit.openChatCount(store.botById('h1', 'bot-1')), 53);
  assert.equal(kit.archivedChatCount(store.botById('h1', 'bot-1')), 35);
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o2'));

  await store.renameBotChat('h1', 'bot-1', 'o1', 'Renamed 1');
  assert.equal(store.botById('h1', 'bot-1').chats.find(c => c.id === 'o1')?.title, 'Renamed 1');
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o2'));

  await store.deleteBotChat('h1', 'bot-1', 'o2');
  assert.equal(kit.openChatCount(store.botById('h1', 'bot-1')), 52);
  assert.equal(store.botById('h1', 'bot-1').chats.find(c => c.id === 'o2'), undefined);
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o1'));
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o3'));
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o4'));
});

test('AppStore reconnect sends bots.show before bots.list and keeps open chat #60 active', async () => {
  const app = openApp(new Map(), {
    refreshAccountComputers: async () => {},
    refreshOwnRelayComputers: async () => {},
    relayRegions: {
      signedList: () => null,
      preferSponsorMessage: () => null,
      relayOn: false,
      officialPinOf: () => null,
      preferredRegions: () => [],
      registerOwnRelays: () => {},
      adoptHostOwn: () => {},
      adoptHostRegions: () => {},
      adoptHostSponsors: () => {},
    },
  });
  const { store } = app;
  const wire = new LiveSessions('h1', 'Mac');
  let connGen = 1;
  store.connections.set('h1', {
    carriesBytes: true,
    personalAgentSupported: true,
    get connectionGeneration() { return connGen; },
    get welcomeGeneration() { return connGen; },
    pushSupported: false,
    loadSupported: false,
  });

  // Simulate a real host: bots.list includes chat #60 (o1) ONLY if bots.show reported s-o1 first.
  const methodsOnConn = [];
  let hostShownSession = null;
  const baseWindow = () => wireBot({
    openStart: 11, openEnd: 60, openTotal: 60, openBefore: { at: 11, id: 'o11' },
    archivedStart: 1, archivedEnd: 0, archivedTotal: 0, archivedBefore: null,
    extraChats: hostShownSession === 's-o1' ? [wireChat('o', 1)] : [],
  });

  store.clients.set('h1', {
    wire,
    setConnected() {},
    cancelCalls() {},
    async call(req) {
      methodsOnConn.push({ method: req.method, params: req.params });
      if (req.method === 'bots.show') {
        hostShownSession = req.params?.chatSessionId ?? null;
        return wire.receive({ type: 'response', id: req.id, result: null });
      }
      if (req.method === 'bots.list') {
        return wire.receive({ type: 'response', id: req.id, result: { bots: [baseWindow()], requests: [], channels: [] } });
      }
      if (req.method === 'bots.chats') {
        const older = [];
        for (let i = 10; i >= 1; i--) older.push(wireChat('o', i));
        return wire.receive({ type: 'response', id: req.id, result: { chats: older, before: null } });
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });

  // Initial load & page in chat #60 (o1), then open chat #60.
  await store.refreshBots('h1');
  assert.equal(await store.loadBotChats('h1', 'bot-1', false, 100), 'done');
  assert.ok(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o1'));
  store.botAppear('h1', 'chat-screen', 'bot-1', 's-o1');
  await store.flushBotScreens('h1');

  // Disconnect host (host forgets shown session on fresh connection).
  hostShownSession = null;
  store.botScreensByHost.get('h1').disconnected();
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'offline' }];
  methodsOnConn.length = 0;

  // Reconnect via real AppStore.connected() with fresh connection generation.
  connGen = 2;
  store.connected({ id: 'h1', name: 'Mac', version: '0.2.19', addresses: [{ host: '127.0.0.1', port: 1234 }] }, false, 'dev-1');
  // Let microtasks & refreshBots settle.
  await store.flushBotScreens('h1');
  await new Promise(r => setTimeout(r, 20));

  const showIdx = methodsOnConn.findIndex(c => c.method === 'bots.show');
  const listIdx = methodsOnConn.findIndex(c => c.method === 'bots.list');
  assert.ok(showIdx >= 0, 'expected bots.show on reconnect');
  assert.ok(listIdx >= 0, 'expected bots.list on reconnect');
  assert.ok(showIdx < listIdx, `expected bots.show (${showIdx}) before bots.list (${listIdx}): ${methodsOnConn.map(c => c.method).join(', ')}`);
  assert.equal(methodsOnConn[showIdx].params.chatSessionId, 's-o1');

  // Loaded older pages (o2..o10) were dropped on reconnect, while open chat #60 (o1) was retained by the host!
  const reconnectedBot = store.botById('h1', 'bot-1');
  assert.equal(reconnectedBot.chats.some(c => c.id === 'o2'), false);
  assert.equal(reconnectedBot.chats.some(c => c.id === 'o1'), true);
  // BotChatPage.liveChat() lookup for currentChatId = 'o1' stays on 'o1', never falling back to defaultChatId ('o60').
  const found = reconnectedBot.defaultChatId && reconnectedBot.defaultChatId !== 'o1'
    ? reconnectedBot.chats?.find(c => c.id === 'o1')
    : kit.botChatById(reconnectedBot, 'o1');
  assert.equal(found?.id, 'o1');
});

test('total counts are used across tabs, Home, header menu, BotDeleteSheet, BotChatSwitcherSheet, and BotPage', () => {
  const bot = parseBotView(wireBot({ openTotal: 91, archivedTotal: 35 }), 'h1');
  const h = host('h1');
  const homeInput = {
    hosts: [h],
    readings: [{ hostId: 'h1', phase: 'ready' }],
    sessions: [],
    projectsByHost: { h1: [] },
    bots: [bot],
  };

  // 1. YuyuBotChatsModel tabs use totals (91, 35) and expose hasMore & totalChats.
  const chatsView = botChatsView({
    hostId: 'h1', hostName: 'Mac', botId: 'bot-1', phase: 'ready', home: homeInput,
  }, 'chats', '', 1000, 'en');
  assert.equal(chatsView.tabs.find(t => t.tab === 'chats')?.count, 91);
  assert.equal(chatsView.tabs.find(t => t.tab === 'archived')?.count, 35);
  assert.equal(chatsView.total, 50);
  assert.equal(chatsView.totalChats, 91);
  assert.equal(chatsView.hasMore, true);

  const archivedView = botChatsView({
    hostId: 'h1', hostName: 'Mac', botId: 'bot-1', phase: 'ready', home: homeInput,
  }, 'archived', '', 1000, 'en');
  assert.equal(archivedView.total, 20);
  assert.equal(archivedView.totalChats, 35);
  assert.equal(archivedView.hasMore, true);

  // 2. Home model uses openChatCount (91) for block.total and homeMore.total, keeping Home preview limit unchanged.
  const hv = home.homeView(homeInput);
  const botBlock = hv.sections.flatMap(s => s.blocks).find(b => b.kind === 'bot');
  assert.ok(botBlock);
  assert.equal(botBlock.total, 91);
  assert.equal(botBlock.lines.length, 50);
  const choice = home.homeSelection(botBlock, 'full', 5, 1);
  assert.equal(choice.visible.length, 5);
  assert.equal(choice.hidden.length, 45);
  const more = home.homeMore(botBlock, choice);
  assert.equal(more.kind, 'chats');
  assert.equal(more.total, 91);
  assert.equal(more.more, 86);

  // 3. YuyuBotChatHeader archived menu entry shows total 35.
  const headerParts = {
    ...kit,
    ...load('theme/BotStrings.ets', kit),
    ...load('theme/BotV2Strings.ets', kit),
    ...load('components/PopMenu.ets', { ...kit, scaledFont: n => n }),
    homeWords: homeText.homeWords,
    scaledFont: n => n,
    accountSession: { sessionGeneration: 1 },
    securityLock: { isLocked: false, lockCount: 0 },
  };
  const { YuyuBotChatHeader } = load('yuyu/parity/YuyuBotChatHeader.ets', headerParts);
  const header = open(YuyuBotChatHeader, {
    store: { botChannels: [], findSession: () => undefined, hostConnectionGeneration: () => 1, botById: () => bot, isHostConnected: () => true },
    hostId: 'h1', bot, hostName: 'Mac', chatId: 'o51', chatTitle: 'Main', online: true,
    palette: {}, strings: { language: 'en' },
  });
  const menuEntries = header.chats();
  const archivedEntry = menuEntries.find(e => e.icon === 'archive');
  assert.ok(archivedEntry);
  assert.equal(archivedEntry.value, '35');

  // 4. BotDeleteSheet shows total (91 + 35 = 126 chats).
  const deleteParts = {
    ...kit,
    ...load('theme/BotV2Strings.ets', kit),
    formatBotCount,
    scaledFont: n => n,
    MONO_FONT_FAMILY: 'mono',
  };
  const { BotDeleteSheet } = load('components/BotDeleteSheet.ets', deleteParts);
  const delSheet = open(BotDeleteSheet, {
    hostId: 'h1', bot, palette: {}, lang: 'en', isDark: false,
    store: { botById: () => bot, botAvatarUrl: () => '', textSizeIndex: 2, reduceMotion: false, isHostConnected: () => true },
  });
  assert.match(textOn(delSheet), /126 chats/);

  // 5. BotChatSwitcherSheet archivedCount() returns 35.
  const avParts = {
    ...kit,
    ...load('theme/BotV2Strings.ets', kit),
    ...load('theme/SessionStrings.ets', kit),
    prioritizeBotChats: list => list,
    scaledFont: n => n,
  };
  const { BotChatSwitcherSheet } = load('components/BotAVComponents.ets', avParts);
  const switcher = open(BotChatSwitcherSheet, {
    hostId: 'h1', bot, currentChatId: 'o51', palette: {}, lang: 'en', isDark: false,
    store: { botChannels: [], findSession: () => undefined, textSizeIndex: 2, reduceMotion: false, isHostConnected: () => true },
  });
  assert.equal(switcher.archivedCount(), 35);

  // 6. BotPage uses openChatCount (91), archivedChatCount (35), and botTotalChatCount (126).
  const botPageParts = {
    ...kit,
    ...load('theme/BotV2Strings.ets', kit),
    ...load('theme/BotStrings.ets', kit),
    prioritizeBotChats: list => list,
    formatBotCount,
    scaledFont: n => n,
    accountSession: { sessionGeneration: 1 },
    securityLock: { snapshot: () => ({ locked: false }), isLocked: false },
    PendingActionTracker: class { dispose() {} },
  };
  const { BotPage } = load('pages/BotPage.ets', botPageParts);
  const botPage = Object.assign(new BotPage.struct(), {
    hostId: 'h1', botId: 'bot-1', strings: { language: 'en' }, palette: {},
    store: { botById: () => bot, findSession: () => undefined, botChannels: [], textSizeIndex: 2 },
  });
  assert.equal(botPage.archivedChatsCount(bot), 35);
  assert.equal(botPage.chatCount(), 126);
});

test('YuyuBotChatsRoute auto-loads chats/archived, skips sent/project, restarts on tab/bot/reconnect/manual, and stops on disappear', async () => {
  const botA = parseBotView(wireBot({ id: 'bot', openTotal: 91, archivedTotal: 35 }), 'a');
  const botB = parseBotView(wireBot({ id: 'bot-b', openTotal: 75, archivedTotal: 25 }), 'a');
  const loadCalls = [];
  let pendingResolve = null;

  const { scope, page, store, render } = fixture('BotChats', {
    bots: [botA, botB],
    loadBotChats(hostId, botId, archived, createdAt, isActive) {
      const entry = { hostId, botId, archived, createdAt, isActive };
      loadCalls.push(entry);
      return new Promise((resolve) => {
        pendingResolve = (outcome) => {
          pendingResolve = null;
          resolve(outcome);
        };
      });
    },
  });

  // 1. Opening on 'chats' auto-starts loading once.
  assert.equal(loadCalls.length, 1);
  assert.equal(loadCalls[0].botId, 'bot');
  assert.equal(loadCalls[0].archived, false);
  assert.equal(loadCalls[0].isActive(), true);
  assert.equal(render().morePhase, 'loading');

  // Completing with 'more' (10-page cap) sets morePhase back to 'idle' without auto-retriggering.
  pendingResolve('more');
  await Promise.resolve();
  assert.equal(render().morePhase, 'idle');
  assert.equal(loadCalls.length, 1);

  // Manual "Load more" starts another run.
  render().onLoadMore();
  assert.equal(loadCalls.length, 2);
  assert.equal(render().morePhase, 'loading');

  // Failure sets morePhase to 'failed'; manual Retry starts another run.
  pendingResolve('failed');
  await Promise.resolve();
  assert.equal(render().morePhase, 'failed');
  assert.equal(loadCalls.length, 2);
  render().onLoadMore();
  assert.equal(loadCalls.length, 3);
  assert.equal(render().morePhase, 'loading');

  // Switching tab to 'archived' cancels prior run and starts archived load.
  const prevIsActive = loadCalls[2].isActive;
  render().onTabChange('archived');
  assert.equal(prevIsActive(), false);
  assert.equal(loadCalls.length, 4);
  assert.equal(loadCalls[3].archived, true);

  // Switching tab to 'sent' stops loading and sends NO request.
  const archIsActive = loadCalls[3].isActive;
  render().onTabChange('sent');
  assert.equal(archIsActive(), false);
  assert.equal(loadCalls.length, 4);
  assert.equal(render().morePhase, 'idle');

  // Switching back to 'chats' and then reconnecting (generation bump) starts fresh load.
  render().onTabChange('chats');
  assert.equal(loadCalls.length, 5);
  pendingResolve('more');
  await Promise.resolve();
  scope.generation = 1;
  store.bots = store.bots.slice();
  render();
  assert.equal(loadCalls.length, 6);

  // Switching Bot cancels previous and loads the new Bot.
  const beforeSwitch = loadCalls[5].isActive;
  page.botId = 'bot-b';
  render();
  assert.equal(beforeSwitch(), false);
  assert.equal(loadCalls.length, 7);
  assert.equal(loadCalls[6].botId, 'bot-b');

  // Disappearing stops in-flight run.
  const beforeClose = loadCalls[6].isActive;
  page.aboutToDisappear();
  assert.equal(beforeClose(), false);

  // Project-scoped drill-down (workPath set from start) never auto-loads.
  const scopedCalls = [];
  const scopedBase = fixture('BotChats', {
    bots: [],
    loadBotChats(...args) { scopedCalls.push(args); return Promise.resolve('done'); },
  });
  const { YuyuBotChatsRoute } = load('yuyu/parity/YuyuBotChatsRoute.ets', {
    ...scopedBase.parts,
    YuyuBotChatsPage: () => {},
  });
  scopedBase.store.bots = [botA];
  const scopedPage = open(YuyuBotChatsRoute, { ...scopedBase.props, workPath: '/code' });
  textOn(scopedPage);
  assert.equal(scopedCalls.length, 0);
});

test('YuyuBotChatsRoute opened with initialTab archived immediately auto-loads older archived chats', async () => {
  const bot = parseBotView(wireBot({ id: 'bot', openTotal: 91, archivedTotal: 35 }), 'a');
  const loadCalls = [];
  let resolveLoad = null;
  let childProps = null;
  const base = fixture('BotChats', {
    bots: [],
    loadBotChats(hostId, botId, archived, createdAt, isActive) {
      loadCalls.push({ hostId, botId, archived, createdAt, isActive });
      return new Promise((resolve) => {
        resolveLoad = (outcome) => {
          resolveLoad = null;
          resolve(outcome);
        };
      });
    },
  });
  const { YuyuBotChatsRoute } = load('yuyu/parity/YuyuBotChatsRoute.ets', {
    ...base.parts,
    YuyuBotChatsPage: (props) => { childProps = props; },
  });
  base.store.bots = [bot];
  const route = open(YuyuBotChatsRoute, { ...base.props, initialTab: 'archived' });
  textOn(route);
  assert.equal(loadCalls.length, 1);
  assert.equal(loadCalls[0].hostId, 'a');
  assert.equal(loadCalls[0].botId, 'bot');
  assert.equal(loadCalls[0].archived, true);
  assert.equal(loadCalls[0].isActive(), true);
  assert.equal(childProps.initialTab, 'archived');
  assert.equal(childProps.morePhase, 'loading');
  // Child echoing its initial tab on mount must not cancel or duplicate the archived load.
  childProps.onTabChange('archived');
  assert.equal(loadCalls.length, 1);
  assert.equal(loadCalls[0].isActive(), true);
  resolveLoad('done');
  await Promise.resolve();
  textOn(route);
  assert.equal(childProps.morePhase, 'idle');
  route.aboutToDisappear();
});

test('YuyuBotChatsPage & YuyuSessionList footer renders all states, stays during search/select, disables offline, hides when complete, and appends rows via onDataAdd', () => {
  const now = Date.UTC(2026, 11, 20, 12, 0);
  const nov = Date.UTC(2026, 10, 15, 12, 0);
  const dataAdds = [];
  let dataReloads = 0;
  const observed = new WeakSet();

  const uiScope = {
    ...workflowParts(),
    ...kit,
    ...projectList,
    ...botModel,
    ...home,
    ...homeText,
    ...listText,
    ...parityText,
    formatCount,
    popMenuOptions: () => ({}),
    ListScroller: class { closeAllSwipeActions() {} scrollToIndex() {} },
    LazyForEach(source, draw) {
      if (source && !observed.has(source)) {
        observed.add(source);
        source.registerDataChangeListener({
          onDataReloaded() { dataReloads++; },
          onDataAdd(i) { dataAdds.push(i); },
        });
      }
      for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
    },
  };
  const { LIGHT_PALETTE } = load('theme/Palette.ets', uiScope);
  uiScope.PopEntry = load('components/PopMenu.ets', uiScope).PopEntry;
  for (const file of [
    'theme/BotV2Strings',
    'theme/HomeNewSessionStrings',
    'theme/ProjectStrings',
    'theme/SessionStrings',
    'yuyu/parity/YuyuWaitCount',
    'yuyu/parity/YuyuHomeCards',
    'yuyu/parity/YuyuProjectListPage',
    'yuyu/parity/YuyuBotChatsPage',
  ]) {
    Object.assign(uiScope, load(file + '.ets', uiScope));
  }

  const makeInput = (bot, { signal = 'connected', phase = 'ready' } = {}) => ({
    hostId: 'a',
    hostName: 'Mac',
    botId: 'bot-1',
    phase,
    archivedPhase: phase,
    home: {
      hosts: [{ id: 'a', name: 'Mac', connection: signal === 'offline' ? 'offline' : 'direct', signal }],
      readings: [{ hostId: 'a', phase: phase === 'ready' ? 'ready' : 'reading' }],
      sessions: [],
      projectsByHost: { a: [] },
      bots: [bot],
    },
  });

  const botPartial = parseBotView(wireBot({
    openStart: 2, openEnd: 51, openTotal: 91, openBefore: { at: nov - 50, id: 'o2' },
    extra: {
      chats: Array.from({ length: 50 }, (_, idx) => wireChat('o', 51 - idx, { updatedAt: nov - idx, createdAt: nov - idx })),
    },
  }), 'a');

  let moreClicks = 0;
  const page = open(uiScope.YuyuBotChatsPage, {
    input: makeInput(botPartial),
    initialTab: 'chats',
    morePhase: 'loading',
    nowMs: now,
    language: 'zh-CN',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
    onLoadMore: () => { moreClicks++; },
  });

  // Loading state (Chinese)
  let txt = textOn(page);
  assert.match(txt, /已列出 50 个，共 91 个/);
  assert.match(txt, /正在读…/);

  // Failed state -> Retry button clickable
  page.morePhase = 'failed';
  txt = textOn(page);
  assert.match(txt, /已列出 50 个，共 91 个/);
  assert.match(txt, /重试/);
  controls(page).find(c => c.label === '重试').press();
  assert.equal(moreClicks, 1);

  // Stopped at 10-page cap (idle) -> Load more button clickable (English)
  page.morePhase = 'idle';
  page.language = 'en';
  txt = textOn(page);
  assert.match(txt, /50 of 91 chats listed/);
  assert.match(txt, /Load more/);
  controls(page).find(c => c.label === 'Load more').press();
  assert.equal(moreClicks, 2);

  // Stays visible while searching AND while selecting.
  all(page, 'TextInput')[0].onChange[0]('no-such-chat');
  assert.match(textOn(page), /50 of 91 chats listed/);
  all(page, 'TextInput')[0].onChange[0]('');
  controls(page).find(c => c.label === 'Select').press();
  assert.match(textOn(page), /50 of 91 chats listed/);
  controls(page).find(c => c.label === 'Cancel').press();

  // Offline -> button disabled, tap does nothing.
  page.input = makeInput(botPartial, { signal: 'offline', phase: 'offline' });
  txt = textOn(page);
  assert.match(txt, /50 of 91 chats listed/);
  assert.equal(controls(page).find(c => c.label === 'Load more'), undefined, 'offline Load more button must be disabled');
  const disabledFooter = all(page, 'Text').find(s => s.enabled?.[0] === false && s.onClick);
  assert.ok(disabledFooter, 'expected disabled Load more control in rendered tree');
  disabledFooter.onClick[0]();
  assert.equal(moreClicks, 2, 'offline Load more button must not fire');

  // Appending older chats in the same open month group triggers onDataAdd (not onDataReloaded) for scroll stability.
  page.input = makeInput(botPartial);
  textOn(page);
  controls(page).find(c => c.label.includes('November')).press();
  textOn(page);
  const reloadsBefore = dataReloads;
  dataAdds.length = 0;
  const botExtended = parseBotView(wireBot({
    openStart: 2, openEnd: 51, openTotal: 91, openBefore: { at: nov - 52, id: 'o0' },
    extra: {
      chats: Array.from({ length: 52 }, (_, idx) => wireChat('o', 51 - idx, { updatedAt: nov - idx, createdAt: nov - idx })),
    },
  }), 'a');
  page.input = makeInput(botExtended);
  txt = textOn(page);
  assert.match(txt, /52 of 91 chats listed/);
  assert.equal(dataReloads, reloadsBefore, 'appending older rows must not reload existing group');
  assert.deepEqual(dataAdds, [49, 50], 'expected incremental onDataAdd for the 2 appended rows');
  // Item 6: header accessibilityText tracks the updated section count (51, not stale 49).
  assert.ok(all(page, 'Row').some(r => r.accessibilityText?.[0] === 'November 51'));
  assert.ok(!all(page, 'Row').some(r => r.accessibilityText?.[0] === 'November 49'));

  // Once all chats are loaded (chatCursor === null), footer disappears completely.
  const botDone = parseBotView(wireBot({
    openStart: 1, openEnd: 51, openTotal: 51, openBefore: null,
  }), 'a');
  page.input = makeInput(botDone);
  txt = textOn(page);
  assert.doesNotMatch(txt, /chats listed/);
  assert.doesNotMatch(txt, /Load more/);
});


function buildRealUiScope({ security = { locked: false }, onDataAdd, onDataReloaded } = {}) {
  const observed = new WeakSet();
  const storage = new Map();
  const securityLock = { snapshot: () => security, lockCount: 0, get isLocked() { return security.locked; } };
  const scope = {
    ...workflowParts(),
    ...kit,
    ...projectList,
    ...botModel,
    ...home,
    ...homeText,
    ...listText,
    ...parityText,
    formatCount,
    popMenuOptions: () => ({}),
    securityLock,
    SECURITY_LOCK_STATE_KEY: 'security_lock_state',
    emptySecuritySnapshot: () => ({ locked: security.locked }),
    accountScopeKey: () => 'official',
    accountSession: { sessionGeneration: 1, state: { status: 'signedOut' } },
    AppStorage: { get: k => storage.get(k), setOrCreate: (k, v) => storage.set(k, v) },
    friendlyToastErrorWords: m => m,
    userSubSessionsOf: () => [],
    ListScroller: class { closeAllSwipeActions() {} scrollToIndex() {} },
    LazyForEach(source, draw) {
      if (source && !observed.has(source)) {
        observed.add(source);
        source.registerDataChangeListener({
          onDataReloaded() { onDataReloaded?.(); },
          onDataAdd(i) { onDataAdd?.(i); },
        });
      }
      for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
    },
  };
  const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
  scope.LIGHT_PALETTE = LIGHT_PALETTE;
  scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
  Object.assign(scope, load('components/ToastOverlay.ets', scope));
  for (const file of [
    'theme/PinStrings',
    'theme/BotV2Strings',
    'theme/HomeNewSessionStrings',
    'theme/ProjectStrings',
    'theme/SessionStrings',
    'theme/WorkflowStrings',
    'yuyu/parity/YuyuWaitCount',
    'yuyu/parity/YuyuHomeCards',
    'yuyu/parity/YuyuHomeSource',
    'yuyu/parity/YuyuChatActions',
    'yuyu/parity/YuyuWorkActions',
    'yuyu/parity/YuyuProjectListPage',
    'yuyu/parity/YuyuBotChatsPage',
    'yuyu/parity/YuyuBotChatsRoute',
  ]) {
    Object.assign(scope, load(file + '.ets', scope));
  }
  return scope;
}

test('reconnect waits for fresh bots.list before bots.chats, disables Load more until ready, and never enters failed', async () => {
  const app = openApp(new Map(), {
    refreshAccountComputers: async () => {},
    refreshOwnRelayComputers: async () => {},
    relayRegions: {
      signedList: () => null,
      preferSponsorMessage: () => null,
      relayOn: false,
      officialPinOf: () => null,
      preferredRegions: () => [],
      registerOwnRelays: () => {},
      adoptHostOwn: () => {},
      adoptHostRegions: () => {},
      adoptHostSponsors: () => {},
    },
  });
  const { store } = app;
  const wire = new LiveSessions('h1', 'Mac');
  let connGen = 1;
  store.connections.set('h1', {
    carriesBytes: true,
    personalAgentSupported: true,
    get connectionGeneration() { return connGen; },
    get welcomeGeneration() { return connGen; },
    pushSupported: false,
    loadSupported: false,
  });

  const initialBot = wireBot({ openStart: 3, openEnd: 52, openTotal: 52, openBefore: { at: 3, id: 'o3' } });
  let holdBotsList = false;
  let releaseBotsList = null;
  let botsListHeld = null;
  let holdFirstChats = true;
  let releaseFirstChats = null;
  const chatsCallsByGen = [];

  store.clients.set('h1', {
    wire,
    setConnected() {},
    cancelCalls() {},
    async call(req) {
      if (req.method === 'bots.list') {
        if (holdBotsList) {
          await new Promise((resolve) => {
            releaseBotsList = resolve;
            botsListHeld?.();
          });
        }
        return wire.receive({ type: 'response', id: req.id, result: { bots: [initialBot], requests: [], channels: [] } });
      }
      if (req.method === 'sessions.list' || req.method === 'projects.list' || req.method === 'tasks.list') {
        return wire.receive({ type: 'response', id: req.id, result: [] });
      }
      if (req.method === 'bots.chats') {
        chatsCallsByGen.push(connGen);
        if (holdFirstChats) {
          holdFirstChats = false;
          await new Promise((resolve) => { releaseFirstChats = resolve; });
        }
        return wire.receive({ type: 'response', id: req.id, result: { chats: [wireChat('o', 2), wireChat('o', 1)], before: null } });
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });

  // Connection 1: connected() runs sessions.list & bots.list, leaving homeListReads['h1/bots'] === 'ready'.
  store.connected({ id: 'h1', name: 'Mac', version: '0.2.19', addresses: [{ host: '127.0.0.1', port: 1234 }] }, false, 'dev-1');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.hasCurrentBotList('h1'), true);

  const uiScope = buildRealUiScope();
  const observedPhases = [];
  const route = open(uiScope.YuyuBotChatsRoute, {
    store, hostId: 'h1', botId: 'bot-1', initialTab: 'chats',
    palette: uiScope.LIGHT_PALETTE, language: 'en', isDark: false,
  });
  textOn(route);
  observedPhases.push(route.morePhase);
  assert.equal(chatsCallsByGen.length, 1);

  // Disconnect before paging finishes, then reconnect on connGen = 2 with bots.list held while sessions.list resolves immediately.
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'offline' }];
  route.sync();
  textOn(route);
  releaseFirstChats?.();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(kit.chatCursor(store.botById('h1', 'bot-1'), false)?.id, 'o3');

  connGen = 2;
  holdBotsList = true;
  const waitingForBotsList = new Promise((resolve) => { botsListHeld = resolve; });
  store.connected({ id: 'h1', name: 'Mac', version: '0.2.19', addresses: [{ host: '127.0.0.1', port: 1234 }] }, false, 'dev-1');
  await waitingForBotsList;
  await new Promise(r => setTimeout(r, 20));

  // sessions.list already returned, bots.list is still pending:
  route.sync();
  textOn(route);
  observedPhases.push(route.morePhase);
  assert.equal(store.hasCurrentBotList('h1'), false);
  assert.equal(route.input.phase, 'ready');
  assert.equal(route.input.botListCurrent, false);
  assert.deepEqual(chatsCallsByGen, [1], 'must not send bots.chats before fresh bots.list arrives');
  // Footer Load more button must be disabled while bots.list is pending.
  assert.equal(controls(route).find(c => c.label === 'Load more'), undefined);
  const disabledBtn = all(route, 'Text').find(n => n.enabled?.[0] === false && n.onClick);
  assert.ok(disabledBtn, 'expected disabled Load more button while waiting for bots.list');
  disabledBtn.onClick[0]();
  assert.deepEqual(chatsCallsByGen, [1]);
  // Direct AppStore.loadBotChats also cancels cleanly without sending a request.
  assert.equal(await store.loadBotChats('h1', 'bot-1', false, 100), 'cancelled');
  assert.deepEqual(chatsCallsByGen, [1]);

  // Release bots.list: route automatically resumes paging and finishes with zero failed states.
  holdBotsList = false;
  releaseBotsList();
  await new Promise(r => setTimeout(r, 30));
  route.sync();
  textOn(route);
  observedPhases.push(route.morePhase);
  await new Promise(r => setTimeout(r, 30));
  route.sync();
  textOn(route);
  observedPhases.push(route.morePhase);

  assert.equal(store.hasCurrentBotList('h1'), true);
  assert.equal(route.input.botListCurrent, true);
  assert.deepEqual(chatsCallsByGen, [1, 2]);
  assert.ok(!observedPhases.includes('failed'), 'must never enter failed phase: ' + observedPhases.join(','));
  const finalBot = store.botById('h1', 'bot-1');
  assert.equal(kit.chatCursor(finalBot, false), null);
  assert.ok(finalBot.chats.some(c => c.id === 'o1'));
  assert.ok(finalBot.chats.some(c => c.id === 'o2'));
  route.aboutToDisappear();
});

test('locking mid-load invalidates isActive, discards late page, blocks bot.changed reload, and unlocking resumes automatically', async () => {
  const app = openApp(new Map(), {
    refreshAccountComputers: async () => {},
    refreshOwnRelayComputers: async () => {},
    relayRegions: {
      signedList: () => null,
      preferSponsorMessage: () => null,
      relayOn: false,
      officialPinOf: () => null,
      preferredRegions: () => [],
      registerOwnRelays: () => {},
      adoptHostOwn: () => {},
      adoptHostRegions: () => {},
      adoptHostSponsors: () => {},
    },
  });
  const { store } = app;
  const wire = new LiveSessions('h1', 'Mac');
  const initialBot = wireBot({ openStart: 3, openEnd: 52, openTotal: 52, openBefore: { at: 3, id: 'o3' } });
  let chatsCalls = 0;
  let holdNextChats = true;
  let releaseChats = null;
  let chatsStarted = null;
  const firstChatsStarted = new Promise((resolve) => { chatsStarted = resolve; });

  store.clients.set('h1', {
    wire,
    setConnected() {},
    cancelCalls() {},
    async call(req) {
      if (req.method === 'sessions.list') {
        return wire.receive({ type: 'response', id: req.id, result: [] });
      }
      if (req.method === 'bots.list') {
        return wire.receive({ type: 'response', id: req.id, result: { bots: [initialBot], requests: [], channels: [] } });
      }
      if (req.method === 'bots.chats') {
        chatsCalls++;
        if (holdNextChats) {
          holdNextChats = false;
          await new Promise((resolve) => {
            releaseChats = resolve;
            chatsStarted?.();
          });
        }
        return wire.receive({ type: 'response', id: req.id, result: { chats: [wireChat('o', 2), wireChat('o', 1)], before: null } });
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });
  await store.refreshSessions('h1');
  await store.refreshBots('h1');

  const capturedActive = [];
  const origLoad = store.loadBotChats.bind(store);
  store.loadBotChats = (hostId, botId, archived, createdAt, isActive) => {
    capturedActive.push(isActive);
    return origLoad(hostId, botId, archived, createdAt, isActive);
  };

  const security = { locked: false };
  const uiScope = buildRealUiScope({ security });
  const route = open(uiScope.YuyuBotChatsRoute, {
    store, hostId: 'h1', botId: 'bot-1', initialTab: 'chats',
    palette: uiScope.LIGHT_PALETTE, language: 'en', isDark: false,
  });
  textOn(route);
  await firstChatsStarted;
  assert.equal(chatsCalls, 1);
  assert.equal(capturedActive.length, 1);
  assert.equal(capturedActive[0](), true);
  assert.equal(route.morePhase, 'loading');

  // Lock mid-load: isActive becomes false immediately; releasing late response must NOT write o1/o2 into store.bots.
  security.locked = true;
  route.security = { locked: true };
  route.securityChanged();
  assert.equal(capturedActive[0](), false);
  assert.equal(route.morePhase, 'idle');
  releaseChats();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(store.botById('h1', 'bot-1').chats.some(c => c.id === 'o1'), false);
  assert.equal(kit.chatCursor(store.botById('h1', 'bot-1'), false)?.id, 'o3');

  // While locked, bot.changed must NOT trigger a new bots.chats request.
  const changedRaw = wireBot({ openStart: 3, openEnd: 52, openTotal: 52, openBefore: { at: 3, id: 'o3' }, extra: { updatedAt: 99 } });
  const ev = wire.receive({ type: 'event', event: { type: 'bot.changed', bot: changedRaw } });
  store.upsertBot(ev.botChanged, true);
  route.sync();
  textOn(route);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(chatsCalls, 1);

  // Unlock: automatically resumes paging and writes older chats into store.bots.
  security.locked = false;
  route.security = { locked: false };
  route.securityChanged();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(chatsCalls, 2);
  const finalBot = store.botById('h1', 'bot-1');
  assert.equal(kit.chatCursor(finalBot, false), null);
  assert.ok(finalBot.chats.some(c => c.id === 'o1'));
  assert.ok(finalBot.chats.some(c => c.id === 'o2'));
  route.aboutToDisappear();
});

test('a refresh keys no row below the first one that changed, and writes a session row once', () => {
  const uiScope = buildRealUiScope();
  let reads = 0;
  const makeRow = (i, title) => ({
    key: `s${i}`,
    id: `s${i}`,
    kind: 'session',
    hostId: 'h1',
    get title() { reads++; return title; },
    agentId: 'codex',
    updatedAt: 1000,
    waiting: 0,
    running: 0,
    fresh: false,
    failed: false,
  });
  const viewFor = first => {
    const rows = Array.from({ length: 300 }, (_, i) => makeRow(i, i === 0 ? first : `Work ${i}`));
    return { state: 'ready', total: 300, groups: [{ key: 'all', kind: 'all', foldable: false, count: 300, rows }] };
  };
  const list = open(uiScope.YuyuSessionList, {
    identity: 'proj:1',
    rowVersion: 0,
    view: viewFor('Work 0'),
    language: 'en',
    palette: uiScope.LIGHT_PALETTE,
    nowMs: 2000,
  });
  list.view = viewFor('Renamed');
  reads = 0;
  list.update();
  assert.ok(reads <= 2, `a change in the first row read ${reads} rows`);

  const session = { id: 'h1/only-once', title: 'Work' };
  const key = uiScope.rowKey({ ...makeRow(1, 'Work'), session, node: { id: 'n1', session } });
  assert.equal(key.split('h1/only-once').length - 1, 1);
  assert.notEqual(key, uiScope.rowKey({ ...makeRow(1, 'Work'), session, node: { id: 'n1', session: { ...session, title: 'New' } } }));
});

test('rowKey strips BotView roleMarkdown and chats, avoids reloads on chat-only updates, reloads on name/avatar change, and appends via onDataAdd', () => {
  const dataAdds = [];
  let dataReloads = 0;
  const uiScope = buildRealUiScope({
    onDataAdd: i => dataAdds.push(i),
    onDataReloaded: () => { dataReloads++; },
  });

  const makeHeavyBot = ({ name = 'Helper', avatar = { emoji: '🤖', colorHex: '#112233' }, chatCount = 500, roleMarkdown = 'SECRET_ROLE_MARKDOWN_500' } = {}) => ({
    id: 'bot-1',
    hostId: 'h1',
    name,
    handle: 'helper',
    agentId: 'codex',
    avatar,
    roleMarkdown,
    description: 'desc',
    memoryCount: 0,
    status: 'idle',
    paused: false,
    activeCount: 0,
    mainSessionId: 's-0',
    defaultChatId: 'c0',
    targets: [],
    createdAt: 100,
    updatedAt: 200,
    chats: Array.from({ length: chatCount }, (_, i) => wireChat('c', i)),
  });

  const makeRow = (id, bot) => ({
    key: id,
    id,
    kind: 'session',
    hostId: 'h1',
    title: 'Work ' + id,
    agentId: 'codex',
    updatedAt: 1000,
    dispatchedBy: bot,
    waiting: 0,
    running: 0,
    fresh: false,
    failed: false,
  });

  const bot500 = makeHeavyBot();
  const row1 = makeRow('s1', bot500);
  const key = uiScope.rowKey(row1);
  assert.ok(!key.includes('SECRET_ROLE_MARKDOWN_500'), 'rowKey must not serialize roleMarkdown');
  assert.ok(!key.includes('c499'), 'rowKey must not serialize Bot chats');
  assert.ok(key.includes('Helper') && key.includes('#112233'), 'rowKey must keep visible Bot face fields');

  const viewFor = rows => ({
    state: 'ready',
    total: rows.length,
    groups: [{ key: 'all', kind: 'all', foldable: false, count: rows.length, rows }],
  });

  const list = open(uiScope.YuyuSessionList, {
    identity: 'proj:1',
    rowVersion: 0,
    view: viewFor([row1]),
    language: 'en',
    palette: uiScope.LIGHT_PALETTE,
    nowMs: 2000,
  });
  textOn(list);

  // Only Bot chats + roleMarkdown changed (500 -> 510 chats) -> no reload!
  const reloadsBeforeChats = dataReloads;
  dataAdds.length = 0;
  const bot510 = makeHeavyBot({ chatCount: 510, roleMarkdown: 'DIFFERENT_ROLE_510' });
  list.view = viewFor([makeRow('s1', bot510)]);
  textOn(list);
  assert.equal(dataReloads, reloadsBeforeChats, 'chat-only Bot update must not trigger onDataReloaded');
  assert.deepEqual(dataAdds, []);

  // Bot name changed -> triggers reload!
  const reloadsBeforeName = dataReloads;
  const botRenamed = makeHeavyBot({ name: 'Helper Renamed', chatCount: 510 });
  list.view = viewFor([makeRow('s1', botRenamed)]);
  textOn(list);
  assert.equal(dataReloads, reloadsBeforeName + 1, 'Bot name change must trigger onDataReloaded');

  // Bot avatar changed -> triggers reload!
  const reloadsBeforeAvatar = dataReloads;
  const botNewAvatar = makeHeavyBot({ name: 'Helper Renamed', avatar: { emoji: '🦊', colorHex: '#445566' }, chatCount: 510 });
  list.view = viewFor([makeRow('s1', botNewAvatar)]);
  textOn(list);
  assert.equal(dataReloads, reloadsBeforeAvatar + 1, 'Bot avatar change must trigger onDataReloaded');

  // Appending a new row at the tail -> incremental onDataAdd without reload!
  const reloadsBeforeAdd = dataReloads;
  dataAdds.length = 0;
  list.view = viewFor([makeRow('s1', botNewAvatar), makeRow('s2', botNewAvatar)]);
  textOn(list);
  assert.equal(dataReloads, reloadsBeforeAdd, 'appending a tail row must not reload');
  assert.deepEqual(dataAdds, [1], 'expected incremental onDataAdd for appended row');
});

test('reconnecting group ignores a delayed bots.list from a previous generation on the same client', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  const link = store.connections.get('h1');
  link.connectionGeneration = 1;
  const cached = { ...wireBot({ openStart: 1, openEnd: 1, openTotal: 1 }), hostId: 'h1', name: 'cached' };
  store.bots = [cached];
  const list = name => ({ bots: [{ ...cached, name }], requests: [], channels: [] });
  let release;
  client.call = async req => {
    if (req.method !== 'bots.list') return {};
    const result = await new Promise(resolve => { release = resolve; });
    return client.wire.receive({ type: 'response', id: req.id, result });
  };
  const stale = store.refreshBots('h1');
  link.connectionGeneration++;
  release(list('stale'));
  await stale;
  assert.equal(store.bots[0].name, 'cached');
  assert.equal(store.hasCurrentBotList('h1'), false);
  client.call = async () => ({});
  await store.refreshBots('h1');
  assert.equal(store.homeListReads['h1/bots'], 'failed');
  client.call = async req => req.method === 'bots.list' ? client.wire.receive({ type: 'response', id: req.id, result: list('current') }) : {};
  await store.refreshBots('h1');
  assert.equal(store.bots[0].name, 'current');
  assert.equal(store.hasCurrentBotList('h1'), true);
});

test('reconnecting group blocks first and existing session sends at the store until bots.list', async () => {
  const { store, calls } = openApp();
  const chat = { id: 'g', kind: 'channel', sessionId: 's', channel: { channelKey: 'tg', chatId: 'room' } };
  store.bots = [{ id: 'bot-a', hostId: 'h1', name: 'Bot', chats: [chat] }];
  store.findSession = () => ({ hostId: 'h1', id: 'h1/s', origin: 'bot_main', bot: { botId: 'bot-a' } });
  store.getThread = () => ({ status: 'idle' });
  store.isLive = () => true;
  await assert.rejects(store.sendBotChat('h1', 'bot-a', 'g', 'review'));
  assert.equal(calls.some(c => c.method === 'bots.sendChat'), false);
  assert.equal(store.canSend('h1/s'), false);
  store.botListGeneration.set(store.clients.get('h1'), store.hostConnectionGeneration('h1'));
  assert.equal(store.canSend('h1/s'), true);
});

test('reconnecting group keeps the new Bot list when a previous send replies late', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  const link = store.connections.get('h1');
  const chat = { id: 'g', kind: 'channel', channel: { channelKey: 'tg', chatId: 'room' } };
  const make = name => parseBotView(wireBot({ name, extraChats: [chat] }), 'h1');
  link.connectionGeneration = 1;
  store.botListGeneration.set(client, store.hostConnectionGeneration('h1'));
  store.bots = [make('old')];
  let release;
  client.call = () => new Promise(resolve => { release = resolve; });
  const pending = store.sendBotChat('h1', 'bot-1', 'g', 'message');
  link.connectionGeneration++;
  store.bots = [make('current')];
  store.botListGeneration.set(client, store.hostConnectionGeneration('h1'));
  release({ botSendMain: { sessionId: 's', bot: make('old') } });
  assert.equal((await pending).sessionId, 's');
  assert.equal(store.bots[0].name, 'current');
});
