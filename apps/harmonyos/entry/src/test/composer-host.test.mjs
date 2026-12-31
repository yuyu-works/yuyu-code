import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp } from './app-store.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));

function computers() {
  const { store } = openApp();
  store.pruneExpiredPairingRequests = () => {};
  store.hosts = ['a', 'b'].map(id => ({ id, name: id, signal: 'connected', connection: 'direct' }));
  const connect = id => {
    const calls = [];
    const client = new HostSessions(id, id, async raw => calls.push(JSON.parse(raw)), update => store.receiveUpdate(id, update));
    store.clients.set(id, client);
    store.connections.set(id, { connectionGeneration: 1 });
    return {
      calls,
      event: event => client.receive({ type: 'event', event }),
      answer: (index, result) => client.receive({ type: 'response', id: calls[index].id, result }),
      reject: (index, code) => client.receive({ type: 'error', id: calls[index].id, error: { code, message: code } }),
    };
  };
  return { store, a: connect('a'), b: connect('b'), connect };
}

const command = (name, id) => ({ name, description: 'test', origin: id ? { kind: 'plugin', name: 'kit', id } : { kind: 'user' } });

test('command requests coalesce per computer and ignore old connections after switching', async () => {
  const { store, a, b, connect } = computers();
  const old = store.refreshCommands('a');
  void store.refreshCommands('a');
  const other = store.refreshCommands('b');
  assert.deepEqual(a.calls.map(c => [c.method, c.params]), [['commands.list', null]]);
  b.answer(0, { commands: [command('run', 'one'), command('run', 'two'), command('mine'), { name: 'invalid' }] });
  await other;
  assert.deepEqual(store.commandsByHost.b.map(c => [c.name, c.qualifier, c.pluginId]),
    [['run', 'kit', 'one'], ['run', 'kit', 'two'], ['mine', 'user', undefined]]);
  const next = connect('a');
  const latest = store.refreshCommands('a');
  next.answer(0, { commands: [command('fresh')] });
  await latest;
  a.answer(0, { commands: [command('old')] });
  await old;
  assert.deepEqual(store.commandsByHost.a.map(c => c.name), ['fresh']);
  b.event({ type: 'plugins.changed', plugins: [] });
  assert.equal(b.calls[1].method, 'commands.list');
  b.answer(1, { commands: [] });
  await tick();
  assert.deepEqual(store.commandsByHost.b, []);
  const detached = store.refreshCommands('a');
  store.connections.get('a').connectionGeneration++;
  next.answer(1, { commands: [command('late')] });
  await detached;
  assert.notEqual(store.commandsByHost.a?.[0]?.name, 'late');
});

test('an agent option event survives a stale list while other agents and computers still update', async () => {
  const { store, a, b } = computers();
  const first = store.refreshAgentOptions('a');
  const second = store.refreshAgentOptions('b');
  a.event({ type: 'agent.options', options: { agentId: 'pi', startMode: 'fresh' } });
  b.answer(0, [{ agentId: 'pi', startMode: 'other' }]);
  a.answer(0, [{ agentId: 'pi', startMode: 'old' }, { agentId: 'codex', startMode: 'kept' }]);
  await Promise.all([first, second]);
  const modes = () => store.agentOptionsByHost.a.map(o => o.startMode).sort();
  assert.deepEqual(modes(), ['fresh', 'kept']);
  a.event({ type: 'agent.options', options: { agentId: 'pi', startMode: 'newer' } });
  a.event({ type: 'agent.options', options: {} });
  assert.deepEqual(modes(), ['kept', 'newer']);
  assert.equal(store.agentOptionsByHost.b[0].startMode, 'other');
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const original = 'data:image/png;base64,' + png;
const image = { id: 'att', name: 'a.png', type: 'image', mimeType: 'image/png', size: Buffer.from(png, 'base64').length };
function own(store, host) {
  const box = { hostId: host, items: [{ key: 'tile', record: image }] };
  store.attachmentDrafts.set(host + '/s', box);
  store.activeSessionId = host + '/s';
  return box;
}

test('draft images read only from their owner, sharing a pending read but never a different computer cache', async () => {
  const { store, a, b } = computers();
  const cached = new Map([['b', original]]);
  store.deviceCache = { pictures: { of: id => ({ attached: async () => cached.get(id), keepAttached(bytes, mime, key) {
    assert.equal(key, image.id);
    cached.set(id, `data:${mime};base64,` + Buffer.from(bytes).toString('base64'));
  } }) } };
  own(store, 'b');
  assert.equal(await store.readDraftImage('b/s', 'b', 'att', () => true), original);
  assert.equal(b.calls.length, 0);
  own(store, 'a');
  const read = () => store.readDraftImage('a/s', 'a', 'att', () => true);
  const both = [read(), read()];
  await tick();
  assert.deepEqual(a.calls.map(c => [c.method, c.params]), [['attachments.read', { id: 'att' }]]);
  a.answer(0, { mimeType: 'image/png', bytes: Buffer.from(png, 'base64').toString('base64url') });
  assert.deepEqual(await Promise.all(both), [original, original]);
  assert.equal(await read(), original);
  assert.equal(a.calls.length, 1);
  assert.equal(await store.readDraftImage('a/s', 'b', 'att', () => true), undefined);
  assert.equal(b.calls.length, 0);
});

test('late draft originals after closing, removing, disconnecting or changing accounts are discarded', async () => {
  for (const action of ['close', 'remove', 'disconnect', 'account', 'switch']) {
    const { store, a, b } = computers();
    const box = own(store, 'a');
    let open = true;
    const response = store.readDraftImage('a/s', 'a', 'att', () => open);
    await tick();
    if (action === 'close') open = false;
    if (action === 'remove') box.items = [];
    if (action === 'disconnect') store.hosts[0].signal = 'offline';
    if (action === 'account') store.accountConnectionEpoch++;
    if (action === 'switch') own(store, 'b');
    a.answer(0, { mimeType: 'image/png', bytes: png });
    assert.equal(await response, undefined, action);
    assert.equal(box.items.length, action === 'remove' ? 0 : 1);
    assert.equal(b.calls.length, 0);
  }
});

test('refusals, malformed or oversized image bytes leave the draft intact and retryable', async () => {
  const { store, a } = computers();
  const box = own(store, 'a');
  for (const payload of [null, { mimeType: 'text/plain', bytes: png }, { mimeType: 'image/png', bytes: '??' },
    { mimeType: 'image/png', bytes: Buffer.alloc(image.size).toString('base64') },
    { mimeType: 'image/png', bytes: png.slice(0, 20) }, { mimeType: 'image/jpeg', bytes: png },
    { mimeType: 'image/png', bytes: 'a'.repeat(28_000_000) }]) {
    const index = a.calls.length;
    const read = store.readDraftImage('a/s', 'a', 'att', () => true);
    await tick();
    if (payload) a.answer(index, payload);
    else a.reject(index, 'denied');
    assert.equal(await read, undefined);
    assert.deepEqual(box.items, [{ key: 'tile', record: image }]);
  }
  const last = store.readDraftImage('a/s', 'a', 'att', () => true);
  await tick();
  a.reject(a.calls.length - 1, 'unknown_method');
  assert.equal(await last, undefined);
  assert.equal(store.draftImageUnsupported.a, true);
  assert.equal(store.draftImageUnsupported.b, undefined);
  assert.ok(a.calls.every(c => c.method === 'attachments.read'));
});

test('only a confirmed current workflow list can forget a project choice', async () => {
  const { store, a } = computers();
  const old = store.refreshWorkflows('a');
  const current = store.refreshWorkflows('a');
  a.answer(1, [libraryEntry('chosen')]);
  await current;
  a.answer(0, []);
  await old;
  assert.equal(store.workflowFor('a', 'chosen')?.id, 'chosen');
  for (const value of [null, [{}], 'unsupported']) {
    const index = a.calls.length;
    const result = store.refreshWorkflows('a');
    if (value === 'unsupported') a.reject(index, 'unknown_method');
    else a.answer(index, value);
    await result;
    assert.equal(store.workflowsLoadedByHost.a, false);
  }
  const final = store.refreshWorkflows('a');
  a.answer(a.calls.length - 1, []);
  await final;
  assert.equal(store.workflowsLoadedByHost.a, true);
  assert.equal(store.workflowFor('a', 'chosen'), undefined);
});

function libraryEntry(id) {
  return {
    id, source: 'user', name: id, approval: 'approved', hash: 'current', pins: {}, problems: [],
    workflow: {
      format: 2, name: id, description: '', locales: {}, sendBackLimit: 3,
      steps: [{ id: 'one', name: 'One', prompt: 'Go', by: 'agent', handIn: 'note', youReview: false,
        reviewOf: [], tools: { mcp: [], skills: [] }, outcomes: [{ name: 'OK', to: [], end: 'done' }] }],
    },
  };
}

test('a malformed workflow is never actionable and cannot hide its neighbors', async () => {
  const { store, a } = computers();
  for (const key of ['prompt', 'outcomes', 'sendBackLimit', 'to']) {
    const broken = libraryEntry('broken');
    const step = broken.workflow.steps[0];
    if (key === 'sendBackLimit') delete broken.workflow[key];
    else if (key === 'to') delete step.outcomes[0].to;
    else delete step[key];
    const index = a.calls.length;
    const pending = store.refreshWorkflows('a');
    a.answer(index, [libraryEntry('before'), broken, libraryEntry('after'), null]);
    await pending;
    assert.deepEqual(store.startableWorkflows('a').map(w => w.id), ['before', 'after'], key);
    assert.equal(store.workflowFor('a', 'broken'), undefined);
    assert.deepEqual(store.unreadableWorkflows.map(w => [w.index, w.name]), [[1, 'broken'], [3, '']]);
  }
});

test('only retry reads a broken workflow, and a later list wins over its reply', async () => {
  const { store, a, b } = computers();
  const broken = libraryEntry('broken');
  broken.name = 'Damaged\nitem';
  broken.workflow.steps[0].outcomes = false;
  const list = [libraryEntry('before'), broken, libraryEntry('after')];
  const initial = store.refreshWorkflows('a');
  a.answer(0, list);
  await initial;
  const { load, controls, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('@yuyu/kit');
  const copy = await import('../main/ets/yuyu/YuyuWorkflowText.ts');
  const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', {
    ...kit, ...copy, ...load('theme/Strings.ets'), ...load('theme/WorkflowStrings.ets', kit),
  });
  const opened = [];
  const page = Object.assign(new WorkflowLibraryPage.struct(), {
    hostId: 'a', store, palette: {}, lang: 'en', onOpenWorkflow: (...args) => opened.push(args),
  });
  const before = store.workflowFor('a', 'before');
  assert.match(String(textOn(page)), /before.*Damaged↵item.*couldn.t be read.*after/s);
  assert.ok(!controls(page).some(c => c.label.includes('Damaged')));
  controls(page).find(c => c.label.includes('after')).press();
  assert.deepEqual(opened, [['a', 'after']]);
  const retry = () => controls(page).find(c => c.label === 'Retry').press();
  retry();
  assert.deepEqual(a.calls[1].params, { workflowId: 'broken' });
  assert.equal(a.calls[1].method, 'workflows.read');
  a.answer(1, { entry: libraryEntry('wrong') });
  await tick();
  assert.equal(store.workflowFor('a', 'wrong'), undefined);
  retry();
  a.answer(2, { entry: broken });
  await tick();
  assert.equal(store.workflowFor('a', 'broken'), undefined);
  retry();
  a.answer(3, { entry: libraryEntry('broken') });
  await tick();
  assert.equal(store.workflowFor('a', 'before'), before);
  assert.deepEqual(store.startableWorkflows('a').map(w => w.id), ['before', 'broken', 'after']);
  assert.doesNotMatch(String(textOn(page)), /couldn.t be read/);
  assert.equal(b.calls.length, 0);

  const again = store.refreshWorkflows('a');
  a.answer(4, list);
  await again;
  retry();
  const latest = store.refreshWorkflows('a');
  a.answer(6, []);
  await latest;
  a.answer(5, { entry: libraryEntry('broken') });
  await tick();
  assert.deepEqual(store.workflowsForHost('a'), []);
  assert.deepEqual(store.unreadableWorkflows, []);
});

test('command reads keep argument hints and report only the current computer’s failure', async () => {
  const { store, a, b } = computers();
  const read = store.refreshCommands('a');
  a.answer(0, { commands: [
    { ...command('ship'), inputHint: '<version>' },
    { ...command('issue', 'board'), inputHint: '[id]' },
    { ...command('plain'), inputHint: 7 },
  ] });
  await read;
  assert.deepEqual(store.commandsByHost.a.map(c => c.inputHint), ['<version>', '[id]', undefined]);
  const failed = store.refreshCommands('a');
  const other = store.refreshCommands('b');
  a.reject(1, 'timeout');
  b.answer(0, { commands: [] });
  await Promise.all([failed, other]);
  assert.equal(store.commandLoadsByHost.a.error.code, 'timeout');
  assert.equal(store.commandsByHost.a.length, 3);
  assert.equal(store.commandLoadsByHost.b, undefined);
  const retried = store.refreshCommands('a');
  assert.equal(store.commandLoadsByHost.a.loading, true);
  a.answer(2, { commands: [] });
  await retried;
  assert.equal(store.commandLoadsByHost.a, undefined);
  assert.deepEqual(store.commandsByHost.a, []);
});

test('superseded command errors never replace a newer list or follow a removed computer', async () => {
  const { store, a, connect } = computers();
  const first = store.refreshCommands('a');
  a.event({ type: 'plugins.changed', plugins: [] });
  a.reject(0, 'timeout');
  await tick();
  const loading = store.commandLoadsByHost?.a?.loading;
  const next = connect('a');
  const second = store.refreshCommands('a');
  next.answer(0, { commands: [command('new')] });
  await second;
  a.reject(1, 'timeout');
  await first;
  await tick();
  assert.equal(loading, true);
  assert.equal(store.commandLoadsByHost.a, undefined);
  assert.equal(store.commandsByHost.a[0].name, 'new');
  const last = store.refreshCommands('a');
  store.forgetComposerLists('a');
  next.reject(1, 'timeout');
  await last;
  assert.equal(store.commandLoadsByHost.a, undefined);
  assert.equal(store.commandsByHost.a, undefined);
});
