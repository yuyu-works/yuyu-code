import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import { openApp } from './app-store.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as words from '../main/ets/yuyu/YuyuWorkflowText.ts';

function entry(id) {
  return {
    id, source: 'user', name: id, approval: 'approved', hash: 'current', pins: {}, problems: [],
    workflow: {
      format: 2, name: id, description: '', locales: {}, sendBackLimit: 3,
      steps: [{ id: 'one', name: 'One', prompt: 'Go', by: 'agent', handIn: 'note', youReview: false,
        reviewOf: [], tools: { mcp: [], skills: [] }, outcomes: [{ name: 'OK', to: [], end: 'done' }] }],
    },
  };
}

function broken() {
  return { ...entry('draft'), workflow: null, approval: 'pending', file: '/private/location/plan.yaml',
    problems: [{ at: 'line 4', message: 'Missing step name' }, { at: 'line 9', message: 'Missing prompt' }] };
}

function library(raw = broken(), options = {}) {
  const lock = { isLocked: false, lockCount: 0 };
  const { store } = openApp(new Map(), { securityLock: lock });
  const version = Object.hasOwn(options, 'hostVersion') ? options.hostVersion : '0.2.18';
  store.hosts = [{ ...store.hosts[0], version }];
  const client = store.clients.get('h1');
  const writes = [];
  const opened = [];
  let pairing = 'first';
  store.hostPairingKey = () => pairing;
  const receive = value => {
    const request = client.wire.listWorkflows();
    const reply = client.wire.receive({ type: 'response', id: request.id,
      result: [entry('before'), value, entry('after')] });
    store.setWorkflowList('h1', reply.workflows, reply.unreadableWorkflows);
  };
  receive(raw);
  client.call = async (req, _, current, mode) => {
    writes.push({ req, current, mode });
    return client.wire.receive({ type: 'response', id: req.id, result: null });
  };
  const parts = { ...kit, ...words, HostCallError, ...load('theme/WorkflowStrings.ets', kit) };
  Object.assign(parts, load('pages/WorkflowFileProblem.ets', parts));
  const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', parts);
  const page = Object.assign(new WorkflowLibraryPage.struct(), {
    hostId: 'h1', store, palette: {}, lang: 'en', onOpenWorkflow: (...args) => opened.push(args),
  });
  const button = label => controls(page).find(c => c.label === label)?.press;
  return { lock, page, store, writes, client, opened, receive, button, parts, repair: () => { pairing = 'replacement'; } };
}

test('a rejected file keeps its place, name and problems without a route to run or approve it', () => {
  const { page, store, opened, writes, button } = library();
  assert.match(String(textOn(page)), /before.*plan\.yaml.*Missing step name.*after/s);
  assert.doesNotMatch(String(textOn(page)), /private|\bApprove\b|Needs approval|Retry|\bRun\b/);
  assert.deepEqual(store.startableWorkflows('h1').map(w => w.id), ['before', 'after']);
  assert.equal(store.workflowFor('h1', 'draft'), undefined);
  assert.equal(store.unreadableWorkflows[0].index, 1);
  assert.ok(!controls(page).some(c => c.label.includes('plan.yaml')));
  button('Show reason')();
  assert.match(String(textOn(page)), /line 9.*Missing prompt/s);
  controls(page).find(c => c.label.includes('after')).press();
  assert.deepEqual(opened, [['h1', 'after']]);
  assert.deepEqual(writes, []);
});

test('only recognized, removable files on a connected computer offer removal', () => {
  for (const override of [{ source: 'official' }, { source: 'plugin' }, { origin: { kind: 'plugin' } },
    { source: 'future' }, { id: '../draft' }, { id: '' }, { workflow: { steps: null } }]) {
    const { page, button } = library({ ...broken(), ...override });
    assert.match(String(textOn(page)), /plan\.yaml.*Missing step name/s);
    assert.ok(button('Show reason'));
    assert.equal(button('Remove'), undefined);
  }
  const { store, button } = library();
  store.hosts = [{ ...store.hosts[0], signal: 'offline' }];
  assert.ok(button('Show reason'));
  assert.equal(button('Remove'), undefined);
});

test('a confirmation cannot remove a repaired, replaced or newly paired file', async () => {
  for (const change of ['fixed', 'changed', 'pairing', 'lock', 'none']) {
    const { page, writes, button, receive, repair, lock } = library();
    button('Remove')();
    const confirm = button('Remove file');
    assert.equal(writes.length, 0);
    if (change === 'fixed') receive(entry('draft'));
    if (change === 'changed') receive({ ...broken(), problems: [{ at: 'line 3', message: 'New reason' }] });
    if (change === 'pairing') repair();
    if (change === 'lock') lock.lockCount++;
    confirm();
    confirm();
    await tick();
    if (change === 'changed') assert.match(String(textOn(page)), /New reason/);
    assert.equal(writes.length, change === 'none' ? 1 : 0, change);
    if (change === 'none') {
      assert.equal(writes[0].mode, 'noReplay');
      assert.equal(writes[0].req.method, 'workflows.remove');
      assert.deepEqual(writes[0].req.params, { workflowId: 'draft' });
    }
  }
});

test('a damaged list record without a file keeps the existing read-only retry', () => {
  const { button, page } = library({ name: 'Damaged', id: 'damaged', source: 'user' });
  assert.match(String(textOn(page)), /before.*Damaged.*Retry.*after/s);
  assert.equal(button('Remove'), undefined);
});

test('a queued removal checks the connection again and an unsupported removal disappears', async () => {
  const { page, store, button, client } = library();
  let guard;
  let reject;
  client.call = (_req, _, current) => {
    guard = current;
    return new Promise((_, fail) => { reject = fail; });
  };
  button('Remove')();
  button('Remove file')();
  assert.equal(guard(), true);
  store.connections.get('h1').connectionGeneration = 2;
  assert.equal(guard(), false);
  reject(new Error('offline'));
  await tick();
  button('Remove')();
  button('Remove file')();
  reject(new HostCallError('unknown_method', 'Not supported'));
  await tick();
  assert.equal(button('Remove'), undefined);
  assert.ok(button('Show reason'));
  assert.match(String(textOn(page)), /Removal not confirmed/);
});

test('older or unversioned computers hide broken-file removal while keeping the reason visible', async () => {
  const { parts } = library();
  assert.equal(typeof parts.hostRemovesBrokenWorkflowFileSafely, 'function');
  for (const unsafe of [undefined, '', '   ', 'unknown', '0.2', '0.0.0', '0.1.99', '0.2.17', 'v0.2.17', '0.2.18-rc.1']) {
    assert.equal(parts.hostRemovesBrokenWorkflowFileSafely(unsafe), false, String(unsafe));
  }
  for (const safe of ['0.2.18', 'v0.2.18', ' 0.2.18+build.1 ', '0.2.19', '0.2.19-rc.1', '0.3.0', '1.0.0']) {
    assert.equal(parts.hostRemovesBrokenWorkflowFileSafely(safe), true, safe);
  }

  for (const version of [undefined, '', 'unknown', '0.0.0', '0.2.17', '0.2.18-rc.1']) {
    const { page, writes, button } = library(broken(), { hostVersion: version });
    assert.match(String(textOn(page)), /plan\.yaml.*Missing step name/s);
    assert.ok(button('Show reason'));
    assert.equal(button('Remove'), undefined, String(version));
    assert.deepEqual(writes, []);
  }

  // A version downgrade or loss while confirming blocks dispatch before sending workflows.remove.
  const { store, writes, button } = library(broken(), { hostVersion: '0.2.18' });
  button('Remove')();
  const confirm = button('Remove file');
  assert.ok(confirm);
  store.hosts = [{ ...store.hosts[0], version: '0.2.17' }];
  confirm();
  await tick();
  assert.deepEqual(writes, []);
});
