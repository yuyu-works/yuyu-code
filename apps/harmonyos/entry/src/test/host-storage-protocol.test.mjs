import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHostDetails } from '../main/ets/state/HostAdminProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

test('storage and import capabilities are independent and opt-in', async () => {
  const storage = parseHostDetails({ storage: true, sessionImportV2: false });
  const imports = parseHostDetails({ sessionImportV2: true });
  assert.equal(storage.storage, true, 'host.info dropped storage');
  assert.equal(imports.sessionImportV2, true, 'host.info dropped sessionImportV2');
  const { storageDestination } = await import('../main/ets/state/HostStorageProtocol.ts');
  assert.equal(storageDestination(undefined), undefined);
  assert.equal(storageDestination(parseHostDetails({})), undefined, 'old host has an entry');
  assert.equal(storageDestination(parseHostDetails({ storage: 'true', sessionImportV2: 1 })), undefined);
  assert.equal(storageDestination(storage), 'storage');
  assert.equal(storageDestination(imports), 'importSessions');
  assert.equal(storageDestination(parseHostDetails({ storage: true, sessionImportV2: true })), 'storage');
});

test('storage and import use host wire fields and match individual receipts by key', async () => {
  const { HostStorageClient } = await import('../main/ets/state/HostStorageProtocol.ts');
  const scan = { scannedAt: 6, totalBytes: 10, cleanableBytes: 2, categories: [
    { id: 'caches', bytes: 2, fileCount: 1, protected: false, cleanable: true },
  ] };
  const held = { dedupeKey: 'key', harnessId: 'codex', acpSessionId: 'id', agentId: 'work',
    configDir: '/config', cwd: '/tree', attributedProjectPath: '/root', tier: 'native',
    remoteSessionId: 'resume', held: true, imported: false };
  const plain = { dedupeKey: 'two', harnessId: 'codex', acpSessionId: 'b', cwd: '/repo', agentId: null };
  const results = [{ clientKey: '1', ok: false, error: { code: 'busy' } }, { clientKey: '0', ok: true }];
  const cleaned = { freedBytes: 1, scan, items: [{ id: 'caches', ok: true }] };
  const replies = [scan, cleaned, { sessions: [held, plain], nextCursor: null }, { results }, {}, { results: [] }];
  const calls = [];
  const host = new HostSessions('a', 'Host', async raw => {
    const req = JSON.parse(raw);
    calls.push([req.method, req.params]);
    host.receive({ type: 'response', id: req.id, result: replies.shift() });
  }, () => {});
  const client = new HostStorageClient({ async requestHost(id, method, params) {
    assert.equal(id, 'a');
    return (await host.call(host.wire.request(method, params))).result;
  } });
  assert.deepEqual(await client.scan('a'), scan);
  assert.deepEqual(await client.clean('a', ['caches']), cleaned);
  const page = await client.discover('a', 'next');
  assert.deepEqual(await client.importBatch('a', page.sessions), [
    { dedupeKey: 'two', ok: false, errorCode: 'busy' },
    { dedupeKey: 'key', ok: true, errorCode: undefined },
  ]);
  assert.deepEqual(calls, [
    ['storage.scan', null],
    ['storage.clean', { categories: ['caches'] }],
    ['sessions.discoverImportable', { hideEmpty: true, hideImported: true, limit: 200, cursor: 'next' }],
    ['sessions.importBatch', { autoAddProject: true, items: [
      { clientKey: '0', harnessId: 'codex', acpSessionId: 'id', agentId: 'work', configDir: '/config',
        projectPath: '/root', tier: 'native', remoteSessionId: 'resume', fork: true },
      { clientKey: '1', harnessId: 'codex', acpSessionId: 'b', projectPath: '/repo' },
    ] }],
  ]);
  await assert.rejects(client.discover('a'), /Invalid/, 'missing page is not empty');
  await assert.rejects(client.importBatch('a', [held]), /Invalid/, 'missing receipt is not a failure to retry');
});

test('a lost import receipt times out at 120 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cancelled = [];
  const host = new HostSessions('a', 'Host', async () => {}, () => {});
  const request = host.wire.request('sessions.importBatch', { items: [] });
  const result = host.call(request).catch(error => cancelled.push(error.message));
  t.mock.timers.tick(119999);
  assert.equal(host.calls.has(request.id), true);
  t.mock.timers.tick(1);
  assert.equal(host.calls.has(request.id), false, 'import still pending after 120 seconds');
  await result;
  assert.deepEqual(cancelled, ['Request timed out']);
});
