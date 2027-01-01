import assert from 'node:assert/strict';
import test from 'node:test';
import { openApp } from './app-store.mjs';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { routinePermissionModeLabel, yuyuRoutineText } from '../main/ets/yuyu/YuyuRoutineText.ts';

const scope = {
  emptySecuritySnapshot: () => ({ locked: false }), securityLock: { locked: false, lockCount: 0 },
  ...kit, ...protocol, ...model, ...words, partsWords, scaledFont: n => n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
  HostCallError: class extends Error {}, accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'one',
};
for (const path of ['theme/Strings', 'theme/ProjectStrings', 'theme/RoutineStrings', 'theme/BotStrings',
  'theme/RequestStrings', 'components/RequestCopy']) Object.assign(scope, load(path + '.ets', scope));
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuRoutinesPage } = load('yuyu/parity/YuyuRoutinesPage.ets', scope);
Object.assign(scope, load('yuyu/parity/YuyuRoutineActions.ets', scope));
const { YuyuRoutinesRoute } = load('yuyu/parity/YuyuRoutinesRoute.ets', { ...scope, routineCardsEnabled: () => false, YuyuRoutinesPage });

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
    workflowOwner: () => 'first', hostPairingKey: id => id, hostConnectionGeneration: id => generation[id],
    isHostConnected: id => store.hosts.some(h => h.id === id && h.online), hostOnline: id => store.isHostConnected(id),
    onHostEvent: watch(events), onHostConnectionChange: watch(connections), globalNeedItems: () => [],
    refreshRoutines: async host => { calls.push([host, 'routines.list']); store.routinesErrorByHost[host] = 'timeout'; },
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
  store.refreshRoutines = async id => {
    calls.push([id, 'routines.list']);
    store.routines = store.routines.concat(routine(id, 'Sunset'));
    store.routinesLoadedByHost = { a: true, b: true };
    delete store.routinesErrorByHost[id];
  };
  store.requestHost = async (id, method, params) => {
    calls.push([id, method]);
    return { runs: [run('Evening run', params.routineId)] };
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

function openRoutineList(t, ids = ['h1']) {
  const { store } = openApp();
  store.globalNeedItems = () => [];
  store.refreshPendingAsks = () => {};
  store.hosts = ids.map(id => ({ id, name: id, connection: 'direct', signal: 'connected' }));
  const requests = new Map();
  for (const id of ids) {
    store.routinesLoadedByHost[id] = true;
    store.routineRunsByKey[id + '/daily'] = [];
    const client = new HostSessions(id, id, async raw => { requests.set(id, JSON.parse(raw)); },
      update => store.receiveUpdate(id, update));
    store.clients.set(id, client);
    t.after(() => client.close());
  }
  const page = open(YuyuRoutinesRoute, { store, palette: LIGHT_PALETTE });
  t.after(() => page.aboutToDisappear());
  const reply = (id, name) => {
    const request = requests.get(id);
    requests.delete(id);
    assert.equal(request.method, 'routines.list');
    store.clients.get(id).receive(name
      ? { type: 'response', id: request.id, result: {
        problem: null, routines: [{ id: 'daily', name, prompt: 'Check', enabled: true }],
      } }
      : { type: 'error', id: request.id, error: { code: 'timeout', message: 'Timeout' } });
  };
  return { page, store, reply };
}

for (const action of ['refresh', 'retry']) {
  test(`routine list ${action} displays the decoded reply from an empty list`, async t => {
    const { page, store, reply } = openRoutineList(t);
    if (action === 'retry') {
      refresh(page);
      reply('h1');
      await tick();
      assert.match(textOn(page), /Couldn’t read routines/);
    }
    refresh(page);
    reply('h1', 'Sunrise');
    await tick();
    assert.equal(store.routineFor('h1', 'daily')?.name, 'Sunrise');
    assert.equal(store.routinesLoadedByHost.h1, true);
    assert.equal(store.routinesErrorByHost.h1, undefined);
    assert.match(textOn(page), /Sunrise/);
    assert.doesNotMatch(textOn(page), /Couldn’t read routines/);
  });
}

test('routine list refresh discards a reply when the owner changes before installation', async t => {
  const { page, store, reply } = openRoutineList(t);
  refresh(page);
  reply('h1', 'Earlier');
  store.workflowOwner = () => 'next';
  store.routines = [routine('h1', 'Current')];
  await tick();
  assert.equal(store.routineFor('h1', 'daily').name, 'Current');
});

test('routine list refresh keeps a late reply on its own computer after switching', async t => {
  const { page, store, reply } = openRoutineList(t, ['h1', 'h2']);
  store.routines = [routine('h1', 'First'), routine('h2', 'Second')];
  const child = mountedComponent(page, YuyuRoutinesPage);
  for (const id of ['h1', 'h2']) {
    child.select(id);
    child.onRefresh(child.view.selected);
  }
  reply('h2', 'Current');
  await tick();
  reply('h1', 'Earlier');
  await tick();
  assert.match(textOn(page), /Current/);
  assert.doesNotMatch(textOn(page), /Earlier/);
  assert.equal(child.view.selected, 'h2');
  assert.equal(store.routineFor('h2', 'daily').name, 'Current');
});

test('refresh retries only failed history on the selected computer until it arrives', async t => {
  const history = [];
  const rows = [routine('a', 'Sunrise'), routine('a', 'Noon', 'noon'), routine('b', 'Sunset')];
  let attempts = 0;
  const { page, child } = mount(t, {
    routines: rows, routinesLoadedByHost: { a: true, b: true }, routineRunsByKey: {},
    refreshRoutines: async () => {},
    requestHost: async (host, method, params) => {
      history.push([host, params.routineId]);
      if (host !== 'a' || params.routineId !== 'daily') return { runs: [] };
      if (++attempts < 3) throw new Error('timeout');
      return { runs: [run('Morning report')] };
    },
  });
  await tick();
  assert.doesNotMatch(textOn(page), /Morning report/);
  assert.deepEqual(history.sort(), [['a', 'daily'], ['a', 'noon'], ['b', 'daily']]);
  history.length = 0;
  child.onRefresh('b');
  await tick();
  assert.deepEqual(history, []);
  refresh(page);
  await tick();
  assert.deepEqual(history, [['a', 'daily']]);
  refresh(page);
  await tick();
  assert.match(textOn(page), /Morning report/);
  refresh(page);
  await tick();
  assert.deepEqual(history, [['a', 'daily'], ['a', 'daily']]);
});

test('history refresh skips removed routines and unsupported computers', async t => {
  const history = [];
  const { page, store } = mount(t, {
    routines: [routine('a', 'Sunrise'), routine('a', 'Noon', 'noon'), routine('b', 'Sunset')],
    routinesLoadedByHost: { a: true, b: true }, routineRunsByKey: {},
    refreshRoutines: async () => {},
    requestHost: async (host, method, params) => {
      history.push([host, params.routineId]);
      if (host === 'b') throw new Error('method_not_found');
      throw new Error('timeout');
    },
  });
  await tick();
  assert.equal(history.length, 3);
  store.routines = store.routines.filter(r => r.name !== 'Sunrise');
  textOn(page);
  history.length = 0;
  refresh(page);
  await tick();
  assert.deepEqual(history, [['a', 'noon']]);
});

test('a late list from a previous connection or owner cannot hide current routines', async t => {
  const pending = [];
  const { page, reconnect, store } = mount(t, {
    refreshRoutines: (id, onStart, current) => new Promise((resolve, reject) => {
      const call = { resolve, reject, current };
      onStart(() => { call.cancelled = true; });
      pending.push(call);
    }),
  });
  reconnect('b');
  store.workflowOwner = () => 'second';
  textOn(page);
  assert.equal(pending.length, 3);
  assert.ok(pending[0].cancelled && pending[1].cancelled);
  assert.deepEqual(pending.map(p => p.current()), [false, false, true]);
  store.routinesLoadedByHost.b = true;
  pending[2].resolve();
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

test('a cached unsupported computer is distinct from a successful empty routine list', async t => {
  const { store } = openApp();
  store.refreshPendingAsks = () => {};
  const client = store.clients.get('h1');
  const { RoutinesTabView } = load('pages/RoutinesTabView.ets', { ...scope, Scroller: class {} });
  const legacy = open(RoutinesTabView, { store, lang: 'zh-CN', palette: LIGHT_PALETTE });
  const cached = () => mount(t, {
    hosts: [{ id: 'h1', name: 'Mac', online: true }], routines: store.routines,
    routinesLoadedByHost: store.routinesLoadedByHost, routinesErrorByHost: store.routinesErrorByHost,
    routinesUnsupportedByHost: store.routinesUnsupportedByHost,
  }, { language: 'zh-CN' });
  for (const code of ['unknown_method', 'method_not_found']) {
    client.call = async () => { throw new Error(code); };
    await store.refreshRoutines('h1');
    const { page, child, calls } = cached();
    assert.match(textOn(page), /这台电脑的版本还不支持定时任务/);
    assert.equal(child.view.empty, false);
    assert.equal(child.view.canCreate, false);
    assert.deepEqual(calls, []);
    assert.match(textOn(legacy), /这台电脑的版本还不支持定时任务/);
    assert.equal(all(legacy, 'RoutinesEmptyState').length, 0);
    client.call = async () => ({ fullRoutines: [] });
    await store.refreshRoutines('h1');
    const upgraded = cached();
    assert.equal(upgraded.child.view.empty, true);
    assert.equal(upgraded.child.view.canCreate, true);
    assert.doesNotMatch(textOn(legacy), /不支持定时任务/);
    assert.equal(all(legacy, 'RoutinesEmptyState').length, 1);
  }
});

test('routine consent stays bound to the displayed connection and target until dispatch', async () => {
  let confirm;
  let generation = 1;
  let row = { ...routine('a', 'Daily'), botId: 'bot', prompt: 'Check', scope: { level: 'commands', web: false } };
  const checks = [];
  const { RoutinePage } = load('pages/RoutinePage.ets', {
    ...scope, yuyuRoutineText: () => ({}), securityLock: { confirmRoutineFullAccess: async () => true },
    showAppAlert: (_, options) => { confirm = options.secondaryButton.action; },
  });
  const page = open(RoutinePage, {
    hostId: 'a', routineId: row.id, palette: LIGHT_PALETTE, loadRuns: async () => {}, getUIContext: () => ({}),
    store: {
      routineFor: () => row, isHostConnected: () => true, onHostEvent: () => () => {},
      hostWelcomeFeatures: () => ['bot-routine-full-access'], hostConnectionGeneration: () => generation,
      fetchFreshRoutine: async () => row, updateRoutine: async (_, id, patch, current) => checks.push(current),
    },
  });
  page.requestFullAccess(page.grantRevision);
  generation++;
  confirm();
  await tick();
  assert.equal(checks.length, 0);
  page.requestFullAccess(page.grantRevision);
  confirm();
  await tick();
  assert.equal(checks.length, 1);
  assert.equal(checks[0](), true);
  row = { ...row, prompt: 'New' };
  assert.equal(checks[0](), false);
});

async function openDetail(t, save = async () => {}, verify = async () => true, parts = {}) {
  const { store } = openApp();
  store.refreshPendingAsks = () => {};
  store.connections.get('h1').welcomeFeatures = ['bot-routine-full-access'];
  let row = { ...routine('h1', 'Daily'), botId: 'bot', prompt: 'First', scope: { level: 'commands', web: false } };
  const writes = [];
  const dialogs = [];
  const displayed = {};
  store.clients.get('h1').call = async ({ method, params }) => {
    if (method === 'routines.list') return { fullRoutines: [row] };
    assert.equal(method, 'routines.update');
    assert.equal(params.routineId, row.id);
    writes.push(params.changes);
    const concurrent = params.changes.prompt === undefined ? undefined : await save();
    row = { ...row, ...params.changes, ...concurrent, updatedAt: row.updatedAt + 1 };
    return { routineChanged: row };
  };
  await store.refreshRoutines('h1');
  const { RoutinePage } = load('pages/RoutinePage.ets', {
    ...scope, yuyuRoutineText, agentMarkMedia: () => undefined,
    RoutineWhereRows: props => { displayed.project = props.projectPath; },
    RoutineScopeRows: props => { displayed.ask = props.onRequestFullAccess; },
    securityLock: { confirmRoutineFullAccess: verify },
    showAppAlert: (_, options) => dialogs.push({ shown: page.editingPrompt, confirm: options.secondaryButton.action }),
    ...parts,
  });
  const page = open(RoutinePage, {
    store, hostId: 'h1', routineId: row.id, palette: LIGHT_PALETTE,
    loadRuns: async () => {}, getUIContext: () => ({}),
  });
  t.after(() => page.aboutToDisappear());
  const field = () => all(page, 'TextArea')[0];
  field();
  const refresh = async (changes = { prompt: 'Second' }, reload = () => store.refreshRoutines('h1')) => {
    row = { ...row, ...changes, updatedAt: row.updatedAt + 1 };
    await reload();
  };
  return { page, field, refresh, writes, dialogs, displayed };
}

for (const source of ['automatic', 'pull']) {
  test(`routine consent rejects the old button after ${source} refresh before redraw`, async t => {
    let drawn;
    const input = new Proxy({}, { get: () => () => input });
    const verify = t.mock.fn(async () => true);
    const { page, refresh, writes, dialogs, displayed } = await openDetail(t, undefined, verify, {
      TextArea: ({ text }) => { drawn = text; return input; },
      RoutineScopeRows: load('components/RoutineForm.ets', { ...scope, routinePermissionModeLabel, yuyuRoutineText }).RoutineScopeRows,
    });
    const button = () => controls(page).find(c => c.label.startsWith('Full access ')).press;
    const pull = all(page, 'Refresh')[0].onRefreshing[0];
    const old = button();
    await refresh({ prompt: 'Second', projectPath: '/next' }, source === 'pull' ? pull : undefined);
    // ArkUI notifies the watcher on assignment. The test renderer normally waits until the next draw.
    if (source === 'automatic') page.routineListChanged();
    await tick();
    assert.equal(page.editingPrompt, 'Second');
    assert.deepEqual([drawn, displayed.project], ['First', null]);
    old();
    const next = button();
    dialogs[0]?.confirm();
    await tick();
    assert.deepEqual([dialogs.length, verify.mock.callCount(), writes.length], [0, 0, 0]);
    assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
    assert.deepEqual([drawn, displayed.project], ['Second', '/next']);
    next();
    dialogs[0].confirm();
    await tick();
    assert.deepEqual([dialogs.length, verify.mock.callCount(), writes.length], [1, 1, 1]);
    assert.equal(writes[0].botFullAccess, true);
  });
}

async function openScopeDetail(t, save) {
  const detail = await openDetail(t, save, undefined, {
    RoutineScopeRows: load('components/RoutineForm.ets', { ...scope, routinePermissionModeLabel, yuyuRoutineText }).RoutineScopeRows,
  });
  const level = name => controls(detail.page).find(c => c.label.startsWith(name + ' ')).press;
  const web = () => all(detail.page, 'Toggle').at(-1).onChange[0];
  return { ...detail, level, web };
}

test('routine scope keeps the stricter settings until a prompt conflict is resolved', async t => {
  const { page, field, refresh, writes, level } = await openScopeDetail(t);
  field().onChange[0]('Editing');
  await refresh({ prompt: 'Second', scope: { level: 'read', web: false } });
  level('Run commands')();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.editingPrompt, 'Editing');
  assert.match(textOn(page), /prompt changed on the computer/);
  controls(page).find(c => c.label === 'Discard prompt edits').press();
  assert.equal(page.editingPrompt, 'Second');
  level('Edit files')();
  await tick();
  assert.deepEqual(writes, [{ scope: { level: 'edit', web: false } }]);
});

test('routine scope rejects the old web switch before redraw and uses the reviewed level', async t => {
  const { page, refresh, writes, web } = await openScopeDetail(t);
  const old = web();
  await refresh({ prompt: 'Second', scope: { level: 'read', web: false } });
  page.routineListChanged();
  old(true);
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
  assert.equal(page.editingPrompt, 'Second');
  web()(true);
  await tick();
  assert.deepEqual(writes, [{ scope: { level: 'read', web: true } }]);
});

test('routine scope rejects a changed revision even before the list watcher runs', async t => {
  const { page, refresh, writes, level } = await openScopeDetail(t);
  const edit = level('Edit files');
  await refresh({});
  edit();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
});

test('routine scope cancels a queued change if the target changes before dispatch', async t => {
  const { page, refresh, web, writes } = await openScopeDetail(t);
  const queued = Promise.withResolvers();
  const client = page.store.clients.get('h1');
  const send = client.call;
  client.call = async (request, upload, current) => {
    if (request.method === 'routines.update') {
      assert.ok(!current || current());
      await queued.promise;
      if (current && !current()) throw new Error('Routine changed');
    }
    return send(request);
  };
  web()(true);
  await tick();
  assert.equal(page.savingScope, true);
  await refresh({ prompt: 'Second', scope: { level: 'read', web: false } });
  queued.resolve();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
});

test('routine scope checks the computer again before writing and can still revoke full access', async t => {
  const { page, refresh, writes, level } = await openScopeDetail(t);
  const edit = level('Edit files');
  await refresh({ prompt: 'Second', botFullAccess: true }, () => {});
  edit();
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(page.editingPrompt, 'Second');
  assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
  level('Read only')();
  await tick();
  assert.deepEqual(writes, [{ scope: { level: 'read', web: false }, botFullAccess: false }]);
});

test('routine scope does not apply an edit made before or during a prompt save', async t => {
  const gate = Promise.withResolvers();
  const { field, writes, web } = await openScopeDetail(t, () => gate.promise);
  field().onChange[0]('Editing');
  web()(true);
  await tick();
  assert.deepEqual(writes, []);
  field().onBlur[0]();
  web()(true);
  await tick();
  gate.resolve();
  await tick();
  assert.deepEqual(writes, [{ prompt: 'Editing' }]);
});

test('routine consent shows the refreshed prompt before asking on the same page', async t => {
  const { field, refresh, writes, dialogs, displayed } = await openDetail(t);
  await refresh({ prompt: 'Second', projectPath: '/other' });
  field();
  displayed.ask();
  dialogs[0]?.confirm();
  await tick();
  assert.deepEqual(dialogs.map(d => d.shown), ['Second']);
  assert.equal(displayed.project, '/other');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].botFullAccess, true);
});

test('routine consent interrupted by a list refresh never writes the old prompt on exit', async t => {
  const { page, refresh, writes, dialogs, displayed } = await openDetail(t);
  displayed.ask();
  await refresh();
  dialogs[0].confirm();
  await tick();
  assert.equal(page.errorText, yuyuRoutineText('en').routineChangedReconfirm);
  await page.goBack();
  page.aboutToDisappear();
  assert.deepEqual(writes, []);
  assert.equal(page.editingPrompt, 'Second');
});

test('routine consent keeps the input and error after an unsuccessful prompt save', async t => {
  let fail = true;
  const { page, field, writes, dialogs, displayed } = await openDetail(t, async () => {
    if (fail) throw new Error('Save failed');
  });
  field().onChange[0]('Editing');
  field().onBlur[0]();
  await tick();
  assert.match(textOn(page), /Save failed/);
  displayed.ask();
  dialogs[0]?.confirm();
  await tick();
  assert.equal(page.editingPrompt, 'Editing');
  assert.match(textOn(page), /Save failed/);
  assert.equal(dialogs.length, 0);
  assert.deepEqual(writes, [{ prompt: 'Editing' }]);
  await page.reloadAll();
  assert.match(textOn(page), /Save failed/);
  fail = false;
  controls(page).find(c => c.label === 'Save').press();
  await tick();
  assert.doesNotMatch(textOn(page), /Save failed/);
  displayed.ask();
  assert.equal(dialogs[0].shown, 'Editing');
  dialogs[0].confirm();
  await tick();
  assert.equal(writes[2].botFullAccess, true);
});

test('routine consent asks for review if the list changed before the page could redraw', async t => {
  for (const change of [{ prompt: 'Second' }, { projectPath: '/other' }, {}]) {
    const { page, refresh, dialogs, writes, displayed } = await openDetail(t);
    await refresh(change);
    displayed.ask();
    assert.equal(dialogs.length, 0);
    assert.equal(page.editingPrompt, change.prompt ?? 'First');
    assert.match(textOn(page), /Review it and confirm again/);
    assert.deepEqual(writes, []);
    displayed.ask();
    assert.equal(dialogs[0].shown, page.editingPrompt);
  }
});

test('routine consent waits for the pending prompt receipt and respects later typing', async t => {
  for (const result of ['saved', 'failed', 'edited', 'retargeted']) {
    const gate = Promise.withResolvers();
    const { page, field, dialogs, writes } = await openDetail(t, () => gate.promise);
    field().onChange[0]('Editing');
    field().onBlur[0]();
    const asking = page.requestFullAccess(page.grantRevision);
    await tick();
    assert.equal(dialogs.length, 0);
    if (result === 'edited') field().onChange[0]('Later');
    if (result === 'failed') gate.reject(new Error('Save failed'));
    else gate.resolve(result === 'retargeted' ? { botId: 'other' } : undefined);
    await asking;
    assert.deepEqual(writes, [{ prompt: 'Editing' }]);
    assert.deepEqual(dialogs.map(d => d.shown), result === 'saved' ? ['Editing'] : []);
    assert.equal(page.editingPrompt, result === 'edited' ? 'Later' : 'Editing');
    if (result === 'failed') assert.match(textOn(page), /Save failed/);
    if (result === 'retargeted') assert.match(textOn(page), /Review it and confirm again/);
  }
});

test('returning during a prompt save waits for one receipt and stays on failure', async t => {
  for (const success of [true, false]) {
    const gate = Promise.withResolvers();
    const { page, field, writes } = await openDetail(t, () => gate.promise);
    let exits = 0;
    page.onBack = () => exits++;
    field().onChange[0]('Editing');
    field().onBlur[0]();
    const leaving = page.goBack();
    assert.equal(exits, 0);
    if (success) gate.resolve();
    else gate.reject(new Error('Save failed'));
    await leaving;
    assert.equal(exits, success ? 1 : 0);
    assert.equal(page.editingPrompt, 'Editing');
    if (!success) assert.match(textOn(page), /Save failed/);
    assert.deepEqual(writes, [{ prompt: 'Editing' }]);
  }
});

test('routine consent leaves a conflicting edit for explicit discard without overwriting the computer', async t => {
  const { page, field, dialogs, writes, refresh, displayed } = await openDetail(t);
  let exits = 0;
  page.onBack = () => exits++;
  field().onChange[0]('Editing');
  await refresh();
  assert.match(textOn(page), /prompt changed on the computer/);
  field().onBlur[0]();
  displayed.ask();
  await page.goBack();
  assert.equal(exits, 0);
  assert.equal(dialogs.length, 0);
  assert.equal(page.editingPrompt, 'Editing');
  controls(page).find(c => c.label === 'Discard prompt edits').press();
  assert.equal(page.editingPrompt, 'Second');
  await page.goBack();
  assert.equal(exits, 1);
  assert.deepEqual(writes, []);
});

test('routine consent stops on cancellation or a connection change during verification', async t => {
  for (const result of ['cancel', 'offline', 'refreshed']) {
    const gate = Promise.withResolvers();
    const { page, dialogs, writes, refresh, displayed } = await openDetail(t, undefined, () => gate.promise);
    displayed.ask();
    dialogs[0].confirm();
    if (result === 'offline') page.store.hosts = [];
    if (result === 'refreshed') await refresh();
    gate.resolve(result !== 'cancel');
    await tick();
    assert.equal(page.savingScope, false);
    if (result === 'refreshed') assert.equal(page.editingPrompt, 'Second');
    assert.deepEqual(writes, []);
  }
});

test('an old connection cannot mark an upgraded computer unsupported', async () => {
  const { store } = openApp();
  store.refreshPendingAsks = () => {};
  const old = Promise.withResolvers();
  const client = store.clients.get('h1');
  client.call = () => old.promise;
  const first = store.refreshRoutines('h1');
  store.connections.get('h1').connectionGeneration = 2;
  client.call = async () => ({ fullRoutines: [] });
  await store.refreshRoutines('h1');
  old.reject(new Error('unknown_method'));
  await first;
  assert.equal(store.routinesLoadedByHost.h1, true);
  assert.equal(store.routinesUnsupportedByHost.h1, undefined);
});

test('a missing list hides its actions and a missing history method leaves the routine usable', async t => {
  const { page, child } = mount(t, { routineRunsByKey: {},
    async refreshRoutines(id) { this.routinesUnsupportedByHost = { [id]: true }; },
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

function writes(t, data = {}) {
  const saved = [];
  const opened = [];
  const notices = [];
  const gate = Promise.withResolvers();
  const write = action => async (hostId, id, arg) => {
    saved.push([action, hostId, id, arg]);
    return gate.promise;
  };
  const view = mount(t, {
    routines: [{ ...routine('a', 'Sunrise'), sessions: 2 }, routine('b', 'Evening')],
    routinesLoadedByHost: { a: true, b: true }, routineRunsByKey: { 'a/daily': [], 'b/daily': [] },
    showToast: text => notices.push(text), fetchFreshRoutine: async () => view.store.routines[0],
    runRoutineNow: write('run'), updateRoutine: write('toggle'), duplicateRoutine: write('duplicate'),
    deleteRoutine: write('delete'), ...data,
  }, { onOpenSession: (...args) => opened.push(args) });
  const act = action => {
    if (action === 'run') view.child.onRunNow('a', 'daily');
    if (action === 'duplicate') view.child.onDuplicate('a', 'daily');
    if (action === 'toggle') view.child.onToggle('a', 'daily', false);
    if (action === 'delete') view.child.onConfirmDelete('a', 'daily');
  };
  return { ...view, saved, notices, opened, act, gate };
}

for (const action of ['run', 'toggle', 'duplicate', 'delete']) {
  test(action + ' uses the selected computer once and reports failure', async t => {
    for (const fail of [false, true]) {
      const { act, page, saved, notices, opened, gate } = writes(t);
      act(action);
      act(action);
      if (action === 'delete') {
        assert.deepEqual(saved, []);
        assert.match(textOn(page), /Delete Sunrise.*2 run sessions/);
        const confirm = controls(page).find(c => c.label === 'Delete');
        confirm.press();
        confirm.press();
      }
      await tick();
      assert.equal(saved.length, 1);
      const [[kind, hostId, row, arg]] = saved;
      assert.deepEqual([kind, hostId, action === 'duplicate' ? row.id : row], [action, 'a', 'daily']);
      if (action === 'toggle') assert.deepEqual(arg, { enabled: false });
      if (action === 'duplicate') assert.equal(arg, scope.routineCopy('en').copySuffix);
      if (fail) gate.reject(new Error('computer busy'));
      else gate.resolve(action === 'run' ? { ...run('OK'), sessionId: 's' } : undefined);
      await tick();
      assert.deepEqual(opened, action === 'run' && !fail ? [['a', 'a/s']] : []);
      assert.deepEqual(notices, fail ? ['computer busy'] : []);
      if (action === 'delete' && !fail) assert.doesNotMatch(textOn(page), /Delete Sunrise/);
    }
  });

  test(action + ' stops at an offline or removed row and ignores stale results', async t => {
    for (const change of ['offline', 'removed', 'owner', 'reconnect', 'exit']) {
      const { act, page, gate, saved, notices, opened, store, reconnect, close } = writes(t);
      if (change === 'offline') store.hosts[0].online = false;
      if (change === 'removed') store.routines.shift();
      act(action);
      await tick();
      if (change === 'offline' || change === 'removed') {
        assert.deepEqual(saved, []);
        assert.doesNotMatch(textOn(page), /Delete Sunrise/);
        continue;
      }
      if (action !== 'delete') assert.equal(saved.length, 1);
      if (change === 'owner') store.workflowOwner = () => 'other';
      if (change === 'reconnect') reconnect('a');
      if (change === 'exit') close();
      if (action === 'delete') {
        controls(page).find(c => c.label === 'Delete')?.press();
        assert.deepEqual(saved, []);
      } else if (action === 'run') gate.resolve({ ...run('OK'), sessionId: 's' });
      else gate.reject(new Error('stale reply'));
      await tick();
      assert.deepEqual([opened, notices], [[], []]);
    }
  });
}

test('toggle reads the current setting and never writes after a change or reconnect', async t => {
  for (const change of ['changed', 'offline', 'gone', 'reconnect', 'failed']) {
    const read = Promise.withResolvers();
    const { saved, act, store, reconnect, notices } = writes(t, { fetchFreshRoutine: () => read.promise });
    act('toggle');
    assert.deepEqual(saved, []);
    if (change === 'offline') store.hosts[0].online = false;
    if (change === 'gone') store.routines.shift();
    if (change === 'reconnect') reconnect('a');
    if (change === 'changed') store.routines[0].enabled = false;
    if (change === 'failed') read.reject(new Error('cannot read'));
    else read.resolve(store.routines[0]);
    await tick();
    assert.deepEqual(saved, []);
    if (change === 'failed') assert.deepEqual(notices, ['cannot read']);
  }
});

test('cancel or a changed run count invalidates an old delete confirmation', async t => {
  for (const cancel of [true, false]) {
    const { act, page, saved, store } = writes(t);
    act('delete');
    const confirm = controls(page).find(c => c.label === 'Delete');
    if (cancel) controls(page).find(c => c.label === 'Cancel').press();
    else store.routines[0].sessions++;
    confirm.press();
    await tick();
    assert.deepEqual(saved, []);
  }
});

test('routine links resolve a raw request only on its own computer or open that list', t => {
  const opened = [];
  const items = ['a', 'b'].map(hostId => ({
    hostId, id: hostId + '/s/entry', request: { id: 'entry' },
  }));
  const { child, store } = mount(t, {
    globalNeedItems: () => items, openRequestSheet: (...args) => opened.push(args), showToast() {},
  });
  child.onOpenRequest('a', 'entry');
  child.onOpenRequest('a', 'entry');
  items.push({ hostId: 'b', id: 'b/t/entry', request: { id: 'entry' } });
  child.onOpenRequest('b', 'entry');
  child.onOpenRequest('a', 'gone');
  store.hosts[1].online = false;
  child.onOpenRequest('b', 'gone');
  assert.deepEqual(opened, [['a/s/entry', 'a'], ['', 'b'], ['', 'a']]);
});

test('adding a computer opens pairing once only while the empty page is active', t => {
  let count = 0;
  const { child, close } = mount(t, { hosts: [], routines: [], openPairingSheet: () => count++ });
  child.onAddComputer();
  child.onAddComputer();
  assert.equal(count, 1);
  close();
  child.onAddComputer();
  assert.equal(count, 1);
});

function copyFixture() {
  const { store } = openApp();
  const row = { ...routine('h1', 'Daily'), options: [], scope: { level: 'read', web: false },
    prompt: 'Review', timeLimitMinutes: 60 };
  store.routines = [row];
  store.hostOnline = () => true;
  const client = store.clients.get('h1');
  const copy = { ...row, name: 'Daily copy', id: 'copy' };
  const off = { ...copy, state: 'off', enabled: false };
  return { store, client, row, copy, off };
}

test('duplicate requests an off copy and only disables it separately on older hosts', async () => {
  for (const legacy of [false, true]) {
    const { store, client, row, copy, off } = copyFixture();
    const writes = [];
    client.call = async (request, upload, guard, mode) => {
      writes.push([request.method, request.params, mode]);
      return { routineChanged: legacy && writes.length === 1 ? copy : off };
    };
    const result = await store.duplicateRoutine('h1', row, 'copy', () => true);
    assert.equal(writes[0][1].enabled, false);
    assert.deepEqual(writes[0][1].scope, row.scope);
    assert.equal(writes[0][0], 'routines.create');
    assert.equal(writes[0][2], 'noReplay');
    assert.deepEqual(writes.slice(1), legacy
      ? [['routines.update', { routineId: 'copy', changes: { enabled: false } }, 'noReplay']] : []);
    assert.deepEqual(result, off);
    assert.deepEqual(store.routines, [row, off]);
    assert.equal(row.enabled, true);
    assert.equal('enabled' in client.wire.createRoutine({ ...row, schedule: row.trigger.schedule,
      enabled: undefined }).params, false);
    assert.equal('botId' in writes[0][1], false);
    assert.equal('inheritBotAgent' in writes[0][1], false);
    assert.equal('botFullAccess' in writes[0][1], false);
    assert.equal('permissionMode' in writes[0][1], false);
    assert.equal('allowSubsessions' in writes[0][1], false);
    assert.equal('readRoots' in writes[0][1], false);
  }
});

test('duplicate preserves Bot ownership, timezone, folders, and settings while stripping full access and narrowing holds', async () => {
  const { store, client, off } = copyFixture();
  const writes = [];
  client.call = async (request) => {
    writes.push(request.params);
    return { routineChanged: off };
  };
  const source = protocol.parseRoutine({
    id: 'r-bot',
    name: 'a'.repeat(kit.ROUTINE_NAME_CHARS),
    prompt: 'Check status',
    agentId: 'claude-code',
    projectPath: '/repo',
    readRoots: ['/docs', '/notes'],
    botId: 'bot-1',
    inheritBotAgent: true,
    botFullAccess: true,
    permissionMode: 'auto',
    allowSubsessions: true,
    reportPolicy: 'on_error',
    options: [{ id: 'model', value: 'opus' }],
    trigger: {
      kind: 'schedule',
      schedule: { kind: 'weekly', days: [1, 3, 5], time: '09:30', timeZone: 'Asia/Tokyo' },
    },
    scope: { level: 'commands', web: true },
    timeLimitMinutes: 120,
    keptRunSessions: 25,
    enabled: true,
    state: 'on',
  }, 'h1');
  await store.duplicateRoutine('h1', source, 'copy', () => true);
  assert.equal(writes.length, 1);
  const sent = writes[0];
  assert.equal(sent.enabled, false);
  assert.equal(sent.botId, 'bot-1');
  assert.equal(sent.inheritBotAgent, true);
  assert.deepEqual(sent.readRoots, ['/docs', '/notes']);
  assert.equal(sent.permissionMode, 'auto');
  assert.equal(sent.allowSubsessions, true);
  assert.equal(sent.reportPolicy, 'on_error');
  assert.equal(sent.keptRunSessions, 25);
  assert.equal('botFullAccess' in sent, false);
  assert.equal(sent.trigger.schedule.timeZone, 'Asia/Tokyo');
  assert.equal(sent.name.endsWith(' copy'), true);
  assert.equal(sent.name.length, kit.ROUTINE_NAME_CHARS);

  // 120-char name clamps while preserving suffix (including Chinese suffix and emoji).
  const maxCopy = protocol.parseRoutine({ id: 'r-max', name: 'x'.repeat(120), prompt: 'Run', agentId: 'claude-code',
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false } }, 'h1');
  await store.duplicateRoutine('h1', maxCopy, '副本', () => true);
  assert.equal(writes[1].name.length, kit.ROUTINE_NAME_CHARS);
  assert.equal(writes[1].name.endsWith(' 副本'), true);

  // Standalone full-access permissionMode is stripped and inheritBotAgent without botId is dropped.
  const standaloneFull = protocol.parseRoutine({
    id: 'r-full', name: 'Full', prompt: 'Run', agentId: 'claude-code',
    inheritBotAgent: true, permissionMode: 'full-access',
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'commands', web: true },
  }, 'h1');
  await store.duplicateRoutine('h1', standaloneFull, 'copy', () => true);
  assert.equal('botId' in writes[2], false);
  assert.equal('inheritBotAgent' in writes[2], false);
  assert.equal('permissionMode' in writes[2], false);
  assert.equal('botFullAccess' in writes[2], false);

  // Held outside read routine: scope narrowed to read/web=false, permissionMode capped to ask, allowSubsessions dropped.
  const heldOutside = protocol.parseRoutine({
    id: 'r-held', name: 'Held', prompt: 'Run', agentId: 'claude-code',
    botId: 'bot-1', botFullAccess: true, permissionMode: 'auto', allowSubsessions: true,
    hold: { outside: true, level: 'read' },
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'commands', web: true },
  }, 'h1');
  await store.duplicateRoutine('h1', heldOutside, 'copy', () => true);
  assert.deepEqual(writes[3].scope, { level: 'read', web: false });
  assert.equal(writes[3].permissionMode, 'ask');
  assert.equal('allowSubsessions' in writes[3], false);
  assert.equal('botFullAccess' in writes[3], false);

  // Unreadable/future hold fails closed.
  const heldUnread = protocol.parseRoutine({
    id: 'r-unread', name: 'Future', prompt: 'Run', agentId: 'claude-code',
    readRoots: ['/docs'], permissionMode: 'auto', allowSubsessions: true,
    hold: { outside: false, level: 'future-tier' },
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'commands', web: true },
  }, 'h1');
  await store.duplicateRoutine('h1', heldUnread, 'copy', () => true);
  assert.deepEqual(writes[4].scope, { level: 'read', web: false });
  assert.equal(writes[4].permissionMode, 'ask');
  assert.equal('allowSubsessions' in writes[4], false);
  assert.equal('readRoots' in writes[4], false);
});

test('a failed or unconfirmed disable keeps the enabled copy visible without recreating it', async () => {
  for (const failure of ['timeout', 'still on', 'wrong id']) {
    const { store, client, row, copy, off } = copyFixture();
    store.effectiveAppLanguage = () => failure === 'timeout' ? 'zh-CN' : 'en';
    const writes = [];
    client.call = async request => {
      writes.push(request.method);
      if (request.method === 'routines.create') return { routineChanged: copy };
      if (failure === 'timeout') throw new Error('timeout');
      return { routineChanged: failure === 'wrong id' ? { ...off, id: row.id } : copy };
    };
    await assert.rejects(store.duplicateRoutine('h1', row, 'copy'),
      failure === 'timeout' ? /副本.*可能.*开启/ : /copy may still be on/i);
    assert.deepEqual(writes, ['routines.create', 'routines.update']);
    assert.deepEqual(store.routines, [row, copy]);
  }
});

test('a copy receipt cannot publish the original or assume a missing switch is off', async () => {
  for (const failure of ['original', 'missing', 'stale', 'wrong update']) {
    const { store, client, row, copy, off } = copyFixture();
    let current = true;
    const methods = [];
    client.call = async request => {
      methods.push(request.method);
      const update = request.method === 'routines.update';
      const result = failure === 'original' || update ? { ...off, id: row.id } : { ...copy };
      if (failure === 'missing') delete result.enabled;
      if (failure === 'stale') current = false;
      const reply = client.wire.receive({ type: 'response', id: request.id, result });
      // HostSessions also publishes the reply before the caller resumes.
      if (reply.routineChanged) store.upsertRoutineLocal(reply.routineChanged);
      return reply;
    };
    await assert.rejects(store.duplicateRoutine('h1', row, 'copy', () => current), /copy may still be on/i);
    assert.equal(store.routines[0], row);
    assert.equal(store.routines.length, failure === 'wrong update' ? 2 : 1);
    assert.equal(methods.length, failure === 'wrong update' ? 2 : 1);
  }
});

test('duplicate warns on disconnect while disabling and ignores the late reply', async () => {
  const { store, client, row, copy, off } = copyFixture();
  let connected = true;
  const notices = [];
  store.showToast = message => notices.push(message);
  client.call = async request => {
    if (request.method === 'routines.create') return { routineChanged: copy };
    connected = false;
    return { routineChanged: off };
  };
  await assert.rejects(store.duplicateRoutine('h1', row, 'copy', () => connected));
  assert.match(notices[0], /copy may still be on/i);
  assert.deepEqual(store.routines, [row, copy]);
});

test('duplicate never changes a new connection after the first write', async () => {
  const { store } = openApp();
  const methods = [];
  const gate = Promise.withResolvers();
  const notices = [];
  store.showToast = message => notices.push(message);
  store.hostOnline = () => true;
  store.clients.get('h1').call = (request, upload, guard, mode) => {
    methods.push([request.method, guard(), mode]);
    return gate.promise;
  };
  const row = { ...routine('h1', 'Daily'), options: [], scope: { level: 'read' }, prompt: 'Review' };
  let connected = true;
  const pending = store.duplicateRoutine('h1', row, 'copy', () => connected);
  connected = false;
  gate.resolve({ routineChanged: { ...row, id: 'copy' } });
  await assert.rejects(pending);
  assert.deepEqual(methods, [['routines.create', true, 'noReplay']]);
  assert.deepEqual(store.routines, []);
  assert.match(notices[0], /copy may still be on/i);
});

test('an unreadable computer list or a newly paired host invalidates the empty-state action', t => {
  for (const change of ['unread', 'paired']) {
    const { child, store } = mount(t, { hosts: [], routines: [], openPairingSheet: () => assert.fail('unexpected pairing') });
    if (change === 'unread') store.hostsUnread = true;
    else store.hosts = [{ id: 'other', name: 'Other' }];
    child.onAddComputer();
  }
});

test('a prompt edit while the cards menu is open blocks run, toggle, duplicate and delete until reopened', async t => {
  const cardsModel = await import('../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts');
  const cardsConfig = await import('../main/ets/yuyu/parity/YuyuRoutineCards.ts');
  const needModel = await import('../main/ets/yuyu/parity/YuyuNeedModel.ts');
  const needText = await import('../main/ets/yuyu/parity/YuyuNeedText.ts');
  const cardsScope = {
    ...scope, ...cardsModel, ...cardsConfig, ...needModel, ...needText,
    AppStore: class {}, parseBotView: () => undefined, systemScaleStepIndex: () => 2,
    BuildProfile: { DEBUG: false }, AppStorage: { get: () => '' },
    backSteps: { close() {}, open() { return 1; } },
    emptyInstanceSnapshot: () => ({ activeInstance: {} }),
    i18n: { System: { is24HourClock: () => true } }, youProfile: () => ({}),
    $r: name => name,
  };
  for (const p of ['theme/PullColors', 'theme/OverviewStrings', 'theme/SessionStrings', 'theme/AnswerColors',
    'theme/Palette', 'components/OverviewReviewTypes', 'yuyu/parity/YuyuNeedActions',
    'yuyu/parity/YuyuRoutineCardParts', 'yuyu/parity/YuyuBotRoutinesPage', 'yuyu/parity/YuyuRoutineCardsPage']) {
    Object.assign(cardsScope, load(p + '.ets', cardsScope));
  }
  const { YuyuRoutinesRoute: CardsRoute } = load('yuyu/parity/YuyuRoutinesRoute.ets', {
    ...cardsScope, routineCardsEnabled: () => true,
  });

  const rect = { size: { width: 300, height: 48 }, windowOffset: { x: 0, y: 0 } };
  const saved = [];
  const write = action => async (hostId, id, arg) => {
    saved.push([action, hostId, typeof id === 'string' ? id : id.id, arg]);
    return action === 'run' ? { ...run('OK'), sessionId: 's' } : undefined;
  };
  const base = { ...routine('a', 'Sunrise'), prompt: 'Original prompt', projectPath: '/repo/app', sessions: 1 };
  const store = {
    hosts: [{ id: 'a', name: 'Mac a', online: true }], unreadableHostIds: [],
    routines: [base], routinesLoadedByHost: { a: true }, routinesErrorByHost: {},
    routineRunsByKey: { 'a/daily': [] }, pendingAsksBySession: {},
    routineRunsFor: () => [], workflowSuggestionsFor: () => [], findRoutineSession() {},
    readingPendingAsks: () => false, botById: () => undefined, botAvatarUrl: () => '',
    agentDisplayName: () => 'Codex', workflowOwner: () => 'first',
    hostPairingKey: id => id, hostConnectionGeneration: () => 1,
    isHostConnected: () => true, hostOnline: () => true,
    onHostEvent: () => () => {}, onHostConnectionChange: () => () => {}, globalNeedItems: () => [],
    showToast() {}, fetchFreshRoutine: async () => store.routines[0],
    runRoutineNow: write('run'), updateRoutine: write('toggle'),
    duplicateRoutine: write('duplicate'), deleteRoutine: write('delete'),
  };
  t.mock.timers.enable({ apis: ['setInterval'] });
  const route = open(CardsRoute, {
    store, palette: LIGHT_PALETTE,
    getUIContext: () => ({ getComponentUtils: () => ({ getRectangleById: () => rect }), px2vp: n => n }),
  });
  const checklist = mountedComponent(route, cardsScope.RoutineChecklist);
  t.after(() => { checklist?.aboutToDisappear(); route.aboutToDisappear(); });
  assert.ok(checklist);

  checklist.showMenu(checklist.view.rows[0]);
  assert.equal(checklist.menuOpen, true);
  const staleEntries = checklist.entries();

  // Computer updates only the prompt and bumps updatedAt.
  store.routines = [{ ...base, prompt: 'Changed prompt on computer', updatedAt: base.updatedAt + 1 }];
  checklist.update();
  assert.equal(checklist.menuOpen, false);

  for (const label of ['Run now', 'Turn off', 'Duplicate', 'Delete…']) {
    staleEntries.find(e => e.name === label).action();
  }
  await tick();
  assert.deepEqual(saved, []);
  assert.equal(route.pendingDelete, null);

  // Reopening the menu after seeing the updated list allows running.
  checklist.showMenu(checklist.view.rows[0]);
  assert.equal(checklist.menuOpen, true);
  checklist.entries().find(e => e.name === 'Run now').action();
  await tick();
  assert.deepEqual(saved.map(([action, hostId, id]) => [action, hostId, id]), [['run', 'a', 'daily']]);
});

test('LiveSessions.createRoutine keeps params identical without requestId and attaches requestId when given', () => {
  const client = new HostSessions('h1', 'Studio', async () => {}, () => {});
  const draft = {
    name: 'Daily check',
    prompt: 'Review build health',
    agentId: 'codex',
    projectPath: '/repo/app',
    options: [{ id: 'model', value: 'gpt-5' }],
    schedule: kit.standardRoutineSchedule(),
    scope: { level: 'read', web: false },
    timeLimitMinutes: 30,
  };
  const base = client.wire.createRoutine(draft);
  assert.equal(base.method, 'routines.create');
  assert.equal('requestId' in base.params, false);
  assert.deepEqual(base.params, protocol.encodeRoutineDraft(draft));

  const empty = client.wire.createRoutine(draft, undefined, '');
  assert.equal('requestId' in empty.params, false);
  assert.deepEqual(empty.params, protocol.encodeRoutineDraft(draft));

  const withId = client.wire.createRoutine(draft, undefined, 'req-routine-1');
  assert.equal(withId.method, 'routines.create');
  assert.deepEqual(withId.params, { ...protocol.encodeRoutineDraft(draft), requestId: 'req-routine-1' });
});

test('AppStore.createRoutine reuses requestId across unanswered retries without checkSend and rotates after edit, host switch, refusal, or success', async t => {
  const { store } = openApp();
  store.hosts = [
    { id: 'h1', name: 'Studio', connection: 'direct', signal: 'connected' },
    { id: 'h2', name: 'Mini', connection: 'direct', signal: 'connected' },
  ];
  const sent = [];
  const outcomes = new Map([['h1', []], ['h2', []]]);
  let createdSeq = 0;

  for (const host of store.hosts) {
    const client = new HostSessions(host.id, host.name, async raw => {
      const req = JSON.parse(raw);
      sent.push({ hostId: host.id, method: req.method, params: req.params });
      if (req.method !== 'routines.create') {
        client.receive({ type: 'response', id: req.id, result: {} });
        return;
      }
      const next = outcomes.get(host.id).shift() ?? { ok: true };
      if (next.throwError) {
        throw next.throwError;
      }
      if (next.rpcError) {
        client.receive({ type: 'error', id: req.id, error: next.rpcError });
        return;
      }
      createdSeq += 1;
      client.receive({
        type: 'response',
        id: req.id,
        result: {
          id: `r-${createdSeq}`,
          name: req.params.name,
          prompt: req.params.prompt,
          agentId: req.params.agentId,
          projectPath: req.params.projectPath,
          options: req.params.options,
          trigger: req.params.trigger,
          scope: req.params.scope,
          timeLimitMinutes: req.params.timeLimitMinutes,
          enabled: true,
        },
      });
    }, () => {});
    store.clients.set(host.id, client);
    t.after(() => client.close());
  }

  const baseDraft = (overrides = {}) => ({
    name: 'Morning check',
    prompt: 'Summarize open PRs',
    agentId: 'codex',
    projectPath: '/repo/app',
    options: [{ id: 'model', value: 'gpt-5' }],
    schedule: kit.standardRoutineSchedule(),
    scope: { level: 'read', web: false },
    timeLimitMinutes: 30,
    ...overrides,
  });

  // 1. Timeout on first attempt; same draft on same host reuses the exact same requestId, without sessions.checkSend.
  outcomes.get('h1').push({ throwError: new Error('timeout') });
  await assert.rejects(() => store.createRoutine('h1', baseDraft()), /timeout/);
  await tick();
  const id1 = sent[0]?.params?.requestId;
  assert.equal(typeof id1, 'string');
  assert.ok(id1.length > 0 && id1.length <= 256);

  // Offline check stays outside sendOnce and preserves the kept requestId until back online.
  store.hosts[0].signal = 'offline';
  await assert.rejects(() => store.createRoutine('h1', baseDraft()), /Host is offline/);
  assert.equal(sent.length, 1);
  store.hosts[0].signal = 'connected';

  outcomes.get('h1').push({ ok: true });
  const created1 = await store.createRoutine('h1', baseDraft());
  assert.equal(created1.id, 'r-1');
  const id2 = sent[1]?.params?.requestId;
  assert.equal(id2, id1);

  // 2. After success, creating an identical routine again uses a new requestId.
  outcomes.get('h1').push({ ok: true });
  const created2 = await store.createRoutine('h1', baseDraft());
  assert.equal(created2.id, 'r-2');
  const idAfterSuccess = sent[2]?.params?.requestId;
  assert.equal(typeof idAfterSuccess, 'string');
  assert.notEqual(idAfterSuccess, id1);

  // 3. After timeout, editing one character uses a new requestId.
  outcomes.get('h1').push({ throwError: new Error('timeout') });
  await assert.rejects(() => store.createRoutine('h1', baseDraft()), /timeout/);
  const idPending = sent[3]?.params?.requestId;
  outcomes.get('h1').push({ ok: true });
  await store.createRoutine('h1', baseDraft({ prompt: 'Summarize open PRs!' }));
  const idEdited = sent[4]?.params?.requestId;
  assert.notEqual(idEdited, idPending);

  // 4. Switching to another computer uses a new requestId even with the same draft.
  outcomes.get('h2').push({ ok: true });
  await store.createRoutine('h2', baseDraft());
  const idOtherHost = sent[5]?.params?.requestId;
  assert.notEqual(idOtherHost, idPending);

  // 5. Explicit refusal from the computer clears the id so the next retry uses a new requestId.
  const refusedDraft = baseDraft({ name: 'Refused check' });
  outcomes.get('h1').push({ rpcError: { code: 'invalid_params', message: 'Invalid schedule' } });
  await assert.rejects(() => store.createRoutine('h1', refusedDraft), /Invalid schedule/);
  const idRefused = sent[6]?.params?.requestId;
  outcomes.get('h1').push({ ok: true });
  await store.createRoutine('h1', refusedDraft);
  const idAfterRefusal = sent[7]?.params?.requestId;
  assert.equal(typeof idRefused, 'string');
  assert.notEqual(idAfterRefusal, idRefused);

  // Never calls sessions.checkSend for routines.create.
  assert.equal(sent.some(call => call.method === 'sessions.checkSend'), false);
});

test('AppStore.createRoutine clears requestId when current() turns false after reply on first try or retry', async t => {
  const { store } = openApp();
  store.hosts = [{ id: 'h1', name: 'Studio', connection: 'direct', signal: 'connected' }];
  const sent = [];
  const outcomes = [];
  let createdSeq = 0;

  const client = new HostSessions('h1', 'Studio', async raw => {
    const req = JSON.parse(raw);
    sent.push({ method: req.method, params: req.params });
    const next = outcomes.shift() ?? { ok: true };
    if (next.throwError) throw next.throwError;
    if (next.beforeReply) next.beforeReply();
    createdSeq += 1;
    client.receive({
      type: 'response',
      id: req.id,
      result: {
        id: `r-${createdSeq}`,
        name: req.params.name,
        prompt: req.params.prompt,
        agentId: req.params.agentId,
        projectPath: req.params.projectPath,
        options: req.params.options,
        trigger: req.params.trigger,
        scope: req.params.scope,
        timeLimitMinutes: req.params.timeLimitMinutes,
        enabled: true,
      },
    });
  }, () => {});
  store.clients.set('h1', client);
  t.after(() => client.close());

  const makeDraft = name => ({
    name,
    prompt: 'Check build',
    agentId: 'codex',
    projectPath: '/repo/app',
    options: [],
    schedule: kit.standardRoutineSchedule(),
    scope: { level: 'read', web: false },
    timeLimitMinutes: 30,
  });

  // Case A: current() turns false after reply on the first attempt -> throws Routine changed, not inserted, next create rotates requestId.
  {
    const draft = makeDraft('First try changed');
    let alive = true;
    outcomes.push({ beforeReply: () => { alive = false; } });
    await assert.rejects(() => store.createRoutine('h1', draft, () => alive), /Routine changed/);
    assert.equal(store.routines.some(r => r.name === draft.name), false);
    const id1 = sent.at(-1).params.requestId;

    outcomes.push({ ok: true });
    const created = await store.createRoutine('h1', draft, () => true);
    assert.equal(created.name, draft.name);
    assert.equal(store.routines.some(r => r.id === created.id), true);
    const id2 = sent.at(-1).params.requestId;
    assert.notEqual(id2, id1);
  }

  // Case B: timeout on first attempt, then current() turns false after reply on retry -> throws Routine changed, not inserted, next create rotates requestId.
  {
    const draft = makeDraft('Retry changed');
    outcomes.push({ throwError: new Error('timeout') });
    await assert.rejects(() => store.createRoutine('h1', draft, () => true), /timeout/);
    const idTimeout = sent.at(-1).params.requestId;

    let alive = true;
    outcomes.push({ beforeReply: () => { alive = false; } });
    await assert.rejects(() => store.createRoutine('h1', draft, () => alive), /Routine changed/);
    assert.equal(store.routines.some(r => r.name === draft.name), false);
    const idRetry = sent.at(-1).params.requestId;
    assert.equal(idRetry, idTimeout);

    outcomes.push({ ok: true });
    const created = await store.createRoutine('h1', draft, () => true);
    assert.equal(created.name, draft.name);
    const idNext = sent.at(-1).params.requestId;
    assert.notEqual(idNext, idTimeout);
  }
});

test('AppStore.duplicateRoutine reuses requestId across unanswered retries, rotates after reply, and isolates different routines', async t => {
  const { store } = openApp();
  store.hosts = [{ id: 'h1', name: 'Studio', connection: 'direct', signal: 'connected' }];
  const sent = [];
  const outcomes = [];
  let createdSeq = 0;

  const client = new HostSessions('h1', 'Studio', async raw => {
    const req = JSON.parse(raw);
    sent.push({ method: req.method, params: req.params });
    if (req.method !== 'routines.create') {
      client.receive({ type: 'response', id: req.id, result: {} });
      return;
    }
    const next = outcomes.shift() ?? { ok: true };
    if (next.throwError) throw next.throwError;
    createdSeq += 1;
    client.receive({
      type: 'response',
      id: req.id,
      result: {
        id: `copy-${createdSeq}`,
        name: req.params.name,
        prompt: req.params.prompt,
        agentId: req.params.agentId,
        projectPath: req.params.projectPath,
        options: req.params.options,
        trigger: req.params.trigger,
        scope: req.params.scope,
        timeLimitMinutes: req.params.timeLimitMinutes,
        enabled: false,
      },
    });
  }, () => {});
  store.clients.set('h1', client);
  t.after(() => client.close());

  const source = id => protocol.parseRoutine({
    id,
    name: 'Daily',
    prompt: 'Check status',
    agentId: 'codex',
    projectPath: '/repo/app',
    trigger: { kind: 'schedule', schedule: kit.standardRoutineSchedule() },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 30,
    enabled: true,
  }, 'h1');

  const rowA = source('r-a');
  const rowB = source('r-b');

  // 1. Timeout on first duplicate of rowA -> retry reuses the exact same requestId.
  outcomes.push({ throwError: new Error('timeout') });
  await assert.rejects(() => store.duplicateRoutine('h1', rowA, 'copy', () => true), /timeout/);
  const idA1 = sent.at(-1).params.requestId;
  assert.equal(typeof idA1, 'string');
  assert.ok(idA1.length > 0);

  // 2. Duplicating a different routine rowB (even with identical fields) uses an independent requestId.
  outcomes.push({ ok: true });
  await store.duplicateRoutine('h1', rowB, 'copy', () => true);
  const idB1 = sent.at(-1).params.requestId;
  assert.equal(typeof idB1, 'string');
  assert.notEqual(idB1, idA1);

  // Retrying rowA still reuses idA1.
  outcomes.push({ ok: true });
  const copyA1 = await store.duplicateRoutine('h1', rowA, 'copy', () => true);
  assert.equal(copyA1.enabled, false);
  const idA2 = sent.at(-1).params.requestId;
  assert.equal(idA2, idA1);

  // 3. After a reply arrives, duplicating rowA again rotates to a new requestId.
  outcomes.push({ ok: true });
  await store.duplicateRoutine('h1', rowA, 'copy', () => true);
  const idA3 = sent.at(-1).params.requestId;
  assert.notEqual(idA3, idA1);

  assert.equal(sent.some(call => call.method === 'sessions.checkSend'), false);
});
