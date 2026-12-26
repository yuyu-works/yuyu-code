import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as project from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeListText.ts';

const scope = {
  ...kit, ...words, scaledFont: (size, index) => index === 6 ? size * 1.32 : size,
  agentMarkMedia: () => null, popMenuOptions: () => ({}),
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuHomeCountRows } = load('yuyu/parity/YuyuHomeCountRows.ets', scope);

test('Appearance has independent choices and reads back changes to both counts', () => {
  const seen = [];
  const rows = open(YuyuHomeCountRows, {
    palette: LIGHT_PALETTE, onMaxChange: n => seen.push(['max', n]), onShortChange: n => seen.push(['short', n]),
  });
  assert.match(textOn(rows), /Sessions on Home Show at most 5.*Show when shortened 1/);
  assert.equal(all(rows, 'Row').filter(row => row.bindMenu).length, 2);
  const max = rows.options(false);
  const short = rows.options(true);
  assert.deepEqual(max.map(item => item.name), ['1', '2', '3', '5', '8', '10']);
  assert.deepEqual(short.map(item => item.name), ['1', '2', '3']);
  assert.deepEqual([...max, ...short].filter(item => item.on).map(item => item.name), ['5', '1']);
  max[4].action();
  short[1].action();
  assert.deepEqual(seen, [['max', 8], ['short', 2]]);
  Object.assign(rows, { max: 8, short: 2, language: 'zh-CN', textSizeIndex: 6, isDark: true, palette: DARK_PALETTE });
  assert.match(textOn(rows), /首页的会话 展开时最多显示 8 个.*收短后显示 2 个/);
  assert.equal(rows.options(true)[1].on, true);
});

const now = new Date(2026, 11, 25, 12).getTime();
const day = 86400000;
const session = (id, extra = {}) => ({
  id: 'a/' + id, hostId: 'a', hostName: 'One', title: id, projectPath: '/work', projectName: 'Site',
  agentId: 'codex', phase: 'idle', pendingRequestCount: 0, unread: false, updatedAt: now, ...extra,
});
const work = (id, extra = {}) => session(id, { origin: 'bot_work', bot: { role: 'work', botId: 'bot' }, ...extra });
const bot = { id: 'bot', hostId: 'a', name: 'Helper', agentId: 'codex', avatar: {}, updatedAt: now };
function snapshot(sessions = [], botSessions = [], extra = {}) {
  return {
    hosts: ['a', 'b'].map(id => ({ id, name: id, connection: 'direct' })),
    readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
    projectsByHost: { a: [{ path: '/work', name: 'Site' }], b: [{ path: '/work', name: 'Site' }] },
    sessions, bots: [bot], botSessions, ...extra,
  };
}
const projectInput = (extra = {}) => ({
  hostId: 'a', hostName: 'One', path: '/work', name: 'Site', phase: 'ready', canUseTerminal: true, home: snapshot(), ...extra,
});
const full = () => projectInput({
  home: snapshot([
    session('Now'), session('Yesterday', { updatedAt: now - day }),
    session('Earlier', { updatedAt: now - day * 2 }), session('March', { updatedAt: new Date(2026, 2, 1).getTime() }),
    session('Waiting', { phase: 'needs_you', pendingRequestCount: 2 }), session('Running', { phase: 'running' }),
    session('Elsewhere', { projectPath: '/away' }), session('Another', { hostId: 'b', id: 'b/Now' }),
  ], [work('Job', { phase: 'running' }), work('Other', { phase: 'running' })]),
  archivedCount: 5, branch: 'main',
});

test('project states, host and folder boundaries, old capabilities and unbatched counts', () => {
  for (const phase of ['reading', 'failed', 'offline']) {
    assert.equal(project.projectListView(projectInput({ phase }), '', now).state, phase);
    assert.deepEqual(project.projectPanels(projectInput({ phase })), []);
  }
  assert.equal(project.projectListView(projectInput(), '', now).state, 'empty');
  const input = full();
  const view = project.projectListView(input, '', now);
  assert.equal(view.state, 'ready');
  assert.equal(view.total, 8);
  assert.deepEqual(view.groups.map(group => group.kind), ['waiting', 'running', 'today', 'yesterday', 'this_week', 'month']);
  const batch = view.groups[1].rows.find(row => row.kind === 'batch');
  assert.equal(batch.batch, 2);
  assert.equal(batch.running, 2);
  assert.equal(view.groups[1].count, 3);
  assert.equal(project.projectListView(input, 'Other', now).groups[0].rows[0].id, 'a/Other');
  assert.equal(project.projectListView(input, 'Another', now).groups.length, 0);
  assert.equal(project.projectListView(input, 'Earlier', now).groups[0].rows.length, 1);
  assert.deepEqual(project.projectPanels(input), ['files', 'changes', 'terminal', 'routines']);
  input.missing = ['git.status', 'sessions.archive'];
  assert.deepEqual(project.projectPanels(input), ['files', 'terminal', 'routines']);
  assert.equal(project.sessionActions(input, view.groups[0].rows[0]).includes('archive'), false);
  input.path = null;
  input.home = snapshot([session('Loose', { scratch: true }), session('In project')]);
  assert.equal(project.projectListView(input, '', now).total, 1);
});

Object.assign(scope, project, {
  ListScroller: class { closeAllSwipeActions() {} scrollToIndex() {} },
  LazyForEach(source, draw) {
    for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
  },
});
for (const path of ['theme/ProjectStrings', 'theme/HomeNewSessionStrings', 'theme/BotV2Strings',
  'theme/SessionStrings', 'theme/RequestStrings', 'components/RequestCopy',
  'yuyu/parity/YuyuHomeCards', 'yuyu/parity/YuyuProjectListPage']) {
  Object.assign(scope, load(path + '.ets', scope));
}
const displays = [
  { language: 'en', palette: LIGHT_PALETTE, textSizeIndex: 2 },
  { language: 'zh-CN', palette: DARK_PALETTE, isDark: true, textSizeIndex: 6 },
];
const press = (page, label) => {
  const action = controls(page).find(action => action.label.includes(label));
  assert.ok(action, label + ' was not found in ' + textOn(page));
  action.press();
};

test('project renders in both languages and large text, opens older groups in place and routes actions', () => {
  for (const display of displays) {
    const seen = [];
    const page = open(scope.YuyuProjectListPage, {
      ...display, input: projectInput(), nowMs: now, onOpenPanel: (...args) => seen.push(args),
      onOpenSession: (...args) => seen.push(args), onNewSession: (...args) => seen.push(args),
      onOpenBotWork: (...args) => seen.push(args), onOpenArchived: (...args) => seen.push(args),
      onRetry: id => seen.push([id]), onSessionAction: (row, action) => seen.push([row.id, action]),
    });
    const zh = display.language === 'zh-CN';
    assert.match(textOn(page), zh ? /还没有会话/ : /No sessions yet/);
    page.input = projectInput({ phase: 'failed' });
    assert.doesNotMatch(textOn(page), /还没有会话|No sessions yet/);
    press(page, zh ? '重试' : 'Retry');
    page.input = full();
    assert.match(textOn(page), /Waiting/);
    assert.equal(all(page, 'List')[0].sticky[0], 'StickyStyle.Header');
    assert.ok(!textNodes(page).some(node => node.text === 'Earlier'));
    press(page, zh ? '本周' : 'Earlier this week');
    press(page, 'Earlier ' + (zh ? '2 天前' : '2d ago'));
    press(page, zh ? '文件' : 'Files');
    press(page, 'Helper');
    press(page, zh ? '已归档' : 'Archived');
    press(page, zh ? '新建会话' : 'New session');
    const swipe = all(page, 'ListItem').find(item => item.swipeAction?.[0].end);
    swipe.swipeAction[0].end.onAction();
    assert.deepEqual(seen, [['a'], ['a', 'a/Earlier'], ['a', '/work', 'files'], ['a', 'bot', '/work'],
      ['a', '/work'], ['a', '/work'], ['a/Waiting', 'archive']]);
    all(page, 'TextInput')[0].onChange[0]('March');
    assert.match(textOn(page), /March/);
    assert.doesNotMatch(textOn(page), /Waiting/);
    page.input = projectInput({ hostId: 'b', home: snapshot([session('Another', { hostId: 'b', id: 'b/Now' })]) });
    assert.match(textOn(page), /Another/);
    assert.equal(all(page, 'TextInput').length, 1);
  }
});

test('only live project work bypasses the default when a computer sends no visibility', () => {
  const input = projectInput({ home: snapshot([], [
    work('Quiet'), work('Live', { phase: 'running' }), work('Live', { phase: 'running' }),
    work('Scratch', { phase: 'running', scratch: true }), work('Deleted', { archivedAt: now, phase: 'running' }),
    work('Hidden', { phase: 'running' }), work('Elsewhere', { phase: 'running', projectPath: '/elsewhere' }),
    work('Other host', { hostId: 'b', phase: 'running' }), work('Wait', { pendingRequestCount: 3 }),
  ], { dustHiddenSessionIds: ['a/Hidden'] }) });
  assert.deepEqual(project.projectWork(input.home, 'a', '/work').map(s => s.title), ['Live', 'Wait']);
  const view = project.projectListView(input, '', now);
  assert.equal(view.total, 2);
  assert.equal(view.groups[0].kind, 'waiting');
  assert.equal(view.groups[0].count, 1);
  assert.equal(view.groups[0].rows[0].batch, 2);
  input.path = null;
  assert.equal(project.projectListView(input, '', now).total, 0);
});

test('session visibility overrides a scoped Bot preference and live work remains discoverable', () => {
  const data = snapshot([], [
    work('Listed'), work('Private'), work('Inherited'), work('Other', { hostId: 'b', id: 'b/Other' }),
    work('Live', { phase: 'running' }), work('Pending', { phase: 'needs_you' }), work('Scratch', { scratch: true }),
  ], {
    bots: [bot, { ...bot, hostId: 'b' }], shownBotIds: ['a/bot'],
    visibilityBySession: { 'a/Listed': 'project', 'a/Private': 'bot_private', 'a/Live': 'bot_private',
      'a/Pending': 'bot_private', 'a/Scratch': 'project' },
  });
  const titles = id => project.projectWork(data, id, '/work').map(s => s.title);
  assert.deepEqual(titles('a'), ['Listed', 'Inherited', 'Live', 'Pending']);
  assert.deepEqual(titles('b'), []);
  data.shownBotIds = ['bot'];
  assert.deepEqual(titles('a'), ['Listed', 'Live', 'Pending']);
  data.bots = [bot];
  assert.deepEqual(titles('a'), ['Listed', 'Inherited', 'Live', 'Pending']);
  data.shownBotIds = [];
  assert.deepEqual(titles('a'), ['Listed', 'Live', 'Pending']);
});

test('one batch contributes three running sessions or all its sessions to the date heading', () => {
  const data = snapshot([], [1, 2, 3, 4].map(n => work(String(n), { phase: n <= 3 ? 'running' : 'idle' })),
    { shownBotIds: ['a/bot'] });
  const input = projectInput({ home: data });
  const group = () => project.projectListView(input, '', now).groups[0];
  assert.equal(group().count, 3);
  assert.equal(group().rows.length, 1);
  for (const [age, kind] of [[0, 'today'], [1, 'yesterday'], [3, 'this_week'], [45, 'month']]) {
    data.botSessions.forEach(s => Object.assign(s, { phase: 'idle', updatedAt: now - age * day }));
    assert.equal(group().kind, kind);
    assert.equal(group().count, 4);
    assert.equal(group().rows.length, 1);
  }
});
