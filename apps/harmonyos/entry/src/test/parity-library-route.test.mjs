import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { openApp } from './app-store.mjs';
import { batchPlugin, marketBatchUpdates, skillUpdateParams } from '../main/ets/state/MarketplaceProtocol.ts';
import { parseMarketWireEvent } from '../main/ets/state/McpProtocol.ts';
import { parseTaskList } from '../main/ets/state/WorkflowProtocol.ts';
import * as model from '../main/ets/yuyu/parity/YuyuLibraryModel.ts';
import * as stopText from '../main/ets/yuyu/YuyuTaskStopText.ts';
import { marketControls } from '../main/ets/yuyu/YuyuMarketText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';

const theme = { ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }), ...load('theme/Typography.ets') };
const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
const { stringsFor } = load('theme/Strings.ets');
const tables = Object.assign({}, ...[
  'Artifact', 'BotV2', 'Project', 'Marketplace', 'HomeNewSession', 'ProvidersThemes', 'UsageFilter',
].map(name => load('theme/' + name + 'Strings.ets', kit)));
const { PopEntry } = load('components/PopMenu.ets', { ...theme, backSteps: new BackSteps() });
const parts = {
  marketControls,
  ...load('state/AppAlert.ets', { backSteps: new BackSteps(), securityLock: { lockCount: 0, snapshot: () => ({}) } }),
  ...kit, ...theme, ...tables, ...model, ...stopText, libraryWords, PopEntry, parseMarketWireEvent, parseTaskList,
  ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')),
  ...load('components/GlassParts.ets', theme), partsWords: () => ({ closeMenu: 'Close menu' }),
  emptyInstanceSnapshot: () => ({}), accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'instance',
  HostCallError: class extends Error {},
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const task = (hostId, title) => ({
  hostId, title, id: 't', status: 'running', workflowName: 'Build', projectPath: '/app', createdAt: 2, updatedAt: 3,
  steps: [{ id: 'step', state: 'running', name: 'Write' }],
});

function show(t, overrides = {}, props = {}, market = false) {
  const securityLock = { lockCount: 0, isLocked: false };
  const instance = { activeId: 'one', initialized: true, policy: { allowPublicMarketplace: market } };
  const events = new Set();
  const connections = new Set();
  const calls = [];
  const dialogs = [];
  const messages = [];
  const timers = new Set();
  const generation = { a: 1, b: 1, c: 1 };
  const listen = set => fn => { set.add(fn); return () => set.delete(fn); };
  const hosts = ['a', 'b', 'c'].map(id => ({ id, name: 'Mac ' + id, signal: id === 'c' ? 'offline' : 'connected' }));
  const store = {
    pairing: { active: false }, showToast: (message, _, action, icon) => messages.push({ message, icon }),
    hosts, selectedHostId: 'c', textSizeIndex: 2, unreadableHostIds: [], workflowOwner: () => 'owner',
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    hostConnectionGeneration: id => generation[id], hostOnline: id => store.hosts.find(h => h.id === id)?.signal === 'connected',
    tasks: [task('a', 'Ready task')], taskSessions: [], taskViewFor: () => undefined,
    agentDisplayName: (id, agent) => agent, projectsForHost: () => [],
    artifacts: [], artifactLoading: [], artifactFailures: [], hostPlugins: () => [], hostPluginsByHost: {},
    refreshArtifacts: async id => { calls.push(id + ':artifacts'); },
    requestHost: async (id, method) => {
      calls.push(id + ':' + method);
      if (method === 'tasks.list') throw new Error('list failed');
      return {};
    }, ...overrides,
  };
  const { YuyuLibraryPage } = load('yuyu/parity/YuyuLibraryPage.ets', {
    ...parts, cachedArtifactPreview: () => undefined, setInterval: fn => { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn),
  }, { instance });
  const { YuyuLibraryRoute } = load('yuyu/parity/YuyuLibraryRoute.ets', {
    ...parts, securityLock, emptySecuritySnapshot: () => ({ locked: false }),
    YuyuLibraryPage, ...load('yuyu/parity/YuyuCatalogHost.ets', parts),
    ...load('yuyu/parity/YuyuLibraryActions.ets', { ...parts, securityLock, marketBatchUpdates, batchPlugin, skillUpdateParams }),
  });
  const page = open(YuyuLibraryRoute, { store, palette: LIGHT_PALETTE, strings: stringsFor('en'), instance,
    getUIContext: () => ({ showAlertDialog: dialog => dialogs.push(dialog) }), ...props });
  const child = mountedComponent(page, YuyuLibraryPage);
  const close = () => { child.aboutToDisappear(); page.aboutToDisappear(); };
  t.after(close);
  return { page, child, store, securityLock, calls, events, connections, timers, close, messages, dialogs, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}

test('Library keeps one result next to loading, failed and offline computers and skips a forbidden market', async t => {
  const { page, child, calls, store } = show(t);
  assert.equal(child.page.tasks.notices.find(n => n.name === 'Mac b').state, 'loading');
  await tick();
  assert.match(textOn(page), /Ready task/);
  assert.match(textOn(page), /Mac b.*Could not read/);
  assert.match(textOn(page), /Mac c/);
  assert.equal(child.page.tasks.notices.find(n => n.name === 'Mac c').state, 'offline');
  assert.deepEqual(calls.sort(), ['a:artifacts', 'b:artifacts', 'b:tasks.list']);
  assert.equal(store.selectedHostId, 'c');
  assert.equal(child.page.market.state, 'hidden');
});

test('a retry only reads the failed task list and opens the new row on its own computer', async t => {
  const opened = [];
  const { page, store, calls } = show(t, {}, { onOpenTask: (...args) => opened.push(args) });
  await tick();
  store.requestHost = async (id, method) => { calls.push(id + ':' + method); return [task(id, 'Recovered')]; };
  controls(page).find(c => c.label === 'Retry').press();
  await tick();
  assert.doesNotMatch(textOn(page), /Could not read/);
  controls(page).find(c => c.label.includes('Recovered')).press();
  assert.deepEqual(opened, [['b', 't']]);
  assert.deepEqual(calls.sort(), ['a:artifacts', 'b:artifacts', 'b:tasks.list', 'b:tasks.list']);
});

test('late tasks after switching account and reconnecting cannot replace the latest read', async t => {
  const pending = [];
  const { page, store, reconnect } = show(t, { requestHost: () => new Promise(resolve => pending.push(resolve)) },
    { allTasks: true }, true);
  reconnect('b');
  store.workflowOwner = () => 'other';
  textOn(page);
  assert.equal(pending.length, 3);
  pending[2]([task('b', 'Newest')]);
  await tick();
  pending[1]([task('b', 'Old owner')]);
  pending[0]([task('b', 'Old connection')]);
  await tick();
  assert.match(textOn(page), /Newest/);
  assert.doesNotMatch(textOn(page), /Old owner|Old connection/);
});

test('only the visible mode reads data and closing releases the listeners and display timer', async t => {
  const { page, child, calls, events, connections, close, timers } = show(t, {}, { allTasks: true }, true);
  await tick();
  assert.deepEqual(calls, ['b:tasks.list']);
  assert.equal(events.size, 1);
  assert.equal(connections.size, 1);
  assert.equal(timers.size, 1);
  page.allTasks = false;
  textOn(page);
  await tick();
  assert.ok(calls.includes('a:market.skills'));
  assert.equal(calls.filter(s => s === 'a:artifacts').length, 1);
  for (const fn of events) fn('a', { type: 'plugins.changed' });
  await tick();
  assert.equal(calls.filter(s => s === 'a:market.skills').length, 2);
  page.instance.policy = { allowPublicMarketplace: false };
  textOn(page);
  assert.equal(child.page.market.state, 'hidden');
  const count = calls.length;
  for (const fn of events) fn('b', { type: 'plugins.changed' });
  assert.equal(calls.length, count);
  close();
  assert.equal(events.size + connections.size + timers.size, 0);
});

test('installed MCP warnings and library notes relocalize the same check but preserve host messages', t => {
  const { child } = show(t);
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', { ...parts, yuyuUiCopy });
  const market = Object.create(SearchMarketplace.struct.prototype);
  const spec = { type: 'http', url: 'https://example.org/mcp' };
  const check = { state: 'error', reason: 'http', status: 403 };
  const summary = kit.buildInstalledSummary({
    settings: { marketplace: { mcp: ['failed', 'custom'].map(id => ({ id, name: id, spec })) } },
    mcpChecks: { failed: check, custom: check },
    connections: { custom: { state: 'error', message: 'TLS handshake failed' } },
  });
  for (const [language, status] of [['en', 'example.org returned HTTP 403'], ['zh-CN', 'example.org 返回 HTTP 403']]) {
    child.strings = market.strings = stringsFor(language);
    for (const [id, expected] of [['failed', status], ['custom', 'TLS handshake failed']]) {
      const item = summary.items.find(i => i.id === id);
      assert.equal(market.attentionTagText(item), expected);
      assert.equal(child.marketNote({ item }), expected);
    }
  }
});

test('batch choices agree with the installed page for revisions, holds, external and built-in items and Skills', () => {
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', { ...parts, marketBatchUpdates });
  const item = (id, extra = {}) => ({ kind: 'plugin', id, status: 'update_available', availableUpdateRevision: '2', ...extra });
  const items = [item('good'), item('hold'), item('stale'), item('missing'), item('builtin', { builtIn: true }),
    item('external', { external: true }), item('error'),
    item('skill', { kind: 'skill', sourceLabel: 'catalog', status: 'installed' }),
    item('marked', { kind: 'skill', sourceLabel: 'kettu', listingId: 'marked', status: 'installed', hasUpdate: true }),
    item('no-params', { kind: 'skill', sourceLabel: 'kettu', hasUpdate: true }),
    item('status-only', { kind: 'skill', sourceLabel: 'catalog' }),
    item('flow', { kind: 'workflow', hasUpdate: true }), item('server', { kind: 'mcp', hasUpdate: true })];
  const plugins = items.filter(i => i.id !== 'missing').map(({ id }) => ({
    id, held: id === 'hold' ? {} : undefined, updateError: id === 'error' ? 'failed' : undefined,
    availableUpdate: { revision: id === 'stale' ? '3' : '2' },
  }));
  const skillUpdates = { skill: { hasUpdate: true } };
  const installedSummary = { items };
  const host = { id: 'a', signal: 'connected' };
  const market = Object.assign(Object.create(SearchMarketplace.struct.prototype), {
    store: { hosts: [host], hostPlugins: () => plugins }, effectiveHostId: () => 'a', installedSummary, skillUpdates,
    installedLoading: false, installedFailures: [],
  });
  const updates = model.libraryUpdates(installedSummary, plugins, skillUpdates);
  assert.deepEqual(updates, market.updatableItems());
  assert.deepEqual(updates.map(i => i.id), ['good', 'skill', 'marked']);
  market.installedFailures = ['skill'];
  assert.deepEqual(market.updatableItems().map(i => i.id), ['good']);
  market.installedFailures = ['plugin'];
  assert.deepEqual(market.updatableItems().map(i => i.id), ['skill', 'marked']);
  market.installedLoading = true;
  assert.deepEqual(market.updatableItems(), []);
  market.installedLoading = false;
  host.signal = 'offline';
  assert.deepEqual(market.updatableItems(), []);
});

test('the library checks names per host and keeps an unreadable key list out of setup reminders', async t => {
  let saved = { echo: ['KEY'] }, status = 'connected';
  const { page, child, events } = show(t, { requestHost: async (host, method) => {
    if (method === 'settings.get') return { marketplace: { mcp: [{ id: 'echo', name: 'Echo', on: true,
      spec: { type: 'http', url: 'https://example.org', headers: [{ name: 'KEY', input: true, required: true }] } }] } };
    if (method === 'market.keys') {
      if (host === 'b') throw new Error('unknown_method');
      return saved;
    }
    if (method === 'market.connections') return { echo: { state: status } };
    return [];
  } }, {}, true);
  const refresh = async () => {
    for (const emit of events) emit('a', { type: 'market.keysChanged', raw: {} });
    await tick();
    textOn(page);
  };
  await tick();
  textOn(page);
  const row = id => child.page.installed.find(g => g.hostId === id).rows.find(r => r.item.id === 'echo');
  assert.equal(row('a').item.status, 'running');
  assert.equal(row('a').item.isProblem, false);
  assert.equal(child.marketNote(row('b')), 'Not checked yet');
  assert.equal(row('b').item.isProblem, false);
  saved = {};
  await refresh();
  assert.equal(row('a').item.isProblem, true);
  assert.equal(child.marketAction(row('a').item), tables.marketplaceStrings('en').installedActionConfigure);
  saved = { echo: ['KEY'] };
  status = 'needs-reconnect';
  await refresh();
  assert.equal(row('a').item.status, 'needs_sign_in');
});

test('missing methods hide a section, failed marketplace reads never become empty installations', async t => {
  const { page, child } = show(t, { requestHost: async (id, method) => {
    if (id === 'a') throw new Error('unknown_method');
    if (method === 'market.skills') throw new Error('timeout');
    return [];
  } }, {}, true);
  await tick();
  textOn(page);
  assert.equal(child.reads.find(r => r.hostId === 'a').market, 'unsupported');
  assert.equal(child.reads.find(r => r.hostId === 'b').market, 'failed');
  assert.equal(child.page.market.state, 'failed');
});

const button = (page, name) => {
  const found = controls(page).find(c => c.label === name);
  assert.ok(found, name + ' in ' + textOn(page));
  return found.press;
};

test('both empty pages offer pairing once and ignore stale actions and an already open sheet', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  for (const allTasks of [false, true]) {
    let opened = 0;
    const { page, store } = show(t, { hosts: [], restoreHosts: async () => {},
      openPairingSheet() { ++opened; this.pairing.active = true; } }, { allTasks });
    await tick();
    const add = button(page, 'Add computer');
    add();
    now += 1000;
    add();
    assert.equal(opened, 1);
    await tick();
    store.pairing.active = false;
    store.workflowOwner = () => 'other';
    textOn(page);
    await tick();
    textOn(page);
    add();
    assert.equal(opened, 1);
    button(page, 'Add computer')();
    assert.equal(opened, 2);
  }
});

test('a declined pairing stays closed and can be requested again', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  let refused = 0;
  const { page, store } = show(t, { hosts: [], restoreHosts: async () => {}, openPairingSheet() { refused++; } });
  await tick();
  const add = button(page, 'Add computer');
  add();
  await tick();
  now += 100;
  add();
  assert.equal(refused, 1);
  assert.equal(store.pairing.active, false);
  now += 1000;
  add();
  assert.equal(refused, 2);
});

test('Continue explains a stopped step, and opens merge problems and pending limits in the task', async t => {
  const calls = [];
  const row = task('a', 'Blocked task');
  const { page, store } = show(t, { tasks: [row], retryTaskStep: async (...args) => calls.push(args.slice(0, 4)),
    taskViewFor: id => id === 'a' ?
      { summary: row, needs: [{ kind: 'stuck', stepId: 'step', detail: 'Step interrupted' }] } : undefined }, {
    allTasks: true, onOpenTask: (...args) => calls.push(args),
  });
  await tick();
  const resume = controls(page).find(c => c.label === 'Continue');
  resume.press();
  assert.match(textOn(page), /Step interrupted/);
  assert.equal(all(page, 'TextInput').length, 0);
  button(page, 'Retry step')();
  await tick();
  assert.doesNotMatch(textOn(page), /Retry step/);
  store.taskViewFor = () => ({ summary: row, needs: [{ kind: 'end_merge', stepId: 'step' }] });
  resume.press();
  store.taskViewFor = () => ({ summary: row, needs: [{ kind: 'blocked', stepId: 'step',
    blockedReason: { kind: 'limit', resetsAt: Date.now() + 60000 } }] });
  resume.press();
  assert.deepEqual(calls, [['a', 't', 'step', undefined], ['a', 't'], ['a', 't']]);
});

test('locking closes a retry and invalidates the queued note even when the same step reopens', async t => {
  const row = task('a', 'Blocked task');
  const pending = [];
  const { page, securityLock } = show(t, {
    tasks: [row], taskViewFor: () => ({ summary: row, needs: [{ kind: 'blocked', stepId: 'step', detail: 'Check files' }] }),
    retryTaskStep: (...args) => new Promise(resolve => pending.push({ current: args[4], resolve })),
  });
  await tick();
  button(page, 'Continue')();
  const input = all(page, 'TextInput')[0].onChange[0];
  input('Before lock');
  const submit = button(page, 'Retry step');
  submit();
  assert.equal(pending[0].current(), true);
  securityLock.lockCount++;
  page.security = { locked: true };
  textOn(page);
  page.security = { locked: false };
  assert.doesNotMatch(textOn(page), /Retry step/);
  button(page, 'Continue')();
  all(page, 'TextInput')[0].onChange[0]('After lock');
  input('stale input');
  submit();
  assert.equal(pending[0].current(), false);
  pending[0].resolve();
  await tick();
  assert.equal(page.note, 'After lock');
  assert.equal(pending.length, 1);
  button(page, 'Retry step')();
  assert.equal(pending[1].current(), true);
  securityLock.lockCount++;
  assert.equal(pending[1].current(), false);
  pending[1].resolve();
});

test('blocked retries trim the note, guard the send, and report one failure even on two taps', async t => {
  const row = task('a', 'Blocked task');
  const pending = [];
  const { page, store, messages, reconnect } = show(t, {
    tasks: [row], taskViewFor: () => ({ summary: row, needs: [{ kind: 'blocked', stepId: 'step', detail: 'Check files' }] }),
    retryTaskStep: (...args) => new Promise((resolve, reject) => pending.push({ args, resolve, reject })),
  });
  await tick();
  button(page, 'Continue')();
  assert.match(textOn(page), /Check files/);
  all(page, 'TextInput')[0].onChange[0]('  check output  ');
  const retry = button(page, 'Retry step');
  retry();
  retry();
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].args.slice(0, 4), ['a', 't', 'step', 'check output']);
  assert.equal(pending[0].args[4](), true);
  pending[0].reject(new Error('Cannot restart'));
  await tick();
  assert.deepEqual(messages, [{ message: 'Cannot restart', icon: 'alert' }]);
  button(page, 'Retry step')();
  reconnect('a');
  assert.equal(pending[1].args[4](), false);
  pending[1].reject(new Error('Old computer'));
  await tick();
  assert.doesNotMatch(textOn(page), /Retry step/);
  assert.equal(messages.length, 1);
  button(page, 'Continue')();
  const stale = button(page, 'Retry step');
  store.tasks = [];
  stale();
  assert.equal(pending.length, 2);
});

test('the library passes only matching updates and discards a response after leaving the market', async t => {
  const plugin = { id: 'good', name: 'Good', availableUpdate: { revision: '2' } };
  const held = { ...plugin, id: 'held', held: {} };
  const pending = [];
  const { page, child, events } = show(t, { hostPlugins: () => [plugin, held],
    requestHost: async (id, method) => {
      if (method === 'plugins.list' && id === 'a') return new Promise(resolve => pending.push(resolve));
      return [];
    } }, {}, true);
  const changed = () => { for (const fn of events) fn('a', { type: 'plugins.changed' }); };
  changed();
  pending[1]([plugin, held]);
  await tick();
  pending[0]([]);
  await tick();
  textOn(page);
  assert.deepEqual(child.page.updates.map(i => [i.hostId, i.item.id]), [['a', 'good']]);
  changed();
  textOn(page);
  assert.equal(child.reads.find(r => r.hostId === 'a').market, 'loading');
  assert.equal(child.reads.find(r => r.hostId === 'a').updates, undefined);
  assert.deepEqual(child.page.updates, []);
  page.allTasks = true;
  textOn(page);
  pending[2]([plugin]);
  await tick();
  textOn(page);
  assert.deepEqual(child.page.updates, []);
  assert.equal(child.reads.find(r => r.hostId === 'a').installed, undefined);
});

test('a live task list supersedes a fallback, even after the last task is removed', async t => {
  const { page, store } = show(t, {
    requestHost: async id => [task(id, 'Earlier task')],
  }, { allTasks: true });
  await tick();
  assert.match(textOn(page), /Earlier task/);
  store.tasks = [task('a', 'Ready task'), task('b', 'Current task')];
  assert.match(textOn(page), /Current task/);
  store.tasks = [task('a', 'Ready task')];
  assert.doesNotMatch(textOn(page), /Earlier task|Current task/);
});

test('an empty list of computers is not announced until restore finishes', async t => {
  let finish;
  const { page, child } = show(t, { hosts: [], restoreHosts: () => new Promise(resolve => { finish = resolve; }) });
  assert.equal(child.page.state, 'loading');
  finish();
  await tick();
  textOn(page);
  assert.equal(child.page.state, 'empty');
});

const offer = (id, name) => ({ id, name, revision: '1', availableUpdate: { revision: '2' } });
const catalogSkill = { id: 'docs:notes', name: 'Notes', version: '1', source: 'catalog' };
function marketPage(t, plugins, skills = {}) {
  const writes = [];
  const { store, ...screen } = show(t, {
    verifyPluginBatch: async () => undefined,
    hostPlugins: id => plugins[id] ?? [],
    async applyHostPluginUpdate(id, plugin, current) {
      writes.push([id, plugin.id]);
      assert.ok(current());
      plugins[id] = plugins[id].map(p => p.id === plugin.id ? { ...p, revision: '2', availableUpdate: undefined } : p);
    },
    async requestHost(id, method, params, cancel, current, mode) {
      if (method === 'plugins.list') return plugins[id] ?? [];
      if (method === 'settings.get') return { marketplace: { skills: skills[id] ?? [] } };
      if (method === 'market.checkSkillUpdates') return { updates: { 'docs:notes': { hasUpdate: true, latest: '2' } } };
      if (method === 'market.skillRepository' || method === 'market.addSkill') {
        writes.push([id, method, params, mode, current()]);
        return { ...catalogSkill, version: '2' };
      }
      return [];
    },
  }, {}, true);
  return { store, writes, ...screen };
}

test('Update all confirms the exact list per computer once and counts only verified updates', async t => {
  const plugins = { a: [offer('same', 'North')], b: [offer('same', 'South'), offer('held', 'Other')] };
  const { page, store, dialogs, messages, writes } = marketPage(t, plugins);
  const prompts = [];
  store.verifyPluginBatch = async hosts => { prompts.push(hosts); return id => hosts.includes(id); };
  await tick();
  const update = button(page, 'Update all');
  update();
  update();
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /Mac a.*North.*Mac b.*Other.*South/s);
  assert.deepEqual(writes, []);
  dialogs[0].primaryButton.action();
  assert.deepEqual(writes, []);
  button(page, 'Update all')();
  plugins.b[1].held = {};
  plugins.a.push(offer('new', 'New'));
  const apply = store.applyHostPluginUpdate;
  let reject;
  store.applyHostPluginUpdate = async (...args) => {
    if (args[0] === 'b') return apply(...args);
    writes.push([args[0], args[1].id]);
    await new Promise((_, fail) => { reject = fail; });
  };
  dialogs[1].secondaryButton.action();
  dialogs[1].secondaryButton.action();
  await tick();
  assert.match(textOn(page), /Updating/);
  update();
  assert.equal(dialogs.length, 2);
  assert.deepEqual(writes.sort(), [['a', 'same'], ['b', 'same']]);
  assert.deepEqual(prompts, [['a', 'b']]);
  reject(new Error('Unavailable'));
  await tick();
  assert.equal(messages.length, 1);
  assert.match(messages[0].message, /1 updated.*2/i);
  assert.doesNotMatch(textOn(page), /Updating/);
});

test('reconnection, changed revisions and an account switch invalidate a confirmation', async t => {
  const plugins = { a: [offer('one', 'North')], b: [offer('two', 'South')] };
  const { page, store, dialogs, messages, reconnect, writes } = marketPage(t, plugins);
  await tick();
  button(page, 'Update all')();
  reconnect('a');
  plugins.b[0].availableUpdate = { revision: '3' };
  dialogs[0].secondaryButton.action();
  await tick();
  assert.deepEqual(writes, []);
  assert.match(messages[0].message, /0 updated.*2/i);
  button(page, 'Update all')();
  store.workflowOwner = () => 'changed';
  dialogs[1].secondaryButton.action();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(messages.length, 1);
});

test('a catalog skill refreshes the repository before a non-replayed install', async t => {
  const { page, dialogs, messages, writes } = marketPage(t, {}, { a: [catalogSkill] });
  await tick();
  button(page, 'Update')();
  dialogs[0].secondaryButton.action();
  await tick();
  assert.deepEqual(writes[0].slice(0, 3), ['a', 'market.skillRepository', { id: 'docs', refresh: true }]);
  assert.deepEqual(writes[1].slice(0, 2), ['a', 'market.addSkill']);
  assert.deepEqual(writes[1].slice(3), ['noReplay', true]);
  assert.match(messages[0].message, /1 updated.*0/i);
});

test('a skill removed or disconnected during repository refresh is never installed', async t => {
  for (const disconnect of [false, true]) {
    const skills = { a: [catalogSkill] };
    const { page, store, dialogs, events, writes, reconnect, messages } = marketPage(t, {}, skills);
    const read = store.requestHost;
    let release;
    store.requestHost = (...args) => args[1] === 'market.skillRepository' ?
      new Promise(resolve => { release = resolve; }) : read(...args);
    await tick();
    button(page, 'Update')();
    dialogs[0].secondaryButton.action();
    await tick();
    if (disconnect) reconnect('a');
    else {
      skills.a = [];
      for (const event of events) event('a', { type: 'plugins.changed' });
    }
    await tick();
    release({});
    await tick();
    assert.deepEqual(writes, []);
    assert.match(messages[0].message, /0 updated.*1/i);
  }
});

test('a failed plugin does not stop the next one and an unchanged revision is not a success', async t => {
  const plugins = { a: [offer('one', 'One'), offer('two', 'Two'), offer('three', 'Three')] };
  const { page, store, dialogs, messages, writes } = marketPage(t, plugins);
  const apply = store.applyHostPluginUpdate;
  store.applyHostPluginUpdate = async (id, plugin, current) => {
    if (plugin.id === 'three') return apply(id, plugin, current);
    writes.push([id, plugin.id]);
    if (plugin.id === 'one') throw new Error('Failed');
  };
  await tick();
  button(page, 'Update all')();
  dialogs[0].secondaryButton.action();
  await tick();
  assert.deepEqual(writes, [['a', 'one'], ['a', 'three'], ['a', 'two']]);
  assert.match(messages[0].message, /1 updated.*2/i);
  assert.equal(messages[0].icon, 'alert');
});

test('revoking the market policy or leaving cancels a queued write and the rest of the batch', async t => {
  for (const leave of [false, true]) {
    const plugins = { a: [offer('one', 'One'), offer('two', 'Two')] };
    const { page, store, dialogs, messages, close } = marketPage(t, plugins);
    const pending = [];
    store.applyHostPluginUpdate = (id, plugin, current) => new Promise(resolve => pending.push({ current, resolve }));
    await tick();
    button(page, 'Update all')();
    dialogs[0].secondaryButton.action();
    await tick();
    assert.equal(pending[0].current(), true);
    if (leave) close();
    else {
      page.instance.policy = { allowPublicMarketplace: false };
      textOn(page);
    }
    assert.equal(pending[0].current(), false);
    pending[0].resolve();
    await tick();
    assert.equal(pending.length, 1);
    assert.deepEqual(messages, []);
  }
});

test('an update tap from an old connection cannot select new offers on the same computer', async t => {
  const plugins = { a: [offer('same', 'Before')] };
  const { page, dialogs, reconnect, writes } = marketPage(t, plugins);
  await tick();
  const old = button(page, 'Update');
  plugins.a = [offer('same', 'After')];
  reconnect('a');
  await tick();
  const fresh = button(page, 'Update');
  old();
  assert.equal(dialogs.length, 0);
  fresh();
  assert.match(dialogs[0].message, /After/);
  assert.deepEqual(writes, []);
});

test('a new skill with the same ID cannot replace the selected version before confirmation', async t => {
  const skills = { a: [catalogSkill] };
  const { page, dialogs, messages, writes } = marketPage(t, {}, skills);
  await tick();
  button(page, 'Update')();
  skills.a = [{ ...catalogSkill, version: '2' }];
  dialogs[0].secondaryButton.action();
  await tick();
  assert.deepEqual(writes, []);
  assert.match(messages[0].message, /0 updated.*1/i);
});

for (const allTasks of [false, true]) {
  test('catalog reads: task changes follow a successful list in ' + (allTasks ? 'All tasks' : 'Library'), async t => {
    const first = task('b', 'First');
    const second = { ...task('b', 'Second'), id: 'two' };
    const third = { ...task('b', 'Third'), id: 'three' };
    const { page, child, store } = show(t, { requestHost: async () => [first, second] }, { allTasks });
    const live = openApp().store;
    live.saveListsToCache = () => {};
    await tick();
    const visible = () => {
      textOn(page);
      return child.page.tasks.rows.map(row => row.task.title).sort();
    };
    assert.deepEqual(visible(), ['First', 'Ready task', 'Second']);
    live.tasks = store.tasks;
    live.removeTaskLocal('b', first.id);
    store.tasks = live.tasks;
    assert.deepEqual(visible(), ['Ready task', 'Second']);
    live.upsertTask(third);
    store.tasks = live.tasks;
    assert.deepEqual(visible(), ['Ready task', 'Second', 'Third']);
    live.upsertTask({ ...second, updatedAt: 5, title: 'Revised' });
    store.tasks = live.tasks;
    assert.deepEqual(visible(), ['Ready task', 'Revised', 'Third']);
    live.removeTaskLocal('b', second.id);
    live.removeTaskLocal('b', third.id);
    store.tasks = live.tasks;
    assert.deepEqual(visible(), ['Ready task']);
  });
}

test('catalog reads: artifact destinations carry the Library computer and full project path only', async t => {
  const destinations = [];
  const path = '/projects/b/app';
  const { page, child, store } = show(t, {
    selectedHostId: 'a',
    projectsForHost: id => [{ name: 'App ' + id, path }],
    tasks: [{ ...task('b', 'Build App'), projectPath: path }],
    artifacts: [{ hostId: 'b', hostName: 'Mac b', id: 'doc', title: 'Overview', project: path, updatedAt: 1 }],
  }, { onOpenArtifacts: (...args) => destinations.push(args), onOpenTasks: (...args) => destinations.push(args) });
  await tick();
  textOn(page);
  child.filters().find(row => row.name === 'Mac b' && row.kind === 'row').action();
  button(page, 'Recently deleted')();
  child.filters().find(row => row.name === 'App b').action();
  for (const label of ['See all', 'By project', 'Recently deleted']) button(page, label)();
  controls(page).filter(c => c.label === 'See all')[1].press();
  child.filters()[0].action();
  button(page, 'By project')();
  assert.deepEqual(destinations, [
    ['trash', 'b', undefined], ['all', 'b', path], ['byProject', 'b', path], ['trash', 'b', path],
    [], ['byProject', undefined, undefined],
  ]);
  assert.equal(store.selectedHostId, 'a');
});

test('catalog reads: project thirteen on a second computer is selectable by full path', async t => {
  const { page, child, store } = show(t, {
    projectsForHost: id => Array.from({ length: 13 }, (_, i) => ({ name: id + ' project ' + (i + 1), path: '/x/' + i + '/app' })),
  });
  await tick();
  textOn(page);
  const menus = child.filters().filter(row => row.more);
  assert.deepEqual(menus.map(row => row.more.map(item => item.name)), [['a project 13'], ['b project 13'], ['c project 13']]);
  const extra = menus[1].more[0];
  extra.action();
  assert.deepEqual(child.page.scope, { hostId: 'b', project: '/x/12/app' });
  assert.equal(store.selectedHostId, 'c');
});

test('catalog reads: a task arriving during the read wins by computer and ID without hiding other tasks', async t => {
  const pending = Promise.withResolvers();
  const { page, store } = show(t, { requestHost: () => pending.promise }, { allTasks: true });
  store.tasks = store.tasks.concat({ ...task('b', 'Updated'), updatedAt: 7 });
  assert.match(textOn(page), /Updated/);
  pending.resolve([task('b', 'Earlier'), { ...task('b', 'Unchanged'), id: 'other' }]);
  await tick();
  const content = textOn(page);
  assert.match(content, /Unchanged/);
  assert.doesNotMatch(content, /Earlier/);
  assert.match(content, /Ready task/);
  assert.match(content, /Updated/);
});

test('catalog reads: a deletion while the task list is in flight does not resurrect a missing row', async t => {
  const pending = Promise.withResolvers();
  const first = task('b', 'Deleted');
  const second = { ...task('b', 'Remaining'), id: 'two' };
  let reads = 0;
  const { page, store } = show(t, { requestHost: () => ++reads === 1 ? pending.promise : Promise.resolve([second]) },
    { allTasks: true });
  const live = openApp().store;
  live.saveListsToCache = () => {};
  live.tasks = store.tasks;
  live.removeTaskLocal('b', first.id);
  store.tasks = live.tasks;
  textOn(page);
  pending.resolve([first, second]);
  await tick();
  assert.doesNotMatch(textOn(page), /Deleted/);
  assert.match(textOn(page), /Remaining/);
  assert.equal(reads, 2);
});

test('a replacement demo with identical computers reads its own artifacts without reopening the tab', async t => {
  const { page, child, store, events, connections } = show(t);
  await tick();
  textOn(page);
  assert.equal(child.page.artifacts.total, 0);
  const read = Promise.withResolvers();
  const asked = [];
  const replacement = {
    ...store, demoOnly: true, hosts: store.hosts.slice(), artifacts: [],
    onHostEvent: () => () => {}, onHostConnectionChange: () => () => {},
    async refreshArtifacts(id) {
      asked.push(id);
      if (id === 'a') this.artifacts = await read.promise;
    },
  };
  page.store = replacement;
  textOn(page);
  await tick();
  textOn(page);
  assert.deepEqual(asked.sort(), ['a', 'b']);
  assert.equal(events.size, 0);
  assert.equal(connections.size, 0);
  assert.equal(child.page.artifacts.state, 'loading');
  assert.doesNotMatch(textOn(page), new RegExp(libraryWords('en').noArtifacts));
  read.resolve(Array.from({ length: 5 }, (_, i) => ({
    hostId: 'a', hostName: 'Mac a', id: String(i), title: 'Result ' + i, project: '/app', updatedAt: i + 1,
  })));
  await tick();
  assert.match(textOn(page), /Result 4/);
  assert.equal(child.page.artifacts.total, 5);
  assert.equal(asked.length, 2);
});

test('a computer already reading artifacts is not marked ready before its reply', async t => {
  const { page, child, calls, store } = show(t, {
    hosts: [{ id: 'a', name: 'Mac a', signal: 'connected' }], artifactLoading: ['a'],
  });
  assert.equal(child.page.artifacts.state, 'loading');
  assert.notEqual(page.reads[0].artifacts, 'ready');
  store.artifacts = [{ hostId: 'a', id: 'doc', title: 'New report', project: '/app', updatedAt: 1 }];
  store.artifactLoading = [];
  await tick();
  assert.match(textOn(page), /New report/);
  assert.equal(child.page.artifacts.state, 'results');
  assert.deepEqual(calls, []);
});
