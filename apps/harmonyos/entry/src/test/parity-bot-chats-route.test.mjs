import test from 'node:test';
import assert from 'node:assert/strict';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { homeView } from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import { botChatsView, botSwipeActions, commonActions } from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import { fixture, host, helper, summary, project } from './home-route-fixture.mjs';

test('chat counts wait for a full list and distinguish a failed read, offline, empty and populated', () => {
  const { scope, store, render, calls } = fixture('BotChats', { bots: [helper('a')] });
  const view = (tab = 'sent') => botChatsView(render().input, tab, '', 100, 'en');
  scope.ready = false;
  store.sessionListReads = {};
  assert.equal(view().state, 'reading');
  assert.equal(view().tabs[0].count, undefined);
  store.failedListHosts = ['a'];
  assert.equal(view().state, 'failed');
  store.hosts = [{ ...host('a'), signal: 'offline' }];
  assert.equal(view().state, 'offline');
  render().onRetry('a', 'sent');
  assert.deepEqual(calls, [['connect', 'a']]);
  store.failedListHosts = [];
  store.hosts = [host('a')];
  scope.ready = true;
  assert.equal(view().state, 'empty');
  store.botSessions = [summary('a', 'job', { origin: 'bot_work', bot: { botId: 'bot' } })];
  assert.equal(view().state, 'ready');
  assert.deepEqual(view().tabs.map(t => t.count), [2, 1, 1]);
  assert.equal(view('archived').groups[0].rows[0].id, 'closed');
  store.hosts = [{ ...host('a'), connectionReason: 'update_host' }];
  assert.equal(view().state, 'failed');
});

test('project work uses the worker and the Bot owner independently, even for identical Bot ids', () => {
  const { scope, page, store, render, calls } = fixture('BotChats', {
    bots: [helper('a'), helper('b')], hosts: [host('a'), host('b')], hostProjectsByHost: { b: [project] },
    botSessions: ['a', 'b'].map(homeHostId => summary('b', homeHostId, {
      origin: 'bot_work', bot: { botId: 'bot', homeHostId }, projectPath: '/added',
    })),
  });
  page.workHostId = 'b';
  page.workPath = '/code';
  store.archivedSessions = [
    summary('a', 'old', { origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'a' } }),
    summary('b', 'user-old', { projectPath: '/added' }),
    summary('b', 'other-host-bot-old', { projectPath: '/added', origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'b' } }),
    summary('b', 'bot-a-old', { projectPath: '/added', origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'a' } }),
  ];
  assert.equal(render().input.workArchivedCount, 1);
  assert.equal(render().input.hostName, 'Computer b');
  const view = () => botChatsView(render().input, 'chats', '', 100, 'en');
  assert.equal(view().tab, 'sent');
  assert.equal(view().total, 1);
  assert.equal(view().groups[0].rows[0].session.id, 'b/a');
  render().onOpenSession('b', 'b/a');
  render().onOpenWorkArchive('b', 'bot', '/code');
  render().onOpenChat('b', 'bot', 'second');
  render().onOpenChat('a', 'bot', 'second');
  assert.deepEqual(calls, [
    ['session', 'b', 'b/a'],
    ['archived', 'b', '/code', { hostId: 'a', botId: 'bot' }],
    ['chat', 'a', 'bot', 'second'],
  ]);
  store.hosts = [host('a'), { ...host('b'), signal: 'offline' }];
  assert.equal(view().state, 'offline');
  scope.server = 'two';
  store.bots = [];
  store.botSessions = [];
  store.hosts = [host('a')];
  assert.equal(view().total, 0);
  assert.equal(view().state, 'failed');
});

test('a device link or a matching request resolves remote work across Home, project, dispatch and writes', async () => {
  const jobs = ['x', 'y'].map(name => summary('a', name, { origin: 'bot_work', projectPath: '/added',
    bot: { botId: 'bot', role: 'work', homeHostId: 'device-b', visibility: 'project', requestId: name } }));
  const extra = { bots: [helper('a'), helper('b')], hosts: [host('a'), host('b')], botSessions: jobs };
  const { parts, store, calls, render } = fixture('Home', extra);
  const initial = render().inputBox.current;
  const projectLines = home => parts.homeView(home).sections.flatMap(s => s.blocks)
    .find(block => block.kind === 'project').lines;
  const sent = (home, hostId) => botChatsView({ home, hostId, botId: 'bot', phase: 'ready' }, 'sent', '', 100, 'en');
  assert.deepEqual(projectLines(initial).map(line => line.dispatchedBy), [undefined, undefined]);
  assert.equal(sent(initial, 'a').total, 0);
  assert.equal(sent(initial, 'b').total, 0);
  render().onOpenBotWork('a', 'bot', '/code');
  assert.deepEqual(calls, []);

  const links = { a: { devices: [{ id: 'device-b', twoWayHostId: 'b' }] } };
  store.remoteAccessStatusByHost = links;
  const home = render().inputBox.current;
  assert.notEqual(home, initial);
  assert.deepEqual(projectLines(home).map(line => [line.dispatchedBy?.hostId, line.batch]), [['b', 2]]);
  const list = parts.projectListView({ home, hostId: 'a', path: '/code', phase: 'ready' }, '', 100);
  const batch = list.groups[0].rows[0];
  assert.equal(batch.batch, 2);
  render().onOpenBotWork(batch.hostId, batch.id, '/code', batch.dispatchedBy.hostId);
  assert.deepEqual(calls, [['chats', 'b', 'bot', 'sent', 'a', '/code']]);
  assert.equal(sent(home, 'b').total, 2);
  assert.equal(sent(home, 'a').total, 0);
  assert.equal(jobs[0].bot.homeHostId, 'device-b');

  store.remoteAccessStatusByHost = {};
  assert.equal(sent(render().inputBox.current, 'b').total, 0);
  store.botRequests = [{ id: 'x', hostId: 'b' }];
  assert.equal(sent(render().inputBox.current, 'b').total, 2);
  store.botSessions = [summary('a', 'default', {
    origin: 'bot_work', bot: { botId: 'bot', role: 'work', homeHostId: 'device-b', requestId: 'x' },
  })];
  assert.equal(render().inputBox.current.visibilityBySession['a/default'], 'project');
  store.bots = [helper('a')];
  assert.equal(render().inputBox.current.visibilityBySession['a/default'], 'bot_private');
  assert.equal(sent(render().inputBox.current, 'b').total, 0);

  const chats = fixture('BotChats', { ...extra, remoteAccessStatusByHost: links });
  for (const id of ['a', 'b']) chats.store.clients.set(id, { ...chats.store.clients.get('h1') });
  chats.page.hostId = 'b';
  chats.page.workHostId = 'a';
  chats.page.workPath = '/code';
  const rows = botChatsView(chats.render().input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
  assert.equal(rows.length, 2);
  chats.render().onOpenSession('a', 'a/x');
  assert.deepEqual(chats.calls.splice(0), [['session', 'a', 'a/x']]);
  chats.store.markSessionUnread = id => { chats.calls.push(id); return true; };
  chats.render().onSessionAction(rows, 'unread');
  await settle();
  assert.deepEqual(chats.calls.splice(0).sort(), ['a/x', 'a/y']);
  chats.store.deleteSession = chats.record('delete');
  chats.render().onSessionAction(rows, 'confirmDelete');
  assert.equal(chats.view.alert, undefined);
  chats.render().onSessionAction(rows, 'archive');
  assert.ok(chats.view.alert);
  chats.store.remoteAccessStatusByHost = {};
  chats.render().onOpenSession('a', 'a/x');
  chats.view.alert.secondaryButton.action();
  chats.render().onSessionAction(rows, 'unread');
  await settle();
  assert.deepEqual(chats.calls, []);
});

function actionFixture(route = 'BotChats') {
  const result = fixture(route, { bots: [helper('a')], botSessions: [summary('a', 'second')] });
  const { calls, record, store, view } = result;
  for (const id of ['a', 'b']) store.clients.set(id, { ...store.clients.get('h1') });
  store.showToast = (message, _label, undo) => { view.undo = undo; view.toast = message; };
  store.renameBotChat = record('rename');
  store.setBotDefaultChat = record('main');
  store.markSessionUnread = (...args) => { calls.push(['unread', ...args]); return true; };
  store.deleteBotChat = record('delete');
  store.restoreBotChatAction = record('undo');
  store.restoreBotChat = record('restore');
  store.archiveBotChat = (hostId, botId, id) => {
    calls.push(['archive', hostId, botId, id]);
    const bot = store.bots[0];
    const chats = bot.chats.map(c => c.id === id ? { ...c, archived: true } : c);
    store.bots = [{ ...bot, chats }];
    return store.bots[0];
  };
  return result;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('closing an empty chat never offers undo and a mixed receipt restores only the archived chat', async () => {
  for (const mixed of [false, true]) {
    const { calls, store, render, view, page } = actionFixture();
    const bot = store.bots[0];
    store.bots = [{ ...bot, chats: bot.chats.map(c => c.id === 'second' ? { ...c, sessionId: undefined } : c) }];
    store.archiveBotChat = (_host, _bot, id) => {
      const current = store.bots[0];
      const chats = current.chats.flatMap(c => c.id !== id ? [c] : c.sessionId ? [{ ...c, archived: true }] : []);
      store.bots = [{ ...current, chats }];
      return store.bots[0];
    };
    page.language = mixed ? 'en' : 'zh-CN';
    render().onChatAction('a', 'bot', mixed ? ['main', 'second'] : ['second'], 'archive');
    await settle();
    if (mixed) {
      assert.match(view.toast, /Archived 1 chat.*closed 1 empty chat/);
      view.undo();
      await settle();
      assert.deepEqual(calls, [['undo', 'a', 'bot', 'main', 'en']]);
    } else {
      assert.match(view.toast, /已关闭/);
      assert.doesNotMatch(view.toast, /归档/);
      assert.equal(view.undo, undefined);
    }
  }
});

test('an unchanged last empty chat or a different identity is neither closed nor archived', async () => {
  for (const change of ['unchanged', 'chat', 'session', 'bot', 'missing']) {
    const { store, render, view } = actionFixture();
    const bot = store.bots[0];
    const empty = { ...bot.chats.find(c => c.id === 'second'), sessionId: undefined, createdAt: 42 };
    store.bots = [{ ...bot, mainSessionId: undefined, chats: [empty] }];
    store.archiveBotChat = () => {
      const updated = { ...store.bots[0], chats: [{ ...empty, archived: change !== 'unchanged' }] };
      if (change === 'chat') updated.chats[0].createdAt++;
      if (change === 'session') updated.chats[0].sessionId = 'other';
      if (change === 'bot') updated.id = 'other';
      if (change === 'missing') updated.chats = undefined;
      return updated;
    };
    render().onChatAction('a', 'bot', ['second'], 'archive');
    await settle();
    assert.equal(view.undo, undefined, change);
    assert.doesNotMatch(view.toast ?? '', /Archived|Closed/, change);
  }
});

test('archive and undo process only the submitted chats, not a newly arrived one', async () => {
  const { calls, store, render, view } = actionFixture();
  render().onChatAction('a', 'bot', ['second', 'main'], 'archive');
  const bot = store.bots[0];
  store.bots = [{ ...bot, chats: bot.chats.concat({ id: 'new', title: 'New', kind: 'user' }) }];
  await settle();
  assert.deepEqual(calls.splice(0).map(c => c[3]).sort(), ['main', 'second']);
  view.undo();
  await settle();
  assert.deepEqual(calls.map(c => c[3]).sort(), ['main', 'second']);
  assert.ok(calls.every(c => c[0] === 'undo'));
});

test('chat delete prompts expire on reconnect, server change, lock or chat replacement', async () => {
  for (const change of ['connection', 'server', 'lock', 'chat', 'leave', 'confirm']) {
    const { scope, calls, store, render, view, page } = actionFixture();
    render().onChatAction('a', 'bot', ['second'], 'confirmDelete');
    assert.equal(calls.length, 0);
    if (change === 'connection') scope.generation++;
    if (change === 'server') scope.server = 'other';
    if (change === 'lock') scope.locked = true;
    if (change === 'chat') store.bots = [helper('a')];
    if (change === 'chat') store.bots[0].chats.find(c => c.id === 'second').sessionId = 'replaced';
    if (change === 'leave') page.aboutToDisappear();
    view.alert.secondaryButton.action();
    view.alert.secondaryButton.action();
    await settle();
    assert.deepEqual(calls, change === 'confirm' ? [['delete', 'a', 'bot', 'second']] : [], change);
  }
});

test('Home and the chat list use the same Bot mutations and qualified session ids', async () => {
  const { calls, render, page } = actionFixture('Home');
  const target = { hostId: 'a', botId: 'bot', chatId: 'second', sessionId: 'a/second', path: null };
  render().onAction(target, 'rename');
  assert.equal(await page.rename.save(' Renamed '), true);
  render().onAction(target, 'mainChat');
  await settle();
  render().onAction(target, 'unread');
  await settle();
  assert.deepEqual(calls, [['rename', 'a', 'bot', 'second', 'Renamed'], ['main', 'a', 'bot', 'second'],
    ['unread', 'a/second', true]]);
});

function workFixture() {
  const result = actionFixture();
  const { store, render, calls } = result;
  store.botSessions = ['one', 'two'].map(name => summary('a', name, {
    origin: 'bot_work', bot: { botId: 'bot' }, pinned: true, pinnedAt: 1, pinScope: 'sidebar',
  }));
  const rows = botChatsView(render().input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
  assert.equal(rows.length, 2);
  store.archiveSession = (id, children) => { calls.push(['archive', id, children]); return id === 'a/two'; };
  store.unarchiveSessionRestoringPin = (id, pin) => calls.push(['undo', id, pin]);
  store.deleteSession = id => { calls.push(['delete', id]); return true; };
  return { ...result, rows };
}

test('sent batch archives only checked sessions and undoes only successful archives with their old pin place', async () => {
  const { store, render, calls, rows, view } = workFixture();
  render().onSessionAction(rows, 'archive');
  assert.equal(calls.length, 0);
  store.botSessions = store.botSessions.concat(summary('a', 'new', { origin: 'bot_work', bot: { botId: 'bot' } }));
  view.alert.secondaryButton.action();
  await settle();
  assert.deepEqual(calls.splice(0).sort(), [['archive', 'a/one', false], ['archive', 'a/two', false]]);
  view.undo();
  await settle();
  assert.deepEqual(calls, [['undo', 'a/two', 'sidebar']]);
});

test('Home can undo an archive acknowledged after the original page has disappeared', async () => {
  const { calls, render, page, view, store } = actionFixture('Home');
  const target = { hostId: 'a', botId: 'bot', chatId: 'second', sessionId: 'a/second', path: null };
  render().onArchive(target, 'archive', () => assert.fail('the original page no longer owns undo'));
  page.aboutToDisappear();
  store.selectedHostId = 'another';
  await settle();
  assert.deepEqual(calls.splice(0), [['archive', 'a', 'bot', 'second']]);
  view.undo();
  view.undo();
  await settle();
  assert.deepEqual(calls, [['undo', 'a', 'bot', 'second', 'en']]);
});

test('the global undo action outlives the chat list and restores only its archived receipt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, render, page, parts, store } = actionFixture();
  store.showToast = parts.showAppToast;
  render().onChatAction('a', 'bot', ['second'], 'archive');
  await settle();
  assert.deepEqual(calls.splice(0), [['archive', 'a', 'bot', 'second']]);
  page.aboutToDisappear();
  t.mock.timers.tick(500);
  assert.equal(parts.AppStorage.get(parts.APP_TOAST_KEY).actionLabel, 'Undo');
  parts.runAppToastAction();
  await settle();
  assert.deepEqual(calls, [['undo', 'a', 'bot', 'second', 'en']]);
});

test('dispatch undo survives leaving the page and restores the original pin scopes once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, render, calls, rows, view, page, parts } = workFixture();
  store.showToast = parts.showAppToast;
  store.archiveSession = id => {
    store.botSessions = store.botSessions.filter(s => s.id !== id);
    return true;
  };
  render().onSessionAction(rows, 'archive');
  view.alert.secondaryButton.action();
  await settle();
  page.aboutToDisappear();
  t.mock.timers.tick(500);
  parts.runAppToastAction();
  parts.runAppToastAction();
  await settle();
  assert.deepEqual(calls.sort(), [['undo', 'a/one', 'sidebar'], ['undo', 'a/two', 'sidebar']]);
});

function singleDispatch(children = false, queued = false) {
  const result = actionFixture();
  const { store, parts, props, calls, view } = result;
  const requests = [];
  store.hosts = [host('a'), host('b')];
  store.bots = [helper('b')];
  store.remoteAccessStatusByHost = { a: { devices: [{ id: 'device-b', twoWayHostId: 'b' }] } };
  store.botSessions = [summary('a', 'x', {
    origin: 'bot_work', createdAt: 42, pinned: true, pinnedAt: 2, pinScope: 'project',
    bot: { role: 'work', botId: 'bot', homeHostId: 'device-b', visibility: 'project' },
  })];
  if (children) store.subSessions = [summary('a', 'kid', { parentId: 'x', phase: 'running' })];
  store.fetchRunningWork = async () => [];
  if (queued) {
    const client = store.clients.get('a');
    store.scheduleNotificationSync = () => {};
    client.call = (request, _, current, mode) => {
      const pending = Promise.withResolvers();
      requests.push({ ...request, current, mode, ...pending });
      return pending.promise;
    };
  } else {
    store.archiveSession = (id, all) => { calls.push(['archive', id, all]); return true; };
    store.unarchiveSessionRestoringPin = (id, pin) => calls.push(['undo', id, pin]);
    store.projectWriteGuard = id => parts.archiveHost(store, id);
  }
  store.showToast = (message, label, action, icon) => {
    view.undo = action;
    parts.showAppToast(message, label, action, icon);
  };
  const deps = { ...parts, ...load('components/PinPlaceSheet.ets', parts),
    ...load('theme/HomeNewSessionStrings.ets', parts), stringsFor: language => ({ language }) };
  const tree = load('components/HomeTreeRows.ets', deps);
  const { YuyuBotChatsRoute } = load('yuyu/parity/YuyuBotChatsRoute.ets', { ...deps,
    userSubSessionsOf: tree.userSubSessionsOf, ArchiveWithChildrenSheet: options => { view.sheet = options; },
  });
  const page = open(YuyuBotChatsRoute, { ...props, hostId: 'b', workHostId: 'a', workPath: '/code' });
  textOn(page);
  const rows = botChatsView(view.page.input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
  assert.deepEqual(rows.map(r => r.id), ['a/x']);
  view.page.onSessionAction(rows, 'archive');
  if (children) textOn(page);
  const choose = (all, options = view.sheet) => {
    const sheet = open(tree.ArchiveWithChildrenSheet, options);
    const words = deps.homeNewSessionStrings('en');
    const label = all ? words.stopAndArchiveAll : words.archiveOnlyThisShort;
    controls(sheet).find(c => c.label === label).press();
  };
  return { ...result, page, choose, requests, toast: () => parts.AppStorage.get(parts.APP_TOAST_KEY) };
}

async function queuedDispatch(beforeChoice = () => {}) {
  const f = singleDispatch(true, true);
  beforeChoice(f.store);
  const work = f.store.botSessions[0];
  f.choose(false);
  await settle();
  assert.equal(f.requests[0]?.method, 'sessions.archive', f.toast()?.message);
  assert.equal(f.requests[0].mode, 'noReplay');
  assert.ok(f.requests[0].current());
  const undo = async () => {
    f.store.botSessions = [];
    f.requests[0].resolve({});
    await settle();
    f.page.aboutToDisappear();
    f.parts.runAppToastAction();
    await settle();
    assert.equal(f.requests[1]?.method, 'sessions.unarchive');
    assert.ok(f.requests[1].current());
    return f.requests[1];
  };
  return { ...f, work, undo };
}

test('dispatch checks both computers, the Bot and the assignment while archive and undo are queued', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const restoring of [false, true]) {
    for (const change of ['bot', 'owner', 'worker', 'link', 'request', 'connection', 'lock']) {
      const { store, work, undo, requests, parts, toast } = await queuedDispatch();
      const request = restoring ? await undo() : requests[0];
      if (change === 'bot') store.bots = [{ ...store.bots[0], createdAt: 456 }];
      if (change === 'owner' || change === 'worker') {
        const id = change === 'owner' ? 'b' : 'a';
        store.clients.set(id, { ...store.clients.get(id) });
      }
      if (change === 'link') store.remoteAccessStatusByHost = {};
      if (change === 'request') {
        work.bot.requestId = 'other';
        store.botSessions = [work];
      }
      if (change === 'connection') store.hostConnectionGeneration = id => id === 'b' ? 1 : 0;
      if (change === 'lock') parts.securityLock.lockCount++;
      assert.equal(request.current(), false, request.method + ' ' + change);
      request.reject(new HostRequestNotStarted('offline'));
      await settle();
      assert.equal(requests.length, restoring ? 2 : 1);
      assert.equal(store.dustHiddenSessionIds.includes(work.id), false);
      assert.match(toast()?.message ?? '', /changed|refresh/i);
    }
  }
});

test('dispatch stops before repinning when the sender changed during the restore', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, undo, requests, toast } = await queuedDispatch();
  const restore = await undo();
  store.bots = [{ ...store.bots[0], createdAt: 456 }];
  restore.resolve({});
  await settle();
  assert.equal(requests.length, 2);
  assert.match(toast()?.message ?? '', /changed|refresh/i);
});

test('dispatch rechecks the queued pin with and without a live session after undo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const published of [true, false]) {
    const { store, work, undo, requests, toast } = await queuedDispatch();
    const restore = await undo();
    if (published) store.botSessions = [{ ...work, pinned: false, pinnedAt: undefined, pinScope: undefined }];
    restore.resolve({});
    await settle();
    const pin = requests[2];
    assert.equal(pin?.method, 'sessions.pin');
    assert.ok(pin.current());
    store.remoteAccessStatusByHost = {};
    assert.equal(pin.current(), false);
    pin.reject(new HostRequestNotStarted('offline'));
    await settle();
    assert.match(toast()?.message ?? '', /changed|refresh/i);
  }
});

test('dispatch undo uses the pin at child confirmation, even when the sheet opened with a different pin', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const pinScope of [undefined, 'sidebar']) {
    const { requests, undo } = await queuedDispatch(store => {
      store.noProjectByHost = { a: { sidebarPins: true } };
      store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
      store.botSessions = [{ ...store.botSessions[0], pinned: !!pinScope, pinnedAt: pinScope ? 78 : undefined, pinScope }];
    });
    const restore = await undo();
    restore.resolve({});
    await settle();
    if (!pinScope) {
      assert.deepEqual(requests.map(r => r.method), ['sessions.archive', 'sessions.unarchive']);
    } else {
      assert.equal(requests[2]?.method, 'sessions.pin');
      assert.deepEqual(requests[2].params, { sessionId: 'x', pinned: true, scope: pinScope });
      assert.ok(requests[2].current());
      requests[2].resolve({});
      await settle();
    }
  }
});

test('dispatch archive can be retried when the confirmed pin changes before the write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of [{ pinnedAt: 55 }, { pinScope: 'global' }, { pinned: false, pinnedAt: undefined, pinScope: undefined }]) {
    const { store, work, page, view, requests, choose, toast } = await queuedDispatch();
    Object.assign(work, change);
    assert.equal(requests[0].current(), false);
    requests[0].reject(new HostRequestNotStarted('offline'));
    await settle();
    assert.equal(store.dustHiddenSessionIds.includes(work.id), false);
    assert.equal(page.children, null);
    assert.match(toast().message, /pin.*changed/i);
    assert.ok(!toast().actionLabel);
    textOn(page);
    const rows = botChatsView(view.page.input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
    view.page.onSessionAction(rows, 'archive');
    textOn(page);
    choose(true);
    await settle();
    assert.equal(requests[1]?.method, 'sessions.archive');
    assert.ok(requests[1].current());
    store.botSessions = [];
    requests[1].resolve({});
    await settle();
    assert.equal(toast()?.actionLabel, 'Undo');
  }
});

test('single dispatch undo expires on either computer even after leaving the project', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const id of ['b', 'a']) {
    for (const method of ['hostConnectionGeneration', 'hostPairingKey']) {
      const { page, store, calls, toast, view } = singleDispatch();
      await settle();
      assert.deepEqual(calls.splice(0), [['archive', 'a/x', true]]);
      page.aboutToDisappear();
      assert.equal(toast().actionLabel, 'Undo');
      const original = store[method];
      store[method] = host => host === id ? 'changed' : original(host);
      t.mock.timers.tick(500);
      assert.ok(!toast()?.actionLabel, id + ' ' + method);
      view.undo();
      await settle();
      assert.deepEqual(calls, []);
    }
  }
});

test('single dispatch undo restores the same pin once and rechecks the Bot and work at tap time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of ['removed from list', 'bot', 'session', 'owner', 'lost link', 'pairing', 'lock']) {
    const { store, page, view, calls, parts } = singleDispatch();
    await settle();
    calls.length = 0;
    page.aboutToDisappear();
    if (change === 'removed from list') store.botSessions = [];
    if (change === 'bot') store.bots = [{ ...helper('b'), createdAt: 456 }];
    if (change === 'session') store.botSessions[0].createdAt++;
    if (change === 'lost link') store.botSessions = [];
    if (change === 'owner' || change === 'lost link') store.remoteAccessStatusByHost = {};
    if (change === 'pairing') store.hostPairingKey = id => id === 'b' ? 'other' : 'one/a';
    if (change === 'lock') parts.securityLock.lockCount++;
    view.undo();
    view.undo();
    await settle();
    assert.deepEqual(calls, change === 'removed from list' ? [['undo', 'a/x', 'project']] : [], change);
  }
});

test('single dispatch child choices keep their scope and expire with the dispatching computer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const all of [false, true]) {
    const { store, page, calls, choose, toast, view } = singleDispatch(true);
    assert.deepEqual(calls, []);
    choose(all);
    await settle();
    assert.deepEqual(calls.splice(0), [['archive', 'a/x', all]]);
    assert.equal(toast().actionLabel, 'Undo');
    page.aboutToDisappear();
    store.hostConnectionGeneration = id => id === 'b' ? 1 : 0;
    t.mock.timers.tick(500);
    assert.ok(!toast()?.actionLabel);
    view.undo();
    await settle();
    assert.deepEqual(calls, []);
  }
  const stale = singleDispatch(true);
  stale.store.hostConnectionGeneration = id => id === 'b' ? 1 : 0;
  stale.choose(true);
  await settle();
  assert.deepEqual(stale.calls, []);
});

test('child archive without a dispatch callback keeps the original archive and undo actions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const all of [false, true]) {
    const { choose, calls, view, store } = singleDispatch(true);
    const options = { ...view.sheet, onArchive: undefined };
    choose(all, { ...options, canSubmit: () => false });
    assert.deepEqual(calls, []);
    choose(all, options);
    await settle();
    assert.deepEqual(calls.splice(0), [['archive', 'a/x', all]]);
    store.hostConnectionGeneration = id => id === 'b' ? 1 : 0;
    view.undo();
    await settle();
    assert.deepEqual(calls, [['undo', 'a/x', 'project']]);
  }
});

test('a cross-computer batch checks both pairings again between restores', async () => {
  for (const changed of ['a', 'b']) {
    const { page, calls, render, store, view } = actionFixture();
    store.hosts = [host('a'), host('b')];
    store.hostProjectsByHost = { b: [project] };
    store.remoteAccessStatusByHost = { b: { devices: [{ id: 'device-a', twoWayHostId: 'a' }] } };
    store.botSessions = ['x', 'y'].map(name => summary('b', name, {
      origin: 'bot_work', bot: { role: 'work', botId: 'bot', homeHostId: 'device-a', visibility: 'project' },
    }));
    page.workHostId = 'b';
    page.workPath = '/code';
    const rows = botChatsView(render().input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
    const pairing = store.hostPairingKey;
    store.archiveSession = () => true;
    store.unarchiveSessionRestoringPin = id => {
      calls.push(id);
      store.hostPairingKey = hostId => hostId === changed ? 'other' : pairing(hostId);
    };
    render().onSessionAction(rows, 'archive');
    view.alert.secondaryButton.action();
    await settle();
    page.aboutToDisappear();
    view.undo();
    await settle();
    assert.deepEqual(calls, [rows[0].id]);
  }
});

test('an expired archive dismisses only its own toast and cannot restore a replacement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const kind of ['chat', 'work']) {
    for (const change of ['account', 'server', 'lock', 'pairing', 'connection', 'bot', 'replaced', 'new toast']) {
      const { scope, calls, store, render, view, page, parts, rows } = kind === 'chat' ? actionFixture() : workFixture();
      let undo;
      store.showToast = (message, label, action, icon) => {
        undo = action;
        parts.showAppToast(message, label, action, icon);
      };
      if (rows) {
        render().onSessionAction(rows, 'archive');
        view.alert.secondaryButton.action();
      } else render().onChatAction('a', 'bot', ['second'], 'archive');
      await settle();
      calls.length = 0;
      page.aboutToDisappear();
      const toast = () => parts.AppStorage.get(parts.APP_TOAST_KEY);
      assert.equal(typeof undo, 'function');
      assert.equal(toast().actionLabel, 'Undo');
      if (change === 'account') parts.accountSession.sessionGeneration++;
      if (change === 'server') scope.server = 'two';
      if (change === 'lock') parts.securityLock.lockCount++;
      if (change === 'pairing') store.hostPairingKey = () => 'next';
      if (change === 'connection') scope.generation++;
      if (change === 'bot') store.bots = [{ ...store.bots[0], createdAt: 999 }];
      if (change === 'replaced') {
        if (rows) store.botSessions.find(s => s.id === 'a/two').createdAt = 777;
        else store.bots[0].chats.find(c => c.id === 'second').sessionId = 'different';
      }
      if (change === 'new toast') {
        parts.showAppToast('New notice');
        scope.generation++;
      }
      t.mock.timers.tick(500);
      assert.equal(toast().message, change === 'new toast' ? 'New notice' : '', kind + ' ' + change);
      undo();
      await settle();
      assert.deepEqual(calls, [], kind + ' ' + change);
    }
  }
});

test('dispatched work cannot create a Home pin from a menu, swipe or selection', async () => {
  const { store, page, render, calls } = actionFixture();
  store.noProjectByHost = { a: { sidebarPins: true } };
  store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
  store.botSessions = ['older', 'recent'].map((name, i) => summary('a', name, {
    origin: 'bot_work', updatedAt: i + 1,
    bot: { botId: 'bot', role: 'work', visibility: i ? 'bot_private' : 'project' },
  }));
  store.pinSession = (...args) => { calls.push(args); return true; };
  const { input, onSessionAction } = render();
  const rows = botChatsView(input, 'sent', '', 100, 'en').groups.flatMap(g => g.rows);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(!botSwipeActions(input, row).includes('pin'));
    assert.ok(!page.workActions(row).includes('pin'));
    onSessionAction([row], 'pin');
  }
  assert.ok(!commonActions(input, rows).includes('pin'));
  onSessionAction(rows, 'pin');
  await settle();
  assert.deepEqual(calls, []);
});

test('a previous dispatch pin can only be removed and a stale unpin cannot change a new pin', async () => {
  const { store, render, calls, rows } = workFixture();
  store.pinSession = (...args) => { calls.push(args); return true; };
  assert.ok(commonActions(render().input, rows).includes('unpin'));
  render().onSessionAction([rows[0]], 'unpin');
  await settle();
  assert.deepEqual(calls.splice(0), [[rows[0].id, false]]);
  store.botSessions = store.botSessions.map(s => ({ ...s, pinnedAt: 3, pinScope: 'project' }));
  render().onSessionAction(rows, 'unpin');
  await settle();
  assert.deepEqual(calls, []);
});

test('sent menu excludes deletion and checks the Bot owner on batch archive', async () => {
  const { store, render, calls, rows, view, page } = workFixture();
  render().onSessionMenu(rows[0]);
  assert.equal(page.menuRow.id, rows[0].id);
  page.dismiss();
  render().onSessionAction(rows, 'confirmDelete');
  assert.equal(view.alert, undefined);
  render().onSessionAction(rows, 'archive');
  store.botSessions = store.botSessions.map(s => ({ ...s, bot: { botId: 'bot', homeHostId: 'b' } }));
  view.alert.secondaryButton.action();
  render().onSessionAction(rows, 'read');
  await settle();
  assert.deepEqual(calls, []);
});

test('dispatched work follows a late device mapping in both the project and the Bot list', async () => {
  const work = ['x', 'y'].map(name => summary('b', name, {
    origin: 'bot_work', bot: { role: 'work', botId: 'bot', homeHostId: 'device-a', visibility: 'project' },
  }));
  const { store, render, page, calls, record } = fixture('BotChats', {
    hosts: [host('a'), host('b')], bots: [helper('a'), helper('b')], hostProjectsByHost: { b: [project] },
    botSessions: work,
  });
  const sent = () => botChatsView(render().input, 'sent', '', 100, 'en');
  assert.equal(sent().total, 0);
  store.remoteAccessStatusByHost = { b: { devices: [{ id: 'device-a', twoWayHostId: 'a' }] } };
  assert.equal(sent().total, 2);
  const home = render().input.home;
  const block = homeView(home).sections.flatMap(s => s.blocks).find(b => b.kind === 'project');
  assert.deepEqual(block.lines.map(l => [l.batch, l.dispatchedBy?.hostId]), [[2, 'a']]);
  assert.equal(work[0].bot.homeHostId, 'device-a');
  page.workHostId = 'b';
  page.workPath = '/code';
  store.hosts = store.hosts.slice();
  store.markSessionUnread = record('mark');
  const rows = sent().groups.flatMap(g => g.rows);
  render().onSessionAction(rows, 'unread');
  await settle();
  assert.deepEqual(calls.splice(0).map(c => c[1]).sort(), ['b/x', 'b/y']);
  store.remoteAccessStatusByHost = { b: { devices: [{ id: 'device-a', twoWayHostId: 'b' }] } };
  render().onSessionAction(rows, 'unread');
  await settle();
  assert.deepEqual(calls, []);
});
