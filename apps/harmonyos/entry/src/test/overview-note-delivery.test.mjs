import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deliverOverviewDecisionNote,
  permissionAnswerNote,
  shouldClearPendingOverviewNote,
  shouldLeaveOverviewDetail,
} from '../main/ets/state/OverviewDecisionNote.ts';
import { AnswerNotShown } from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
import { openApp } from './app-store.mjs';

function openApprovalApp() {
  return openApp(new Map(), {
    isSessionPending,
    pendingAskReadKey,
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
  });
}

test('only note-capable allow, deny, always-allow, and plan options get inline notes', () => {
  const cases = [
    ['allow once', true, 'keep going'],
    ['deny', false, undefined],
    ['allow always', false, undefined],
    ['approve plan', true, 'keep going'],
  ];
  for (const [name, takesNote, expected] of cases) {
    assert.equal(permissionAnswerNote(' keep going ', takesNote), expected, name);
  }
});

function adapter(calls, hooks = {}) {
  return {
    async queue(sessionId, text, requestId) {
      calls.push(['queue', sessionId, text, requestId]);
      return hooks.itemId ?? 'q-note';
    },
    async steer(sessionId, itemId) {
      calls.push(['steer', sessionId, itemId]);
      if (hooks.steerError !== undefined) throw hooks.steerError;
    },
    async sendNow(sessionId, itemId) {
      calls.push(['sendNow', sessionId, itemId]);
      if (hooks.sendNowError !== undefined) throw hooks.sendNowError;
    },
    canLeaveAllowedNoteQueued(error) {
      return error.code === 'busy' || error.code === 'restricted';
    },
  };
}

test('allowed notes are queued then steered, and never sent now', async () => {
  const calls = [];
  const result = await deliverOverviewDecisionNote(adapter(calls), 's-1', '  continue  ', true, 'req-1');
  assert.equal(result.delivered, true);
  assert.deepEqual(calls, [['queue', 's-1', 'continue', 'req-1'], ['steer', 's-1', 'q-note']]);
});

test('denied notes are queued then sent now', async () => {
  const calls = [];
  const result = await deliverOverviewDecisionNote(adapter(calls), 's-1', 'stop', false, 'req-2');
  assert.equal(result.delivered, true);
  assert.deepEqual(calls, [['queue', 's-1', 'stop', 'req-2'], ['sendNow', 's-1', 'q-note']]);
});

test('busy or restricted steer leaves an allowed note queued without error', async () => {
  for (const code of ['busy', 'restricted']) {
    const calls = [];
    const result = await deliverOverviewDecisionNote(
      adapter(calls, { steerError: Object.assign(new Error(code), { code }) }), 's-1', 'note', true, 'req-3',
    );
    assert.equal(result.delivered, true, code);
    assert.deepEqual(calls.map((entry) => entry[0]), ['queue', 'steer'], code);
  }
});

test('a queued allow or deny note is delivered when its dispatch returns not_found', async () => {
  for (const allows of [true, false]) {
    const calls = [];
    const code = 'not_found';
    const host = adapter(calls, {
      ...(allows
        ? { steerError: Object.assign(new Error(code), { code }) }
        : { sendNowError: Object.assign(new Error(code), { code }) }),
    });
    const result = await deliverOverviewDecisionNote(host, 's-1', 'note', allows, `req-${allows}`);
    assert.equal(result.delivered, true);
    assert.equal(calls.filter((entry) => entry[0] === 'queue').length, 1);
    assert.deepEqual(calls.map((entry) => entry[0]), ['queue', allows ? 'steer' : 'sendNow']);
  }
});

test('retry treats not_found as delivered without queueing the note a second time', async () => {
  for (const allows of [true, false]) {
    const calls = [];
    const hooks = allows
      ? { steerError: Object.assign(new Error('offline'), { code: 'offline' }) }
      : { sendNowError: Object.assign(new Error('offline'), { code: 'offline' }) };
    const host = adapter(calls, hooks);
    const requestId = `req-retry-${allows}`;
    const first = await deliverOverviewDecisionNote(host, 's-1', 'note', allows, requestId);
    assert.equal(first.delivered, false);

    const notFound = Object.assign(new Error('not_found'), { code: 'not_found' });
    if (allows) hooks.steerError = notFound;
    else hooks.sendNowError = notFound;
    const retry = await deliverOverviewDecisionNote(
      host, 's-1', 'note', allows, requestId, first.pendingItemId,
    );

    assert.equal(retry.delivered, true);
    assert.equal(calls.filter((entry) => entry[0] === 'queue').length, 1);
    assert.deepEqual(calls.map((entry) => entry[0]), [
      'queue', allows ? 'steer' : 'sendNow', allows ? 'steer' : 'sendNow',
    ]);
  }
});

test('retry reuses a queued item after dispatch failed', async () => {
  const calls = [];
  const hooks = { steerError: Object.assign(new Error('offline'), { code: 'offline' }) };
  const host = adapter(calls, hooks);
  const first = await deliverOverviewDecisionNote(host, 's-1', 'note', true, 'req-4');
  assert.equal(first.delivered, false);
  assert.equal(first.pendingItemId, 'q-note');

  delete hooks.steerError;
  const retry = await deliverOverviewDecisionNote(host, 's-1', 'note', true, 'req-4', first.pendingItemId);
  assert.equal(retry.delivered, true);
  assert.deepEqual(calls.map((entry) => entry[0]), ['queue', 'steer', 'steer']);
});

test('a queue retry reuses its request id when the first receipt is lost', async () => {
  const calls = [];
  let failQueue = true;
  const host = adapter(calls, {});
  host.queue = async (sessionId, text, requestId) => {
    calls.push(['queue', sessionId, text, requestId]);
    if (failQueue) throw new Error('offline');
    return 'q-retry';
  };
  const first = await deliverOverviewDecisionNote(host, 's-1', 'note', true, 'req-stable');
  assert.equal(first.delivered, false);
  assert.equal(first.pendingRequestId, 'req-stable');

  failQueue = false;
  const retry = await deliverOverviewDecisionNote(host, 's-1', 'note', true, first.pendingRequestId);
  assert.equal(retry.delivered, true);
  assert.deepEqual(calls.filter((entry) => entry[0] === 'queue').map((entry) => entry[3]), ['req-stable', 'req-stable']);
});

test('shouldLeaveOverviewDetail leaves only when empty, banner-free, and not embedded', () => {
  assert.equal(shouldLeaveOverviewDetail(0, false, false), true);
  assert.equal(shouldLeaveOverviewDetail(0, true, false), false);
  assert.equal(shouldLeaveOverviewDetail(0, false, true), false);
  assert.equal(shouldLeaveOverviewDetail(1, false, false), false);
  assert.equal(shouldClearPendingOverviewNote('p-1', 'p-1'), true);
  assert.equal(shouldClearPendingOverviewNote('p-1', 'p-2'), false);
  assert.equal(shouldClearPendingOverviewNote(undefined, 'p-1'), false);
});

test('card replies preserve the receipt and recheck the shown request before writing', async () => {
  const cards = [
    (store, check) => store.resolvePermission('h1/s-1', 'r', 'allow_once', undefined, check),
    (store, check) => store.submitQuestion('h1/s-1', 'r', [{ question: 0, choices: [1] }], check),
    (store, check) => store.submitElicitationForm('h1/s-1', 'r', { color: 'blue' }, check),
  ];
  for (const send of cards) {
    const { store } = openApprovalApp();
    let writes = 0;
    let code;
    store.clients.get('h1').call = async () => {
      writes++;
      if (code) throw new HostCallError(code, 'No receipt');
      return {};
    };
    await assert.rejects(send(store, () => { throw new AnswerNotShown('moved'); }), AnswerNotShown);
    assert.equal(writes, 0);
    const check = (id) => assert.equal(id, 'r');
    assert.deepEqual(await send(store, check), {});
    assert.equal(writes, 1);
    for (code of ['forbidden', 'timeout']) {
      const failed = await send(store, check);
      assert.equal(failed.failureCode, code);
      assert.equal(failed.failure, 'No receipt');
      assert.equal(failed.gone, undefined);
    }
    code = 'not_found';
    assert.deepEqual(await send(store, check), { gone: true });
    store.clients.clear();
    assert.equal((await send(store, check)).failureCode, 'offline');
  }
});

test('AppStore distinguishes not_found from answered on allow and deny while card helpers stay quiet', async () => {
  for (const optionId of ['allow_once', 'reject_once']) {
    const app = openApprovalApp();
    app.store.clients.get('h1').call = async (req) => {
      app.calls.push({ method: req.method, params: req.params });
      throw new HostCallError('not_found', 'not_found');
    };
    const outcome = await app.store.resolvePermissionOutcome('h1/s-1', 'p-1', optionId);
    assert.deepEqual(outcome, { status: 'already_answered' }, optionId);

    // Existing card callers still settle quietly on not_found without throwing.
    await app.store.resolvePermission('h1/s-1', 'p-1', optionId);
    await app.store.submitQuestion('h1/s-1', 'q-1', []);
    await app.store.submitElicitationForm('h1/s-1', 'e-1', {});
  }

  // Normal response reports answered.
  const okApp = openApprovalApp();
  const okOutcome = await okApp.store.resolvePermissionOutcome('h1/s-1', 'p-1', 'allow_once');
  assert.deepEqual(okOutcome, { status: 'answered' });
});

test('AppStore distinguishes not_found on the bot_work fallback route', async () => {
  const app = openApprovalApp();
  const store = app.store;
  const calls = [];
  store.clients.get('h1').call = async (req) => {
    calls.push({ method: req.method, params: req.params });
    if (req.method === 'permissions.respond' && req.params.sessionId === 's-work') {
      throw new HostCallError('restricted', 'restricted');
    }
    if (req.method === 'permissions.respond' && req.params.sessionId === 's-main') {
      throw new HostCallError('not_found', 'not_found');
    }
    return {};
  };
  store.bots = [{
    id: 'bot-dev',
    hostId: 'h1',
    name: 'Dev Bot',
    mainSessionId: 's-main',
    chats: [],
  }];
  store.botRequests = [{
    id: 'req-1',
    hostId: 'h1',
    botId: 'bot-dev',
    title: 'Fix CI',
    prompt: '',
    source: { kind: 'main', sessionId: 's-main' },
    targetHostId: null,
    targetHostName: 'Mac',
    targetPlatform: 'darwin',
    projectPath: '/repo',
    projectName: 'repo',
    agentId: 'claude-code',
    scope: { level: 'commands', web: false },
    worktree: false,
    sessionId: 's-work',
    status: 'waiting_user',
    createdAt: 1,
    updatedAt: 2,
  }];
  store.sessions = [{
    id: 'h1/s-work',
    hostId: 'h1',
    agentId: 'claude-code',
    agentName: 'Claude',
    title: 'Fix CI',
    projectPath: '/repo',
    projectName: 'repo',
    origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: 'h1', requestId: 'req-1' },
    phase: 'needs_you',
    status: 'running',
    updatedAt: 2,
    unread: false,
    pendingRequestCount: 1,
  }];
  store.threads['h1/s-work'] = {
    sessionId: 's-work',
    hostId: 'h1',
    fullSessionId: 'h1/s-work',
    seq: 1,
    hasOlder: false,
    entries: [{
      id: 'perm-1',
      kind: 'permission',
      createdAt: 1,
      permission: {
        requestId: 'p-1',
        sessionId: 's-work',
        actionKind: 'execute',
        title: 'Run tests',
        summary: 'npm test',
        options: [{ optionId: 'allow', label: 'Allow', kind: 'allow_once', tone: 'primary' }],
      },
    }],
  };

  const outcome = await store.resolvePermissionOutcome('h1/s-work', 'p-1', 'allow');
  assert.deepEqual(outcome, { status: 'already_answered' });
  assert.deepEqual(
    calls.filter((c) => c.method === 'permissions.respond').map((c) => c.params.sessionId),
    ['s-work', 's-main'],
  );

  // resolvePermission remains quiet on fallback not_found as well.
  await store.resolvePermission('h1/s-work', 'p-1', 'allow');
});
