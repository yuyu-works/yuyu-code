import assert from 'node:assert/strict';
import test from 'node:test';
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
