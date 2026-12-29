// When a session leaves the relay it is on for another one, while its host keeps sending and while
// somebody looks at the computer. The numbers are those of the hosts' `paths.test.ts`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, randomBytes,
} from 'node:crypto';
import {
  currentCryptoPrimitives, encodeBase64Url, EncryptedChannel, HostLink, NoiseHandshake, RELAY_URL, setCryptoPrimitives,
} from '../main/ets/index.ts';

const HK = 'https://hk.yuyu-code-relay.anzhiyu.com';
const OWN = 'https://own.example.com';
const DIRECT = 'direct';
const NEVER = Infinity;
/** What a frame of a long message, which more of it follows, takes to come. */
const PART_MS = 1500;
const LONG_FRAME = 32768;

const bytes = data => new Uint8Array(data);
const secret = raw => createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]), format: 'der', type: 'pkcs8',
});
const open = raw => createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki',
});

// Done at once, so whatever a timer sets off is over before the test's clock goes on.
setCryptoPrimitives({
  name: 'node',
  randomBytes: length => bytes(randomBytes(length)),
  sha256: async data => bytes(createHash('sha256').update(data).digest()),
  hmacSha256: async (key, data) => bytes(createHmac('sha256', key).update(data).digest()),
  aesGcm: async key => ({
    async seal(nonce, plaintext, aad) {
      const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(aad);
      return bytes(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
    },
    async open(nonce, sealed, aad) {
      const cipher = createDecipheriv('aes-256-gcm', key, nonce).setAAD(aad).setAuthTag(sealed.subarray(-16));
      return bytes(Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]));
    },
  }),
  importX25519KeyPair: async privateKey => ({
    privateKey, publicKey: bytes(createPublicKey(secret(privateKey)).export({ format: 'der', type: 'spki' }).subarray(-32)),
  }),
  generateX25519KeyPair() { return this.importX25519KeyPair(this.randomBytes(32)); },
  x25519: async (mine, theirs) => bytes(diffieHellman({ privateKey: secret(mine), publicKey: open(theirs) })),
});

/** Has time pass only as the test lets it: what is due goes in its order. */
function testClock(t) {
  let now = 1000000;
  let due = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (run, ms = 0) => {
    const timer = { at: now + Math.max(0, ms), run };
    due.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => { due = due.filter(item => item !== timer); });
  const settled = () => new Promise(setImmediate);
  const clock = {
    /** Lets what is due next go, unless that is after `end`. */
    async step(end) {
      await settled();
      const next = due.reduce((first, timer) => first === null || timer.at < first.at ? timer : first, null);
      if (next === null || next.at > end) return false;
      due.splice(due.indexOf(next), 1);
      now = next.at;
      next.run();
      return true;
    },
    async pass(ms) {
      const end = now + ms;
      while (await clock.step(end));
      now = end;
    },
    /** Until `done`, which takes less than a minute. */
    async until(done) {
      const end = now + 60000;
      for (await settled(); !done(); await settled()) assert.ok(await clock.step(end), 'It takes too long');
    },
    every(ms, run) {
      const again = () => { run(); setTimeout(again, ms); };
      setTimeout(again, ms);
    },
  };
  return clock;
}

/**
 * A session that began on the first of `lines`, which name the relays to the host, or that it is on
 * this network, and how long it takes to answer a handshake or a ping there. Whatever else it sends
 * comes at once, behind what it sent before; with `everyMs` it sends something that often.
 */
async function session(t, lines, { everyMs = 0, relay, linkOptions, trials = false, network = false } = {}) {
  const clock = testClock(t);
  const hostKey = await currentCryptoPrimitives().generateX25519KeyPair();
  const key = await currentCryptoPrimitives().generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const origins = Object.keys(lines).filter(path => path !== DIRECT);
  const addresses = DIRECT in lines ? [{ host: '192.168.1.2', port: 1234 }] : [];
  const named = relay ?? { id: 'a'.repeat(26), urls: origins };
  const f = {
    lines, id, pads: [], trail: [], behind: new Map(), stalls: new Map(), rate: new Map(), current: null, standby: null, states: [], answers: false, dials: {}, pinged: [],
    // What the next pings take longer than that.
    late: [], pass: clock.pass, until: clock.until,
  };

  async function dial(path, onDrain) {
    f.dials[path] = (f.dials[path] ?? 0) + 1;
    const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
    // Nothing of the host comes any more once it `hangs`.
    const round = { path, closed: false, hangs: false, drain: () => onDrain(path) };
    let paddedAt = 0;
    let number = 0;
    let frameHandler;
    let closeHandler;
    let channel;
    const after = (ms, run) => {
      if (ms < NEVER) setTimeout(() => { if (!round.closed) run(); }, ms);
    };
    round.say = message => { if (!round.hangs && !round.closed) void channel.send(message).catch(() => {}); };
    round.send = value => round.say({ kind: 'json', value });
    round.drop = () => { round.closed = true; closeHandler(1006); };
    function handle(message) {
      if (message.type === 'hello' && message.standby === 'join') {
        f.standby = round;
        round.send({ type: 'standby' });
      } else if (message.type === 'hello' || message.type === 'standby.promote') {
        f.trail.push(path);
        const previous = f.current;
        f.current = round;
        if (previous !== null && !previous.closed) previous.drop();
        round.send({
          type: 'welcome', protocol: 4, features: ['bytes', 'standby', ...(trials ? ['path-trial'] : [])],
          host: { name: 'Desktop', platform: 'linux', version: '1' },
          device: { id: 'phone' }, addresses, relay: named, resume: 'session',
          ...(message.resume || message.type === 'standby.promote' ? { resumed: { request: 0 } } : {}),
        });
      } else if (message.type === 'ping' && message.pad) {
        f.pads.push({ path, pad: message.pad, round, at: Date.now() });
        const stall = f.stalls.get(path)?.(number++) ?? 0;
        const delay = message.pad > 1 ? Math.ceil(1000 * message.pad / (f.rate.get(path) ?? Infinity)) : 0;
        paddedAt = Math.max(paddedAt, Date.now() + f.lines[path] + stall) + delay;
        after(paddedAt - Date.now(), () => round.send({ type: 'pong', pad: 'x'.repeat(message.pad) }));
      } else if (message.type === 'ping') {
        f.pinged.push(Date.now());
        const stall = f.stalls.get(path)?.(number++) ?? 0;
        after(f.lines[path] + stall + (f.late.shift() ?? 0), () => {
          round.send({ type: 'pong', behind: f.behind.get(path) });
        });
      } else if (message.type === 'request' && f.answers) {
        after(f.lines[path], () => round.send({ type: 'response', id: message.id, result: null }));
      }
    }
    return {
      onFrame(handler) { frameHandler = handler; },
      onClose(handler) { closeHandler = handler; },
      close() { round.closed = true; },
      async send(frame) {
        if (round.closed) throw new Error('Transport closed');
        if (channel !== undefined) return channel.receive(frame);
        await handshake.readMessage(frame);
        const reply = await handshake.writeMessage();
        channel = new EncryptedChannel(await handshake.split(), {
          write(sealed) {
            if (round.closed) return;
            frameHandler(sealed);
            if (sealed.length > LONG_FRAME) return new Promise(resolve => setTimeout(resolve, PART_MS));
          },
          message(message) { handle(message.value); },
          end() {},
        });
        after(f.lines[path], () => frameHandler(reply));
      },
    };
  }

  f.link = new HostLink({
    dialDirect: () => DIRECT in lines ? dial(DIRECT) : Promise.reject(new Error('Not on this network')),
    dialRelay: (origin, _id, _token, onDrain) => dial(origin, onDrain),
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    resolveRelayEndpoints: () => origins,
    onRelayDrain: (origin, _official, probe) => { if (!probe) f.link.relayDrained(origin); }, ...linkOptions,
  }, { onState: state => f.states.push(state), onConnected() {}, onReceive() {} });
  t.after(() => f.link.close());
  if (network !== null) f.link.networkChanged(network);
  f.link.start({
    id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay', addresses, relay: named,
  }, key);
  await clock.until(() => f.link.welcomed);
  f.began = Date.now();
  if (everyMs > 0) clock.every(everyMs, () => f.current.send({ type: 'event', event: { type: 'session.summary' } }));
  f.every = clock.every;
  f.request = request => {
    void f.link.send(JSON.stringify({ type: 'request', id: request, method: 'sessions.list', params: {} })).catch(() => {});
  };
  /** Opens a desktop, which counts how often it was cut off. */
  f.desktop = () => {
    const desktop = { cut: 0 };
    const binding = f.link.desktopConnection(id, () => {}, () => { desktop.cut++; });
    desktop.close = () => binding.dispose();
    return desktop;
  };
  assert.equal(f.current.path, Object.keys(lines)[0]);
  return f;
}

/**
 * The most seconds until a session leaves its relay once that takes `to` instead of `from`, beside
 * one that takes `beside`, whenever that is between two pings.
 */
async function slowestMove(t, from, to, beside, everyMs) {
  let slowest = 0;
  for (let second = 0; second < 12; second++) await t.test(`${second} s`, async t => {
    const f = await session(t, { [RELAY_URL]: from, [HK]: beside }, { everyMs });
    await f.pass(60000);
    // Those of the comparison that follows connecting.
    const tries = f.dials[HK];
    await f.pass(240000 + second * 1000);
    assert.deepEqual([f.dials[HK], f.current.path], [tries, RELAY_URL]);
    f.lines[RELAY_URL] = to;
    let waited = 0;
    while (f.current.path === RELAY_URL && waited < 300) {
      await f.pass(1000);
      waited++;
    }
    slowest = Math.max(slowest, waited);
  });
  return slowest;
}

for (const everyMs of [0, 2000, 8000]) {
  test(`a session leaves a relay within 15 s once it slows, hearing something every ${everyMs} ms`, async t => {
    const seconds = await slowestMove(t, 60, 400, 90, everyMs);
    assert.ok(seconds <= 15, `${seconds} s`);
  });

  test(`a session leaves a relay within 40 s once it takes less than twice as long, hearing something every ${everyMs} ms`, async t => {
    const seconds = await slowestMove(t, 150, 290, 120, everyMs);
    assert.ok(seconds <= 40, `${seconds} s`);
  });
}

test('a session tries another relay once when its own gets slower for good, and that is still the best', async t => {
  const f = await session(t, { [RELAY_URL]: 100, [HK]: 160 }, { everyMs: 2000 });
  await f.pass(60000);
  const tries = f.dials[HK];
  f.lines[RELAY_URL] = 170;
  await f.pass(1200000);
  assert.deepEqual([f.dials[HK], f.current.path], [tries + 1, RELAY_URL]);
});

test('a session stays on a relay for a slow ping now and then, whatever the host sends', async t => {
  for (const everyMs of [0, 2000]) await t.test(`${everyMs} ms`, async t => {
    const f = await session(t, { [RELAY_URL]: 60, [HK]: 20 }, { everyMs });
    await f.pass(60000);
    for (let i = 0; i < 2; i++) {
      f.late.push(500);
      await f.pass(30000);
    }
    assert.deepEqual([f.late.length, f.dials[HK], f.current.path], [0, 1, RELAY_URL]);
  });
});

test('recurring stalls merit another comparison but no move to an unproven relay', async t => {
  for (const everyMs of [0, 2000]) await t.test(`${everyMs} ms`, async t => {
    const f = await session(t, { [RELAY_URL]: 60, [HK]: 20 }, { everyMs });
    await f.pass(60000);
    for (let i = 0; i < 60; i++) {
      f.late.push(500);
      await f.pass(30000);
    }
    assert.deepEqual([f.late.length, f.current.path], [0, RELAY_URL]);
    assert.ok(f.dials[HK] > 1 && f.dials[HK] <= 3);
  });
});

// Give each traffic pattern and offset its own test deadline.
{
  const scenario = 'a session stays on a relay while its pings wait behind something long';
  const event = { type: 'event', event: { type: 'text', text: 'a'.repeat(8 * 65516) } };
  const traffic = {
    // Each part comes before the one before it is long past.
    'a long message': f => f.every(10000, () => f.current.send(event)),
    'a picture': f => f.every(500, () => f.current.say({ kind: 'bytes', stream: 2, data: new Uint8Array(9) })),
    'an upload, for which the host pings': f => f.every(1500, () => f.current.send({ type: 'ping' })),
  };
  for (const [name, begin] of Object.entries(traffic)) for (let second = 0; second < 12; second++) {
    test(`${scenario}: ${name}, after ${second} s`, async t => {
      const f = await session(t, { [RELAY_URL]: 60, [HK]: 20 }, { everyMs: 2000 });
      await f.pass(60000 + second * 1000);
      begin(f);
      if (name !== 'a long message') f.lines[RELAY_URL] = 1200;
      const end = Date.now() + 60000;
      const sent = f.pinged.length;
      await f.until(() => f.pinged.length > sent);
      await f.pass(end - Date.now());
      assert.deepEqual([f.dials[HK], f.current.path], [1, RELAY_URL]);
    });
  }
}

test('a host that keeps sending is pinged every ten seconds', async t => {
  await t.test('on its own', async t => {
    const f = await session(t, { [RELAY_URL]: 50 }, { everyMs: 100 });
    await f.pass(61000);
    assert.equal(f.pinged.filter(at => at > f.began).length, 6);
  });
  await t.test('for one request after another', async t => {
    const f = await session(t, { [RELAY_URL]: 50 });
    f.answers = true;
    let sent = 0;
    f.every(1000, () => f.request(++sent));
    await f.pass(61000);
    assert.equal(sent, 61);
    assert.equal(f.pinged.filter(at => at > f.began).length, 6);
  });
});

test('an idle host is pinged no more often than for a sign of life', async t => {
  // Also when an answer comes a moment after the host was quiet for long enough to be asked.
  for (const ms of [50, 60]) await t.test(`${ms} ms`, async t => {
    const f = await session(t, { [RELAY_URL]: 50 });
    await f.pass(1000);
    f.lines[RELAY_URL] = ms;
    await f.pass(599000);
    // Each goes ten seconds after the answer to the one before.
    const expected = Array.from({ length: 59 }, (_, i) => 10000 + i * (10000 + ms));
    assert.deepEqual(f.pinged.filter(at => at > f.began).map(at => at - f.began), expected);
  });
});

test('a connection kept beside that of the session is pinged only for a sign of life', async t => {
  const f = await session(t, { [DIRECT]: 5, [RELAY_URL]: 60 });
  await f.until(() => f.link.standby?.isStandby);
  // Something comes that the host sent there before, sooner after that than an answer would.
  await f.pass(30);
  f.standby.send({ type: 'event', event: { type: 'session.summary' } });
  await f.pass(10060);
  assert.deepEqual(f.link.times.samples.get(`relay ${RELAY_URL}`), [60, 60]);
});

test('a host that stops while it sends is given up as soon as any other', async t => {
  for (let second = 0; second < 12; second++) await t.test(`${second} s`, async t => {
    const f = await session(t, { [RELAY_URL]: 50 }, { everyMs: 500 });
    await f.pass(60000 + second * 1000);
    const left = f.current;
    left.hangs = true;
    await f.pass(14999);
    assert.equal(left.closed, false);
    await f.pass(1);
    assert.equal(left.closed, true);
  });
});

test('slow pings wait two minutes after a comparison that they asked for, not after any other', async t => {
  const f = await session(t, { [RELAY_URL]: 60, [HK]: 600 });
  await f.pass(300000);
  f.link.compareSoon(0);
  await f.pass(1000);
  const tries = f.dials[HK];
  f.late.push(440, 440);
  await f.until(() => f.dials[HK] > tries);

  // Neither does one meanwhile make that longer.
  await f.pass(60000);
  f.link.compareSoon(0);
  await f.pass(1000);
  assert.equal(f.dials[HK], tries + 2);
  f.late.push(440, 440);
  await f.pass(57000);
  assert.deepEqual([f.late.length, f.dials[HK]], [0, tries + 2]);
  await f.pass(3000);
  assert.deepEqual([f.dials[HK], f.current.path], [tries + 3, RELAY_URL]);
});

test('a session leaves its relay for the node worth moving to, though another ranks first', async t => {
  const [premium, ordinary] = ['https://192.0.2.1:24443', 'https://192.0.2.2:24443'];
  const node = (origin, rttMs, proPool) => ({
    origin, pin: 'pin', sendsToken: true, penaltyMs: 0, isSponsor: proPool !== undefined, proPool, rttMs,
  });
  for (const mode of ['auto', 'priority']) await t.test(mode, async t => {
    const f = await session(t, { [RELAY_URL]: 120, [premium]: 60, [ordinary]: 40 }, {
      relay: { id: 'a'.repeat(26), urls: [RELAY_URL], policy: { mode, order: ['community'] } },
      linkOptions: {
        getRelayToken: async () => 'token', getRelayPin: origin => origin === RELAY_URL ? null : 'pin',
        // For Pro the premium node ranks first, though it would save too little to move for. The
        // ordinary one would save enough. Neither is known before the session is on the main relay.
        resolveRelayTargets: (_relay, { excluding }) => excluding === RELAY_URL
          ? [node(premium, 60, 'premium'), node(ordinary, 40, 'sponsor')] : [node(RELAY_URL, 120)],
      },
    });
    await f.pass(5000);
    assert.deepEqual([f.current.path, f.dials[premium], f.dials[ordinary]], [ordinary, undefined, 1]);
  });
});

const PREMIUM = 'https://192.0.2.1:24443';
const OTHER_PREMIUM = 'https://192.0.2.2:24443';
const ORDINARY = 'https://192.0.2.3:24443';

async function prioritySession(t, first = PREMIUM) {
  const times = { [PREMIUM]: 120, [OTHER_PREMIUM]: 60, [ORDINARY]: 20 };
  let picked = PREMIUM;
  // The host lists the other nodes once the first connection is up.
  let available = [first];
  const f = await session(t, { [first]: times[first], ...times }, {
    trials: true,
    relay: { id: 'a'.repeat(26), urls: [RELAY_URL], policy: { mode: 'priority', order: ['community'] } },
    linkOptions: {
      getRelayToken: async () => 'token', getRelayPin: () => 'pin',
      getPreferredRelayOrigin: (_relay, _host, _pref, current) => current && available.includes(picked) ? picked : null,
      resolveRelayTargets: (_relay, { excluding }) => available.filter(origin => origin !== excluding).map(origin => ({
        origin, pin: 'pin', sendsToken: true, penaltyMs: 0, rttMs: times[origin], isSponsor: true,
        proPool: origin === ORDINARY ? 'sponsor' : 'premium', isPicked: origin === picked,
      })),
    },
  });
  available = Object.keys(times);
  f.pick = origin => { picked = origin; f.link.relayChanged(true); };
  return f;
}

test('priority keeps the picked premium node without dialing faster peers even under load', async t => {
  const f = await prioritySession(t);
  await f.pass(5000);
  assert.deepEqual(f.dials, { [PREMIUM]: 1 });
  f.behind.set(PREMIUM, 25000);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(20000) } }));
  await f.pass(90000);
  assert.deepEqual(f.dials, { [PREMIUM]: 1 });
  assert.deepEqual(f.trail, [PREMIUM]);
});

test('priority leaves a picked node immediately when it disconnects or drains', async t => {
  for (const reason of ['drop', 'drain']) await t.test(reason, async t => {
    const f = await prioritySession(t);
    f.lines[PREMIUM] = NEVER;
    f.current[reason]();
    await f.pass(2000);
    assert.notEqual(f.current.path, PREMIUM);
    assert.equal(f.current.closed, false);
  });
});

test('priority follows a new manual pick immediately', async t => {
  const f = await prioritySession(t);
  f.pick(OTHER_PREMIUM);
  await f.pass(2000);
  assert.deepEqual(f.trail, [PREMIUM, OTHER_PREMIUM]);
  assert.equal(f.dials[ORDINARY], undefined);
});

test('priority returns from an ordinary sponsor by trying only the recovered premium pick', async t => {
  const f = await prioritySession(t, ORDINARY);
  await f.pass(5000);
  assert.deepEqual(f.trail, [ORDINARY, PREMIUM]);
  assert.deepEqual(f.dials, { [ORDINARY]: 1, [PREMIUM]: 1 });
});

test('a session stays on its relay while a desktop is open, and leaves it once that closes', async t => {
  const f = await session(t, { [RELAY_URL]: 250, [HK]: 20 });
  const desktop = f.desktop();
  const states = f.states.length;
  for (let i = 0; i < 20; i++) {
    f.link.compareSoon(0);
    await f.pass(1000);
  }
  await f.pass(600000);
  assert.deepEqual([f.dials[HK], f.current.path, desktop.cut], [undefined, RELAY_URL, 0]);

  desktop.close();
  await f.pass(2000);
  assert.deepEqual([f.dials[HK], f.current.path], [1, HK]);
  // By a move, with no drop for the screens to see.
  assert.deepEqual(f.states.slice(states).filter(state => state !== 'connected'), []);
});

test('a session tries the other relay once a desktop closed, and stays where that is no faster', async t => {
  const f = await session(t, { [RELAY_URL]: 250, [HK]: 250 });
  const desktop = f.desktop();
  // The comparison that follows connecting is put off as well.
  await f.pass(60000);
  assert.equal(f.dials[HK], undefined);

  desktop.close();
  await f.pass(60000);
  // Once, and again as its first handshake may only have been held up.
  assert.deepEqual([f.dials[HK], f.current.path], [2, RELAY_URL]);
});

test('a session stays on its relay while a window is shown, and leaves it once that is not', async t => {
  const f = await session(t, { [RELAY_URL]: 250, [HK]: 20 });
  const live = f.link.computerLiveConnection(f.id, 'window', 'session', () => {}, () => {});
  await f.pass(60000);
  assert.deepEqual([f.dials[HK], f.current.path], [undefined, RELAY_URL]);

  live.dispose();
  await f.pass(2000);
  assert.equal(f.current.path, HK);
});

test('a session leaves its relay at once, though a desktop is open, for a cause that cannot wait', async t => {
  // What the session leaves for, and how many milliseconds it may take.
  const causes = {
    drop: [2000, f => f.current.drop()],
    drain: [2000, f => f.current.drain()],
    pick: [2000, f => f.link.setRelayPreference('own')],
    unanswered: [7000, f => {
      f.current.hangs = true;
      f.request(1);
    }],
    'network change': [2500, f => {
      f.current.hangs = true;
      f.link.networkChanged(false);
    }],
    // The comparison asked for is put off, though not until the ping that is out is given up.
    'silence while a comparison waits': [2500, async f => {
      f.current.hangs = true;
      const sent = f.pinged.length;
      await f.until(() => f.pinged.length > sent);
      await f.pass(1000);
      // However often it is asked for.
      f.link.relayChanged();
      f.every(500, () => f.link.relayChanged());
    }],
  };
  for (const [name, [ms, happens]] of Object.entries(causes)) await t.test(name, async t => {
    const relay = { id: 'a'.repeat(26), urls: [RELAY_URL], own: { url: OWN } };
    const f = await session(t, { [RELAY_URL]: 250, [OWN]: 20 }, { relay });
    const desktop = f.desktop();
    // One is put off already, which none of these waits for.
    await f.pass(5000);
    assert.equal(f.dials[OWN], undefined);

    await happens(f);
    await f.pass(ms);
    assert.deepEqual([f.current.path, desktop.cut], [OWN, 1]);
  });
});

test('a session waits for a desktop that opens while it tries the other relay', async t => {
  const f = await session(t, { [RELAY_URL]: 250, [HK]: 100 });
  await f.until(() => f.dials[HK] === 1);
  const desktop = f.desktop();
  await f.pass(5000);
  assert.deepEqual([f.current.path, desktop.cut], [RELAY_URL, 0]);

  desktop.close();
  await f.pass(2000);
  assert.equal(f.current.path, HK);
});

test('a 300 ms steady relay wins over 230 ms with 15 percent delayed answers', async t => {
  const f = await session(t, { [RELAY_URL]: 230, [HK]: 300 }, { trials: true });
  f.stalls.set(RELAY_URL, n => [0, 6, 13].includes(n % 20) ? 500 : 0);
  await f.pass(300000);
  assert.equal(f.current.path, HK);
  assert.ok(f.pads.some(ping => ping.path === RELAY_URL && ping.round !== f.current));
  assert.ok(f.pads.every(ping => ping.pad === 1));
  assert.equal(f.trail.length, 2);
});

test('a backlog moves to a higher observed rate, stays and returns once the demand expires', async t => {
  const f = await session(t, { [RELAY_URL]: 140, [HK]: 320 }, { trials: true });
  f.behind.set(RELAY_URL, 25000);
  f.rate.set(HK, 200000);
  let busy = true;
  f.every(4000, () => {
    if (busy) f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(8000) } });
  });
  await f.pass(90000);
  assert.deepEqual(f.trail, [RELAY_URL, HK]);
  assert.deepEqual(f.pads.filter(ping => ping.path === HK).map(ping => ping.pad), [1, 16384, 16384, 16384, 16384]);
  f.behind.clear();
  await f.pass(15 * 60000);
  assert.deepEqual(f.trail, [RELAY_URL, HK]);
  busy = false;
  await f.pass(55 * 60000);
  assert.deepEqual(f.trail, [RELAY_URL, HK, RELAY_URL]);
});

test('two poor paths carrying similar rates do not trade a backlog back and forth for an hour', async t => {
  const f = await session(t, { [RELAY_URL]: 230, [HK]: 250 }, { trials: true });
  f.behind.set(RELAY_URL, 25000);
  f.rate.set(HK, 5800);
  f.stalls.set(RELAY_URL, n => n % 7 === 0 ? 450 : 0);
  f.stalls.set(HK, n => n % 6 === 0 ? 450 : 0);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(20000) } }));
  await f.pass(60000);
  assert.equal(f.pads.filter(ping => ping.pad === 16384).length, 4);
  assert.equal(f.trail.length, 1);
  await f.pass(59 * 60000);
  assert.ok(f.trail.length - 1 <= 3);
});

test('a host without path trials gets no pads and an untried path waits a full minute', async t => {
  const f = await session(t, { [RELAY_URL]: 300, [HK]: 350 });
  f.stalls.set(RELAY_URL, () => 500);
  f.every(500, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(5000) } }));
  await f.pass(60000);
  assert.equal(f.current.path, RELAY_URL);
  assert.ok(f.link.connection.backlogMs >= 20000);
  await f.pass(20000);
  f.link.compareSoon(0);
  await f.pass(1000);
  assert.equal(f.current.path, HK);
  assert.equal(f.pads.length, 0);
});

test('a short trial cannot delay a draining relay or keep sending after the move', async t => {
  const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, { trials: true });
  await f.pass(3400);
  assert.ok(f.pads.length > 0);
  const sent = f.pads.length;
  f.current.drain();
  await f.pass(300);
  assert.equal(f.current.path, HK);
  await f.pass(6000);
  assert.equal(f.pads.length, sent);
});

test('the active trial stops on background, network, account or preference changes', async t => {
  for (const reason of ['background', 'network', 'pick', 'account']) await t.test(reason, async t => {
    let choice = null;
    const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, { trials: true, linkOptions: {
      hasRelayPreference: () => choice !== null,
      matchesRelayPreference: origin => origin === choice,
    } });
    await f.pass(3400);
    assert.ok(f.pads.length > 0);
    const round = f.pads[0].round;
    if (reason === 'background') f.link.setForeground(false);
    if (reason === 'network') f.link.networkChanged(true);
    if (reason === 'account') f.link.accountChanged();
    if (reason === 'pick') {
      choice = RELAY_URL;
      f.link.relayChanged(true);
    }
    const sent = f.pads.length;
    await f.pass(50);
    assert.equal(round.closed, true);
    assert.equal(f.pads.length, sent);
    if (reason !== 'network' && reason !== 'account') {
      await f.pass(10000);
      assert.equal(f.current.path, RELAY_URL);
      assert.equal(f.pads.length, sent);
    }
  });
});

test('a revoked relay gets no more pings while the current session continues', async t => {
  let denied = false;
  const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, {
    trials: true, linkOptions: { isRelayBarred: origin => denied && origin === HK },
  });
  await f.pass(3400);
  const sent = f.pads.length;
  assert.ok(sent > 0);
  denied = true;
  f.link.relayChanged();
  await f.pass(6000);
  assert.equal(f.pads.length, sent);
  assert.equal(f.current.path, RELAY_URL);
  assert.equal(f.pads[0].round.closed, true);
});

test('losing the active connection ends a trial at the next turn and keeps the normal reconnect', async t => {
  const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, { trials: true });
  await f.pass(3400);
  assert.ok(f.pads.length > 0);
  const probing = f.pads[0].round;
  f.current.drop();
  await f.pass(1);
  assert.equal(probing.closed, true);
  assert.equal(f.link.comparing, false);
  await f.pass(4500);
  assert.ok(!f.current.closed);
});

test('a target removed by the route resolver during a trial gets no more pads or hello', async t => {
  let allowed = true;
  const relay = { id: 'a'.repeat(26), urls: [RELAY_URL], own: { url: OWN } };
  const main = { origin: RELAY_URL, sendsToken: true, pin: null, penaltyMs: 0 };
  const own = { origin: OWN, sendsToken: false, pin: null, penaltyMs: 0 };
  const f = await session(t, { [RELAY_URL]: 300, [OWN]: 80 }, {
    trials: true, relay, linkOptions: {
      getRelayToken: async () => 'token',
      resolveRelayTargets: (_relay, { excluding }) => excluding === RELAY_URL ? allowed ? [own] : [] : [main],
    },
  });
  await f.until(() => f.pads.some(ping => ping.path === OWN));
  const sent = f.pads.length;
  allowed = false;
  await f.pass(6000);
  assert.equal(f.pads.length, sent);
  assert.equal(f.current.path, RELAY_URL);
  assert.equal(f.pads[0].round.closed, true);
});

test('a drain or late heartbeat skips the trial without restarting a handshake', async t => {
  for (const reason of ['drain', 'heartbeat']) await t.test(reason, async () => {
    const f = await session(t, { [RELAY_URL]: 300, [HK]: 800 }, { trials: true });
    await f.until(() => f.dials[HK] === 1);
    await f.pass(500);
    if (reason === 'drain') f.current.drain();
    else {
      f.current.hangs = true;
      f.link.connection.probe();
      await f.pass(10);
      assert.ok(f.link.connection.isPingPending);
      f.link.compareEarly(f.link.connection);
    }
    await f.pass(350);
    assert.equal(f.dials[HK], 1);
    assert.equal(f.current.path, HK);
    assert.equal(f.pads.length, 0);
  });
});

const SH = 'https://sh.yuyu-code-relay.anzhiyu.com';

test('a backlog on direct tries a faster relay beside a slow standby', async t => {
  const f = await session(t, { [DIRECT]: 140, [RELAY_URL]: 250, [HK]: 520 }, { trials: true });
  await f.until(() => f.link.standby?.isStandby);
  assert.equal(f.standby.path, RELAY_URL);
  f.behind.set(DIRECT, 25000);
  f.rate.set(RELAY_URL, 5800);
  f.rate.set(HK, 286000);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(20000) } }));
  await f.pass(90000);
  assert.deepEqual([...new Set(f.pads.filter(p => p.pad === 16384).map(p => p.path))].sort(), [HK, RELAY_URL].sort());
  assert.deepEqual(f.trail, [DIRECT, HK]);
  assert.ok(f.pads.some(p => p.pad === 16384 && p.round === f.standby));
});

test('a backlog on a relay compares two separate candidates even when the slower link joins first', async t => {
  const origins = [RELAY_URL, HK, SH];
  const f = await session(t, { [RELAY_URL]: 140, [HK]: 250, [SH]: 520 }, {
    trials: true, linkOptions: {
      getRelayToken: async () => 'token',
      resolveRelayTargets: (_relay, { excluding }) => origins.filter(origin => origin !== excluding)
        .map(origin => ({ origin, pin: null, sendsToken: true, penaltyMs: 0 })),
    },
  });
  f.behind.set(RELAY_URL, 25000);
  f.rate.set(HK, 5800);
  f.rate.set(SH, 286000);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(20000) } }));
  await f.pass(90000);
  assert.deepEqual([...new Set(f.pads.filter(p => p.pad === 16384).map(p => p.path))].sort(), [HK, SH].sort());
  assert.deepEqual(f.trail, [RELAY_URL, SH]);
});

test('a draining short trial closes now and cannot take over or publish a late sample', async t => {
  const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, { trials: true });
  await f.until(() => f.pads.length > 0);
  const probe = f.pads[0].round;
  const sent = f.pads.length;
  probe.drain();
  assert.equal(probe.closed, true);
  await f.pass(10000);
  assert.equal(f.link.times.unsure('relay ' + HK), true);
  assert.equal(f.pads.length, sent);
  assert.deepEqual(f.trail, [RELAY_URL]);
});

test('a draining carrier leaves the other trial running and only the survivor can move', async t => {
  const f = await session(t, { [RELAY_URL]: 140, [HK]: 250, [SH]: 520 }, { trials: true });
  f.behind.set(RELAY_URL, 25000);
  f.rate.set(HK, 300000);
  f.rate.set(SH, 160000);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(20000) } }));
  await f.until(() => f.pads.some(p => p.pad === 16384 && p.path === HK));
  const probe = f.pads.find(p => p.path === HK && p.pad === 16384).round;
  probe.drain();
  assert.equal(probe.closed, true);
  await f.pass(5100);
  assert.deepEqual(f.trail, [RELAY_URL, SH]);
  assert.equal(f.link.times.pace('relay ' + HK), null);
});

test('a drain on the extra connection to the same relay leaves the session alone', async t => {
  const f = await session(t, { [RELAY_URL]: 230, [HK]: 300 }, { trials: true });
  const active = f.current;
  f.stalls.set(RELAY_URL, n => n % 6 === 0 ? 500 : 0);
  await f.until(() => f.pads.some(p => p.path === RELAY_URL));
  const probe = f.pads.find(p => p.path === RELAY_URL).round;
  assert.notEqual(probe, active);
  probe.drain();
  assert.equal(probe.closed, true);
  await f.pass(5000);
  assert.equal(active.closed, false);
  assert.equal(f.current, active);
});

test('cellular and unknown networks compare by handshake without sending any trial traffic', async t => {
  for (const network of [true, null]) await t.test(String(network), async () => {
    const f = await session(t, { [RELAY_URL]: 300, [HK]: 80 }, { network, trials: true });
    await f.pass(12000);
    assert.equal(f.pads.length, 0);
    assert.equal(f.current.path, HK);
  });
});

test('on cellular a backlog does not pull long replies and wifi allows them again', async t => {
  const f = await session(t, { [RELAY_URL]: 140, [HK]: 320 }, { network: true, trials: true });
  f.behind.set(RELAY_URL, 25000);
  f.rate.set(HK, 200000);
  f.every(4000, () => f.current.send({ type: 'event', event: { type: 'text', text: 'a'.repeat(8000) } }));
  await f.pass(50000);
  assert.equal(f.pads.length, 0);
  f.link.networkChanged(false);
  await f.pass(90000);
  assert.ok(f.pads.some(p => p.pad === 16384));
  assert.equal(f.current.path, HK);
});

function relayOutcomes() {
  const failures = [];
  const stable = [];
  const attempts = [];
  const linkOptions = {
    onRelayFailed: (origin, unexpected) => failures.push([origin, unexpected]),
    onRelayStable: (origin, since) => stable.push([origin, since]),
    onRelayAttempted: (origin, outcome) => attempts.push([origin, outcome]),
  };
  return { failures, stable, attempts, linkOptions };
}

test('relay rest counts a dropped live relay and ignores local closes, drains and deliberate moves', async t => {
  for (const reason of ['drop', 'close', 'drain', 'switch', 'disabled', 'account', 'own']) await t.test(reason, async t => {
    const { failures, linkOptions } = relayOutcomes();
    let allowed = true;
    linkOptions.isOfficialRelayAllowed = () => allowed;
    let pick = HK;
    linkOptions.getPreferredRelayOrigin = () => pick;
    const lines = reason === 'own' ? { [OWN]: 40 } : { [HK]: 40, [RELAY_URL]: 60 };
    const f = await session(t, lines, { linkOptions });
    if (reason === 'drop' || reason === 'own') f.current.drop();
    if (reason === 'close') f.link.close();
    if (reason === 'drain') f.current.drain();
    if (reason === 'switch') { pick = RELAY_URL; f.link.relayChanged(true); }
    if (reason === 'disabled') { allowed = false; f.link.relayChanged(); }
    if (reason === 'account') {
      f.link.host.account = 'previous';
      f.link.options.getAccount = () => 'next';
      f.link.accountChanged();
      assert.equal(f.current.closed, true);
    }
    await f.pass(1000);
    if (reason === 'drain' || reason === 'switch') assert.equal(f.current.path, RELAY_URL);
    assert.deepEqual(failures.filter(([, unexpected]) => unexpected), reason === 'drop' ? [[HK, true]] : []);
  });
});

test('relay rest reports a single unreachable result through the appropriate dial callback', async t => {
  const { failures, attempts, linkOptions } = relayOutcomes();
  const f = await session(t, { [RELAY_URL]: 60, [HK]: 20, [OWN]: 30 }, {
    relay: { id: 'a'.repeat(26), urls: [RELAY_URL, HK], own: { url: OWN } }, linkOptions,
  });
  f.link.dialer.dialRelay = async () => { throw new Error('unreachable'); };
  await f.pass(5000);
  assert.deepEqual(attempts.filter(([, outcome]) => outcome === 'unreachable'), [[HK, 'unreachable']]);
  assert.deepEqual(failures, [[OWN, false]]);
});

test('relay rest confirms ten minutes on the same live connection only once', async t => {
  const { stable, linkOptions } = relayOutcomes();
  const f = await session(t, { [HK]: 40 }, { linkOptions });
  await f.pass(599999);
  assert.deepEqual(stable, []);
  await f.pass(20000);
  assert.deepEqual(stable, [[HK, f.began]]);
  f.link.close();
  assert.equal(stable.length, 1);
});

test('relay rest confirms a stable connection ending between pongs, before recording the drop', async t => {
  const events = [];
  const f = await session(t, { [HK]: 40 }, { linkOptions: {
    onRelayStable: () => events.push('stable'),
    onRelayFailed: (_origin, unexpected) => { if (unexpected) events.push('drop'); },
  } });
  await f.pass(600000);
  f.current.drop();
  await f.pass(1);
  assert.deepEqual(events, ['stable', 'drop']);
});

test('relay rest starts again on a new path and never confirms a temporary comparison', async t => {
  const { stable, linkOptions } = relayOutcomes();
  let pick = HK;
  linkOptions.getPreferredRelayOrigin = () => pick;
  const f = await session(t, { [HK]: 80, [RELAY_URL]: 40 }, { trials: true, linkOptions });
  await f.pass(590000);
  pick = RELAY_URL;
  f.link.relayChanged(true);
  await f.pass(20000);
  assert.equal(f.current.path, RELAY_URL);
  assert.deepEqual(stable, []);
  await f.pass(600000);
  assert.deepEqual(stable.map(([origin]) => origin), [RELAY_URL]);
});
