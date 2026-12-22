import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPARE_AGAIN_MS, CompareTimer, jitterPenalty, PathPings, PathTimes, shouldMove, SLOW_COMPARE_GAP_MS,
} from '../main/ets/index.ts';

const current = { key: 'relay far', relay: true };
const other = { key: 'relay near', relay: true };

// The current path 200 ms away, and the others with the samples given.
function timed(samples = {}) {
  const times = new PathTimes();
  for (const [key, kept] of Object.entries({ [current.key]: [200, 200, 200], ...samples })) {
    for (const ms of kept) times.sample(key, ms);
  }
  return times;
}

test('a handshake that alone kept a path from being taken counts only when the next is no faster', () => {
  for (const [path, before] of [[other, []], [{ key: 'direct lan', relay: false }, []], [other, [40, 42, 41]]]) {
    const times = timed({ [path.key]: before });
    times.sample(path.key, 450);
    assert.equal(shouldMove(current, path, times, false), false);
    assert.equal(times.doubt(path, current), true);
    assert.equal(times.inDoubt(path.key), true);
    times.sample(path.key, 40);
    assert.equal(times.inDoubt(path.key), false);
    assert.equal(shouldMove(current, path, times, false), true);
  }
});

test('a path that is slow twice is taken for slow and doubted no more', () => {
  const times = timed({ [other.key]: [450] });
  assert.equal(times.doubt(other, current), true);
  times.sample(other.key, 460);
  assert.equal(times.rtt(other.key), 450);
  assert.equal(shouldMove(current, other, times, false), false);
  times.sample(other.key, 470);
  assert.equal(times.doubt(other, current), false);
  assert.equal(times.rtt(other.key), 460);
});

test('no path is doubted that could not win anyway', () => {
  const near = timed({ [other.key]: [450] });
  for (let i = 0; i < 5; i++) near.sample(current.key, 60);
  assert.equal(near.doubt(other, current), false);
  assert.equal(near.rtt(other.key), 450);
  // Its penalty for a failure is larger than what it could win.
  const failed = timed({ [other.key]: [450] });
  failed.failed(other.key);
  assert.equal(failed.doubt(other, current), false);
  assert.equal(timed().doubt(other, current), false);
});

const here = 'relay here';

// The pings on a path that took `samples` before: how many went as a check, and since when any two
// in a row were slow. `beat` is a heartbeat's ping that goes now and is answered after `ms`.
function pinging(t, samples = [40, 40, 40]) {
  const times = new PathTimes();
  for (const ms of samples) times.sample(here, ms);
  const slow = [];
  const f = { times, slow, checks: 0 };
  f.pings = new PathPings(times, here, () => { f.checks++; }, since => slow.push(since));
  f.beat = ms => {
    const sentAt = Date.now();
    t.mock.timers.tick(ms);
    f.pings.pong(Date.now(), sentAt);
  };
  f.answeredIn = ms => {
    t.mock.timers.tick(ms);
    f.pings.pong(Date.now(), 0);
  };
  return f;
}

function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });
}

test('a slow ping is checked by another at once, and the faster of the two counts', t => {
  clock(t);
  const f = pinging(t);
  f.beat(500);
  assert.equal(f.checks, 1);
  assert.equal(f.times.jitterPenalty(here), 0);
  f.answeredIn(41);
  assert.equal(f.times.jitterPenalty(here), 0);
  assert.equal(f.times.rtt(here), 40);

  // An answer that came behind something else tells nothing of the path.
  t.mock.timers.tick(1000);
  f.pings.pong(Date.now(), 0);
  assert.equal(f.checks, 1);
  assert.deepEqual(f.slow, []);
});

test('two slow pings in a row find the path slow, by the faster', t => {
  clock(t);
  const f = pinging(t);
  const since = Date.now();
  f.beat(500);
  assert.equal(f.checks, 1);
  // A heartbeat's goes meanwhile, whose answer comes after the one awaited.
  t.mock.timers.tick(300);
  const sentAt = Date.now();
  t.mock.timers.tick(100);
  f.pings.pong(Date.now(), sentAt);
  assert.deepEqual(f.slow, [since]);
  assert.equal(f.times.jitterPenalty(here), jitterPenalty([40, 40, 40, 400]));

  // The next slow one is checked by another of its own.
  f.beat(500);
  assert.equal(f.checks, 2);
  assert.equal(f.slow.length, 1);
});

test('the second ping is waited for no longer than the first took', t => {
  clock(t);
  const f = pinging(t);
  f.beat(500);
  t.mock.timers.tick(499);
  assert.deepEqual(f.slow, []);
  // The time the app is suspended meanwhile is not the ping's.
  t.mock.timers.setTime(Date.now() + 3600000);
  t.mock.timers.tick(1);
  assert.equal(f.slow.length, 1);
  assert.equal(f.times.jitterPenalty(here), jitterPenalty([40, 40, 40, 500]));
  f.answeredIn(500);
  assert.equal(f.checks, 1);
  assert.equal(f.slow.length, 1);
});

test('the handshake a session begins with is checked, slow or not', t => {
  clock(t);
  const fresh = pinging(t, [500]);
  fresh.pings.begin();
  assert.equal(fresh.checks, 1);
  fresh.answeredIn(40);
  assert.equal(fresh.times.rtt(here), 40);
  assert.deepEqual(fresh.slow, []);

  // Both are slow on a path known to be faster.
  const known = pinging(t, [40, 40, 40, 500]);
  const since = Date.now();
  known.pings.begin();
  known.answeredIn(400);
  assert.equal(known.times.jitterPenalty(here), jitterPenalty([40, 40, 40, 400]));
  assert.deepEqual(known.slow, [since]);

  // One no slower than ever is not doubted for a ping that is.
  const quick = pinging(t, [40]);
  quick.pings.begin();
  t.mock.timers.tick(40);
  assert.equal(quick.times.rtt(here), 40);
  assert.equal(quick.checks, 1);
});

test('a comparison waits for a check, though not once the session left the path', async t => {
  clock(t);
  const f = pinging(t, [500]);
  let compared = 0;
  const compare = () => f.pings.checked().then(() => { compared++; });
  await compare();
  assert.equal(compared, 1);

  f.pings.begin();
  const waiting = compare();
  await Promise.resolve();
  assert.equal(compared, 1);
  f.answeredIn(40);
  await waiting;
  assert.equal(compared, 2);

  const samples = f.times.rtt(here);
  f.beat(500);
  const left = compare();
  f.pings.stop();
  await left;
  assert.equal(compared, 3);
  t.mock.timers.tick(1000);
  assert.deepEqual(f.slow, []);
  assert.equal(f.times.rtt(here), samples);
});

// Its comparisons open their handshakes as soon as they run; `seconds` counts those of the doubted only.
function timer() {
  const f = { runs: 0, seconds: 0 };
  f.compares = new CompareTimer(again => {
    f.runs++;
    if (again) f.seconds++;
    f.compares.started();
  });
  return f;
}

test('slow pings ask for one comparison per gap, and for one more when it began after the first of them', t => {
  clock(t);
  const f = timer();
  f.compares.slow(Date.now());
  t.mock.timers.tick(0);
  assert.equal(f.runs, 1);
  for (let ping = 0; ping < 11; ping++) {
    t.mock.timers.tick(10000);
    f.compares.slow(Date.now());
  }
  assert.equal(f.runs, 1);
  t.mock.timers.tick(SLOW_COMPARE_GAP_MS - 110000);
  assert.equal(f.runs, 2);
  t.mock.timers.tick(SLOW_COMPARE_GAP_MS);
  assert.equal(f.runs, 2);

  const since = Date.now();
  f.compares.started();
  t.mock.timers.tick(1000);
  f.compares.slow(since);
  t.mock.timers.tick(0);
  assert.equal(f.runs, 3);

  // Whatever else asks is not held back, and the gap goes on from there.
  t.mock.timers.tick(10000);
  f.compares.slow(Date.now());
  f.compares.soon(0);
  t.mock.timers.tick(0);
  assert.equal(f.runs, 4);
  t.mock.timers.tick(SLOW_COMPARE_GAP_MS);
  assert.equal(f.runs, 4);
});

test('what a comparison left in doubt is tried once more, unless another comparison comes first', t => {
  clock(t);
  const f = timer();
  f.compares.again();
  t.mock.timers.tick(COMPARE_AGAIN_MS - 1);
  assert.equal(f.runs, 0);
  t.mock.timers.tick(1);
  assert.deepEqual([f.runs, f.seconds], [1, 1]);

  f.compares.again();
  f.compares.soon(1000);
  t.mock.timers.tick(COMPARE_AGAIN_MS);
  assert.deepEqual([f.runs, f.seconds], [2, 1]);

  f.compares.again();
  f.compares.soon(1000);
  f.compares.stop();
  t.mock.timers.tick(COMPARE_AGAIN_MS);
  assert.equal(f.runs, 2);
});
