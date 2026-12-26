import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { openApp } from './app-store.mjs';

const session = (id, extra = {}) => ({ id, agentId: 'codex', origin: 'user', status: 'ready',
  projectPath: '/code', updatedAt: 1, ...extra });

function removal() {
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
    store.hostProjectsByHost[id] = [project];
    store.projectsLoadedHosts[id] = true;
    const wire = new LiveSessions(id, 'Computer ' + id);
    store.clients.set(id, { wire, call: async (request, upload, current, mode) => {
      if (request.method === 'sessions.list') {
        reads.push(id);
        return wire.receive({ type: 'response', id: request.id, result: [session('old', { archivedAt: 4 })] });
      }
      if (request.method === 'sessions.runningWork') return new Promise(resolve => {
        pending.set(id, () => resolve({ runningWork: [] }));
      });
      sent.push({ id, method: request.method, path: request.params.path, current, mode });
      return {};
    } });
    list(id, [session('s')]);
    return { hostId: id, project, line: { kind: 'recent' }, nodes: [{ session: { id: id + '/s' } }] };
  });
  // Leave the list offscreen and draw the actual confirmation and its buttons.
  const offscreen = new Proxy({}, { get: () => () => offscreen });
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
    ...load('theme/ProjectStrings.ets'), List: () => offscreen, scaledFont: n => n, IOS_PARITY_UI: false,
    emptyInstanceSnapshot: () => ({}), PersistentStorage: { persistProp() {} },
    securityLock, accountSession: { sessionGeneration: 1 },
  });
  const tab = Object.assign(new HomeSessionsTab.struct(), { store, strings: { language: 'en' }, palette: {} });
  const remove = () => controls(tab).find(c => c.label === 'Remove').press();
  return { tab, store, rows, pending, sent, remove, securityLock, list, notices, reads };
}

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
    const { tab, store, rows, pending, sent } = removal();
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
    assert.equal(sent.length, 1);
    assert.equal(sent[0].mode, 'noReplay');
    assert.equal(sent[0].current(), true);
    store.hostConnectionGeneration = () => 2;
    assert.equal(sent[0].current(), false);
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
  assert.equal(sent.length, 1);
  list('a', []);
  assert.equal(sent[0].current(), false);
});

test('a failed read cannot confirm an empty project and a complete empty list can', async () => {
  const { store, tab, rows, sent, list } = removal();
  rows[0].nodes = [];
  const client = store.clients.get('a');
  store.failedListHosts = ['a'];
  client.call = async () => { throw new Error('offline'); };
  await tab.beginRemoveProject(rows[0]);
  assert.equal(tab.removeTarget, null);
  assert.deepEqual(sent, []);
  list('a', []);
  store.failedListHosts = [];
  await tab.beginRemoveProject(rows[0]);
  assert.match(textOn(tab), /0 sessions.*0 archived/);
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
