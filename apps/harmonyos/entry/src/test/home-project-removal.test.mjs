import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';

function removal() {
  const { store } = openApp(new Map());
  const securityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const pending = new Map();
  const sent = [];
  const wire = store.clients.get('h1').wire;
  const hosts = ['a', 'b'].map(id => ({ id, name: 'Computer ' + id, signal: 'connected' }));
  Object.assign(store, {
    hosts, workflowOwner: () => 'owner', hostConnectionGeneration: () => 1, hostPairingKey: id => id,
    isHostConnected: () => true, saveListsToCache() {}, showToast() {},
  });
  const rows = hosts.map(({ id }) => {
    const project = { path: '/code', name: id === 'a' ? 'Alpha' : 'Beta' };
    store.hostProjectsByHost[id] = [project];
    store.clients.set(id, { wire, call: async (request, upload, current, mode) => {
      if (request.method === 'sessions.runningWork') return new Promise(resolve => {
        pending.set(id, () => resolve({ runningWork: [] }));
      });
      sent.push({ id, method: request.method, path: request.params.path, current, mode });
      return {};
    } });
    return { hostId: id, project, line: { kind: 'recent' }, nodes: [{ session: { id: id + '/s' } }] };
  });
  // Leave the list offscreen and draw the actual confirmation and its buttons.
  const list = new Proxy({}, { get: () => () => list });
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
    ...load('theme/ProjectStrings.ets'), List: () => list, scaledFont: n => n, IOS_PARITY_UI: false,
    emptyInstanceSnapshot: () => ({}), PersistentStorage: { persistProp() {} },
    securityLock, accountSession: { sessionGeneration: 1 },
  });
  const tab = Object.assign(new HomeSessionsTab.struct(), { store, strings: { language: 'en' }, palette: {} });
  const remove = () => controls(tab).find(c => c.label === 'Remove').press();
  return { tab, store, rows, pending, sent, remove, securityLock };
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
