import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPARE_AGAIN_MS, CompareTimer, HOLD_MS, jitterPenalty, PathPings, PathTimes, shouldMove, SLOW_COMPARE_GAP_MS,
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

test('a relay is worth moving to by what it was measured to take', () => {
  const times = timed({ [current.key]: [120] });
  const score = times.score(current);
  // Scores of 42, 21 and 14: only the last is better by 25.
  assert.equal(times.isWorthMoving(other, 60, score), false);
  assert.equal(times.isWorthMoving(other, 40, score), true);
  assert.equal(times.isWorthMoving({ ...other, penaltyMs: 5 }, 40, score), false);
  // What the session knows of the relay itself counts as well.
  times.failed(other.key);
  assert.equal(times.isWorthMoving(other, 40, score), false);
});

const here = 'relay here';

// The pings on a path that took `samples` before: how many went as a check, and since when any two
// in a row were slow or the path had risen. `beat` is a heartbeat's ping that goes now and is
// answered after `ms`, and gives when it went.
function pinging(t, samples = [40, 40, 40]) {
  const times = new PathTimes();
  for (const ms of samples) times.sample(here, ms);
  const slow = [];
  const f = { times, slow, checks: 0 };
  f.pings = new PathPings(times, here, () => { f.checks++; }, since => slow.push(since));
  f.answeredIn = ms => {
    t.mock.timers.tick(ms);
    f.pings.pong(Date.now());
  };
  f.beat = ms => {
    const since = Date.now();
    f.pings.sent();
    f.answeredIn(ms);
    return since;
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

  // An answer that none waits for tells nothing of the path.
  f.answeredIn(1000);
  assert.equal(f.checks, 1);
  assert.deepEqual(f.slow, []);
  // Nor is anything left of it when the next one goes, which is slow for as long as it takes.
  f.beat(90);
  assert.equal(f.checks, 2);
});

test('two slow pings in a row find the path slow, by the faster', t => {
  clock(t);
  const f = pinging(t);
  const since = Date.now();
  f.beat(500);
  assert.equal(f.checks, 1);
  // A heartbeat's goes meanwhile, whose answer comes after the one awaited.
  t.mock.timers.tick(300);
  f.beat(100);
  assert.deepEqual(f.slow, [since]);
  assert.equal(f.times.jitterPenalty(here), jitterPenalty([40, 40, 40, 400]));
  f.answeredIn(500);
  assert.equal(f.checks, 1);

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

test('a path is slow once it has risen from what it took when the session settled there', t => {
  clock(t);
  const f = pinging(t, [150]);
  f.pings.begin();
  f.answeredIn(150);
  // Less than half as long again is no rise, and neither one ping nor two show one.
  for (const ms of [220, 220, 220, 220, 220, 290, 290]) f.beat(ms);
  assert.deepEqual(f.slow, []);
  const since = f.beat(290);
  assert.deepEqual(f.slow, [since]);

  // It has until a comparison leaves the session there, and may rise again from then on.
  f.beat(290);
  assert.equal(f.slow.length, 2);
  f.times.settled(here);
  for (const ms of [290, 290, 290, 430, 430, 430]) f.beat(ms);
  assert.equal(f.slow.length, 2);
  for (const ms of [440, 440, 440]) f.beat(ms);
  assert.equal(f.slow.length, 3);
});

test('a path rises from where a comparison left it, however low its median gets by chance', t => {
  const { times } = pinging(t, []);
  const samples = (ms, count) => { for (let i = 0; i < count; i++) times.sample(here, ms); };
  samples(100, 5);
  times.began(here);
  samples(160, 3);
  assert.equal(times.hasRisen(here), true);
  times.settled(here);
  assert.equal(times.hasRisen(here), false);

  // Three quick ones are chance, so 160 ms is no rise after them either.
  samples(100, 3);
  times.settled(here);
  samples(160, 3);
  assert.equal(times.hasRisen(here), false);

  // Five are not: the path is as fast as it was.
  samples(100, 5);
  times.settled(here);
  samples(160, 3);
  assert.equal(times.hasRisen(here), true);

  // Nor is what it took on another session's time anything to go by.
  times.began(here);
  samples(100, 3);
  times.began(here);
  samples(160, 3);
  assert.equal(times.hasRisen(here), true);
});

test('the jitter of a near path is no rise', t => {
  clock(t);
  const f = pinging(t, [20]);
  f.pings.begin();
  f.answeredIn(20);
  for (const ms of [38, 38, 38, 55, 55, 55, 55]) f.beat(ms);
  assert.equal(f.times.rtt(here), 55);
  assert.deepEqual(f.slow, []);
});

test('an answer that waited behind something long tells nothing', t => {
  clock(t);
  const f = pinging(t);
  // It came while the ping was out, or shortly before.
  f.pings.sent();
  f.pings.hold();
  f.answeredIn(500);
  f.pings.hold();
  t.mock.timers.tick(HOLD_MS - 1);
  f.beat(500);
  assert.equal(f.checks, 0);

  // Or while a slow one was checked, whose own answer may have waited just as well.
  t.mock.timers.tick(HOLD_MS);
  f.beat(500);
  assert.equal(f.checks, 1);
  f.pings.hold();
  f.answeredIn(400);
  assert.equal(f.times.rtt(here), 40);
  assert.equal(f.times.jitterPenalty(here), 0);
  assert.deepEqual(f.slow, []);

  // Once that is over, two slow ones are the path's again.
  t.mock.timers.tick(HOLD_MS);
  f.beat(500);
  f.answeredIn(400);
  assert.equal(f.slow.length, 1);
});

test('the handshake of a new path counts when the check of it is held up', t => {
  clock(t);
  const fresh = pinging(t, [90]);
  fresh.pings.begin();
  fresh.pings.hold();
  t.mock.timers.tick(90);
  assert.equal(fresh.times.rtt(here), 90);

  // One that was held up itself is found out all the same.
  const stalled = pinging(t, [900]);
  stalled.pings.begin();
  stalled.pings.hold();
  stalled.answeredIn(110);
  assert.equal(stalled.times.rtt(here), 110);

  // A path known to be faster is not taken for slow.
  const known = pinging(t, [40, 40, 40, 900]);
  known.pings.begin();
  known.pings.hold();
  known.answeredIn(400);
  assert.equal(known.times.jitterPenalty(here), 0);
  assert.deepEqual([fresh.slow, stalled.slow, known.slow], [[], [], []]);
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

test('slow pings wait only for the last comparison that they asked for', t => {
  clock(t);
  const f = timer();
  // The one soon after connecting, and one off a draining relay, which goes without the timer.
  f.compares.soon(0);
  t.mock.timers.tick(1000);
  f.compares.started();
  t.mock.timers.tick(1000);
  assert.equal(f.runs, 1);

  f.compares.slow(Date.now());
  t.mock.timers.tick(0);
  assert.equal(f.runs, 2);
  // That one does, whatever else is compared meanwhile.
  t.mock.timers.tick(60000);
  f.compares.soon(0);
  t.mock.timers.tick(1000);
  assert.equal(f.runs, 3);
  f.compares.slow(Date.now());
  t.mock.timers.tick(SLOW_COMPARE_GAP_MS - 61001);
  assert.equal(f.runs, 3);
  t.mock.timers.tick(1);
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

test('late replies under load yield a rate while explicit zero overrides the legacy estimate', t => {
  clock(t);
  let received = 0;
  let backlogs = 0;
  const times = timed();
  const pings = new PathPings(times, current.key, () => {}, () => {}, {
    relay: true, received: () => received, backlog: () => backlogs++,
  });
  for (const behind of [0, 0, 0, 0, undefined, 20000]) {
    pings.sent();
    received += 80000;
    t.mock.timers.tick(500);
    pings.pong(Date.now(), behind);
    if (behind === 0) assert.equal(backlogs, 0);
    t.mock.timers.tick(7500);
  }
  assert.equal(backlogs, 2);
  assert.equal(times.pace(current.key), 10000);
  assert.equal(times.rtt(current.key), 200);
  pings.sent();
  t.mock.timers.tick(100);
  pings.pong(Date.now(), 20000);
  assert.equal(times.takeLast(current.key), 100);
});

test('a backlog and a rising wait can each compare before another slow ping', t => {
  clock(t);
  const seen = [];
  const timer = new CompareTimer(() => { timer.started(); seen.push(Date.now()); });
  timer.slow(Date.now());
  t.mock.timers.tick(1);
  timer.backlog();
  t.mock.timers.tick(1);
  timer.worse(Date.now());
  t.mock.timers.tick(1);
  assert.equal(seen.length, 3);
  t.mock.timers.tick(1);
  timer.worse(Date.now());
  t.mock.timers.tick(29000);
  assert.equal(seen.length, 3);
  t.mock.timers.tick(1000);
  assert.equal(seen.length, 4);
  timer.stop();
});

async function trialChannel() {
  const trial = await import('../main/ets/protocol/PathTrial.ts');
  const { CancelController } = await import('../main/ets/transport/Transport.ts');
  const closed = new CancelController();
  const cut = new CancelController();
  const asked = [];
  const channel = {
    receivedBytes: 0, roundTrip: 100, trialClosed: closed.signal,
    padded: new trial.PaddedPings(async pad => { asked.push(pad); }),
  };
  return { trial, closed, cut, asked, channel };
}

test('padded replies belong to the oldest trial even after timeout', async t => {
  clock(t);
  const { trial, closed, cut, asked, channel } = await trialChannel();
  const first = trial.tryPath(channel, 100, cut.signal);
  await new Promise(setImmediate);
  assert.deepEqual(asked, [1, 16384, 16384, 16384, 16384]);
  channel.receivedBytes = 4900;
  t.mock.timers.tick(5000);
  assert.deepEqual(await first, { seen: 1000, likely: 4900000 / 4700 });
  const second = trial.tryPath(channel, 100, cut.signal);
  await new Promise(setImmediate);
  for (const pad of [1, null, {}, undefined]) assert.equal(channel.padded.receive(pad), false);
  for (let i = 0; i < 5; i++) channel.padded.receive('late');
  closed.abort();
  assert.equal(await second, null);
});

test('a cut stops short pings immediately and forgets unfinished samples', async t => {
  clock(t);
  const { trial, cut, asked, channel } = await trialChannel();
  const times = timed({ [other.key]: [40] });
  const measuring = trial.timePaths(times, current, [{ ...other, channel }], null, cut.signal);
  t.mock.timers.tick(100);
  await new Promise(setImmediate);
  assert.deepEqual(asked, [1, 1]);
  cut.abort();
  assert.equal(await Promise.race([measuring, new Promise(resolve => setImmediate(() => resolve('pending')))]), undefined);
  channel.padded.receive('x');
  t.mock.timers.tick(6000);
  assert.equal(asked.length, 2);
  assert.equal(times.unsure(other.key), true);
});

test('one stall counts once even when it holds up the next answer', async t => {
  clock(t);
  const { trial, cut, asked, channel } = await trialChannel();
  const times = timed({ [other.key]: [40] });
  const measuring = trial.timePaths(times, current, [{ ...other, channel }], null, cut.signal);
  for (let i = 0; i < 8; i++) {
    t.mock.timers.tick(100);
    await new Promise(setImmediate);
  }
  assert.equal(asked.length, 3);
  channel.padded.receive('x');
  channel.padded.receive('x');
  channel.padded.receive('x');
  t.mock.timers.tick(5200);
  assert.equal(await Promise.race([measuring, new Promise(resolve => setImmediate(() => resolve('pending')))]), undefined);
  assert.equal(times.extraWait(other.key), 350);
});

test('a trial cancelled during its first send never writes the remaining pads', async t => {
  clock(t);
  const { trial, cut, asked, channel } = await trialChannel();
  let release;
  channel.padded = new trial.PaddedPings(pad => {
    asked.push(pad);
    return new Promise(resolve => { release = resolve; });
  });
  const measuring = trial.tryPath(channel, 100, cut.signal);
  await new Promise(setImmediate);
  cut.abort();
  assert.equal(await measuring, null);
  release();
  await new Promise(setImmediate);
  assert.deepEqual(asked, [1]);
});

test('backlog trials only pad the best two eligible paths and respect recent measurements', async t => {
  clock(t);
  const times = new PathTimes();
  const channels = [];
  const paths = [];
  for (let i = 0; i < 4; i++) {
    const f = await trialChannel();
    channels.push(f);
    times.sample(String(i), 400 - 100 * i);
    paths.push({ key: String(i), relay: true, channel: f.channel });
  }
  times.carries('3', 1000, 900);
  const first = channels[0];
  const active = first.trial.tryPaths(times, paths, first.cut.signal);
  await new Promise(setImmediate);
  assert.deepEqual(channels.map(f => f.asked.length), [0, 5, 5, 0]);
  first.cut.abort();
  await active;
  assert.equal(times.pace('1'), null);
});

test('carrier candidates skip the current path and standby, rank by rate and keep ties in host order', async () => {
  const { carriers } = await import('../main/ets/protocol/PathTrial.ts');
  const times = new PathTimes(() => 0);
  const origins = ['here', 'near', 'slow', 'new', 'enough', 'fast', 'fast'];
  for (const [key, rate] of [['here', 20], ['near', 90], ['slow', 29], ['enough', 30], ['fast', 60]]) {
    times.carries('relay ' + key, rate);
  }
  assert.deepEqual(carriers(times, origins, 'relay here', 'relay near'), ['fast', 'enough']);
  assert.deepEqual(carriers(times, origins.slice(0, 4), 'relay here', 'relay near'), ['new']);
  assert.deepEqual(carriers(times, ['b', 'b', 'a', 'c'], 'relay here'), ['b', 'a']);
});

test('a candidate that drains as its final reply arrives cannot publish a rate', async t => {
  clock(t);
  const { trial, closed, cut, channel } = await trialChannel();
  const times = new PathTimes();
  const active = trial.tryPaths(times, [{ ...other, channel }], cut.signal);
  await new Promise(setImmediate);
  channel.receivedBytes = 10000;
  for (let i = 0; i < 5; i++) channel.padded.receive('reply');
  closed.abort();
  await active;
  assert.equal(times.pace(other.key), null);
});
