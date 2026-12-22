import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RelayMeasureScheduler,
  relayMeasureTargetKey,
} from '../main/ets/index.ts';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const turn = () => new Promise(resolve => setImmediate(resolve));

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  const fired = [];
  const cancelled = [];
  return {
    active,
    fired,
    cancelled,
    scheduleTimer(callback, delayMs) {
      const id = nextId++;
      active.set(id, { callback, delayMs });
      return () => {
        if (active.delete(id)) {
          cancelled.push(id);
        }
      };
    },
    fireAll() {
      const entries = Array.from(active.entries());
      active.clear();
      for (const [id, entry] of entries) {
        fired.push(id);
        entry.callback();
      }
    },
  };
}

function createHarness(overrides = {}) {
  const timers = createFakeTimers();
  const recorded = new Map();
  const probeCalls = [];
  const stateChanges = [];
  const h = {
    now: 1000,
    timers,
    recorded,
    probeCalls,
    stateChanges,
    canMeasure: () => true,
    probe: async (target, signal) => {
      probeCalls.push({ target, signal });
      return 15;
    },
    record: (target, rtt, at) => {
      recorded.set(relayMeasureTargetKey(target), { rtt, at });
    },
    ...overrides,
  };
  h.scheduler = new RelayMeasureScheduler({
    now: () => (h.getNow ? h.getNow() : h.now),
    canMeasure: target => h.canMeasure(target),
    lastMeasured: target => recorded.get(relayMeasureTargetKey(target)),
    probe: (target, signal) => h.probe(target, signal),
    record: (target, rtt, at) => h.record(target, rtt, at),
    onMeasuringChange: () => {
      stateChanges.push(h.scheduler.isMeasuring);
    },
    probeTimeoutMs: overrides.probeTimeoutMs ?? 5000,
    scheduleTimer: timers.scheduleTimer,
    concurrency: overrides.concurrency,
    retryMeasureMs: overrides.retryMeasureMs,
    measureEveryMs: overrides.measureEveryMs,
  });
  return h;
}

const hk = { origin: 'https://hk.relay.test', pin: null, own: false };
const sg = { origin: 'https://sg.relay.test', pin: 'pin-sg', own: false };
const own = { origin: 'https://own.relay.test', pin: 'pin-own', own: true };

test('releases in-flight keys in finally when probe throws synchronously, rejects, or record/now throws', async () => {
  const h = createHarness();
  let mode = 'sync-throw';
  let attempts = 0;
  h.probe = (target, _signal) => {
    attempts++;
    if (mode === 'sync-throw') {
      throw new Error('sync probe error');
    }
    if (mode === 'async-reject') {
      return Promise.reject(new Error('async probe error'));
    }
    return Promise.resolve(27);
  };

  await h.scheduler.schedule([hk], true);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.recorded.has(relayMeasureTargetKey(hk)), false);

  mode = 'async-reject';
  await h.scheduler.schedule([hk], true);
  assert.equal(attempts, 2);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);

  // Throw during record() after probe succeeds.
  mode = 'ok';
  let throwRecord = true;
  const baseRecord = h.record;
  h.record = (target, rtt, at) => {
    if (throwRecord) {
      throwRecord = false;
      throw new Error('simulated recording failure');
    }
    baseRecord(target, rtt, at);
  };

  await h.scheduler.schedule([hk], true);
  assert.equal(attempts, 3);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);

  // Next measurement must not skip hk and succeeds normally.
  await h.scheduler.schedule([hk], true);
  assert.equal(attempts, 4);
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 27);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.timers.active.size, 0);
});

test('rolls back partially queued keys if canMeasure throws during schedule()', async () => {
  let calls = 0;
  const h = createHarness({
    canMeasure: () => {
      calls++;
      if (calls === 2) {
        throw new Error('canMeasure boom');
      }
      return true;
    },
  });

  await assert.rejects(() => h.scheduler.schedule([hk, sg], true), /canMeasure boom/);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);

  h.canMeasure = () => true;
  await h.scheduler.schedule([hk, sg], true);
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 15);
  assert.equal(h.recorded.get(relayMeasureTargetKey(sg))?.rtt, 15);
});

test('probe timeout aborts signal, releases in-flight state, and ignores late probe resolution', async () => {
  const hung = deferred();
  let hungSignal = null;
  let calls = 0;
  const h = createHarness({ probeTimeoutMs: 500 });
  h.probe = async (_target, signal) => {
    calls++;
    if (calls === 1) {
      hungSignal = signal;
      await hung.promise;
      return 999;
    }
    return 18;
  };

  const first = h.scheduler.schedule([hk], true);
  await turn();
  assert.equal(h.scheduler.isMeasuring, true);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), true);
  assert.equal(h.timers.active.size, 1);

  // Fire fake timeout timer.
  h.timers.fireAll();
  await first;

  assert.equal(hungSignal?.aborted, true);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.recorded.has(relayMeasureTargetKey(hk)), false);

  // Subsequent measurement runs immediately and records 18ms.
  await h.scheduler.schedule([hk], true);
  assert.equal(calls, 2);
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 18);

  // Late resolution of timed-out probe must not overwrite 18ms.
  hung.resolve();
  await turn();
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 18);
  assert.equal(h.timers.active.size, 0);
});

test('cancel() releases state immediately and stale round finally cannot clobber a newer round', async () => {
  const gate1 = deferred();
  const gate2 = deferred();
  let sig1 = null;
  let sig2 = null;
  let calls = 0;
  const h = createHarness();
  h.probe = async (_target, signal) => {
    calls++;
    if (calls === 1) {
      sig1 = signal;
      await gate1.promise;
      return 999;
    }
    sig2 = signal;
    await gate2.promise;
    return 22;
  };

  const round1 = h.scheduler.schedule([hk], true);
  await turn();
  assert.equal(h.scheduler.isMeasuring, true);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), true);

  assert.equal(h.scheduler.cancel(), true);
  await round1;
  assert.equal(sig1?.aborted, true);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);

  // Start round 2 for the same target BEFORE round 1's underlying promise settles.
  const round2 = h.scheduler.schedule([hk], true);
  await turn();
  assert.equal(calls, 2);
  assert.equal(sig2?.aborted, false);
  assert.equal(h.scheduler.isMeasuring, true);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), true);

  // Late rejection/resolution from round 1 must not touch round 2's in-flight key or measuring flag.
  gate1.reject(new Error('late failure from cancelled round'));
  await turn();
  await turn();
  assert.equal(h.scheduler.isMeasuring, true);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), true);
  assert.equal(h.recorded.has(relayMeasureTargetKey(hk)), false);

  // Calling schedule() again while round 2 is active must still deduplicate hk (token intact).
  const join = h.scheduler.schedule([hk], true);
  await turn();
  assert.equal(calls, 2);

  gate2.resolve();
  await Promise.all([round2, join]);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 22);
  assert.equal(h.timers.active.size, 0);
});

test('cancelWhere() cancels only matching targets and lets synchronous re-schedule run safely', async () => {
  const officialGate = deferred();
  const ownGate = deferred();
  let officialSig = null;
  let ownSig = null;
  let officialCalls = 0;
  let ownCalls = 0;
  const h = createHarness();
  h.probe = async (target, signal) => {
    if (!target.own) {
      officialCalls++;
      if (officialCalls === 1) {
        officialSig = signal;
        await officialGate.promise;
        return 777;
      }
      return 34;
    }
    ownCalls++;
    ownSig = signal;
    await ownGate.promise;
    return 12;
  };

  const run = h.scheduler.schedule([hk, own], true);
  await turn();
  assert.equal(officialCalls, 1);
  assert.equal(ownCalls, 1);

  assert.equal(h.scheduler.cancelWhere(t => !t.own), true);
  assert.equal(officialSig?.aborted, true);
  assert.equal(ownSig?.aborted, false);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), false);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(own)), true);

  // Re-schedule hk synchronously while own is still running and old officialGate is still pending.
  const reRun = h.scheduler.schedule([hk], true);
  assert.equal(h.scheduler.isInFlight(relayMeasureTargetKey(hk)), true);

  ownGate.resolve();
  await Promise.all([run, reRun]);
  officialGate.resolve();
  await turn();

  assert.equal(officialCalls, 2);
  assert.equal(h.recorded.get(relayMeasureTargetKey(own))?.rtt, 12);
  assert.equal(h.recorded.get(relayMeasureTargetKey(hk))?.rtt, 34);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.timers.active.size, 0);
});

test('caps probe concurrency across overlapping schedule calls', async () => {
  const targets = Array.from({ length: 8 }, (_, i) => ({
    origin: `https://n-${i}.relay.test`,
    pin: 'pin',
    own: false,
  }));
  let active = 0;
  let peak = 0;
  const h = createHarness({ concurrency: 4 });
  h.probe = async () => {
    active++;
    peak = Math.max(peak, active);
    await turn();
    active--;
    return 9;
  };

  await Promise.all([
    h.scheduler.schedule(targets, true),
    h.scheduler.schedule([own], true),
  ]);

  assert.equal(peak, 4);
  assert.equal(h.recorded.size, 9);
  assert.equal(h.scheduler.isMeasuring, false);
  assert.deepEqual(h.scheduler.inFlightKeys(), []);
  assert.equal(h.timers.active.size, 0);
});
