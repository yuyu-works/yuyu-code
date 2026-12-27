import assert from 'node:assert/strict';
import test from 'node:test';
import { posix } from 'node:path';
import { HostCallError, HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { HostStorageState } from '../main/ets/state/HostStorageState.ts';
import { HostImportState } from '../main/ets/state/HostImportState.ts';

const category = (id, bytes = 10, protectedData = false) => ({
  id, bytes, fileCount: 1, protected: protectedData, cleanable: true, rebuilds: id === 'searchIndex',
});
const scan = (...categories) => ({ scannedAt: 15, totalBytes: 1000, cleanableBytes: 333, categories });
const session = n => ({
  dedupeKey: 'k' + n, harnessId: 'codex', acpSessionId: String(n), imported: false,
  title: 'Session ' + n, cwd: '/work/' + n,
});
const sessions = count => Array.from({ length: count }, (_, i) => session(i));
const ok = items => ({ results: items.map(({ clientKey }) => ({ clientKey, ok: true })) });
const ids = items => items.map(item => item.acpSessionId);
const silent = () => {};

test('only confirmed, known, positive, unprotected categories from the latest scan are sent', async () => {
  const initial = scan(category('threads'), category('caches'), category('rotatedLogs'), category('new'),
    category('staleUpdates'), category('searchIndex'), { ...category('noFlag'), cleanable: false });
  const latest = scan(category('threads'), category('caches', 0), category('rotatedLogs', 20, true),
    category('new'), { ...category('staleUpdates'), cleanable: false }, category('searchIndex'));
  const reads = [initial, latest];
  const writes = [];
  const state = new HostStorageState({ async requestHost(id, method, params) {
    if (method === 'storage.scan') return reads.shift();
    writes.push(params.categories);
    return { freedBytes: 2, items: [{ id: 'searchIndex', ok: true }], scan: latest };
  } }, silent);
  await state.sync('a', true);
  initial.categories.forEach(row => state.toggle(row.id));
  await state.clean();
  assert.equal(writes.length, 0, 'cleanup ran before confirmation');
  state.prepare();
  assert.deepEqual(state.confirmation.map(c => c.id), ['caches', 'rotatedLogs', 'staleUpdates', 'searchIndex'],
    'unsafe categories in confirmation');
  assert.equal(state.confirmation.at(-1).rebuilds, true);
  const rescan = state.refresh();
  const pendingConfirmation = state.confirmation;
  await rescan;
  await state.clean();
  assert.deepEqual(writes, [], 'a stale confirmation sent cleanup after rescan');
  assert.deepEqual(pendingConfirmation, [], 'rescan did not immediately cancel the confirmation');
  state.prepare();
  await state.clean();
  await state.clean();
  assert.deepEqual(writes, [['searchIndex']], 'cleanup ignored latest scan or repeated confirmation');
});

test('partial cleanup keeps the reason, freed bytes and fresh scan from the host', async () => {
  const result = { freedBytes: 4, items: [{ id: 'caches', ok: true }, { id: 'rotatedLogs', ok: false, error: 'locked' }],
    scan: { ...scan(category('rotatedLogs', 18)), totalBytes: 902 } };
  const state = new HostStorageState({ async requestHost(id, method) {
    return method === 'storage.scan' ? scan(category('caches'), category('rotatedLogs')) : result;
  } }, silent);
  await state.sync('a', true);
  state.toggle('caches');
  state.toggle('rotatedLogs');
  state.prepare();
  await state.clean();
  assert.equal(state.scan.totalBytes, 902, 'cleanup did not use returned scan');
  assert.equal(state.result.freedBytes, 4);
  assert.deepEqual(state.failures(), [{ id: 'rotatedLogs', ok: false, error: 'locked' }]);
  assert.deepEqual([...state.selected], ['rotatedLogs']);
});

test('discovery follows cursors, searches paths, ignores duplicates and locks oversized rows', async () => {
  const pages = [{ sessions: [session(0), { ...session(1), tooLarge: true }], nextCursor: 'more' },
    { sessions: [session(0), session(2)], nextCursor: null }];
  const calls = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    return pages.shift();
  } }, silent);
  await state.sync('a', true);
  const first = { hideEmpty: true, hideImported: true, limit: 200 };
  assert.deepEqual(calls, [first, { ...first, cursor: 'more' }], 'discovery stopped before the last page');
  assert.equal(state.rows.length, 3);
  state.toggle('k1');
  state.selectAll('/WORK/2');
  assert.deepEqual([...state.selected], ['k2'], 'oversized or unmatched row selected');
  state.selectAll('');
  assert.deepEqual([...state.selected].sort(), ['k0', 'k2'], 'oversized row selected');
});

test('45 sessions are sent sequentially in batches of 20, 20 and 5', async () => {
  const calls = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: sessions(45) };
    calls.push([params.items.length, state.imported, state.total]);
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.deepEqual(calls, [[20, 0, 45], [20, 20, 45], [5, 40, 45]], 'wrong batch sizes or progress');
  assert.equal(state.imported, 45);
  assert.deepEqual(state.rows, []);
});

test('stop finishes the pending batch and keeps the rest selected', async () => {
  const reply = Promise.withResolvers();
  const sends = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: sessions(45) };
    sends.push(params.items);
    if (sends.length === 1) await reply.promise;
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  const pending = state.run();
  state.stop();
  await state.run();
  reply.resolve();
  await pending;
  assert.equal(sends.length, 1, 'stop sent another batch');
  assert.equal(state.imported, 20);
  assert.equal(state.selected.size, 25);
});

test('a dropped second batch is reconciled before retry, including forks that are no longer held', async () => {
  const all = sessions(45);
  all[26].held = true;
  const second = Promise.withResolvers();
  const began = Promise.withResolvers();
  const sends = [];
  let reads = 0;
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) {
      reads++;
      return { sessions: reads === 1 ? all : sessions(45).slice(25) };
    }
    sends.push(params.items);
    if (sends.length === 2) {
      began.resolve();
      await second.promise;
    }
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  const pending = state.run();
  await began.promise;
  assert.equal(sends[1][6].fork, true);
  await state.sync('a', false);
  await state.run();
  await state.sync('a', true);
  second.reject(new Error('Request cancelled'));
  await pending;
  assert.equal(reads, 2, 'reconnect skipped discovery');
  assert.equal(sends.length, 2, 'batch resent without a user action');
  assert.equal(state.selected.has('k26'), false, 'uncertain fork was reselected');
  assert.equal(state.uncertain.has('k26'), true);
  state.selectAll('');
  assert.equal(state.selected.has('k26'), false, 'select all included an uncertain fork');
  state.selectAll('');
  assert.equal(state.selected.has('k26'), false, 'select all included an uncertain fork');
  await state.run();
  assert.deepEqual(ids(sends[2]), all.slice(25).filter(r => r !== all[26]).map(r => r.acpSessionId),
    'retry repeated an import or lost an unsent session');
  state.toggle('k26');
  assert.equal(state.selected.has('k26'), true);
});

test('lost reply blocks writes until all discovery pages are available again', async () => {
  let reads = 0;
  const sends = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (params.items) {
      sends.push(ids(params.items));
      if (sends.length === 1) throw new Error('timeout');
      return ok(params.items);
    }
    reads++;
    if (reads === 1) return { sessions: sessions(3) };
    if (reads === 2) return { sessions: [session(1)], nextCursor: 'more' };
    if (reads === 3) throw new Error('offline');
    return { sessions: [session(2)] };
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  await state.run();
  assert.equal(sends.length, 1, 'partial discovery allowed another write');
  assert.equal(state.loadFailed, true);
  await state.refresh();
  await state.run();
  assert.deepEqual(sends[1], ['2']);
});

test('every failure retains its code by key and retry only sends failures', async () => {
  const codes = ['cwd_missing', 'held_outside', 'unregistered_config_dir', 'not_found', 'busy',
    'agent_unavailable', 'invalid_params', 'internal'];
  const sends = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: sessions(10) };
    sends.push(ids(params.items));
    if (sends.length > 1) return ok(params.items);
    return { results: params.items.map(({ clientKey }, i) => i < codes.length
      ? { clientKey, ok: false, error: { code: codes[i] } } : { clientKey, ok: true }).reverse() };
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  state.toggle('k9');
  await state.run();
  state.toggle('k9');
  assert.deepEqual(codes.map((_, i) => state.errors.get('k' + i)), codes, 'per-item reason lost');
  await state.run(true);
  assert.deepEqual(sends[1], codes.map((_, i) => String(i)), 'retry included non-failures');
  assert.equal(state.errors.size, 0);
  assert.deepEqual([...state.selected], ['k9']);
});

test('late cleanup and import replies cannot update another host', async () => {
  const reply = Promise.withResolvers();
  const host = { async requestHost(id, method, params) {
    if (method === 'storage.scan') return scan(category('caches', id === 'a' ? 10 : 30));
    if (method === 'sessions.discoverImportable') return { sessions: sessions(1) };
    await reply.promise;
    return params.items ? ok(params.items) : { scan: scan(), items: [{ id: 'caches', ok: true }], freedBytes: 2 };
  } };
  const storage = new HostStorageState(host, silent);
  const imports = new HostImportState(host, silent);
  await storage.sync('a', true);
  await imports.sync('a', true);
  storage.toggle('caches');
  storage.prepare();
  imports.selectAll('');
  const pending = [storage.clean(), imports.run()];
  await storage.sync('b', true);
  await imports.sync('b', true);
  reply.resolve();
  await Promise.all(pending);
  assert.equal(storage.scan.categories[0]?.bytes, 30, 'old cleanup replaced new host scan');
  assert.equal(imports.imported, 0, 'old import counted on new host');
  assert.equal(imports.rows.length, 1);
  assert.equal(imports.selected.size, 0);
});

test('a lock before cleanup or import keeps the scan and the selected sessions for retry', async () => {
  const client = { async requestHost(id, method) {
    if (method === 'storage.scan') return scan(category('caches'));
    if (method === 'sessions.discoverImportable') return { sessions: sessions(1) };
    throw new HostRequestNotStarted('locked');
  } };
  const storage = new HostStorageState(client, silent);
  await storage.sync('a', true);
  storage.toggle('caches');
  storage.prepare();
  await storage.clean();
  assert.equal(storage.cleanNotSent, true);
  assert.equal(storage.cleaning, false);
  assert.deepEqual([...storage.selected], ['caches']);
  const imports = new HostImportState(client, silent);
  await imports.sync('a', true);
  imports.selectAll('');
  await imports.run();
  assert.equal(imports.notSent, true);
  assert.equal(imports.uncertain.size, 0);
  assert.deepEqual([...imports.selected], [imports.rows[0].dedupeKey]);
});

test('a cancelled cleanup or a host error with offline text still needs a new scan', async () => {
  for (const error of [new Error('Request cancelled'), new HostCallError('internal', 'offline')]) {
    let writes = 0;
    const state = new HostStorageState({ async requestHost(id, method) {
      if (method === 'storage.scan') return scan(category('caches'));
      writes++;
      throw error;
    } }, silent);
    await state.sync('a', true);
    state.toggle('caches');
    state.prepare();
    await state.clean();
    assert.equal(state.cleanNotSent, false);
    assert.equal(state.cleanFailed, true);
    assert.equal(state.scan, undefined);
    assert.equal(writes, 1);
  }
});

test('a cleanup with a missing receipt cannot be repeated from the old scan', async () => {
  let writes = 0;
  const state = new HostStorageState({ async requestHost(id, method) {
    if (method === 'storage.scan') return scan(category('caches'));
    writes++;
    return { scan: scan(category('caches')), freedBytes: 0, items: [] };
  } }, silent);
  await state.sync('a', true);
  state.toggle('caches');
  state.prepare();
  await state.clean();
  state.prepare();
  await state.clean();
  assert.equal(writes, 1, 'missing cleanup receipt allowed a second write');
  assert.equal(state.cleanFailed, true);
  await state.refresh();
  assert.equal(state.cleanFailed, false, 'successful rescan still asks for another scan');
});

test('a stale read after returning to the same host cannot replace its fresh list', async () => {
  const reply = Promise.withResolvers();
  let reads = 0;
  const state = new HostImportState({ async requestHost() {
    if (++reads === 1) return reply.promise;
    return { sessions: [session(reads)] };
  } }, silent);
  const pending = state.sync('a', true, 1);
  await state.sync('b', true, 1);
  await state.sync('a', true, 2);
  reply.resolve({ sessions: [session(1)] });
  await pending;
  assert.equal(state.rows[0].dedupeKey, 'k3', 'late discovery replaced fresh list');
});

// The host validates every item before importing (src/agent-host/validate/methods/sessions.ts:518-540).
// See validate/fields.ts:19,34,58-67,113-117 and paths.ts:79-81 for the Linux checks.
function validateBatch(items) {
  for (const { clientKey, projectPath } of items) {
    if (clientKey !== undefined && (typeof clientKey !== 'string' || !clientKey.length || clientKey.length > 1024)) {
      throw new HostCallError('invalid_params', 'clientKey');
    }
    if (projectPath != null && (typeof projectPath !== 'string' || projectPath.length > 32767 ||
      projectPath.includes('\0') || !posix.isAbsolute(projectPath))) {
      throw new HostCallError('invalid_params', 'projectPath');
    }
  }
}

test('one invalid project path does not block the other 22 sessions or change the project', async () => {
  const all = sessions(23);
  all[4].attributedProjectPath = 'C:\\work';
  all[4].held = true;
  const calls = [];
  const imported = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: all };
    calls.push(params.items);
    validateBatch(params.items);
    imported.push(...ids(params.items));
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.equal(state.imported, 22, 'one rejected path blocked valid imports');
  assert.deepEqual(imported, all.filter(row => row !== all[4]).map(row => row.acpSessionId));
  assert.deepEqual([...state.errors], [['k4', 'invalid_params']]);
  assert.deepEqual(state.rows, [all[4]]);
  assert.equal(state.uncertain.size, 0);
  assert.equal(state.interrupted, false);
  assert.deepEqual(calls.map(batch => batch.length), [20, ...Array(20).fill(1), 3]);
  await state.run(true);
  assert.deepEqual(calls.at(-1), [{ ...calls[0][4], clientKey: '0' }]);
  assert.deepEqual(calls.flat().filter(item => item.acpSessionId === '4').map(item => item.projectPath),
    Array(3).fill('C:\\work'), 'retry changed or removed the original project path');
  assert.deepEqual([...state.errors], [['k4', 'invalid_params']]);
});

test('stop also works between individual imports after validation failed', async () => {
  const all = sessions(3);
  all[2].cwd = 'relative';
  const sends = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: all };
    sends.push(ids(params.items));
    validateBatch(params.items);
    state.stop();
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.deepEqual(sends, [['0', '1', '2'], ['0']], 'stop did not finish just the first split item');
  assert.deepEqual([...state.selected], ['k1', 'k2']);
  assert.equal(state.imported, 1);
});

test('an unsent second batch keeps prior progress and every remaining pick until manual retry', async () => {
  const all = sessions(41);
  all[20].held = true;
  const writes = [];
  let attempts = 0;
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: all };
    if (++attempts === 2) throw new Error('offline');
    writes.push(params.items);
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.equal(attempts, 2);
  assert.deepEqual(writes.map(batch => batch.length), [20]);
  assert.deepEqual([state.imported, state.total], [20, 41]);
  assert.deepEqual([...state.selected], all.slice(20).map(row => row.dedupeKey));
  assert.equal(state.uncertain.size, 0);
  assert.equal(state.interrupted, false);
  assert.equal(state.notSent, true);
  await state.run();
  assert.equal(state.notSent, false);
  assert.deepEqual(ids(writes.flat()), all.map(row => row.acpSessionId));
  assert.equal(writes.flat().filter(item => item.fork).length, 1);
});

test('a late local refusal clears only its own pending copy', async () => {
  const refusal = Promise.withResolvers();
  let attempts = 0;
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: [{ ...session(0), held: true }] };
    if (++attempts === 1) throw new Error('Request cancelled');
    return refusal.promise;
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  state.toggle('k0');
  const retry = state.run();
  await state.sync('a', false);
  assert.deepEqual([...state.uncertain.get('k0')], [1, 2]);
  refusal.reject(new Error('offline'));
  await retry;
  assert.deepEqual([...state.uncertain.get('k0')], [1]);
  assert.equal(attempts, 2);
});

test('lost replies and other host errors never split or resend a batch', async () => {
  for (const error of [new Error('Request cancelled'), new Error('invalid_params'),
    new HostCallError('busy', 'invalid_params'), new HostCallError('internal', 'offline')]) {
    const all = sessions(3);
    all[1].held = true;
    const sends = [];
    const state = new HostImportState({ async requestHost(id, method, params) {
      if (!params.items) return { sessions: all };
      sends.push(ids(params.items));
      if (sends.length === 1) throw error;
      return ok(params.items);
    } }, silent);
    await state.sync('a', true);
    state.selectAll('');
    await state.run();
    assert.deepEqual(sends, [['0', '1', '2']], 'an ambiguous failure was replayed');
    assert.equal(state.uncertain.has('k1'), true);
    assert.equal(state.interrupted, true);
  }
});

test('a long dedupe key stays local and the short receipt identifies the original row', async () => {
  const row = { ...session(0), dedupeKey: 'x'.repeat(1025) };
  const sent = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: [row] };
    sent.push(params.items[0].clientKey);
    validateBatch(params.items);
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.equal(state.imported, 1, 'a long dedupe key failed host validation');
  assert.deepEqual(sent, ['0']);
  assert.deepEqual(state.rows, []);
});

test('a disconnect while splitting leaves only the in-flight copy uncertain', async () => {
  const all = sessions(3).map(row => ({ ...row, held: true }));
  all[2].cwd = 'relative';
  const sends = [];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return { sessions: all };
    sends.push(ids(params.items));
    validateBatch(params.items);
    if (sends.length === 3) throw new Error('Request cancelled');
    return ok(params.items);
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  assert.deepEqual(sends, [['0', '1', '2'], ['0'], ['1']], 'split did not stop at the lost reply');
  assert.deepEqual([...state.uncertain.keys()], ['k1']);
  assert.deepEqual([...state.selected], ['k2']);
  assert.equal(state.imported, 1);
});

test('partial discovery keeps picks and errors only for tools missing on any page', async () => {
  const all = ['codex', 'claude-code', 'gemini'].map((harnessId, i) => ({ ...session(i), harnessId }));
  const pages = [
    { sessions: all, warnings: [] },
    { sessions: [], warnings: [{ harnessId: 'codex', agentId: 'work', message: 'unavailable' }], nextCursor: 'more' },
    { sessions: [], warnings: [], unreadable: [{ harnessId: 'claude-code', count: 1 }] },
    { sessions: [all[1]], warnings: [] },
  ];
  const state = new HostImportState({ async requestHost(id, method, params) {
    if (!params.items) return pages.shift();
    return { results: params.items.map(({ clientKey }) => ({ clientKey, ok: false, error: { code: 'busy' } })) };
  } }, silent);
  await state.sync('a', true);
  state.selectAll('');
  await state.run();
  state.selectAll('');
  await state.refresh();
  assert.deepEqual(state.rows, all.slice(0, 2), 'partially read tools lost their previous sessions');
  assert.deepEqual([...state.selected], ['k0', 'k1']);
  assert.deepEqual([...state.errors], [['k0', 'busy'], ['k1', 'busy']]);
  assert.equal(state.incomplete, true);
  await state.refresh();
  assert.deepEqual(state.rows, [all[1]], 'complete discovery kept a missing row');
  assert.deepEqual([...state.selected], ['k1']);
  assert.deepEqual([...state.errors], [['k1', 'busy']]);
  assert.equal(state.incomplete, false);
});

test('late success during pagination clears the pick and cannot reappear on the last page', async () => {
  const reply = Promise.withResolvers();
  const lastPage = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  const held = { ...session(0), held: true };
  let reads = 0;
  const host = { async requestHost(id, method, params) {
    if (params.items) {
      await reply.promise;
      return ok(params.items);
    }
    if (params.cursor) {
      waiting.resolve();
      return lastPage.promise;
    }
    return { sessions: [held], nextCursor: ++reads === 3 ? 'next' : null };
  } };
  const shared = new Map();
  const initial = new HostImportState(host, silent);
  await initial.sync('a', true, 1, shared);
  initial.selectAll('');
  const send = initial.run();
  await initial.sync('', false);
  const current = new HostImportState(host, silent);
  await current.sync('a', true, 1, shared);
  current.toggle('k0');
  const refresh = current.refresh();
  await waiting.promise;
  reply.resolve();
  await send;
  assert.equal(current.selected.size, 0, 'successful copy stayed selected');
  lastPage.resolve({ sessions: [session(1)] });
  await refresh;
  assert.deepEqual(current.rows.map(row => row.dedupeKey), ['k1'], 'discovery restored a completed copy');
});

test('a late success skips the same copy queued behind the current batch', async () => {
  const all = sessions(21);
  all[20].held = true;
  const oldReply = Promise.withResolvers();
  const firstBatch = Promise.withResolvers();
  const writes = [];
  const host = { async requestHost(id, method, params) {
    if (!params.items) return { sessions: all };
    writes.push(params.items);
    if (writes.length === 1) await oldReply.promise;
    else if (writes.length === 2) await firstBatch.promise;
    return ok(params.items);
  } };
  const shared = new Map();
  const page = new HostImportState(host, silent);
  await page.sync('a', true, 1, shared);
  page.toggle('k20');
  const oldSend = page.run();
  await page.sync('', false);
  await page.sync('a', true, 1, shared);
  page.selectAll('');
  page.toggle('k20');
  const newSend = page.run();
  oldReply.resolve();
  await oldSend;
  firstBatch.resolve();
  await newSend;
  assert.equal(writes.flat().filter(item => item.fork).length, 1, 'a queued copy was sent after success');
  assert.equal(page.rows.length, 0);
});

for (const split of [false, true]) {
  test('progress counts a late success once ' + (split ? 'during a split' : 'in a skipped batch'), async () => {
    const all = sessions(21);
    const held = all[split ? 0 : 20];
    held.held = true;
    const earlier = Promise.withResolvers();
    const batch = Promise.withResolvers();
    const writes = [];
    const host = { async requestHost(id, method, params) {
      if (!params.items) return { sessions: all };
      writes.push(params.items.length);
      if (writes.length === 1) await earlier.promise;
      else if (writes.length === 2) await batch.promise;
      validateBatch(params.items);
      return ok(params.items);
    } };
    const shared = new Map();
    const old = new HostImportState(host, silent);
    await old.sync('a', true, 1, shared);
    old.toggle(held.dedupeKey);
    const pending = old.run();
    await old.sync('', false);
    if (split) held.cwd = 'relative';
    const current = new HostImportState(host, silent);
    await current.sync('a', true, 1, shared);
    current.selectAll('');
    current.toggle(held.dedupeKey);
    const sending = current.run();
    earlier.resolve();
    await pending;
    batch.resolve();
    await sending;
    assert.deepEqual(writes.slice(1), split ? [20, ...Array(20).fill(1)] : [20]);
    assert.deepEqual([current.imported, current.total], [21, 21], 'late success missing from progress');
  });
}

for (const stale of ['same host', 'rescan', 'other host', 'new request']) {
  test('a delayed unsent cleanup follows only its own selection after ' + stale, async () => {
    const pending = Promise.withResolvers();
    let writes = 0;
    let listing = scan(category('caches'), category('rotatedLogs'));
    const state = new HostStorageState({ async requestHost(id, method) {
      if (method === 'storage.scan') return listing;
      if (++writes === 1) return pending.promise;
      throw new Error('Request cancelled');
    } }, silent);
    await state.sync('a', true, 1);
    state.toggle('caches');
    state.toggle('rotatedLogs');
    state.prepare();
    const clean = state.clean();
    await state.sync('a', false, 1);
    listing = scan(category('caches'), category('rotatedLogs', 0));
    await state.sync(stale === 'other host' ? 'b' : 'a', true, 2);
    if (stale === 'rescan') await state.refresh();
    if (stale === 'new request') {
      if (!state.selected.has('caches')) state.toggle('caches');
      state.prepare();
      await state.clean();
    }
    pending.reject(new Error('offline'));
    await clean;
    assert.equal(state.cleanNotSent, stale === 'same host');
    assert.equal(state.cleanFailed, stale === 'new request');
    assert.deepEqual([...state.selected], stale === 'same host' ? ['caches'] : []);
    assert.deepEqual(state.confirmation, []);
    await state.clean();
    assert.equal(writes, stale === 'new request' ? 2 : 1);
    await state.refresh();
    assert.equal(state.cleanNotSent, false);
  });

  test('a delayed unsent batch follows only its own selection after ' + stale, async () => {
    const pending = Promise.withResolvers();
    const copy = { ...session(0), held: true };
    let rows = [copy, session(1), session(2)];
    let writes = 0;
    const state = new HostImportState({ async requestHost(id, method, params) {
      if (!params.items) return { sessions: rows };
      if (++writes === 1) return pending.promise;
      throw new Error('Request cancelled');
    } }, silent);
    await state.sync('a', true, 1);
    state.selectAll('');
    const run = state.run();
    await state.sync('a', false, 1);
    rows = [copy, session(1), { ...session(2), imported: true }];
    await state.sync(stale === 'other host' ? 'b' : 'a', true, 2);
    if (stale === 'rescan') await state.refresh();
    if (stale === 'new request') await state.run();
    pending.reject(new Error('offline'));
    await run;
    assert.equal(state.notSent, stale === 'same host');
    if (stale === 'same host') {
      assert.equal(state.interrupted, false);
      assert.deepEqual([...state.selected].sort(), ['k0', 'k1']);
    } else {
      assert.equal(state.selected.has('k0'), false);
    }
    assert.equal(state.uncertain.size, 0);
    assert.equal(writes, stale === 'new request' ? 2 : 1);
    await state.refresh();
    assert.equal(state.notSent, false);
  });
}

test('a final late copy receipt completes exactly the current 21 picks once', async () => {
  const rows = sessions(22);
  rows[20].held = true;
  rows[21].held = true;
  const oldReply = Promise.withResolvers();
  const copies = new Map();
  let writes = 0;
  const host = { async requestHost(id, method, params) {
    if (!params.items) return { sessions: rows };
    if (++writes === 1) await oldReply.promise;
    if (writes === 3 && params.items.length === 1) {
      return { results: [{ clientKey: params.items[0].clientKey, ok: false, errorCode: 'busy' }] };
    }
    return ok(params.items);
  } };
  const old = new HostImportState(host, silent);
  await old.sync('a', true, 1, copies);
  old.toggle('k20');
  old.toggle('k21');
  const first = old.run();
  await old.sync('', false);
  const page = new HostImportState(host, silent);
  await page.sync('a', true, 2, copies);
  page.selectAll('');
  page.toggle('k20');
  await page.run();
  assert.deepEqual([page.imported, page.total], [20, 21]);
  oldReply.resolve();
  await first;
  assert.deepEqual([page.imported, page.total], [21, 21]);
  assert.equal(page.errors.size, 0);
  assert.equal(writes, 3);
});
