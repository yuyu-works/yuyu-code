import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allBotChats,
  appendChats,
  archivedChatCount,
  BOT_CHATS_PAGE_LIMIT,
  BotChatsOrder,
  botTotalChatCount,
  chatCursor,
  keepingPages,
  loadBotChatPages,
  openChatCount,
  withBotChatsOf,
  withBotUnread,
} from '../main/ets/index.ts';

function chat(prefix, i, extra = {}) {
  return {
    id: prefix + String(i),
    kind: 'user',
    sessionId: 's' + prefix + String(i),
    title: prefix + String(i),
    archived: prefix === 'a',
    createdAt: i,
    updatedAt: i,
    ...extra,
  };
}

function makeWindow(extra = {}) {
  const openRows = [];
  for (let i = 2; i <= 51; i++) openRows.push(chat('o', i));
  const archivedRows = [];
  for (let i = 2; i <= 21; i++) archivedRows.push(chat('a', i));
  return {
    id: 'b',
    hostId: 'h1',
    name: 'Bot',
    handle: 'bot',
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'codex',
    targets: [],
    scope: { level: 'read' },
    limits: { maxActive: 1 },
    paused: false,
    mainSessionId: 'so51',
    defaultChatId: 'o51',
    chats: openRows.concat(archivedRows),
    chatPage: {
      open: { total: 51, before: { at: 2, id: 'o2' } },
      archived: { total: 21, before: { at: 2, id: 'a2' } },
      removed: [],
    },
    createdAt: 1,
    updatedAt: 51,
    roleMarkdown: '',
    status: 'idle',
    activeCount: 0,
    needsYouCount: 0,
    pendingHostCount: 0,
    todayCount: 0,
    memoryCount: 0,
    ...extra,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeCache() {
  const order = new BotChatsOrder();
  const bots = new Map();
  const show = (bot) => { bots.set(bot.id, bot); return bot; };
  return {
    order,
    bots,
    push(bot) { return show(order.pushed(bot)); },
    answer(bot) { return show(order.answered(bot)); },
    list(bot, askedAt) { return show(order.listed(bot, askedAt)); },
    append(result, botId, archived, before, askedAt) {
      const current = bots.get(botId);
      if (!current) return false;
      if (!order.append(current.hostId, botId, result, archived, before, askedAt)) return false;
      show(order.withHostChats(current));
      return true;
    },
    reconnect(hostId = 'h1') { order.reconnected(hostId); },
  };
}

test('loads both open and archived lists, keeps pages across bot.changed, and preserves totals', () => {
  const cache = makeCache();
  const bot = makeWindow();
  cache.push(clone(bot));
  assert.equal(openChatCount(bot), 51);
  assert.equal(archivedChatCount(bot), 21);
  assert.equal(botTotalChatCount(bot), 72);

  for (const archived of [false, true]) {
    const current = cache.bots.get('b');
    const before = chatCursor(current, archived);
    assert.deepEqual(before, { at: 2, id: archived ? 'a2' : 'o2' });
    const askedAt = cache.order.taken;
    const prefix = archived ? 'a' : 'o';
    const result = {
      chats: [chat(prefix, 1, { title: 'Needle' })],
      before: null,
    };
    assert.equal(cache.append(result, 'b', archived, before, askedAt), true);
    assert.equal(chatCursor(cache.bots.get('b'), archived), null);
  }

  const full = cache.bots.get('b');
  assert.equal(allBotChats(full).length, 72);
  assert.equal(openChatCount(full), 51);
  assert.equal(archivedChatCount(full), 21);
  assert.deepEqual(
    allBotChats(full).filter(c => c.title === 'Needle').map(c => c.id).sort(),
    ['a1', 'o1'],
  );

  // Fresh bot.changed with the original 50+20 window keeps all 72 loaded chats.
  cache.push(clone(bot));
  assert.deepEqual(cache.bots.get('b'), full);
});

test('old hosts without chatPage and retained rows completing total need no request', () => {
  const legacy = makeWindow({ chatPage: undefined });
  assert.equal(openChatCount(legacy), 50);
  assert.equal(archivedChatCount(legacy), 20);
  assert.equal(botTotalChatCount(legacy), 70);
  assert.equal(chatCursor(legacy, false), null);
  assert.equal(chatCursor(legacy, true), null);

  const retained = makeWindow();
  retained.chats.push(chat('o', 1));
  assert.equal(chatCursor(retained, false), null);
  assert.notEqual(chatCursor(retained, true), null);

  // Empty cursor id is treated as no cursor.
  const emptyCursor = makeWindow();
  emptyCursor.chatPage.open.before = { at: 2, id: '' };
  assert.equal(chatCursor(emptyCursor, false), null);
});

test('rejects every invalid, changed-window, non-advancing, oversized, wrong-list, or mismatched-count page', () => {
  const bot = makeWindow();
  const cache = makeCache();
  cache.push(clone(bot));
  const askedAt = cache.order.taken;
  const cursor = chatCursor(bot, false);
  assert.deepEqual(cursor, { at: 2, id: 'o2' });
  const validPage = { chats: [chat('o', 1)], before: null };

  const spacious = makeWindow();
  spacious.chatPage.open.total = 110;
  const eqWindow = makeWindow();
  eqWindow.chatPage.open.total = 110;
  const eqCursor = { at: 2, id: 'o2_edge' };
  eqWindow.chatPage.open.before = eqCursor;

  // 1. Non-advancing / mismatched next cursor (result.before !== last chat cursor)
  assert.equal(cache.append({ chats: [chat('o', 1)], before: cursor }, 'b', false, cursor, askedAt), false);
  // 2. Chat newer than before cursor (new id, ample total, matching before -> only cursor-order check rejects)
  const newerChat = chat('o', 9, { id: 'n9' });
  assert.equal(appendChats(spacious, { chats: [newerChat], before: { at: 9, id: 'n9' } }, false, cursor), undefined);
  // 3. Chat equal to before cursor (not strictly older; new id & matching before -> only cursor-order check rejects)
  const equalChat = chat('o', 2, { id: 'o2_edge' });
  assert.equal(appendChats(eqWindow, { chats: [equalChat], before: eqCursor }, false, eqCursor), undefined);
  assert.equal(appendChats(spacious, { chats: [chat('o', 2)], before: cursor }, false, cursor), undefined);
  // 4. Same timestamp with greater id ('o3x' > 'o2', not older; new id & matching before -> only cursor-order check rejects)
  const sameMsGreater = chat('o', 2, { id: 'o3x' });
  assert.equal(appendChats(spacious, { chats: [sameMsGreater], before: { at: 2, id: 'o3x' } }, false, cursor), undefined);
  // 5. Wrong list (archived chat mixed with a valid open chat -> only archived-flag check rejects)
  const wrongArchived = chat('a', 1, { id: 'ax1' });
  const okOpen = chat('o', 1, { id: 'ox1' });
  assert.equal(appendChats(spacious, { chats: [okOpen, wrongArchived], before: { at: 1, id: 'ax1' } }, false, cursor), undefined);
  // 6. Empty page (both null before and non-null cursor before)
  assert.equal(cache.append({ chats: [], before: null }, 'b', false, cursor, askedAt), false);
  assert.equal(appendChats(spacious, { chats: [], before: cursor }, false, cursor), undefined);
  // 7. Chat with empty id
  assert.equal(cache.append({ chats: [chat('o', 1, { id: '' })], before: null }, 'b', false, cursor, askedAt), false);
  // 8. Oversized page (> BOT_CHATS_PAGE_LIMIT) with ample total (>= 105) and matching before -> only page-limit check rejects
  const oversized = [];
  for (let i = 0; i < BOT_CHATS_PAGE_LIMIT + 1; i++) {
    oversized.push(chat('o', 1, { id: 'x' + String(i).padStart(3, '0'), updatedAt: 1 }));
  }
  const lastOversized = oversized[oversized.length - 1];
  assert.equal(
    appendChats(spacious, { chats: oversized, before: { at: lastOversized.updatedAt, id: lastOversized.id } }, false, cursor),
    undefined,
  );
  // 9. Wrong before cursor passed by caller
  assert.equal(cache.append(validPage, 'b', false, { at: 2, id: 'o3' }, askedAt), false);
  // 10. Count exceeds total (2 new open chats when only 1 missing; non-null before -> only count > total rejects)
  assert.equal(cache.append({ chats: [chat('o', 1), chat('o', 0)], before: { at: 0, id: 'o0' } }, 'b', false, cursor, askedAt), false);
  // 11. Premature end (before: null while count < total)
  const bigger = makeWindow();
  bigger.chatPage.open.total = 55;
  assert.equal(appendChats(bigger, { chats: [chat('o', 1)], before: null }, false, cursor), undefined);
  // 12. Stale askedAt (seq > askedAt)
  assert.equal(cache.append(validPage, 'b', false, cursor, askedAt - 1), false);
  // 13. Bot state unchanged after all rejections
  assert.deepEqual(cache.bots.get('b'), bot);

  // 14. Removal in fresh bot.changed rejects stale page and keeps chat removed.
  const removed = clone(bot);
  removed.chatPage.removed = ['o1'];
  removed.chatPage.open.total = 50;
  removed.chatPage.open.before = null;
  cache.push(removed);
  assert.equal(cache.append(validPage, 'b', false, cursor, askedAt), false);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);

  // 15. keepingPages refuses to overflow total if fresh window has smaller total.
  const loadedBigger = makeWindow();
  loadedBigger.chats.push(chat('o', 1), chat('o', 0));
  loadedBigger.chatPage.open.total = 52;
  loadedBigger.chatPage.open.before = null;
  const shrunk = makeWindow();
  shrunk.chatPage.open.total = 51;
  const kept = keepingPages(shrunk, loadedBigger);
  assert.equal(kept.chats.filter(c => !c.archived).length, 50);
  assert.deepEqual(kept.chatPage.open.before, { at: 2, id: 'o2' });
});

test('merges overlap, deduplicates within a page, honors removals, and drops pages on new incarnation', () => {
  const bot = makeWindow();
  bot.chatPage.open.total = 52;
  bot.chats.push(chat('o', 1));
  const cache = makeCache();
  cache.push(clone(bot));

  const old = chat('o', 0);
  const cursor = chatCursor(bot, false);
  const page = { chats: [chat('o', 1), old, clone(old)], before: null };
  const at = cache.order.taken;
  assert.equal(cache.append(page, 'b', false, cursor, at), true);
  assert.equal(allBotChats(cache.bots.get('b')).length, 72);

  // Removal drops loaded older chat o0.
  const afterRemove = clone(bot);
  afterRemove.chatPage.removed = ['o0'];
  afterRemove.chatPage.open.total = 51;
  cache.push(afterRemove);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'o0'), undefined);

  // Reload o0, then a new Bot incarnation (different createdAt) drops loaded pages.
  const cache2 = makeCache();
  cache2.push(clone(bot));
  assert.equal(cache2.append(page, 'b', false, cursor, cache2.order.taken), true);
  assert.notEqual(cache2.bots.get('b').chats.find(c => c.id === 'o0'), undefined);

  const reborn = makeWindow({ createdAt: 900 });
  cache2.push(clone(reborn));
  assert.deepEqual(cache2.bots.get('b'), reborn);
  assert.equal(cache2.bots.get('b').chats.find(c => c.id === 'o0'), undefined);
});

test('a page does not acknowledge an ahead answer or resurrect an older list, and reconnect drops loaded pages', () => {
  const original = makeWindow();
  const cache = makeCache();
  cache.push(clone(original));
  const asked = cache.order.taken;

  const renamed = clone(original);
  renamed.chats[0].title = 'Changed';
  renamed.updatedAt = 80;
  cache.answer(renamed);

  const page = { chats: [chat('o', 1)], before: null };
  const cursor = chatCursor(original, false);
  // Stale askedAt rejected after ahead answer.
  assert.equal(cache.append(page, 'b', false, cursor, asked), false);

  const current = cache.order.taken;
  assert.equal(cache.append(page, 'b', false, cursor, current), true);

  // Older list snapshot and older push do not undo rename or drop o1.
  cache.list(clone(original), asked);
  cache.push(clone(original));
  assert.equal(cache.bots.get('b').chats[0].title, 'Changed');
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);

  // Reconnect drops loaded older pages.
  cache.reconnect('h1');
  cache.push(clone(original));
  assert.deepEqual(cache.bots.get('b'), original);
});

test('same timestamp uses descending id order (<) and a disjoint fresh window restarts at its edge', () => {
  const bot = makeWindow();
  bot.chatPage.open.total = 103;
  const cache = makeCache();
  cache.push(clone(bot));

  const older = chat('o', 1, { updatedAt: 2 });
  const end = { at: 2, id: 'o1' };
  const before = chatCursor(bot, false);
  assert.equal(cache.append({ chats: [older], before: end }, 'b', false, before, cache.order.taken), true);

  // Overlapping window preserves deeper cursor end.
  cache.push(clone(bot));
  assert.deepEqual(chatCursor(cache.bots.get('b'), false), end);

  // Disjoint new window leaves a gap and restarts at fresh.
  const fresh = { at: 54, id: 'o54' };
  const disjoint = clone(bot);
  const openRows = [];
  for (let i = 54; i <= 103; i++) openRows.push(chat('o', i));
  const archivedRows = [];
  for (let i = 2; i <= 21; i++) archivedRows.push(chat('a', i));
  disjoint.chats = openRows.concat(archivedRows);
  disjoint.chatPage.open.before = fresh;
  disjoint.defaultChatId = 'o103';
  disjoint.updatedAt = 103;
  cache.push(disjoint);
  assert.deepEqual(chatCursor(cache.bots.get('b'), false), fresh);
});

test('withBotUnread and withBotChatsOf preserve chatPage', () => {
  const bot = makeWindow({ unread: true });
  const read = withBotUnread(bot, false);
  assert.equal(read.unread, false);
  assert.deepEqual(read.chatPage, bot.chatPage);

  const bare = makeWindow({ chats: [chat('o', 51)], chatPage: undefined, name: 'Renamed Bot' });
  const combined = withBotChatsOf(bare, bot);
  assert.equal(combined.name, 'Renamed Bot');
  assert.deepEqual(combined.chatPage, bot.chatPage);
  assert.equal(combined.chats.length, bot.chats.length);
});

test('archive, restore, delete, and rename of older loaded chats update counts and preserve other loaded chats', () => {
  // 70 open chats (o1..o70, window o21..o70) and 25 archived chats (a1..a25, window a6..a25).
  const makeWindow70 = () => {
    const openRows = [];
    for (let i = 21; i <= 70; i++) openRows.push(chat('o', i));
    const archivedRows = [];
    for (let i = 6; i <= 25; i++) archivedRows.push(chat('a', i));
    return makeWindow({
      defaultChatId: 'o70',
      mainSessionId: 'so70',
      updatedAt: 70,
      chats: openRows.concat(archivedRows),
      chatPage: {
        open: { total: 70, before: { at: 21, id: 'o21' } },
        archived: { total: 25, before: { at: 6, id: 'a6' } },
        removed: [],
      },
    });
  };
  const cache = makeCache();
  cache.push(makeWindow70());

  // Load older open o1..o20 and older archived a1..a5.
  const olderOpen = [];
  for (let i = 20; i >= 1; i--) olderOpen.push(chat('o', i));
  const olderArchived = [];
  for (let i = 5; i >= 1; i--) olderArchived.push(chat('a', i));
  assert.equal(cache.append({ chats: olderOpen, before: null }, 'b', false, { at: 21, id: 'o21' }, cache.order.taken), true);
  assert.equal(cache.append({ chats: olderArchived, before: null }, 'b', true, { at: 6, id: 'a6' }, cache.order.taken), true);
  assert.equal(openChatCount(cache.bots.get('b')), 70);
  assert.equal(archivedChatCount(cache.bots.get('b')), 25);

  // 1. Archive older chat o5: host moves o5 into archived window, drops open total to 69, bumps archived total to 26.
  const afterArchive = makeWindow70();
  afterArchive.updatedAt = 100;
  const archivedO5 = chat('o', 5, { archived: true, updatedAt: 100 });
  // Host window now has newest 50 open (o21..o70) + newest 20 archived (a7..a25 + o5).
  afterArchive.chats = afterArchive.chats.filter(c => c.id !== 'a6').concat([archivedO5]);
  afterArchive.chatPage = {
    open: { total: 69, before: { at: 21, id: 'o21' } },
    archived: { total: 26, before: { at: 7, id: 'a7' } },
    removed: [],
  };
  cache.answer(afterArchive);
  assert.equal(openChatCount(cache.bots.get('b')), 69);
  assert.equal(archivedChatCount(cache.bots.get('b')), 26);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'o5')?.archived, true);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'a1'), undefined);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'a6'), undefined);

  // 2. Restore older archived chat a2: host moves a2 into open window, totals 70 and 25.
  const afterRestore = makeWindow70();
  afterRestore.updatedAt = 101;
  const restoredA2 = chat('a', 2, { archived: false, updatedAt: 101 });
  // Newest 50 open: o22..o70 + a2; newest 20 archived: a7..a25 + o5.
  afterRestore.chats = afterRestore.chats.filter(c => c.id !== 'o21' && c.id !== 'a6').concat([restoredA2, archivedO5]);
  afterRestore.chatPage = {
    open: { total: 70, before: { at: 22, id: 'o22' } },
    archived: { total: 25, before: { at: 7, id: 'a7' } },
    removed: [],
  };
  cache.answer(afterRestore);
  assert.equal(openChatCount(cache.bots.get('b')), 70);
  assert.equal(archivedChatCount(cache.bots.get('b')), 25);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'a2')?.archived, false);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o21'), undefined);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);

  // 3. Delete older chat o6: host puts o6 in removed, open total 69.
  const afterDelete = clone(afterRestore);
  afterDelete.updatedAt = 102;
  afterDelete.chatPage.open.total = 69;
  afterDelete.chatPage.removed = ['o6'];
  cache.answer(afterDelete);
  assert.equal(openChatCount(cache.bots.get('b')), 69);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'o6'), undefined);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);

  // 4. Rename older chat o7: host includes renamed o7 in window, count stays 69, other loaded chats stay.
  const afterRename = clone(afterDelete);
  afterRename.updatedAt = 103;
  const renamedO7 = chat('o', 7, { title: 'Renamed older chat', updatedAt: 103 });
  afterRename.chats = afterRename.chats.filter(c => c.id !== 'o22').concat([renamedO7]);
  afterRename.chatPage.open.before = { at: 23, id: 'o23' };
  cache.answer(afterRename);
  assert.equal(openChatCount(cache.bots.get('b')), 69);
  assert.equal(cache.bots.get('b').chats.find(c => c.id === 'o7')?.title, 'Renamed older chat');
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o1'), undefined);
  assert.notEqual(cache.bots.get('b').chats.find(c => c.id === 'o22'), undefined);
});

test('loadBotChatPages retries on mid-flight bot.changed up to 10 attempts, stops at 10, and fails when unchanged state rejects', async () => {
  // Case 1a: overlapping bot.changed mid-flight -> discards stale page, keepingPages keeps o2 & cursor o2, retry completes!
  {
    const cache = makeCache();
    const initial = makeWindow();
    cache.push(clone(initial));
    const asks = [];
    const outcome = await loadBotChatPages({
      isValid: () => true,
      liveBot: () => cache.bots.get('b'),
      taken: () => cache.order.taken,
      sequenceOf: () => cache.order.sequenceOf('h1', 'b'),
      fetchPage: async (before) => {
        asks.push(before);
        if (asks.length === 1) {
          const moved = clone(initial);
          moved.chats = moved.chats.filter(c => c.id !== 'o2').concat([chat('o', 52)]);
          moved.updatedAt = 52;
          moved.chatPage.open = { total: 52, before: { at: 3, id: 'o3' } };
          cache.push(moved);
          return { chats: [chat('o', 1)], before: null };
        }
        return { chats: [chat('o', 1)], before: null };
      },
      append: (result, before, askedAt) => cache.append(result, 'b', false, before, askedAt),
    }, false);
    assert.equal(outcome, 'done');
    assert.equal(asks.length, 2);
    assert.deepEqual(asks[0], { at: 2, id: 'o2' });
    assert.deepEqual(asks[1], { at: 2, id: 'o2' });
    assert.equal(openChatCount(cache.bots.get('b')), 52);
    assert.equal(chatCursor(cache.bots.get('b'), false), null);
  }

  // Case 1b: disjoint bot.changed mid-flight -> discards stale page, retries from fresh window cursor, finishes!
  {
    const cache = makeCache();
    const initial = makeWindow();
    cache.push(clone(initial));
    const asks = [];
    const outcome = await loadBotChatPages({
      isValid: () => true,
      liveBot: () => cache.bots.get('b'),
      taken: () => cache.order.taken,
      sequenceOf: () => cache.order.sequenceOf('h1', 'b'),
      fetchPage: async (before) => {
        asks.push(before);
        if (asks.length === 1) {
          const disjoint = clone(initial);
          const freshOpen = [];
          for (let i = 54; i <= 103; i++) freshOpen.push(chat('o', i));
          disjoint.chats = freshOpen.concat(initial.chats.filter(c => c.archived));
          disjoint.updatedAt = 103;
          disjoint.defaultChatId = 'o103';
          disjoint.chatPage.open = { total: 103, before: { at: 54, id: 'o54' } };
          cache.push(disjoint);
          return { chats: [chat('o', 1)], before: null };
        }
        // Return the 3 missing gap chats (o53, o52, o1) older than o54 (o2..o51 were already kept by keepingPages!).
        return { chats: [chat('o', 53), chat('o', 52), chat('o', 1)], before: null };
      },
      append: (result, before, askedAt) => cache.append(result, 'b', false, before, askedAt),
    }, false);
    assert.equal(outcome, 'done');
    assert.equal(asks.length, 2);
    assert.deepEqual(asks[0], { at: 2, id: 'o2' });
    assert.deepEqual(asks[1], { at: 54, id: 'o54' });
    assert.equal(openChatCount(cache.bots.get('b')), 103);
    assert.equal(chatCursor(cache.bots.get('b'), false), null);
  }

  // Case 2: bot.changed arrives on every attempt -> stops at 10 attempts with 'more', never 'failed' or infinite loop.
  {
    const cache = makeCache();
    let ver = 51;
    cache.push(makeWindow());
    let asks = 0;
    const outcome = await loadBotChatPages({
      isValid: () => true,
      liveBot: () => cache.bots.get('b'),
      taken: () => cache.order.taken,
      sequenceOf: () => cache.order.sequenceOf('h1', 'b'),
      fetchPage: async () => {
        asks++;
        ver++;
        const changed = makeWindow({ updatedAt: ver });
        changed.chats[0].title = 'v' + ver;
        cache.push(changed);
        return { chats: [chat('o', 1)], before: null };
      },
      append: (result, before, askedAt) => cache.append(result, 'b', false, before, askedAt),
    }, false);
    assert.equal(outcome, 'more');
    assert.equal(asks, 10);
  }

  // Case 3: state did NOT change, host returned invalid page -> fails immediately.
  {
    const cache = makeCache();
    cache.push(makeWindow());
    let asks = 0;
    const outcome = await loadBotChatPages({
      isValid: () => true,
      liveBot: () => cache.bots.get('b'),
      taken: () => cache.order.taken,
      sequenceOf: () => cache.order.sequenceOf('h1', 'b'),
      fetchPage: async () => {
        asks++;
        return { chats: [], before: null };
      },
      append: (result, before, askedAt) => cache.append(result, 'b', false, before, askedAt),
    }, false);
    assert.equal(outcome, 'failed');
    assert.equal(asks, 1);
  }
});
