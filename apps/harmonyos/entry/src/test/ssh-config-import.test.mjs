import assert from 'node:assert/strict';
import test from 'node:test';
import * as vault from '../main/ets/state/SshVaultProtocol.ts';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { isUnknownMethodError } from '../main/ets/yuyu/YuyuServerCopy.ts';

function host(alias, extra = {}) {
  return { alias, host: alias + '.example', username: 'admin', port: 22, groups: [], tier: 'standard',
    source: 'ssh_config', configFile: 'config.d/servers', ...extra };
}

test('SSH discovery round trips the selected original objects in one import', async () => {
  const candidates = [host('gateway'), host('web', { jumpAlias: 'gateway', port: 2222,
    future: { values: ['a', 2, null] } }), host('other')];
  const expected = structuredClone(candidates.slice(0, 2));
  const receipt = { imported: [{ id: 'g', alias: 'gateway' }], skipped: ['web'] };
  const calls = [];
  const rpc = async (method, params) => {
    calls.push([method, params]);
    return calls.length === 1 ? { state: 'ok', candidates, nonAsciiHosts: ['主机'] } : receipt;
  };
  const found = await vault.discoverSshConfig(rpc);
  assert.deepEqual(found.nonAsciiHosts, ['主机']);
  assert.deepEqual(await vault.importSshServers(rpc, found.candidates.slice(0, 2)), receipt);
  assert.deepEqual(calls, [['sshVault.discoverConfig', null], ['sshVault.importServers', { candidates: expected }]]);
});

test('SSH distinguishes unreadable and empty configs and rejects incomplete answers', async () => {
  const failed = { state: 'failed', reason: 'ssh_missing' };
  assert.deepEqual(await vault.discoverSshConfig(async () => failed), failed);
  const empty = await vault.discoverSshConfig(async () => ({ state: 'ok', candidates: [] }));
  assert.deepEqual(empty.candidates, []);
  assert.deepEqual(empty.nonAsciiHosts, []);
  await assert.rejects(vault.discoverSshConfig(async () => null));
  await assert.rejects(vault.importSshServers(async () => ({ imported: [] }), [host('web')]));
  await assert.rejects(vault.importSshServers(async () => ({ imported: [], skipped: [] }), [host('web')]));
});

function setup(candidates) {
  const { SshConfigImport } = load('state/SshConfigImport.ets', {
    ...kit, ...vault, isUnknownMethodError, HostRequestNotStarted, isUnsentHostRequest,
  });
  const model = new SshConfigImport();
  const calls = [];
  const handlers = {
    'sshVault.discoverConfig': () => ({ state: 'ok', candidates, nonAsciiHosts: ['数据'] }),
    'sshVault.get': () => ({ enabled: true, servers: [], credentials: [] }),
  };
  const rpc = async (method, params) => {
    calls.push(method);
    return handlers[method](params);
  };
  return { model, calls, handlers, rpc };
}

test('SSH search and select all leave added, Git-only and non-ASCII hosts separate', async () => {
  const candidates = [host('old', { alreadyAdded: true }), host('repo', { gitOnly: true }),
    ...Array.from({ length: 14 }, (_, i) => host('web' + i, { jumpAlias: i % 2 ? 'gate' : 'proxy' }))];
  const { model, rpc } = setup(candidates);
  await model.load(rpc);
  assert.deepEqual(model.selected, []);
  assert.deepEqual(model.nonAsciiHosts, ['数据']);
  model.toggle(0);
  model.toggleAll('');
  assert.deepEqual(model.selected, Array.from({ length: 14 }, (_, i) => i + 2));
  model.toggleAll('');
  model.toggle(1);
  model.toggleAll(' GATE ');
  assert.deepEqual(model.selected, [1, 3, 5, 7, 9, 11, 13, 15]);
  assert.deepEqual(model.visible('admin@web12.example:22'), [14]);
  model.toggleAll('gate');
  assert.deepEqual(model.selected, [1]);
});

test('SSH submits once, counts live aliases case-insensitively and explains each skip in order', async () => {
  const { model, rpc, handlers, calls } = setup([host('ExIsting'), host('bad', { port: 70000 }),
    host('last'), host('extra'), host('LAST')]);
  const servers = Array.from({ length: 499 }, (_, i) => host(i ? 'db' + i : 'existing', { id: String(i) }));
  servers.push(host('bad', { id: 'deleted', deletedAt: 1 }));
  handlers['sshVault.get'] = () => ({ enabled: true, servers, credentials: [] });
  handlers['sshVault.importServers'] = () => {
    const last = host('last', { id: '500' });
    servers.push(last);
    return { imported: [last], skipped: ['ExIsting', 'bad', 'extra', 'LAST'] };
  };
  await model.load(rpc);
  model.toggleAll('');
  let updated;
  const submit = () => model.submit(rpc, snap => { updated = snap; });
  await Promise.all([submit(), submit()]);
  assert.deepEqual(calls, ['sshVault.discoverConfig', 'sshVault.get', 'sshVault.importServers', 'sshVault.get']);
  assert.equal(updated.servers.at(-1).alias, 'last');
  assert.deepEqual(model.skipped, [
    { alias: 'ExIsting', reason: 'existing' }, { alias: 'bad', reason: 'invalid' },
    { alias: 'extra', reason: 'full' }, { alias: 'LAST', reason: 'full' },
  ]);
  assert.deepEqual(model.selected, []);
  assert.ok(model.added(2));
});

test('SSH reconnect discards a late import answer and requires a fresh selection', async () => {
  const first = host('one');
  const { model, rpc, handlers, calls } = setup([first, host('two')]);
  const started = Promise.withResolvers();
  const answer = Promise.withResolvers();
  handlers['sshVault.importServers'] = () => { started.resolve(); return answer.promise; };
  await model.load(rpc);
  model.toggleAll('');
  const pending = model.submit(rpc, () => assert.fail('stale write updated vault'));
  await started.promise;
  model.disconnect();
  assert.equal(model.uncertain, true);
  handlers['sshVault.discoverConfig'] = () => ({ state: 'ok', candidates: [
    host('one', { alreadyAdded: true }), host('two', { future: 2 })] });
  await model.load(rpc);
  answer.resolve({ imported: [first], skipped: ['two'] });
  await pending;
  assert.deepEqual(model.selected, []);
  assert.deepEqual(model.skipped, []);
  await model.submit(rpc, () => {});
  assert.equal(calls.filter(m => m === 'sshVault.importServers').length, 1);
  assert.equal(calls.filter(m => m === 'sshVault.discoverConfig').length, 2);
  model.toggleAll('');
  assert.deepEqual(model.selected, [1]);
  handlers['sshVault.importServers'] = ({ candidates }) => ({ imported: candidates, skipped: [] });
  assert.equal(await model.submit(rpc, () => {}), true);
});

test('SSH disconnect before the write cancels the selection without an uncertain receipt', async () => {
  const { model, rpc, handlers, calls } = setup([host('web')]);
  await model.load(rpc);
  model.toggle(0);
  const before = Promise.withResolvers();
  handlers['sshVault.get'] = () => before.promise;
  const pending = model.submit(rpc, () => {});
  model.disconnect();
  before.resolve({ enabled: true, servers: [], credentials: [] });
  await pending;
  assert.equal(calls.includes('sshVault.importServers'), false);
  assert.equal(model.uncertain, false);
});

test('SSH retries the read after a confirmed import without writing twice', async () => {
  const { model, rpc, handlers, calls } = setup([host('web')]);
  await model.load(rpc);
  model.toggle(0);
  handlers['sshVault.importServers'] = () => {
    handlers['sshVault.get'] = () => { throw new Error('timeout'); };
    return { imported: [host('web')], skipped: [] };
  };
  assert.equal(await model.submit(rpc, () => {}), false);
  assert.equal(model.uncertain, false);
  handlers['sshVault.get'] = () => ({ enabled: true, servers: [host('web', { id: '1' })], credentials: [] });
  assert.equal(await model.retry(rpc, () => {}), true);
  assert.equal(calls.filter(m => m === 'sshVault.importServers').length, 1);
});

test('SSH hides only unsupported methods and preserves the discovery reason', async () => {
  const { model, rpc, handlers } = setup([]);
  for (const code of ['unknown_method', 'method_not_found', 'timeout', 'transport']) {
    handlers['sshVault.discoverConfig'] = () => { throw Object.assign(new Error('unknown_method'), { code }); };
    await model.load(rpc);
    assert.equal(model.available, ['timeout', 'transport'].includes(code), code);
  }
  handlers['sshVault.discoverConfig'] = () => ({ state: 'failed', reason: 'unreadable' });
  await model.load(rpc);
  assert.equal(model.failure, 'unreadable');
  assert.equal(model.available, true);
});

test('SSH timeout rechecks the vault and config without retrying the import', async () => {
  const { model, rpc, handlers, calls } = setup([host('web')]);
  await model.load(rpc);
  model.toggleAll('');
  handlers['sshVault.importServers'] = () => {
    handlers['sshVault.get'] = () => ({ enabled: true, servers: [host('web', { id: '1' })], credentials: [] });
    throw Object.assign(new Error('timeout'), { code: 'timeout' });
  };
  await model.submit(rpc, () => {});
  assert.deepEqual(calls.slice(2), ['sshVault.importServers', 'sshVault.get', 'sshVault.discoverConfig']);
  assert.equal(model.uncertain, true);
  assert.equal(model.available, true);
  assert.ok(model.added(0));
});

test('SSH does not write on an unreadable vault or offer an unsupported import again', async () => {
  const { model, rpc, handlers, calls } = setup([host('web')]);
  await model.load(rpc);
  model.toggle(0);
  handlers['sshVault.get'] = () => null;
  await model.submit(rpc, () => {});
  assert.equal(calls.includes('sshVault.importServers'), false);
  handlers['sshVault.get'] = () => ({ enabled: true, servers: [], credentials: [] });
  handlers['sshVault.importServers'] = () => { throw Object.assign(new Error('missing'), { code: 'unknown_method' }); };
  await model.load(rpc);
  model.toggle(0);
  await model.submit(rpc, () => {});
  assert.equal(model.available, false);
  await model.load(rpc);
  assert.equal(model.available, false);
});

test('SSH lists every name returned in skipped even when the host changes its casing', async () => {
  const { model, rpc, handlers } = setup([host('Web')]);
  handlers['sshVault.importServers'] = () => ({ imported: [], skipped: ['web'] });
  await model.load(rpc);
  model.toggle(0);
  assert.equal(await model.submit(rpc, () => {}), false);
  assert.deepEqual(model.skipped, [{ alias: 'web', reason: 'invalid' }]);
});

test('SSH import times out out of sending when importServers stalls before or after write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { SshConfigImport } = load('state/SshConfigImport.ets', {
    ...kit, ...vault, isUnknownMethodError, HostRequestNotStarted, isUnsentHostRequest,
  });
  const candidates = [host('web')];
  let mode = 'queue';
  let refreshReplies = false;
  const expired = [];
  const client = new HostSessions('host', 'Mac', async (raw, _upload, _rawResp, canSend) => {
    const req = JSON.parse(raw);
    const reply = result => client.receive({ id: req.id, type: 'response', result });
    if (req.method === 'sshVault.discoverConfig') {
      canSend?.(false, true);
      reply({ state: 'ok', candidates, nonAsciiHosts: [] });
      return;
    }
    if (req.method === 'sshVault.get') {
      canSend?.(false, true);
      if (refreshReplies || mode !== 'stalled-refresh') {
        reply({ enabled: true, servers: refreshReplies ? [host('web', { id: '1' })] : [], credentials: [] });
      }
      return;
    }
    if (req.method === 'sshVault.importServers') {
      if (mode === 'queue') {
        canSend?.(false, false);
        return;
      }
      canSend?.(false, true);
      mode = 'stalled-refresh';
    }
  }, () => {}, id => expired.push(id));
  client.setConnected(false);
  t.after(() => client.close());
  const rpc = async (method, params) => {
    const update = await client.call(client.wire.request(method, params ?? {}));
    return update.result ?? null;
  };
  const drain = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  const model = new SshConfigImport();
  await model.load(rpc);
  model.toggle(0);

  // Case 1: stalled before write -> times out as notSent and keeps selection for retry.
  let firstDone = false;
  const first = model.submit(rpc, () => {}).then(v => { firstDone = true; return v; });
  await drain();
  assert.equal(model.phase, 'sending');
  t.mock.timers.tick(59999);
  await drain();
  assert.equal(model.phase, 'sending');
  t.mock.timers.tick(1);
  await drain();
  assert.equal(firstDone, true);
  assert.equal(await first, false);
  assert.equal(model.phase, 'ready');
  assert.equal(model.notSent, true);
  assert.equal(model.uncertain, false);
  assert.deepEqual(model.selected, [0]);
  assert.equal(expired.length, 1);

  // Case 2: stalled after write + stalled refresh -> exits sending/refreshing into refreshFailed and can retry.
  mode = 'sent';
  let secondDone = false;
  const second = model.submit(rpc, () => {}).then(v => { secondDone = true; return v; });
  await drain();
  assert.equal(model.phase, 'sending');
  t.mock.timers.tick(60000);
  await drain();
  assert.equal(model.uncertain, true);
  assert.equal(model.phase, 'refreshing');
  t.mock.timers.tick(60000);
  await drain();
  assert.equal(secondDone, true);
  assert.equal(await second, false);
  assert.equal(model.phase, 'refreshFailed');
  assert.equal(model.busy(), false);
  assert.equal(expired.length, 3);

  refreshReplies = true;
  assert.equal(await model.retry(rpc, () => {}), false);
  assert.equal(model.phase, 'ready');
  assert.equal(model.uncertain, true);
  assert.ok(model.added(0));
});

test('SSH reports full rather than existing when adjacent case-colliding candidates hit the 500-server limit', async () => {
  // 499 active servers + ['web', 'WEB']: host imports 'web' to reach 500 and skips 'WEB' due to the limit.
  const fullCase = setup([host('web'), host('WEB')]);
  const servers499 = Array.from({ length: 499 }, (_, i) => host('db' + i, { id: String(i) }));
  fullCase.handlers['sshVault.get'] = () => ({ enabled: true, servers: servers499, credentials: [] });
  fullCase.handlers['sshVault.importServers'] = () => {
    const added = host('web', { id: '500' });
    servers499.push(added);
    return { imported: [added], skipped: ['WEB'] };
  };
  await fullCase.model.load(fullCase.rpc);
  fullCase.model.toggleAll('');
  assert.equal(await fullCase.model.submit(fullCase.rpc, () => {}), false);
  assert.deepEqual(fullCase.model.skipped, [{ alias: 'WEB', reason: 'full' }]);

  // Already at 500 servers with a duplicate alias: host checks limit before duplicate.
  const atLimit = setup([host('existing')]);
  const servers500 = Array.from({ length: 500 }, (_, i) => host(i ? 'srv' + i : 'existing', { id: String(i) }));
  atLimit.handlers['sshVault.get'] = () => ({ enabled: true, servers: servers500, credentials: [] });
  atLimit.handlers['sshVault.importServers'] = () => ({ imported: [], skipped: ['existing'] });
  await atLimit.model.load(atLimit.rpc);
  atLimit.model.toggleAll('');
  assert.equal(await atLimit.model.submit(atLimit.rpc, () => {}), false);
  assert.deepEqual(atLimit.model.skipped, [{ alias: 'existing', reason: 'full' }]);

  // Below the 500-server limit (498 + ['web', 'WEB']): second case-colliding candidate is still 'existing'.
  const underLimit = setup([host('web'), host('WEB')]);
  const servers498 = Array.from({ length: 498 }, (_, i) => host('db' + i, { id: String(i) }));
  underLimit.handlers['sshVault.get'] = () => ({ enabled: true, servers: servers498, credentials: [] });
  underLimit.handlers['sshVault.importServers'] = () => {
    const added = host('web', { id: '499' });
    servers498.push(added);
    return { imported: [added], skipped: ['WEB'] };
  };
  await underLimit.model.load(underLimit.rpc);
  underLimit.model.toggleAll('');
  assert.equal(await underLimit.model.submit(underLimit.rpc, () => {}), false);
  assert.deepEqual(underLimit.model.skipped, [{ alias: 'WEB', reason: 'existing' }]);
});
