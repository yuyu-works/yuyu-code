import assert from 'node:assert/strict';
import test from 'node:test';

const {
  ActionInFlightGate,
  botActionFailedLead,
  botPauseActionKey,
  botRestoreChatActionKey,
  botUnarchiveTasksActionKey,
  formatBotActionFailure,
  formatBotBatchFailure,
  idleBotsDeleteBatchLeads,
  idleBotsKeepBatchLeads,
} = await import('../main/ets/state/BotActionFeedback.ts');

const { SwitchHold } = await import('../main/ets/state/SwitchHold.ts');

test('botActionFailedLead explains the real remaining state in English and Chinese', () => {
  const unbindEn = botActionFailedLead('unbind_owner', 'en');
  const unbindZh = botActionFailedLead('unbind_owner', 'zh-CN');
  assert.match(unbindEn, /still paired/i);
  assert.match(unbindZh, /配对/);

  const pauseEn = botActionFailedLead('bot_pause', 'en');
  const pauseZh = botActionFailedLead('bot_pause', 'zh-CN');
  assert.match(pauseEn, /still running/i);
  assert.match(pauseZh, /仍在运行/);

  const resumeEn = botActionFailedLead('bot_resume', 'en');
  const resumeZh = botActionFailedLead('bot_resume', 'zh-CN');
  assert.match(resumeEn, /still paused/i);
  assert.match(resumeZh, /暂停/);

  assert.match(botActionFailedLead('group_remove', 'en'), /still joined/i);
  assert.match(botActionFailedLead('group_decline', 'zh-CN'), /群聊/);
  assert.match(botActionFailedLead('group_join', 'zh-CN'), /群聊/);
  assert.match(botActionFailedLead('group_remove', 'zh-CN'), /群聊/);
  assert.ok(!botActionFailedLead('group_remove', 'zh-CN').includes('群组'));
  assert.match(botActionFailedLead('webhook_enable', 'en'), /still off/i);
  assert.match(botActionFailedLead('webhook_disable', 'en'), /still on/i);
  assert.match(botActionFailedLead('channel_enable', 'zh-CN'), /渠道.*关闭/);
  assert.match(botActionFailedLead('channel_disable', 'zh-CN'), /渠道.*开启/);
  assert.match(botActionFailedLead('channel_disconnect', 'zh-CN'), /渠道.*连接/);
  assert.match(botActionFailedLead('channel_setting', 'zh-CN'), /渠道/);
  assert.ok(!botActionFailedLead('channel_enable', 'zh-CN').includes('频道'));
  assert.match(botActionFailedLead('bot_restore_chat', 'en'), /still archived/i);
  assert.equal(botActionFailedLead('bot_unarchive_tasks', 'en', '', 1), 'Task is still dismissed.');
  assert.equal(botActionFailedLead('bot_unarchive_tasks', 'en', '', 3), '3 tasks are still dismissed.');
  assert.equal(botActionFailedLead('bot_unarchive_tasks', 'zh-CN', '', 3), '3 个任务仍处于已忽略状态。');
  assert.equal(botActionFailedLead('bot_reveal_file', 'en', 'Studio Mac'), 'Could not show file on Studio Mac.');
  assert.equal(botActionFailedLead('bot_reveal_file', 'zh-CN', 'Studio Mac'), '无法在 Studio Mac 上显示该文件。');
});

test('formatBotActionFailure maps definite errors with assertive leads and uses uncertain wording on timeout or mid-flight disconnect', () => {
  const definiteTokens = [
    'offline',
    'Host is offline',
    'unavailable',
    'unknown_method',
    'unauthorized',
    'cancelled',
    'not_found',
    'internal_error',
    'request_failed',
  ];

  for (const token of definiteTokens) {
    const en = formatBotActionFailure(botActionFailedLead('unbind_owner', 'en'), new Error(token), 'en');
    const zh = formatBotActionFailure(botActionFailedLead('unbind_owner', 'zh-CN'), new Error(token), 'zh-CN');
    assert.match(en, /still paired/i);
    assert.ok(!en.includes('_'), `EN leaked raw token for ${token}: ${en}`);
    assert.match(zh, /配对/);
    assert.ok(!zh.includes('_'), `ZH leaked raw token for ${token}: ${zh}`);
    assert.ok(!zh.toLowerCase().includes(token.toLowerCase()), `ZH leaked raw token for ${token}: ${zh}`);
  }

  // Timeout errors must not assert the old state still holds.
  const timeoutErrors = [
    new Error('Host response timed out'),
    new Error('timeout'),
    new Error('timeout: 15000ms'),
    Object.assign(new Error(''), { code: 'timeout' }),
  ];
  for (const err of timeoutErrors) {
    const en = formatBotActionFailure(botActionFailedLead('bot_delete', 'en'), err, 'en');
    const zh = formatBotActionFailure(botActionFailedLead('bot_delete', 'zh-CN'), err, 'zh-CN');
    assert.ok(!/was not deleted/i.test(en), `EN asserted state on timeout: ${en}`);
    assert.match(en, /may have already taken effect/i);
    assert.match(en, /timed out/i);
    assert.ok(!zh.includes('未被删除'), `ZH asserted state on timeout: ${zh}`);
    assert.match(zh, /可能已经生效/);
    assert.match(zh, /超时/);
  }

  // Mid-flight disconnects must not assert the old state still holds.
  const disconnectErrors = [
    new Error('host_restarted'),
    new Error('connection_lost'),
    Object.assign(new Error(''), { code: 'host_restarted' }),
  ];
  for (const err of disconnectErrors) {
    const en = formatBotActionFailure(botActionFailedLead('bot_pause', 'en'), err, 'en');
    const zh = formatBotActionFailure(botActionFailedLead('bot_pause', 'zh-CN'), err, 'zh-CN');
    assert.ok(!/still running/i.test(en), `EN asserted state on disconnect: ${en}`);
    assert.match(en, /may have already taken effect/i);
    assert.match(en, /connection dropped/i);
    assert.ok(!zh.includes('仍在运行'), `ZH asserted state on disconnect: ${zh}`);
    assert.match(zh, /可能已经生效/);
    assert.match(zh, /连接中断/);
  }

  // Coded definite error with empty message keeps assertive lead + localized reason.
  const coded = Object.assign(new Error(''), { code: 'unavailable' });
  const enCoded = formatBotActionFailure(botActionFailedLead('bot_pause', 'en'), coded, 'en');
  assert.match(enCoded, /Bot is still running\..*temporarily unavailable/i);

  // Human-readable server reason passes through alongside the lead.
  const custom = formatBotActionFailure(
    botActionFailedLead('webhook_delete', 'en'),
    new Error('Webhook is locked by policy'),
    'en',
  );
  assert.equal(custom, 'Webhook was not deleted. Webhook is locked by policy');

  // Empty error produces a clean retry prompt without vague duplication.
  assert.equal(
    formatBotActionFailure(botActionFailedLead('bot_reset_chat', 'en'), new Error(''), 'en'),
    'Default chat was not reset. Try again.',
  );
  assert.equal(
    formatBotActionFailure(botActionFailedLead('bot_reset_chat', 'zh-CN'), new Error(''), 'zh-CN'),
    '默认对话未被重置。请重试。',
  );
});

test('formatBotBatchFailure produces one counted message for partial or full batch failures', () => {
  const [oneEn, manyEn] = idleBotsDeleteBatchLeads('en');
  const [oneZh, manyZh] = idleBotsDeleteBatchLeads('zh-CN');

  assert.equal(formatBotBatchFailure(0, oneEn, manyEn, new Error('unavailable'), 'en'), '');
  assert.equal(
    formatBotBatchFailure(1, oneEn, manyEn, new Error('unavailable'), 'en'),
    '1 idle Bot could not be deleted. This computer is temporarily unavailable. Try again in a moment.',
  );
  assert.equal(
    formatBotBatchFailure(3, oneEn, manyEn, new Error('Host is offline'), 'en'),
    '3 idle Bots could not be deleted. This computer is not connected. Try again once it is back online.',
  );
  assert.equal(
    formatBotBatchFailure(2, oneZh, manyZh, new Error('unavailable'), 'zh-CN'),
    '2 个闲置 Bot 未能删除。这台电脑暂时无法处理这个请求，请稍后再试。',
  );

  // Batch timeout uses uncertain wording rather than claiming items were not deleted.
  const batchTimeoutZh = formatBotBatchFailure(2, oneZh, manyZh, new Error('Host response timed out'), 'zh-CN');
  assert.ok(!batchTimeoutZh.includes('未能删除'));
  assert.match(batchTimeoutZh, /可能已经生效/);

  const [keepOneEn, keepManyEn] = idleBotsKeepBatchLeads('en');
  assert.match(
    formatBotBatchFailure(2, keepOneEn, keepManyEn, new Error('unavailable'), 'en'),
    /^2 idle Bot reminders could not be dismissed\./,
  );
});

test('ActionInFlightGate blocks duplicate taps while an action is running and releases afterwards', async () => {
  const gate = new ActionInFlightGate();
  const key = botPauseActionKey('host-1', 'bot-1');
  let calls = 0;
  let errors = 0;
  let changes = 0;
  let releaseFirst = () => {};

  const firstPromise = gate.run(
    key,
    async () => {
      calls += 1;
      await new Promise((resolve) => { releaseFirst = resolve; });
      throw new Error('timeout');
    },
    () => { errors += 1; },
    () => { changes += 1; },
  );

  assert.equal(gate.isBusy(key), true);
  assert.equal(changes, 1);

  // Second tap on the same action is ignored while the first is in flight.
  const second = await gate.run(
    key,
    async () => { calls += 1; },
    () => { errors += 1; },
  );
  assert.equal(second.status, 'skipped');
  assert.equal(calls, 1);
  assert.equal(errors, 0);

  // Different key runs independently.
  const other = await gate.run(
    botRestoreChatActionKey('host-1', 'bot-1', 'chat-2'),
    async () => { calls += 1; },
    () => { errors += 1; },
  );
  assert.equal(other.status, 'ok');
  assert.equal(calls, 2);

  // Finish the first call (with failure) and verify gate releases cleanly.
  releaseFirst();
  const first = await firstPromise;
  assert.equal(first.status, 'failed');
  assert.equal(errors, 1);
  assert.equal(gate.isBusy(key), false);
  assert.equal(changes, 2);

  // Retrying after failure is allowed again.
  const retry = await gate.run(
    key,
    async () => { calls += 1; },
    () => { errors += 1; },
  );
  assert.equal(retry.status, 'ok');
  assert.equal(calls, 3);
});

test('ActionInFlightGate.runBatch aggregates partial failures into one counted outcome', async () => {
  const gate = new ActionInFlightGate();
  const bots = [
    { id: 'b1', fail: false },
    { id: 'b2', fail: true, err: new Error('unavailable') },
    { id: 'b3', fail: true, err: new Error('offline') },
  ];

  const outcome = await gate.runBatch(
    'idle:delete',
    bots,
    async (b) => {
      if (b.fail) throw b.err;
    },
  );

  assert.equal(outcome.skipped, false);
  assert.equal(outcome.total, 3);
  assert.equal(outcome.succeeded, 1);
  assert.equal(outcome.failed, 2);
  const [oneEn, manyEn] = idleBotsDeleteBatchLeads('en');
  assert.equal(
    formatBotBatchFailure(outcome.failed, oneEn, manyEn, outcome.firstError, 'en'),
    '2 idle Bots could not be deleted. This computer is temporarily unavailable. Try again in a moment.',
  );

  // Weighted batch counts bots per host when dismissing idle bots across hosts.
  const hostGroups = [
    { hostId: 'h1', ids: ['a', 'b'], fail: true },
    { hostId: 'h2', ids: ['c'], fail: false },
  ];
  const weighted = await gate.runBatch(
    'idle:keep',
    hostGroups,
    async (g) => {
      if (g.fail) throw new Error('Host is offline');
    },
    (g) => g.ids.length,
  );
  assert.equal(weighted.total, 3);
  assert.equal(weighted.succeeded, 1);
  assert.equal(weighted.failed, 2);
  assert.equal(botUnarchiveTasksActionKey('h1', ['r1', 'r2']), 'bot:unarchiveTasks:h1/r1,r2');
});

test('SwitchHold rolls a failed switch flip back to its old state without triggering a second save', () => {
  const hold = new SwitchHold();
  // Real state is ON (true). User taps to OFF (false).
  const round = hold.flip(false, true);
  assert.ok(round > 0);
  assert.equal(hold.shows(true), false);

  // Save fails -> letGo clears the hold -> switch returns to ON (true).
  hold.over(round);
  assert.equal(hold.shows(true), true);

  // ArkUI fires onChange(true) when moving back -> treated as no flip (0).
  assert.equal(hold.flip(true, true), 0);
});

test('ActionInFlightGate.runQueued serializes distinct settings with fresh state, continues after failure, and deduplicates repeat taps', async () => {
  const gate = new ActionInFlightGate();
  const queueKey = 'bot:settingsQueue:h1/b1';
  let botNotify = { waiting: true, done: true, failed: true };
  const sent = [];
  let releaseFirst = () => {};

  // First setting starts and stays in flight.
  const firstPromise = gate.runQueued(
    queueKey,
    'notify-waiting',
    async () => {
      const payload = { ...botNotify, waiting: false };
      sent.push({ kind: 'waiting', payload });
      await new Promise((resolve) => { releaseFirst = resolve; });
      botNotify = payload;
    },
    () => {},
  );

  // Wait one microtask so the first action has entered its work().
  await Promise.resolve();
  assert.equal(sent.length, 1);
  assert.equal(gate.isBusy('notify-waiting'), true);

  // Double-tap on the same setting is deduplicated.
  const dupFirst = await gate.runQueued(
    queueKey,
    'notify-waiting',
    async () => {
      sent.push({ kind: 'waiting-dup', payload: { ...botNotify, waiting: false } });
    },
    () => {},
  );
  assert.equal(dupFirst.status, 'skipped');
  assert.equal(sent.length, 1);

  // Second distinct setting submitted while first is still in flight is queued, NOT dropped.
  const secondPromise = gate.runQueued(
    queueKey,
    'notify-done',
    async () => {
      const payload = { ...botNotify, done: false };
      sent.push({ kind: 'done', payload });
      botNotify = payload;
    },
    () => {},
  );
  assert.equal(gate.isBusy('notify-done'), true);

  // Double-tap on the queued second setting is also deduplicated.
  const dupSecond = await gate.runQueued(
    queueKey,
    'notify-done',
    async () => {
      sent.push({ kind: 'done-dup', payload: { ...botNotify, done: false } });
    },
    () => {},
  );
  assert.equal(dupSecond.status, 'skipped');
  assert.equal(sent.length, 1, 'second setting waits until first finishes so it reads fresh state');

  releaseFirst();
  const [r1, r2] = await Promise.all([firstPromise, secondPromise]);
  assert.equal(r1.status, 'ok');
  assert.equal(r2.status, 'ok');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].payload, { waiting: false, done: true, failed: true });
  assert.deepEqual(sent[1].payload, { waiting: false, done: false, failed: true });
  assert.deepEqual(botNotify, { waiting: false, done: false, failed: true });

  // When the first queued setting fails, its error is reported and the second still runs cleanly.
  const errors = [];
  const afterFailSent = [];
  let releaseFail = () => {};
  const failFirst = gate.runQueued(
    queueKey,
    'limit-concurrent-2',
    async () => {
      afterFailSent.push('first');
      await new Promise((resolve) => { releaseFail = resolve; });
      throw new Error('unavailable');
    },
    (err) => { errors.push(err); },
  );
  const runSecond = gate.runQueued(
    queueKey,
    'limit-daily-10',
    async () => {
      afterFailSent.push('second');
    },
    (err) => { errors.push(err); },
  );
  await Promise.resolve();
  releaseFail();
  const [f1, f2] = await Promise.all([failFirst, runSecond]);
  assert.equal(f1.status, 'failed');
  assert.equal(f2.status, 'ok');
  assert.deepEqual(afterFailSent, ['first', 'second']);
  assert.equal(errors.length, 1);
  assert.equal(gate.isBusy('limit-concurrent-2'), false);
  assert.equal(gate.isBusy('limit-daily-10'), false);
});

test('ActionInFlightGate.runQueued allows A -> B -> A while skipping consecutive duplicates (A -> A and A -> B -> B)', async () => {
  const gate = new ActionInFlightGate();
  const queueKey = 'bot:settingsQueue:h1/b1';

  // Case 1: A -> B -> A all run in order, landing on A; isBusy('effort:high') stays true until both A calls finish.
  let currentEffort = 'medium';
  const sent = [];
  let releaseA1 = () => {};
  let releaseB = () => {};
  let releaseA2 = () => {};

  const pA1 = gate.runQueued(
    queueKey,
    'effort:high',
    async () => {
      sent.push('high-1');
      await new Promise((resolve) => { releaseA1 = resolve; });
      currentEffort = 'high';
    },
    () => {},
  );
  await Promise.resolve();
  assert.equal(gate.isBusy('effort:high'), true);

  const pB = gate.runQueued(
    queueKey,
    'effort:low',
    async () => {
      sent.push('low');
      await new Promise((resolve) => { releaseB = resolve; });
      currentEffort = 'low';
    },
    () => {},
  );
  const pA2 = gate.runQueued(
    queueKey,
    'effort:high',
    async () => {
      sent.push('high-2');
      await new Promise((resolve) => { releaseA2 = resolve; });
      currentEffort = 'high';
    },
    () => {},
  );

  // A consecutive repeat of A right after A2 is skipped.
  const pA3 = await gate.runQueued(
    queueKey,
    'effort:high',
    async () => { sent.push('high-3-dup'); },
    () => {},
  );
  assert.equal(pA3.status, 'skipped');
  assert.equal(gate.isBusy('effort:high'), true);
  assert.equal(gate.isBusy('effort:low'), true);

  // Finish A1: isBusy('effort:high') MUST remain true because A2 is still queued.
  releaseA1();
  const rA1 = await pA1;
  assert.equal(rA1.status, 'ok');
  assert.equal(gate.isBusy('effort:high'), true);

  // Wait for B to enter work(), finish B: isBusy('effort:low') clears while 'effort:high' stays busy.
  await Promise.resolve();
  assert.deepEqual(sent, ['high-1', 'low']);
  releaseB();
  const rB = await pB;
  assert.equal(rB.status, 'ok');
  assert.equal(gate.isBusy('effort:low'), false);
  assert.equal(gate.isBusy('effort:high'), true);

  // Wait for A2 to enter work(), finish A2: now isBusy('effort:high') clears and final state is 'high'.
  await Promise.resolve();
  assert.deepEqual(sent, ['high-1', 'low', 'high-2']);
  releaseA2();
  const rA2 = await pA2;
  assert.equal(rA2.status, 'ok');
  assert.equal(currentEffort, 'high');
  assert.equal(gate.isBusy('effort:high'), false);

  // Case 2: A -> A sends only once.
  const sentAA = [];
  let releaseOnlyA = () => {};
  const onlyA1 = gate.runQueued(
    queueKey,
    'effort:high',
    async () => {
      sentAA.push('A');
      await new Promise((resolve) => { releaseOnlyA = resolve; });
    },
    () => {},
  );
  await Promise.resolve();
  const onlyA2 = await gate.runQueued(
    queueKey,
    'effort:high',
    async () => { sentAA.push('A-dup'); },
    () => {},
  );
  assert.equal(onlyA2.status, 'skipped');
  releaseOnlyA();
  assert.equal((await onlyA1).status, 'ok');
  assert.deepEqual(sentAA, ['A']);
  assert.equal(gate.isBusy('effort:high'), false);

  // Case 3: A -> B -> B sends only A and B.
  const sentABB = [];
  let releaseABBFirst = () => {};
  const abbA = gate.runQueued(
    queueKey,
    'effort:high',
    async () => {
      sentABB.push('A');
      await new Promise((resolve) => { releaseABBFirst = resolve; });
    },
    () => {},
  );
  await Promise.resolve();
  const abbB1 = gate.runQueued(
    queueKey,
    'effort:low',
    async () => { sentABB.push('B'); },
    () => {},
  );
  const abbB2 = await gate.runQueued(
    queueKey,
    'effort:low',
    async () => { sentABB.push('B-dup'); },
    () => {},
  );
  assert.equal(abbB2.status, 'skipped');
  releaseABBFirst();
  const [resA, resB1] = await Promise.all([abbA, abbB1]);
  assert.equal(resA.status, 'ok');
  assert.equal(resB1.status, 'ok');
  assert.deepEqual(sentABB, ['A', 'B']);
  assert.equal(gate.isBusy('effort:high'), false);
  assert.equal(gate.isBusy('effort:low'), false);
});
