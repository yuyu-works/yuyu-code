// Unit tests for same-account remote discovery approval protocol, groupCodeOf,
// and PairingRequestQueue state transitions.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAnswerDiscoveryRequest,
  buildPendingDiscoveryRequest,
  discoveryEndsAt,
  fetchPendingDiscovery,
  formatDiscoveryCode,
  groupCodeOf,
  isDiscoveryEventMessage,
  PairingRequestQueue,
  parseAnswerDiscoveryResult,
  parseDiscoveryEventMessage,
  parseDiscoveryRequestEvent,
  parsePendingDiscoveryResult,
  REMOTE_ANSWER_DISCOVERY_METHOD,
  REMOTE_DISCOVERY_EVENT,
  REMOTE_PENDING_DISCOVERY_METHOD,
  sanitizeDiscoveryDeviceName,
  submitDiscoveryAnswer,
} from '../main/ets/index.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const pairVectors = JSON.parse(
  readFileSync(resolve(testDir, 'vectors', 'pair-code-vectors.json'), 'utf8'),
);

function makeConfirmEvent(overrides = {}) {
  const reqOverrides = overrides.request ?? {};
  return {
    requestId: overrides.requestId ?? 1,
    request: {
      state: 'confirm',
      device: {
        name: 'Alice Phone',
        model: 'Mate 70 Pro',
        kind: 'harmonyos',
        platform: 'HarmonyOS 6.1',
        known: false,
        ...(reqOverrides.device ?? {}),
      },
      code: reqOverrides.code ?? '123456',
      startedAt: reqOverrides.startedAt ?? 1_700_000_000_000,
      expiresAt: reqOverrides.expiresAt ?? 1_700_000_120_000,
      deviceConfirmed: reqOverrides.deviceConfirmed ?? false,
      ...(reqOverrides.transcript !== undefined ? { transcript: reqOverrides.transcript } : {}),
      ...(reqOverrides.group !== undefined ? { group: reqOverrides.group } : {}),
    },
  };
}

function makeClosedEvent(requestId, reason = 'added', answeredOn) {
  return {
    requestId,
    request: {
      state: 'closed',
      reason,
      ...(answeredOn !== undefined ? { answeredOn } : {}),
    },
  };
}

test('parses valid confirm and closed discovery events in both direct and wrapped envelopes', () => {
  const confirmPayload = makeConfirmEvent({
    requestId: 7,
    request: {
      deviceConfirmed: true,
      device: { known: true },
      transcript: {
        hash: pairVectors.single[0].hash,
        hostNonce: pairVectors.single[0].hostNonce,
        deviceNonce: pairVectors.single[0].deviceNonce,
      },
      group: { id: 'grp-1', hosts: ['host-a', 'host-b'] },
    },
  });

  const directMsg = { type: REMOTE_DISCOVERY_EVENT, event: confirmPayload };
  const wrappedMsg = { type: 'event', event: directMsg };

  assert.equal(isDiscoveryEventMessage(directMsg), true);
  assert.equal(isDiscoveryEventMessage(wrappedMsg), true);
  assert.equal(isDiscoveryEventMessage({ type: 'session.summary' }), false);

  const parsedDirect = parseDiscoveryEventMessage(directMsg);
  const parsedWrapped = parseDiscoveryEventMessage(wrappedMsg);
  assert.deepEqual(parsedDirect, confirmPayload);
  assert.deepEqual(parsedWrapped, confirmPayload);

  for (const reason of ['added', 'rejected', 'cancelled', 'expired', 'stopped']) {
    const closed = makeClosedEvent(7, reason, reason === 'added' ? 'iPhone' : undefined);
    const parsed = parseDiscoveryEventMessage({ type: REMOTE_DISCOVERY_EVENT, event: closed });
    assert.deepEqual(parsed, closed);
  }
});

test('rejects malformed discovery events and validates pending/answer RPC payloads', () => {
  const invalidPayloads = [
    null,
    {},
    { requestId: 0, request: { state: 'closed', reason: 'added' } },
    { requestId: -1, request: { state: 'closed', reason: 'added' } },
    { requestId: 1.5, request: { state: 'closed', reason: 'added' } },
    { requestId: 1, request: { state: 'unknown' } },
    { requestId: 1, request: { state: 'closed', reason: 'bogus' } },
    { requestId: 1, request: { state: 'confirm', code: '12345', startedAt: 1, expiresAt: 2, deviceConfirmed: true, device: { name: 'X' } } },
    { requestId: 1, request: { state: 'confirm', code: '123456', startedAt: 1, expiresAt: 2, deviceConfirmed: 'yes', device: { name: 'X' } } },
    { requestId: 1, request: { state: 'confirm', code: '123456', startedAt: 1, expiresAt: 2, deviceConfirmed: true, device: { name: '' } } },
    { requestId: 1, request: { state: 'confirm', code: '123456', startedAt: 1, expiresAt: 2, deviceConfirmed: true, device: { name: 'X' }, group: { id: 'g', hosts: [] } } },
    { requestId: 1, request: { state: 'confirm', code: '123456', startedAt: 1, expiresAt: 2, deviceConfirmed: true, device: { name: 'X' }, transcript: { hash: 'a', hostNonce: '' } } },
  ];

  for (const bad of invalidPayloads) {
    assert.equal(parseDiscoveryRequestEvent(bad), null);
  }

  assert.equal(parsePendingDiscoveryResult(null), null);
  assert.equal(parsePendingDiscoveryResult(undefined), null);
  assert.notEqual(parsePendingDiscoveryResult(makeConfirmEvent()), null);

  assert.equal(parseAnswerDiscoveryResult(null), 'counted');
  assert.equal(parseAnswerDiscoveryResult('gone'), 'gone');
  assert.throws(() => parseAnswerDiscoveryResult('unexpected'), /Invalid remote\.answerDiscovery response/);
});

test('builds and invokes pendingDiscovery and answerDiscovery RPC frames with name sanitization', async () => {
  assert.deepEqual(buildPendingDiscoveryRequest(4), {
    type: 'request',
    id: 4,
    method: REMOTE_PENDING_DISCOVERY_METHOD,
    params: null,
  });

  const longName = '  ' + 'A'.repeat(80) + '  ';
  assert.deepEqual(buildAnswerDiscoveryRequest(5, 9, true, longName), {
    type: 'request',
    id: 5,
    method: REMOTE_ANSWER_DISCOVERY_METHOD,
    params: {
      requestId: 9,
      add: true,
      name: 'A'.repeat(64),
    },
  });

  assert.equal(formatDiscoveryCode('123456'), '123 456');
  assert.equal(sanitizeDiscoveryDeviceName('   ', 'Fallback Phone'), 'Fallback Phone');
  assert.equal(sanitizeDiscoveryDeviceName('  Work Phone  ', 'Fallback'), 'Work Phone');

  const calls = [];
  const sample = makeConfirmEvent({ requestId: 11 });
  const invoker = async (method, params) => {
    calls.push({ method, params });
    if (method === REMOTE_PENDING_DISCOVERY_METHOD) {
      return sample;
    }
    return params.add ? null : 'gone';
  };

  assert.deepEqual(await fetchPendingDiscovery(invoker), sample);
  assert.equal(await submitDiscoveryAnswer(invoker, 11, true, '  My Phone '), 'counted');
  assert.equal(await submitDiscoveryAnswer(invoker, 11, false, 'My Phone'), 'gone');
  assert.deepEqual(calls, [
    { method: 'remote.pendingDiscovery', params: null },
    { method: 'remote.answerDiscovery', params: { requestId: 11, add: true, name: 'My Phone' } },
    { method: 'remote.answerDiscovery', params: { requestId: 11, add: false, name: 'My Phone' } },
  ]);
});

test('groupCodeOf matches all shared pair-code-vectors.json group vectors regardless of arrival order', async () => {
  for (const vec of pairVectors.group) {
    const order = vec.hosts.map((h) => h.relayId);
    const reversedParts = vec.hosts
      .slice()
      .reverse()
      .map((h) => ({
        relayId: h.relayId,
        transcript: {
          hash: h.hash,
          hostNonce: h.hostNonce,
          deviceNonce: h.deviceNonce,
        },
      }));

    assert.equal(await groupCodeOf(reversedParts, order), vec.code);
    // Missing one host in the declared order yields null.
    assert.equal(await groupCodeOf(reversedParts.slice(1), order), null);
  }

  // Invalid base64url / wrong byte length yields null.
  assert.equal(
    await groupCodeOf(
      [{ relayId: 'r1', transcript: { hash: 'AAAA', hostNonce: 'BBBB', deviceNonce: 'CCCC' } }],
      ['r1'],
    ),
    null,
  );
});

test('PairingRequestQueue handles single-host updates, FIFO ordering, closed cleanup, expiry, and disconnect', async () => {
  const queue = new PairingRequestQueue();
  const now = 1_700_000_010_000;
  const mac = { hostId: 'host-mac', hostName: 'Mac Studio', platform: 'darwin', relayId: 'relay-mac' };
  const linux = { hostId: 'host-linux', hostName: 'Dev Box', platform: 'linux', relayId: 'relay-linux' };

  await queue.applyEvent(
    mac,
    makeConfirmEvent({
      requestId: 1,
      request: { code: '111222', startedAt: 1_700_000_000_000, expiresAt: now + 60_000, deviceConfirmed: false },
    }),
    now,
  );
  await queue.applyEvent(
    linux,
    makeConfirmEvent({
      requestId: 2,
      request: { code: '333444', startedAt: 1_700_000_005_000, expiresAt: now + 30_000, deviceConfirmed: true },
    }),
    now,
  );

  assert.equal(queue.size, 2);
  assert.equal(queue.front().targets[0].hostId, 'host-mac');
  assert.equal(queue.front().deviceConfirmed, false);
  assert.equal(queue.nextExpiryMs(), now + 30_000);

  // Confirming on the requesting device updates the front card in place.
  await queue.applyEvent(
    mac,
    makeConfirmEvent({
      requestId: 1,
      request: { code: '111222', startedAt: 1_700_000_000_000, expiresAt: now + 60_000, deviceConfirmed: true },
    }),
    now,
  );
  assert.equal(queue.front().deviceConfirmed, true);

  // Mismatched requestId on closed does not remove the live request.
  await queue.applyEvent(mac, makeClosedEvent(99, 'cancelled'), now);
  assert.equal(queue.size, 2);

  // Matching closed removes the front card and exposes the second host's card.
  await queue.applyEvent(mac, makeClosedEvent(1, 'added', 'iPad'), now);
  assert.equal(queue.size, 1);
  assert.equal(queue.front().targets[0].hostId, 'host-linux');

  // Expiry prunes elapsed cards.
  assert.equal(queue.pruneExpired(now + 29_999), false);
  assert.equal(queue.pruneExpired(now + 30_000), true);
  assert.equal(queue.size, 0);
  assert.equal(queue.front(), null);

  // Disconnect drops only the disconnected host's pending request.
  await queue.applyEvent(
    mac,
    makeConfirmEvent({ requestId: 3, request: { expiresAt: now + 90_000, deviceConfirmed: true } }),
    now,
  );
  await queue.applyEvent(
    linux,
    makeConfirmEvent({ requestId: 4, request: { expiresAt: now + 90_000, deviceConfirmed: true } }),
    now,
  );
  assert.equal(queue.removeHost('host-mac'), true);
  assert.equal(queue.size, 1);
  assert.equal(queue.front().targets[0].hostId, 'host-linux');
});

test('PairingRequestQueue batches multi-host PairGroup requests and computes the shared group code', async () => {
  const vec = pairVectors.group[1]; // 3-host vector
  const order = vec.hosts.map((h) => h.relayId);
  const now = 1_700_000_010_000;
  const queue = new PairingRequestQueue();

  const metas = vec.hosts.map((h, idx) => ({
    hostId: `h-${idx}`,
    hostName: `Computer ${idx + 1}`,
    platform: idx === 0 ? 'darwin' : 'linux',
    relayId: h.relayId,
  }));

  // Arrive out of order: host 2, then host 0, then host 1.
  await queue.applyEvent(
    metas[2],
    makeConfirmEvent({
      requestId: 30,
      request: {
        code: '900003',
        startedAt: 1_700_000_000_200,
        expiresAt: now + 90_000,
        deviceConfirmed: true,
        transcript: { hash: vec.hosts[2].hash, hostNonce: vec.hosts[2].hostNonce, deviceNonce: vec.hosts[2].deviceNonce },
        group: { id: 'batch-1', hosts: order },
      },
    }),
    now,
  );
  assert.equal(queue.size, 1);
  assert.equal(queue.front().ready, false);
  assert.equal(queue.front().code, null);
  assert.equal(queue.front().deviceConfirmed, false);

  await queue.applyEvent(
    metas[0],
    makeConfirmEvent({
      requestId: 10,
      request: {
        code: '900001',
        startedAt: 1_700_000_000_000,
        expiresAt: now + 80_000,
        deviceConfirmed: false,
        transcript: { hash: vec.hosts[0].hash, hostNonce: vec.hosts[0].hostNonce, deviceNonce: vec.hosts[0].deviceNonce },
        group: { id: 'batch-1', hosts: order },
      },
    }),
    now,
  );
  assert.equal(queue.front().ready, false);

  // Third host completes the group -> code matches pair-code-vectors.json, but host 0 not confirmed yet.
  await queue.applyEvent(
    metas[1],
    makeConfirmEvent({
      requestId: 20,
      request: {
        code: '900002',
        startedAt: 1_700_000_000_100,
        expiresAt: now + 70_000,
        deviceConfirmed: true,
        transcript: { hash: vec.hosts[1].hash, hostNonce: vec.hosts[1].hostNonce, deviceNonce: vec.hosts[1].deviceNonce },
        group: { id: 'batch-1', hosts: order },
      },
    }),
    now,
  );

  let card = queue.front();
  assert.equal(card.ready, true);
  assert.equal(card.code, vec.code);
  assert.equal(card.deviceConfirmed, false);
  assert.equal(card.expiresAt, now + 70_000);
  assert.deepEqual(card.targets.map((t) => t.relayId), order);

  // Confirming host 0 unlocks Allow.
  await queue.applyEvent(
    metas[0],
    makeConfirmEvent({
      requestId: 10,
      request: {
        code: '900001',
        startedAt: 1_700_000_000_000,
        expiresAt: now + 80_000,
        deviceConfirmed: true,
        transcript: { hash: vec.hosts[0].hash, hostNonce: vec.hosts[0].hostNonce, deviceNonce: vec.hosts[0].deviceNonce },
        group: { id: 'batch-1', hosts: order },
      },
    }),
    now,
  );

  card = queue.front();
  assert.equal(card.ready, true);
  assert.equal(card.deviceConfirmed, true);
  assert.equal(card.code, vec.code);

  // Answering the batch dispatches answerDiscovery to every host with its own requestId.
  const sent = [];
  const outcome = await queue.answer(
    card.key,
    true,
    '  My Harmony Phone  ',
    async (hostId, requestId, add, name) => {
      sent.push({ hostId, requestId, add, name });
      return hostId === 'h-1' ? 'gone' : 'counted';
    },
    now,
  );

  assert.equal(outcome.settled, true);
  assert.equal(outcome.counted, true);
  assert.equal(outcome.allGone, false);
  assert.deepEqual(sent, [
    { hostId: 'h-0', requestId: 10, add: true, name: 'My Harmony Phone' },
    { hostId: 'h-1', requestId: 20, add: true, name: 'My Harmony Phone' },
    { hostId: 'h-2', requestId: 30, add: true, name: 'My Harmony Phone' },
  ]);
  assert.equal(queue.size, 0);
});

test('PairingRequestQueue guards pendingDiscovery against newer live events and handles answer errors/gone', async () => {
  const queue = new PairingRequestQueue();
  const now = 1_700_000_010_000;
  const hostA = { hostId: 'a', hostName: 'Host A', platform: 'darwin', relayId: 'ra' };
  const hostB = { hostId: 'b', hostName: 'Host B', platform: 'linux', relayId: 'rb' };

  // Start pending fetch, receive live confirmed event before fetch returns -> stale fetch ignored.
  const fetchToken = queue.beginPendingFetch('a');
  await queue.applyEvent(
    hostA,
    makeConfirmEvent({ requestId: 5, request: { expiresAt: now + 60_000, deviceConfirmed: true } }),
    now,
  );
  const appliedStale = await queue.applyPendingSnapshot(
    hostA,
    makeConfirmEvent({ requestId: 5, request: { expiresAt: now + 60_000, deviceConfirmed: false } }),
    fetchToken,
    now,
  );
  assert.equal(appliedStale, false);
  assert.equal(queue.front().deviceConfirmed, true);

  // Answering when host already answered elsewhere returns settled + allGone and removes card.
  const goneOutcome = await queue.answer(queue.front().key, true, 'Phone', async () => 'gone', now);
  assert.deepEqual(goneOutcome, { settled: true, counted: false, allGone: true, failedHostIds: [] });
  assert.equal(queue.size, 0);

  // Unconfirmed card blocks Allow but allows Don't add.
  await queue.applyEvent(
    hostA,
    makeConfirmEvent({ requestId: 6, request: { expiresAt: now + 60_000, deviceConfirmed: false } }),
    now,
  );
  const blocked = await queue.answer(queue.front().key, true, 'Phone', async () => 'counted', now);
  assert.equal(blocked.settled, false);
  assert.equal(queue.size, 1);

  const declined = await queue.answer(queue.front().key, false, 'Phone', async () => 'counted', now);
  assert.equal(declined.settled, true);
  assert.equal(queue.size, 0);

  // Multi-host partial failure removes succeeded host and retains failed host for retry.
  const vec = pairVectors.group[0];
  const order = vec.hosts.map((h) => h.relayId);
  const m0 = { hostId: 'a', hostName: 'A', platform: 'darwin', relayId: order[0] };
  const m1 = { hostId: 'b', hostName: 'B', platform: 'linux', relayId: order[1] };
  await queue.applyEvent(
    m0,
    makeConfirmEvent({
      requestId: 101,
      request: {
        expiresAt: now + 60_000,
        deviceConfirmed: true,
        transcript: { hash: vec.hosts[0].hash, hostNonce: vec.hosts[0].hostNonce, deviceNonce: vec.hosts[0].deviceNonce },
        group: { id: 'g-partial', hosts: order },
      },
    }),
    now,
  );
  await queue.applyEvent(
    m1,
    makeConfirmEvent({
      requestId: 102,
      request: {
        expiresAt: now + 60_000,
        deviceConfirmed: true,
        transcript: { hash: vec.hosts[1].hash, hostNonce: vec.hosts[1].hostNonce, deviceNonce: vec.hosts[1].deviceNonce },
        group: { id: 'g-partial', hosts: order },
      },
    }),
    now,
  );

  const partial = await queue.answer(
    queue.front().key,
    true,
    'My Device',
    async (hostId) => {
      if (hostId === 'b') {
        throw new Error('offline');
      }
      return 'counted';
    },
    now,
  );
  assert.equal(partial.settled, false);
  assert.equal(partial.counted, true);
  assert.deepEqual(partial.failedHostIds, ['b']);
  assert.equal(queue.size, 1);
  assert.deepEqual(queue.front().targets.map((t) => t.hostId), ['b']);

  // Unfinished multi-host card never blocks a ready single-host card.
  await queue.applyEvent(
    hostB,
    makeConfirmEvent({ requestId: 200, request: { startedAt: 1_700_000_099_000, expiresAt: now + 60_000, deviceConfirmed: true } }),
    now,
  );
  assert.equal(queue.front().targets[0].requestId, 200);
});

test('PairingRequestQueue supports dismiss/reopen retention without declining until resolved or expired', async () => {
  const queue = new PairingRequestQueue();
  const now = 1_700_000_100_000;
  const hostA = { hostId: 'host-a', hostName: 'Mac Studio', platform: 'darwin', relayId: 'relay-a' };
  const hostB = { hostId: 'host-b', hostName: 'Dev Box', platform: 'linux', relayId: 'relay-b' };

  await queue.applyEvent(
    hostA,
    makeConfirmEvent({ requestId: 10, request: { startedAt: now - 5_000, expiresAt: now + 60_000, deviceConfirmed: true } }),
    now,
  );
  const firstKey = queue.front().key;
  assert.equal(queue.isFrontDismissed(), false);
  assert.equal(queue.frontVisible().key, firstKey);

  // Dismissing hides the modal sheet while retaining the request for banner reopen.
  assert.equal(queue.dismiss(), true);
  assert.equal(queue.size, 1);
  assert.equal(queue.front().key, firstKey);
  assert.equal(queue.isDismissed(firstKey), true);
  assert.equal(queue.isFrontDismissed(), true);
  assert.equal(queue.frontVisible(), null);

  // Reopening restores sheet visibility.
  assert.equal(queue.reopen(), true);
  assert.equal(queue.isFrontDismissed(), false);
  assert.equal(queue.frontVisible().key, firstKey);

  // Dismissing again, then arriving an earlier/new front request auto-shows the new request.
  assert.equal(queue.dismiss(firstKey), true);
  await queue.applyEvent(
    hostB,
    makeConfirmEvent({ requestId: 11, request: { startedAt: now - 10_000, expiresAt: now + 60_000, deviceConfirmed: true } }),
    now,
  );
  assert.equal(queue.front().targets[0].hostId, 'host-b');
  assert.equal(queue.isFrontDismissed(), false);
  assert.equal(queue.frontVisible().targets[0].hostId, 'host-b');

  // Closing host-b reveals dismissed host-a again (still dismissed until reopened), then expiry clears dismissed state.
  await queue.applyEvent(hostB, makeClosedEvent(11, 'cancelled'), now);
  assert.equal(queue.front().key, firstKey);
  assert.equal(queue.isFrontDismissed(), true);
  assert.equal(queue.pruneExpired(now + 60_000), true);
  assert.equal(queue.size, 0);
  assert.equal(queue.isDismissed(firstKey), false);
  assert.equal(queue.isFrontDismissed(), false);
});

test('PairingRequestQueue builds notification summary and countdown seconds accurately', async () => {
  const queue = new PairingRequestQueue();
  const now = 2_000_000;
  const hostA = { hostId: 'host-a', hostName: 'MacBook Pro', platform: 'darwin' };

  assert.equal(queue.summaryForNotification(now), null);
  assert.equal(queue.remainingSeconds(undefined, now), 0);

  await queue.applyEvent(
    hostA,
    makeConfirmEvent({
      requestId: 21,
      request: {
        code: '482913',
        startedAt: now,
        expiresAt: now + 95_400,
        device: { name: 'MatePad Pro', model: 'MatePad Pro 13.2', kind: 'tablet', platform: 'harmonyos', known: false },
      },
    }),
    now,
  );

  const summary = queue.summaryForNotification(now);
  assert.ok(summary !== null);
  assert.equal(summary.deviceName, 'MatePad Pro');
  assert.equal(summary.code, '482913');
  assert.equal(summary.ready, true);
  assert.equal(summary.hostCount, 1);
  assert.equal(summary.primaryHostName, 'MacBook Pro');
  assert.equal(summary.totalPendingCards, 1);
  assert.equal(queue.remainingSeconds(summary.cardKey, now), 96);
  assert.equal(queue.remainingSeconds(summary.cardKey, now + 100_000), 0);
});

// This phone five minutes ahead of the computer, five behind, and right (#309).
const DIFFERENCES = [300_000, -300_000, 0];
const NOW = 1_790_000_000_000;

function askedAt(hostNow, remainingMs) {
  return parseDiscoveryRequestEvent({
    requestId: 1,
    request: {
      state: 'confirm',
      device: { name: "Sam's iPad", model: 'iPad Pro', kind: 'ios', platform: 'iPadOS 26.1', known: false },
      code: '482915',
      startedAt: hostNow,
      expiresAt: hostNow + 300_000,
      deviceConfirmed: false,
      ...(remainingMs === undefined ? {} : { remainingMs }),
    },
  });
}

test('a device to confirm ends when the computer ends it, whichever clock is ahead', () => {
  for (const ahead of DIFFERENCES) {
    const endsAt = (left) => discoveryEndsAt(askedAt(NOW - ahead, left).request, NOW);
    // Just asked, then heard again with a minute left.
    assert.equal(endsAt(300_000), NOW + 300_000);
    assert.equal(endsAt(60_000), NOW + 60_000);
    assert.equal(endsAt(0), NOW);
    // Never longer than a request lasts.
    assert.equal(endsAt(900_000), NOW + 300_000);
    // An older computer does not say, and its own time counts.
    for (const unsaid of [undefined, null, '300000', -1]) {
      assert.equal(endsAt(unsaid), NOW - ahead + 300_000);
    }
  }
});

test('a request stays in the queue as long as the computer says', async () => {
  const host = { hostId: 'h1', hostName: 'Studio', platform: 'darwin' };
  for (const ahead of DIFFERENCES) {
    const queue = new PairingRequestQueue();
    await queue.applyEvent(host, askedAt(NOW - ahead, 300_000), NOW);
    assert.equal(queue.nextExpiryMs(), NOW + 300_000);
    assert.equal(queue.remainingSeconds(undefined, NOW), 300);

    // Heard again with a minute left.
    const later = NOW + 240_000;
    await queue.applyEvent(host, askedAt(NOW - ahead, 60_000), later);
    queue.pruneExpired(later + 59_000);
    assert.equal(queue.size, 1);
    queue.pruneExpired(later + 60_000);
    assert.equal(queue.size, 0);
  }
});
