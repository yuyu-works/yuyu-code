import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { formatCount } from '../main/ets/state/CountWords.ts';
import * as botModel from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as projectList from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as listText from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { fixture, helper, host, project as codeProject, summary } from './home-route-fixture.mjs';
import { workflowParts } from './workflow-parts.mjs';

const now = new Date(2026, 11, 25, 12).getTime();
const day = 86400000;
const dec = new Date(2026, 11, 5, 12).getTime();
const nov = new Date(2026, 10, 5, 12).getTime();

function group(kind, key = kind, extra = {}) {
  return {
    key,
    kind,
    foldable: kind === 'this_week' || kind === 'month' || kind === 'project',
    count: 1,
    rows: [],
    ...extra,
  };
}

test('defaultExpandedGroup matches the shared table across every combination', () => {
  const thisWeek = group('this_week');
  const decGroup = group('month', 'month:2026-11', { monthYear: 2026, monthIndex: 11 });
  const novGroup = group('month', 'month:2026-10', { monthYear: 2026, monthIndex: 10 });
  const today = group('today');
  const yesterday = group('yesterday');
  const pinned = group('pinned');
  const allGroup = group('all');
  const running = group('running');
  const waiting = group('waiting');
  const main = group('main');
  const projOne = group('project', 'project:one', { project: 'One' });
  const projTwo = group('project', 'project:two', { project: 'Two' });

  assert.equal(projectList.defaultExpandedGroup([thisWeek]), 'this_week');
  assert.equal(projectList.defaultExpandedGroup([thisWeek, decGroup]), 'this_week');
  assert.equal(projectList.defaultExpandedGroup([decGroup, novGroup]), 'month:2026-11');
  assert.equal(projectList.defaultExpandedGroup([today, thisWeek]), undefined);
  assert.equal(projectList.defaultExpandedGroup([yesterday, decGroup]), undefined);
  assert.equal(projectList.defaultExpandedGroup([pinned, thisWeek]), undefined);
  assert.equal(projectList.defaultExpandedGroup([allGroup, thisWeek]), undefined);
  assert.equal(projectList.defaultExpandedGroup([running, thisWeek]), undefined);
  assert.equal(projectList.defaultExpandedGroup([waiting, decGroup]), undefined);
  assert.equal(projectList.defaultExpandedGroup([running, projOne]), undefined);
  assert.equal(projectList.defaultExpandedGroup([main, thisWeek]), undefined);
  assert.equal(projectList.defaultExpandedGroup([projOne]), 'project:one');
  assert.equal(projectList.defaultExpandedGroup([projOne, projTwo]), undefined);
  assert.equal(projectList.defaultExpandedGroup([]), undefined);
});

let rowReloadCount = 0;
const observedSources = new WeakSet();
function observeGroupRows(source) {
  if (!source || observedSources.has(source)) return;
  observedSources.add(source);
  source.registerDataChangeListener({
    onDataReloaded() {
      rowReloadCount += 1;
    },
    onDataAdd() {},
  });
}

const uiScope = {
  ...workflowParts(),
  ...kit,
  ...projectList,
  ...botModel,
  ...home,
  ...homeText,
  ...listText,
  popMenuOptions: () => ({}),
  formatCount,
  ListScroller: class {
    closeAllSwipeActions() {}
    scrollToIndex() {}
  },
  LazyForEach(source, draw) {
    observeGroupRows(source);
    for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
  },
};
const { LIGHT_PALETTE } = load('theme/Palette.ets', uiScope);
uiScope.PopEntry = load('components/PopMenu.ets', uiScope).PopEntry;
for (const file of [
  'theme/RequestStrings',
  'components/RequestCopy',
  'components/WorkflowRecord',
  'yuyu/parity/YuyuWaitCount',
  'yuyu/parity/YuyuHomeCards',
  'yuyu/parity/YuyuProjectListPage',
  'yuyu/parity/YuyuBotChatsPage',
]) {
  Object.assign(uiScope, load(file + '.ets', uiScope));
}

const session = (id, extra = {}) => ({
  id: 'a/' + id,
  hostId: 'a',
  hostName: 'One',
  title: id,
  projectPath: '/work',
  projectName: 'Site',
  agentId: 'codex',
  phase: 'idle',
  pendingRequestCount: 0,
  unread: false,
  updatedAt: now - 3 * day,
  ...extra,
});
const bot = { id: 'bot', hostId: 'a', name: 'Helper', agentId: 'codex', avatar: {}, updatedAt: now };
const work = (id, extra = {}) => session(id, { origin: 'bot_work', bot: { role: 'work', botId: 'bot' }, ...extra });

function snapshot(sessions = [], botSessions = [], extra = {}) {
  return {
    hosts: ['a', 'b'].map(id => ({ id, name: id, connection: 'direct' })),
    readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
    projectsByHost: {
      a: [{ path: '/work', name: 'Site' }, { path: '/other', name: 'Other' }],
      b: [{ path: '/work', name: 'Site' }],
    },
    sessions,
    bots: [bot],
    botSessions,
    ...extra,
  };
}

function projectInput(extra = {}) {
  return {
    hostId: 'a',
    hostName: 'One',
    path: '/work',
    name: 'Site',
    phase: 'ready',
    home: snapshot(),
    ...extra,
  };
}

const press = (page, label) => {
  const match = controls(page).find(c => c.label.startsWith(label)) ??
    controls(page).find(c => c.label.includes(label));
  assert.ok(match, label + ' not found in ' + textOn(page));
  match.press();
};

test('project list settles once on first content, preserves user toggles and actionVersion bumps, and skips settling while searching', () => {
  const page = open(uiScope.YuyuProjectListPage, {
    input: projectInput({ phase: 'reading' }),
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
  });
  // Reading / offline empty / empty must not settle.
  assert.doesNotMatch(textOn(page), /EarlierJob/);
  page.input = projectInput({ phase: 'offline' });
  textOn(page);
  page.input = projectInput({ phase: 'ready', home: snapshot([]) });
  textOn(page);

  // First real content has Earlier this week + December -> Earlier this week opens automatically.
  const olderOnly = snapshot([
    session('EarlierJob', { updatedAt: now - 3 * day }),
    session('DecJob', { updatedAt: dec }),
  ]);
  page.input = projectInput({ home: olderOnly });
  assert.match(textOn(page), /EarlierJob/);
  assert.doesNotMatch(textOn(page), /DecJob/);

  // Later arrival of Running and Today must NOT fold Earlier this week back up.
  page.input = projectInput({
    home: snapshot([
      session('LiveRun', { phase: 'running', updatedAt: now }),
      session('TodayJob', { updatedAt: now }),
      session('EarlierJob', { updatedAt: now - 3 * day }),
      session('DecJob', { updatedAt: dec }),
    ]),
  });
  assert.match(textOn(page), /LiveRun.*TodayJob.*EarlierJob/);

  // Reconnect bumping actionVersion alone (without changing input) reloads LazyForEach rows without resetting fold state.
  press(page, 'Earlier this week');
  assert.doesNotMatch(textOn(page), /EarlierJob/);
  assert.match(textOn(page), /TodayJob/);
  const reloadsBefore = rowReloadCount;
  page.actionVersion = 1;
  assert.match(textOn(page), /TodayJob/);
  assert.doesNotMatch(textOn(page), /EarlierJob/);
  assert.ok(rowReloadCount > reloadsBefore, 'expected onDataReloaded when only actionVersion changes');

  // Switching project resets and re-settles for the new project.
  page.input = projectInput({
    path: '/other',
    name: 'Other',
    home: snapshot([
      session('OtherNov', { projectPath: '/other', updatedAt: nov }),
      session('OtherDec', { projectPath: '/other', updatedAt: dec }),
    ]),
  });
  assert.match(textOn(page), /OtherDec/);
  assert.doesNotMatch(textOn(page), /OtherNov/);

  // Searching before first content arrives does not settle until search clears.
  const fresh = open(uiScope.YuyuProjectListPage, {
    input: projectInput({ phase: 'reading' }),
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
  });
  all(fresh, 'TextInput')[0].onChange[0]('Dec');
  fresh.input = projectInput({ home: olderOnly });
  assert.match(textOn(fresh), /DecJob/);
  all(fresh, 'TextInput')[0].onChange[0]('');
  assert.match(textOn(fresh), /EarlierJob/);
  assert.doesNotMatch(textOn(fresh), /DecJob/);
});

test('Bot chats, project-scoped dispatched list, and tab switches default-expand by the shared table', () => {
  const chatsBot = {
    ...bot,
    defaultChatId: 'MainChat',
    chats: [
      { id: 'MainChat', kind: 'main', title: 'MainChat', sessionId: 'MainChat', createdAt: now, updatedAt: now - 3 * day, archived: false },
      { id: 'OlderChat', kind: 'user', title: 'OlderChat', sessionId: 'OlderChat', createdAt: now, updatedAt: now - 3 * day, archived: false },
      { id: 'DecArchive', kind: 'user', title: 'DecArchive', sessionId: 'DecArchive', createdAt: dec, updatedAt: dec, archived: true },
      { id: 'NovArchive', kind: 'user', title: 'NovArchive', sessionId: 'NovArchive', createdAt: nov, updatedAt: nov, archived: true },
    ],
  };

  // 1) Scoped "Dispatched by Bot" page with only Earlier this week -> expands automatically.
  const scoped = open(uiScope.YuyuBotChatsPage, {
    input: {
      hostId: 'a',
      hostName: 'One',
      botId: 'bot',
      workHostId: 'a',
      workPath: '/work',
      workProject: 'Site',
      phase: 'ready',
      home: snapshot([], [work('OldWork', { updatedAt: now - 3 * day })], { shownBotIds: ['a/bot'] }),
    },
    initialTab: 'sent',
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
  });
  assert.match(textOn(scoped), /OldWork/);

  // 2) Unscoped Bot page: Chats has Main + Earlier (stays folded), Sent has 1 project (auto-opens), Archived has Dec + Nov (opens Dec).
  const oneProject = {
    hostId: 'a',
    hostName: 'One',
    botId: 'bot',
    phase: 'ready',
    home: snapshot([], [work('OnlyProjWork', { updatedAt: now - 3 * day })], { bots: [chatsBot] }),
  };
  const page = open(uiScope.YuyuBotChatsPage, {
    input: oneProject,
    initialTab: 'chats',
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
  });
  assert.match(textOn(page), /MainChat/);
  assert.doesNotMatch(textOn(page), /OlderChat/);

  press(page, 'Dispatched 1');
  assert.match(textOn(page), /OnlyProjWork/);

  press(page, 'Archived 2');
  assert.match(textOn(page), /DecArchive/);
  assert.doesNotMatch(textOn(page), /NovArchive/);

  // 3) Unscoped Sent tab with 2 projects stays folded.
  const twoProjects = open(uiScope.YuyuBotChatsPage, {
    input: {
      hostId: 'a',
      hostName: 'One',
      botId: 'bot',
      phase: 'ready',
      home: snapshot([], [
        work('ProjAWork', { projectPath: '/work', updatedAt: now - 3 * day }),
        work('ProjBWork', { projectPath: '/other', projectName: 'Other', updatedAt: now - 3 * day }),
      ], { bots: [chatsBot] }),
    },
    initialTab: 'sent',
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
    textSizeIndex: 2,
  });
  assert.doesNotMatch(textOn(twoProjects), /ProjAWork|ProjBWork/);
});

test('YuyuSessionList handles sequential ArkUI prop updates without settling on stale view', () => {
  const chatsView = {
    state: 'ready',
    total: 2,
    groups: [
      { ...group('main'), rows: [{ key: 'm', id: 'm', kind: 'chat', hostId: 'a', title: 'Main', updatedAt: now, agentId: 'codex', waiting: 0, running: 0, fresh: false, failed: false }] },
      { ...group('this_week'), rows: [{ key: 'w', id: 'w', kind: 'chat', hostId: 'a', title: 'OldChat', updatedAt: now - 3 * day, agentId: 'codex', waiting: 0, running: 0, fresh: false, failed: false }] },
    ],
  };
  const sentView = {
    state: 'ready',
    total: 1,
    groups: [
      { ...group('project', 'project:one', { project: 'Site' }), rows: [{ key: 'p', id: 'p', kind: 'session', hostId: 'a', title: 'OnlyWork', updatedAt: now - 3 * day, agentId: 'codex', waiting: 0, running: 0, fresh: false, failed: false }] },
    ],
  };
  const list = open(uiScope.YuyuSessionList, {
    identity: 'bot:chats',
    view: chatsView,
    query: '',
    nowMs: now,
    language: 'en',
    palette: LIGHT_PALETTE,
  });
  assert.doesNotMatch(textOn(list), /OldChat/);

  // Simulate real ArkUI @Prop order: identity updates first (firing reset while view is still chatsView), then view updates.
  list.identity = 'bot:sent';
  list.reset();
  list.view = sentView;
  list.update();
  assert.match(textOn(list), /OnlyWork/);
});

test('HarmonyOS Bot archive counts only that Bot in that project, passes filter into ArchivedSessionsPage, and clears chip back to full project', () => {
  const otherBot = { ...helper('a'), id: 'other', name: 'Other Bot' };
  const remoteBot = helper('b');
  const botA = helper('a');
  const archived = [
    summary('b', 'mine-1', {
      projectPath: '/code',
      archivedAt: now - day,
      origin: 'bot_work',
      bot: { botId: 'bot', botName: 'Bot a', homeHostId: 'device-a', role: 'work' },
    }),
    summary('b', 'mine-added-folder', {
      projectPath: '/added',
      archivedAt: now - 2 * day,
      origin: 'bot_work',
      bot: { botId: 'bot', botName: 'Bot a', homeHostId: 'a', role: 'work' },
    }),
    summary('b', 'mine-hidden', {
      projectPath: '/code',
      archivedAt: now - day,
      origin: 'bot_work',
      bot: { botId: 'bot', botName: 'Bot a', homeHostId: 'a', role: 'work' },
    }),
    summary('b', 'other-bot-same-host', {
      projectPath: '/code',
      archivedAt: now - day,
      origin: 'bot_work',
      bot: { botId: 'other', botName: 'Other Bot', homeHostId: 'a', role: 'work' },
    }),
    summary('b', 'same-botid-other-host', {
      projectPath: '/code',
      archivedAt: now - day,
      origin: 'bot_work',
      bot: { botId: 'bot', botName: 'Bot b', homeHostId: 'b', role: 'work' },
    }),
    summary('b', 'user-session', {
      projectPath: '/code',
      archivedAt: now - day,
      origin: 'user',
    }),
    summary('b', 'other-project', {
      projectPath: '/elsewhere',
      projectName: 'Elsewhere',
      archivedAt: now - day,
      origin: 'bot_work',
      bot: { botId: 'bot', botName: 'Bot a', homeHostId: 'a', role: 'work' },
    }),
  ];

  const { page, store, calls, render } = fixture('BotChats', {
    bots: [botA, otherBot, remoteBot],
    hosts: [host('a'), host('b')],
    hostProjectsByHost: { a: [codeProject], b: [codeProject, { name: 'Elsewhere', path: '/elsewhere' }] },
    archivedSessions: archived,
    dustHiddenSessionIds: ['b/mine-hidden'],
    remoteAccessStatusByHost: { b: { devices: [{ id: 'device-a', twoWayHostId: 'a' }] } },
  });
  page.hostId = 'a';
  page.botId = 'bot';
  page.workHostId = 'b';
  page.workPath = '/code';

  // Route count matches ONLY Bot a's non-hidden archived work in /code (+ its /added subfolder).
  assert.equal(render().input.workArchivedCount, 2);

  render().onOpenWorkArchive('b', 'bot', '/code');
  assert.deepEqual(calls, [['archived', 'b', '/code', { hostId: 'a', botId: 'bot' }]]);

  // Mount ArchivedSessionsPage with that exact host, project, and Bot filter.
  const archiveScope = {
    ...workflowParts(),
    ...kit,
    IOS_PARITY_UI: true,
    scaledFont: n => n,
    agentMarkMedia: () => null,
    rowDustCoordinator: { dissolve: async () => {} },
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    ...load('theme/ProjectStrings.ets', kit),
    ...load('components/GlassParts.ets', { ...kit, scaledFont: n => n, ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }) }),
  };
  archiveScope.BackStep = load('components/BackStep.ets', archiveScope).BackStep;
  archiveScope.Scrim = load('components/Scrim.ets', archiveScope).Scrim;
  Object.assign(archiveScope, load('yuyu/parity/YuyuArchiveBar.ets', archiveScope));
  const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', archiveScope);

  const archivePage = open(ArchivedSessionsPage, {
    store,
    initialHostId: 'b',
    initialProjectPath: '/code',
    initialBot: { hostId: 'a', botId: 'bot' },
    palette: LIGHT_PALETTE,
    strings: { language: 'en', back: 'Back' },
  });

  // Visible rows equal workArchivedCount (2): mine-1 and mine-added-folder only.
  const botText = textOn(archivePage);
  assert.match(botText, /mine-1/);
  assert.match(botText, /mine-added-folder/);
  assert.doesNotMatch(botText, /mine-hidden|other-bot-same-host|same-botid-other-host|user-session|other-project/);

  // Project dropdown facets count only this Bot's archived sessions while the Bot filter is active.
  assert.deepEqual(
    archivePage.projectFacets().map(f => [f.name, f.count]),
    [['Code', 2], ['Elsewhere', 1]],
  );
  assert.equal(archivePage.projectFacetSessions().length, 3);

  // Tapping the Bot chip clears only the Bot filter, expanding back to all 5 sessions in /code (excluding /elsewhere).
  const botChip = controls(archivePage).find(c => c.label.includes('Bot a') && c.label.includes('close'));
  assert.ok(botChip, 'Bot a chip should be rendered in filter bar');
  botChip.press();
  assert.equal(archivePage.botFilter, null);
  assert.deepEqual(
    archivePage.projectFacets().map(f => [f.name, f.count]),
    [['Code', 5], ['Elsewhere', 1]],
  );
  const projectText = textOn(archivePage);
  assert.match(projectText, /mine-1/);
  assert.match(projectText, /mine-added-folder/);
  assert.match(projectText, /other-bot-same-host/);
  assert.match(projectText, /same-botid-other-host/);
  assert.match(projectText, /user-session/);
  assert.doesNotMatch(projectText, /other-project|mine-hidden/);

  // Other entry points without initialBot show the whole project and no Bot chip.
  const regularArchive = open(ArchivedSessionsPage, {
    store,
    initialHostId: 'b',
    initialProjectPath: '/code',
    palette: LIGHT_PALETTE,
    strings: { language: 'en', back: 'Back' },
  });
  const regularText = textOn(regularArchive);
  assert.match(regularText, /user-session/);
  assert.match(regularText, /other-bot-same-host/);
  assert.equal(regularArchive.botFilter, null);
  assert.equal(controls(regularArchive).some(c => c.label.includes('Bot a') && c.label.includes('close')), false);
});
