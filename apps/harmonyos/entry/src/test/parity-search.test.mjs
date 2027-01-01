import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as catalog from '../main/ets/state/SearchCatalog.ts';
import { ConversationLookup } from '../main/ets/state/ConversationLookup.ts';
import { rawSessionId } from '../main/ets/state/DeviceCache.ts';
import { voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuSearchModel.ts';
import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { homeListWords } from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { searchWords } from '../main/ets/yuyu/parity/YuyuSearchText.ts';

const host = id => ({ id, name: 'Computer ' + id, signal: 'connected', terminalAllowed: true });
const session = (id, title, updatedAt = 1) => ({
  hostId: id, id: id + '/one', title, projectPath: '/app', projectName: 'App', updatedAt,
  agentId: 'codex', agentName: 'Codex',
});
const bot = {
  hostId: 'a', id: 'fish', name: 'Coral', handle: 'reef', updatedAt: 2, mainSessionId: 'main',
  chats: [{ id: 'extra', sessionId: 'other', archived: false }], avatar: {},
};
const hit = (id, entryId = 'line') => ({ sessionId: id, entryId, snippet: 'needle', matches: 1, pos: 7 });
const data = () => ({
  hosts: [host('a'), host('b')], sessions: [session('a', 'Alpha'), session('b', 'Beta', 3)],
  bots: [bot], projects: [{ hostId: 'b', path: '/empty', name: 'Orchard' }],
  artifacts: [{ hostId: 'a', id: 'doc', title: 'Needle notes', project: '/app', updatedAt: 2 }],
  routines: [{ hostId: 'b', id: 'run', name: 'Needle alarm', prompt: '' }], settings: [],
  reads: [], selectedHostId: 'a',
});
const find = (input, query, options = {}) => model.searchPage(model.searchIndex(input), {
  query, scope: 'all', replies: [], opened: [], limit: 24, ...options,
});
const rows = (result, scope) => result.groups.find(g => g.scope === scope)?.rows ?? [];

test('a real miss is distinct from loading, failure and offline, even with results elsewhere', () => {
  const input = data();
  assert.equal(find(input, 'missing').state, 'empty');
  for (const state of ['loading', 'failed', 'offline', 'indexing']) {
    const replies = [{ hostId: 'a', state, hits: [] }];
    assert.equal(find(input, 'missing', { replies }).state, state);
    const result = find(input, 'beta', { replies });
    assert.equal(result.state, 'results');
    assert.deepEqual(result.notices.map(n => n.name), ['Computer a']);
    assert.equal(rows(result, 'sessions')[0].id, 'b/one');
  }
  assert.equal(input.selectedHostId, 'a');
});

test('Bot names and handles win over messages, while conversations keep the exact chat and entry', () => {
  const input = data();
  for (const [id, chatId] of [['a/main', 'main'], ['a/other', 'extra']]) {
    const replies = [{ hostId: 'a', state: 'ready', hits: [hit(id), hit('a/one'), hit('b/one')] }];
    const result = find(input, 'needle', { replies });
    assert.equal(rows(result, 'bots')[0].chatId, chatId);
    assert.equal(rows(result, 'bots')[0].hit.entryId, 'line');
    assert.deepEqual(rows(result, 'sessions').map(r => r.id), ['a/one']);
    assert.equal(rows(find(input, 'coral', { replies }), 'bots')[0].hit, undefined);
    assert.equal(rows(find(input, 'reef'), 'bots')[0].id, 'fish');
    assert.equal(rows(find(input, 'needle', { replies, scope: 'conversations' }), 'conversations').length, 2);
  }
});

test('project drill-down is local and includes projects with no sessions, Library splits by kind', () => {
  const input = data();
  assert.equal(rows(find(input, 'orchard'), 'projects')[0].id, '/empty');
  const project = { hostId: 'b', path: '/app', name: 'App' };
  assert.deepEqual(rows(find(input, '', { project }), 'sessions').map(r => r.id), ['b/one']);
  assert.equal(input.selectedHostId, 'a');
  assert.deepEqual(rows(find(input, 'needle'), 'library').map(r => r.kind), ['artifact', 'routine']);
  for (const scope of ['artifacts', 'routines']) {
    assert.equal(rows(find(input, 'needle', { scope }), scope).length, 1);
  }
  input.reads = [{ hostId: 'b', routines: 'unsupported' }];
  assert.deepEqual(rows(find(input, 'needle'), 'library').map(r => r.kind), ['artifact']);
  assert.ok(!find(input, 'needle').chips.some(c => c.scope === 'routines'));
});

test('routine times change in recents without changing the open key or inventing a run', () => {
  const input = data();
  const job = input.routines[0];
  job.nextRunAt = 1700000000000;
  const [row] = rows(find(input, 'alarm', { scope: 'routines' }), 'routines');
  assert.equal(row.time, job.nextRunAt);
  const opened = [model.openKey(row)];
  job.nextRunAt += 60000;
  assert.equal(find(input, '', { opened }).recent[0].time, job.nextRunAt);
  for (const value of [undefined, null, 'invalid', -1, 0, NaN, 1e20]) {
    job.nextRunAt = value;
    assert.equal(find(input, '', { opened }).recent[0].time, undefined);
  }
});

test('All previews five, recents use live titles and ignore removed computers', () => {
  const input = data();
  input.sessions = Array.from({ length: 9 }, (_, n) => ({ ...session('a', 'Result ' + n, n), id: 'a/' + n }));
  assert.equal(rows(find(input, 'result'), 'sessions').length, 5);
  assert.equal(rows(find(input, 'result', { scope: 'sessions' }), 'sessions').length, 9);
  assert.equal(find(input, '').recent.length, 4);
  const opened = rows(find(input, 'result'), 'sessions').map(model.openKey);
  input.sessions[8].title = 'Renamed';
  assert.equal(find(input, '', { opened }).recent[0].title, 'Renamed');
  input.hosts.shift();
  assert.deepEqual(find(input, '', { opened }).recent, []);
});

const { stringsFor } = load('theme/Strings.ets');
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
const ui = { ...metrics, ...load('theme/Typography.ets') };
const labels = Object.assign({}, ...[
  'BotV2', 'Project', 'ProvidersThemes', 'HostAdmin', 'Session', 'Marketplace', 'TerminalDevices',
  'WorkbenchSwarm', 'Routine',
].map(name => load('theme/' + name + 'Strings.ets', kit)));

function show(input, props = {}) {
  const backSteps = new BackSteps();
  const { YuyuSearchPage } = load('yuyu/parity/YuyuSearchPage.ets', {
    ...load('components/DeviceNameDialog.ets', { ...ui, resolveEffectiveDeviceName: (name, def) => name || def }),
    ...load('yuyu/parity/YuyuSettingsGuard.ets', {
      accountSession: { sessionGeneration: 1 }, accountScopeKey: () => store.version,
      securityLock: { isLocked: false, lockCount: 0 },
    }),
    ...load('components/PopMenu.ets', { ...ui, ...motion, ...place, backSteps, glassOptions: () => ({}), withAlpha: c => c }),
    ...kit, computersWords, partsWords, ...catalog, ...model, ...labels, ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')), ...ui, ...load('components/GlassParts.ets', ui),
    ConversationLookup, rawSessionId, voiceText, homeListWords, searchWords, backSteps, TEAM_INSTANCES: false,
    PersistentStorage: { persistProp() {} }, emptyInstanceSnapshot: () => ({}),
    SearchController: class { stopEditing() {} }, HostCallError: class extends Error {},
  });
  const store = {
    ...input, artifactLoading: [], artifactFailures: [], failedListHosts: [], unreadableHostIds: [],
    hostAgentsByHost: {}, hostUpdateSupportedByHost: {}, threads: {}, textSizeIndex: 2,
    hostSignal: h => h.signal, hostOnline: id => input.hosts.find(h => h.id === id)?.signal === 'connected',
    hostPairingKey: id => id, hostConnectionGeneration: () => 1,
    projectsForHost: id => input.projects.filter(p => p.hostId === id), projectIconFor() {}, projectIsRepo: () => false,
    refreshArtifacts: async () => {}, searchRoutines: async id => input.routines.filter(r => r.hostId === id),
    searchConversations: async () => ({ indexing: false, hits: [] }), ...props.store,
  };
  const page = open(YuyuSearchPage, {
    strings: stringsFor('en'), palette: LIGHT_PALETTE,
    instance: { initialized: true, policy: { allowPublicMarketplace: true } }, ...props, store,
  });
  return { page, backSteps, store };
}

const type = (page, text) => all(page, 'Search')[0].onChange[0](text);
const press = (page, label) => {
  const button = controls(page).find(c => c.label.includes(label));
  assert.ok(button, label + ' in ' + textOn(page));
  button.press();
};
const settle = () => new Promise(resolve => setImmediate(resolve));

test('empty and full pages redraw in both languages, palettes and the largest type size', async () => {
  for (const full of [false, true]) {
    const input = data();
    if (!full) input.hosts = [];
    const { page, store } = show(input);
    await settle();
    assert.match(textOn(page), /Cancel/);
    assert.equal(textOn(page).includes('Beta'), full);
    assert.equal(textOn(page).includes('Marketplace'), full);
    page.strings = stringsFor('zh-CN');
    store.textSizeIndex = 6;
    page.palette = DARK_PALETTE;
    page.isDark = true;
    page.instance = { initialized: true, policy: { allowPublicMarketplace: false } };
    assert.match(textOn(page), /取消/);
    assert.doesNotMatch(textOn(page), /市场|Marketplace/);
    type(page, 'needle');
    if (full) {
      assert.match(textOn(page), /资料库/);
      assert.match(textOn(page), /定时任务/);
    } else assert.match(textOn(page), /没有找到/);
    page.aboutToDisappear();
  }
});

function historyPage(onOpenSession) {
  const getUIContext = () => ({
    getComponentUtils: () => ({ getRectangleById: id => ({
      windowOffset: { x: 0, y: id === 'search-stage' ? 0 : 300 },
      size: { width: 390, height: id === 'search-stage' ? 760 : 44 },
    }) }),
    getFocusController: () => ({ requestFocus() {} }),
    getMeasureUtils: () => ({ measureTextSize: () => ({ width: 80 }) }), px2vp: n => n,
    createAnimator: () => ({ cancel() {}, play() { this.onFinish(); } }),
  });
  return show(data(), { history: JSON.stringify(['Build', 'Review']), onOpenSession, getUIContext });
}

test('long pressing a recent search removes only that query without opening it', async () => {
  const { page } = historyPage();
  await settle();
  controls(page).find(row => row.label === 'Build').hold();
  const remove = labels.providersThemesStrings('en').remove;
  all(page, 'Row').find(row => row.accessibilityText?.[0] === remove).onClick[0]();
  assert.deepEqual(JSON.parse(page.history), ['Review']);
  assert.equal(page.query, '');
  page.aboutToDisappear();
});

test('dismissing a recent search menu consumes the tap above a session', async () => {
  const opened = [];
  const { page, backSteps } = historyPage(id => opened.push(id));
  await settle();
  const session = controls(page).find(row => row.label.includes('Beta'));
  assert.ok(session);
  const history = controls(page).find(row => row.label === 'Build');
  assert.equal(typeof history.hold, 'function');
  history.hold();
  const outside = all(page, 'Column').find(node => node.accessibilityText?.[0] === partsWords('en').closeMenu);
  assert.equal(outside.width[0], '100%');
  assert.equal(outside.height[0], '100%');
  assert.equal(backSteps.covered, true);
  session.press();
  outside.onClick[0]();
  textOn(page);
  assert.equal(backSteps.covered, false);
  assert.deepEqual(opened, []);
  assert.equal(page.query, '');
  assert.deepEqual(JSON.parse(page.history), ['Build', 'Review']);
  press(page, 'Beta');
  assert.deepEqual(opened, ['b/one']);
  page.aboutToDisappear();
});

test('tapping a project opens the matching computer and path even without sessions', async () => {
  const calls = [];
  const { page } = show(data(), { onOpenProject: (...args) => calls.push(args) });
  await settle();
  type(page, 'Orchard');
  press(page, '/empty');
  assert.deepEqual(calls, [['b', '/empty']]);
  assert.equal(page.project, undefined);
  assert.equal(page.query, 'Orchard');
});

test('drilling in and going back preserves the query, selection and search history', async () => {
  const opened = [];
  const { page, store, backSteps } = show(data(), { onOpenSession: id => opened.push(id) });
  await settle();
  type(page, '/app');
  press(page, 'search');
  assert.equal(page.project.hostId, 'a');
  assert.match(textOn(page), /Alpha/);
  assert.doesNotMatch(textOn(page), /Beta/);
  assert.equal(backSteps.back(), true);
  assert.equal(page.query, '/app');
  type(page, 'Beta');
  press(page, 'Beta');
  assert.deepEqual(opened, ['b/one']);
  type(page, '');
  assert.match(textOn(page), /Recent searches/);
  assert.doesNotMatch(textOn(page), /Alpha/);
  press(page, 'Clear');
  assert.equal(page.history, '[]');
  assert.equal(store.selectedHostId, 'a');
  page.aboutToDisappear();
});

test('a host message ordinal never becomes a character offset when opening a conversation', async () => {
  const opened = [];
  const { page } = show(data(), { onOpenSession: (...args) => opened.push(args) });
  await settle();
  for (const pos of [0, 23]) {
    const match = { ...hit('b/one', 'line-' + pos), pos };
    const result = find(data(), 'needle', { replies: [{ hostId: 'b', state: 'ready', hits: [match] }] });
    page.choose(rows(result, 'sessions')[0]);
  }
  assert.deepEqual(opened, [['b/one', 'line-0'], ['b/one', 'line-23']]);
  page.aboutToDisappear();
});

test('late searches never replace newer Bot chat targets or an empty query', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = new Map();
  const opened = [];
  const { page } = show(data(), {
    store: { searchConversations: (id, query) => new Promise(resolve => requests.set(id + query, resolve)) },
    onOpenBotChat: (...args) => opened.push(args),
  });
  await settle();
  type(page, 'x');
  t.mock.timers.tick(120);
  assert.equal(requests.size, 0);
  for (const query of ['old', 'new']) {
    type(page, query);
    t.mock.timers.tick(120);
  }
  requests.get('anew')({ hits: [hit('a/other', 'new')], indexing: true });
  requests.get('aold')({ hits: [hit('a/main', 'old')] });
  await settle();
  assert.match(textOn(page), /Computer a.*Indexing/);
  press(page, 'Coral');
  assert.deepEqual(opened, [['a', 'fish', 'extra', hit('a/other', 'new')]]);
  type(page, '');
  requests.get('bnew')({ hits: [hit('b/one')] });
  await settle();
  assert.equal(page.display.groups.length, 0);
  page.aboutToDisappear();
});

test('older and offline computers use saved conversations and do not offer missing requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const input = data();
  input.hosts[1].signal = 'offline';
  const calls = [];
  const { page } = show(input, {
    reads: [{ hostId: 'a', routines: 'unsupported', destinations: ['archived'] }],
    store: {
      searchRoutines: async id => { calls.push('routine ' + id); return []; },
      searchConversations: async id => { calls.push(id); throw new Error('unknown_method'); },
      deviceCache: {
        notes: async () => new Map([['one', {}]]),
        thread: id => ({ thread: { entries: [{ id: 'saved', kind: 'user', text: 'Saved from ' + id }] } }),
      },
    },
  });
  for (const query of ['saved', 'from']) {
    type(page, query);
    t.mock.timers.tick(120);
    await settle();
    assert.equal(rows(page.display, 'sessions').length, 2);
    assert.match(textOn(page), /Computer b.*Offline/);
    assert.doesNotMatch(textOn(page), /retry|No results/);
  }
  assert.deepEqual(calls, ['a']);
  type(page, 'Terminal');
  assert.deepEqual(rows(page.display, 'settings').map(row => row.hostId), ['b']);
  page.aboutToDisappear();
});

test('agent aliases find renamed instances and open the matching computer setting', async () => {
  const chosen = [];
  const { page } = show(data(), {
    store: { hostAgentsByHost: { a: [
      { id: 'custom', harnessId: 'trae', name: 'Ocean' },
      { id: 'doubao~two', name: 'River' },
      { id: 'codex', name: 'Third' },
    ] } },
    onHostSettings: (...args) => chosen.push(args),
  });
  await settle();
  type(page, '字节');
  assert.deepEqual(rows(page.display, 'settings').map(row => row.agentId), ['custom', 'doubao~two']);
  type(page, 'ByteDance Computer custom');
  assert.deepEqual(rows(page.display, 'settings').map(row => row.agentId), ['custom']);
  type(page, 'ByteDance ocean');
  press(page, 'Ocean');
  assert.deepEqual(chosen, [['a', 'agents', 'custom']]);
  page.aboutToDisappear();
});

test('home session limits have a dedicated result leading to Appearance in both languages', async () => {
  const chosen = [];
  const { page } = show(data(), { onSettings: id => chosen.push(id) });
  await settle();
  for (const [lang, query, title] of [['en', 'show at most', 'Sessions on Home'], ['zh-CN', '收短后显示', '首页的会话']]) {
    page.strings = stringsFor(lang);
    type(page, query);
    assert.deepEqual(rows(page.display, 'settings').map(row => row.title), [title, page.strings.settingsAppearance]);
    press(page, title);
  }
  assert.deepEqual(chosen, ['appearance', 'appearance']);
  page.aboutToDisappear();
});

test('host settings forward the matching agent, language changes and disabled terminal stay local', async () => {
  const chosen = [];
  const { page, store } = show(data(), {
    store: { hostAgentsByHost: { a: [{ id: 'one', name: 'Ocean' }, { id: 'two', name: 'Ocean two' }] } },
    onHostSettings: (...args) => chosen.push(args),
  });
  await settle();
  type(page, 'Ocean');
  press(page, 'two');
  assert.deepEqual(chosen, [['a', 'agents', 'two']]);
  page.strings = stringsFor('zh-CN');
  type(page, '已归档');
  assert.match(textOn(page), /已归档/);
  store.hosts = store.hosts.map(h => ({ ...h, terminalAllowed: false }));
  type(page, '终端');
  assert.equal(rows(page.display, 'settings').length, 0);
  page.aboutToDisappear();
});

test('archive opens from project results with the exact host and path, keeping the search underneath', async () => {
  const calls = [];
  const { page, backSteps } = show(data(), { onOpenArchived: (...args) => calls.push(args) });
  await settle();
  type(page, '/app');
  press(page, 'search');
  type(page, 'Alpha');
  press(page, 'archive');
  assert.deepEqual(calls, [['a', '/app']]);
  assert.equal(page.query, 'Alpha');
  assert.equal(page.project.hostId, 'a');
  assert.equal(backSteps.back(), true);
  assert.equal(page.query, '/app');
  page.aboutToDisappear();
});

test('search opens the sound and license pages directly in either language', async () => {
  for (const [lang, sound, licenses] of [['zh-CN', '通知声音', '开源许可'], ['en', 'Notification sounds', 'Open source licenses']]) {
    const chosen = [];
    const { page } = show(data(), { strings: stringsFor(lang), onSettings: id => chosen.push(id) });
    await settle();
    type(page, sound);
    press(page, sound.split(' ').at(-1));
    type(page, licenses);
    press(page, licenses.split(' ').at(-1));
    assert.deepEqual(chosen, ['notificationSounds', 'licenses']);
    page.aboutToDisappear();
  }
});

test('Search saves the name already typed when a computer disconnects', async () => {
  const saved = [];
  let generation = 1;
  const { page, store } = show(data(), { strings: stringsFor('zh-CN'), store: {
    hostConnectionGeneration: () => generation, defaultDeviceName: () => 'Phone',
    setChosenDeviceName: value => saved.push(value), showToast() {},
  } });
  await settle();
  type(page, '改名');
  press(page, '改名');
  all(page, 'TextInput')[0].onChange[0]('New name');
  store.hosts[0].signal = 'disconnected';
  generation++;
  controls(page).find(c => c.label === page.strings.actionSave).press();
  assert.deepEqual(saved, ['New name']);
  assert.equal(all(page, 'TextInput').length, 0);
  page.aboutToDisappear();
});

test('rename opens on Search, keeps the query and expires the previous save on a target change', async () => {
  const saved = [];
  const { page, store } = show(data(), { strings: stringsFor('zh-CN'), store: {
    version: 1, defaultDeviceName: () => 'Phone', setChosenDeviceName: value => saved.push(value), showToast() {},
  } });
  await settle();
  type(page, '改名');
  press(page, '改名');
  assert.equal(all(page, 'TextInput').length, 1);
  store.version++;
  controls(page).find(c => c.label === page.strings.actionSave).press();
  assert.deepEqual(saved, []);
  assert.match(textOn(page), /已失效/);
  controls(page).findLast(c => c.label === page.strings.actionCancel).press();
  assert.equal(all(page, 'TextInput').length, 0);
  assert.equal(page.query, '改名');
  type(page, '名称');
  press(page, '改名');
  all(page, 'TextInput')[0].onChange[0]('New name');
  controls(page).find(c => c.label === page.strings.actionSave).press();
  assert.deepEqual(saved, ['New name']);
  assert.equal(all(page, 'TextInput').length, 0);
  page.aboutToDisappear();
});
