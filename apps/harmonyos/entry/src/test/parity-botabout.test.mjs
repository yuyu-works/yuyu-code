import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuBotAboutModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuBotAboutText.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';

const hosts = [{ id: 'a', name: 'Desk' }, { id: 'b', name: 'Laptop' }];
const bot = {
  id: 'same', hostId: 'b', name: 'Maple', handle: 'maps', status: 'running', paused: false,
  description: '', agentId: 'local', model: 'Atlas', effort: 'high', roleMarkdown: 'Plan routes. Check roads.\nCheck weather.',
  limits: { ...kit.standardBotLimits(), maxDaily: 2, inactivityLimitMinutes: 40 },
  grants: [{ kind: 'computer' }, { kind: 'folder' }, { kind: 'ssh' }, { kind: 'mcp_tool' }],
  webhooks: [{}], memoryCount: 5, activeCount: 1, todayCount: 900,
  collab: { ...kit.standardBotCollab(), isPrivate: true },
};
const bots = [{ ...bot, hostId: 'a', name: 'Ash' }, bot];
const reads = [
  { hostId: 'a', phase: 'failed', missing: ['bots.dispatch'] },
  { hostId: 'b', phase: 'ready', space: { ...kit.emptyBotSpaceList('same'), notes: [{}], inbox: [{}], totalBytes: 4096 } },
];
const profile = (host, list, readings, online = true) =>
  model.botAbout(host, 'same', hosts, list, online, readings);

test('missing data needs a completed read before it can mean empty', () => {
  assert.equal(profile('a', [], []).state, 'reading');
  assert.equal(profile('a', [], reads).state, 'failed');
  assert.equal(profile('a', [], reads, false).state, 'offline');
  assert.equal(profile('b', [bots[0]], reads).state, 'empty');
  assert.equal(profile('b', bots, reads).state, 'ready');
});

test('the same id on two computers keeps independent capabilities, failures and cached files', () => {
  const selectedHostId = 'a';
  const store = Object.freeze({ selectedHostId, hosts, bots: Object.freeze(bots) });
  const a = model.botAbout('a', 'same', store.hosts, store.bots, true, reads);
  const b = model.botAbout('b', 'same', store.hosts, store.bots, true, reads);
  assert.equal(a.state, 'failed');
  assert.equal(a.bot.name, 'Ash');
  assert.equal(a.files, undefined);
  assert.equal(a.dispatch, false);
  assert.equal(b.hostName, 'Laptop');
  assert.equal(b.bot.name, 'Maple');
  assert.equal(b.files, 2);
  assert.equal(b.dispatch, true);
  assert.equal(store.selectedHostId, selectedHostId);
  assert.equal(profile('b', bots, [{ ...reads[1], space: kit.emptyBotSpaceList('another') }]).files, undefined);
});

test('an older computer only loses the actions it cannot perform', () => {
  const old = profile('b', bots, [{ ...reads[1], missing: ['bots.spaceList', 'bots.newChat', 'routines.list'] }]);
  assert.equal(old.newChat, false);
  assert.equal(old.dispatch, true);
  assert.deepEqual(old.panels, ['tasks', 'memory']);
  const rows = old.groups.flatMap(group => group.rows);
  assert.ok(rows.includes('projects'));
  assert.ok(!rows.includes('routines'));
  assert.ok(!rows.includes('workspace'));
});

const routines = [
  { hostId: 'a', botId: 'same', enabled: true },
  { hostId: 'b', botId: 'other', enabled: true },
  { hostId: 'b', botId: 'same', enabled: false },
  { hostId: 'b', botId: 'same', enabled: true },
];

test('authorization counts separate SSH, exclude tools and distinguish unread from no routines', () => {
  const facts = model.botAboutFacts(bot, [], routines, true, 'zh-CN');
  assert.equal(facts.projects, 2);
  assert.equal(facts.servers, 1);
  assert.equal(facts.limits, 2);
  assert.equal(facts.routines, 1);
  assert.equal(facts.notifications, 3);
  assert.equal(facts.lines, 2);
  assert.equal(model.botAboutFacts(bot, [], [], false, 'en').routines, undefined);
  assert.equal(model.botAboutFacts(bot, [], [], true, 'en').routines, 0);
});

const scope = {
  ...kit, ...model, ...words, ...motion, ...place, partsWords, personalAgentCopy, homeWaitingCount,
  backSteps: new BackSteps(),
  scaledFont: (n, index) => index > 2 ? n * 2 : n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/ProjectStrings',
  'components/BotBadges', 'components/PopMenu']) {
  Object.assign(scope, load(path + '.ets', scope));
}
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuBotAboutPage } = load('yuyu/parity/YuyuBotAboutPage.ets', scope);

function pageFixture(props = {}) {
  const store = {
    hosts, bots, selectedHostId: 'a', routines, routinesLoadedByHost: { b: true },
    isHostConnected: () => true, channelsForHost: () => [], isPersonalBot: b => b.hostId === 'b',
    botAvatarUrl: () => '', botPageWaitingCount: b => b.needsYouCount ?? 0, botPageActiveCount: b => b.activeCount,
    formatModelChoiceLabel: (_host, _agent, name) => name, formatEffortChoiceLabel: (_h, _a, _m, effort) => effort,
    botMemoryProposalsFor: (host, id) => host === 'b' && id === 'same' ? [{}] : [],
    requestsForBot: () => [],
    botHandoffTasks: () => ({ needsYou: [], running: [], queued: [], waitingHost: [], todayDone: [{ createdAt: Date.now() }] }),
  };
  return open(YuyuBotAboutPage, { store, hostId: 'b', botId: 'same', readings: reads, palette: LIGHT_PALETTE, ...props });
}

function press(page, title) {
  const target = controls(page).find(item => item.label.includes(title));
  assert.ok(target, 'missing control: ' + title);
  target.press();
}

test('empty pages in both languages update through reading, failed and offline without claiming a deletion', () => {
  for (const language of ['en', 'zh-CN']) {
    const page = pageFixture({ language, botId: 'gone', textSizeIndex: 5 });
    const absent = scope.botV2Strings(language).botNotFound;
    assert.ok(textOn(page).includes(absent));
    page.readings = [];
    assert.ok(textOn(page).includes(scope.projectStrings(language).readingDots));
    page.readings = [{ hostId: 'b', phase: 'failed' }];
    assert.ok(textOn(page).includes(words.botAboutWords(language).failed));
    assert.ok(!textOn(page).includes(absent));
    page.store.isHostConnected = () => false;
    assert.ok(textOn(page).includes(scope.botStrings(language).offline));
    assert.ok(!textOn(page).includes(absent));
  }
});

test('More groups chat, job and pause in order and the tiles follow the profile', () => {
  const page = pageFixture();
  assert.deepEqual(page.menu().map(item => item.name), ['New chat', 'Give it a job', 'Pause', 'All chats']);
  assert.doesNotMatch(textOn(page), /New chat|Give it a job/);
  page.store.isHostConnected = () => false;
  textOn(page);
  assert.ok(page.menu().slice(0, 3).every(item => item.disabled));
});

test('pulling down refreshes the displayed Bot only when online', () => {
  const requests = [];
  const page = pageFixture({ onRefresh: (...args) => requests.push(args) });
  all(page, 'Refresh')[0].onRefreshing[0]();
  page.store.isHostConnected = () => false;
  all(page, 'Refresh')[0].onRefreshing[0]();
  assert.deepEqual(requests, [['b', 'same']]);
});

test('the Workspace setting opens its own access row while Files opens the space panel', () => {
  const events = [];
  const page = pageFixture({
    onOpenSettings: (...args) => events.push(['settings', ...args]),
    onOpenPanel: (...args) => events.push(['panel', ...args]),
  });
  press(page, 'Workspace');
  press(page, 'Files');
  assert.deepEqual(events, [['settings', 'b', 'same', 'access', 'workspace'], ['panel', 'b', 'same', 'space']]);
});

test('the full page keeps the profile, panels and settings in order in both languages at large sizes', () => {
  const page = pageFixture();
  const en = textOn(page);
  assert.match(en, /Maple @maps .*Laptop .*Plan routes\. .*Tasks/);
  assert.match(en, /Tasks 1 working .*Memory 5 · 1 to check .*Files 2/);
  assert.match(en, /Who it is .*Identity Role, 2 lines .*Agent Atlas · high .*What it can touch/);
  assert.match(en, /Workspace 4.0 KB .*Who can give it work .*Channels Off, private .*Webhooks 1 .*Routines 1 on/);
  assert.match(en, /Other Bots Private .*Guardrails .*How it runs .*Notifications 3 on .*Limits 2 set .*Home computer Laptop/);
  page.language = 'zh-CN';
  page.isDark = true;
  page.palette = DARK_PALETTE;
  page.textSizeIndex = 5;
  const zh = textOn(page);
  assert.deepEqual(page.menu().slice(0, 2).map(item => item.name), ['新对话', '派活给它']);
  assert.match(zh, /任务 1 个执行中 .*记忆 5 · 1 待核对 .*文件 2/);
  assert.match(zh, /它是谁 .*它能动什么 .*谁能给它派活 .*怎么跑 .*限额 已设 2 项/);
  const name = textNodes(page).find(node => node.text === 'Maple');
  assert.equal(name.set.fontSize[0], scope.TypeSize.tabTitle * 2);
  assert.ok(textNodes(page).every(node => !node.set.maxLines));
  page.store.bots = [{ ...bot, activeCount: 0, status: 'idle' }];
  assert.match(textOn(page), /任务 今天 1 条/);
  page.store.bots = [{ ...bot, needsYouCount: 3 }];
  assert.match(textOn(page), /任务 3 个等你/);
  page.language = 'en';
  assert.match(textOn(page), /Tasks 3 need you/);
  page.store.bots = [{ ...bot, needsYouCount: 1 }];
  assert.match(textOn(page), /Tasks 1 needs you/);
});

test('actions use the displayed computer and Bot, including the existing authorization and files pages', () => {
  const events = [];
  const capture = key => (...args) => events.push([key, ...args]);
  const page = pageFixture({
    onNewChat: capture('chat'), onDispatch: capture('job'), onOpenPanel: capture('panel'),
    onOpenSettings: capture('settings'), onOpenHub: capture('hub'), onSetPaused: capture('pause'),
    onOpenPausedCalls: capture('calls'),
  });
  for (const action of page.menu().slice(0, 2)) action.action();
  for (const title of ['Tasks', 'Memory', 'Files', 'Identity',
    'SSH Servers', 'Workspace', 'Channels', 'Limits']) press(page, title);
  page.menu().find(item => item.name === 'All chats').action();
  page.menu().find(item => item.name === 'Pause').action();
  assert.deepEqual(events, [
    ['chat'], ['job'], ['panel', 'tasks'], ['panel', 'memory'], ['panel', 'space'], ['settings', 'brain', 'identity'],
    ['settings', 'access', 'servers'], ['settings', 'access', 'workspace'], ['settings', 'triggers', 'channels'],
    ['settings', 'system', 'limits'], ['hub'], ['pause', true],
  ].map(([action, ...rest]) => [action, 'b', 'same', ...rest]));
  assert.equal(bot.paused, false);
  page.store.bots = [{ ...bot, paused: true, pausedCalls: [{}] }];
  press(page, 'calls turned away');
  assert.deepEqual(events.at(-1), ['calls', 'b', 'same']);
  assert.deepEqual(page.menu().slice(0, 2).map(item => item.disabled), [false, true]);
  page.menu().find(item => item.name === 'Resume').action();
  assert.deepEqual(events.at(-1), ['pause', 'b', 'same', false]);
  assert.equal(page.store.selectedHostId, 'a');
});

test('a paused Bot can open a chat but cannot take a job until resumed', () => {
  for (const language of ['en', 'zh-CN']) {
    const events = [];
    const page = pageFixture({ language, onNewChat: (...args) => events.push(['chat', ...args]),
      onDispatch: (...args) => events.push(['job', ...args]) });
    textOn(page);
    const previousJob = page.menu()[1];
    page.store.bots = [{ ...bot, paused: true }];
    textOn(page);
    const [chat, job] = page.menu();
    assert.equal(chat.name, language === 'en' ? 'New chat' : '新对话');
    assert.equal(chat.disabled, false);
    assert.equal(job.disabled, true);
    previousJob.action();
    job.action();
    chat.action();
    assert.deepEqual(events, [['chat', 'b', 'same']]);
    page.store.isHostConnected = () => false;
    textOn(page);
    assert.ok(page.menu().slice(0, 2).every(item => item.disabled));
    chat.action();
    page.store.isHostConnected = () => true;
    page.store.bots = [bot];
    textOn(page);
    const resumed = page.menu()[1];
    assert.equal(resumed.disabled, false);
    resumed.action();
    assert.deepEqual(events, [['chat', 'b', 'same'], ['job', 'b', 'same']]);
  }
});

test('moving between two computers updates old-host actions and removes stale files on the same page', () => {
  const page = pageFixture();
  assert.match(textOn(page), /Maple .*Workspace 4.0 KB/);
  page.hostId = 'a';
  assert.match(textOn(page), /Couldn’t read Bot details Ash .*Desk/);
  assert.deepEqual(page.menu().filter(item => /New chat|Give it a job/.test(item.name)).map(item => item.name), ['New chat']);
  assert.doesNotMatch(textOn(page), /Maple|4.0 KB|Give it a job|Files 2/);
  page.store.isHostConnected = () => false;
  assert.match(textOn(page), /Offline · Desk/);
  assert.ok(page.menu().find(item => item.name === 'New chat').disabled);
  page.hostId = 'b';
  page.store.isHostConnected = () => true;
  page.readings = [{ ...reads[1], missing: ['sshVault.get', 'bots.channelsList', 'bots.setPaused'] }];
  assert.match(textOn(page), /Maple/);
  assert.ok(!page.menu().find(item => item.name === 'Give it a job').disabled);
  assert.doesNotMatch(textOn(page), /SSH Servers|Channels|Pause and delete/);
  assert.equal(page.store.selectedHostId, 'a');
});

test('memory review failures and confirmed counts replace the stale cached count', () => {
  const page = pageFixture({ readings: [{ hostId: 'b', botId: 'same', phase: 'ready', reviews: 3 }] });
  assert.match(textOn(page), /3 to check/);
  page.readings = [{ hostId: 'b', botId: 'same', phase: 'ready', reviews: 0 }];
  assert.doesNotMatch(textOn(page), /to check/);
  page.readings = [{ hostId: 'b', botId: 'same', phase: 'failed', reviewsFailed: true }];
  assert.match(textOn(page), /Couldn’t read pending memories/);
  assert.doesNotMatch(textOn(page), /1 to check/);
});

test('old chat and menu controls do not follow a target or connection change', () => {
  const events = [];
  const page = pageFixture({ onNewChat: () => events.push('chat'), onSetPaused: () => events.push('pause') });
  const chat = page.menu().find(item => item.name === 'New chat').action;
  const pause = page.menu().find(item => item.name === 'Pause').action;
  page.actionEpoch++;
  chat();
  pause();
  page.hostId = 'a';
  textOn(page);
  chat();
  pause();
  assert.deepEqual(events, []);
});


test('private Bot details list only active 1:1 direct channels with only you, else Off, private', () => {
  const tgDirect = {
    hostId: 'b', channelKey: 'plugin:tg:bot', pluginId: 'tg', pluginTitle: 'Telegram', channelId: 'bot',
    title: { en: 'Telegram', 'zh-CN': 'Telegram' }, shortLabel: 'TG',
    capabilities: { direct: true, group: true }, mode: 'connections', state: 'connected',
    connections: [{ id: 'c1', botId: 'same', active: true, state: 'connected', conflict: false, fields: {}, set: [], owners: [] }],
  };
  const fsDirect = {
    hostId: 'b', channelKey: 'plugin:fs:bot', pluginId: 'fs', pluginTitle: 'Feishu', channelId: 'bot',
    title: { en: 'Feishu', 'zh-CN': '飞书' }, shortLabel: 'FS',
    capabilities: { direct: true, group: true }, mode: 'connections', state: 'connected',
    connections: [{ id: 'c2', botId: 'same', active: true, state: 'connected', conflict: false, fields: {}, set: [], owners: [] }],
  };
  const ghNoDirect = {
    hostId: 'b', channelKey: 'plugin:gh:issues', pluginId: 'gh', pluginTitle: 'GitHub', channelId: 'issues',
    title: { en: 'GitHub', 'zh-CN': 'GitHub' }, shortLabel: 'GH',
    capabilities: { direct: false, group: true }, mode: 'connections', state: 'connected',
    connections: [{ id: 'c3', botId: 'same', active: true, state: 'connected', conflict: false, fields: {}, set: [], owners: [] }],
  };
  const sharedCh = {
    hostId: 'b', channelKey: 'plugin:slack:shared', pluginId: 'slack', pluginTitle: 'Slack', channelId: 'shared',
    title: { en: 'Slack', 'zh-CN': 'Slack' }, shortLabel: 'SL',
    capabilities: { direct: true, group: true }, mode: 'shared', state: 'connected',
  };
  const privateWithChannels = {
    ...bot,
    channels: {
      'plugin:tg:bot': { enabled: true },
      'plugin:fs:bot': { enabled: true },
      'plugin:gh:issues': { enabled: true },
      'plugin:slack:shared': { enabled: true },
    },
  };

  // Single private-chat channel
  const pageOne = pageFixture();
  pageOne.store.bots = [bots[0], { ...privateWithChannels, channels: { 'plugin:tg:bot': { enabled: true }, 'plugin:gh:issues': { enabled: true }, 'plugin:slack:shared': { enabled: true } } }];
  pageOne.store.channelsForHost = () => [tgDirect, ghNoDirect, sharedCh];
  pageOne.update();
  assert.match(textOn(pageOne), /Channels Telegram · only you/);
  pageOne.language = 'zh-CN';
  assert.match(textOn(pageOne), /渠道 Telegram · 只听你的/);

  // Two private-chat channels
  const pageTwo = pageFixture();
  pageTwo.store.bots = [bots[0], privateWithChannels];
  pageTwo.store.channelsForHost = () => [tgDirect, fsDirect, ghNoDirect, sharedCh];
  pageTwo.update();
  assert.match(textOn(pageTwo), /Channels Telegram, Feishu · only you/);
  pageTwo.language = 'zh-CN';
  assert.match(textOn(pageTwo), /渠道 Telegram、飞书 · 只听你的/);

  // Only non-direct or shared channels enabled -> still Off, private
  const pageNone = pageFixture();
  pageNone.store.bots = [bots[0], { ...privateWithChannels, channels: { 'plugin:gh:issues': { enabled: true }, 'plugin:slack:shared': { enabled: true } } }];
  pageNone.store.channelsForHost = () => [ghNoDirect, sharedCh];
  pageNone.update();
  assert.match(textOn(pageNone), /Channels Off, private/);
  pageNone.language = 'zh-CN';
  assert.match(textOn(pageNone), /渠道 已关闭，私密/);
});
