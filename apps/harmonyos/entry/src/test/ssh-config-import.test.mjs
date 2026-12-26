import assert from 'node:assert/strict';
import test from 'node:test';
import * as vault from '../main/ets/state/SshVaultProtocol.ts';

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
