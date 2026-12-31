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
  return { ...entry('draft'), workflow: null, approval: 'pending', hash: 'a'.repeat(64), file: '/private/location/plan.yaml',
    problems: [{ at: 'line 4', message: 'Missing step name' }, { at: 'line 9', message: 'Missing prompt' }] };
}

function library(raw = broken(), options = {}) {
  const lock = { isLocked: false, lockCount: 0 };
  const { store } = openApp(new Map(), { securityLock: lock });
  const version = Object.hasOwn(options, 'hostVersion') ? options.hostVersion : '0.2.18';
  store.hosts = [{ ...store.hosts[0], version }];
  const client = store.clients.get('h1');
  const reads = [];
  const writes = [];
  const refreshes = [];
  const opened = [];
  const toasts = [];
  let pairing = 'first';
  let readRaw = Object.hasOwn(options, 'readRaw') ? options.readRaw : raw;
  let readError = options.readError ?? null;
  let listRaw = raw;
  store.hostPairingKey = () => pairing;
  store.showToast = (message) => { toasts.push(message); };
  const receive = value => {
    listRaw = value;
    const request = client.wire.listWorkflows();
    const reply = client.wire.receive({ type: 'response', id: request.id,
      result: [entry('before'), value, entry('after')] });
    store.setWorkflowList('h1', reply.workflows, reply.unreadableWorkflows);
  };
  receive(raw);
  client.call = async (req, _, current, mode) => {
    if (req.method === 'workflows.read') {
      reads.push({ req, current, mode });
      if (readError) throw readError;
      return client.wire.receive({ type: 'response', id: req.id, result: { entry: readRaw, text: 'broken: [' } });
    }
    if (req.method === 'workflows.list') {
      refreshes.push({ req, current, mode });
      return client.wire.receive({ type: 'response', id: req.id,
        result: [entry('before'), listRaw, entry('after')] });
    }
    writes.push({ req, current, mode });
    return client.wire.receive({ type: 'response', id: req.id, result: { remaining: false } });
  };
  const parts = { ...kit, ...words, HostCallError, ...load('theme/Strings.ets'), ...load('theme/WorkflowStrings.ets', kit) };
  Object.assign(parts, load('pages/WorkflowFileProblem.ets', parts));
  const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', parts);
  const page = Object.assign(new WorkflowLibraryPage.struct(), {
    hostId: 'h1', store, palette: {}, lang: 'en', onOpenWorkflow: (...args) => opened.push(args),
  });
  const button = label => controls(page).find(c => c.label === label)?.press;
  return {
    lock, page, store, reads, writes, refreshes, toasts, client, opened, receive, button, parts,
    repair: () => { pairing = 'replacement'; },
    setReadRaw: value => { readRaw = value; },
    setReadError: error => { readError = error; },
  };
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
    const { page, reads, writes, button, receive, repair, lock } = library();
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
    assert.equal(reads.length, change === 'none' ? 1 : 0, change);
    assert.equal(writes.length, change === 'none' ? 1 : 0, change);
    if (change === 'none') {
      assert.equal(reads[0].req.method, 'workflows.read');
      assert.deepEqual(reads[0].req.params, { workflowId: 'draft' });
      assert.equal(writes[0].mode, 'noReplay');
      assert.equal(writes[0].req.method, 'workflows.removeBroken');
      assert.deepEqual(writes[0].req.params, {
        workflowId: 'draft', file: broken().file, hash: broken().hash,
      });
    }
  }
});

test('confirming re-reads the broken workflow and stops if it changed, recovered, vanished or could not be read', async () => {
  for (const scenario of ['repaired', 'replaced_file', 'changed_problems', 'file_gone', 'not_found', 'read_failed', 'version_dropped', 'unchanged']) {
    const app = library();
    app.button('Remove')();
    const confirm = app.button('Remove file');
    assert.ok(confirm);
    if (scenario === 'repaired') {
      app.setReadRaw(entry('draft'));
    } else if (scenario === 'replaced_file') {
      app.setReadRaw({ ...broken(), file: '/private/location/draft.yml' });
    } else if (scenario === 'changed_problems') {
      app.setReadRaw({ ...broken(), problems: [{ at: 'line 1', message: 'Different reason' }] });
    } else if (scenario === 'file_gone') {
      app.setReadRaw({ ...broken(), problems: [{ at: '', code: 'workflowFile.fileGone', message: 'File gone' }] });
    } else if (scenario === 'not_found') {
      app.setReadError(new HostCallError('not_found', 'Workflow not found'));
    } else if (scenario === 'read_failed') {
      app.setReadError(new Error('Request timed out'));
    } else if (scenario === 'version_dropped') {
      const baseCall = app.client.call;
      app.client.call = async (req, upload, current, mode) => {
        if (req.method === 'workflows.read') {
          const reply = await baseCall(req, upload, current, mode);
          app.store.hosts = [{ ...app.store.hosts[0], version: '0.2.17' }];
          return reply;
        }
        return baseCall(req, upload, current, mode);
      };
    }

    confirm();
    await tick();

    assert.equal(app.reads.length, 1, scenario);
    assert.equal(app.reads[0].req.method, 'workflows.read', scenario);
    assert.equal(app.button('Remove file'), undefined, scenario);

    if (scenario === 'unchanged') {
      assert.equal(app.writes.length, 1, scenario);
      assert.equal(app.writes[0].req.method, 'workflows.removeBroken');
      assert.equal(app.writes[0].mode, 'noReplay');
      assert.equal(app.refreshes.length, 1);
    } else {
      assert.equal(app.writes.length, 0, scenario);
      if (['repaired', 'replaced_file', 'changed_problems', 'file_gone', 'not_found'].includes(scenario)) {
        assert.equal(app.refreshes.length, 1, scenario);
        assert.match(String(textOn(app.page)), /This workflow file has changed\. Check it again\./, scenario);
        assert.equal(app.toasts.length, 1, scenario);
        assert.match(app.toasts[0], /This workflow file has changed\. Check it again\./, scenario);
      } else if (scenario === 'read_failed') {
        assert.equal(app.refreshes.length, 0, scenario);
        assert.match(String(textOn(app.page)), /Removal not confirmed/, scenario);
      } else if (scenario === 'version_dropped') {
        assert.equal(app.refreshes.length, 0, scenario);
      }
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
  assert.match(String(textOn(page)), /on that computer/);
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
    const { page, reads, writes, button } = library(broken(), { hostVersion: version });
    assert.match(String(textOn(page)), /plan\.yaml.*Missing step name/s);
    assert.ok(button('Show reason'));
    assert.equal(button('Remove'), undefined, String(version));
    assert.match(String(textOn(page)), /on that computer/);
    assert.deepEqual(reads, []);
    assert.deepEqual(writes, []);
  }

  // A version downgrade or loss while confirming blocks dispatch before sending workflows.read or workflows.remove.
  const { store, reads, writes, button } = library(broken(), { hostVersion: '0.2.18' });
  button('Remove')();
  const confirm = button('Remove file');
  assert.ok(confirm);
  store.hosts = [{ ...store.hosts[0], version: '0.2.17' }];
  confirm();
  await tick();
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});


test('a broken workflow whose file is already gone does not offer removal', () => {
  for (const problems of [
    [{ at: '', code: 'workflowFile.fileGone', message: 'File gone' }],
    [{ at: 'line 1', message: 'Missing name' }, { at: '', code: 'workflowFile.fileGone', message: 'File gone' }],
  ]) {
    const { page, button } = library({ ...broken(), problems });
    assert.match(String(textOn(page)), /plan\.yaml/s);
    assert.ok(button('Show reason'));
    assert.equal(button('Remove'), undefined);
  }
});


test('confirming stops when a broken workflow file has the same name and problems but a new hash or path', async () => {
  for (const [label, replacement] of [
    ['changed_hash', { ...broken(), hash: 'b'.repeat(64) }],
    ['moved_path', { ...broken(), file: '/other/location/plan.yaml' }],
  ]) {
    const app = library();
    const row = app.store.unreadableWorkflows[0];
    assert.equal(row.hash, broken().hash, label);
    assert.equal(row.filePath, '/private/location/plan.yaml', label);

    app.button('Remove')();
    const confirm = app.button('Remove file');
    assert.ok(confirm, label);
    app.setReadRaw(replacement);
    confirm();
    await tick();

    assert.equal(app.reads.length, 1, label);
    assert.equal(app.writes.length, 0, label);
    assert.equal(app.refreshes.length, 1, label);
    assert.match(String(textOn(app.page)), /This workflow file has changed\. Check it again\./, label);
  }
});

test('the library needs a full path and hash, even with recognizable diagnostics', () => {
  for (const invalid of [{ hash: '' }, { hash: 'short' }, { file: 'plan.yaml' }, { file: '' }]) {
    const app = library({ ...broken(), ...invalid });
    assert.equal(app.button('Remove'), undefined);
    assert.match(String(textOn(app.page)), /on that computer/);
    assert.deepEqual(app.writes, []);
  }
});

test('library removal refreshes the surviving copy after confirmation', async () => {
  const app = library();
  const call = app.client.call;
  app.client.call = async (req, upload, current, mode) => {
    if (req.method === 'workflows.removeBroken') {
      assert.equal(mode, 'noReplay');
      app.receive(entry('draft'));
      return app.client.wire.receive({ type: 'response', id: req.id, result: { remaining: true } });
    }
    return call(req, upload, current, mode);
  };
  app.button('Remove')();
  app.button('Remove file')();
  await tick();
  assert.equal(app.refreshes.length, 1);
  assert.equal(app.store.workflowFor('h1', 'draft')?.workflow?.name, 'draft');
  assert.deepEqual(app.writes, []);
});

test('library confirmation names only the damaged workflow file in both languages', () => {
  for (const [lang, remove, message] of [
    ['en', 'Remove', 'Only this damaged workflow file will be removed.'],
    ['zh-CN', '移除', '只移除这份损坏的工作流文件。'],
  ]) {
    const { page, writes, button } = library();
    page.lang = lang;
    button(remove)();
    assert.ok(String(textOn(page)).includes(message));
    assert.equal(writes.length, 0);
  }
});
