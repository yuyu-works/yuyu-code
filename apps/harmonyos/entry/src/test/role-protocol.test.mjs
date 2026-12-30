import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as selection from '../main/ets/state/SessionRoles.ts';
import { openApp } from './app-store.mjs';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as roles from '../main/ets/state/RolesProtocol.ts';

const user = { ref: 'review', slug: 'review', title: 'Review', origin: { kind: 'user' }, body: 'Read' };
const plugin = { ...user, ref: 'kit:review', origin: { kind: 'plugin', id: 'p', name: 'kit', title: 'Kit' } };

test('roles reads sparse host replies and keeps the editable envelope and plugin source', async () => {
  const app = openApp();
  const api = new roles.RolesProtocol(app.store, 'h1');
  app.answers['roles.list'] = { result: { roles: [user] } };
  app.answers['roles.listEditable'] = { result: { roles: [plugin], rolesDir: '/roles' } };
  const [role] = await api.list();
  assert.equal(role.description, '');
  assert.deepEqual(role.suggests, {});
  const editable = await api.editable();
  assert.equal(editable.rolesDir, '/roles');
  assert.deepEqual(editable.roles[0].needs, { skills: [], mcp: [] });
  assert.equal(editable.roles[0].origin.title, 'Kit');
  assert.deepEqual(editable.occupiedSlugs, []);
  app.answers['roles.listEditable'].result.occupiedSlugs = ['bad-file'];
  assert.deepEqual((await api.editable()).occupiedSlugs, ['bad-file']);
  app.answers['roles.listEditable'].result.roles = [{ ...user, needs: { mcp: 3 } }];
  await assert.rejects(api.editable(), /Invalid/);
  app.answers['roles.list'].result = {};
  await assert.rejects(api.list(), /Invalid/);
});

test('roles writes use the save and delete contracts', async () => {
  const app = openApp();
  const api = new roles.RolesProtocol(app.store, 'h1');
  app.answers['roles.save'] = { result: { role: user } };
  const params = { slug: 'review', title: 'Review', body: 'Read' };
  assert.equal((await api.save(params)).ref, 'review');
  await api.remove('review');
  assert.deepEqual(app.calls.map(c => [c.method, c.params]), [
    ['roles.save', params], ['roles.delete', { slug: 'review' }],
  ]);
});

test('only missing role methods hide the entry, never a timeout or a dropped link', () => {
  for (const code of ['unknown_method', 'method_not_found']) {
    assert.equal(roles.rolesUnsupported(new HostCallError(code, 'unsupported')), true);
  }
  for (const err of [new Error('offline'), new Error('Request timed out'), new HostCallError('busy', 'busy')]) {
    assert.equal(roles.rolesUnsupported(err), false);
  }
});

test('role requests time out and cancel the original request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cancelled = [];
  const client = new HostSessions('h', 'Mac', async () => {}, () => {}, id => cancelled.push(id));
  const req = client.wire.request('roles.save', {});
  const failure = assert.rejects(client.call(req), /timed out/);
  t.mock.timers.tick(61000);
  assert.deepEqual(cancelled, [req.id]);
  await failure;
});

test('sessions.create carries role alongside preparedId and options, or omits it', async () => {
  const app = openApp();
  app.answers['sessions.create'] = { summary: { id: 's' } };
  const options = { model: 'm' };
  for (const prepared of [undefined, 'warm']) {
    await app.store.createSession('h1', 'a', '/p', options, 'go', prepared, undefined, null, 'kit:review');
    const params = app.calls.findLast(c => c.method === 'sessions.create').params;
    assert.equal(params.role, 'kit:review');
    assert.equal(params.preparedId, prepared);
    assert.deepEqual(params.options, options);
  }
  await app.store.createSession('h1', 'a', '/p');
  assert.equal('role' in app.calls.findLast(c => c.method === 'sessions.create').params, false);
});

// Exercise the request path without mounting the page. Explicit adoption uses the live values.
function roleStart(levels = ['low', 'medium']) {
  const app = openApp();
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...kit, ...roles, ...selection, attachmentsReady: () => true, emptyRelaySnapshot: () => ({ rows: [] }),
    ...load('theme/HomeNewSessionStrings.ets'),
  });
  app.store.receiveUpdate('h1', { agents: [{ id: 'codex' }], richAgents: [{ id: 'codex', account: { id: 'login' } }] });
  const page = Object.assign(new NewSessionPage.struct(), {
    agents: app.store.hostAgentsByHost.h1, optionsReady: true,
    store: app.store, hosts: app.store.hosts, hostId: 'h1', agentId: 'codex', prompt: 'go',
    projects: [{ path: '/p' }], projectPath: '/p', preparedId: 'warm', visible: true,
    loading: false, strings: { language: 'en', nsStartFailed: 'Failed to start session' },
    onCreated() {}, canPickWorktree: () => false,
  });
  const option = (id, category, value, choices) => ({
    id, category, value, type: 'select', choices: choices.map(value => ({ name: value, value })),
  });
  const config = [option('engine', 'model', 'a', ['a', 'b']), option('depth', 'thought_level', 'low', levels)];
  app.store.preparedConfigsByKey['h1/warm'] = config;
  app.store.agentOptionsByHost.h1 = [{ agentId: 'codex', config, levels: {
    b: option('depth', 'thought_level', 'high', ['low', 'medium', 'high']),
  } }];
  app.answers['sessions.create'] = { summary: { id: 'warm' } };
  return { app, page };
}

test('a model-only role keeps the compatible prepared effort out of the model cache', async () => {
  const { app, page } = roleStart();
  page.chooseRole({ ...user, suggests: { model: 'b' } });
  assert.deepEqual(page.effectiveConfig().map(o => o.value), ['b', 'low']);
  await page.start();
  assert.deepEqual(app.calls[0].params.options, { engine: 'b', depth: 'low' });
  assert.equal(app.calls[0].params.role, 'user:' + user.ref);
});

for (const remove of ['clear', 'uninstall']) {
  test('a manual effort settles before explicit adoption after role ' + remove, async () => {
    const { app, page } = roleStart();
    page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
    await page.pick('depth', 'medium');
    assert.deepEqual(page.preparedPicks(), {});
    assert.deepEqual(app.calls, []);
    if (remove === 'clear') page.chooseRole(null);
    else {
      app.answers['roles.list'] = { result: { roles: [] } };
      await page.loadRoles();
    }
    assert.deepEqual(page.effectiveConfig().map(o => o.value), ['a', 'medium']);
    const gate = Promise.withResolvers();
    app.answers['sessions.setConfigOption'] = gate.promise;
    const send = page.start();
    await new Promise(setImmediate);
    assert.equal(app.calls.at(-1).method, 'sessions.setConfigOption');
    assert.deepEqual(app.calls.at(-1).params, { sessionId: 'warm', optionId: 'depth', value: 'medium' });
    gate.resolve({});
    await send;
    const { method, params } = app.calls.at(-1);
    assert.equal(method, 'sessions.create');
    assert.equal(params.preparedId, 'warm');
    assert.equal(params.role, undefined);
    assert.equal(typeof params.requestId, 'string');
    assert.ok(params.requestId.length > 0);
    assert.deepEqual(params.options, { engine: 'a', depth: 'medium' });
  });
}

test('a login change while applying manual effort blocks adoption of the old account', async () => {
  const { app, page } = roleStart();
  page.chooseAgent('codex');
  page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
  await page.pick('depth', 'medium');
  page.chooseRole(null);
  const gate = Promise.withResolvers();
  app.answers['sessions.setConfigOption'] = gate.promise;
  const sending = page.start();
  await new Promise(setImmediate);
  assert.equal(app.calls.at(-1).method, 'sessions.setConfigOption');
  app.store.receiveUpdate('h1', { richAgentChanged: { id: 'codex', account: { id: 'other' } } });
  gate.resolve({});
  await sending;
  assert.equal(app.calls.some(c => c.method === 'sessions.create'), false);
  assert.equal(page.accountUnavailable(), true);
  assert.equal(page.prompt, 'go');
});

test('a restored role draft still syncs manual effort before adoption after clearing the role', async () => {
  const first = roleStart().page;
  const draft = { owner: first.store.workflowOwner() };
  Object.assign(first, { roleDraft: draft, optionsReady: true });
  first.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
  await first.pick('depth', 'medium');
  first.keepOptions();

  const { app, page } = roleStart();
  Object.assign(page, {
    roleDraft: draft, selectedRole: draft.selected, agents: [{ id: 'codex' }],
    prepare() {}, refreshGitSummary() {},
  });
  page.restoreOptions();
  page.finishHostLoad();
  assert.deepEqual(page.effectiveConfig().map(o => o.value), ['b', 'medium']);
  assert.deepEqual(page.preparedPicks(), {});
  page.chooseRole(null);
  await page.start();
  assert.deepEqual(app.calls.map(c => c.method), ['sessions.setConfigOption', 'sessions.create']);
  assert.deepEqual(app.calls[0].params, { sessionId: 'warm', optionId: 'depth', value: 'medium' });
});

test('switching roles keeps an applicable manual effort off the preparation', async () => {
  const { app, page } = roleStart();
  page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
  await page.pick('depth', 'medium');
  page.chooseRole({ ...user, ref: 'another', suggests: { model: 'a', effort: 'low' } });
  assert.deepEqual(page.effectiveConfig().map(o => o.value), ['a', 'medium']);
  await page.start();
  assert.equal(app.calls[0].method, 'sessions.create');
  assert.equal(app.calls[0].params.role, 'user:another');
  assert.deepEqual(app.calls[0].params.options, { engine: 'a', depth: 'medium' });
});

test('an effort only the role model takes never goes to the prepared model', async () => {
  for (const keep of [true, false]) {
    const { app, page } = roleStart(['low']);
    page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
    await page.pick('depth', 'medium');
    if (!keep) page.chooseRole(null);
    await page.start();
    assert.equal(app.calls[0].method, 'sessions.create');
    assert.deepEqual(app.calls[0].params.options, keep
      ? { engine: 'b', depth: 'medium' } : { engine: 'a', depth: 'low' });
  }
});

for (const timing of ['before send', 'during send', 'late preparation']) {
  test('a role never replays a refused mode: ' + timing, async () => {
    const { app, page } = roleStart();
    const config = app.store.preparedConfigsByKey['h1/warm'];
    config.push({
      id: 'permissions', category: 'mode', value: 'read-only', type: 'select',
      choices: ['read-only', 'workspace-write'].map(value => ({ name: value, value })),
    });
    page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
    const gate = Promise.withResolvers();
    app.answers['sessions.setConfigOption'] = gate.promise;
    const opening = Promise.withResolvers();
    if (timing === 'late preparation') {
      page.preparedId = '';
      app.answers['sessions.prepare'] = opening.promise;
    }
    const preparing = timing === 'late preparation' ? page.prepare() : undefined;
    await page.pick('permissions', 'workspace-write');
    const sending = timing === 'before send' ? undefined : page.start();
    if (preparing) {
      opening.resolve({ preparedSessionId: 'warm', preparedConfig: config });
      await preparing;
    }
    assert.equal(app.calls.at(-1).method, 'sessions.setConfigOption');
    await new Promise(setImmediate);
    const premature = app.calls.some(c => c.method === 'sessions.create');
    gate.reject(new Error('denied'));
    await new Promise(setImmediate);
    await (sending ?? page.start());
    const created = app.calls.find(c => c.method === 'sessions.create');
    assert.deepEqual(created?.params.options, { engine: 'b', depth: 'high', permissions: 'read-only' });
    assert.equal(premature, false);
    assert.equal(page.picks.has('permissions'), false);
    assert.equal(page.effectiveConfig().find(o => o.category === 'mode').value, 'read-only');
  });
}

for (const offersLow of [true, false]) {
  test('a role model never submits a cached level when low is ' + (offersLow ? 'offered' : 'missing'), async () => {
    const { app, page } = roleStart();
    const entry = app.store.agentOptionsByHost.h1[0];
    entry.config[0].choices.push({ name: 'c', value: 'c' });
    entry.levels.c = {
      ...entry.levels.b,
      choices: entry.levels.b.choices.filter(c => c.value === 'high' || (offersLow && c.value === 'low')),
    };
    if (offersLow) {
      page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
      await page.pick('depth', 'medium');
    }
    page.chooseRole({ ...user, ref: 'another', suggests: { model: 'c' } });
    const shown = page.effectiveConfig().map(o => o.value);
    await page.start();
    assert.deepEqual(app.calls[0].params.options, offersLow ? { engine: 'c', depth: 'low' } : { engine: 'c' });
    assert.deepEqual(shown, ['c', offersLow ? 'low' : 'high']);
  });
}

for (const restore of [false, true]) {
  test('refreshing a role replaces only its suggestions on a ' + (restore ? 'restored' : 'live') + ' draft', async () => {
    let { app, page } = roleStart();
    const draft = { owner: app.store.workflowOwner() };
    Object.assign(page, { roleDraft: draft, optionsReady: true });
    page.chooseRole({ ...user, suggests: { model: 'b', effort: 'high' } });
    if (restore) {
      await page.pick('depth', 'medium');
      page.keepOptions();
      ({ app, page } = roleStart());
      Object.assign(page, {
        roleDraft: draft, selectedRole: draft.selected, agents: [{ id: 'codex' }],
        prepare() {}, refreshGitSummary() {},
      });
      page.restoreOptions();
      page.finishHostLoad();
    }
    app.answers['roles.list'] = { result: { roles: [{ ...user, suggests: { model: 'a', effort: 'low' } }] } };
    await page.loadRoles();
    const shown = page.effectiveConfig().map(o => o.value);
    await page.start();
    const depth = restore ? 'medium' : 'low';
    assert.deepEqual(app.calls.find(c => c.method === 'sessions.create').params.options, { engine: 'a', depth });
    assert.deepEqual(shown, ['a', depth]);
  });
}
