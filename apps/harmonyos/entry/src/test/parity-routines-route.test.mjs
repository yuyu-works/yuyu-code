import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';

const scope = {
  ...kit, ...protocol, ...model, ...words, partsWords, scaledFont: n => n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  HostCallError: class extends Error {}, accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'one',
};
for (const path of ['theme/Strings', 'theme/ProjectStrings', 'theme/RoutineStrings', 'theme/BotStrings',
  'theme/RequestStrings', 'components/RequestCopy']) Object.assign(scope, load(path + '.ets', scope));
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuRoutinesPage } = load('yuyu/parity/YuyuRoutinesPage.ets', scope);
const { YuyuRoutinesRoute } = load('yuyu/parity/YuyuRoutinesRoute.ets', { ...scope, YuyuRoutinesPage });

const tick = () => new Promise(resolve => setImmediate(resolve));
const routine = (hostId, name, id = 'daily') => ({
  hostId, id, name, agentId: 'agent', state: 'on', enabled: true, updatedAt: 5,
  trigger: { schedule: kit.standardRoutineSchedule() }, unseen: { ended: 0, failed: 0 },
});
const run = (output, routineId = 'daily') => ({ id: 'last', routineId, status: 'succeeded', output });
const refresh = page => mountedComponent(page, YuyuRoutinesPage).onRefresh('');

function mount(t, data = {}, props = {}) {
  const events = new Set();
  const connections = new Set();
  const watch = set => fn => { set.add(fn); return () => set.delete(fn); };
  const calls = [];
  const generation = { a: 1, b: 1, c: 1 };
  const store = {
    hosts: ['a', 'b', 'c'].map(id => ({ id, name: 'Mac ' + id, online: id !== 'c' })), selectedHostId: 'c',
    unreadableHostIds: [], routines: [routine('a', 'Sunrise')], routinesLoadedByHost: { a: true },
    routinesErrorByHost: {}, routineRunsByKey: { 'a/daily': [run('Saved run')] }, pendingAsksBySession: {},
    routineRunsFor: (host, id) => store.routineRunsByKey[host + '/' + id] ?? [],
    workflowOwner: () => 'first', hostConnectionGeneration: id => generation[id],
    isHostConnected: id => store.hosts.some(h => h.id === id && h.online), hostOnline: id => store.isHostConnected(id),
    onHostEvent: watch(events), onHostConnectionChange: watch(connections), globalNeedItems: () => [],
    requestHost: async (host, method) => { calls.push([host, method]); throw new Error('timeout'); },
    ...data,
  };
  const page = open(YuyuRoutinesRoute, { store, palette: LIGHT_PALETTE, ...props });
  const child = mountedComponent(page, YuyuRoutinesPage);
  const close = () => { child.aboutToDisappear?.(); page.aboutToDisappear(); };
  t.after(close);
  return { page, child, store, calls, events, connections, close, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}

test('cached runs remain visible beside one failed computer and an offline computer', async t => {
  const { page, child, store, calls } = mount(t);
  assert.equal(child.view.notes.find(n => n.host.id === 'b').state, 'reading');
  await tick();
  assert.match(textOn(page), /Sunrise/);
  assert.match(textOn(page), /Saved run/);
  assert.match(textOn(page), /Mac b · Couldn’t read routines/);
  assert.match(textOn(page), /Mac c · Offline/);
  assert.deepEqual(calls, [['b', 'routines.list']]);
  assert.equal(store.selectedHostId, 'c');
});

test('retry reloads the failed list only, without changing the global selection or running a routine', async t => {
  const actions = [];
  const { page, child, store, calls } = mount(t, {}, { onOpenRoutine: (...args) => actions.push(args) });
  await tick();
  textOn(page);
  store.requestHost = async (id, method, params) => {
    calls.push([id, method]);
    if (method === 'routines.runs') return { runs: [run('Evening run', params.routineId)] };
    // LiveSessions installs the decoded list before resolving requestHost.
    store.routines = store.routines.concat(routine(id, 'Sunset'));
    store.routinesLoadedByHost = { a: true, b: true };
    return { routines: [routine(id, 'Sunset')] };
  };
  refresh(page);
  await tick();
  textOn(page);
  await tick();
  assert.match(textOn(page), /Evening run/);
  assert.doesNotMatch(textOn(page), /Couldn’t read/);
  controls(page).find(c => c.hold && c.label.includes('Sunset')).press();
  assert.deepEqual(actions, [['b', 'daily']]);
  assert.deepEqual(calls, [['b', 'routines.list'], ['b', 'routines.list'], ['b', 'routines.runs']]);
  assert.equal(child.view.rows.length, 2);
});

test('a late list from a previous connection or owner cannot hide current routines', async t => {
  const pending = [];
  const { page, reconnect, store } = mount(t, { requestHost: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) });
  reconnect('b');
  store.workflowOwner = () => 'second';
  textOn(page);
  assert.equal(pending.length, 3);
  pending[2].resolve({ routines: [] });
  await tick();
  pending[1].reject(new Error('unknown_method'));
  pending[0].reject(new Error('timeout'));
  await tick();
  assert.doesNotMatch(textOn(page), /Mac b ·/);
});

test('history follows the routine id and is cancelled on removal and page exit', async t => {
  const pending = [];
  const cancelled = [];
  const { page, store, close, events, connections } = mount(t, {
    routinesLoadedByHost: { a: true, b: true }, routineRunsByKey: {},
    requestHost: (id, method, params, onStart) => new Promise(resolve => {
      onStart(() => cancelled.push(params.routineId));
      pending.push(resolve);
    }),
  });
  assert.equal(events.size, 1);
  assert.equal(connections.size, 1);
  store.routines = [routine('a', 'Noon', 'noon')];
  textOn(page);
  pending[0]({ runs: [run('Old run')] });
  await tick();
  assert.doesNotMatch(textOn(page), /Old run/);
  close();
  assert.deepEqual(cancelled, ['daily', 'noon']);
  assert.equal(events.size + connections.size, 0);
});

test('a missing list hides its actions and a missing history method leaves the routine usable', async t => {
  const { page, child } = mount(t, { routineRunsByKey: {},
    requestHost: async () => { throw new Error('method_not_found'); } });
  await tick();
  assert.match(textOn(page), /Mac b · This computer does not support routines/);
  assert.equal(child.view.rows[0].history, false);
  assert.equal(child.view.rows[0].canRun, true);
});

test('reconnection reloads visible history once and an event wins over an old response', async t => {
  const pending = [];
  const { page, reconnect, events } = mount(t, {
    routinesLoadedByHost: { a: true, b: true }, routineRunsByKey: {},
    requestHost: (id, method) => new Promise(resolve => pending.push({ method, resolve })),
  });
  reconnect('a');
  textOn(page);
  assert.deepEqual(pending.map(p => p.method), ['routines.runs', 'routines.runs']);
  for (const send of events) send('a', { type: 'routine.run', raw: { run: run('Live run') } });
  pending[1].resolve({ runs: [run('Earlier run')] });
  pending[0].resolve({ runs: [run('Old connection')] });
  await tick();
  assert.match(textOn(page), /Live run/);
  assert.doesNotMatch(textOn(page), /Earlier run|Old connection/);
});
