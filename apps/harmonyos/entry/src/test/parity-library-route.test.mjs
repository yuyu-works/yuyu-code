import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { marketBatchUpdates } from '../main/ets/state/MarketplaceProtocol.ts';
import { parseMarketWireEvent } from '../main/ets/state/McpProtocol.ts';
import { parseTaskList } from '../main/ets/state/WorkflowProtocol.ts';
import * as model from '../main/ets/yuyu/parity/YuyuLibraryModel.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';

const theme = { ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }), ...load('theme/Typography.ets') };
const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
const { stringsFor } = load('theme/Strings.ets');
const tables = Object.assign({}, ...[
  'Artifact', 'BotV2', 'Project', 'Marketplace', 'HomeNewSession', 'ProvidersThemes', 'UsageFilter',
].map(name => load('theme/' + name + 'Strings.ets', kit)));
const { PopEntry } = load('components/PopMenu.ets', { ...theme, backSteps: new BackSteps() });
const parts = {
  ...kit, ...theme, ...tables, ...model, libraryWords, PopEntry, parseMarketWireEvent, parseTaskList,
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
  const instance = { activeId: 'one', initialized: true, policy: { allowPublicMarketplace: market } };
  const events = new Set();
  const connections = new Set();
  const calls = [];
  const timers = new Set();
  const generation = { a: 1, b: 1, c: 1 };
  const listen = set => fn => { set.add(fn); return () => set.delete(fn); };
  const hosts = ['a', 'b', 'c'].map(id => ({ id, name: 'Mac ' + id, signal: id === 'c' ? 'offline' : 'connected' }));
  const store = {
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
    ...parts, setInterval: fn => { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn),
  }, { instance });
  const { YuyuLibraryRoute } = load('yuyu/parity/YuyuLibraryRoute.ets', {
    ...parts, YuyuLibraryPage, ...load('yuyu/parity/YuyuCatalogHost.ets', parts),
  });
  const page = open(YuyuLibraryRoute, { store, palette: LIGHT_PALETTE, strings: stringsFor('en'), instance, ...props });
  const child = mountedComponent(page, YuyuLibraryPage);
  const close = () => { child.aboutToDisappear(); page.aboutToDisappear(); };
  t.after(close);
  return { page, child, store, calls, events, connections, timers, close, reconnect(id) {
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

test('Continue forwards only retryable steps and opens merge problems in the task screen', async t => {
  const calls = [];
  const row = task('a', 'Blocked task');
  const { page, store } = show(t, { tasks: [row], taskViewFor: id => id === 'a' ?
    { summary: row, needs: [{ kind: 'stuck', stepId: 'step' }] } : undefined }, {
    allTasks: true, onRetryStep: (...args) => calls.push(args), onOpenTask: (...args) => calls.push(args),
  });
  await tick();
  const resume = controls(page).find(c => c.label === 'Continue');
  resume.press();
  store.taskViewFor = () => ({ summary: row, needs: [{ kind: 'end_merge', stepId: 'step' }] });
  resume.press();
  assert.deepEqual(calls, [['a', 't', 'step'], ['a', 't']]);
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
