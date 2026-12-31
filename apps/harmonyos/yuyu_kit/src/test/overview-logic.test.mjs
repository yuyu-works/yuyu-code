import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';

test('awayTrackerLifecycle', () => {
  const tracker = new kit.OverviewAwayTracker();
  tracker.didLeaveForeground(0);
  tracker.didBecomeActive(1000);
  assert.equal(tracker.activeBatchKey(['w'], []), undefined);
  tracker.didLeaveForeground(2000);
  tracker.didLeaveForeground(3000);
  tracker.didBecomeActive(902000);
  assert.equal(tracker.awaySinceMs, 2000);
  assert.equal(tracker.awayDurationMs, 900000);
  assert.equal(tracker.activeBatchKey([], []), undefined);
  const key = tracker.activeBatchKey(['b', 'a'], ['sum']);
  assert.ok(key);
  assert.equal(tracker.activeBatchKey(['a', 'b'], ['sum']), key);
  tracker.dismiss(key);
  tracker.didLeaveForeground(1000000);
  tracker.didBecomeActive(2000000);
  assert.equal(tracker.activeBatchKey(['a', 'b'], ['sum']), undefined);
  assert.ok(tracker.activeBatchKey(['c'], ['sum']));
});

test('waitingCountsDeduplicateAcrossSources', () => {
  const task = kit.overviewWaitingKey('h', 'task', 't');
  const routine = kit.overviewWaitingKey('h', 'routine', 'r');
  const session = kit.overviewWaitingKey('h', 'session', 's');
  const other = kit.overviewWaitingKey('other', 'task', 't');
  const handOffs = [
    kit.inboxWaitingKey('h', { sessionId: 's', taskId: 't', sender: { kind: 'session', id: 's' } }),
    kit.inboxWaitingKey('h', { botId: 'b', routineId: 'r', sessionId: 's' }),
    kit.inboxWaitingKey('h', { sessionId: 's' }), other,
  ];
  assert.deepEqual(kit.uniqueOverviewWaitingKeys([task, routine, task], handOffs), [task, routine, session, other]);
});

test('documentExcerptExtractsOpeningParagraph', () => {
  const md = ['---', 'owner: test', '---', '# Web checkout mockup', '', 'Select up to **two coupons** directly.',
    '', '- Entry point: [checkout](https://example.org)', '- Incompatible coupons dim', '',
    '## Edge cases', 'Refunds split.'].join('\n');
  assert.equal(kit.overviewDocumentExcerpt(md, 'Web checkout mockup'),
    'Select up to two coupons directly.\n• Entry point: checkout\n• Incompatible coupons dim');
  assert.equal(kit.overviewDocumentExcerpt('Only this', undefined, 4), 'Only…');
  assert.equal(kit.overviewDocumentExcerpt('# Title'), undefined);
});

test('resumeInterruptedCallsHostMethod', async () => {
  const resumed = await kit.resumeInterruptedSession('s-cut-1', async (method, params) => {
    assert.equal(method, 'sessions.resumeInterrupted');
    assert.deepEqual(params, { sessionId: 's-cut-1' });
    return { resumed: true };
  });
  assert.equal(resumed, true);
  assert.equal(await kit.resumeInterruptedSession('s-cut-1', async () => ({ resumed: false })), false);
  await assert.rejects(kit.resumeInterruptedSession('s-cut-1', async () => { throw Error('offline'); }), /offline/);
});

const deferred = {
  key: 'h1/t1/r1', hostId: 'h1', taskId: 't1', roundId: 'r1', title: 'Review', actionLabel: 'Approve',
};

test('deferredAnswerFlushesOnceOnBackground', async () => {
  const coordinator = new kit.DeferredWorkflowAnswerCoordinator();
  let sent = 0;
  let completed = false;
  coordinator.schedule({ ...deferred, send: async () => { sent++; }, onSuccess: () => { completed = true; } });
  assert.equal(coordinator.pending.get(deferred.key).phase, 'waiting');
  assert.equal(sent, 0);
  coordinator.isForeground = false;
  await Promise.all([coordinator.flushAll(), coordinator.flush('h1')]);
  assert.equal(sent, 1);
  assert.ok(completed);
  assert.equal(coordinator.pending.size, 0);
  await coordinator.flushAll();
  assert.equal(coordinator.undo(deferred.key), false);
  assert.equal(sent, 1);
});

test('deferredAnswerUndoPreventsSend', async () => {
  const coordinator = new kit.DeferredWorkflowAnswerCoordinator();
  let sent = 0;
  let undone = 0;
  coordinator.schedule({ ...deferred, send: async () => { sent++; }, onUndo: () => { undone++; } });
  assert.equal(coordinator.undo(deferred.key), true);
  assert.equal(undone, 1);
  await coordinator.flushAll();
  assert.equal(coordinator.pending.size, 0);
  assert.equal(sent, 0);
});

test('deferredAnswerBackgroundFailureSurfacesOnForeground', async () => {
  const coordinator = new kit.DeferredWorkflowAnswerCoordinator();
  let restored = false;
  coordinator.schedule({
    ...deferred, send: async () => { throw Error('Connection lost'); }, onUndo: () => { restored = true; },
  });
  coordinator.isForeground = false;
  await coordinator.flushAll();
  assert.equal(coordinator.pending.size, 0);
  assert.ok(restored);
  coordinator.isForeground = true;
  const failures = coordinator.consumeDeferredFailures();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].reason, 'Connection lost');
  assert.deepEqual(coordinator.consumeDeferredFailures(), []);
});
