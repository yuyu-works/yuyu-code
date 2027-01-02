import assert from 'node:assert/strict';
import test from 'node:test';

import { fixture, host, helper, project as codeProject } from './home-route-fixture.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { formatCount } from '../main/ets/state/CountWords.ts';
import * as botModel from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as project from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { workflowParts } from './workflow-parts.mjs';

const scope = {
  ...workflowParts({ scaledFont: (size, index) => index === 6 ? size * 1.32 : size }), ...words,
  popMenuOptions: () => ({}), formatCount,
};
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuHomeCountRows } = load('yuyu/parity/YuyuHomeCountRows.ets', scope);

test('Appearance has independent choices and reads back changes to both counts', () => {
  const seen = [];
  const rows = open(YuyuHomeCountRows, {
    palette: LIGHT_PALETTE, onMaxChange: n => seen.push(['max', n]), onShortChange: n => seen.push(['short', n]),
  });
  assert.match(textOn(rows), /Sessions on Home Show at most 5.*Show when shortened 1.*Tap Show more for the rest/);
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
  assert.match(textOn(rows), /首页的会话 展开时最多显示 8 个.*收短后显示 2 个.*其余的点「再显示」在原地列出来/);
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
  assert.equal(view.total, 6);
  assert.deepEqual(view.groups.map(group => group.kind), ['waiting', 'running', 'today', 'yesterday', 'this_week', 'month']);
  const batch = view.groups[1].rows.find(row => row.kind === 'batch');
  assert.equal(batch.batch, 2);
  assert.equal(batch.running, 2);
  assert.equal(view.groups[1].count, 3);
  assert.equal(project.projectListView(input, 'Other', now).groups[0].rows[0].id, 'a/Other');
  assert.equal(project.projectListView(input, 'Another', now).groups.length, 0);
  assert.equal(project.projectListView(input, 'Earlier', now).groups[0].rows.length, 1);
  assert.deepEqual(project.projectPanels(input), ['files', 'changes', 'terminal', 'routines']);
  input.missing = ['git.changes'];
  assert.deepEqual(project.projectPanels(input), ['files', 'terminal', 'routines']);
  input.missing = ['git.status', 'sessions.archive'];
  assert.deepEqual(project.projectPanels(input), ['files', 'terminal', 'routines']);
  assert.equal(project.sessionActions(input, view.groups[0].rows[0]).includes('archive'), false);
  input.path = null;
  input.home = snapshot([session('Loose', { scratch: true }), session('In project')]);
  assert.equal(project.projectListView(input, '', now).total, 1);
});

Object.assign(scope, kit, project, home, homeText, { vibrator: { startVibration: async () => {} },
  ListScroller: class { closeAllSwipeActions() {} scrollToIndex() {} },
  LazyForEach(source, draw) {
    for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i), i);
  },
});
for (const path of ['theme/RequestStrings', 'components/RequestCopy', 'components/WorkflowRecord',
  'yuyu/parity/YuyuWaitCount', 'yuyu/parity/YuyuHomeCards', 'yuyu/parity/YuyuHomeMoreTail', 'yuyu/parity/YuyuProjectListPage']) {
  Object.assign(scope, load(path + '.ets', scope));
}
const displays = [
  { language: 'en', palette: LIGHT_PALETTE, textSizeIndex: 2 },
  { language: 'zh-CN', palette: DARK_PALETTE, isDark: true, textSizeIndex: 6 },
];
const press = (page, label) => {
  const buttons = controls(page);
  const action = buttons.find(button => button.label.startsWith(label)) ??
    buttons.find(button => button.label.includes(label));
  assert.ok(action, label + ' was not found in ' + textOn(page));
  action.press();
};

test('the back button of a project counts the sessions that wait elsewhere in white on orange', () => {
  const back = [];
  const page = open(scope.YuyuProjectListPage, {
    input: projectInput({ waitingElsewhere: 3 }), palette: LIGHT_PALETTE, nowMs: now, onBack: () => back.push('back'),
  });
  const { set } = textNodes(page).find(node => node.text === '3');
  assert.deepEqual([set.fontColor[0], set.backgroundColor[0]], ['Color.White', LIGHT_PALETTE.attDot]);
  const button = () => all(page, 'Stack').find(node => node.onClick);
  assert.equal(button().accessibilityText[0], 'Back, 3 need you');
  button().onClick[0]();
  assert.deepEqual(back, ['back']);
  page.input = projectInput();
  assert.equal(button().accessibilityText[0], 'Back');
  assert.ok(!textNodes(page).some(node => node.text === '0'));
});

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
    const fresh = full();
    fresh.home.detailBySession = { 'a/Waiting': 'Run command', 'a/Running': 'Exporting' };
    page.input = fresh;
    assert.match(textOn(page), /Waiting.*Run command.*Running.*Exporting/);
    assert.equal(all(page, 'List')[0].sticky[0], 'StickyStyle.Header');
    assert.ok(!textNodes(page).some(node => node.text === 'Earlier'));
    press(page, zh ? '本周' : 'Earlier this week');
    press(page, 'Earlier ' + (zh ? '2 天前' : '2d ago'));
    press(page, zh ? '文件' : 'Files');
    press(page, 'Helper');
    press(page, zh ? '已归档' : 'Archived');
    press(page, zh ? '新建会话' : 'New session');
    const swipe = all(page, 'ListItem').find(item => item.swipeAction?.[0].end);
    assert.deepEqual(all(page, 'List')[0].padding[0], { bottom: 8 });
    assert.deepEqual(swipe.padding[0], { bottom: 8 });
    assert.equal(swipe.backgroundColor[0], display.palette.desk);
    assert.equal(swipe.margin, undefined);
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
  assert.equal(view.total, 0);
  assert.equal(view.state, 'ready');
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

Object.assign(scope, botModel);
const { YuyuBotChatsPage } = load('yuyu/parity/YuyuBotChatsPage.ets', scope);
const chat = (id, extra = {}) => ({
  id, kind: 'user', title: id, sessionId: id, createdAt: now, updatedAt: now, archived: false, ...extra,
});
const chatsBot = {
  ...bot, defaultChatId: 'Primary', chats: [
    chat('Other'), chat('Primary', { kind: 'main' }), chat('Old', { archived: true }),
    chat('Ops', { kind: 'channel', channel: { channelKey: 'channel' } }),
  ],
};
const chatInput = (extra = {}) => ({
  hostId: 'a', hostName: 'One', botId: 'bot', phase: 'ready',
  home: snapshot([], [
    session('Primary', { origin: 'bot_main', phase: 'running' }),
    session('Other', { origin: 'bot_main', agentId: 'pi', phase: 'needs_you' }),
    session('Other', { hostId: 'b', id: 'b/Other', agentId: 'wrong' }),
    work('Live', { phase: 'running' }), work('Live', { phase: 'running' }),
    work('Today', { scratch: true }), work('Then', { updatedAt: now - 10 * day }),
    work('Remote', { hostId: 'b', id: 'b/Remote' }), work('Archived job', { archivedAt: now }),
  ], { bots: [chatsBot, { ...bot, hostId: 'b' }], channels: [{ hostId: 'a', channelKey: 'channel' }] }),
  ...extra,
});
const botView = (input = chatInput(), tab = 'chats', query = '') => botModel.botChatsView(input, tab, query, now, 'en');
const rowsOf = view => view.groups.flatMap(group => group.rows);

test('Bot counts and current main match Home, including a long list and work grouped by project', () => {
  const input = chatInput();
  const view = botView(input);
  assert.deepEqual(view.tabs.map(t => t.count), [3, 3, 1]);
  assert.deepEqual(rowsOf(view).map(row => row.id), ['Primary', 'Other', 'Ops']);
  assert.equal(rowsOf(view)[1].agentId, 'pi');
  assert.equal(rowsOf(view)[2].channel.channelKey, 'channel');
  assert.deepEqual(botView(input, 'sent').groups.map(g => g.kind), ['running', 'today', 'project']);
  assert.deepEqual(rowsOf(botView(input, 'archived')).map(row => row.id), ['Old']);
  assert.equal(botView(input, 'chats', 'Other').total, 3);
  const single = botView({ ...input, workPath: '/work' });
  assert.deepEqual(single.tabs, []);
  assert.deepEqual(rowsOf(single).map(row => row.id), ['a/Live']);
  for (const count of [46, 500]) {
    input.home.bots = [{ ...bot, chats: Array.from({ length: count }, (_, i) => chat('Chat ' + i)) }];
    const block = home.homeView(input.home).sections[0].blocks.find(b => b.bot);
    const list = botView(input);
    assert.equal(list.total, count);
    assert.equal(list.total, block.lines.length);
    assert.equal(rowsOf(list).length, count);
  }
});

test('tab states stay independent and unsupported methods remove their actions', () => {
  for (const phase of ['reading', 'offline', 'failed']) {
    const view = botView(chatInput({ phase }));
    assert.equal(view.state, phase);
    assert.ok(view.tabs.every(tab => tab.count === undefined));
  }
  const input = chatInput({ sentPhase: 'failed' });
  assert.equal(botView(input, 'sent').state, 'failed');
  assert.equal(botView(input).state, 'ready');
  assert.equal(botView(input).tabs[1].count, undefined);
  assert.equal(botView(chatInput({ home: snapshot() }), 'archived').state, 'empty');
  const old = chatInput({ missing: ['bots.setDefaultChat', 'bots.restoreChat', 'sessions.list'] });
  assert.deepEqual(botView(old, 'sent').tabs.map(t => t.tab), ['chats', 'archived']);
  const [main, other, channel] = rowsOf(botView());
  assert.ok(!botModel.chatActions(chatInput(), main).includes('makeMain'));
  assert.ok(!botModel.chatActions(chatInput(), channel).includes('makeMain'));
  assert.deepEqual(botModel.chatActions(chatInput(), other), ['rename', 'makeMain', 'unread', 'confirmDelete', 'archive']);
  assert.deepEqual(botModel.chatActions(old, other), ['rename', 'unread', 'confirmDelete']);
});

function botPage(props = {}) {
  return open(YuyuBotChatsPage, {
    input: chatInput(), nowMs: now, palette: LIGHT_PALETTE,
    getUIContext: () => ({
      getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 300, height: 65 }, windowOffset: { x: 0, y: 0 } }) }),
      px2vp: size => size,
    }), ...props,
  });
}

test('chat list builds empty and full in both languages, opens, selects, archives, restores and undoes', () => {
  for (const display of displays) {
    const zh = display.language === 'zh-CN';
    const seen = [];
    const page = botPage({ ...display, input: chatInput({ home: snapshot() }), initialTab: 'archived',
      onOpenChat: (...args) => seen.push(args), onChatAction: (...args) => seen.push(args),
      onUndo: () => seen.push(['undo']), onNewChat: (...args) => seen.push(args),
    });
    assert.equal(all(page, 'TextInput').length, 0);
    assert.match(textOn(page), zh ? /这里还没有内容/ : /Nothing here yet/);
    page.input = chatInput();
    all(page, 'TextInput')[0].onChange[0]('no match');
    assert.doesNotMatch(textOn(page), /Old/);
    all(page, 'TextInput')[0].onChange[0]('');
    press(page, 'Old');
    press(page, zh ? '对话 3' : 'Chats 3');
    assert.match(textOn(page), /Primary.*Other.*Ops/);
    const tabs = textNodes(page);
    const count = tabs[tabs.findIndex(node => node.text === (zh ? '对话' : 'Chats')) + 1];
    assert.equal(count.text, '3');
    assert.equal(count.set.fontColor[0], display.palette.ink3);
    assert.equal(count.set.fontWeight[0], 'FontWeight.Regular');
    assert.ok(all(page, 'Row').some(row => row.backgroundColor?.[0] === display.palette.selected));
    press(page, zh ? '选择' : 'Select');
    press(page, 'Other');
    press(page, 'Primary');
    controls(page).find(action => action.label === (zh ? '归档' : 'Archive')).press();
    page.undoLabel = 'Saved';
    press(page, 'Saved');
    page.undoLabel = '';
    press(page, zh ? '已归档 1' : 'Archived 1');
    press(page, zh ? '选择' : 'Select');
    press(page, 'Old');
    press(page, zh ? '恢复' : 'Restore');
    press(page, zh ? '开新对话' : 'New chat with');
    assert.deepEqual(seen, [
      ['a', 'bot', 'Old'], ['a', 'bot', ['Primary', 'Other'], 'archive'], ['undo'],
      ['a', 'bot', ['Old'], 'restore'], ['a', 'bot'],
    ]);
    press(page, zh ? '派出去的 3' : 'Dispatched 3');
    assert.doesNotMatch(textOn(page), /Then/);
    press(page, 'Site 1');
    assert.match(textOn(page), /Then/);
  }
});

test('menu actions use the current chat and cannot cross computers or tabs', () => {
  const seen = [];
  const page = botPage({ onChatAction: (...args) => seen.push(args) });
  controls(page).find(c => c.label.includes('Other')).hold();
  const entries = page.menu();
  assert.equal(entries.find(e => e.name === 'Delete').danger, true);
  for (const entry of entries) entry.action();
  assert.deepEqual(seen.map(call => call[3]), ['rename', 'makeMain', 'unread', 'confirmDelete', 'archive']);
  press(page, 'Select');
  press(page, 'Other');
  assert.deepEqual(page.selected, ['Other']);
  press(page, 'Dispatched 3');
  assert.deepEqual(page.selected, []);
  page.input = chatInput({ hostId: 'b', hostName: 'Two' });
  assert.doesNotMatch(textOn(page), /Other/);
  entries[0].action();
  assert.equal(seen.length, 5);
});

test('retry on a remote dispatch refreshes each failed computer and leaves a ready one alone', () => {
  for (const failedListHosts of [['a'], ['b'], ['a', 'b']]) {
    const route = fixture('BotChats', {
      hosts: [host('a'), host('b')], bots: [helper('a')], hostProjectsByHost: { b: [codeProject] }, failedListHosts,
    });
    route.page.workHostId = 'b';
    route.page.workPath = '/code';
    const page = botPage({ ...route.render(), palette: LIGHT_PALETTE });
    assert.equal(page.view.state, 'failed');
    press(page, 'Retry');
    assert.deepEqual(route.calls, failedListHosts.flatMap(id => [['retry', id], ['projects', id], ['bots', id]]));
  }
});

test('a single batch drills into sessions without chat tabs', () => {
  const seen = [];
  const page = botPage({ input: chatInput({ workPath: '/work', workProject: 'Site' }),
    onOpenSession: (...args) => seen.push(args), onWorkMenu: (...args) => seen.push(args) });
  assert.match(textOn(page), /Dispatched by Helper.*Site.*One/);
  assert.doesNotMatch(textOn(page), /Archived 1/);
  press(page, 'Live');
  press(page, 'more');
  assert.deepEqual(seen, [['a', 'a/Live'], ['a', 'bot', '/work']]);
});

test('cross-computer dispatches can be selected alone or alongside local work and recheck the owner', async () => {
  for (const mixed of [false, true]) {
    const remote = { role: 'work', botId: 'bot', homeHostId: 'device-b' };
    const route = fixture('BotChats', {
      hosts: [host('a'), host('b')], bots: [helper('a'), helper('b')],
      remoteAccessStatusByHost: { a: { devices: [{ id: 'device-b', twoWayHostId: 'b' }] } },
      botSessions: [work('Remote', { bot: remote }), work('Running', {
        phase: 'running', ...(mixed ? { id: 'b/Running', hostId: 'b' } : { bot: remote }),
      })],
    });
    route.page.hostId = 'b';
    route.store.markSessionUnread = (...args) => { route.calls.push(args); return true; };
    const props = route.render();
    const page = botPage({ ...props, palette: LIGHT_PALETTE, initialTab: 'sent' });
    assert.equal(page.view.total, 2);
    press(page, 'Select');
    press(page, 'Remote');
    assert.deepEqual(page.selected, ['a/Remote']);
    press(page, 'Running');
    const running = mixed ? 'b/Running' : 'a/Running';
    assert.deepEqual(page.selected, ['a/Remote', running]);
    const rows = page.chosen();
    page.send(rows, 'unread');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(route.calls.splice(0).sort(), [['a/Remote', true], [running, true]]);
    route.store.remoteAccessStatusByHost = {};
    props.onSessionAction(rows, 'unread');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(route.calls, []);
  }
});

function dispatchPair(localVisibility, remoteVisibility) {
  const input = chatInput({
    missing: ['sessions.delete'],
    home: snapshot([], [work('Local', { bot: { role: 'work', botId: 'bot', visibility: localVisibility } }),
      work('Remote', { id: 'b/Remote', hostId: 'b',
        bot: { role: 'work', botId: 'bot', homeHostId: 'a', visibility: remoteVisibility } })]),
  });
  input.home.readings[1].missing = ['sessions.archive'];
  const [local, remote] = rowsOf(botView(input, 'sent'));
  return { input, local, remote };
}

test('private or unspecified cross-computer work cannot be marked unread in a shared selection', () => {
  for (const visibility of ['bot_private', undefined]) {
    for (const other of [visibility, 'project']) {
      const { input, local, remote } = dispatchPair(other, visibility);
      assert.deepEqual(botModel.botSwipeActions(input, remote), []);
      assert.ok(botModel.botSwipeActions(input, local).includes('archive'));
      assert.equal(botModel.botSwipeActions(input, local).includes('unread'), other === 'project');
      assert.deepEqual(botModel.commonActions(input, [local, remote]), []);
    }
  }
});

test('shared cross-computer swipes use the worker capabilities and exclude unreadable workers', () => {
  const { input, local, remote } = dispatchPair('project', 'project');
  const reading = input.home.readings[1];
  const swipe = () => botModel.botSwipeActions(input, remote);
  assert.ok(!swipe().includes('confirmDelete'));
  assert.ok(!swipe().includes('archive'));
  assert.ok(botModel.botSwipeActions(input, local).includes('archive'));
  assert.deepEqual(botModel.commonActions(input, [local, remote]), ['unread']);
  for (const change of [{ phase: 'reading' }, { phase: 'failed' }, { updateRequired: true }, { missing: ['sessions.list'] }]) {
    input.home.readings[1] = { ...reading, ...change };
    assert.deepEqual(swipe(), []);
  }
  input.home.readings[1] = reading;
  input.home.hosts[1].connection = 'offline';
  assert.deepEqual(swipe(), []);
  input.home.hosts.pop();
  assert.deepEqual(swipe(), []);
});

test('work on another computer keeps the Bot owner, work scope, permissions and archive separate', () => {
  const seen = [];
  const sent = (title, homeHostId) => work(title, {
    phase: 'running', bot: { botId: 'bot', role: 'work', homeHostId },
  });
  const data = snapshot([], [sent('Local', 'a'), sent('Remote', 'b'), sent('Another', 'b')], {
    bots: [bot, { ...bot, hostId: 'b', name: 'Remote Bot' }],
  });
  const projectPage = open(scope.YuyuProjectListPage, {
    palette: LIGHT_PALETTE, nowMs: now, input: projectInput({ home: data }),
    onOpenBotWork: (...args) => seen.push(args),
  });
  press(projectPage, 'Remote Bot');
  assert.deepEqual(seen.pop(), ['a', 'bot', '/work', 'b']);
  const input = chatInput({
    hostId: 'b', workHostId: 'a', home: data, workProject: 'Site', workPath: '/work', workArchivedCount: 40,
  });
  const rows = rowsOf(botView(input));
  assert.deepEqual(rows.map(row => row.id), ['a/Remote', 'a/Another']);
  assert.deepEqual(botModel.botSwipeActions(input, rows[0]), []);
  input.workMissing = ['sessions.delete'];
  const running = botModel.botSwipeActions(input, rows[0]);
  assert.ok(!running.includes('archive') && !running.includes('confirmDelete'));
  const done = { ...rows[0], running: 0, session: { ...rows[0].session, phase: 'idle', status: 'ready' } };
  const actions = botModel.botSwipeActions(input, done);
  assert.ok(actions.includes('archive') && !actions.includes('confirmDelete'));
  const page = botPage({ input, onOpenWorkArchive: (...args) => seen.push(args),
    onRetry: (...args) => seen.push(args), onOpenSession: (...args) => seen.push(args) });
  press(page, 'Archived sessions 40');
  press(page, 'Another');
  page.input = { ...input, workMissing: ['sessions.archived'] };
  assert.doesNotMatch(textOn(page), /Archived sessions 40/);
  page.input = { ...input, sentPhase: 'failed' };
  press(page, 'Retry');
  assert.deepEqual(seen, [['a', 'bot', '/work'], ['a', 'a/Another'], ['a', 'sent']]);
});

test('workflow progress expands in the same card, and only steps with sessions can open', () => {
  const task = {
    id: 'workflow', hostId: 'a', projectName: 'Site', projectPath: '/work', title: 'Export', status: 'running',
    at: 2, running: true, updatedAt: now, createdAt: now, agents: ['codex'], steps: [
      { id: 'one', name: 'Outline', rounds: 1, state: 'done', sessionId: 'first', agentId: 'codex' },
      { id: 'two', name: 'Publish', rounds: 2, state: 'running', sessionId: 'a/second', agentId: 'pi' },
      { id: 'three', name: 'Review by hand', rounds: 0, state: 'not_reached' },
    ],
  };
  for (const display of displays) {
    const chosen = [];
    const page = open(scope.YuyuProjectListPage, {
      ...display, nowMs: now, input: projectInput({ home: snapshot([], [], { tasks: [task] }) }),
      onOpenSession: (...args) => chosen.push(args), onOpenTask: (...args) => chosen.push(args),
    });
    const label = display.language === 'en' ? 'Step 2 of 3' : '第 2 步，共 3 步';
    const unfold = () => controls(page).find(c => c.label.startsWith(' · 2/3 chevron-')).press();
    assert.equal(all(page, 'Canvas').length, 1);
    assert.ok(all(page, 'Row').some(row => row.accessibilityText?.[0] === label));
    assert.doesNotMatch(textOn(page), /Review by hand/);
    unfold();
    assert.match(textOn(page), /Outline.*Publish.*(Round 2|第 2 轮).*Review by hand/);
    assert.equal(all(page, 'Circle').filter(c => c.width?.[0] === 14).length, 1);
    assert.equal(controls(page).some(c => c.label.includes('Review by hand')), false);
    press(page, 'Outline');
    press(page, display.language === 'en' ? 'Round 2' : '第 2 轮');
    unfold();
    assert.doesNotMatch(textOn(page), /Outline/);
    press(page, 'Export');
    assert.deepEqual(chosen, [['a', 'a/first'], ['a', 'a/second'], ['a', 'workflow']]);
  }
});

test('a search in a project also finds workflows in its record', () => {
  const task = (id, title, extra) => ({
    id, hostId: 'a', projectName: 'Site', projectPath: '/work', title, status: 'cancelled', at: 1, agents: [],
    steps: [{ id: 'one', name: 'Outline', rounds: 1, state: 'not_reached', startedAt: now - day, endedAt: now }],
    from: { sessionId: 'Notes' }, createdAt: now - day, updatedAt: now, endedAt: now, ...extra,
  });
  const input = projectInput({ home: snapshot([session('Notes')], [],
    { tasks: [task('export', 'Export', { branch: 'reports' }), task('rename', 'Rename')] }) });
  for (const display of displays) {
    const opened = [];
    const page = open(scope.YuyuProjectListPage,
      { ...display, nowMs: now, input, onOpenTask: (...args) => opened.push(args) });
    const search = text => all(page, 'TextInput')[0].onChange[0](text);
    // Without a search it is one row that opens the record.
    assert.doesNotMatch(textOn(page), /Export|Rename/);
    search('export');
    assert.doesNotMatch(textOn(page), /Rename/);
    press(page, 'Export');
    search('REPORTS');
    assert.match(textOn(page), /Export/);
    search('notes');
    assert.doesNotMatch(textOn(page), /Export|Rename/);
    search('nothing like it');
    assert.match(textOn(page), new RegExp(scope.sessionListWords(display.language).noResults));
    assert.deepEqual(opened, [['a', 'export']]);
  }
});

test('sub-sessions, subagents and swarm members keep their own targets after updates', () => {
  const chosen = [];
  const page = open(scope.YuyuProjectListPage, {
    palette: LIGHT_PALETTE, nowMs: now,
    input: projectInput({ home: snapshot([
      session('Root'), session('Child', { parentId: 'Root', phase: 'running' }),
      session('Grandchild', { parentId: 'Child' }),
    ]) }),
    onOpenSession: (...args) => chosen.push(args), onOpenSwarm: (id, member) => chosen.push([id, member.name]),
  });
  assert.match(textOn(page), /1 sub-session running/);
  press(page, '2 sub-sessions');
  press(page, 'Grandchild');
  page.input = projectInput({ home: snapshot([session('Leader')], [], {
    swarmBySession: { 'a/Leader': [{ name: 'Analyst', colorKey: 'purple', working: true }] },
  }) });
  press(page, '1 member');
  press(page, 'Analyst');
  page.input = projectInput({ home: snapshot([session('Lead')], [], {
    subSessions: [session('Delegate', { parentId: 'Lead', origin: 'subagent' })],
  }) });
  press(page, '1 subagent');
  press(page, 'Delegate');
  assert.deepEqual(chosen, [['a', 'a/Grandchild'], ['a/Leader', 'Analyst'], ['a', 'a/Delegate']]);
});

test('Home and the project count only roots while private work keeps its children on the Bot', () => {
  for (const parentId of ['a/private', 'private']) {
    const input = snapshot([session('other')], [work('private')], {
      subSessions: [session('sub', { parentId }), session('nested', { parentId: 'sub' })],
    });
    const blocks = () => home.homeView(input).sections.flatMap(section => section.blocks)
      .filter(block => block.kind === 'project');
    const list = () => project.projectListView(projectInput({ home: input }), '', now);
    assert.equal(blocks()[0].total, list().total);
    assert.deepEqual(blocks()[0].lines.map(line => line.session.id), ['a/other']);
    assert.deepEqual(rowsOf(list()).map(row => row.id), ['a/other']);
    const sent = botView(chatInput({ home: input }), 'sent');
    assert.deepEqual(home.homeNested(rowsOf(sent)[0]).map(child => child.sessionId), ['a/sub', 'a/nested']);

    input.botSessions = [work('private', { hostId: 'b', id: 'b/private' })];
    assert.equal(blocks()[0].total, 2);
    assert.equal(list().total, 2);
  }
});

test('Bot and dispatched session children open by full id without making private work into project roots', () => {
  const input = chatInput();
  input.home.subSessions = [
    session('Follow up', { parentId: 'Primary' }),
    session('Private child', { parentId: 'Then' }),
    session('Active child', { parentId: 'Live' }),
  ];
  const picked = [];
  const page = botPage({ input, onOpenSession: (...args) => picked.push(args) });
  press(page, '1 sub-session');
  press(page, 'Follow up');
  const projectPage = open(scope.YuyuProjectListPage, {
    input: projectInput({ home: input.home }), palette: LIGHT_PALETTE, nowMs: now,
    onOpenSession: (...args) => picked.push(args),
  });
  assert.doesNotMatch(textOn(projectPage), /Private child|Follow up|Active child/);
  press(projectPage, '1 sub-session');
  press(projectPage, 'Active child');
  assert.deepEqual(picked, [['a', 'a/Follow up'], ['a', 'a/Active child']]);
});

test('folded sections join only their folded neighbors and split around an open month', () => {
  const input = full();
  input.home.sessions.push(session('February item', { updatedAt: new Date(2026, 1, 1).getTime() }));
  const page = open(scope.YuyuProjectListPage, { input, palette: LIGHT_PALETTE, nowMs: now });
  const lines = () => all(page, 'Divider').filter(d => d.margin?.[0]?.left === 17);
  const corners = () => all(page, 'Column').filter(c => c.backgroundColor?.[0] === LIGHT_PALETTE.card &&
    c.borderRadius?.[0]?.topLeft !== undefined).map(c => [c.borderRadius[0].topLeft, c.borderRadius[0].bottomLeft]);
  assert.equal(lines().length, 2);
  assert.deepEqual(corners(), [[18, 0], [0, 0], [0, 18]]);
  press(page, 'March 1');
  assert.equal(lines().length, 0);
  assert.deepEqual(corners(), [[18, 18], [18, 18]]);
});

test('waiting takes precedence over running for individual sessions, chats, descendants and batches', () => {
  const pending = { phase: 'running', pendingRequestCount: 2 };
  const data = snapshot([session('Root', { phase: 'running' }), session('Child', { parentId: 'Root', phase: 'needs_you' })],
    [work('Pending', pending), work('Busy', { phase: 'running' }), session('Primary', { origin: 'bot_main', ...pending })],
    { bots: [chatsBot] });
  const input = projectInput({ home: data });
  const chats = chatInput({ home: data });
  const group = project.projectListView(input, '', now).groups[0];
  assert.equal(group.count, 2);
  const batch = group.rows.find(r => r.kind === 'batch');
  assert.deepEqual([batch.waiting, batch.running], [1, 1]);
  assert.equal(group.rows.find(r => r.id === 'a/Root').running, 0);
  assert.equal(rowsOf(botView(chats)).find(r => r.main).running, 0);
  assert.equal(rowsOf(botView(chats, 'sent')).find(r => r.id === 'a/Pending').running, 0);
  data.subSessions = [session('Approval', { parentId: 'Busy', phase: 'needs_you' })];
  assert.equal(rowsOf(botView(chats, 'sent')).find(r => r.id === 'a/Busy').running, 0);
  const updated = project.projectListView(input, '', now).groups[0].rows.find(r => r.kind === 'batch');
  assert.deepEqual([updated.waiting, updated.running], [2, 0]);
});

test('collapsed Home and project batches count a child approval once per dispatched session', () => {
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  const key = kit.homeProjectFoldKey('a', '/work');
  for (const child of [{ parentId: 'Busy' }, { parentId: 'a/Busy', origin: 'subagent' }]) {
    const data = snapshot([], [
      work('Pending', { pendingRequestCount: 2 }), work('Busy', { phase: 'running' }),
    ], {
      shownBotIds: ['a/bot'],
      subSessions: [session('Approval', { ...child, phase: 'needs_you', pendingRequestCount: 3 })],
    });
    const view = project.projectListView(projectInput({ home: data }), '', now);
    const group = view.groups.find(g => g.kind === 'waiting');
    assert.deepEqual([view.total, group.count, group.rows[0].running], [2, 2, 0]);

    const page = open(YuyuHomePage, {
      inputBox: new home.HomeInputBox(data), inputVersion: 1, palette: LIGHT_PALETTE, nowMs: now,
      onReadMode: id => id === key ? 'closed' : undefined,
    });
    const { rows } = page.lanes.find(lane => lane.section.host?.id === 'a');
    const row = Array.from({ length: rows.totalCount() }, (_, i) => rows.getData(i))
      .find(row => row.block.key === key && row.heading);
    const batch = row.block.lines.find(line => line.batch);
    assert.deepEqual([batch.waiting, batch.running], [group.count, 0]);
    assert.equal(row.heading.collapsed, true);
    assert.deepEqual([row.heading.total, row.heading.waiting, row.heading.running],
      [String(view.total), group.count, 0]);
  }
});

test('hidden, archived and other-host children do not change a project batch', () => {
  const approval = { parentId: 'Busy', phase: 'needs_you' };
  const data = snapshot([], [work('Pending', { pendingRequestCount: 2 }), work('Busy', { phase: 'running' })], {
    shownBotIds: ['a/bot'], dustHiddenSessionIds: ['a/Hidden'],
    subSessions: [
      session('Hidden', approval), session('Archived', { ...approval, archivedAt: now }),
      session('Remote', { ...approval, hostId: 'b', id: 'b/Remote' }),
    ],
  });
  const block = home.homeView(data).sections.find(s => s.host?.id === 'a').blocks.find(b => b.kind === 'project');
  assert.deepEqual([block.total, block.waiting, block.running], [2, 1, 1]);
});

test('dispatched work uses the project name on the work computer for rows, headings and search', () => {
  const old = { projectName: 'web', updatedAt: now - 10 * day };
  const input = chatInput({ home: snapshot([], [
    work('Local', old),
    work('Remote', { ...old, id: 'b/Remote', hostId: 'b', bot: { botId: 'bot', role: 'work', homeHostId: 'a' } }),
    work('Missing', { ...old, projectPath: '/other', projectName: 'Fallback' }),
  ]) });
  input.home.projectsByHost.b[0].name = 'Website';
  const view = botView(input, 'sent');
  assert.deepEqual(view.groups.map(g => g.project), ['Site', 'Website', 'Fallback']);
  assert.deepEqual(rowsOf(view).map(r => r.project), ['Site', 'Website', 'Fallback']);
  assert.deepEqual(rowsOf(botView(input, 'sent', 'Website')).map(r => r.id), ['b/Remote']);
  const page = botPage({ input, initialTab: 'sent' });
  press(page, 'Website 1');
  assert.equal(textNodes(page).find(n => n.text === 'Website').set.fontWeight[0], 600);
});

test('the dispatch tail counts the same visible jobs as its destination, including work in a project', () => {
  const input = chatInput({ home: snapshot([], [
    work('listed'), work('private'), work('hidden'), work('old', { archivedAt: now }),
    work('another', { hostId: 'b', id: 'b/another' }),
  ], {
    bots: [{ ...bot, chats: [chat('Primary', { kind: 'main' }), chat('Second')] }],
    visibilityBySession: { 'a/listed': 'project', 'a/private': 'bot_private' }, dustHiddenSessionIds: ['a/hidden'],
  }) });
  const block = home.homeView(input.home).sections[0].blocks[0];
  const choice = home.homeSelection(block, 'full', 5, 1);
  assert.equal(choice.visible.length, 2);
  const tail = home.homeSentRow(block, choice);
  assert.ok(tail);
  const sent = botView(input, 'sent');
  assert.deepEqual(rowsOf(sent).map(row => row.id).sort(), ['a/listed', 'a/private']);
  assert.equal(tail.total, sent.total);
});

test('unresolved project work shows a missing owner without a local Bot badge', () => {
  const input = snapshot([], [work('Job', { bot: { role: 'work', botId: 'bot', homeHostId: 'device-b' } })],
    { visibilityBySession: { 'a/Job': 'project' } });
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  for (const display of displays) {
    const page = open(YuyuHomePage, { ...display, inputBox: new home.HomeInputBox(input), inputVersion: 1, nowMs: now });
    const block = page.view.sections.flatMap(section => section.blocks).find(b => b.kind === 'project');
    const view = project.projectListView(projectInput({ home: input }), '', now);
    const list = open(scope.YuyuSessionList, { ...display, view, nowMs: now });
    for (const data of [page.card(block, block.lines[0], 'job', []), list.data(rowsOf(view)[0])]) {
      assert.equal(data.badge, undefined);
      assert.match(data.accessibilityLabel, display.language === 'zh-CN' ? /归属还没读到/ : /Bot owner unavailable/);
    }
  }
});

test('two extra running jobs stay in the list while the heading, stack and project total remain at eight', () => {
  const input = full();
  input.home.sessions.push(session('Pinned', { pinnedAt: 1 }), session('Another pin', { pinnedAt: 2 }));
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  for (const total of [8, 10]) {
    input.home.shownBotIds = total === 8 ? [] : ['a/bot'];
    const page = open(YuyuHomePage, {
      inputBox: new home.HomeInputBox(input.home), inputVersion: 1, palette: LIGHT_PALETTE, language: 'zh-CN',
      nowMs: now, maxCount: 1, reduceMotion: true,
    });
    const { rows } = page.lanes.find(lane => lane.section.host?.id === input.hostId);
    const projectRows = Array.from({ length: rows.totalCount() }, (_, i) => rows.getData(i))
      .filter(row => row.block.project?.project?.path === input.path);
    assert.equal(projectRows.find(row => row.heading).heading.total, String(total));
    assert.equal(projectRows.find(row => row.more).more.allLabel, '全部 ' + total + ' 个会话');
    const view = project.projectListView(input, '', now);
    const running = view.groups.find(group => group.kind === 'running');
    assert.equal(running.count, 3);
    assert.equal(running.rows.find(row => row.kind === 'batch').running, 2);
    assert.equal(view.total, total);
    assert.equal(project.projectListView(input, 'Job', now).total, total);
    const switches = [];
    const list = open(scope.YuyuProjectListPage, {
      input, palette: LIGHT_PALETTE, nowMs: now, onSwitchProject: (...args) => switches.push(args),
    });
    press(list, 'Site');
    assert.deepEqual(switches, [['a', '/work', total]]);
  }
});

test('batch counts have separate color runs and a complete spoken summary', () => {
  const input = full();
  input.home.botSessions[0].pendingRequestCount = 2;
  const view = project.projectListView(input, '', now);
  const batch = rowsOf(view).find(row => row.kind === 'batch');
  for (const display of displays) {
    const list = open(scope.YuyuSessionList, { ...display, view, nowMs: now });
    const data = list.data(batch);
    const zh = display.language === 'zh-CN';
    assert.deepEqual(data.counts, zh
      ? { running: '1 个运行中', waiting: '1 个等你', rest: '共 2 个会话' }
      : { running: '1 running', waiting: '1 needs you', rest: '2 sessions' });
    assert.equal(data.accessibilityLabel, zh
      ? 'Helper 1 个运行中 · 1 个等你 · 共 2 个会话'
      : 'Helper 1 running · 1 needs you · 2 sessions');
  }
});

test('running cards show the current plan step and hide completed progress', () => {
  const plan = { done: 3, total: 6, current: { index: 3, text: 'Publishing' } };
  const input = projectInput({ home: snapshot([session('Release', { phase: 'running', plan })]) });
  const view = project.projectListView(input, '', now);
  const list = open(scope.YuyuSessionList, { view, nowMs: now, palette: LIGHT_PALETTE });
  const row = rowsOf(view)[0];
  assert.equal(list.data(row).run.preview, 'Publishing');
  assert.equal(list.data(row).run.progress, '4/6');
  assert.match(list.data(row).accessibilityLabel, /Publishing · 4\/6/);
  delete plan.current;
  assert.equal(list.data(row).run.preview, '');
  assert.equal(list.data(row).run.progress, '6/6');
  plan.done = 6;
  assert.equal(list.data(row).run.progress, '');
});

test('project drill-down keeps both rows together and counts only the request', () => {
  const task = {
    id: 'export', hostId: 'a', title: 'Transfer', projectName: 'Site', projectPath: '/work', agents: [],
    from: { sessionId: 'origin' }, steps: [], status: 'running', needsYou: true, updatedAt: now, createdAt: now,
  };
  const home = snapshot([session('origin'), session('other', { title: 'Transfer' })], [], { tasks: [task] });
  const view = project.projectListView(projectInput({ home }), '', now);
  const waiting = view.groups.find(group => group.kind === 'waiting');
  assert.deepEqual(waiting.rows.map(row => row.key), ['a/origin', 'a/task/export']);
  assert.equal(waiting.count, 1);
  const filtered = project.projectListView(projectInput({ home }), 'Transfer', now);
  assert.deepEqual(filtered.groups.flatMap(group => group.rows.map(row => row.key)), ['a/task/export', 'a/other']);
});

test('swipe colors keep pin and archive neutral while delete remains destructive', () => {
  const view = project.projectListView(projectInput({ home: snapshot([session('Work')]) }), '', now);
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    for (const [action, color] of [['archive', palette.info], ['pin', palette.info], ['unpin', palette.info],
      ['read', palette.control], ['confirmDelete', palette.danger]]) {
      const list = open(scope.YuyuSessionList, { view, palette, nowMs: now, actions: () => [action] });
      list.build = () => list.Swipe(rowsOf(view)[0], ['pin', 'unpin', 'read'].includes(action));
      assert.equal(textNodes(list)[0].set.fontColor[0], color, action);
    }
  }
});
