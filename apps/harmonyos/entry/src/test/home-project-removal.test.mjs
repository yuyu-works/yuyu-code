import * as projectToolsText from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { homeProjectRunningCount } from '../../../yuyu_kit/src/main/ets/model/HomeDisplay.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { openApp } from './app-store.mjs';

const session = (id, extra = {}) => ({ id, agentId: 'codex', origin: 'user', status: 'ready',
  projectPath: '/code', updatedAt: 1, ...extra });

function removal({ holdRemoval = false, parity = false } = {}) {
  const queued = Promise.withResolvers();
  const { store } = openApp(new Map());
  const securityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const pending = new Map();
  const sent = [];
  const notices = [];
  const reads = [];
  const list = (host, records) => {
    const { wire } = store.clients.get(host);
    wire.receive({ type: 'response', id: wire.listSessions().id, result: records });
  };
  const hosts = ['a', 'b'].map(id => ({ id, name: 'Computer ' + id, signal: 'connected' }));
  Object.assign(store, {
    hosts, workflowOwner: () => 'owner', hostConnectionGeneration: () => 1, hostPairingKey: id => id,
    isHostConnected: () => true, saveListsToCache() {}, showToast(message) { notices.push(message); },
  });
  const rows = hosts.map(({ id }) => {
    const project = { path: '/code', name: id === 'a' ? 'Alpha' : 'Beta' };
    const wire = new LiveSessions(id, 'Computer ' + id);
    store.clients.set(id, { wire, call: async (request, upload, current, mode) => {
      if (request.method === 'updates.runningWork') return { workingSessionIds: [] };
      if (request.method === 'sessions.list') {
        reads.push(id);
        return wire.receive({ type: 'response', id: request.id, result: [session('old', { archivedAt: 4 })] });
      }
      if (request.method === 'sessions.runningWork' && pending.has(id)) return { runningWork: [] };
      if (request.method === 'sessions.runningWork') return new Promise(resolve => {
        pending.set(id, () => resolve({ runningWork: [] }));
      });
      sent.push({ id, method: request.method, path: request.params.path, current, mode });
      return holdRemoval ? queued.promise : {};
    } });
    store.receiveUpdate(id, { projects: [project] });
    list(id, [session('s')]);
    return { hostId: id, project, line: { kind: 'recent' }, nodes: [{ session: { id: id + '/s' } }] };
  });
  // Leave the list offscreen and draw the actual confirmation and its buttons.
  const offscreen = new Proxy({}, { get: () => () => offscreen });
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
    ...load('theme/ProjectStrings.ets'), ...projectToolsText, List: () => offscreen, scaledFont: n => n, IOS_PARITY_UI: parity,
    homeProjectRunningCount,
    emptyInstanceSnapshot: () => ({}), PersistentStorage: { persistProp() {} },
    securityLock, accountSession: { sessionGeneration: 1 }, formatCount,
  });
  const tab = Object.assign(new HomeSessionsTab.struct(), { store, strings: { language: 'en' }, palette: {} });
  const remove = () => controls(tab).find(c => c.label === 'Remove').press();
  return { tab, store, rows, pending, sent, remove, securityLock, list, notices, reads, queued };
}

test('classic Home keeps the offline removal question and reports failure without sending', async () => {
  const { tab, store, rows, pending, reads, sent, notices, remove } = removal();
  store.isHostConnected = () => false;
  store.clients.delete('a');
  rows[0].line = { kind: 'running', nodes: rows[0].nodes };
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /Remove Alpha\?.*Computer a.*1 running session stops/);
  assert.doesNotMatch(textOn(tab), /This removes/);
  controls(tab).find(c => c.label === 'Cancel').press();
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(notices, []);

  await tab.beginRemoveProject(rows[0]);
  remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(notices, ['Couldn’t remove the project']);
  assert.deepEqual(reads, []);
  assert.equal(pending.size, 0);
  assert.deepEqual(sent, []);
});

test('an offline question cannot remove a project when the computer reconnects', async () => {
  for (const parity of [false, true]) {
    const { tab, store, rows, pending, reads, sent, remove } = removal({ parity });
    store.isHostConnected = () => false;
    await tab.beginRemoveProject(rows[0]);
    if (parity) {
      assert.equal(tab.removeTarget, null);
      continue;
    }
    assert.match(textOn(tab), /Remove Alpha\?/);
    store.isHostConnected = () => true;
    store.hostConnectionGeneration = () => 2;
    remove();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tab.removeTarget, null);
    assert.deepEqual(reads, []);
    assert.equal(pending.size, 0);
    assert.deepEqual(sent, []);
  }
});

test('the removal button acts on the project named by the visible confirmation', async () => {
  const { tab, rows, pending, sent, remove } = removal();
  const first = tab.beginRemoveProject(rows[0]);
  const second = tab.beginRemoveProject(rows[1]);
  pending.get('b')();
  await second;
  assert.match(textOn(tab), /Beta.*Computer b/);
  pending.get('a')();
  await first;
  assert.match(textOn(tab), /Beta.*Computer b/);
  remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.map(s => [s.id, s.method, s.path]), [['b', 'projects.remove', '/code']]);
});

test('a previous removal cannot return after cancellation or a change of connection', async () => {
  for (const change of ['cancel', 'lock', 'connection', 'project', 'leave']) {
    const { tab, store, rows, pending, sent, securityLock } = removal();
    const first = tab.beginRemoveProject(rows[0]);
    if (change === 'cancel') {
      const second = tab.beginRemoveProject(rows[1]);
      pending.get('b')();
      await second;
      controls(tab).find(c => c.label === 'Cancel').press();
    }
    if (change === 'lock') securityLock.lockCount++;
    if (change === 'connection') store.hostConnectionGeneration = () => 2;
    if (change === 'project') store.hostProjectsByHost.a = [];
    if (change === 'leave') tab.aboutToDisappear();
    pending.get('a')();
    await first;
    assert.equal(tab.removeTarget, null, change);
    assert.equal(sent.length, 0);
  }
});

test('removal uses the same connection through confirmation and queueing', async () => {
  for (const stage of ['before', 'queued']) {
    const { tab, store, rows, pending, sent, queued } = removal({ holdRemoval: true });
    const reading = tab.beginRemoveProject(rows[0]);
    pending.get('a')();
    await reading;
    assert.match(textOn(tab), /Alpha/);
    const button = controls(tab).find(c => c.label === 'Remove');
    if (stage === 'before') store.hostPairingKey = () => 'changed';
    button.press();
    if (stage === 'before') {
      assert.equal(sent.length, 0);
      continue;
    }
    button.press();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].mode, 'noReplay');
    assert.equal(sent[0].current(), true);
    store.hostConnectionGeneration = () => 2;
    assert.equal(sent[0].current(), false);
    queued.resolve({});
  }
});

test('an empty project row still confirms the archived sessions on its computer', async () => {
  const { tab, rows, list } = removal();
  rows[0].nodes = [];
  list('a', [session('old', { archivedAt: 4 }), session('elsewhere', { projectPath: '/other' })]);
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /1 session.*1 archived/);
  tab.strings = { language: 'zh-CN' };
  assert.match(textOn(tab), /移除 1 个会话.*1 个已归档/);
});

test('removal counts the folders owned by this project, including hidden descendants, only once', async () => {
  const { tab, rows, list, store, pending } = removal();
  rows[0].project.folders = ['/code', '/extra', '/other', '/shared'];
  store.hostProjectsByHost.a.push({ path: '/other', folders: ['/other', '/shared'] });
  list('a', [
    session('one'), session('old', { archivedAt: 2, projectPath: '/extra' }),
    session('child', { origin: 'subagent', parentId: 'old', projectPath: '/elsewhere' }),
    session('bot', { origin: 'bot_work', projectPath: '/shared', projectOwner: '/code', archivedAt: 3 }),
    session('other', { projectPath: '/other' }), session('shared', { projectPath: '/shared', projectOwner: '/other' }),
    session('unrelated', { projectPath: '/code-copy' }), session('scratch', { scratch: true }),
    session('task', { origin: 'task' }), session('task-child', { origin: 'subagent', parentId: 'task' }),
    session('run', { origin: 'routine', archivedAt: 4 }), session('draft', { prepared: true }),
  ]);
  const query = tab.beginRemoveProject(rows[0]);
  pending.get('a')();
  await query;
  assert.match(textOn(tab), /4 sessions.*3 archived/);
});

test('an incomplete list must be read on the selected computer before confirming', async () => {
  const { tab, rows, store, notices, reads, pending } = removal();
  rows[0].nodes = [];
  store.clients.get('a').wire.markSessionsNeedSync();
  tab.strings = { language: 'zh-CN' };
  const reading = tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  assert.match(notices.join(' '), /还没读全/);
  assert.equal(pending.size, 0);
  await reading;
  assert.deepEqual(reads, ['a']);
  assert.match(textOn(tab), /移除 1 个会话.*1 个已归档/);
});

test('a change during the running check or confirmation refreshes the question, including equal totals', async () => {
  const { tab, rows, list, pending, sent, remove } = removal();
  const reading = tab.beginRemoveProject(rows[0]);
  list('a', [session('old', { archivedAt: 2 }), session('another', { archivedAt: 3 })]);
  pending.get('a')();
  await reading;
  assert.match(textOn(tab), /2 sessions.*2 archived/);
  const stale = controls(tab).find(c => c.label === 'Remove');
  list('a', [session('replacement', { archivedAt: 4 }), session('another', { archivedAt: 3 })]);
  stale.press();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, []);
  assert.match(textOn(tab), /2 sessions.*2 archived/);
  stale.press();
  assert.deepEqual(sent, []);
  list('a', [session('last', { archivedAt: 5 })]);
  remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, []);
  assert.match(textOn(tab), /1 session.*1 archived/);
  remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 1);
  list('a', []);
  assert.equal(sent[0].current(), false);
});

test('a failed read cannot confirm an empty project and a complete empty list can', async () => {
  const { store, tab, rows, sent, list } = removal();
  rows[0].nodes = [];
  const client = store.clients.get('a');
  store.failedListHosts = ['a'];
  const call = client.call;
  client.call = async () => { throw new Error('offline'); };
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(sent, []);
  list('a', []);
  client.call = call;
  store.failedListHosts = [];
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /0 sessions.*0 archived/);
});

test('a reconnect needs current project ownership even after the session list arrives', async () => {
  const { store, tab, rows, list, sent } = removal();
  const client = store.clients.get('a');
  const call = client.call;
  const previous = [rows[0].project, { path: '/extra', name: 'Extra' }];
  store.receiveUpdate('a', { projects: previous });
  assert.ok(store.projectRemovalImpact('a', '/code'));
  store.hostConnectionGeneration = () => 2;
  const reply = Promise.withResolvers();
  let reads = 0;
  client.call = async (request, ...args) => {
    if (request.method !== 'projects.list') return call(request, ...args);
    if (++reads === 1) return reply.promise;
    throw new Error('offline');
  };
  const reading = store.readProjectList('a', client);
  list('a', [session('moved', { projectPath: '/extra', projectOwner: '/code', archivedAt: 1 })]);
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(sent, []);
  assert.deepEqual(store.projectsForHost('a'), previous);
  reply.resolve({ projects: [{ ...rows[0].project, folders: ['/code', '/extra'] }] });
  await reading;
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /1 session.*1 archived/);
});

test('a project folder added while the dialog is open must be confirmed again', async () => {
  const { store, tab, rows, list, remove, sent } = removal();
  rows[0].nodes = [];
  store.hosts[0].platform = 'win32';
  rows[0].project.path = 'C:/Code';
  list('a', [
    session('old', { archivedAt: 2, projectPath: 'c:\\code\\' }),
    session('second', { archivedAt: 3, projectPath: 'd:\\Extra' }),
  ]);
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /1 session.*1 archived/);
  store.hostProjectsByHost.a = [{ ...rows[0].project, folders: ['D:/extra/'] }];
  remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, []);
  assert.match(textOn(tab), /2 sessions.*2 archived/);
});

test('removing a project stops its running workflow step without removing its history', async () => {
  const { tab, rows, list, store } = removal();
  list('a', []);
  const wire = store.clients.get('a').wire;
  wire.receive({ type: 'session.summary', summary: session('go', { origin: 'task', status: 'running' }) });
  store.readRunningWork = async () => [];
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /0 sessions.*1 running/i);
  const impact = store.projectRemovalImpact('a', '/code');
  assert.deepEqual(impact.removedIds, []);
  assert.deepEqual(impact.runningIds, ['a/go']);
});

test('the same running step, routine and Bot count once each, on their own computer and in their own folder', async () => {
  const { tab, rows, list, store } = removal();
  rows[0].project.folders = ['/extra'];
  list('a', [session('bot', { origin: 'bot_work', status: 'running' }), session('ordinary'),
    session('elsewhere', { projectPath: '/other', status: 'running' })]);
  const task = { hostId: 'a', projectPath: '/extra', status: 'running', running: true,
    steps: [{ sessionId: 'step', state: 'running' }, { sessionId: 'done', state: 'done' }] };
  store.tasks = [task, { ...task, hostId: 'b', steps: [{ sessionId: 'foreign', state: 'running' }] }];
  store.routines = [{ hostId: 'a', projectPath: '/code', activeRun: { sessionId: 'tick' } }];
  store.readRunningWork = async () => ['bot', 'ordinary', 'ordinary', 'elsewhere']
    .map(sessionId => ({ sessionId, turn: true }));
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget.sessionCount, 2);
  assert.equal(tab.removeTarget.runningCount, 4);
  const impact = store.projectRemovalImpact('a', '/code');
  assert.deepEqual(impact.runningIds.slice().sort(), ['a/bot', 'a/step', 'a/tick']);
});

for (const stage of ['confirmation', 'queue']) {
  test('a session starting during ' + stage + ' invalidates the old project removal', async () => {
    const { tab, rows, list, store, sent, queued } = removal({ holdRemoval: stage === 'queue' });
    store.readRunningWork = async () => [];
    await tab.beginRemoveProject(rows[0]);
    const target = tab.removeTarget;
    const sending = stage === 'queue' ? tab.confirmRemoveProject(target) : undefined;
    if (sending) {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(sent[0].current(), true);
    }
    list('a', [session('s', { status: 'running' })]);
    if (stage === 'queue') {
      assert.equal(sent.length, 1);
      const allowed = sent[0].current();
      queued.resolve({});
      await sending;
      assert.equal(allowed, false);
    } else {
      await tab.confirmRemoveProject(target);
      assert.deepEqual(sent, []);
      assert.match(textOn(tab), /1 running/);
    }
  });
}

test('substituting another running session invalidates confirmation even at equal counts', async () => {
  const { tab, rows, list, store, sent } = removal();
  store.readRunningWork = async () => [];
  list('a', [session('one', { status: 'running' }), session('two')]);
  await tab.beginRemoveProject(rows[0]);
  const target = tab.removeTarget;
  list('a', [session('one'), session('two', { status: 'running' })]);
  await tab.confirmRemoveProject(target);
  assert.deepEqual(sent, []);
  assert.notEqual(tab.removeTarget.request, target.request);
  assert.equal(tab.removeTarget.runningCount, 1);
});

for (const origin of ['task', 'routine']) {
  test('cold removal resolves the hidden ' + origin + ' parent before counting its children', async () => {
    const { tab, rows, store, list, sent } = removal();
    list('a', [session('old', { archivedAt: 2 }),
      session('sub', { origin: 'subagent', parentId: 'hidden' }),
      session('second', { origin: 'subagent', parentId: 'hidden' })]);
    const client = store.clients.get('a');
    const call = client.call;
    const requested = [];
    client.call = async request => {
      if (request.method !== 'sessions.summary') return call(request);
      requested.push(request.params.sessionId);
      const summary = session('hidden', { origin, status: 'running' });
      return client.wire.receive({ type: 'response', id: request.id, result: { summary } });
    };
    store.readRunningWork = async () => [];
    const read = tab.beginRemoveProject(rows[0]);
    assert.equal(tab.removeTarget, null);
    await read;
    assert.deepEqual(requested, ['hidden']);
    assert.deepEqual(sent, []);
    assert.match(textOn(tab), /1 session.*1 archived.*1 running/i);
    assert.deepEqual(store.projectRemovalImpact('a', '/code').removedIds, ['a/old']);
    assert.equal(client.wire.allSummaries().has('hidden'), false);
  });
}

test('an unresolved parent cannot turn a subagent into a removable session', async () => {
  const { tab, rows, store, list, notices } = removal();
  list('a', [session('sub', { origin: 'subagent', parentId: 'missing' })]);
  store.clients.get('a').call = async () => { throw new Error('unavailable'); };
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  assert.match(notices.join(' '), /incomplete/);
});

test('running work is read again when an equally sized set changes while confirming', async () => {
  const { tab, rows, store, list, sent } = removal();
  list('a', [session('one'), session('two')]);
  let busy = 'one';
  store.readRunningWork = async () => [{ sessionId: busy, turn: true }];
  await tab.beginRemoveProject(rows[0]);
  const first = tab.removeTarget;
  assert.equal(first.runningCount, 1);
  busy = 'two';
  await tab.confirmRemoveProject(first);
  assert.deepEqual(sent, []);
  assert.notEqual(tab.removeTarget.request, first.request);
  assert.equal(tab.removeTarget.runningCount, 1);
  await tab.confirmRemoveProject(tab.removeTarget);
  assert.equal(sent.length, 1);
});

test('a late reply cannot count both the previous turn and the one that replaced it', async () => {
  const { tab, rows, store, list } = removal();
  list('a', [session('one', { status: 'running' }), session('two')]);
  const first = Promise.withResolvers();
  let checks = 0;
  store.readRunningWork = async () => ++checks === 1 ? first.promise : [];
  const showing = tab.beginRemoveProject(rows[0]);
  list('a', [session('one'), session('two', { status: 'running' })]);
  first.resolve([{ sessionId: 'one', turn: true }]);
  await showing;
  assert.equal(tab.removeTarget.runningCount, 1);
  assert.equal(checks, 2);
});

test('a lookup for a previous connection cannot resolve the next connection’s parent', async () => {
  const { tab, store, list, rows } = removal();
  const client = store.clients.get('a');
  const reply = Promise.withResolvers();
  let started = false;
  list('a', [session('sub', { origin: 'subagent', parentId: 'parent' })]);
  client.call = async request => {
    started = true;
    await reply.promise;
    return client.wire.receive({ type: 'response', id: request.id,
      result: { summary: session('parent', { origin: 'task' }) } });
  };
  const reading = tab.beginRemoveProject(rows[0]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(started);
  store.hostConnectionGeneration = () => 2;
  reply.resolve();
  await reading;
  assert.equal(tab.removeTarget, null);
  assert.equal(store.projectRemovalImpact('a', '/code'), undefined);
});

test('cold removal also finds a running step before either the task list or its session arrives', async () => {
  const { tab, rows, store, list, sent } = removal();
  list('a', [session('old', { archivedAt: 1 })]);
  const client = store.clients.get('a');
  const call = client.call;
  let busy = ['go', 'elsewhere'];
  client.call = async (request, ...args) => {
    if (request.method === 'updates.runningWork') {
      return client.wire.receive({ type: 'response', id: request.id,
        result: { sessions: busy.map(sessionId => ({ sessionId })) } });
    }
    if (request.method === 'sessions.summary') {
      const id = request.params.sessionId;
      const summary = session(id, { projectPath: id === 'go' ? '/code' : '/other', origin: 'task', status: 'running' });
      return client.wire.receive({ type: 'response', id: request.id, result: { summary } });
    }
    return call(request, ...args);
  };
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /1 session.*1 archived.*1 running/i);
  busy = ['elsewhere'];
  await tab.confirmRemoveProject(tab.removeTarget);
  assert.equal(sent.length, 0);
  assert.equal(tab.removeTarget.runningCount, 0);
});

test('removal requires a successful work check before showing and accepting the confirmation', async () => {
  const { store, tab, rows, sent, notices } = removal();
  const client = store.clients.get('a');
  const call = client.call;
  let failed = false;
  client.call = async (request, ...args) => {
    if (request.method !== 'sessions.runningWork') return call(request, ...args);
    if (failed) throw new Error('timeout');
    return { runningWork: [] };
  };
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget.runningCount, 0);
  failed = true;
  await tab.confirmRemoveProject(tab.removeTarget);
  assert.deepEqual(sent, []);
  assert.equal(tab.removingProject, false);
  assert.equal(tab.removeTarget, null);
  assert.match(notices.at(-1), /incomplete/);
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  failed = false;
  await tab.beginRemoveProject(rows[0]);
  await tab.confirmRemoveProject(tab.removeTarget);
  assert.deepEqual(sent.map(item => item.method), ['projects.remove']);
});

test('an incomplete work reply is not a confirmed empty list', async () => {
  const { store, tab, rows } = removal();
  const client = store.clients.get('a');
  const call = client.call;
  for (const result of [{}, { sessions: [{ turn: true }] }]) {
    client.call = async (request, ...args) => request.method === 'sessions.runningWork'
      ? client.wire.receive({ type: 'response', id: request.id, result }) : call(request, ...args);
    await tab.beginRemoveProject(rows[0]);
    assert.equal(tab.removeTarget, null);
  }
});

test('an unreadable running session cannot leave the confirmation busy or authorize removal', async () => {
  const { store, tab, rows, sent, list } = removal();
  list('a', []);
  await tab.beginRemoveProject(rows[0]);
  const client = store.clients.get('a');
  client.call = async request => request.method === 'updates.runningWork' ?
    { workingSessionIds: ['unreadable'] } : { result: {} };
  await tab.confirmRemoveProject(tab.removeTarget);
  assert.equal(tab.removingProject, false);
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(sent, []);
});

test('a parent lookup no longer contributes after the only referring child leaves the list', async () => {
  const { store, list } = removal();
  list('a', [session('child', { origin: 'subagent', parentId: 'hidden' })]);
  const client = store.clients.get('a');
  client.call = async () => ({ result: { summary: session('hidden', { origin: 'routine', status: 'running' }) } });
  await store.readProjectRemovalLists('a');
  assert.deepEqual(store.projectRemovalImpact('a', '/code').runningIds, ['a/hidden']);
  client.wire.receive({ type: 'session.removed', sessionId: 'child' });
  assert.deepEqual(store.projectRemovalImpact('a', '/code').runningIds, []);
});


test('#2334: an unresolved subagent in an unrelated project does not block removing target project', async () => {
  const { tab, rows, store, list, notices } = removal();
  store.receiveUpdate('a', { projects: [{ path: '/code', name: 'Alpha' }, { path: '/other', name: 'Other' }] });
  list('a', [
    session('one', { projectPath: '/code' }),
    session('subB', { origin: 'subagent', parentId: 'missingB', projectPath: '/other' }),
  ]);
  store.clients.get('a').call = async (request) => {
    if (request.method === 'sessions.runningWork') return { runningWork: [] };
    if (request.method === 'updates.runningWork') return { workingSessionIds: [] };
    throw new Error('unavailable');
  };
  await tab.beginRemoveProject(rows[0]);
  assert.notEqual(tab.removeTarget, null);
  assert.deepEqual(store.projectRemovalImpact('a', '/code')?.removedIds, ['a/one']);
  assert.equal(notices.length, 0);

  // If target project also lists /other in its folders, subB could belong to a target parent and must still block.
  store.receiveUpdate('a', {
    projects: [
      { path: '/code', name: 'Alpha', folders: ['/code', '/other'] },
      { path: '/other', name: 'Other' },
    ],
  });
  assert.equal(store.projectRemovalImpact('a', '/code'), undefined);
});
