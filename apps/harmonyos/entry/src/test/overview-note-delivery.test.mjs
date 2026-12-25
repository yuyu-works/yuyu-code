import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deliverOverviewDecisionNote,
  permissionAnswerNote,
} from '../main/ets/state/OverviewDecisionNote.ts';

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
