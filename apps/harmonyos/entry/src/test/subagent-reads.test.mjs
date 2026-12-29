import test from 'node:test';
import assert from 'node:assert/strict';
import { SubagentReadsStore } from '../main/ets/state/SubagentReads.ts';

function makeSummary(rawId, overrides = {}) {
  return {
    id: `h1/${rawId}`,
    hostId: 'h1',
    hostName: 'Mac',
    title: rawId,
    rawTitle: rawId,
    projectName: 'app',
    projectPath: '/tmp/app',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: '',
    effort: 'medium',
    permissionMode: 'default',
    status: 'running',
    phase: 'running',
    pendingRequestCount: 0,
    unread: false,
    updatedAt: 1000,
    createdAt: 500,
    origin: 'subagent',
    parentId: 'h1/parent-1',
    ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function snapshotOf(rawId, model, entries = []) {
  return {
    seq: 1,
    older: 0,
    session: {
      id: rawId,
      origin: 'subagent',
      parentId: 'parent-1',
      status: 'running',
      subagent: { parentSessionId: 'parent-1', model },
    },
    entries,
  };
}

function flushMicrotasks(rounds = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i++) {
    p = p.then(() => undefined);
  }
  return p;
}

test('cancelling a queued read lets a later follow read the sub-agent, and late cleanup does not drop the new read', async () => {
  const pending = new Map();
  const calls = [];
  const store = new SubagentReadsStore({
    isHostOnline: () => true,
    requestSnapshot: (_hostId, rawSessionId) => {
      calls.push(rawSessionId);
      const d = deferred();
      pending.set(`${rawSessionId}#${calls.length}`, d);
      return d.promise;
    },
    parentAbove: () => 'h1/parent-1',
    loadedParentMenus: () => ({ config: [], provider: null, loaded: true }),
    onPhoneClock: (_h, ms) => ms,
    onChanged: () => {},
  });

  // Start 4 reads at once: first 3 occupy active slots, s4 is queued.
  const s1 = makeSummary('s1');
  const s2 = makeSummary('s2');
  const s3 = makeSummary('s3');
  const s4 = makeSummary('s4');
  store.follow(s1);
  store.follow(s2);
  store.follow(s3);
  store.follow(s4);
  await flushMicrotasks(2);
  assert.deepEqual(calls, ['s1', 's2', 's3']);

  // Cancel the queued s4, then immediately follow s4 again before microtasks flush.
  store.cancelPending(s4.id);
  store.follow(s4);

  // Finish the first 3 active reads so s4 gets its turn.
  for (const [, d] of pending) {
    d.resolve(snapshotOf('done', 'claude-sonnet-5-6'));
  }
  await flushMicrotasks();

  assert.equal(calls.includes('s4'), true, 's4 must be fetched after cancel + re-follow');
  // Resolve s4's snapshot and verify its detail lands.
  for (const [k, d] of pending) {
    if (k.startsWith('s4#')) {
      d.resolve(snapshotOf('s4', 'claude-opus-5-6'));
    }
  }
  await flushMicrotasks();

  assert.equal(store.getDetail(s4.id)?.rawModel?.model, 'claude-opus-5-6');
});

test('clearAll clears queued and in-flight entries so a later follow can still read', async () => {
  const pending = [];
  const calls = [];
  const store = new SubagentReadsStore({
    isHostOnline: () => true,
    requestSnapshot: (_hostId, rawSessionId) => {
      calls.push(rawSessionId);
      const d = deferred();
      pending.push({ rawSessionId, d });
      return d.promise;
    },
    parentAbove: () => 'h1/parent-1',
    loadedParentMenus: () => ({ config: [], provider: null, loaded: true }),
    onPhoneClock: (_h, ms) => ms,
    onChanged: () => {},
  });

  const s1 = makeSummary('s1');
  const s2 = makeSummary('s2');
  const s3 = makeSummary('s3');
  const s4 = makeSummary('s4');
  store.follow(s1);
  store.follow(s2);
  store.follow(s3);
  store.follow(s4);
  await flushMicrotasks(2);
  assert.deepEqual(calls, ['s1', 's2', 's3']);

  store.clearAll();
  // Re-follow s4 right away; then resolve old active RPCs so their late cleanup runs.
  store.follow(s4);
  while (pending.length > 0) {
    const item = pending.shift();
    item.d.resolve(snapshotOf(item.rawSessionId, 'claude-sonnet-5-6'));
  }
  await flushMicrotasks();

  assert.equal(calls.includes('s4'), true, 's4 must be fetched after clearAll + re-follow');
  while (pending.length > 0) {
    const item = pending.shift();
    item.d.resolve(snapshotOf(item.rawSessionId, 'claude-opus-5-6'));
  }
  await flushMicrotasks();
  assert.equal(store.getDetail(s4.id)?.rawModel?.model, 'claude-opus-5-6');
});

test('when two rows watch the same sub-agent, one leaving does not cancel the queued read for the other', async () => {
  const pending = new Map();
  const calls = [];
  const store = new SubagentReadsStore({
    isHostOnline: () => true,
    requestSnapshot: (_hostId, rawSessionId) => {
      calls.push(rawSessionId);
      const d = deferred();
      pending.set(`${rawSessionId}#${calls.length}`, d);
      return d.promise;
    },
    parentAbove: () => 'h1/parent-1',
    loadedParentMenus: () => ({ config: [], provider: null, loaded: true }),
    onPhoneClock: (_h, ms) => ms,
    onChanged: () => {},
  });

  // Fill the 3 active slots, then queue s4 from two rows (e.g. list + thread, or new row before old unmounts).
  store.follow(makeSummary('s1'));
  store.follow(makeSummary('s2'));
  store.follow(makeSummary('s3'));
  const s4 = makeSummary('s4', { status: 'ready', phase: 'idle', updatedAt: 2000 });
  store.follow(s4);
  store.follow(s4);

  // One of the two rows disappears; the second row is still watching s4.
  store.cancelPending(s4.id);
  await flushMicrotasks(2);

  // Release the 3 active reads.
  for (const [, d] of pending) {
    d.resolve(snapshotOf('done', 'claude-sonnet-5-6'));
  }
  await flushMicrotasks();

  assert.equal(calls.includes('s4'), true, 's4 must still be fetched while another row watches it');
  for (const [k, d] of pending) {
    if (k.startsWith('s4#')) {
      d.resolve(snapshotOf('s4', 'claude-haiku-5-5', [
        { id: 't1', kind: 'tool', title: 'Read', status: 'completed' },
        { id: 'a1', kind: 'agent', markdown: 'All checks done.' },
        { id: 'te1', kind: 'turn_end', stopReason: 'end_turn', durationMs: 42000 },
      ]));
    }
  }
  await flushMicrotasks();

  const detail = store.getDetail(s4.id);
  assert.equal(detail?.rawModel?.model, 'claude-haiku-5-5');
  assert.equal(detail?.tools, 1);
  assert.equal(detail?.durationMs, 42000);
  assert.equal(detail?.result, 'All checks done.');
});

test('failed parent menu reads back off for 30s and retry immediately after host reconnect', async () => {
  let nowMs = 100000;
  let parentCalls = 0;
  let shouldFail = true;
  const store = new SubagentReadsStore({
    isHostOnline: () => true,
    requestSnapshot: async (_hostId, rawSessionId) => {
      if (rawSessionId === 'parent-1') {
        parentCalls += 1;
        if (shouldFail) throw new Error('session deleted');
        return {
          seq: 1,
          older: 0,
          session: {
            id: 'parent-1',
            config: [{ id: 'model', name: 'Model', category: 'model', type: 'select', value: 'claude-opus-5-6', choices: [{ value: 'claude-opus-5-6', name: 'Opus 5.6' }] }],
          },
          entries: [],
        };
      }
      return snapshotOf(rawSessionId, 'claude-opus-5-6');
    },
    parentAbove: () => 'h1/parent-1',
    loadedParentMenus: () => null,
    onPhoneClock: (_h, ms) => ms,
    onChanged: () => {},
    now: () => nowMs,
  });

  // First attempt fails.
  assert.equal(await store.ensureParentMenus('h1/parent-1'), null);
  assert.equal(parentCalls, 1);

  // Repeated redraw calls within 30s must NOT send new RPCs.
  nowMs += 1000;
  assert.equal(await store.ensureParentMenus('h1/parent-1'), null);
  nowMs += 10000;
  assert.equal(await store.ensureParentMenus('h1/parent-1'), null);
  assert.equal(parentCalls, 1);

  // After 30s backoff, it retries once.
  nowMs += 20000;
  assert.equal(await store.ensureParentMenus('h1/parent-1'), null);
  assert.equal(parentCalls, 2);

  // Reconnect (`clearHost`) clears backoff immediately so next call succeeds.
  shouldFail = false;
  store.clearHost('h1');
  const menus = await store.ensureParentMenus('h1/parent-1');
  assert.equal(parentCalls, 3);
  assert.equal(menus?.loaded, true);
  assert.equal(menus?.config.length, 1);
});

test('parseSnapshotDetail picks the first pending permission without relying on perm.status', async () => {
  const store = new SubagentReadsStore({
    isHostOnline: () => true,
    requestSnapshot: async () => snapshotOf('s-perm', 'claude-haiku-5-5', [
      { id: 't0', kind: 'tool', title: 'Bash', toolKind: 'execute', status: 'completed', rawInput: JSON.stringify({ command: 'echo answered' }), permission: null },
      { id: 't1', kind: 'tool', title: 'Bash', toolKind: 'execute', status: 'pending', rawInput: JSON.stringify({ command: 'pnpm build $$ $&' }), permission: { requestId: 'req-1', options: [] } },
      { id: 't2', kind: 'tool', title: 'Bash', toolKind: 'execute', status: 'pending', rawInput: JSON.stringify({ command: 'pnpm test' }), permission: { requestId: 'req-2', options: [] } },
    ]),
    parentAbove: () => 'h1/parent-1',
    loadedParentMenus: () => ({ config: [], provider: null, loaded: true }),
    onPhoneClock: (_h, ms) => ms,
    onChanged: () => {},
  });

  store.follow(makeSummary('s-perm', { status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 2 }));
  await flushMicrotasks();

  const ask = store.getDetail('h1/s-perm')?.pendingAsk;
  assert.equal(ask?.kind, 'execute');
  assert.equal(ask?.preview, 'pnpm build $$ $&');
});
