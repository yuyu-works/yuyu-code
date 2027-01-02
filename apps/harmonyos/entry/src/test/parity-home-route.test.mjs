import * as projectToolsText from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { searchWords } from '../main/ets/yuyu/parity/YuyuSearchText.ts';
import { homeListWords, sessionListWords } from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { parseBotSessionRef } from '../main/ets/state/BotProtocol.ts';
import { yuyuBotOrderStrings } from '../main/ets/yuyu/YuyuBotOrderText.ts';
import { botListWords } from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { blockActions, homeCan, homeTarget, homeView, lineActions } from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeModel from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import { homeWords } from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listModel from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as projectModel from '../main/ets/yuyu/parity/YuyuProjectModel.ts';
import { fixture, host, helper, summary, project } from './home-route-fixture.mjs';
import { workflowParts } from './workflow-parts.mjs';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';

test('Home distinguishes a partial snapshot, failure, disconnect, empty list and content per computer', () => {
  const { scope, store, render, calls } = fixture();
  const states = () => homeView(render().inputBox.current).sections.map(s => s.state);
  render();
  scope.ready = false;
  store.sessionListReads = {};
  assert.deepEqual(states(), ['reading']);
  store.failedListHosts = ['a'];
  assert.deepEqual(states(), ['failed']);
  render().onRetry('a');
  assert.deepEqual(calls.splice(0).map(c => c[0]), ['retry', 'projects', 'bots']);
  store.hosts = [{ ...host('a'), signal: 'offline' }];
  store.hostOfflineSince = { a: 1212 };
  assert.deepEqual(states(), ['offline']);
  assert.equal(render().inputBox.current.readings[0].offlineSince, 1212);
  render().onRetry('a');
  assert.deepEqual(calls, [['connect', 'a']]);
  scope.ready = true;
  store.hosts = [host('a'), host('b')];
  store.hostProjectsByHost = { a: [project], b: [project] };
  assert.deepEqual(states(), ['failed', 'empty']);
  store.sessions = [summary('b', 'test')];
  assert.deepEqual(states(), ['failed', 'ready']);
  store.selectedHostId = 'b';
  assert.deepEqual(states(), ['ready']);
  store.hosts = [];
  store.hostsUnread = true;
  assert.equal(homeView(render().inputBox.current).failedPairing, true);
  store.hostsUnread = false;
  assert.equal(homeView(render().inputBox.current).pair, true);
});

test('the cache holds for unrelated events, not list changes, swarm activity or a server change', () => {
  const { scope, store, render } = fixture();
  const start = render().inputBox.current;
  store.toast = 'Done';
  assert.equal(render().inputBox.current, start);
  store.sessions = [summary('a', 'work', { projectPath: '/added', pinnedAt: 3, pinned: true, pinScope: 'sidebar' })];
  assert.equal(render().inputBox.current.sessions[0].projectPath, '/code');
  assert.equal(store.sessions[0].projectPath, '/added');
  assert.equal(store.sessions[0].pinScope, 'sidebar');
  assert.equal(render().inputBox.current.sessions[0].pinScope, 'sidebar');
  assert.equal(homeView(render().inputBox.current).sections[0].kind, 'pinned');
  store.swarmSidebarMembersFor = () => [{ needsYou: true }];
  store.swarmRevision++;
  const current = render().inputBox.current;
  assert.equal(current.swarmBySession['a/work'][0].needsYou, true);
  scope.server = 'two';
  store.toast = '';
  assert.notEqual(render().inputBox.current, current);
});

test('a chat that waits only for whether to start a workflow asks that, on Home and in its project', () => {
  const { store, render } = fixture();
  const ask = more => ({ kind: 'suggestion', id: 'one', entryId: 'one', suggestion: { purpose: 'start' }, ...more });
  const asked = (...requests) => {
    store.sessions = [summary('a', 'plan', { phase: 'needs_you', pendingRequestCount: requests.length })];
    store.pendingAsksBySession = { 'a/plan': { requests } };
    return render().inputBox.current;
  };
  const parts = workflowParts({ ...homeModel, ...listModel, sessionListWords, homeWords });
  const { homeCardLine, workflowCard } = load('yuyu/parity/YuyuHomeCards.ets', parts);
  Object.assign(parts, { homeCardLine, workflowCard });
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', parts);
  const { YuyuSessionList } = load('yuyu/parity/YuyuProjectListPage.ets', parts);
  const onHome = input => {
    const [block] = homeView(input).sections[0].blocks;
    return homeCardLine(Object.assign(new YuyuHomePage.struct(), { input }).card(block, block.lines[0], 'a/plan', []));
  };
  const inProject = home => {
    const view = listModel.projectListView({ hostId: 'a', hostName: 'Computer a', path: '/code', name: 'Code', phase: 'ready', home }, '', 100);
    return homeCardLine(Object.assign(new YuyuSessionList.struct(), { view }).data(view.groups[0].rows[0]));
  };
  for (const read of [onHome, inProject]) {
    assert.equal(read(asked(ask())), 'Needs your decision · Start a workflow?');
    // It may wait for more than that, or for whether to keep the workflow it has drawn up.
    assert.doesNotMatch(read(asked(ask(), { kind: 'approval', entryId: 'two' })), /Start a workflow/);
    assert.doesNotMatch(read(asked(ask({ suggestion: { purpose: 'save' } }))), /Start a workflow/);
  }
});

test('a host that needs updating cannot write, fork and mute reflect actual capabilities and qualified ids', () => {
  const { store, render } = fixture();
  store.hosts = [{ ...host('a'), connectionReason: 'update_host' }];
  store.hostAgentsByHost = { a: [{ id: 'codex', forkSession: false }] };
  store.mutedSessionsByHost = { a: ['same'] };
  const read = render().inputBox.current.readings[0];
  assert.equal(homeCan(store.hosts[0], read, 'sessions.create'), false);
  assert.deepEqual(read.noForkAgents, ['codex']);
  assert.deepEqual(read.mutedSessions, ['a/same']);
});

test('only the selected, live ids open and a lock or a stale delete confirmation cannot perform an action', () => {
  const { store, scope, calls, render, view } = fixture();
  store.bots = [helper('a')];
  store.sessions = [summary('a', 'work')];
  const page = render();
  page.onOpenSession('b', 'a/work');
  page.onOpenSession('a', 'a/work');
  page.onOpenProjectList('a', null);
  page.onOpenProjectList('a', '/code');
  page.onOpenChat('a', 'bot', 'second');
  page.onOpenBotChats('a', 'bot', 'chats');
  const target = { hostId: 'a', path: '/code', sessionId: 'a/work' };
  page.onConfirmDelete(target, () => page.onDelete(target));
  assert.deepEqual(calls.splice(0), [['session', 'a/work'], ['project', 'a', null], ['project', 'a', '/code'],
    ['chat', 'a', 'bot', 'second'], ['chats', 'a', 'bot', 'chats']]);
  scope.generation++;
  view.alert.secondaryButton.action();
  scope.locked = true;
  page.onOpenSession('a', 'a/work');
  assert.deepEqual(calls, []);
});

test('wire visibility and the dispatch owner survive same-named Bots on two computers', () => {
  const { store, calls, render } = fixture();
  store.hosts = [host('a'), host('b')];
  store.bots = [helper('a'), helper('b')];
  const work = (name, visibility) => summary('a', name, { origin: 'bot_work',
    bot: parseBotSessionRef({ botId: 'bot', role: 'work', homeHostId: 'b', visibility }) });
  store.botSessions = [work('private', 'bot_private'), work('bad', 'invalid'), work('visible'), work('once', 'project')];
  const input = render().inputBox.current;
  assert.deepEqual(input.visibilityBySession, { 'a/private': 'bot_private', 'a/bad': 'bot_private',
    'a/visible': 'project', 'a/once': 'project' });
  render().onOpenBotWork('a', 'bot', '/code');
  render().onOpenBotWork('a', 'bot', '/code', 'gone');
  assert.deepEqual(calls.splice(0), [['chats', 'b', 'bot', 'sent', 'a', '/code']]);
  store.botSessions = store.botSessions.concat(summary('a', 'local', {
    origin: 'bot_work', bot: { botId: 'bot', homeHostId: 'a', visibility: 'project' },
  }));
  render().onOpenBotWork('a', 'bot', '/code');
  render().onOpenBotWork('a', 'bot', '/code', 'b');
  assert.deepEqual(calls, [['chats', 'a', 'bot', 'sent', 'a', '/code'], ['chats', 'b', 'bot', 'sent', 'a', '/code']]);
});

test('Home imports only matching classic folds once, after the paired computers are known', () => {
  const folds = {
    'host:a': false, 'host:b': true, 'project:a//code': false, 'project:b//code': true,
    'project:a/:none': true, 'project:gone//code': false, 'a/task/job': true, 'a/session': false,
    'bot:a/bot': false, 'project:a/': true,
  };
  const { parts, store, disk, render, scope } = fixture('Home', { hostsUnread: true, homeFolds: { ...folds } });
  const original = JSON.stringify(Object.entries(folds).map(([key, open]) => ({ key, open })));
  disk.set('homeFolds', original);
  parts.AppStorage.setOrCreate('homeBotsCollapsed', true);
  parts.AppStorage.setOrCreate('homePinnedCollapsed', true);
  assert.equal(render().onReadMode('host:a'), undefined);
  store.hosts = [host('a'), host('b')];
  store.hostsUnread = false;
  const page = render();
  const expected = {
    'host:a': 'closed', 'host:b': 'full', 'project:a//code': 'closed', 'project:b//code': 'full',
    'project:a/:none': 'full', bots: 'closed', pinned: 'closed',
  };
  for (const [key, mode] of Object.entries(expected)) assert.equal(page.onReadMode(key), mode, key);
  assert.deepEqual(parts.readModes(store.workflowOwner()), expected);
  assert.equal(disk.get('homeFolds'), original);
  assert.deepEqual(store.homeFolds, folds);
  page.onWriteMode('host:a', 'full');
  page.onWriteMode('pinned', 'full');
  page.onWriteMode('project:a//code', 'short');
  store.homeFolds['project:b//new'] = false;
  const reopened = new parts.HomeModes();
  reopened.sync(store);
  assert.deepEqual(['host:a', 'pinned', 'project:a//code', 'project:b//new'].map(k => reopened.read(k)),
    ['full', 'full', 'short', undefined]);
  parts.forgetHomeModes();
  scope.server = 'other';
  reopened.sync(store);
  for (const key of Object.keys(expected)) assert.equal(reopened.read(key), undefined, key);
});

test('waiting for the account cannot erase newer modes or claim classic folds', () => {
  const { parts, store, scope, disk, render } = fixture('Home', { demoOnly: true,
    homeFolds: { 'host:a': false, 'project:a//code': true } });
  const saved = JSON.stringify({ owner: 'recovered', modes: { 'project:a//code': 'short' } });
  disk.set('homeListModes', saved);
  store.demoOnly = false;
  for (const [status, error] of [['loading', ''], ['signingIn', ''], ['signedOut', 'storage']]) {
    parts.accountSession.state = { status, error };
    store.hosts = [host('a')];
    assert.equal(render().onReadMode('host:a'), undefined);
    assert.equal(disk.get('homeListModes'), saved);
  }
  scope.server = 'recovered';
  parts.accountSession.state = { status: 'signedIn' };
  store.hosts = [host('a')];
  assert.equal(render().onReadMode('host:a'), 'closed');
  assert.equal(render().onReadMode('project:a//code'), 'short');
});

test('expand all reaches projects inside a migrated closed computer', () => {
  const { page, render, calls } = fixture('Home', {
    homeFolds: { 'host:a': false, 'project:a//code': true }, sessions: [summary('a', 'work')],
  });
  render().onDisplayOptions();
  assert.deepEqual(calls, [['display', 'expand']]);
  page.toggleAll();
  assert.equal(render().onReadMode('host:a'), 'full');
  assert.equal(render().onReadMode('project:a//code'), 'full');
});

test('the demo does not consume the import and newer modes win over old folds', () => {
  const { parts, disk, render, store } = fixture('Home', { demoOnly: true,
    homeFolds: { 'project:a//code': false, 'host:a': false } });
  assert.equal(render().onReadMode('host:a'), undefined);
  disk.set('homeListModes', JSON.stringify({ owner: store.workflowOwner(), modes: {
    'project:a//code': 'closedShort', 'bot:a/helper': 'short',
  } }));
  store.demoOnly = false;
  const home = render();
  assert.equal(home.onReadMode('host:a'), 'closed');
  assert.equal(home.onReadMode('project:a//code'), 'closedShort');
  assert.equal(home.onReadMode('bot:a/helper'), 'short');
  parts.forgetHomeModes(store.workflowOwner(), 'a');
  const reopened = new parts.HomeModes();
  reopened.sync(store);
  assert.equal(reopened.read('host:a'), undefined);
});

test('folds survive remounts, prune a removed computer and never transfer to a new server', () => {
  const { parts, store, disk, scope, render } = fixture();
  store.hosts = [host('a'), host('b')];
  const keys = ['project:a//code', 'project:b//code', 'bot:a/bot', 'bot:b/bot'];
  keys.forEach((key, i) => render().onWriteMode(key, ['short', 'closed', 'closedShort', 'full'][i]));
  const reopened = new parts.HomeModes();
  reopened.sync(store);
  assert.deepEqual(keys.map(k => reopened.read(k)), ['short', 'closed', 'closedShort', 'full']);
  store.hosts = [host('b')];
  const version = render().modesVersion;
  assert.equal(render().onReadMode(keys[0]), undefined);
  assert.equal(render().onReadMode(keys[1]), 'closed');
  assert.doesNotMatch(disk.get('homeListModes'), /project:a/);
  scope.server = 'other';
  store.hosts = [host('b')];
  assert.ok(render().modesVersion > version);
  assert.equal(render().onReadMode(keys[1]), undefined);
  disk.set('homeListModes', JSON.stringify({ owner: 'other', modes: { [keys[1]]: 'bogus' } }));
  const bad = new parts.HomeModes();
  bad.sync(store);
  assert.equal(bad.read(keys[1]), undefined);
});

test('appearance writes both local limits, Home reads them on mount and bad choices fall back', () => {
  const { disk, parts, props } = fixture();
  let shown;
  const { YuyuHomeCountSettings } = load('yuyu/parity/YuyuHomeCountSettings.ets', {
    ...parts, YuyuHomeCountRows: args => { shown = args; },
  });
  disk.set('homeListMax', '3');
  disk.set('homeListShort', 7);
  const settings = open(YuyuHomeCountSettings, props);
  textOn(settings);
  assert.deepEqual([shown.max, shown.short], [5, 1]);
  shown.onMaxChange(10);
  shown.onShortChange(3);
  assert.deepEqual([disk.get('homeListMax'), disk.get('homeListShort')], [10, 3]);
  const { YuyuHomeRoute } = load('yuyu/parity/YuyuHomeRoute.ets', parts);
  const home = open(YuyuHomeRoute, props);
  assert.deepEqual([home.maxCount, home.shortCount], [10, 3]);
  for (const lang of ['en', 'zh-CN']) {
    for (const key of ['maximum', 'shortened']) {
      assert.ok(searchWords(lang).appearance.toLowerCase().includes(homeListWords(lang)[key].toLowerCase()));
    }
  }
});

test('the project menu resolves projects containing only Bot work, including extra folders and real pin scope', () => {
  const { store, parts, render } = fixture('Home', {
    bots: [helper('a')], hostProjectsByHost: { a: [{ ...project, pinnedAt: 1, pinScope: 'sidebar' }] },
    botSessions: [summary('a', 'visible', { projectPath: '/added', origin: 'bot_work', bot: { botId: 'bot' } }),
      summary('a', 'hidden', { origin: 'bot_work', bot: { botId: 'bot', visibility: 'bot_private' } })],
  });
  for (const layout of ['computer', 'flat']) {
    store.homeProjectLayout = layout;
    const blocks = homeView(render().inputBox.current).sections.flatMap(s => s.blocks);
    assert.equal(blocks.filter(b => b.project?.project?.path === '/code').length, 1, layout);
  }
  const row = parts.cardProject(store, render().inputBox.current, 'a', '/code', []);
  assert.equal(row.project.pinScope, 'sidebar');
  assert.deepEqual(row.nodes.map(n => n.id), ['a/visible']);
  store.hostProjectsByHost = {};
  assert.equal(parts.cardProject(store, render().inputBox.current, 'a', '/code', []), undefined);
});

test('host update and workflow steps keep their computer even before a step summary is available', () => {
  for (const route of ['Home', 'ProjectList']) {
    const { store, calls, page, render } = fixture(route);
    page.onSession = id => calls.push(['session', id]);
    store.tasks = [{ id: 't', hostId: 'a', projectPath: '/code', steps: [{ sessionId: 'child' }] }];
    const props = render();
    props.onOpenSession('a', 'a/child');
    props.onOpenSession('a', 'b/child');
    props.onOpenSession('a', 'a/other');
    assert.deepEqual(calls.splice(0), [['session', 'a/child']]);
    if (route === 'Home') {
      props.onOpenUpdates('a');
      assert.deepEqual(calls, [['updates', 'a']]);
    }
  }
});

test('collapse all keeps the short choice and restores only the visible computer', () => {
  const { calls, store, render, page } = fixture('Home', {
    hosts: [host('a'), host('b')], bots: [helper('a'), helper('b')], sessions: [summary('a', 'once')],
  });
  render().onWriteMode('bot:a/bot', 'short');
  render().onWriteMode('bot:b/bot', 'full');
  store.selectedHostId = 'a';
  render().onDisplayOptions();
  assert.deepEqual(calls, [['display', 'collapse']]);
  page.toggleAll();
  assert.equal(render().onReadMode('bot:a/bot'), 'closedShort');
  assert.equal(render().onReadMode('project:a//code'), 'closed');
  assert.equal(render().onReadMode('bot:b/bot'), 'full');
  page.toggleAll();
  assert.equal(render().onReadMode('bot:a/bot'), 'short');
  render().onScrollOffset(134);
  assert.equal(page.initialOffset, 0);
  page.scrollScope = '';
  store.sessions = [];
  assert.equal(render().initialOffset, 134);
  store.selectedHostId = 'b';
  assert.equal(render().initialOffset, 0);
});

test('Bot ordering respects computer scope and pin bands, and idle cleanup excludes scheduled work', () => {
  const second = { ...helper('a'), id: 'second', createdAt: 1, updatedAt: 1 };
  const { calls, page, render, store, record } = fixture('Home', {
    hosts: [host('a'), host('b')], bots: [helper('a'), second, helper('b')], homeBotOrder: 'a/bot\na/second\nb/bot',
  });
  store.moveHomeBotByIndex = record('move');
  render().onAction({ hostId: 'a', botId: 'second', path: null }, 'reorder');
  page.move(page.reorder, -1);
  assert.deepEqual(calls, [['move', 1, 0, ['a/bot', 'a/second']]]);
  store.botPinsByHost = { a: { second: { pinScope: 'sidebar', pinnedAt: 1 } } };
  const blocks = homeView(render().inputBox.current).sections[0].blocks;
  assert.equal(blocks[0].bot.id, 'second');
  assert.deepEqual(page.movable(second), ['a/second']);
  page.reorder = null;
  render().onAction({ hostId: 'a', path: null }, 'idleBots');
  assert.equal(page.idleOpen, true);
  assert.ok(page.idleBots().some(b => b.id === 'second'));
  store.routines = [{ hostId: 'a', botId: 'second', enabled: true }];
  assert.ok(!page.idleBots().some(b => b.hostId !== 'a' || b.id === 'second'));
});

test('an unfinished or failed auxiliary list never becomes an empty computer, and old methods stay hidden', () => {
  const { store, scope, render, record, calls } = fixture('Home', { hosts: [host('a'), host('b')] });
  const client = {};
  store.clients.set('a', client);
  const states = () => homeView(render().inputBox.current).sections.map(s => s.state);
  const first = store.trackHomeList('a', client, 'tasks');
  assert.deepEqual(states(), ['reading', 'empty']);
  const newer = store.trackHomeList('a', client, 'tasks');
  newer('failed');
  first('ready');
  assert.deepEqual(states(), ['failed', 'empty']);
  store.refreshTasks = record('tasks');
  render().onRetry('a');
  assert.ok(calls.some(c => c[0] === 'tasks' && c[1] === 'a'));
  const old = store.trackHomeList('a', client, 'tasks');
  scope.generation++;
  old('ready');
  assert.equal(states()[0], 'reading');
  for (const name of ['projects', 'tasks', 'bots', 'routines']) {
    store.trackHomeList('a', client, name)('unsupported');
  }
  const input = render().inputBox.current;
  assert.equal(states()[0], 'empty');
  for (const method of ['projects.archive', 'tasks.update', 'bots.list', 'routines.list']) {
    assert.equal(homeCan(input.hosts[0], input.readings[0], method), false);
    assert.equal(homeCan(input.hosts[1], input.readings[1], method), true);
  }
});

test('the original Home actions receive real project paths, work sessions and flat order', async () => {
  const { store, calls, parts, props, record } = fixture('Home', {
    bots: [helper('a')], botSessions: [summary('a', 'work', { origin: 'bot_work', bot: { botId: 'bot' } })],
  });
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', { ...parts, PersistentStorage: { persistProp() {} } });
  const tab = Object.assign(Object.create(HomeSessionsTab.struct.prototype), props, {
    strings: { language: 'en' }, onOpenProjectPanel: record('panel'), onOpenBot: record('about'),
    onOpenBotAction: record('botAction'), onSelectSession: record('session'),
  });
  store.seedFlatProjectOrder = record('flat');
  store.botPinsByHost = { a: { bot: { pinScope: 'sidebar', pinnedAt: 1 } } };
  assert.equal(tab.hasVisibleBots(), true);
  assert.match(tab.botPinSigForMenu(store.bots[0]), /a\/bot:Bot a:sidebar/);
  store.selectedHostId = 'b';
  assert.equal(tab.hasVisibleBots(), false);
  store.selectedHostId = null;
  const target = { hostId: 'a', path: '/code' };
  tab.cardAction(target, 'import');
  assert.equal(tab.importTarget.projectPath, '/code');
  tab.cardAction(target, 'editProject');
  assert.equal(tab.editTarget.project, project);
  tab.cardAction(target, 'files');
  tab.cardAction(target, 'archived');
  tab.cardAction({ ...target, botId: 'bot', sessionId: 'a/work' }, 'rename');
  assert.equal(tab.renameTarget.id, 'a/work');
  tab.cardAction({ ...target, botId: 'bot' }, 'openBot');
  tab.cardAction({ ...target, botId: 'bot' }, 'botTasks');
  tab.applyReorder({ kind: 'flat_move', nextFlatOrder: ['b//code', 'a//code'] });
  assert.deepEqual(calls, [['panel', 'a', '/code', 'files'], ['archived', 'a', '/code'], ['about', 'a', 'bot'],
    ['botAction', 'a', 'bot', 'tasks'], ['flat', ['b//code', 'a//code']]]);
});

test('removing a host or switching servers also clears saved modes while Home is unmounted', () => {
  const { store, parts, disk, render, page } = fixture('Home', { hosts: [host('a'), host('b')] });
  render().onWriteMode('bot:a/bot', 'full');
  render().onWriteMode('bot:b/bot', 'short');
  page.aboutToDisappear();
  parts.forgetHomeModes(store.workflowOwner(), 'a');
  assert.deepEqual(parts.readModes(store.workflowOwner()), { 'bot:b/bot': 'short' });
  parts.forgetHomeModes();
  assert.equal(disk.has('homeListModes'), false);
});

test('Home totals include each pin exactly once across the three scopes, even in flat layout', () => {
  const { store, render } = fixture('Home', {
    sessions: [summary('a', 'regular'), ...['project', 'global', 'sidebar'].map((pinScope, i) =>
      summary('a', pinScope, { pinned: true, pinnedAt: i + 1, pinScope }))],
  });
  for (const layout of ['computer', 'flat']) {
    store.homeProjectLayout = layout;
    const sections = homeView(render().inputBox.current).sections;
    const pins = sections.find(s => s.kind === 'pinned').blocks[0].lines;
    const code = sections.flatMap(s => s.blocks).find(b => b.project?.project?.path === '/code');
    assert.equal(code.total, 4);
    assert.deepEqual(code.lines.map(l => l.title), ['regular']);
    assert.deepEqual(pins.map(l => l.title).sort(), ['global', 'project', 'sidebar']);
    assert.equal(store.sessions.at(-1).pinScope, 'sidebar');
  }
});

function homeTab(extra, language = 'en') {
  const setup = fixture('Home', extra);
  const { parts, props, record, view } = setup;
  const deps = { ...projectToolsText, ...projectModel, ...parts, ...load('components/PinPlaceSheet.ets', parts), yuyuBotOrderStrings, botListWords, emptyInstanceSnapshot: () => ({}),
    EditProjectSheet: props => { view.editor = props; },
    ...load('theme/HomeNewSessionStrings.ets'), PersistentStorage: { persistProp() {} } };
  const { YuyuHomeRoute } = load('yuyu/parity/YuyuHomeRoute.ets', deps);
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', { ...deps, YuyuHomeRoute });
  const tab = Object.assign(new HomeSessionsTab.struct(), props, { strings: { language }, onOpenBots: record('allBots') });
  const route = mountedComponent(tab, YuyuHomeRoute);
  const render = () => { textOn(tab); return view.page; };
  function menu(owner) {
    const row = all(tab, 'Row').find(attrs => attrs.bindMenu?.[0] === true);
    assert.ok(row, 'a visible menu is bound');
    return controls(Object.assign(Object.create(owner), { build: row.bindMenu[1] }));
  }
  const display = () => {
    render().onDisplayOptions();
    return menu(tab);
  };
  return { ...setup, tab, route, render, display, menu };
}

test('Home display options switch the project style in both directions and save the choice', () => {
  const { display, store, disk, parts, render, calls } = homeTab({ sessions: [summary('a', 'notes')] });
  const block = () => homeView(render().inputBox.current).sections[0].blocks.find(b => b.kind === 'project');
  for (const [label, style] of [['Project list', 'drilldown'], ['Expanded tree', 'tree']]) {
    display().find(item => item.label === label).press();
    assert.equal(store.homeProjectStyle, style);
    assert.equal(disk.get(parts.HOME_DISPLAY_STORAGE_KEYS.projectStyle), style);
    assert.equal(block().drilldown, style === 'drilldown');
  }
  render().onOpenProjectList('a', '/code');
  assert.deepEqual(calls, [['project', 'a', '/code']]);
});

test('Home sends each assistant first and excludes it from moves even when a menu is stale', () => {
  const bots = [helper('a'), helper('b'), ...['a', 'b'].map(id => ({ ...helper(id), id: 'assistant' }))];
  const { render, store, page, calls, record } = fixture('Home', {
    hosts: [host('a'), host('b')], bots, homeBotOrder: 'b/bot\na/bot\na/assistant\nb/assistant',
    personalBotIdByHost: { a: 'assistant', b: 'assistant' }, personalAgentSupportedByHost: { a: true, b: true },
    botOrderByHost: { a: ['bot', 'assistant'], b: ['bot', 'assistant'] },
  });
  store.moveHomeBotByIndex = record('move');
  const ids = () => render().inputBox.current.bots.map(b => b.hostId + '/' + b.id);
  for (const layout of ['computer', 'flat']) {
    store.homeProjectLayout = layout;
    assert.deepEqual(ids(), ['a/assistant', 'b/assistant', 'b/bot', 'a/bot']);
    const blocks = homeView(render().inputBox.current).sections.flatMap(s => s.blocks);
    for (const b of bots.slice(2)) {
      const first = blocks.find(block => block.host.id === b.hostId);
      assert.equal(first.bot.id, b.id);
      assert.ok(!blockActions(first).includes('reorder'));
      render().onAction(homeTarget(first), 'reorder');
      assert.equal(page.reorder, null);
      page.move(b, 1);
      assert.equal(page.place(b), -1);
    }
  }
  assert.deepEqual(calls, []);
  store.botPinsByHost = { a: { bot: { pinnedAt: 1, pinScope: 'sidebar' } } };
  assert.deepEqual(ids(), ['a/assistant', 'b/assistant', 'a/bot', 'b/bot']);
  store.personalAgentSupportedByHost = { a: false, b: true };
  assert.deepEqual(ids(), ['b/assistant', 'a/bot', 'b/bot', 'a/assistant']);
  assert.equal(homeView(render().inputBox.current).sections.find(s => s.kind === 'bots').blocks[1].bot.id, 'bot');
  assert.deepEqual(store.bots, bots);
});

test('All Bots opens from a Bot menu and display options even when Bots are hidden', () => {
  for (const [language, allBots] of [['en', 'All Bots'], ['zh-CN', '全部 Bot']]) {
    const { store, calls, render, menu, route, display } = homeTab({ bots: [helper('a')] }, language);
    const block = homeView(render().inputBox.current).sections[0].blocks[0];
    assert.ok(blockActions(block).includes('bots'));
    render().onAction(homeTarget(block), 'bots');
    render().onAction(homeTarget(block), 'reorder');
    menu(route).find(item => item.label === allBots).press();
    route.reorderOpen = false;
    store.setHomeShowBots(false);
    assert.equal(render().inputBox.current.showBots, false);
    display().find(item => item.label === allBots).press();
    assert.equal(store.homeShowBots, false);
    assert.deepEqual(calls, [['allBots'], ['allBots'], ['allBots']]);
  }
});

function openAllBotsFromEmptyHome({ tab, render, menu, calls }) {
  const empty = render();
  assert.ok(homeView(empty.inputBox.current).empty);
  const bar = Object.assign(Object.create(tab), { build: empty.topBar });
  const hold = all(bar, 'Row').find(row => row.gesture)?.gesture[0].set.onAction[0];
  assert.equal(typeof hold, 'function');
  hold();
  menu(tab).find(item => item.label === 'All Bots').press();
  assert.deepEqual(calls, [['allBots']]);
}

test('flat Home keeps display options reachable when the last section was Bots', () => {
  const home = homeTab({
    homeProjectLayout: 'flat', bots: [helper('a')], hostProjectsByHost: {},
  });
  home.tab.shellTopBar = () => {};
  assert.deepEqual(homeView(home.render().inputBox.current).sections.map(section => section.kind), ['bots']);
  home.store.setHomeShowBots(false);
  openAllBotsFromEmptyHome(home);
});

test('flat Home still opens All Bots when the last Bot disappears with Bots enabled', () => {
  const home = homeTab({
    homeProjectLayout: 'flat', hosts: [host('a'), host('b')], bots: [helper('a')],
    hostProjectsByHost: { a: [], b: [] },
  });
  home.tab.shellTopBar = () => {};
  assert.deepEqual(homeView(home.render().inputBox.current).sections.map(section => section.kind), ['bots']);
  home.store.bots = [];
  assert.equal(home.render().inputBox.current.showBots, true);
  openAllBotsFromEmptyHome(home);
});

test('Home stops a running session without opening it and ignores a finished turn', async () => {
  const { store, render } = homeTab({
    hosts: [host('h1')], hostProjectsByHost: { h1: [project] },
    sessions: [summary('h1', 'work', { phase: 'running' })],
  });
  const requests = [];
  store.clients.get('h1').call = async request => { requests.push(request); return {}; };
  const block = homeView(render().inputBox.current).sections[0].blocks[0];
  const target = homeTarget(block, block.lines[0]);
  assert.ok(lineActions(block, block.lines[0]).includes('stop'));
  render().onAction(target, 'stop');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(r => r.method), ['sessions.cancel']);
  store.sessions = [summary('h1', 'work')];
  render().onAction(target, 'stop');
  assert.equal(requests.length, 1);
});

test('No project archives stay separate from the whole computer', () => {
  const { store, render, calls, parts } = homeTab({
    sessions: [summary('a', 'scratch', { scratch: true, projectPath: '' })],
    archivedSessions: [summary('a', 'old', { scratch: true, projectPath: '', archivedAt: 1 }),
      summary('a', 'regular', { archivedAt: 2 })],
  });
  const block = homeView(render().inputBox.current).sections[0].blocks.find(b => b.kind === 'project' && !b.project.project);
  const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', parts);
  const archived = target => {
    render().onAction(target, 'archived');
    const [, initialHostId, path] = calls.pop();
    const page = open(ArchivedSessionsPage, { store, initialHostId, initialProjectPath: path ?? null });
    return page.filtered().map(s => s.id).sort();
  };
  assert.deepEqual(archived(homeTarget(block)), ['a/old']);
  assert.deepEqual(archived({ hostId: 'a', path: null }), ['a/old', 'a/regular']);
});

test('flat project menus reflect current pins and never reverse an action that already took effect', () => {
  const pinned = { ...project, pinnedAt: 2, pinScope: 'sidebar' };
  const { store, render, calls, record } = homeTab({
    homeProjectLayout: 'flat', reduceMotion: true, noProjectByHost: { a: { sidebarPins: true } },
    hostProjectsByHost: { a: [pinned] }, sessions: [summary('a', 's')],
  });
  store.clients.set('a', store.clients.get('h1'));
  store.sidebarPinsGeneration.set(store.clients.get('a'), store.sidebarPinsConnection('a', store.clients.get('a')));
  store.pinProject = record('pin');
  const block = () => homeView(render().inputBox.current).sections.flatMap(s => s.blocks).find(b => b.kind === 'project');
  const target = homeTarget(block());
  assert.ok(blockActions(block()).includes('unpinProject'));
  render().onAction(target, 'pinProject');
  assert.deepEqual(calls, []);
  render().onAction(target, 'unpinProject');
  assert.deepEqual(calls.splice(0), [['pin', 'a', '/code', false, undefined]]);
  store.hostProjectsByHost = { a: [project] };
  assert.ok(blockActions(block()).includes('pinProject'));
  render().onAction(target, 'unpinProject');
  assert.deepEqual(calls, []);
  render().onAction(target, 'pinProject');
  assert.deepEqual(calls.splice(0), [['pin', 'a', '/code', true, 'sidebar']]);
  store.clients.delete('a');
  render().onAction(target, 'pinProject');
  assert.deepEqual(calls, []);
});

test('flat Home reuses the saved order after dragging a pinned project across computers', () => {
  const pinned = { ...project, pinnedAt: 1 };
  const { store, parts, tab, render } = homeTab({
    demoOnly: true, homeProjectLayout: 'flat', homeProjectStyle: 'drilldown', homeProjectSort: 'custom',
    hosts: [host('a'), host('b')], hostProjectsByHost: { a: [pinned], b: [pinned] },
    sessions: [summary('a', 'first'), summary('b', 'second')],
  });
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', parts);
  const blocks = () => homeView(render().inputBox.current).sections.flatMap(s => s.blocks).filter(b => b.kind === 'project');
  const order = () => blocks().map(b => b.host.id);
  assert.deepEqual(order(), ['a', 'b']);
  const rows = blocks().map(block => ({ block, heading: true }));
  const page = Object.assign(Object.create(YuyuHomePage.struct.prototype), {
    input: render().inputBox.current, onReorder: change => tab.applyReorder(change),
  });
  page.move({ rows: { totalCount: () => rows.length, getData: i => rows[i] } }, 0, 1);
  assert.deepEqual(store.homeFlatProjectOrder, ['b//code', 'a//code']);
  assert.deepEqual(order(), ['b', 'a']);
  store.hostProjectsByHost = { a: [{ ...pinned }], b: [{ ...pinned }] };
  assert.deepEqual(order(), ['b', 'a']);
});

test('Home pin menus only offer placements for eligible sessions', () => {
  const { render } = homeTab({
    sessions: [summary('a', 'ordinary')],
    bots: [helper('a')],
    botSessions: [summary('a', 'work', { origin: 'bot_work',
      bot: { botId: 'bot', role: 'work', visibility: 'project' } })],
  });
  const block = homeView(render().inputBox.current).sections.flatMap(s => s.blocks).find(b => b.kind === 'project');
  const actions = title => lineActions(block, block.lines.find(l => l.title === title));
  assert.equal(actions('work').includes('pin'), false);
  assert.equal(actions('ordinary').includes('pin'), true);
});

function homeProjectEditor() {
  const setup = homeTab({ sessions: [summary('a', 'notes')] });
  const { parts, tab, store, view } = setup;
  const requests = [];
  const client = store.clients.get('h1');
  store.clients.set('a', client);
  client.call = (request, _, current, mode) => {
    const pending = Promise.withResolvers();
    requests.push({ ...request, current, mode, ...pending });
    return pending.promise;
  };
  tab.cardAction({ hostId: 'a', path: project.path }, 'editProject');
  textOn(tab);
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', { ...parts, ...projectModel });
  const form = open(EditProjectSheet, view.editor);
  form.nameDraft = 'Changed';
  return { ...setup, client, requests, form };
}

test('Home project editor stops after a lock during the folder read, even after unlock', async () => {
  for (const lock of [true, false]) {
    const { form, requests, parts } = homeProjectEditor();
    form.foldersDraft.push('/new');
    const saving = form.save();
    assert.equal(requests[0].method, 'projects.list');
    if (lock) parts.securityLock.lockCount++;
    requests[0].resolve({ projects: [project] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, lock ? 1 : 2);
    if (!lock) {
      assert.equal(requests[1].method, 'projects.update');
      assert.deepEqual(requests[1].params, { path: '/code', name: 'Changed', folders: ['/code', '/added', '/new'] });
      assert.equal(requests[1].current(), true);
      requests[1].resolve({});
    }
    await saving;
  }
});

test('Home project editor keeps the original owner, pairing and live project through send', async () => {
  for (const change of ['pairing', 'owner', 'account', 'connection', 'removed', 'archived', 'send']) {
    const { form, requests, scope, store, parts } = homeProjectEditor();
    if (change === 'pairing') store.hostPairingKey = () => 'other';
    if (change === 'owner') scope.server = 'two';
    if (change === 'account') parts.accountSession.sessionGeneration++;
    if (change === 'connection') scope.generation++;
    if (change === 'removed') store.hostProjectsByHost.a = [];
    if (change === 'archived') store.hostProjectsByHost.a = [{ ...project, archivedAt: 1 }];
    const saving = form.save();
    assert.equal(requests.length, change === 'send' ? 1 : 0, change);
    if (change === 'send') {
      assert.equal(requests[0].method, 'projects.update');
      assert.equal(requests[0].mode, 'noReplay');
      assert.equal(requests[0].current(), true);
      parts.securityLock.lockCount++;
      assert.equal(requests[0].current(), false);
      requests[0].resolve({});
    }
    await saving;
  }
});



test('#2334: Home project editor saves after reconnect or unlock once list arrives, and blocks in place when gone', async () => {
  function openHomeEditor() {
    const setup = homeProjectEditor();
    const toasts = [];
    let dismissed = false;
    let saved = false;
    let removeRequested = false;
    setup.store.showToast = (message) => toasts.push(message);
    const { EditProjectSheet } = load('components/EditProjectSheet.ets', {
      ...setup.parts,
      ...projectModel,
      ...load('theme/HomeNewSessionStrings.ets', setup.parts),
    });
    const form = open(EditProjectSheet, {
      ...setup.view.editor,
      onSaved: () => { saved = true; },
      onRequestRemove: () => { removeRequested = true; },
      onDismiss: () => {
        dismissed = true;
        setup.view.editor.onDismiss();
      },
    });
    form.nameDraft = 'Unsaved draft';
    return {
      ...setup,
      form,
      toasts,
      get dismissed() { return dismissed; },
      get saved() { return saved; },
      get removeRequested() { return removeRequested; },
    };
  }

  // 1. Open, edit name, disconnect, reconnect (list pending: Save dimmed, no error), list arrives -> Save succeeds.
  {
    const f = openHomeEditor();
    f.store.hosts = [{ ...host('a'), signal: 'offline' }];
    textOn(f.tab);
    const offlineText = textOn(f.form);
    assert.notEqual(f.tab.editTarget, null);
    assert.equal(f.dismissed, false);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
    assert.equal(f.form.canSave(), false);
    assert.ok(offlineText.includes(f.parts.projectStrings('en').computerOffline));
    assert.ok(!offlineText.includes(projectModel.projectChangedText(false)));
    assert.deepEqual(f.toasts, []);

    // Reconnect with new connection generation and fresh client, before project list arrives.
    f.scope.generation++;
    f.store.clients.set('a', { ...f.client });
    f.store.homeListReads = { 'a/projects': 'ready' };
    f.store.hosts = [host('a')];
    textOn(f.tab);
    const waiting = textOn(f.form);
    assert.equal(f.form.canSave(), false);
    assert.ok(!waiting.includes(projectModel.projectChangedText(false)));
    await f.form.save();
    assert.equal(f.requests.length, 0);
    assert.equal(f.form.errorMessage, '');

    // Project list arrives for the new connection with the project still active -> Save lights up and succeeds.
    f.store.hostProjectsByHost = { a: [{ ...project }] };
    f.store.projectsLoadedHosts = { a: true };
    f.store.homeListReads = { 'a/projects': 'ready' };
    textOn(f.tab);
    textOn(f.form);
    assert.equal(f.form.canSave(), true);
    const saving = f.form.save();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].method, 'projects.update');
    assert.deepEqual(f.requests[0].params, { path: '/code', name: 'Unsaved draft' });
    f.requests[0].resolve({});
    await saving;
    assert.equal(f.saved, true);
    assert.equal(f.dismissed, true);
    assert.equal(f.form.errorMessage, '');
    assert.deepEqual(f.toasts, []);
  }

  // 2. Lock -> unlock (and background -> foreground): sheet & draft survive, Save succeeds after unlock.
  {
    const f = openHomeEditor();
    f.store.foreground = false;
    textOn(f.tab);
    assert.notEqual(f.tab.editTarget, null);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
    assert.ok(!textOn(f.form).includes(projectModel.projectChangedText(false)));
    f.store.foreground = true;
    f.scope.locked = true;
    f.parts.securityLock.lockCount++;
    textOn(f.tab);
    assert.notEqual(f.tab.editTarget, null);
    assert.equal(f.form.canSave(), false);
    assert.ok(!textOn(f.form).includes(projectModel.projectChangedText(false)));

    f.scope.locked = false;
    textOn(f.tab);
    textOn(f.form);
    assert.equal(f.form.canSave(), true);
    const saving = f.form.save();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].method, 'projects.update');
    assert.deepEqual(f.requests[0].params, { path: '/code', name: 'Unsaved draft' });
    f.requests[0].resolve({});
    await saving;
    assert.equal(f.saved, true);
    assert.equal(f.dismissed, true);
    assert.deepEqual(f.toasts, []);
  }

  // 3. Reconnect and list arrives without the project: sheet & text stay, Save/Rescan/Remove all blocked in place.
  {
    const f = openHomeEditor();
    f.store.hosts = [{ ...host('a'), signal: 'offline' }];
    textOn(f.form);
    f.scope.generation++;
    f.store.hosts = [host('a')];
    textOn(f.form);
    assert.equal(f.form.canSave(), false);
    assert.ok(!textOn(f.form).includes(projectModel.projectChangedText(false)));

    f.store.hostProjectsByHost = { a: [] };
    f.store.projectsLoadedHosts = { a: true };
    f.store.homeListReads = { 'a/projects': 'ready' };
    textOn(f.tab);
    const gone = textOn(f.form);
    assert.notEqual(f.tab.editTarget, null);
    assert.equal(f.dismissed, false);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
    assert.equal(f.form.canSave(), false);
    assert.ok(gone.includes(projectModel.projectChangedText(false)));
    assert.deepEqual(f.toasts, []);

    const saveBtn = controls(f.form).find((c) => c.label === 'Save');
    if (saveBtn) saveBtn.press();
    await f.form.save();
    await f.form.rescan();
    const removeBtn = controls(f.form).find((c) => c.label === f.parts.projectStrings('en').removeProjectEllipsis);
    if (removeBtn) removeBtn.press();
    assert.equal(f.requests.length, 0);
    assert.equal(f.removeRequested, false);
    assert.equal(f.dismissed, false);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
  }

  // 4. Pairing change shows in-sheet error without dismissing; mid-save disconnect keeps offline notice without dismissing.
  {
    const f = openHomeEditor();
    f.store.hostPairingKey = () => 'other';
    assert.equal(f.form.canSave(), false);
    await f.form.save();
    assert.equal(f.requests.length, 0);
    assert.equal(f.form.errorMessage, projectModel.projectChangedText(false));
    assert.equal(f.dismissed, false);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
    assert.deepEqual(f.toasts, []);
  }
  {
    const f = openHomeEditor();
    f.form.foldersDraft.push('/new');
    const saving = f.form.save();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].method, 'projects.list');
    f.store.hosts = [{ ...host('a'), signal: 'offline' }];
    f.requests[0].resolve({ projects: [project] });
    await saving;
    assert.equal(f.requests.length, 1);
    assert.equal(f.dismissed, false);
    assert.equal(f.form.nameDraft, 'Unsaved draft');
    const shown = textOn(f.form);
    assert.ok(shown.includes(f.parts.projectStrings('en').computerOffline));
    assert.ok(!shown.includes(projectModel.projectChangedText(false)));
  }
});


test('tapping a workflow step on an unpaired computer shows a notice on Home and ProjectList unless locked or inactive', () => {
  for (const route of ['Home', 'ProjectList']) {
    for (const language of ['en', 'zh-CN']) {
      const { store, scope, calls, page, render } = fixture(route);
      const toasts = [];
      store.showToast = (...args) => toasts.push(args);
      page.language = language;
      page.onSession = id => calls.push(['session', id]);
      store.tasks = [{ id: 't', hostId: 'a', projectPath: '/code', steps: [{ sessionId: 'b/remote' }] }];
      const props = render();

      // Unpaired target host alerts and does not open.
      props.onOpenSession('a', 'b/remote');
      assert.deepEqual(calls, [], route);
      assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText(language), '', undefined, 'alert']], route);

      // Locked screen suppresses both opening and toast.
      scope.locked = true;
      props.onOpenSession('a', 'b/remote');
      assert.deepEqual(calls, [], route);
      assert.deepEqual(toasts, [], route);
      scope.locked = false;

      // Not in front (selected away on Home, wrong host on ProjectList, or disappeared) suppresses toast.
      if (route === 'Home') {
        store.hosts = [host('a'), host('c')];
        store.selectedHostId = 'c';
        props.onOpenSession('a', 'b/remote');
        assert.deepEqual(toasts, [], 'Home selected away');
        store.selectedHostId = null;
        store.hosts = [host('a')];
      } else {
        props.onOpenSession('c', 'b/remote');
        assert.deepEqual(toasts, [], 'ProjectList wrong host');
      }

      page.aboutToDisappear();
      props.onOpenSession('a', 'b/remote');
      assert.deepEqual(toasts, [], route + ' disappeared');
      page.aboutToAppear();

      // Paired target host: existing step opens quietly, absent session stays silent.
      store.hosts = [host('a'), host('b')];
      const pairedProps = render();
      pairedProps.onOpenSession('a', 'b/missing');
      assert.deepEqual(calls, [], route + ' paired missing');
      assert.deepEqual(toasts, [], route + ' paired missing toast');
      pairedProps.onOpenSession('a', 'b/remote');
      assert.deepEqual(calls.splice(0), [['session', 'b/remote']], route + ' paired existing');
      assert.deepEqual(toasts, [], route + ' paired existing toast');
    }
  }
});

test('Home show-all stays session-only, pages older Bot chats until done, and handles failure or offline', async () => {
  const mkChats = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({
    id: 'c' + (from + i),
    sessionId: 'c' + (from + i),
    kind: from + i === 1 ? 'main' : 'user',
    title: 'Chat ' + (from + i),
    createdAt: 1000 - (from + i),
    updatedAt: 1000 - (from + i),
    archived: false,
  }));
  const pagedBot = (loaded, total) => ({
    ...helper('a'),
    createdAt: 100,
    chats: mkChats(1, loaded),
    chatPage: {
      open: { total, before: loaded < total ? { at: 1000 - loaded, id: 'c' + loaded } : null },
      archived: { total: 0, before: null },
      removed: [],
    },
  });

  // 1) Multi-page load succeeds: loadingBotKeys flips on during load, then off when done; show-all does not persist to disk.
  {
    const { store, disk, parts, render } = fixture('Home', { bots: [pagedBot(10, 25)] });
    const loads = [];
    const pending = [];
    store.loadBotChats = (hostId, botId, archived, createdAt, isActive) => {
      const p = Promise.withResolvers();
      loads.push({ hostId, botId, archived, createdAt, isActive });
      pending.push(p);
      return p.promise;
    };
    const props = render();
    props.onExpandMore('bot:a/bot', 'a', 'bot', true);
    assert.equal(render().onReadAll('bot:a/bot'), true);
    assert.deepEqual(render().loadingBotKeys, ['bot:a/bot']);
    assert.equal(loads.length, 1);
    assert.equal(loads[0].isActive(), true);
    assert.equal(disk.has('homeListModes'), false);
    // Page 1 returns "more", loop requests page 2
    store.bots = [pagedBot(20, 25)];
    pending[0].resolve('more');
    await new Promise(r => setImmediate(r));
    assert.equal(loads.length, 2);
    assert.deepEqual(render().loadingBotKeys, ['bot:a/bot']);
    // Page 2 returns "done"
    store.bots = [pagedBot(25, 25)];
    pending[1].resolve('done');
    await new Promise(r => setImmediate(r));
    assert.deepEqual(render().loadingBotKeys, []);
    // Reopening HomeModes resets show-all back to false
    const reopened = new parts.HomeModes();
    reopened.sync(store);
    assert.equal(reopened.isAll('bot:a/bot'), false);
  }

  // 2) Load failure keeps already-loaded chats, clears spinner, shows failure toast, and retry resumes.
  {
    const { store, render } = fixture('Home', { bots: [pagedBot(10, 25)] });
    const toasts = [];
    store.showToast = (...args) => toasts.push(args);
    let calls = 0;
    store.loadBotChats = async () => {
      calls++;
      if (calls === 1) {
        store.bots = [pagedBot(15, 25)];
        return 'failed';
      }
      store.bots = [pagedBot(25, 25)];
      return 'done';
    };
    render().onExpandMore('bot:a/bot', 'a', 'bot', true);
    await new Promise(r => setImmediate(r));
    assert.equal(render().onReadAll('bot:a/bot'), true);
    assert.deepEqual(render().loadingBotKeys, []);
    assert.equal(toasts.length, 1);
    // Retry tapping Show 10 more resumes loading
    render().onExpandMore('bot:a/bot', 'a', 'bot', false);
    await new Promise(r => setImmediate(r));
    assert.equal(calls, 2);
    assert.deepEqual(render().loadingBotKeys, []);
  }

  // 3) Offline Bot: expanding with no local hidden chats shows offline toast and does not call loadBotChats.
  {
    const { store, render } = fixture('Home', {
      hosts: [{ ...host('a'), connection: 'offline', signal: 'offline' }],
      bots: [pagedBot(3, 40)],
    });
    const toasts = [];
    let loadCalls = 0;
    store.showToast = (...args) => toasts.push(args);
    store.loadBotChats = async () => { loadCalls++; return 'done'; };
    render().onExpandMore('bot:a/bot', 'a', 'bot', false);
    assert.equal(loadCalls, 0);
    assert.equal(toasts.length, 1);
    assert.match(toasts[0][0], /offline|离线/i);
  }

  // 4) Collapsing, locking, or disappearing cancels in-flight paging immediately.
  {
    const { store, scope, page, render } = fixture('Home', { bots: [pagedBot(10, 25)] });
    let activeCheck;
    const p = Promise.withResolvers();
    store.loadBotChats = (_h, _b, _a, _c, isActive) => { activeCheck = isActive; return p.promise; };
    render().onExpandMore('bot:a/bot', 'a', 'bot', true);
    assert.equal(activeCheck(), true);
    render().onWriteMode('bot:a/bot', 'closed');
    assert.equal(activeCheck(), false);
    assert.deepEqual(render().loadingBotKeys, []);
    p.resolve('cancelled');
    await new Promise(r => setImmediate(r));
    // Lock cancels too
    const p2 = Promise.withResolvers();
    store.loadBotChats = (_h, _b, _a, _c, isActive) => { activeCheck = isActive; return p2.promise; };
    render().onWriteMode('bot:a/bot', 'full');
    render().onExpandMore('bot:a/bot', 'a', 'bot', true);
    assert.equal(activeCheck(), true);
    scope.locked = true;
    page.securityChanged();
    assert.equal(activeCheck(), false);
    assert.deepEqual(render().loadingBotKeys, []);
    p2.resolve('cancelled');
    await new Promise(r => setImmediate(r));
  }
});

test('session reorder updates optimistically, rolls back on failure, and offers Undo only when leaving non-custom sort', async () => {
  const { store, render } = fixture('Home', {
    hostProjectsByHost: { a: [{ ...project, sessionSort: 'activity' }] },
    sessions: [summary('a', 's1'), summary('a', 's2')],
  });
  const requests = [];
  const toasts = [];
  const client = store.clients.get('h1');
  store.clients.set('a', client);
  store.showToast = (message, actionLabel, onAction, icon) => toasts.push({ message, actionLabel, onAction, icon });

  // 1) Failure rolls back optimistic change and shows alert toast
  client.call = async (req) => {
    requests.push(req);
    throw new Error('network_failed');
  };
  render().onReorderSessions('a', '/code', ['s2', 's1'], 'activity', []);
  // Optimistic update applied immediately before RPC settles
  assert.equal(store.hostProjectsByHost.a[0].sessionSort, 'custom');
  assert.deepEqual(store.hostProjectsByHost.a[0].sessionOrder, ['s2', 's1']);
  await new Promise(r => setImmediate(r));
  // Rolled back after failure
  assert.equal(store.hostProjectsByHost.a[0].sessionSort, 'activity');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].icon, 'alert');

  // 2) Success from non-custom sort shows Undo toast; Undo restores previous sort & empty order
  toasts.length = 0;
  requests.length = 0;
  client.call = async (req) => {
    requests.push(req);
    return {
      projects: [{ ...project, sessionSort: req.params.sort, sessionOrder: req.params.order }],
    };
  };
  render().onReorderSessions('a', '/code', ['s2', 's1'], 'activity', []);
  await new Promise(r => setImmediate(r));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'projects.setSessionSort');
  assert.deepEqual(requests[0].params, { sort: 'custom', path: '/code', order: ['s2', 's1'] });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].message, 'Switched to manual order');
  assert.equal(toasts[0].actionLabel, 'Undo');
  // Click Undo
  toasts[0].onAction();
  await new Promise(r => setImmediate(r));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].params, { sort: 'activity', path: '/code', order: [] });

  // 3) Reorder when already custom does NOT show Undo toast
  toasts.length = 0;
  render().onReorderSessions('a', '/code', ['s1', 's2'], 'custom', ['s2', 's1']);
  await new Promise(r => setImmediate(r));
  assert.equal(toasts.length, 0);
});

test('Bot chat order persists locally per computer+Bot and clears on Bot delete, host removal, or server switch', () => {
  const { store, parts, disk, scope, render } = fixture('Home', {
    hosts: [host('a'), host('b')],
    bots: [helper('a'), helper('b')],
  });
  const order = { ids: ['main', 'second'], newest: 50 };
  render().onReorderBotChats('a', 'bot', order);
  render().onReorderBotChats('b', 'bot', order);
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);
  assert.ok(disk.has('homeBotChatOrders'));

  // Deleting Bot a/bot clears only a/bot
  parts.forgetBotChatOrder(store.workflowOwner(), 'a', 'bot');
  assert.deepEqual(parts.readBotChatOrders(store.workflowOwner()), { 'b/bot': order });

  // Removing host b clears b/bot
  parts.forgetHomeModes(store.workflowOwner(), 'b');
  assert.deepEqual(parts.readBotChatOrders(store.workflowOwner()), {});

  // Switching account/server clears stored orders
  render().onReorderBotChats('a', 'bot', order);
  scope.server = 'two';
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders, {});
});

test('projects only reorder in custom sort; recent and name sorts ignore project drag without toast or switch', () => {
  const alpha = { ...project, name: 'Alpha', path: '/alpha', movable: true, order: 0 };
  const beta = { ...project, name: 'Beta', path: '/beta', movable: true, order: 1 };
  const reorders = [];
  const toasts = [];
  const { store, page, render } = fixture('Home', {
    homeProjectSort: 'recent',
    hostProjectsByHost: { a: [alpha, beta] },
  });
  page.onReorder = change => reorders.push(change);
  store.showToast = (message) => toasts.push(message);
  render().onReorder({ kind: 'host_move', hostId: 'a', projectPath: '/beta', beforePath: '/alpha' });
  assert.equal(store.homeProjectSort, 'recent');
  assert.deepEqual(reorders, []);
  assert.deepEqual(toasts, []);
  store.homeProjectSort = 'name';
  render().onReorder({ kind: 'host_move', hostId: 'a', projectPath: '/beta', beforePath: '/alpha' });
  assert.equal(store.homeProjectSort, 'name');
  assert.deepEqual(reorders, []);
  // In custom sort, project drag forwards directly without switching or showing a toast
  store.homeProjectSort = 'custom';
  const change = { kind: 'host_move', hostId: 'a', projectPath: '/beta', beforePath: '/alpha' };
  render().onReorder(change);
  assert.deepEqual(reorders, [change]);
  assert.deepEqual(toasts, []);
});

test('HomeModes.sync never scans store.bots; vanished Bots are pruned on bots.list completion via revision', () => {
  const { store, parts, render } = fixture('Home', {
    hosts: [host('a'), host('b')],
    bots: [helper('a'), helper('b')],
  });
  const order = { ids: ['main', 'second'], newest: 50 };
  render().onReorderBotChats('a', 'bot', order);
  render().onReorderBotChats('b', 'bot', order);

  // Trap store.bots on a fresh HomeModes instance: sync() must NEVER touch store.bots
  const modes = new parts.HomeModes();
  const trappedStore = Object.create(store);
  Object.defineProperty(trappedStore, 'bots', {
    get() { throw new Error('HomeModes.sync must not read store.bots'); },
  });
  modes.sync(trappedStore);
  assert.deepEqual(modes.botChatOrders(), { 'a/bot': order, 'b/bot': order });

  // Pruning happens when bots.list finishes for host a (with bot gone)
  assert.equal(parts.pruneBotChatOrdersForHost(store.workflowOwner(), 'a', new Set(['other'])), true);
  assert.equal(parts.pruneBotChatOrdersForHost(store.workflowOwner(), 'a', new Set(['other'])), false);
  // Next sync picks up the pruned orders via revision without touching store.bots
  modes.sync(trappedStore);
  assert.deepEqual(modes.botChatOrders(), { 'b/bot': order });
});

test('Bot chat orders survive sign-in and cold-start unreadable login, separating only on real account switch', () => {
  const { store, parts, scope, render } = fixture('Home', {
    hosts: [host('a')],
    bots: [helper('a')],
  });
  let currentAccount = '';
  store.workflowOwner = () => JSON.stringify([scope.server, currentAccount]);
  const order = { ids: ['main', 'second'], newest: 88 };

  // 1. Save while signed out
  render().onReorderBotChats('a', 'bot', order);
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // 2. Sign in to alice: orders are adopted, NOT cleared
  currentAccount = 'alice';
  parts.accountSession.state = { status: 'signedIn' };
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // 3. Cold-start unreadable login (loading / storage error / transient empty account): orders held, NOT cleared
  currentAccount = '';
  parts.accountSession.state = { status: 'signedOut', error: 'storage' };
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // 4. Sign back into alice: still intact
  currentAccount = 'alice';
  parts.accountSession.state = { status: 'signedIn' };
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // 5. Switch from alice to bob: real account switch separates orders
  currentAccount = 'bob';
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders, {});
});


test('signing out keeps Bot chat orders even when account hosts vanish; only signing into a different account clears them', () => {
  const { store, parts, scope, render } = fixture('Home', {
    hosts: [host('a')],
    bots: [helper('a')],
  });
  let currentAccount = 'alice';
  parts.accountSession.state = { status: 'signedIn' };
  store.workflowOwner = () => JSON.stringify([scope.server, currentAccount]);
  const order = { ids: ['main', 'second'], newest: 123 };

  render().onReorderBotChats('a', 'bot', order);
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // Sign out: account clears and cloud-paired host vanishes from store.hosts
  currentAccount = '';
  parts.accountSession.state = { status: 'signedOut' };
  store.hosts = [];
  render();

  // Sign back in as alice with host a restored: orders are still intact!
  currentAccount = 'alice';
  parts.accountSession.state = { status: 'signedIn' };
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders['a/bot'], order);

  // Sign out again, then sign in as bob: NOW separated and cleared
  currentAccount = '';
  parts.accountSession.state = { status: 'signedOut' };
  store.hosts = [];
  render();
  currentAccount = 'bob';
  parts.accountSession.state = { status: 'signedIn' };
  store.hosts = [host('a')];
  assert.deepEqual(render().inputBox.current.botChatOrders, {});
});


test('tapping Show more while bots.list is still reading automatically loads older chats once bots.list finishes', async () => {
  const bot = helper('a');
  bot.chatPage = { open: { total: 12, before: { at: 50, id: 'second' } }, archived: { total: 0, before: null }, removed: [] };
  const { scope, store, page, render } = fixture('Home', { bots: [bot] });
  scope.ready = false; // bots.list still in flight
  const loaded = [];
  store.loadBotChats = async (hostId, botId) => {
    loaded.push([hostId, botId]);
    bot.chatPage.open.before = null;
    return 'done';
  };
  render().onExpandMore('bot:a/bot', 'a', 'bot', false);
  // Immediately shows loading state, does not issue loadBotChats before bots.list is ready
  assert.deepEqual(render().loadingBotKeys, ['bot:a/bot']);
  assert.deepEqual(loaded, []);
  // bots.list finishes reading (even with identical bot array) -> sync() resumes loadBotChats automatically!
  scope.ready = true;
  page.sync();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(loaded, [['a', 'bot']]);
  assert.deepEqual(render().loadingBotKeys, []);
});

test('APP_INACTIVE_PRIVACY_KEY (losing focus / incoming call / control center) sets dragBlocked on Home', () => {
  const { page, render } = fixture('Home', {});
  assert.equal(render().dragBlocked, false);
  page.inactive = true;
  assert.equal(render().dragBlocked, true);
  page.inactive = false;
  assert.equal(render().dragBlocked, false);
});


test('bots.list failure while still connected stops Show more spinner, shows failure toast, and lets user retry', async () => {
  const bot = helper('a');
  bot.chatPage = { open: { total: 12, before: { at: 50, id: 'second' } }, archived: { total: 0, before: null }, removed: [] };
  const { scope, store, page, render } = fixture('Home', { bots: [bot] });
  scope.ready = false;
  store.homeListReads = { 'a/bots': 'reading' };
  const toasts = [];
  const refreshed = [];
  const loaded = [];
  store.showToast = (msg) => toasts.push(msg);
  store.refreshBots = async (hostId) => {
    refreshed.push(hostId);
    store.homeListReads = { ...store.homeListReads, [hostId + '/bots']: 'reading' };
  };
  store.loadBotChats = async (hostId, botId) => {
    loaded.push([hostId, botId]);
    bot.chatPage.open.before = null;
    return 'done';
  };

  // Tap Show more while bots.list is reading -> spinner turns on
  render().onExpandMore('bot:a/bot', 'a', 'bot', false);
  assert.deepEqual(render().loadingBotKeys, ['bot:a/bot']);
  assert.equal(toasts.length, 0);

  // bots.list fails while host remains connected -> spinner stops and failure toast appears
  store.homeListReads = { 'a/bots': 'failed' };
  page.sync();
  assert.deepEqual(render().loadingBotKeys, [], 'spinner must stop on bots.list failure');
  assert.equal(toasts.length, 1, 'failure toast must be shown');
  assert.match(toasts[0], /Couldn’t read sessions|没读到/);
  assert.deepEqual(loaded, []);

  // User taps Show more again -> retries refreshBots, shows spinner, then finishes loadBotChats once ready
  render().onExpandMore('bot:a/bot', 'a', 'bot', false);
  assert.deepEqual(refreshed, ['a'], 'retrying Show more after bots.list failure must trigger refreshBots');
  assert.deepEqual(render().loadingBotKeys, ['bot:a/bot']);
  scope.ready = true;
  store.homeListReads = { 'a/bots': 'ready' };
  page.sync();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(loaded, [['a', 'bot']]);
  assert.deepEqual(render().loadingBotKeys, []);
});
