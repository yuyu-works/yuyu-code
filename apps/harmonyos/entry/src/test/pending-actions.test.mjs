import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import {
  PENDING_ACTION_TIMEOUT_MS,
  PENDING_SPINNER_DELAY_MS,
  PendingActionTimeoutError,
  PendingActionTracker,
  SLOW_LOOK_MS,
  SLOW_PING_MS,
  SlowLineMonitor,
  isSlowWatchedMethod,
} from '../main/ets/yuyu/YuyuPendingActions.ts';
import {
  pendingActionDisconnectedText,
  pendingActionFailedText,
  pendingActionTimeoutText,
  pendingErrorMessage,
  pendingSendingText,
  slowConnectionBannerText,
  slowConnectionShortText,
} from '../main/ets/yuyu/YuyuPendingText.ts';
import { openApp } from './app-store.mjs';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('PendingActionTracker tracks in-flight lock immediately and delays spinner until 300ms', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let changes = 0;
  const tracker = new PendingActionTracker(() => { changes++; });
  t.after(() => tracker.dispose());

  // Fast action (< 300ms) locks immediately and settles without ever flipping showingSpinner.
  const fast = deferred();
  const fastRun = tracker.run('stop', () => fast.promise);
  assert.equal(tracker.isPending('stop'), true);
  assert.equal(tracker.isShowingSpinner('stop'), false);
  t.mock.timers.tick(PENDING_SPINNER_DELAY_MS - 1);
  assert.equal(tracker.isShowingSpinner('stop'), false);
  fast.resolve();
  const fastRes = await fastRun;
  assert.equal(fastRes.status, 'completed');
  assert.equal(tracker.isPending('stop'), false);
  assert.equal(tracker.isShowingSpinner('stop'), false);

  // Slow action (>= 300ms) reveals spinner at 300ms and clears cleanly on completion.
  const slow = deferred();
  const slowRun = tracker.run('stop', () => slow.promise);
  assert.equal(tracker.isPending('stop'), true);
  assert.equal(tracker.isShowingSpinner('stop'), false);
  t.mock.timers.tick(PENDING_SPINNER_DELAY_MS);
  assert.equal(tracker.isShowingSpinner('stop'), true);
  assert.ok(changes >= 3);
  slow.resolve();
  const slowRes = await slowRun;
  assert.equal(slowRes.status, 'completed');
  assert.equal(tracker.isPending('stop'), false);
  assert.equal(tracker.isShowingSpinner('stop'), false);
});

test('PendingActionTracker deduplicates repeat presses on the same key and within a mutual-exclusion group', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = new PendingActionTracker(() => {});
  t.after(() => tracker.dispose());

  let allowCalls = 0;
  let denyCalls = 0;
  let otherCalls = 0;
  const gate = deferred();

  const first = tracker.run('allow_once', () => {
    allowCalls++;
    return gate.promise;
  }, { groupKey: 'approval:req-1' });

  // Repeat tap on Allow is ignored.
  const second = await tracker.run('allow_once', async () => {
    allowCalls++;
  }, { groupKey: 'approval:req-1' });
  assert.equal(second.status, 'deduped');

  // Sibling tap on Deny in the same approval group is also blocked.
  const sibling = await tracker.run('reject_once', async () => {
    denyCalls++;
  }, { groupKey: 'approval:req-1' });
  assert.equal(sibling.status, 'deduped');
  assert.equal(tracker.isGroupPending('approval:req-1'), true);
  assert.equal(tracker.pendingKeyForGroup('approval:req-1'), 'allow_once');

  // An unrelated group (e.g. another queue item) can still run independently.
  const other = await tracker.run('remove:q2', async () => {
    otherCalls++;
  }, { groupKey: 'queue:q2' });
  assert.equal(other.status, 'completed');
  assert.equal(otherCalls, 1);

  assert.equal(allowCalls, 1);
  assert.equal(denyCalls, 0);

  gate.resolve();
  assert.equal((await first).status, 'completed');
  assert.equal(tracker.isGroupPending('approval:req-1'), false);

  // After completion, a new press is accepted again.
  const after = await tracker.run('reject_once', async () => {
    denyCalls++;
  }, { groupKey: 'approval:req-1' });
  assert.equal(after.status, 'completed');
  assert.equal(denyCalls, 1);
});

test('PendingActionTracker recovers on failure, invokes onError, and accepts retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = new PendingActionTracker(() => {});
  t.after(() => tracker.dispose());

  const errors = [];
  const gate = deferred();
  const run = tracker.run('submit', () => gate.promise, {
    groupKey: 'question',
    onError: (err, timedOut) => { errors.push({ message: err.message, timedOut }); },
  });

  t.mock.timers.tick(PENDING_SPINNER_DELAY_MS);
  assert.equal(tracker.isShowingSpinner('submit'), true);

  gate.reject(new Error('host_rejected'));
  const res = await run;
  assert.equal(res.status, 'failed');
  assert.equal(res.error?.message, 'host_rejected');
  assert.equal(tracker.isPending('submit'), false);
  assert.equal(tracker.isGroupPending('question'), false);
  assert.equal(tracker.isShowingSpinner('submit'), false);
  assert.deepEqual(errors, [{ message: 'host_rejected', timedOut: false }]);

  // Retry succeeds cleanly.
  const retry = await tracker.run('submit', async () => {}, { groupKey: 'question' });
  assert.equal(retry.status, 'completed');
});

test('PendingActionTracker recovers on timeout, ignores stale late settlement, and allows retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = new PendingActionTracker(() => {});
  t.after(() => tracker.dispose());

  const errors = [];
  const hung = deferred();
  const first = tracker.run('queue:edit:1', () => hung.promise, {
    groupKey: 'queue:1',
    onError: (err, timedOut) => { errors.push({ err, timedOut }); },
  });

  t.mock.timers.tick(PENDING_SPINNER_DELAY_MS);
  assert.equal(tracker.isShowingSpinner('queue:edit:1'), true);

  // Still waiting just before timeout deadline.
  t.mock.timers.tick(PENDING_ACTION_TIMEOUT_MS - PENDING_SPINNER_DELAY_MS - 1);
  assert.equal(tracker.isPending('queue:edit:1'), true);
  assert.equal(errors.length, 0);

  // Timeout fires: button restores immediately and reports timeout.
  t.mock.timers.tick(1);
  const firstRes = await first;
  assert.equal(firstRes.status, 'timeout');
  assert.ok(firstRes.error instanceof PendingActionTimeoutError);
  assert.equal(tracker.isPending('queue:edit:1'), false);
  assert.equal(tracker.isGroupPending('queue:1'), false);
  assert.equal(tracker.isShowingSpinner('queue:edit:1'), false);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].timedOut, true);

  // Start a retry; then settle the old hung promise — must NOT clobber the active retry!
  const retryGate = deferred();
  const retry = tracker.run('queue:edit:1', () => retryGate.promise, { groupKey: 'queue:1' });
  assert.equal(tracker.isPending('queue:edit:1'), true);

  hung.reject(new Error('late_network_error'));
  await setImmediate();
  assert.equal(tracker.isPending('queue:edit:1'), true);
  assert.equal(errors.length, 1);

  retryGate.resolve();
  assert.equal((await retry).status, 'completed');
  assert.equal(tracker.isPending('queue:edit:1'), false);
});

test('SlowLineMonitor probes after 2500ms, flags slow when probe exceeds 1500ms, and clears on fast reply or reset', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const transitions = [];
  let probeCalls = 0;
  let activeProbe = null;
  const monitor = new SlowLineMonitor(
    () => {
      probeCalls++;
      activeProbe = deferred();
      return activeProbe.promise;
    },
    (slow) => { transitions.push(slow); },
  );
  t.after(() => monitor.dispose());

  // Start a watched request; fast reply before 2500ms never probes.
  const finishFast = monitor.begin();
  t.mock.timers.tick(SLOW_LOOK_MS - 1);
  finishFast();
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probeCalls, 0);
  assert.equal(monitor.isSlow, false);

  // Start two overlapping watched requests.
  const finishA = monitor.begin();
  const finishB = monitor.begin();
  assert.equal(monitor.waitingCount, 2);

  // At 2500ms, sends first probe.
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probeCalls, 1);
  assert.equal(monitor.isSlow, false);

  // Probe does not answer within 1500ms -> marks slow = true.
  t.mock.timers.tick(SLOW_PING_MS);
  assert.equal(monitor.isSlow, true);
  assert.deepEqual(transitions, [true]);

  // First request finishes, second still open -> stays slow; idempotent finishA() does not underflow.
  finishA();
  finishA();
  assert.equal(monitor.waitingCount, 1);
  assert.equal(monitor.isSlow, true);

  // Late probe resolves; next look cycle probes again and gets a fast answer -> slow clears to false!
  activeProbe.resolve();
  await setImmediate();
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probeCalls, 2);
  activeProbe.resolve();
  await setImmediate();
  assert.equal(monitor.isSlow, false);
  assert.deepEqual(transitions, [true, false]);

  // Next look cycle stalls again -> slow becomes true, then finishing last request clears slow immediately.
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probeCalls, 3);
  t.mock.timers.tick(SLOW_PING_MS);
  assert.equal(monitor.isSlow, true);
  finishB();
  assert.equal(monitor.waitingCount, 0);
  assert.equal(monitor.isSlow, false);
  assert.deepEqual(transitions, [true, false, true, false]);
});

test('HostSessions triggers slow-line banner callback on stalled user RPCs and clears on reply or close', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const slowEvents = [];
  const client = new HostSessions(
    'host-1',
    'Mac Studio',
    async (raw) => { sent.push(JSON.parse(raw)); },
    () => {},
    undefined,
    (slow) => { slowEvents.push(slow); },
  );
  t.after(() => client.close());

  // Unwatched background RPC (sessions.list) does not trigger slow-line probing.
  const listPromise = client.call(client.wire.listSessions());
  t.mock.timers.tick(SLOW_LOOK_MS + SLOW_PING_MS + 500);
  assert.equal(sent.filter((r) => r.method === 'projects.noProject').length, 0);
  assert.deepEqual(slowEvents, []);
  client.receive({ type: 'response', id: sent[0].id, result: [] });
  await listPromise;

  // Watched user action RPC (sessions.cancel) triggers probe after 2500ms and marks slow after 1500ms.
  const stopPromise = client.call(client.wire.sessionAction('cancel', 'sess-1'));
  const stopReq = sent.at(-1);
  assert.equal(stopReq.method, 'sessions.cancel');
  assert.equal(isSlowWatchedMethod(stopReq.method), true);
  assert.equal(isSlowWatchedMethod('projects.noProject'), false);

  t.mock.timers.tick(SLOW_LOOK_MS);
  const probeReq = sent.at(-1);
  assert.equal(probeReq.method, 'projects.noProject');
  assert.deepEqual(slowEvents, []);

  t.mock.timers.tick(SLOW_PING_MS);
  assert.deepEqual(slowEvents, [true]);

  // Reply arrives for stop -> clears slow immediately.
  client.receive({ type: 'response', id: stopReq.id, result: {} });
  await stopPromise;
  assert.deepEqual(slowEvents, [true, false]);

  // Another stalled watched call (permissions.respond) clears slow immediately when HostSessions.close() runs.
  const permPromise = client.call(client.wire.respond('sess-1', 'req-9', 'allow_once'));
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(sent.at(-1).method, 'projects.noProject');
  t.mock.timers.tick(SLOW_PING_MS);
  assert.deepEqual(slowEvents, [true, false, true]);
  client.close();
  await assert.rejects(permPromise, /host_restarted/);
  assert.deepEqual(slowEvents, [true, false, true, false]);
});

test('pending and slow-connection copy provides both languages and stays outside upstream tables', () => {
  assert.equal(slowConnectionBannerText('Mac Studio', 'en'), 'Slow connection. Waiting for Mac Studio…');
  assert.equal(slowConnectionBannerText('Mac Studio', 'zh-CN'), '线路较慢，正在等 Mac Studio 回应…');
  assert.equal(slowConnectionBannerText('', 'en'), 'Slow connection. Waiting for computer…');
  assert.equal(slowConnectionBannerText('', 'zh-CN'), '线路较慢，正在等电脑回应…');
  assert.equal(slowConnectionShortText('en'), 'Slow connection');
  assert.equal(slowConnectionShortText('zh-CN'), '线路较慢');
  assert.match(pendingActionTimeoutText('en'), /timed out/i);
  assert.match(pendingActionTimeoutText('zh-CN'), /超时/);
  assert.match(pendingActionFailedText('en'), /failed/i);
  assert.match(pendingActionFailedText('zh-CN'), /失败/);
  assert.equal(pendingSendingText('en'), 'Sending…');
  assert.equal(pendingSendingText('zh-CN'), '正在发送…');
  assert.equal(pendingActionDisconnectedText('zh-CN'), '连接已断开，恢复后再试。');
  assert.equal(pendingActionDisconnectedText('en'), 'The connection dropped. Try again once it reconnects.');
  assert.equal(pendingErrorMessage(new Error('host_restarted'), false, 'zh-CN'), '连接已断开，恢复后再试。');
  assert.equal(
    pendingErrorMessage(new Error('host_restarted'), false, 'en'),
    'The connection dropped. Try again once it reconnects.',
  );
  assert.equal(pendingErrorMessage(new Error('transport'), false, 'zh-CN'), '连接已断开，恢复后再试。');
  assert.equal(
    pendingErrorMessage(new Error('transport'), false, 'en'),
    'The connection dropped. Try again once it reconnects.',
  );
  assert.equal(pendingErrorMessage(new Error('offline'), false, 'zh-CN'), pendingActionFailedText('zh-CN'));
  assert.equal(pendingErrorMessage(new Error('offline'), false, 'en'), pendingActionFailedText('en'));
  assert.equal(pendingErrorMessage(new Error('action_failed'), false, 'zh-CN'), pendingActionFailedText('zh-CN'));
  assert.equal(pendingErrorMessage(new Error('action_failed'), false, 'en'), pendingActionFailedText('en'));
  assert.equal(pendingErrorMessage(new Error('Permission denied'), false, 'en'), 'Permission denied');
  assert.equal(pendingErrorMessage(new Error('host_restarted'), true, 'zh-CN'), pendingActionTimeoutText('zh-CN'));

  for (const upstreamFile of [
    '../main/ets/theme/SessionStrings.ets',
    '../main/ets/theme/RequestStrings.ets',
    '../main/ets/theme/BotStrings.ets',
    '../main/ets/theme/BotV2Strings.ets',
    '../main/ets/theme/Strings.ets',
  ]) {
    const content = readFileSync(new URL(upstreamFile, import.meta.url), 'utf8');
    assert.doesNotMatch(content, /Slow connection\. Waiting for/);
    assert.doesNotMatch(content, /线路较慢，正在等/);
  }
});

test('slow-watched method list covers HarmonyOS session, request, undo, and bot RPCs without watching the probe', () => {
  for (const method of [
    'permissions.respond',
    'sessions.cancel',
    'sessions.prompt',
    'sessions.queue',
    'sessions.steer',
    'sessions.sendNow',
    'sessions.unqueue',
    'sessions.resumeQueue',
    'sessions.retry',
    'sessions.putBack',
    'sessions.rewind',
    'sessions.sideAsk',
    'sessions.sideStop',
    'sessions.sideClear',
    'sessions.undoMemory',
    'decisions.answer',
    'decisions.undo',
    'market.answerPublish',
    'market.undoMcpChange',
    'settings.undoChange',
    'workflows.answerSuggestion',
    'bots.sendMain',
    'bots.sendChat',
    'bots.newChat',
    'bots.setPaused',
    'bots.retryPending',
    'bots.cancelRequest',
    'bots.moveToFront',
    'bots.deliveryAction',
    'bots.answerChange',
    'bots.channelReplyAnswer',
    'bots.answerMemoryProposal',
  ]) {
    assert.equal(isSlowWatchedMethod(method), true, `expected ${method} to be watched`);
  }
  assert.equal(isSlowWatchedMethod('projects.noProject'), false);
  assert.equal(isSlowWatchedMethod('sessions.list'), false);
});

test('session and bot surfaces wire PendingActionTracker and slow-connection banner', () => {
  const trackerFiles = [
    '../main/ets/components/ComposerBar.ets',
    '../main/ets/components/ComposerQueue.ets',
    '../main/ets/components/ApprovalCard.ets',
    '../main/ets/components/QuestionCard.ets',
    '../main/ets/components/PlanApprovalCard.ets',
    '../main/ets/components/ElicitationCards.ets',
    '../main/ets/components/RequestDock.ets',
    '../main/ets/components/DecisionCards.ets',
    '../main/ets/components/SystemRequestCards.ets',
    '../main/ets/components/AccessRequestCards.ets',
    '../main/ets/components/PublishReportCards.ets',
    '../main/ets/components/WorkflowGenUiCards.ets',
    '../main/ets/components/RoutineChangeCards.ets',
    '../main/ets/components/SubagentViews.ets',
    '../main/ets/components/SideChatSheet.ets',
    '../main/ets/components/WorkLine.ets',
    '../main/ets/pages/SessionDetailPage.ets',
    '../main/ets/pages/BotChatPage.ets',
    '../main/ets/pages/BotPage.ets',
    '../main/ets/components/BotApprovalViews.ets',
    '../main/ets/components/BotThreadCardsV2.ets',
    '../main/ets/components/BotThreadCards.ets',
    '../main/ets/components/BotTasksView.ets',
    '../main/ets/components/BotMemoryView.ets',
  ];
  for (const rel of trackerFiles) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /PendingActionTracker/, `${rel} should wire PendingActionTracker`);
    assert.match(src, /(pending|pendingActions)\.dispose\(\)/, `${rel} should dispose PendingActionTracker`);
  }

  for (const rel of [
    '../main/ets/components/SessionHeader.ets',
    '../main/ets/pages/BotChatPage.ets',
    '../main/ets/pages/BotPage.ets',
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /SlowConnectionBanner/, `${rel} should render SlowConnectionBanner`);
  }
  const composerSrc = readFileSync(new URL('../main/ets/components/ComposerBar.ets', import.meta.url), 'utf8');
  assert.match(composerSrc, /SlowConnectionPill/, 'ComposerBar.ets should render SlowConnectionPill');
});


test('AppStore.resolvePermission disconnecting mid-flight surfaces localized disconnect copy instead of host_restarted', async (t) => {
  const { store } = openApp();
  const sent = [];
  const client = new HostSessions(
    'h1',
    'Mac',
    async (raw) => { sent.push(JSON.parse(raw)); },
    (update) => store.receiveUpdate('h1', update),
  );
  store.clients.set('h1', client);
  const tracker = new PendingActionTracker(() => {});
  t.after(() => {
    client.close();
    tracker.dispose();
  });

  const shownZh = [];
  const shownEn = [];
  const pending = tracker.run(
    'allow_once',
    async () => {
      const result = await store.resolvePermission('h1/s1', 'req-1', 'allow_once');
      if (result.failure) throw new Error(result.failure);
    },
    {
      groupKey: 'approval:req-1',
      onError: (err, timedOut) => {
        shownZh.push(pendingErrorMessage(err, timedOut, 'zh-CN'));
        shownEn.push(pendingErrorMessage(err, timedOut, 'en'));
      },
    },
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'permissions.respond');

  // Simulate onDisconnect -> closeClient -> HostSessions.close() while the approval is in flight.
  client.close();
  const outcome = await pending;
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.error?.message, 'host_restarted');
  assert.deepEqual(shownZh, ['连接已断开，恢复后再试。']);
  assert.deepEqual(shownEn, ['The connection dropped. Try again once it reconnects.']);
  assert.notEqual(shownZh[0], 'host_restarted');
  assert.notEqual(shownEn[0], 'host_restarted');
});

test('AppStore.resolvePermissionWithReason returns raw host_restarted on mid-flight disconnect without mutating return contract', async (t) => {
  const { store } = openApp();
  const sent = [];
  const client = new HostSessions(
    'h1',
    'Mac',
    async (raw) => { sent.push(JSON.parse(raw)); },
    (update) => store.receiveUpdate('h1', update),
  );
  store.clients.set('h1', client);
  t.after(() => { client.close(); });

  const pending = store.resolvePermissionWithReason('h1/s1', 'req-2', 'allow_once');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'permissions.respond');

  client.close();
  const reason = await pending;
  assert.equal(reason, 'host_restarted');
  assert.equal(pendingErrorMessage(new Error(reason), false, 'zh-CN'), '连接已断开，恢复后再试。');
  assert.equal(pendingErrorMessage(new Error(reason), false, 'en'), 'The connection dropped. Try again once it reconnects.');
});
