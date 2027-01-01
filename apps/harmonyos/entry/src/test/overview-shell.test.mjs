import test from 'node:test';
import assert from 'node:assert/strict';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { botChatForSessionId, inboxTabDot, parseExternalDeepLink, rawSessionIdOf } from '../../../yuyu_kit/src/main/ets/index.ts';
import { externalPage } from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { needWords } from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';

function fixture(route) {
  const backSteps = new BackSteps();
  let inbox, work;
  const bindings = {
    ...load('state/ThreadRefDirectory.ets', { botChatForSessionId, rawSessionIdOf }),
    $detail: '', backSteps, ShellNav, inboxTabDot, MEDIUM_SPLIT_MIN_VP: 820, WINDOW_WIDTH_KEY: 'w', needWords, scaledFont: size => size,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    YuyuNeedRoute(args) { inbox = args; },
    YuyuOverviewView(args) { work = args; },
  };
  const { YuyuOverviewShell } = load('yuyu/parity/YuyuOverviewShell.ets', bindings);
  const page = open(YuyuOverviewShell, { store: { inboxThreads: () => [], findSession: () => undefined }, palette: {}, route, root: true,
    strings: { language: 'en', navOverview: 'Overview', ovModeInbox: 'Inbox' } });
  return { page, backSteps, read() { textOn(page); return page.inbox ? inbox : work; } };
}

test('an external visit selects a specific item, back clears just the detail and hidden pages release Back', () => {
  const f = fixture({ kind: 'overview' });
  f.read().onOpenInbox('host', 'msg');
  assert.equal(f.read().targetId, 'msg:host/msg');
  assert.equal(f.read().targetHostId, 'host');
  f.page.pageVisible = false;
  f.read();
  assert.equal(f.backSteps.back(), false);
  f.page.pageVisible = true;
  f.read();
  assert.equal(f.backSteps.back(), true);
  assert.equal(f.read().targetId, '');
  assert.equal(f.page.inbox, true);
  f.page.route = { kind: 'overview', hostId: 'computer', targetId: 'task:one', visit: 1 };
  assert.equal(f.read().targetId, 'task:one');
  assert.equal(f.read().targetHostId, 'computer');
  f.read().onOpenRequest('other', 'pending');
  assert.equal(f.read().targetId, 'pending');
  assert.equal(f.read().targetHostId, 'other');
  f.read().onSelectTarget('', '');
  assert.equal(f.backSteps.back(), false);
});

test('returning from overview opens the owning Bot chat or the ordinary session', () => {
  const f = fixture({ kind: 'overview' });
  const opened = [];
  const session = { id: 'mac/chat', hostId: 'mac', bot: { botId: 'bot', role: 'main' } };
  Object.assign(f.page.store, {
    findSession: id => id === session.id ? session : undefined,
    resolveBotHomeHost: () => 'home',
    hasPairedHost: id => id === 'home',
    botById: (host, bot) => host === 'home' && bot === 'bot' ? { mainSessionId: 'chat' } : undefined,
  });
  f.page.nav.openBotChat = (...args) => opened.push(['bot_chat', ...args]);
  f.page.nav.openSession = (...args) => opened.push(['session', ...args]);
  f.read().onOpenSession(session.id);
  assert.deepEqual(opened, [['bot_chat', 'home', 'bot', 'main']]);
  session.bot = undefined;
  f.read().onOpenSession(session.id);
  assert.deepEqual(opened[1], ['session', 'mac', 'mac/chat']);
});

test('opening the source of a retired notification preserves the entry only for its own request', () => {
  const raw = 'com.anzhiyu.yuyucode.harmonyos://overview?inbox=1&hostId=a&sessionId=a%2Fs&itemId=a%2Fs%3A%3Aq&entryId=e';
  const f = fixture(externalPage(parseExternalDeepLink(raw), 'b'));
  const opened = [];
  f.page.nav.openSession = (...args) => opened.push(args);
  f.read().onOpenSession('a/s');
  f.read().onSelectTarget('a', 'a/s::other');
  f.read().onOpenSession('a/s');
  assert.deepEqual(opened, [['a', 'a/s', 'e'], ['a', 'a/s']]);
});

test('overview outputs use the link router for both artifacts and external links', () => {
  const f = fixture({ kind: 'overview' });
  const opened = [];
  f.page.nav.openLink = (...args) => opened.push(args);
  const url = 'https://example.org/repo/pull/123';
  f.read().onOpenArtifactLink(url, 'worker');
  assert.deepEqual(opened, [[url, 'worker']]);
});

test('the retained switcher follows unread, waiting and language changes', () => {
  const { page } = fixture({ kind: 'overview' });
  const threads = [];
  page.store.inboxThreads = () => threads;
  assert.equal(textOn(page), 'Overview Inbox');
  threads.push({ hasUnread: true });
  assert.match(textOn(page), /Inbox\s+Unread/);
  threads.push({ hasWaitingHandOff: true });
  assert.match(textOn(page), /Inbox\s+Needs you$/);
  page.strings = { language: 'zh-CN', navOverview: '总览', ovModeInbox: '收件箱' };
  assert.match(textOn(page), /总览 收件箱\s+等你$/);
  threads.length = 0;
  assert.equal(textOn(page), '总览 收件箱');
});


test('YuyuOverviewShell forwards Bot chat and Bot tasks callbacks to YuyuNeedRoute', () => {
  const f = fixture({ kind: 'need', hostId: 'a', targetId: 'msg:a/m' });
  const calls = [];
  f.page.nav.openBotChat = (...args) => calls.push(['bot_chat', ...args]);
  f.page.nav.openBotTasks = (...args) => calls.push(['bot_tasks', ...args]);
  const props = f.read();
  props.onOpenBotChat('a', 'bot-1', 'main');
  props.onOpenBotTasks('a', 'bot-1', 'req-0123456789ab');
  assert.deepEqual(calls, [
    ['bot_chat', 'a', 'bot-1', 'main'],
    ['bot_tasks', 'a', 'bot-1', 'req-0123456789ab'],
  ]);
});

test('opening a session from inbox detail resolves Bot chats and preserves notification entryId for that request only', () => {
  const raw = 'com.anzhiyu.yuyucode.harmonyos://overview?inbox=1&hostId=a&sessionId=a%2Fs&itemId=a%2Fs%3A%3Aq&entryId=e';
  const f = fixture(externalPage(parseExternalDeepLink(raw), 'b'));
  const opened = [];
  const session = { id: 'a/s', hostId: 'a', origin: 'bot_main', bot: { botId: 'bot', role: 'main' } };
  Object.assign(f.page.store, {
    findSession: id => id === session.id ? session : undefined,
    resolveBotHomeHost: () => 'a',
    hasPairedHost: id => id === 'a',
    botById: (host, bot) => host === 'a' && bot === 'bot'
      ? { id: 'bot', chats: [{ id: 'side', kind: 'user', sessionId: 's' }] } : undefined,
  });
  f.page.nav.openBotChat = (...args) => opened.push(['bot_chat', ...args]);
  f.page.nav.openSession = (...args) => opened.push(['session', ...args]);

  // Same notification request -> opens the exact Bot chat with entryId.
  f.read().onOpenSession('a/s');
  // Switching to a sibling request on the same Bot chat -> opens the Bot chat without the old entryId.
  f.read().onSelectTarget('a', 'a/s::other');
  f.read().onOpenSession('a/s');
  // Non-bot_main (e.g. bot_work) -> opens the session itself, never bot_chat.
  session.origin = 'bot_work';
  session.bot = { botId: 'bot', role: 'work' };
  f.read().onOpenSession('a/s');

  assert.deepEqual(opened, [
    ['bot_chat', 'a', 'bot', 'side', 'e'],
    ['bot_chat', 'a', 'bot', 'side'],
    ['session', 'a', 'a/s'],
  ]);
});
