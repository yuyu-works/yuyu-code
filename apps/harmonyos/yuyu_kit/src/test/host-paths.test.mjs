import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  currentCryptoPrimitives, DEFAULT_HOST_KEEPALIVE_TIMINGS, DIRECT_WAITING_ANSWER_MS, DIRECT_WAITING_QUIET_MS,
  effectiveRtt, encodeBase64Url, EncryptedChannel, FAILURE_BASE_PENALTY_MS, FAILURE_WINDOW_MS, failurePenalty,
  HostClosedError, HostConnection, HostLink, OwnRelayAccess, IDLE_KEEPALIVE_ANSWER_MS, IDLE_KEEPALIVE_QUIET_MS,
  JITTER_THRESHOLD_MS, JITTER_WEIGHT, jitterPenalty, MAX_FAILURE_DOUBLINGS, MAX_JITTER_PENALTY_MS,
  MIN_MOVE_GAIN, MOVE_RATIO, NO_RELAY_MARGIN, NoiseHandshake, PathTimes, rankPaths, RECENT_DROP_COOLDOWN_MS,
  RELAY_URL, RELAY_WAITING_ANSWER_MS, RELAY_WAITING_EARLY_COMPARE_MS, RELAY_WAITING_QUIET_MS,
  REPEATED_FAILURE_COOLDOWN_MS, shouldMove, SWEET_SPOT_RTT_MS, SWEET_SPOT_SLOPE,
} from '../main/ets/index.ts';
import { peerSystem, sdp } from './rd-p2p-fixture.mjs';

async function until(predicate, condition = predicate) {
  // The fixture can advance Date and setTimeout. Keep the deadline on real time.
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    if (performance.now() >= deadline) assert.fail(`Timed out waiting for ${condition}`);
    await delay(1);
  }
}

function gate() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// An in-memory Noise host with server.ts's one active connection, one standby and counted outbox.
async function fixture(t, config = {}) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const f = {
    rounds: [], connected: [], received: [], states: [], read: [], outbox: [], lastRequest: 0,
    current: null, standby: null, preferred: null, available: [RELAY_URL], direct: false,
    protocol: 4, features: ['standby', 'bytes'], handshakeDelay: {}, dials: [], denied: [], ...config,
  };
  // A first connection takes whichever path is through first: with `direct` in `config`, that one.
  const opened = gate();
  if (!f.direct) opened.resolve();
  const relay = config.relay ?? { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com'] };
  const address = { host: '192.168.1.2', port: 1234 };
  async function dial(path, onDrain) {
    const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
    const round = { path, messages: [], requests: [], closed: false };
    f.rounds.push(round);
    round.drain = () => onDrain?.(path);
    let frameHandler;
    let closeHandler;
    let channel;
    round.send = value => channel.send({ kind: 'json', value });
    round.close = () => {
      round.closed = true;
      if (f.current === round) f.current = null;
      if (f.standby === round) f.standby = null;
    };
    round.drop = () => { round.close(); closeHandler(1006); };
    async function welcome(resume) {
      await round.send({ type: 'welcome', protocol: f.protocol, features: f.features,
        host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
        addresses: [address], relay,
        ...(f.protocol >= 2 ? { resume: 'session' } : {}),
        ...(resume ? { resumed: { request: f.lastRequest } } : {}),
      });
      for (const value of f.outbox.slice(resume?.received ?? f.outbox.length)) await round.send(value);
    }
    async function handle(message) {
      round.messages.push(message);
      if (f.onMessage) await f.onMessage(round, message);
      if (round.closed) throw new Error('Transport closed');
      if (message.type === 'hello') {
        round.hello = message;
        if (f.beforeHello) await f.beforeHello(round, message);
        if (round.closed) throw new Error('Transport closed');
        if (message.standby === 'join') {
          assert.equal(message.resume?.token, 'session');
          f.standby?.drop();
          f.standby = round;
          await round.send({ type: 'standby' });
          return;
        }
        const previous = f.current;
        f.current = round;
        if (previous && previous !== round) {
          if (message.standby === 'keep') {
            f.standby?.drop();
            f.standby = previous;
            await previous.send({ type: 'standby' });
          } else previous.drop();
        }
        if (f.beforeWelcome) await f.beforeWelcome(round, message);
        await welcome(message.resume);
      } else if (message.type === 'standby.promote') {
        if (f.current !== round) f.current?.drop();
        f.current = round;
        if (f.standby === round) f.standby = null;
        await welcome({ received: message.received });
      } else if (message.type === 'ping') {
        if (f.onPing) await f.onPing(round);
        else if (f.handshakeDelay[path]) {
          // No sooner than a handshake there, and without holding up what follows.
          void delay(f.handshakeDelay[path]).then(() => round.closed ? undefined : round.send({ type: 'pong' }));
        } else await round.send({ type: 'pong' });
      } else if (message.type === 'request') {
        round.requests.push(message);
        if (f.current === round && !f.skipRequest?.(round, message)) {
          f.lastRequest = message.id;
          f.read.push(message);
        }
      }
    }
    return {
      onFrame(handler) { frameHandler = handler; },
      onClose(handler) { closeHandler = handler; },
      close: round.close,
      async send(frame) {
        if (round.closed) throw new Error('Transport closed');
        if (!handshake.finished) {
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { frameHandler(bytes); },
            message(message) { if (message.kind === 'json') round.incoming.push(message.value); },
            end(error) { throw error; },
          });
          round.incoming = [];
          if (f.handshakeDelay[path]) await delay(f.handshakeDelay[path]);
          if (f.beforeReply) await f.beforeReply(round);
          frameHandler(reply);
          return;
        }
        await channel.receive(frame);
        while (round.incoming.length) await handle(round.incoming.shift());
      },
    };
  }
  f.publish = async value => {
    f.outbox.push(value);
    if (f.current) await f.current.send(value);
  };
  const dialer = {
    dialDirect: (host, port) => {
      f.dials.push({ host, port });
      return f.direct ? dial('direct') : Promise.reject(new Error('No LAN route'));
    },
    dialRelay: async (origin, _id, _token, onDrain) => {
      f.dials.push({ origin });
      await opened.promise;
      if (f.beforeRelayDial) await f.beforeRelayDial(origin);
      return f.available.includes(origin) && !f.denied.includes(origin) ? dial(origin, onDrain) : Promise.reject(new Error('No relay route'));
    },
  };
  const link = new HostLink(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    resolveRelayEndpoints: () => f.available,
    hasRelayPreference: () => f.preferred !== null,
    matchesRelayPreference: origin => origin === f.preferred,
    onRelayDrain: origin => {
      f.available = f.available.filter(item => item !== origin).concat(f.available.includes(origin) ? [origin] : []);
      link.relayDrained(origin);
    },
    ...(config.linkOptions ?? {}),
  }, {
    onState: state => f.states.push(state),
    onConnected: (host, resumed) => f.connected.push({ host, resumed }),
    onReceive: raw => f.received.push(JSON.parse(raw)),
  }, undefined, config.peers);
  f.link = link;
  f.dial = dial;
  f.request = (id, method = 'sessions.prompt') => link.send(JSON.stringify({ type: 'request', id, method, params: {} }));
  t.after(() => link.close());
  const id = encodeBase64Url(hostKey.publicKey);
  link.start({ id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: f.direct ? [address] : [], relay,
    ...(config.relayPreference !== undefined ? { relayPreference: config.relayPreference } : {}) }, key);
  await until(() => f.connected.length === 1);
  opened.resolve();
  return f;
}

const HK = 'https://hk.yuyu-code-relay.anzhiyu.com';
const SH = 'https://sh.yuyu-code-relay.anzhiyu.com';

/**
 * A session on a clock that only its round trips move, over the main relay unless `config` says
 * otherwise: each handshake and ping takes what `trips` lists next for its path, whose last entry
 * goes on. Null is never answered.
 */
async function clocked(t, trips, config = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });
  const pings = [];
  const travel = round => {
    const next = trips[round.path];
    const ms = next.length > 1 ? next.shift() : next[0];
    if (ms !== null) t.mock.timers.tick(ms);
    return ms !== null;
  };
  const f = await fixture(t, {
    available: [RELAY_URL], trips, pings, beforeReply: travel, ...config,
    onPing: async round => {
      pings.push({ path: round.path, at: Date.now() });
      if (travel(round)) await round.send({ type: 'pong' });
    },
  });
  f.dialed = path => f.dials.filter(item => item.origin === path).length;
  // The host answers in order, so what went before a request is answered once that is.
  f.settled = async () => {
    const count = f.read.length;
    const answer = f.request(count + 1);
    await until(() => f.read.length > count);
    await f.publish({ type: 'response', id: f.read.at(-1).id, result: null });
    await answer;
  };
  // Waits as `until` does, and runs what is due by now, which may only be set meanwhile.
  f.until = predicate => until(() => {
    t.mock.timers.tick(0);
    return predicate();
  }, predicate);
  // Lets time pass, and a comparison due by then and the move it may end in come to their end.
  f.pass = async ms => {
    t.mock.timers.tick(ms);
    await until(() => !f.link.comparing);
    await f.settled();
  };
  return f;
}

/** One over the main relay, whose handshake has been checked, and with another relay to compare. */
async function timed(t, trips, keepaliveTimings) {
  const f = await clocked(t, trips, { available: [RELAY_URL, HK], linkOptions: { keepaliveTimings } });
  await f.settled();
  return f;
}

/** No ping but those that check a path. */
const NO_IDLE_PINGS = { quietMs: 3600000 };

test('session resync releases an abandoned stream and ignores its late answer', async t => {
  const f = await fixture(t);
  const pending = f.request(41, 'sessions.snapshot');
  await until(() => f.read.length === 1);
  await f.publish({ type: 'response.stream', id: 1, stream: 2, size: 1024 });
  await until(() => f.link.connection.downloads.allocated === 1024);
  const cancelled = assert.rejects(pending, /cancelled/);
  f.link.cancelRequest(41);
  await cancelled;
  await until(() => f.current.messages.some(m => m.type === 'stream.cancel' && m.stream === 2));
  assert.equal(f.link.connection.downloads.allocated, 0);
  assert.equal(f.link.requests.size, 0);
  assert.equal(f.link.inFlight.size, 0);
  const next = f.request(42, 'sessions.snapshot');
  await until(() => f.read.length === 2);
  await f.publish({ type: 'response', id: 1, result: 'late' });
  await f.publish({ type: 'response', id: 2, result: 'new' });
  await next;
  assert.deepEqual(f.received, [{ type: 'response', id: 42, result: 'new' }]);
});

test('session resync rejects streams announced after cancellation but still accepts desktop replies', async t => {
  const f = await fixture(t);
  const first = f.request(41, 'sessions.snapshot');
  const second = f.request(42, 'sessions.open');
  await until(() => f.read.length === 2);
  const cancelled = Promise.all([assert.rejects(first, /cancelled/), assert.rejects(second, /cancelled/)]);
  f.link.cancelRequest(41);
  f.link.cancelRequest(42);
  await cancelled;
  await f.publish({ type: 'response.stream', id: 1, stream: 2, size: 1024 });
  await f.publish({ type: 'response', id: 2, result: { blob: { $stream: 4, size: 2048 } } });
  const desktop = f.link.desktopConnection(f.connected[0].host.id, () => {}, () => {});
  const status = assert.rejects(desktop.link.request('remoteDesktop.status', {}), /stopped by host/);
  await until(() => f.read.length === 3);
  await f.publish({ type: 'response.stream', id: 3, stream: 6, size: 128 });
  await f.publish({ type: 'stream.cancel', stream: 6, error: { code: 'aborted', message: 'stopped by host' } });
  await status;
  assert.equal(f.link.connection.downloads.allocated, 0);
  await until(() => f.current.messages.some(m => m.type === 'ack' && m.received === 4));
  assert.deepEqual(f.current.messages.filter(m => m.type === 'stream.cancel').map(m => m.stream), [2, 4]);
  assert.deepEqual(f.received, []);
});

test('manual relay changes hold new requests and replay each late event once', async t => {
  const f = await fixture(t);
  const old = f.current;
  const pending = f.request(41);
  await until(() => f.read.length === 1);
  const greeting = gate();
  f.beforeHello = async round => { if (round !== old) await greeting.promise; };
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  await until(() => f.rounds.some(round => round !== old && round.hello));
  await f.publish({ type: 'event', event: { type: 'session.summary' } });
  await f.publish({ type: 'response', id: 1, result: 'done' });
  const queued = f.request(42);
  await delay(15);
  assert.equal(f.received.length, 0);
  assert.equal(f.read.length, 1);
  greeting.resolve();
  await until(() => f.connected.length === 2 && f.read.length === 2);
  await pending;
  assert.equal(f.current.path, f.preferred);
  assert.equal(old.closed, true);
  assert.deepEqual(f.current.hello.resume, { token: 'session', received: 0 });
  assert.deepEqual(f.current.requests.map(request => request.id), [2]);
  assert.equal(f.received.filter(message => message.type === 'event').length, 1);
  await f.publish({ type: 'response', id: 2, result: null });
  await queued;
  assert.deepEqual(f.received.filter(message => message.type === 'response').map(message => message.id), [41, 42]);
});

test('moving the control path retires its pending peer and consumes replayed signaling locally', async t => {
  const system = peerSystem();
  const f = await fixture(t, { peers: system, features: ['standby', 'p2p', 'p2p-data'] });
  const old = f.current;
  const closed = { name: 'P2pPunchError', reason: 'closed' };
  const opening = assert.rejects(f.link.openPeerData(), closed);
  await until(() => old.messages.some(m => m.type === 'p2p.offer'));
  const { id } = old.messages.find(m => m.type === 'p2p.offer');
  const greeting = gate();
  f.beforeHello = () => greeting.promise;
  f.preferred = f.connected[0].host.relay.urls[1];
  f.available.push(f.preferred);
  f.link.relayChanged();
  await until(() => f.rounds.some(round => round !== old && round.hello));
  await opening;
  assert.ok(system.peers[0].isClosed);
  await assert.rejects(f.link.openPeerData(), closed);
  await f.publish({ type: 'p2p.answer', id, sdp });
  greeting.resolve();
  await until(() => f.connected.length === 2);
  await until(() => f.current.messages.some(m => m.type === 'ack' && m.received === 1));
  assert.deepEqual(f.received, []);
  assert.deepEqual(system.peers[0].answers, []);
  assert.ok(!f.current.messages.some(m => m.type.startsWith('p2p.')));
});

test('desktop cloud control allows status only and cannot follow a relay change', async t => {
  const f = await fixture(t);
  let ended = 0;
  const events = [];
  const binding = f.link.desktopConnection(f.connected[0].host.id, e => events.push(e), () => { ended++; });
  assert.equal(binding.link.route, 'cloud');
  assert.deepEqual(binding.options.relayTargets, []);
  const raw = JSON.stringify({ type: 'request', id: 1, method: 'remoteDesktop.input', params: {} });
  await assert.rejects(f.link.send(raw), /viewer binding/);
  await assert.rejects(f.link.sendControl(raw), /viewer binding/);
  await assert.rejects(binding.link.request('remoteDesktop.input', {}));
  await assert.rejects(binding.link.request('sessions.list', {}));
  const status = binding.link.request('remoteDesktop.status', {});
  await until(() => f.current.requests.length === 1);
  assert.equal(f.current.requests[0].method, 'remoteDesktop.status');
  await f.publish({ type: 'event', event: { type: 'remoteDesktop.frame', data: 'AA' } });
  await f.publish({ type: 'response', id: 1, result: { enabled: false } });
  assert.deepEqual(await status, { enabled: false });
  assert.deepEqual(events, []);
  assert.deepEqual(f.received, []);
  f.preferred = f.connected[0].host.relay.urls[1];
  f.available.push(f.preferred);
  // Only a relay picked by hand moves the connection under an open desktop.
  f.link.relayChanged(true);
  await until(() => f.connected.length === 2);
  assert.equal(ended, 1);
  assert.ok(binding.options.signal.aborted);
  await assert.rejects(binding.link.request('remoteDesktop.status', {}), /offline/);
});

test('desktop legacy control requires an explicit owner route outside the verified public list', async t => {
  const origin = 'https://owner.invalid';
  const relay = { id: 'a'.repeat(26), urls: [origin], own: { url: origin } };
  const owner = await fixture(t, { relay, available: [origin] });
  const id = owner.connected[0].host.id;
  const desktop = owner.link.desktopConnection(id, () => {}, () => {});
  assert.equal(desktop.link.route, 'ownRelay');
  const call = assert.rejects(desktop.link.request('remoteDesktop.open', { mode: 'view' }), /Viewer busy/);
  await until(() => owner.current.requests.length === 1);
  await owner.publish({ type: 'error', id: 1, error: { code: 'busy', message: 'Viewer busy' } });
  await call;
  await owner.publish({ type: 'relay', relay: null });
  await until(() => desktop.options.signal.aborted);
  await assert.rejects(desktop.link.request('remoteDesktop.status', {}), /offline/);
  desktop.dispose();

  const cloud = await fixture(t, { relay, available: [origin], linkOptions: { getRelayPin: () => 'verified' } });
  const restricted = cloud.link.desktopConnection(cloud.connected[0].host.id, () => {}, () => {});
  assert.equal(restricted.link.route, 'cloud');
  assert.deepEqual(restricted.options.relayTargets, []);
  await assert.rejects(restricted.link.request('remoteDesktop.open', { mode: 'view' }));
  assert.deepEqual(cloud.current.requests, []);
});

test('network recovery moves to faster LAN, keeps the relay and promotes it without redial', async t => {
  // The relay's handshake and pings take 200ms (score 102.5, a gain over LAN of more than 25).
  const f = await clocked(t, { [RELAY_URL]: [200], direct: [0] });
  const relay = f.current;
  f.direct = true;
  const pending = f.request(8);
  await until(() => f.read.length === 1);
  f.link.networkChanged(false);
  await f.until(() => f.connected.length === 2 && f.link.standby?.isStandby);
  assert.equal(f.current.path, 'direct');
  assert.equal(f.current.hello.standby, 'keep');
  assert.equal(relay.closed, false);
  assert.equal(f.read.length, 1);
  const direct = f.current;
  direct.drop();
  await until(() => f.connected.length === 3);
  assert.equal(f.current, relay);
  assert.equal(f.rounds.length, 2);
  assert.equal(relay.messages.some(message => message.type === 'standby.promote'), true);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
  assert.equal(f.read.length, 1);
});

test('moving off an incomplete snapshot rereads it and ignores the old stream', async t => {
  const f = await clocked(t, { [RELAY_URL]: [200], direct: [0] });
  const relay = f.current;
  const pending = f.request(82, 'sessions.snapshot');
  await until(() => f.read.length === 1);
  await f.publish({ type: 'response.stream', id: 1, stream: 2, size: 10 });
  await until(() => f.link.connection.downloads.active.has(2));
  f.direct = true;
  f.link.networkChanged(false);
  await f.until(() => f.connected.length === 2 && f.link.standby?.isStandby);
  assert.deepEqual(f.received, []);
  await until(() => f.read.length === 2);
  assert.equal(f.read[1].method, 'sessions.snapshot');
  await f.publish({ type: 'response', id: f.read[1].id, result: { title: 'fresh' } });
  await pending;
  await relay.send({ type: 'stream.end', stream: 2 });
  await new Promise(setImmediate);
  assert.deepEqual(f.received, [{ type: 'response', id: 82, result: { title: 'fresh' } }]);
});

test('a withdrawn manual choice keeps the allowed standby on return to the foreground', async t => {
  const first = 'https://first.corp.test';
  const other = 'https://other.corp.test';
  const ownRelayAccess = new OwnRelayAccess(origin => origin === other);
  const f = await clocked(t, { direct: [0], [first]: [10], [other]: [10] }, {
    direct: true, available: [first, other], relayPreference: 'prefer:own:' + first,
    relay: { id: 'a'.repeat(26), urls: [], owns: [{ url: first }, { url: other }] },
    linkOptions: { ownRelayAccess },
  });
  await f.until(() => f.link.standby?.isStandby);
  const { current, standby } = f;
  assert.equal(standby.path, other);
  // Count from the established standby, after the initial race against the LAN path.
  const before = f.dialed(other);
  f.link.setForeground(false);
  f.link.setForeground(true);
  await f.pass(0);
  assert.equal(standby.closed, false);
  assert.equal(f.standby, standby);
  assert.equal(f.current, current);
  assert.equal(f.dialed(other), before);
  assert.equal(f.dialed(first), 0);
});

test('a withdrawn standby cannot take over a healthy direct session', async t => {
  const url = 'https://company.example';
  let allowed = true;
  const ownRelayAccess = new OwnRelayAccess(() => allowed);
  const f = await fixture(t, { direct: true, available: [url],
    relay: { id: 'a'.repeat(26), urls: [], own: { url } }, linkOptions: { ownRelayAccess } });
  await until(() => f.link.standby?.isStandby);
  const { current, standby } = f;
  allowed = false;
  assert.equal(await f.link.move(f.link.connection, f.link.standby, true), false);
  assert.equal(standby.messages.some(item => item.type === 'standby.promote'), false);
  assert.ok(standby.closed);
  assert.equal(f.current, current);
  assert.equal(current.closed, false);
});

test('an initially direct session joins a relay standby and resumes on it after loss', async t => {
  const f = await fixture(t, { direct: true, handshakeDelay: { [RELAY_URL]: 100 } });
  await until(() => f.link.standby?.isStandby);
  assert.equal(f.current.path, 'direct');
  const standby = f.standby;
  assert.equal(standby.hello.standby, 'join');
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  await f.publish({ type: 'event', event: { type: 'session.summary' } });
  await until(() => f.received.length === 1);
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(f.current, standby);
  assert.equal(standby.messages.find(message => message.type === 'standby.promote').received, 1);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
  assert.equal(f.received.length, 2);
});

test('a standby takes over unread queries without repeating connection actions', async t => {
  const f = await fixture(t, { direct: true, handshakeDelay: { [RELAY_URL]: 100 },
    skipRequest: round => round.path === 'direct' });
  await until(() => f.link.standby?.isStandby);
  const standby = f.standby;
  const action = f.request(1, 'roles.save').catch(error => error.message);
  const query = f.request(2, 'roles.list');
  await until(() => f.current.requests.length === 2);
  f.current.drop();
  await until(() => standby.requests.some(r => r.method === 'roles.list'));
  assert.equal(f.current, standby);
  assert.deepEqual(standby.requests.map(r => r.method), ['roles.list']);
  await f.publish({ type: 'response', id: standby.requests[0].id, result: {} });
  await query;
  assert.equal(await action, 'Request cancelled');
});

test('a host without resume keeps its healthy session when the relay preference changes', async t => {
  const f = await fixture(t, { protocol: 1, features: [] });
  const old = f.current;
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  f.link.networkChanged(false);
  await delay(40);
  assert.equal(f.current, old);
  assert.equal(f.rounds.length, 1);
  assert.equal(old.messages.some(message => message.type === 'ping'), false);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('composite stability scoring applies 150ms sweet spot, jitter, fixed-step failures, cooldowns, and hysteresis', () => {
  assert.equal(SWEET_SPOT_RTT_MS, 150);
  assert.equal(SWEET_SPOT_SLOPE, 0.35);
  assert.equal(effectiveRtt(0), 0);
  assert.ok(Math.abs(effectiveRtt(35) - 12.25) < 1e-6);
  assert.ok(Math.abs(effectiveRtt(100) - 35) < 1e-6);
  assert.ok(Math.abs(effectiveRtt(150) - 52.5) < 1e-6);
  assert.ok(Math.abs(effectiveRtt(151) - 53.5) < 1e-6);
  assert.ok(Math.abs(effectiveRtt(250) - 152.5) < 1e-6);

  assert.equal(JITTER_THRESHOLD_MS, 80);
  assert.equal(JITTER_WEIGHT, 0.5);
  assert.equal(MAX_JITTER_PENALTY_MS, 300);
  assert.equal(jitterPenalty([]), 0);
  assert.equal(jitterPenalty([40]), 0);
  assert.equal(jitterPenalty([20, 30, 30, 40, 110]), 0);
  assert.ok(Math.abs(jitterPenalty([20, 30, 30, 40, 190]) - 40) < 1e-6);
  assert.equal(jitterPenalty([20, 20, 20, 20, 900]), 300);

  assert.equal(FAILURE_BASE_PENALTY_MS, 120);
  assert.equal(MAX_FAILURE_DOUBLINGS, 3);
  assert.equal(failurePenalty(0), 0);
  assert.equal(failurePenalty(1), 120);
  assert.equal(failurePenalty(2), 240);
  assert.equal(failurePenalty(3), 480);
  assert.equal(failurePenalty(4), 480);

  // Cooldown lifecycle: 90s single drop, 15m repeated failure (>= 2 within 10m), retained past 10m window.
  let clock = 1000000;
  const times = new PathTimes(() => clock);
  assert.equal(times.recentFailureCount('relay sh'), 0);
  assert.equal(times.isCoolingDown('relay sh'), false);
  assert.equal(times.isRepeatedFailureCoolingDown('relay sh'), false);

  times.failed('relay sh');
  assert.equal(times.recentFailureCount('relay sh'), 1);
  assert.equal(times.isCoolingDown('relay sh'), true);
  assert.equal(times.isRepeatedFailureCoolingDown('relay sh'), false);
  clock += RECENT_DROP_COOLDOWN_MS - 1;
  assert.equal(times.isCoolingDown('relay sh'), true);
  clock += 1;
  assert.equal(times.isCoolingDown('relay sh'), false);
  assert.equal(times.recentFailureCount('relay sh'), 1);

  // Second failure 8m later starts full 15m cooldown.
  clock = 1000000 + 8 * 60000;
  times.failed('relay sh');
  assert.equal(times.recentFailureCount('relay sh'), 2);
  assert.equal(times.isCoolingDown('relay sh'), true);
  assert.equal(times.isRepeatedFailureCoolingDown('relay sh'), true);

  // 12m after second failure: 10m window expired (count === 0), 15m cooldown stays active.
  clock += 12 * 60000;
  assert.equal(times.recentFailureCount('relay sh'), 0);
  assert.equal(times.isRepeatedFailureCoolingDown('relay sh'), true);
  assert.equal(times.isCoolingDown('relay sh'), true);

  // Exactly 15m after second failure: cooldown expires.
  clock = 1000000 + 8 * 60000 + REPEATED_FAILURE_COOLDOWN_MS;
  assert.equal(times.isRepeatedFailureCoolingDown('relay sh'), false);
  assert.equal(times.isCoolingDown('relay sh'), false);

  // Failures > 10m apart only trigger the 90s cooldown, not 15m repeated cooldown.
  times.failed('relay bj');
  clock += FAILURE_WINDOW_MS + 1000;
  times.failed('relay bj');
  assert.equal(times.recentFailureCount('relay bj'), 1);
  assert.equal(times.isRepeatedFailureCoolingDown('relay bj'), false);
  assert.equal(times.isCoolingDown('relay bj'), true);
  clock += RECENT_DROP_COOLDOWN_MS;
  assert.equal(times.isCoolingDown('relay bj'), false);

  // Composite score: penaltyMs, jitter, failures, direct margin, and MIN_MOVE_GAIN hysteresis.
  assert.equal(NO_RELAY_MARGIN, 1.2);
  assert.equal(MOVE_RATIO, 0.7);
  assert.equal(MIN_MOVE_GAIN, 25);
  for (const ms of [35, 35, 35, 35, 35]) times.sample('relay hot', ms);
  for (const ms of [140, 140, 140, 140, 140]) times.sample('relay overseas', ms);
  for (const ms of [30, 30, 30, 30, 210]) times.sample('relay jittery', ms);
  times.sample('direct lan', 100);

  const hot = { key: 'relay hot', relay: true };
  const hotLoaded = { key: 'relay hot', relay: true, penaltyMs: 150 };
  const overseas = { key: 'relay overseas', relay: true };
  const jittery = { key: 'relay jittery', relay: true };
  const lan = { key: 'direct lan', relay: false, penaltyMs: 400 };

  assert.ok(Math.abs(times.score(hot) - 12.25) < 1e-6);
  assert.ok(Math.abs(times.score(hotLoaded) - 162.25) < 1e-6);
  assert.ok(Math.abs(times.score(overseas) - 49) < 1e-6);
  assert.ok(Math.abs(times.score(jittery) - 60.5) < 1e-6);
  assert.ok(Math.abs(times.score(lan) - (effectiveRtt(100) / NO_RELAY_MARGIN)) < 1e-6);

  // Single failure on 35ms hot relay (+120 => 132.25) pushes it behind healthy 140ms overseas (49.0).
  times.failed('relay hot');
  assert.deepEqual(rankPaths([hot, overseas], times).map(p => p.key), ['relay overseas', 'relay hot']);
  assert.equal(shouldMove(hot, overseas, times, false), true);

  // After failure window expires, penaltyMs=150 still moves off hot onto healthy overseas.
  clock += FAILURE_WINDOW_MS + 1;
  assert.equal(shouldMove(hotLoaded, overseas, times, false), true);

  // Hysteresis requires BOTH toScore <= fromScore * 0.7 AND (fromScore - toScore) >= 25.
  times.sample('relay a', 100); // 35.0
  times.sample('relay b', 40); // 14.0 -> ratio 0.4 <= 0.7, gain 21 < 25 -> do NOT move
  times.sample('relay c', 10); // 3.5 -> ratio 0.1 <= 0.7, gain 31.5 >= 25 -> move
  const a = { key: 'relay a', relay: true };
  const b = { key: 'relay b', relay: true };
  const c = { key: 'relay c', relay: true };
  const unknown = { key: 'relay unknown', relay: true };
  assert.equal(shouldMove(a, a, times, true), false);
  assert.equal(shouldMove(a, b, times, false), false);
  assert.equal(shouldMove(a, b, times, true), true);
  assert.equal(shouldMove(a, c, times, false), true);
  assert.equal(shouldMove(a, unknown, times, false), false);
  assert.equal(shouldMove(unknown, b, times, false), true);
});

test('failed welcome on a relay-to-direct move reclaims the old connection and replays its frozen cursor', async t => {
  const f = await clocked(t, { [RELAY_URL]: [200], direct: [0] });
  const old = f.current;
  const greeting = gate();
  f.direct = true;
  f.beforeHello = async round => { if (round.path === 'direct') await greeting.promise; };
  f.beforeWelcome = async round => { if (round.path === 'direct') throw new Error('Lost welcome'); };
  const pending = f.request(7);
  await until(() => f.read.length === 1);
  f.link.networkChanged(false);
  await f.until(() => f.rounds.some(round => round.path === 'direct' && round.hello));
  await f.publish({ type: 'response', id: 1, result: 'finished' });
  const queued = f.request(8);
  greeting.resolve();
  await until(() => f.connected.length === 2 && f.read.length === 2);
  assert.equal(f.current, old);
  assert.equal(old.closed, false);
  assert.equal(old.messages.filter(message => message.type === 'standby.promote').length, 1);
  assert.equal(f.received.length, 1);
  assert.equal(f.read.filter(message => message.id === 1).length, 1);
  await pending;
  await f.publish({ type: 'response', id: 2, result: null });
  await queued;
});

test('a target closed just after welcome is never published as connected', async t => {
  const original = HostConnection.prototype.connectPrepared;
  t.after(() => { HostConnection.prototype.connectPrepared = original; });
  HostConnection.prototype.connectPrepared = async function (options) {
    const host = await original.call(this, options);
    if (this.pathKey === 'relay https://hk.yuyu-code-relay.anzhiyu.com') this.disconnect(new Error('Lost after welcome'));
    return host;
  };
  const f = await fixture(t);
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  await until(() => f.connected.length === 2);
  assert.equal(f.connected.some(item => item.host.lastRelay === f.preferred), false);
  assert.equal(f.current.closed, false);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('a reclaimed connection closed just after welcome goes through reconnect before publication', async t => {
  const original = HostConnection.prototype.promote;
  t.after(() => { HostConnection.prototype.promote = original; });
  HostConnection.prototype.promote = async function (...args) {
    const host = await original.apply(this, args);
    this.disconnect(new Error('Reclaim path lost'));
    return host;
  };
  const f = await clocked(t, { [RELAY_URL]: [200], direct: [0] });
  const old = f.current;
  f.direct = true;
  f.beforeWelcome = async round => {
    if (round.path === 'direct') { f.direct = false; throw new Error('Lost welcome'); }
  };
  f.link.networkChanged(false);
  await f.until(() => f.connected.length === 2);
  assert.equal(old.closed, true);
  assert.notEqual(f.current, old);
  assert.equal(f.states.includes('reconnecting'), true);
  assert.equal(f.current.closed, false);
});

test('address and relay messages validate and persist metadata used by the next connection', async t => {
  const f = await fixture(t);
  const nextAddress = { host: '192.168.2.9', port: 4321 };
  const newRelay = { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb', urls: ['https://hk.yuyu-code-relay.anzhiyu.com'] };
  f.link.setForeground(false);
  await f.publish({ type: 'addresses', addresses: [nextAddress, { host: 'bad/path', port: 80 }, { host: 'bad', port: 0 }] });
  await f.publish({ type: 'relay', relay: newRelay });
  await until(() => f.connected.length === 3);
  assert.deepEqual(f.connected.at(-1).host.addresses, [nextAddress]);
  assert.deepEqual(f.connected.at(-1).host.relay, newRelay);
  assert.equal(f.connected.at(-1).host.lastRelay, RELAY_URL);
  assert.equal(f.connected.at(-1).host.lastRelayOwn, false);
  assert.equal(f.connected.slice(1).every(item => item.resumed), true);
  await f.publish({ type: 'relay', relay: { id: 'invalid', urls: ['https://evil.example'] } });
  await delay(10);
  assert.equal(f.connected.length, 3);
  assert.deepEqual(f.link.host.relay, newRelay);
  f.available = [newRelay.urls[0]];
  f.direct = true;
  const before = f.dials.length;
  f.current.drop();
  f.link.setForeground(true);
  await until(() => f.connected.length === 4);
  assert.equal(f.dials.slice(before).some(item => item.host === nextAddress.host && item.port === nextAddress.port), true);
  assert.equal(f.dials.slice(before).some(item => item.host === '192.168.1.2'), false);
});

test('empty address updates retain a live forwarded address and relay null clears its routes', async t => {
  const f = await fixture(t, { direct: true, available: [] });
  f.link.setForeground(false);
  await f.publish({ type: 'addresses', addresses: [] });
  await f.publish({ type: 'relay', relay: null });
  await until(() => f.connected.length === 3);
  assert.deepEqual(f.link.host.addresses, [{ host: '192.168.1.2', port: 1234 }]);
  assert.equal(f.link.host.relay, undefined);
  assert.equal(f.link.host.lastRelay, undefined);
});

test('standby joining tries the next permitted relay after the first dial or hello fails', async t => {
  for (const helloFails of [false, true]) {
    const origins = [RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com'];
    const f = await fixture(t, { direct: true, available: origins,
      denied: helloFails ? [] : [RELAY_URL], handshakeDelay: { [RELAY_URL]: 100, [origins[1]]: 100 },
      beforeHello: async (round, hello) => {
        if (helloFails && round.path === RELAY_URL && hello.standby === 'join') throw new Error('Join refused');
      },
    });
    await until(() => f.link.standby?.isStandby);
    assert.equal(f.current.path, 'direct');
    assert.equal(f.standby.path, origins[1]);
    assert.equal(f.dials.some(item => item.origin === origins[0]), true);
    f.link.close();
  }
});

test('unread writes get fresh wire ids after a path move while read writes remain pending once', async t => {
  const f = await fixture(t);
  const old = f.current;
  f.skipRequest = (round, message) => round === old && message.id === 2;
  const one = f.request(51);
  const two = f.request(52, 'sessions.queue');
  await until(() => old.requests.length === 2);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  await until(() => f.connected.length === 2 && f.current.requests.length === 1);
  assert.deepEqual(f.current.requests.map(message => message.id), [3]);
  assert.deepEqual(f.read.map(message => message.id), [1, 3]);
  await f.publish({ type: 'response', id: 1, result: null });
  await f.publish({ type: 'response', id: 3, result: null });
  await Promise.all([one, two]);
  assert.deepEqual(f.received.map(message => message.id), [51, 52]);
});

test('a stalled candidate hello times out and reclaims the healthy path with queued requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  const old = f.current;
  const greeting = gate();
  f.beforeHello = async round => { if (round !== old) await greeting.promise; };
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  t.mock.timers.tick(0);
  await until(() => f.rounds.some(round => round !== old && round.hello));
  const pending = f.request(1);
  t.mock.timers.tick(10001);
  await until(() => f.connected.length === 2 && f.read.length === 1);
  assert.equal(f.current, old);
  assert.equal(old.closed, false);
  assert.equal(f.rounds[1].closed, true);
  greeting.resolve();
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('closing during a move rejects queued work and ignores a late welcome', async t => {
  const f = await fixture(t);
  const old = f.current;
  const greeting = gate();
  f.beforeHello = async round => { if (round !== old) await greeting.promise; };
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  await until(() => f.rounds.some(round => round !== old && round.hello));
  const rejected = assert.rejects(f.request(1), /offline|host_restarted/);
  f.link.close();
  greeting.resolve();
  await rejected;
  await delay(30);
  assert.equal(f.connected.length, 1);
  assert.equal(f.rounds.every(round => round.closed), true);
});

test('a relay preference change waits for the active upload before sending the resume hello', async t => {
  const f = await fixture(t);
  const old = f.current;
  const upload = gate();
  f.onMessage = async (round, message) => {
    if (round === old && message.type === 'stream.open') await upload.promise;
  };
  const pending = f.link.send(JSON.stringify({ type: 'request', id: 1, method: 'attachments.add',
    params: { source: { bytes: null } } }), new Uint8Array([1, 2, 3]));
  await until(() => old.messages.some(message => message.type === 'stream.open'));
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.relayChanged();
  await delay(20);
  assert.equal(f.rounds.length, 1);
  upload.resolve();
  await until(() => f.connected.length === 2);
  assert.equal(old.messages.some(message => message.type === 'stream.end'), true);
  assert.equal(old.requests.length, 1);
  assert.equal(f.current.requests.length, 0);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('background network changes wait for foreground and hosts without standby never join one', async t => {
  const f = await fixture(t, { features: [] });
  f.link.setForeground(false);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  f.link.networkChanged(false);
  f.link.relayChanged();
  await delay(20);
  assert.equal(f.rounds.length, 1);
  f.link.setForeground(true);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, f.preferred);
  assert.equal(f.current.hello.standby, undefined);
  assert.equal(f.rounds.some(round => round.hello?.standby === 'join'), false);
});

test('legacy credentials are confined to the fixed main relay, including refusal refreshes and explicit pins', async () => {
  const pin = encodeBase64Url(new Uint8Array(32));
  const regional = 'https://hk.yuyu-code-relay.anzhiyu.com';
  for (const route of [
    { urls: [RELAY_URL], expected: 'main' },
    { urls: [regional], expected: 'regional' },
    { urls: [RELAY_URL], resolved: ['https://192.0.2.12:7443'], expected: 'regional' },
    { urls: [RELAY_URL], pin, expected: null },
    { urls: [], own: { url: RELAY_URL, pin }, expected: null },
    { urls: [], own: { url: 'https://owner.example', pin }, expected: null },
  ]) {
    const asked = [];
    const sent = [];
    const connection = new HostConnection({
      async dialRelay(_url, _id, token) {
        sent.push(token);
        throw new HostClosedError('forbidden');
      },
    }, {
      appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
      getMainRelayToken: async refused => { asked.push('main'); return refused ? 'main-fresh' : 'main-first'; },
      getRelayToken: async refused => { asked.push('regional'); return refused ? 'regional-fresh' : 'regional-first'; },
      getRelayPin: origin => origin === 'https://192.0.2.12:7443' ? pin : null,
      resolveRelayEndpoints: route.resolved === undefined ? undefined : () => route.resolved,
    }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
    const host = { addresses: [], relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', ...route } };
    for (const candidate of connection.routes(host, false)) await assert.rejects(candidate.dial());
    assert.deepEqual(asked, route.expected === null ? [] : [route.expected, route.expected]);
    assert.deepEqual(sent, route.expected === null ? [null] : [`${route.expected}-first`, `${route.expected}-fresh`]);
  }
});

test('region updates compare a live relay after the iOS delay and coalesce notifications', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.preferred = f.available[1];
  const before = f.dials.length;
  f.link.relayRegionsChanged();
  f.link.relayRegionsChanged();
  t.mock.timers.tick(2999);
  await delay(5);
  assert.equal(f.dials.length, before);
  t.mock.timers.tick(1);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, f.preferred);
  assert.equal(f.dials.filter(item => item.origin === f.preferred).length, 1);
});

test('drain on the current preferred relay moves even to a slower relay while backgrounded', async t => {
  const f = await fixture(t);
  const old = f.current;
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  f.preferred = RELAY_URL;
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  f.handshakeDelay[f.available[1]] = 100;
  f.link.setForeground(false);
  old.drain();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, 'https://hk.yuyu-code-relay.anzhiyu.com');
  assert.equal(old.closed, true);
  assert.equal(f.read.length, 1);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('standby drain replaces only that origin and preserves direct traffic and later standbys', async t => {
  const f = await fixture(t, { direct: true, handshakeDelay: { [RELAY_URL]: 100 } });
  await until(() => f.link.standby?.isStandby);
  const direct = f.current;
  const old = f.standby;
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  f.available.push('https://hk.yuyu-code-relay.anzhiyu.com');
  old.drain();
  await until(() => f.link.standby?.isStandby && f.standby !== old);
  assert.equal(f.standby.path, 'https://hk.yuyu-code-relay.anzhiyu.com');
  assert.equal(old.closed, true);
  assert.equal(f.current, direct);
  assert.equal(direct.closed, false);
  old.drain();
  f.link.relayDrained('https://unrelated.yuyu-code-relay.anzhiyu.com');
  f.link.relayRegionsChanged();
  await delay(15);
  assert.equal(f.standby.closed, false);
  assert.equal(f.connected.length, 1);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('a draining relay reconnects with its cursor when no other path opens', async t => {
  const f = await fixture(t);
  const old = f.current;
  const pending = f.request(1);
  await until(() => f.read.length === 1);
  await f.publish({ type: 'event', event: { type: 'session.summary' } });
  await until(() => f.received.length === 1);
  old.drain();
  await until(() => f.connected.length === 2);
  assert.equal(old.closed, true);
  assert.deepEqual(f.current.hello.resume, { token: 'session', received: 1 });
  assert.equal(f.read.length, 1);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
});

test('relay comparison keeps the first joined relay and skips later dials after success', async t => {
  const f = await fixture(t);
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const sh = 'https://sh.yuyu-code-relay.anzhiyu.com';
  f.available.push(hk, sh);
  f.preferred = hk;
  f.link.relayChanged();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, hk);
  assert.equal(f.dials.some(item => item.origin === sh), false);
});

test('a failed relay dial immediately starts the next comparison candidate', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const sh = 'https://sh.yuyu-code-relay.anzhiyu.com';
  f.available.push(hk, sh);
  f.denied.push(hk);
  f.current.drain();
  t.mock.timers.tick(0);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, sh);
  assert.deepEqual(f.dials.filter(item => item.origin).map(item => item.origin), [RELAY_URL, hk, sh]);
  assert.equal(Date.now(), 100000);
});

test('a pending relay starts its fallback after two seconds and a late loser is closed before Noise', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const sh = 'https://sh.yuyu-code-relay.anzhiyu.com';
  const held = gate();
  f.available.push(hk, sh);
  f.beforeRelayDial = async origin => { if (origin === hk) await held.promise; };
  f.current.drain();
  t.mock.timers.tick(0);
  await until(() => f.dials.some(item => item.origin === hk));
  t.mock.timers.tick(1999);
  await delay(5);
  assert.equal(f.dials.some(item => item.origin === sh), false);
  t.mock.timers.tick(1);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, sh);
  held.resolve();
  await until(() => f.rounds.some(round => round.path === hk && round.closed));
  assert.equal(f.rounds.find(round => round.path === hk).hello, undefined);
});

async function pendingRelayComparison(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  const old = f.current;
  const connection = f.link.connection;
  // Finish the handshake check so only the network probe can be waiting for a pong.
  await connection.pathChecked();
  f.onPing = () => {};
  const held = gate();
  f.available.push(HK, SH);
  f.beforeRelayDial = async origin => { if (origin !== RELAY_URL) await held.promise; };
  f.link.networkChanged(false);
  t.mock.timers.tick(0);
  await until(() => f.dials.filter(item => item.origin).length === 2);
  await until(() => connection.isPingPending);
  return { f, old, connection, held };
}

test('relay comparison has one four-second deadline and cancellation closes late transports', async t => {
  const { f, old, connection, held } = await pendingRelayComparison(t);
  await old.send({ type: 'pong' });
  // A completed write and a candidate dial can both precede the old connection reading the pong.
  await until(() => !connection.isPingPending);
  t.mock.timers.tick(1999);
  assert.equal(f.dials.filter(item => item.origin).length, 2);
  t.mock.timers.tick(1);
  await until(() => f.dials.filter(item => item.origin).length === 3);
  t.mock.timers.tick(1999);
  await new Promise(setImmediate);
  assert.equal(f.link.comparing, true);
  t.mock.timers.tick(1);
  await until(() => !f.link.comparing);
  assert.equal(f.current, old);
  assert.equal(old.closed, false);
  held.resolve();
  await until(() => f.rounds.length === 3 && f.rounds.slice(1).every(round => round.closed));
  assert.equal(f.rounds.slice(1).every(round => round.hello === undefined), true);
});

test('an unanswered network probe closes the old relay before comparison expires', async t => {
  const { f, old, connection, held } = await pendingRelayComparison(t);
  t.mock.timers.tick(2999);
  assert.equal(f.link.comparing, true);
  assert.equal(old.closed, false);
  t.mock.timers.tick(1);
  assert.equal(connection.failure?.message, 'Host heartbeat timed out');
  assert.equal(old.closed, true);
  held.resolve();
});

test('cold start prepares relay token BEFORE resolving targets so regional and pinned nodes are dialed first', async t => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const pinnedOrigin = 'https://203.0.113.88:34945';
  const pin = encodeBase64Url(new Uint8Array(32));
  let hasToken = false;
  const order = [];
  const attempts = [];
  const dialed = [];
  const hostRelay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL] };

  const link = new HostLink({
    async dialDirect() { throw new Error('No LAN'); },
    async dialRelay(origin, _hostId, token, _onDrain, expectedPin) {
      dialed.push({ origin, token, expectedPin });
      if (token === 'scoped-token-1') {
        throw new HostClosedError('forbidden');
      }
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      let frameHandler;
      let channel;
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void channel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: ['standby'], resume: 'tok',
                      host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                      addresses: [], relay: hostRelay,
                    },
                  });
                }
              },
              end() {},
            });
            frameHandler(reply);
          } else {
            await channel.receive(frame);
          }
        },
      };
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => true,
    getRelayPin: origin => origin === pinnedOrigin ? pin : null,
    prepareRelayToken: async refused => {
      order.push(`token:${refused ?? ''}`);
      hasToken = true;
      return refused === 'scoped-token-1' ? 'scoped-token-2' : 'scoped-token-1';
    },
    resolveRelayTargets: (_relay, opts) => {
      order.push(`resolve:${hasToken}:${opts.lastRelay ?? ''}`);
      return hasToken
        ? [{ origin: pinnedOrigin, pin, sendsToken: true }, { origin: RELAY_URL, pin: null, sendsToken: true }]
        : [{ origin: RELAY_URL, pin: null, sendsToken: true }];
    },
    onRelayAttempted: (origin, outcome) => attempts.push([origin, outcome]),
  }, {
    onState() {},
    onReceive() {},
    onConnected(host) { connected = host; },
  });
  let connected = null;
  t.after(() => link.close());
  link.start({ id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: [], relay: hostRelay, lastRelay: pinnedOrigin }, key);
  await until(() => connected !== null);
  // Token MUST be fetched before resolveRelayTargets runs so pinned node is tried first on attempt 1!
  assert.equal(order[0], 'token:');
  assert.equal(order[1], `resolve:true:${pinnedOrigin}`);
  assert.equal(connected.lastRelay, pinnedOrigin);
  // First 4403 refreshed the token once and re-dialed with scoped-token-2, never passing expectedPin for official pin.
  assert.equal(dialed[0].origin, pinnedOrigin);
  assert.equal(dialed[0].token, 'scoped-token-1');
  assert.equal(dialed[0].expectedPin, undefined);
  assert.equal(dialed.some(d => d.origin === pinnedOrigin && d.token === 'scoped-token-2'), true);
  assert.equal(attempts.some(([origin, outcome]) => origin === pinnedOrigin && outcome === 'joined'), true);
});

test('connecting over relay automatically schedules comparison after 3 seconds and migrates to faster LAN', async t => {
  const f = await clocked(t, { [RELAY_URL]: [120], direct: [0] });
  await f.settled();
  assert.equal(f.current.path, RELAY_URL);
  f.direct = true;
  // No manual networkChanged or relayRegionsChanged call: HostLink.connected() schedules compareSoon(3000).
  // The ping that checks the handshake has taken 120 ms of that.
  await f.pass(2879);
  assert.equal(f.connected.length, 1);
  assert.equal(f.current.path, RELAY_URL);
  await f.pass(1);
  assert.equal(f.connected.length, 2);
  assert.equal(f.current.path, 'direct');
});

test('a slow ping is followed by another at once, and only two in a row compare the paths', async t => {
  const f = await timed(t, { [RELAY_URL]: [40], [HK]: [45] });
  await f.pass(3000);
  assert.equal(f.dialed(HK), 1);
  const idle = async (...trips) => {
    f.trips[RELAY_URL] = trips;
    const count = f.pings.length;
    t.mock.timers.tick(10000);
    await until(() => f.pings.length > count);
    // The answer to the ping, then that to the one it may have been followed by.
    await f.settled();
    await f.settled();
    await f.pass(0);
  };
  // Past the time after a comparison in which slow pings ask for no other.
  for (let i = 0; i < 13; i++) await idle(40);

  const due = Date.now() + 10000;
  await idle(600, 41);
  assert.equal(f.dialed(HK), 1);
  assert.deepEqual(f.pings.slice(-2).map(ping => ping.at - due), [0, 600]);

  await idle(600, 500);
  assert.equal(f.dialed(HK), 2);
  assert.equal(f.current.path, HK);
});

test('a path that lost by its last handshake alone is tried once more, and no other', async t => {
  const lan = f => f.dials.filter(item => item.host !== undefined).length;
  await t.test('relay', async t => {
    const f = await timed(t, { [RELAY_URL]: [200], [HK]: [600, 40], [SH]: [40] }, NO_IDLE_PINGS);
    await f.pass(3000);
    assert.equal(f.current.path, RELAY_URL);
    f.available = [RELAY_URL, SH, HK];
    await f.pass(9999);
    assert.equal(f.dialed(HK), 1);
    await f.pass(1);
    assert.equal(f.current.path, HK);
    assert.equal(f.dialed(SH), 0);
    assert.equal(lan(f), 1);
  });
  await t.test('direct address', async t => {
    const f = await timed(t, { [RELAY_URL]: [200], direct: [600, 40], [HK]: [40] }, NO_IDLE_PINGS);
    f.available = [RELAY_URL];
    f.direct = true;
    await f.pass(3000);
    assert.equal(f.current.path, RELAY_URL);
    f.available = [RELAY_URL, HK];
    await f.pass(10000);
    assert.equal(f.current.path, 'direct');
    assert.equal(f.dialed(HK), 0);
  });
});

test('a relay that is slow twice is left at that', async t => {
  const f = await timed(t, { [RELAY_URL]: [200], [HK]: [600, 650] }, NO_IDLE_PINGS);
  await f.pass(3000);
  await f.pass(10000);
  assert.equal(f.dialed(HK), 2);
  await f.pass(300000);
  assert.equal(f.dialed(HK), 2);
  assert.equal(f.current.path, RELAY_URL);
});

test('a session stays where only its handshake was held up, and leaves where its ping is slow too', async t => {
  for (const [ping, path] of [[40, RELAY_URL], [400, HK]]) await t.test(`${ping} ms`, async t => {
    const f = await timed(t, { [RELAY_URL]: [3000, ping], [HK]: [45] }, NO_IDLE_PINGS);
    await f.pass(3000);
    assert.equal(f.dialed(HK), 1);
    assert.equal(f.current.path, path);
  });
});

test('a comparison waits for the check of the handshake, unless the relay drains', async t => {
  await t.test('asked', async t => {
    const f = await timed(t, { [RELAY_URL]: [3000, null], [HK]: [45] }, NO_IDLE_PINGS);
    f.link.relayChanged();
    t.mock.timers.tick(0);
    await f.settled();
    assert.equal(f.dialed(HK), 0);
    t.mock.timers.tick(40);
    await f.current.send({ type: 'pong' });
    await f.pass(0);
    assert.equal(f.dialed(HK), 1);
    assert.equal(f.current.path, RELAY_URL);
  });
  await t.test('draining', async t => {
    const f = await timed(t, { [RELAY_URL]: [3000, null], direct: [45] }, NO_IDLE_PINGS);
    f.available = [RELAY_URL];
    f.direct = true;
    f.current.drain();
    await f.pass(0);
    assert.equal(f.current.path, 'direct');
    // Nothing is found of the relay any more, though its connection stays as the standby.
    assert.notEqual(f.link.standby, null);
    t.mock.timers.tick(3000);
    assert.equal(f.link.times.rtt(`relay ${RELAY_URL}`), undefined);
  });
  await t.test('draining while one waits', async t => {
    const f = await timed(t, { [RELAY_URL]: [100, null], [HK]: [300] }, NO_IDLE_PINGS);
    f.link.relayChanged();
    t.mock.timers.tick(0);
    await f.settled();
    assert.equal(f.dialed(HK), 0);
    f.current.drain();
    t.mock.timers.tick(50);
    await f.current.send({ type: 'pong' });
    await until(() => !f.link.comparing);
    await f.pass(0);
    assert.equal(f.dialed(HK), 1);
    assert.equal(f.current.path, HK);
  });
});

test('link pairing with hanging LAN address starts relay after 250ms head start and cancels LAN socket', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const secret = crypto.randomBytes(32);
  const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IKpsk1', staticKey: hostKey, psk: secret });
  let lanAborted = false;
  let relayDialed = false;
  let frameHandler;
  let hostChannel;
  const connection = new HostConnection({
    dialDirect(_host, _port, opts) {
      return new Promise(() => {
        opts?.signal?.onCancel(() => { lanAborted = true; });
      });
    },
    async dialRelay() {
      relayDialed = true;
      return {
        onFrame(h) { frameHandler = h; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            hostChannel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void hostChannel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: [],
                      host: { name: 'Desktop', platform: 'linux', version: '1' },
                      device: { id: 'phone' }, addresses: [],
                    },
                  });
                }
              },
              end() {},
            });
            frameHandler(reply);
          } else {
            await hostChannel.receive(frame);
          }
        },
      };
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    getRelayToken: async () => 'pair-token',
  }, {
    onReceive() {},
    onDisconnect() {},
    onVerificationCode() { connection.confirmPairing(true); },
  });
  t.after(() => connection.disconnect());
  const pairing = connection.pair({
    version: 2, hostKey: hostKey.publicKey, secret,
    addresses: [{ host: '192.168.1.99', port: 47821 }],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL] },
  }, deviceKey);
  t.mock.timers.tick(249);
  await delay(5);
  assert.equal(relayDialed, false);
  t.mock.timers.tick(1);
  const host = await pairing;
  assert.equal(relayDialed, true);
  assert.equal(host.route, 'relay');
  assert.equal(lanAborted, true);
});

test('manual relay switch to a slower node is not cancelled by faster non-preferred fallbacks at 2s', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'], now: 100000 });
  const sh = 'https://sh.yuyu-code-relay.anzhiyu.com';
  const bj = 'https://bj.yuyu-code-relay.anzhiyu.com';
  const f = await fixture(t);
  assert.equal(f.current.path, RELAY_URL);
  f.available.push(sh, bj);
  const shHeld = gate();
  f.beforeRelayDial = async origin => {
    if (origin === sh) await shHeld.promise;
  };
  f.preferred = sh;
  f.link.relayChanged();
  t.mock.timers.tick(0);
  await until(() => f.dials.some(item => item.origin === sh));
  // Advance past the 2-second stagger; Beijing must NOT be dialed to cancel the user's explicit choice.
  t.mock.timers.tick(2500);
  await delay(5);
  assert.equal(f.dials.some(item => item.origin === bj), false);
  shHeld.resolve();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, sh);
});

test('unrelated global relay preference does not freeze host optimization or churn healthy standby', async t => {
  await t.test('a slow relay is left for a faster one', async t => {
    // The global preference names the relay of another computer, which this host does not have.
    const f = await clocked(t, { [RELAY_URL]: [120], [HK]: [0] });
    assert.equal(f.current.path, RELAY_URL);
    f.available.push(HK);
    f.preferred = 'https://computer-b-own.example';
    f.link.relayChanged();
    await f.pass(0);
    assert.equal(f.connected.length, 2);
    assert.equal(f.current.path, HK);
  });
  await t.test('a healthy standby stays unless the host prefers another relay', async t => {
    const f = await clocked(t, { direct: [0], [RELAY_URL]: [100], [HK]: [100] }, { direct: true });
    await f.until(() => f.link.standby?.isStandby);
    const initialStandby = f.standby;
    const dialsBefore = f.dials.length;
    // Neither a relay the host does not have nor the one the standby is on rotates it.
    for (const preferred of ['https://computer-b-own.example', RELAY_URL]) {
      f.preferred = preferred;
      f.link.relayChanged();
      await f.pass(0);
      assert.equal(f.standby, initialStandby);
      assert.equal(initialStandby.closed, false);
      assert.equal(f.dials.length, dialsBefore);
    }

    f.available.push(HK);
    f.preferred = HK;
    f.link.relayChanged();
    await f.pass(0);
    await f.until(() => f.link.standby?.isStandby && f.standby !== initialStandby);
    assert.equal(initialStandby.closed, true);
    assert.equal(f.standby.path, HK);
    assert.equal(f.current.path, 'direct');
  });
});

test('per-host relayPreference (own / official / auto) steers dual-relay routing cleanly', async t => {
  const ownUrl = 'https://own.example';
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const f = await clocked(t, { [ownUrl]: [80], [RELAY_URL]: [5], [hk]: [0] });
  // Attach own relay to host via relay.own channel message.
  await f.publish({ type: 'relay.own', own: { url: ownUrl } });
  await until(() => f.connected.length === 2);
  f.available.push(ownUrl, hk);

  // Switching per-host preference to 'own' moves to slower own relay even while official is faster.
  f.link.setRelayPreference('own');
  await f.until(() => f.connected.length === 3);
  assert.equal(f.current.path, ownUrl);

  // Switching per-host preference to 'official' moves off own relay to official even if own is fast.
  f.trips[ownUrl] = [0];
  f.trips[RELAY_URL] = [40];
  f.link.setRelayPreference('official');
  await f.until(() => f.connected.length === 4);
  assert.notEqual(f.current.path, ownUrl);
});

test('HostConnection exposes isOwnRelay and lastRelayOwn as single source of truth for official bare-IP vs own relays', async t => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const cnOrigin = 'https://47.77.214.74:34945';
  const cnPin = encodeBase64Url(new Uint8Array(32).fill(7));
  const ownOrigin = 'https://198.51.100.20:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(8));
  const hostRelay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL], own: { url: ownOrigin, pin: ownPin } };

  const makeDialer = () => ({
    async dialDirect() { throw new Error('No LAN'); },
    async dialRelay() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      let frameHandler;
      let channel;
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void channel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: ['standby'], resume: 'tok',
                      host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                      addresses: [], relay: hostRelay,
                    },
                  });
                }
              },
              end() {},
            });
            frameHandler(reply);
          } else {
            await channel.receive(frame);
          }
        },
      };
    },
  });

  // 1) Official bare-IP relay -> sendsToken === true -> isOwnRelay === false, lastRelayOwn === false.
  const officialConn = new HostConnection(makeDialer(), {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => true,
    getRelayPin: origin => origin === cnOrigin ? cnPin : null,
    prepareRelayToken: async () => 'scoped-token',
    resolveRelayTargets: () => [{ origin: cnOrigin, pin: cnPin, sendsToken: true }],
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  t.after(() => officialConn.disconnect());
  const officialPaired = await officialConn.connect({
    id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: [], relay: hostRelay,
  }, key);
  assert.equal(officialConn.origin, cnOrigin);
  assert.equal(officialConn.isOwnRelay, false);
  assert.equal(officialPaired.lastRelay, cnOrigin);
  assert.equal(officialPaired.lastRelayOwn, false);

  // 2) Owner-hosted relay -> sendsToken === false -> isOwnRelay === true, lastRelayOwn === true.
  const ownConn = new HostConnection(makeDialer(), {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => true,
    prepareRelayToken: async () => 'scoped-token',
    resolveRelayTargets: () => [{ origin: ownOrigin, pin: ownPin, sendsToken: false }],
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  t.after(() => ownConn.disconnect());
  const ownPaired = await ownConn.connect({
    id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: [], relay: hostRelay,
  }, key);
  assert.equal(ownConn.origin, ownOrigin);
  assert.equal(ownConn.isOwnRelay, true);
  assert.equal(ownPaired.lastRelay, ownOrigin);
  assert.equal(ownPaired.lastRelayOwn, true);
});

test('HostLink.relayChanged immediately disconnects official bare-IP relays on sign-out or switch-off while keeping direct and own relays', async t => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const cnOrigin = 'https://47.77.214.74:34945';
  const cnPin = encodeBase64Url(new Uint8Array(32).fill(9));
  const ownOrigin = 'https://own.example:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(10));

  async function openLink({ mode, relay, direct = false, relayDelay = 0, changeAtHello = false }) {
    let officialAllowed = true;
    const rounds = [];
    const connected = [];
    const states = [];
    const dial = async path => {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = { path, closed: false };
      rounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      round.close = () => { round.closed = true; };
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose(handler) { closeHandler = handler; },
        close() { round.closed = true; closeHandler?.(1000); },
        async send(frame) {
          if (!handshake.finished) {
            if (path !== 'direct' && relayDelay > 0) await delay(relayDelay);
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  if (changeAtHello) {
                    officialAllowed = false;
                    link.relayChanged();
                  }
                  if (msg.value.standby === 'join') {
                    round.standby = true;
                    void channel.send({ kind: 'json', value: { type: 'standby' } });
                    return;
                  }
                  void channel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: ['standby'], resume: 'tok',
                      host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                      addresses: direct ? [{ host: '192.168.1.2', port: 1234 }] : [], relay,
                    },
                  });
                }
              },
              end() {},
            });
            frameHandler(reply);
          } else {
            await channel.receive(frame);
          }
        },
      };
    };
    const link = new HostLink({
      dialDirect: () => direct ? dial('direct') : Promise.reject(new Error('no direct')),
      dialRelay: origin => dial(origin),
    }, {
      appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
      isOfficialRelayAllowed: () => officialAllowed,
      getRelayPin: origin => origin === cnOrigin ? cnPin : null,
      prepareRelayToken: async () => officialAllowed ? 'scoped-token' : null,
      resolveRelayTargets: (_relay, opts) => {
        // In the LAN case only offer the relay once the direct connection is active.
        if (mode === 'lan' && connected.length === 0) return [];
        if (mode === 'official-ip') {
          return opts.includeOfficial ? [{ origin: cnOrigin, pin: cnPin, sendsToken: true }] : [];
        }
        if (mode === 'own') {
          return [{ origin: ownOrigin, pin: ownPin, sendsToken: false }];
        }
        return opts.includeOfficial ? [{ origin: cnOrigin, pin: cnPin, sendsToken: true }] : [];
      },
    }, {
      onState(state) { states.push(state); },
      onConnected(host) { connected.push(host); },
      onReceive() {},
    });
    t.after(() => link.close());
    link.start({
      id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: direct ? 'direct' : 'relay',
      addresses: direct ? [{ host: '192.168.1.2', port: 1234 }] : [], relay,
    }, key);
    if (changeAtHello) await until(() => rounds[0]?.closed || connected.length > 0);
    else await until(() => connected.length >= 1);
    return {
      link, rounds, connected, states,
      disableOfficial() { officialAllowed = false; link.relayChanged(); },
    };
  }

  const changing = await openLink({
    mode: 'official-ip', relay: { id: 'a'.repeat(26), urls: [RELAY_URL] }, changeAtHello: true,
  });
  assert.equal(changing.connected.length, 0);
  assert.equal(changing.rounds[0].closed, true);

  // 1) Official bare-IP relay disconnects immediately even while backgrounded with resumeCursor.
  const official = await openLink({ mode: 'official-ip', relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL] } });
  assert.equal(official.link.isOwnRelay, false);
  assert.equal(official.connected[0].lastRelay, cnOrigin);
  assert.equal(official.connected[0].lastRelayOwn, false);
  official.link.setForeground(false);
  official.disableOfficial();
  assert.equal(official.rounds[0].closed, true);

  // 2) Owner-hosted relay stays connected untouched when official relay is disabled.
  const own = await openLink({ mode: 'own', relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL], own: { url: ownOrigin, pin: ownPin } } });
  assert.equal(own.link.isOwnRelay, true);
  assert.equal(own.connected[0].lastRelayOwn, true);
  own.disableOfficial();
  await delay(20);
  assert.equal(own.rounds[0].closed, false);

  // 3) Direct LAN stays connected while its official standby socket is severed immediately. The first
  // dial races both paths and keeps the first to answer, so the relay answers late here.
  const lanRelay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL] };
  const lan = await openLink({ mode: 'lan', direct: true, relayDelay: 100, relay: lanRelay });
  assert.equal(lan.connected[0].route, 'direct');
  const directRound = lan.rounds.find(r => r.path === 'direct');
  await until(() => lan.rounds.some(r => r.path === cnOrigin && r.standby));
  const standbyRound = lan.rounds.find(r => r.standby);
  // A dial attempt is not a joined standby. Wait for the welcome and standby replies.
  await until(() => lan.link.standby?.isStandby);
  assert.equal(directRound.closed, false);
  assert.equal(standbyRound.closed, false);
  lan.disableOfficial();
  assert.equal(directRound.closed, false);
  assert.equal(standbyRound.closed, true);

  // 4) A standby still on its way when the official relay goes off is not kept either.
  const joining = await openLink({ mode: 'lan', direct: true, relayDelay: 100, relay: lanRelay });
  assert.equal(joining.connected[0].route, 'direct');
  await until(() => joining.rounds.filter(r => r.path === cnOrigin).some(r => !r.closed));
  joining.disableOfficial();
  await delay(250);
  assert.equal(joining.rounds.find(r => r.path === 'direct').closed, false);
  assert.equal(joining.rounds.filter(r => r.path === cnOrigin && !r.closed).length, 0);
});

test('turning sponsor nodes off leaves the session and the standby through one at once, and no other path', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const pin = encodeBase64Url(new Uint8Array(32).fill(9));
  const token = 'kr2.' + encodeBase64Url(new TextEncoder().encode(JSON.stringify({ n: 's-1' }))) + '.AA';
  const sponsor = 'https://203.0.113.21:7443';
  const official = 'https://203.0.113.22:7443';
  const relay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL] };

  async function openLink({ first, direct = false, onHello }) {
    const f = { barred: false, rounds: [], connected: [], failed: [] };
    const dial = async path => {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = { path, closed: false };
      f.rounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose(handler) { closeHandler = handler; },
        close() { round.closed = true; closeHandler?.(1000); },
        async send(frame) {
          if (handshake.finished) return channel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { frameHandler(bytes); },
            message(msg) {
              if (msg.kind !== 'json' || msg.value.type !== 'hello') return;
              onHello?.(f, path);
              void channel.send({ kind: 'json', value: msg.value.standby === 'join' ? { type: 'standby' } : {
                type: 'welcome', protocol: 4, features: ['standby'], resume: 'tok',
                host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                addresses: direct ? [{ host: '192.168.1.2', port: 1234 }] : [], relay,
              } });
            },
            end() {},
          });
          frameHandler(reply);
        },
      };
    };
    f.link = new HostLink({
      dialDirect: () => direct ? dial('direct') : Promise.reject(new Error('no direct')),
      dialRelay: origin => dial(origin),
    }, {
      appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
      isOfficialRelayAllowed: () => true,
      getRelayPin: origin => origin === official ? pin : null,
      getSponsorNode: origin => origin === sponsor && !f.barred ? { id: 's-1', pin, token } : null,
      isRelayBarred: origin => origin === sponsor && f.barred,
      prepareRelayToken: async () => 'kr1.account',
      onRelayFailed: origin => f.failed.push(origin),
      resolveRelayTargets: (_relay, opts) => !opts.includeOfficial || (direct && f.connected.length === 0) ? []
        : (first === sponsor && !f.barred ? [sponsor, official] : [official])
          .map(origin => ({ origin, pin, sendsToken: true })),
    }, { onState() {}, onReceive() {}, onConnected(host) { f.connected.push(host); } });
    t.after(() => f.link.close());
    f.link.start({
      id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: direct ? 'direct' : 'relay',
      addresses: direct ? [{ host: '192.168.1.2', port: 1234 }] : [], relay,
    }, key);
    // If the sponsor was disabled at hello, advance only the first scheduled retry.
    if (onHello) {
      await until(() => f.connected.length > 0 || f.link.timeToDial > 0);
      if (!f.connected.length) t.mock.timers.tick(f.link.timeToDial);
    }
    await until(() => f.connected.length >= 1);
    f.turnOff = () => { f.barred = true; f.link.relayChanged(); };
    f.through = path => f.rounds.filter(round => round.path === path);
    return f;
  }

  const session = await openLink({ first: sponsor });
  assert.equal(session.connected[0].lastRelay, sponsor);
  session.turnOff();
  assert.equal(session.through(sponsor)[0].closed, true);
  await until(() => session.connected.length === 2);
  assert.equal(session.connected[1].lastRelay, official);
  assert.equal(session.through(sponsor).length, 1);
  assert.deepEqual(session.failed, []);

  const other = await openLink({ first: official });
  other.turnOff();
  t.mock.timers.tick(20);
  await until(() => !other.link.comparing);
  assert.equal(other.through(official)[0].closed, false);

  const lan = await openLink({ first: sponsor, direct: true });
  t.mock.timers.tick(0);
  await until(() => lan.link.standby?.isStandby);
  assert.equal(lan.through(sponsor)[0].closed, false);
  lan.turnOff();
  assert.equal(lan.through(sponsor)[0].closed, true);
  assert.equal(lan.through('direct')[0].closed, false);

  // Turned off after it was joined, before the host's welcome.
  const late = await openLink({ first: sponsor, onHello(f, path) { if (path === sponsor) f.barred = true; } });
  await until(() => late.connected.at(-1).lastRelay === official);
  assert.equal(late.through(sponsor)[0].closed, true);
  assert.equal(late.through(sponsor).length, 1);
});

test('default keepalive timings preserve direct 2s+3s, idle 10s+5s, and two-tier relay 3s/5s/15s', () => {
  assert.equal(IDLE_KEEPALIVE_QUIET_MS, 10000);
  assert.equal(IDLE_KEEPALIVE_ANSWER_MS, 5000);
  assert.equal(DIRECT_WAITING_QUIET_MS, 2000);
  assert.equal(DIRECT_WAITING_ANSWER_MS, 3000);
  assert.equal(RELAY_WAITING_QUIET_MS, 3000);
  assert.equal(RELAY_WAITING_EARLY_COMPARE_MS, 2000);
  assert.equal(RELAY_WAITING_ANSWER_MS, 12000);
  assert.deepEqual(DEFAULT_HOST_KEEPALIVE_TIMINGS, {
    quietMs: 10000,
    answerMs: 5000,
    waitingQuietMs: 2000,
    waitingAnswerMs: 3000,
    relayWaitingQuietMs: 3000,
    relayWaitingEarlyCompareMs: 2000,
    relayWaitingAnswerMs: 12000,
  });
});

test('dropping an active low-RTT relay puts it in 90s cooldown, reports onRelayFailed, and reconnects to healthy alternate first', async t => {
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const failedOrigins = [];
  const f = await fixture(t, {
    available: [hk, RELAY_URL],
    handshakeDelay: { [hk]: 10, [RELAY_URL]: 80 },
    linkOptions: {
      onRelayFailed: origin => failedOrigins.push(origin),
    },
  });
  assert.equal(f.current.path, hk);
  const dialsBefore = f.dials.length;
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(failedOrigins.includes(hk), true);
  assert.equal(f.dials.slice(dialsBefore).find(item => item.origin)?.origin, RELAY_URL);
  assert.equal(f.current.path, RELAY_URL);
});

test('injecting penaltyMs in comparePaths smoothly moves off penalized low-RTT relay onto healthy higher-RTT cross-region relay', async t => {
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  let hkPenalty = 0;
  const f = await clocked(t, { [hk]: [15], [RELAY_URL]: [120] }, {
    available: [hk, RELAY_URL],
    linkOptions: {
      getRelayPenalty: origin => (origin === hk ? hkPenalty : 0),
    },
  });
  assert.equal(f.current.path, hk);
  const statesBefore = f.states.slice();
  hkPenalty = 200;
  f.link.relayChanged();
  await f.pass(0);
  assert.equal(f.connected.length, 2);
  assert.equal(f.current.path, RELAY_URL);
  assert.equal(f.states.slice(statesBefore.length).includes('reconnecting'), false);
});

test('two-tier relay keepalive runs non-destructive early compare at 3s+2s and rescues stalled request without drop', async t => {
  const failedOrigins = [];
  // HK completes the handshake but never answers its pings.
  const f = await clocked(t, { [HK]: [10, null], [RELAY_URL]: [60] }, {
    available: [HK, RELAY_URL],
    linkOptions: {
      onRelayFailed: origin => failedOrigins.push(origin),
      keepaliveTimings: {
        quietMs: 60000,
        answerMs: 60000,
        relayWaitingQuietMs: 60,
        relayWaitingEarlyCompareMs: 50,
        relayWaitingAnswerMs: 1500,
      },
    },
  });
  assert.equal(f.current.path, HK);
  const hkRound = f.current;
  // Silence hk by dropping incoming request processing (host never reads or answers request 1 on hk).
  f.skipRequest = round => round === hkRound;
  const pending = f.request(101);
  await f.until(() => hkRound.requests.length === 1 && f.pings.some(ping => ping.path === HK));
  t.mock.timers.tick(60);
  await f.until(() => f.link.connection.isPingPending);
  t.mock.timers.tick(49);
  assert.equal(f.dialed(RELAY_URL), 0);
  t.mock.timers.tick(1);
  // The early comparison must replay the request without reaching the hard disconnect deadline.
  await f.until(() => f.connected.length === 2 && f.current?.path === RELAY_URL && f.read.length === 1);
  assert.equal(f.states.includes('reconnecting'), false);
  assert.equal(failedOrigins.includes(HK), true);
  await f.publish({ type: 'response', id: f.read[0].id, result: 'rescued' });
  await pending;
  assert.equal(f.received.at(-1).id, 101);
  assert.equal(f.received.at(-1).result, 'rescued');
});

test('traffic arriving between relay early compare and answer deadline cancels hard disconnect on the same socket', async t => {
  let pings = 0;
  const f = await fixture(t, {
    available: [RELAY_URL],
    onPing: async round => {
      pings++;
      setTimeout(() => {
        if (!round.closed) void round.send({ type: 'pong' });
      }, 150);
    },
    linkOptions: {
      keepaliveTimings: {
        quietMs: 60000,
        answerMs: 60000,
        relayWaitingQuietMs: 60,
        relayWaitingEarlyCompareMs: 50,
        relayWaitingAnswerMs: 400,
      },
    },
  });
  const initialRound = f.current;
  const pending = f.request(202);
  await until(() => pings >= 1);
  // Wait past early compare (50ms) and pong arrival (150ms), and past original 400ms deadline.
  await delay(500);
  assert.equal(initialRound.closed, false);
  assert.equal(f.rounds.length, 1);
  assert.equal(f.states.includes('reconnecting'), false);
  await f.publish({ type: 'response', id: 1, result: 'ok' });
  await pending;
});

// A packet lost several times in a row holds up all behind it; then everything comes, in order.
test('a stall of 12s on the only relay, 20 times as fast, shows no drop', async t => {
  const usual = DEFAULT_HOST_KEEPALIVE_TIMINGS;
  let stalled = null;
  const f = await fixture(t, {
    available: [RELAY_URL],
    // Without holding up the send, or the ping would count as still going out.
    onPing: async round => {
      void Promise.resolve(stalled).then(() => round.closed ? undefined : round.send({ type: 'pong' }));
    },
    linkOptions: {
      keepaliveTimings: {
        quietMs: usual.quietMs / 20,
        answerMs: usual.answerMs / 20,
        relayWaitingQuietMs: usual.relayWaitingQuietMs / 20,
        relayWaitingEarlyCompareMs: usual.relayWaitingEarlyCompareMs / 20,
        relayWaitingAnswerMs: usual.relayWaitingAnswerMs / 20,
      },
    },
  });
  const first = f.current;
  stalled = delay(600);
  const pending = f.request(909);
  await stalled;
  await until(() => f.read.length === 1);
  await f.publish({ type: 'response', id: f.read[0].id, result: 'held up' });
  await pending;
  assert.equal(f.received.at(-1).result, 'held up');
  assert.equal(first.closed, false);
  assert.equal(f.rounds.length, 1);
  assert.equal(f.states.includes('reconnecting'), false);
});

test('stalled relay request hard disconnects after relayWaitingQuiet + relayWaitingAnswer and reports failure', async t => {
  const failedOrigins = [];
  let silenceCurrent = false;
  const f = await fixture(t, {
    available: [RELAY_URL],
    onPing: async round => {
      if (silenceCurrent) return;
      await round.send({ type: 'pong' });
    },
    linkOptions: {
      onRelayFailed: origin => failedOrigins.push(origin),
      keepaliveTimings: {
        quietMs: 60000,
        answerMs: 60000,
        waitingQuietMs: 20,
        waitingAnswerMs: 20,
        relayWaitingQuietMs: 60,
        relayWaitingEarlyCompareMs: 50,
        relayWaitingAnswerMs: 220,
      },
    },
  });
  const first = f.current;
  silenceCurrent = true;
  const started = Date.now();
  const pending = f.request(303).catch(() => {});
  await until(() => first.closed);
  const elapsed = Date.now() - started;
  // Must use relay timings (~280ms total), NOT direct 40ms or early-compare 110ms.
  assert.ok(elapsed >= 230, `Expected relay hard disconnect >= 230ms, got ${elapsed}ms`);
  assert.equal(failedOrigins.includes(RELAY_URL), true);
  silenceCurrent = false;
  await until(() => f.connected.length === 2);
  f.link.close();
  await pending;
});

test('direct path waiting keepalive stays at direct 2s+3s without triggering early compare', async t => {
  let silenceDirect = false;
  let pings = 0;
  const f = await fixture(t, {
    direct: true,
    available: [],
    onPing: async round => {
      pings++;
      if (silenceDirect) return;
      await round.send({ type: 'pong' });
    },
    linkOptions: {
      keepaliveTimings: {
        quietMs: 60000,
        answerMs: 60000,
        waitingQuietMs: 40,
        waitingAnswerMs: 60,
        relayWaitingQuietMs: 400,
        relayWaitingEarlyCompareMs: 200,
        relayWaitingAnswerMs: 800,
      },
    },
  });
  assert.equal(f.current.path, 'direct');
  const first = f.current;
  silenceDirect = true;
  const started = Date.now();
  const pending = f.request(404).catch(() => {});
  await until(() => first.closed);
  const elapsed = Date.now() - started;
  assert.equal(pings >= 1, true);
  assert.ok(elapsed >= 80 && elapsed < 350, `Expected direct hard disconnect ~100ms, got ${elapsed}ms`);
  f.link.close();
  await pending;
});

test('welcome timeout and unreachable relay dials report failure to PathTimes and callbacks without double-counting', async t => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const ownOrigin = 'https://own.example:7443';
  const hostRelay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL, hk], own: { url: ownOrigin } };
  const attempted = [];
  const failed = [];
  let connectedOrigin = null;

  const link = new HostLink({
    async dialDirect() { throw new Error('no LAN'); },
    async dialRelay(origin) {
      if (origin === hk || origin === ownOrigin) {
        throw new Error('Relay unreachable');
      }
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      let frameHandler;
      let channel;
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void channel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: ['standby'], resume: 'tok',
                      host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                      addresses: [], relay: hostRelay,
                    },
                  });
                }
              },
              end() {},
            });
            frameHandler(reply);
          } else {
            await channel.receive(frame);
          }
        },
      };
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => true,
    prepareRelayToken: async () => 'scoped-token',
    resolveRelayTargets: () => [
      { origin: hk, pin: null, sendsToken: true, penaltyMs: 0 },
      { origin: ownOrigin, pin: null, sendsToken: false, penaltyMs: 0 },
      { origin: RELAY_URL, pin: null, sendsToken: true, penaltyMs: 0 },
    ],
    onRelayAttempted: (origin, outcome) => attempted.push([origin, outcome]),
    onRelayFailed: origin => failed.push(origin),
  }, {
    onState() {},
    onReceive() {},
    onConnected(host) { connectedOrigin = host.lastRelay; },
  });
  t.after(() => link.close());
  link.start({ id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: [], relay: hostRelay }, key);
  await until(() => connectedOrigin === RELAY_URL);

  // Official hk unreachable goes through onRelayAttempted (NOT double-counted in onRelayFailed);
  // own unreachable goes through onRelayFailed (NOT onRelayAttempted); both are recorded in PathTimes.
  assert.deepEqual(attempted, [[hk, 'unreachable'], [RELAY_URL, 'joined']]);
  assert.deepEqual(failed, [ownOrigin]);
  assert.equal(link.times.isCoolingDown(`relay ${hk}`), true);
  assert.equal(link.times.isCoolingDown(`relay ${ownOrigin}`), true);
  assert.equal(link.times.isCoolingDown(`relay ${RELAY_URL}`), false);
});

test('welcome timeout during reconnect records failure cooldown and steers next retry to healthy alternate', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const failedOrigins = [];
  const heldWelcome = gate();
  let stallHkWelcome = false;
  const f = await fixture(t, {
    available: [hk, RELAY_URL],
    beforeHello: async round => {
      if (stallHkWelcome && round.path === hk) await heldWelcome.promise;
    },
    linkOptions: {
      onRelayFailed: origin => failedOrigins.push(origin),
    },
  });
  assert.equal(f.current.path, hk);
  const first = f.current;
  stallHkWelcome = true;
  f.available = [hk];
  first.drop();
  t.mock.timers.tick(0);
  await until(() => f.rounds.some(r => r !== first && r.path === hk && r.hello));
  // Advance past 10s welcome timeout; second failure within 10m enters 15m repeated-failure cooldown.
  t.mock.timers.tick(10001);
  await until(() => failedOrigins.filter(origin => origin === hk).length >= 2);
  assert.equal(f.link.times.isRepeatedFailureCoolingDown(`relay ${hk}`), true);
  heldWelcome.resolve();
  f.link.close();
});

test('joinStandby keeps own relay standby eligible on paid-only hostGroups even with legacy official preference', async t => {
  const ownUrl = 'https://own.example';
  const f = await fixture(t, {
    direct: true,
    handshakeDelay: { [ownUrl]: 100 },
    relayPreference: 'official',
    relay: {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
      urls: [RELAY_URL],
      groups: ['official'],
      own: { url: ownUrl },
      owns: [{ url: ownUrl }],
    },
    available: [ownUrl],
    linkOptions: {
      isOfficialRelayAllowed: () => true,
      prepareRelayToken: async () => null,
      resolveRelayTargets: () => [{ origin: ownUrl, pin: null, sendsToken: false, own: true }],
    },
  });
  await until(() => f.link.standby?.isStandby);
  assert.equal(f.current.path, 'direct');
  assert.equal(f.standby.path, ownUrl);
  assert.equal(f.standby.hello.standby, 'join');
});

test('forgetting the failures of a path keeps its round trips', () => {
  const times = new PathTimes(() => 1000);
  times.sample('relay sh', 40);
  times.failed('relay sh');
  times.failed('relay sh');
  assert.equal(times.clearFailures(), true);
  assert.equal(times.recentFailureCount('relay sh'), 0);
  assert.equal(times.isCoolingDown('relay sh'), false);
  assert.equal(times.rtt('relay sh'), 40);
  assert.equal(times.clearFailures(), false);
});

const region = 'https://hk.yuyu-code-relay.anzhiyu.com';

// A host on two relays, reached through the region's, which is asked before the main one until it
// fails. `failed` is what the region service hears of, and the clock moves only through `pass`: by
// 1 ms for each handshake and ping.
async function onRegionRelay(t, config = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const pass = ms => t.mock.timers.setTime(Date.now() + ms);
  const failed = [];
  const f = await fixture(t, {
    available: [region, RELAY_URL],
    beforeReply: () => pass(1),
    onPing: async round => { pass(1); await round.send({ type: 'pong' }); },
    ...config,
    linkOptions: {
      onRelayFailed: origin => failed.push(origin),
      onRelayAttempted: (origin, attempt) => { if (attempt === 'unreachable') failed.push(origin); },
      ...config.linkOptions,
    },
  });
  f.failed = failed;
  f.pass = pass;
  // Waits until the link has read an answer that came after `since`.
  f.answered = (since = Date.now()) => until(() => f.link.connection.answeredAt > since);
  // The one to the ping the session begins with, once its handshake is over.
  await f.answered(1_000_001);
  return f;
}

test('a relay is asked first again when its connection ends after a network change', async t => {
  const f = await onRegionRelay(t);
  assert.equal(f.current.path, region);
  f.onPing = async () => {};
  f.pass(1000);
  f.link.networkChanged(false);
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);
});

test('a relay is asked first again when its connection ended before the network change is known', async t => {
  const f = await onRegionRelay(t);
  // No relay is reached either until the device is on the other network.
  f.denied = [region, RELAY_URL];
  f.current.drop();
  await until(() => f.failed.includes(RELAY_URL) && f.link.connection === null);
  f.denied = [];
  f.pass(1000);
  f.link.networkChanged(false);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
});

test('a relay that drops after its connection outlived the network change is avoided', async t => {
  const f = await onRegionRelay(t);
  f.pass(1000);
  f.link.networkChanged(false);
  await f.answered();
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, RELAY_URL);
  assert.deepEqual(f.failed, [region]);
});

// Hold only this handshake until the test cuts its socket. A retry must be free to finish normally.
function holdHandshake(t, f, path) {
  const reply = gate();
  t.after(reply.resolve);
  const beforeReply = f.beforeReply;
  f.beforeReply = async round => {
    if (round.path === path) {
      f.beforeReply = beforeReply;
      round.cut = () => { round.drop(); reply.resolve(); };
      await reply.promise;
    }
    return beforeReply(round);
  };
}

test('a relay whose dial or handshake the network change cut stays where it was', async t => {
  for (const cutAt of ['dial', 'handshake']) await t.test(cutAt, async t => {
    const f = await onRegionRelay(t);
    let cut;
    if (cutAt === 'dial') {
      f.beforeRelayDial = () => new Promise((_resolve, reject) => { cut = () => reject(new Error('Network is down')); });
    } else {
      holdHandshake(t, f, RELAY_URL);
    }
    f.link.relayChanged();
    await until(() => (cut ??= f.rounds[1]?.cut) !== undefined);
    f.pass(1000);
    const changedAt = Date.now();
    f.link.networkChanged(false);
    f.beforeRelayDial = undefined;
    cut();
    await f.answered(changedAt);
    // The next comparison dials again once the one that was cut has ended.
    await until(() => f.dials.filter(item => item.origin === RELAY_URL).length === 2);
    // The region's relay fails by itself now, and the main one has no failure to be held back by.
    f.current.drop();
    await until(() => f.connected.length === 2);
    assert.equal(f.current.path, RELAY_URL);
    assert.deepEqual(f.failed, [region]);
  });
});

test('a direct path whose handshake the network change cut has no failure', async t => {
  const f = await onRegionRelay(t);
  f.direct = true;
  holdHandshake(t, f, 'direct');
  f.link.relayChanged();
  await until(() => f.rounds.some(round => round.cut));
  f.pass(1000);
  f.link.networkChanged(false);
  f.rounds.find(round => round.cut).cut();
  await until(() => f.rounds.filter(round => round.path === 'direct' && round.incoming).length === 2);
  assert.equal(f.link.times.recentFailureCount('direct 192.168.1.2:1234'), 0);
});

test('a relay the link moves off while the network changes has no failure, and the next one its own', async t => {
  const f = await onRegionRelay(t, { linkOptions: { keepaliveTimings: {
    relayWaitingQuietMs: 20, relayWaitingEarlyCompareMs: 20, relayWaitingAnswerMs: 5000,
  } } });
  const held = gate();
  f.onPing = async () => {};
  f.beforeRelayDial = () => held.promise;
  const dials = f.dials.length;
  const pending = f.request(1);
  await until(() => f.dials.slice(dials).some(item => item.origin === RELAY_URL));
  f.pass(1000);
  f.link.networkChanged(false);
  held.resolve();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, RELAY_URL);
  assert.deepEqual(f.failed, []);
  assert.equal(f.link.times.recentFailureCount(`relay ${region}`), 0);
  await f.publish({ type: 'response', id: 1, result: null });
  await pending;
  f.current.drop();
  await until(() => f.connected.length === 3);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, [RELAY_URL]);
});

test('a relay is asked first again when back after the host stopped waiting, and its next drop is its own', async t => {
  const f = await onRegionRelay(t);
  f.link.setForeground(false);
  f.pass(20_000);
  f.link.setForeground(true);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);

  f.current.drop();
  await until(() => f.connected.length === 3);
  assert.equal(f.current.path, RELAY_URL);
  assert.deepEqual(f.failed, [region]);
});

test('a relay is asked first again when what the host sent before it gave up is read on return', async t => {
  const f = await onRegionRelay(t);
  f.link.setForeground(false);
  f.pass(20_000);
  await f.publish({ type: 'event', event: { type: 'session.summary' } });
  await until(() => f.received.length === 1);
  f.link.setForeground(true);
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);
});

test('a relay is asked first again when its connection ended after 20 s away', async t => {
  const f = await onRegionRelay(t);
  f.link.setForeground(false);
  f.pass(20_000);
  // The end is noticed before the app is back in the foreground.
  f.current.drop();
  await until(() => f.link.signal === 'reconnecting');
  f.link.setForeground(true);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);
});

test('a relay that drops while the app is only briefly away is avoided', async t => {
  const f = await onRegionRelay(t);
  f.link.setForeground(false);
  f.pass(19_999);
  f.current.drop();
  await until(() => f.link.signal === 'reconnecting');
  f.link.setForeground(true);
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, RELAY_URL);
  assert.deepEqual(f.failed, [region]);
});

test('a relay is asked first again when the link itself gives up a connection quiet since before the app left', async t => {
  const f = await onRegionRelay(t);
  const quiet = f.current;
  f.pass(9000);
  f.link.setForeground(false);
  f.pass(12_000);
  f.link.setForeground(true);
  await until(() => f.connected.length === 2);
  assert.equal(quiet.closed, true);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);
});

test('the relay of a standby is asked first when the network change ended the standby too', async t => {
  const f = await onRegionRelay(t, { direct: true, handshakeDelay: { [region]: 100, [RELAY_URL]: 100 } });
  await until(() => f.link.standby?.isStandby);
  assert.equal(f.current.path, 'direct');
  assert.equal(f.standby.path, region);
  // As on leaving home: neither the direct connection nor the standby reaches the host now.
  f.direct = false;
  f.handshakeDelay = {};
  f.onPing = async () => {};
  f.onMessage = async (round, message) => { if (message.type === 'standby.promote') round.drop(); };
  f.pass(1000);
  f.link.networkChanged(true);
  f.current.drop();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, region);
  assert.deepEqual(f.failed, []);
});

test('a relay whose standby the network change cut while joining has no failure', async t => {
  const f = await onRegionRelay(t, {
    direct: true, handshakeDelay: { [region]: 100, [RELAY_URL]: 100 },
    beforeHello: async (round, hello) => { if (hello.standby === 'join' && round.path === region) await new Promise(() => {}); },
  });
  await until(() => f.rounds.some(round => round.path === region && round.hello?.standby === 'join'));
  f.pass(1000);
  f.link.networkChanged(false);
  f.rounds.find(round => round.hello?.standby === 'join').drop();
  await until(() => f.link.standby?.isStandby);
  assert.deepEqual(f.failed, []);
  assert.equal(f.link.times.recentFailureCount(`relay ${region}`), 0);
});

test('changed relay settings keep a dropped relay behind the others', async t => {
  const f = await onRegionRelay(t);
  f.beforeRelayDial = () => new Promise(() => {});
  const dials = f.dials.length;
  f.current.drop();
  await until(() => f.dials.length > dials);
  f.beforeRelayDial = undefined;
  f.link.relayChanged();
  await until(() => f.connected.length === 2);
  assert.equal(f.current.path, RELAY_URL);
});

const lossy = { key: 'lossy', relay: true };
const steady = { key: 'steady', relay: true };

function trips(times, path, ms, count, extra = 0) {
  for (let i = 1; i <= count; i++) times.sample(path.key, ms, ms + (i % 5 === 0 ? extra : 0));
}

test('the first slow answer still counts after a faster check and expires after an hour', () => {
  let now = 0;
  const times = new PathTimes(() => now);
  assert.equal(times.score(lossy), null);
  trips(times, steady, 300, 20);
  trips(times, lossy, 230, 10, 400);
  assert.equal(times.score(lossy), 132.5);
  trips(times, lossy, 230, 5, 400);
  assert.equal(times.score(lossy), 312.5);
  trips(times, lossy, 230, 60, 400);
  assert.equal(times.score(lossy), 372.5);
  assert.deepEqual(rankPaths([lossy, steady], times), [steady, lossy]);
  now += 3600001;
  assert.equal(times.score(lossy), 132.5);
  assert.deepEqual(rankPaths([lossy, steady], times), [lossy, steady]);
});

test('delayed answers replace overlapping jitter and leave short direct paths cheap', () => {
  const times = new PathTimes();
  const near = { key: 'near', relay: false };
  trips(times, near, 5, 20, 205);
  assert.equal(times.score(near), (1.75 + 41) / 1.2);
  trips(times, lossy, 230, 19, 400);
  times.sample(lossy.key, 630);
  assert.equal(times.score({ ...lossy, penaltyMs: 30 }), 402.5);
  times.sample(steady.key, 300);
  assert.equal(times.score(steady), 325.5);
  trips(times, steady, 300, 19);
  assert.equal(times.score(steady), 202.5);
});

test('a timed path distinguishes frequent stalls from two outliers and forgets a short trial sooner', () => {
  let now = 0;
  const times = new PathTimes(() => now);
  times.answers(lossy.key, [300, 900, 310, 900, 900]);
  times.answers(steady.key, [...Array(18).fill(300), 900, 900]);
  assert.equal(times.score(lossy), 1274.5);
  assert.equal(times.score(steady), 202.5);
  times.answers(steady.key, [300, 300, 4300]);
  assert.equal(times.score(steady), 4202.5);
  now += 300000;
  assert.equal(times.unsure(steady.key), true);
  assert.equal(times.unsure(lossy.key), false);
});

test('a return needs a larger gain for thirty minutes unless the new path worsens', () => {
  let now = 0;
  const times = new PathTimes(() => now);
  trips(times, lossy, 230, 20);
  times.sample(steady.key, 160);
  assert.equal(times.doubt(steady, lossy), false);
  times.moved(steady.key, lossy.key, false);
  assert.equal(shouldMove(lossy, steady, times, false), false);
  assert.equal(shouldMove(lossy, steady, times, true), true);
  now += 1800000;
  assert.equal(shouldMove(lossy, steady, times, false), true);
  times.moved(steady.key, lossy.key, false);
  times.began(lossy.key);
  trips(times, lossy, 230, 60, 400);
  trips(times, steady, 300, 20);
  assert.equal(shouldMove(lossy, steady, times, false), true);
  times.settled(lossy.key);
  assert.equal(shouldMove(lossy, steady, times, false), false);
});

test('a network change drops demand, trial rates and return costs and replaces the old median', () => {
  const times = new PathTimes();
  trips(times, lossy, 100, 20, 400);
  times.sample(lossy.key, 800);
  trips(times, steady, 300, 20);
  times.carries(lossy.key, 18000);
  times.needs(20000);
  times.moved(lossy.key, steady.key, true);
  assert.equal(shouldMove(steady, lossy, times, false), false);
  times.networkChanged();
  assert.equal(times.score(lossy), 35);
  assert.equal(times.pace(lossy.key), null);
  assert.equal(shouldMove(steady, lossy, times, false), true);
  times.sample(lossy.key, 240);
  assert.equal(times.rtt(lossy.key), 240);
  times.sample(lossy.key, 220);
  assert.equal(times.rtt(lossy.key), 230);
});

test('a backlog needs 50 percent more capacity or a minute before an untried route', async () => {
  const { shouldCarry } = await import('../main/ets/protocol/PathTimes.ts');
  const times = new PathTimes();
  const candidate = { key: 'untried', relay: true };
  const carry = ms => shouldCarry(lossy, [steady, candidate], times, ms);
  times.sample(candidate.key, 300);
  times.carries(lossy.key, 20000);
  times.carries(steady.key, 29000);
  assert.equal(carry(59999), null);
  assert.equal(carry(60000), candidate);
  times.carries(steady.key, 30000);
  assert.equal(carry(0), steady);
  times.carries(lossy.key, 512 * 1024);
  times.carries(steady.key, 1024 * 1024);
  assert.equal(carry(0), null);
});

test('only the negotiated trial answers precede hello on the prepared encrypted channel', async t => {
  const f = await fixture(t, {
    features: ['standby', 'bytes', 'path-trial'],
    onPing: round => {
      const ping = round.messages.at(-1);
      return round.send({ type: 'pong', ...(ping.pad ? { pad: 'x'.repeat(ping.pad) } : {}) });
    },
  });
  f.link.networkChanged(false);
  const current = f.link.connection;
  assert.equal(current.supportsPathTrial, true);
  const candidate = f.link.makeConnection();
  t.after(() => candidate.disconnect());
  await candidate.prepare(f.link.host, f.link.key, [{
    key: 'direct lan', kind: 'direct', delay: 0, dial: () => f.dial('direct'),
  }]);
  const round = f.rounds.at(-1);
  assert.deepEqual(round.messages, []);
  await candidate.openTrial();
  assert.equal(await candidate.abandonPairing(false), 'clear');
  assert.equal(candidate.trialClosed.aborted, false);
  let answered = false;
  await candidate.padded.ask(1, current.trialClosed, () => { answered = true; });
  await until(() => answered);
  assert.deepEqual(round.messages, [{ type: 'ping', pad: 1 }]);
  assert.ok(candidate.receivedBytes > 0);
  const bytes = candidate.receivedBytes;
  await candidate.connectPrepared({ resume: current.resumeCursor });
  assert.equal(round.messages.filter(message => message.type === 'hello').length, 1);
  assert.ok(candidate.receivedBytes > bytes);
  assert.equal(candidate.resumeCursor.received, 0);
});

test('only nonnegative numeric behind reaches ordinary pings and padded standby replies never acknowledge them', async t => {
  const f = await fixture(t, { direct: true, onPing: () => {} });
  await until(() => f.link.standby?.isStandby);
  const current = f.link.connection;
  assert.equal(current.supportsPathTrial, false);
  const heard = [];
  t.mock.method(current.pings, 'pong', (_at, behind) => { heard.push(behind); });
  for (const behind of [0, -1, '300', null, undefined, 25000]) await f.current.send({ type: 'pong', behind });
  await until(() => heard.length === 6);
  assert.deepEqual(heard, [0, undefined, undefined, undefined, undefined, 25000]);
  const standby = f.link.standby;
  await standby.ping(5000, null, false);
  const sent = standby.pendingPingAt;
  assert.ok(sent > 0);
  t.mock.method(standby.padded, 'receive');
  await f.standby.send({ type: 'pong', pad: 'late' });
  await until(() => standby.padded.receive.mock.callCount() === 1);
  assert.equal(standby.pendingPingAt, sent);
  await f.standby.send({ type: 'pong' });
  await until(() => !standby.isPingPending);
});

test('a trial queued behind a standby heartbeat cannot send after cancellation', async t => {
  const { CancelController } = await import('../main/ets/transport/Transport.ts');
  const blocked = gate();
  const f = await fixture(t, {
    direct: true, features: ['standby', 'path-trial'],
    onPing: async round => { if (round.hello?.standby === 'join') await blocked.promise; },
  });
  t.after(() => blocked.resolve());
  await until(() => f.link.standby?.isStandby);
  const standby = f.link.standby;
  const heartbeat = standby.ping(5000, null, false);
  await until(() => f.standby.messages.at(-1)?.type === 'ping');
  const cut = new CancelController();
  const sent = standby.padded.ask(1, cut.signal).catch(() => {});
  await new Promise(setImmediate);
  cut.abort();
  blocked.resolve();
  await heartbeat;
  await sent;
  assert.equal(f.standby.messages.filter(message => message.pad).length, 0);
});

test('a trial rejects a welcome before hello even when its host is authenticated', async t => {
  const f = await fixture(t, { features: ['standby', 'path-trial'] });
  const candidate = f.link.makeConnection();
  t.after(() => candidate.disconnect());
  await candidate.prepare(f.link.host, f.link.key, [{
    key: 'direct lan', kind: 'direct', delay: 0, dial: () => f.dial('direct'),
  }]);
  await candidate.openTrial();
  await f.rounds.at(-1).send({
    type: 'welcome', protocol: 4, features: ['path-trial'], device: { id: 'phone' },
    host: { name: 'Desktop', platform: 'linux', version: '1' }, addresses: [], resume: 'session',
  });
  await until(() => candidate.failure !== null);
  assert.equal(candidate.failure?.message, 'Unexpected message before hello');
  assert.equal(candidate.resumeCursor, undefined);
});

test('a path that is not clearly faster leaves the link connected where it is, and requests go on', { timeout: 30000 }, async t => {
  const f = await clocked(t, { [RELAY_URL]: [100], direct: [90] });
  // Finish the first handshake ping before advancing the same clock for the direct probe.
  await f.settled();
  const relay = f.current;
  f.direct = true;
  f.link.networkChanged(false);
  await f.until(() => f.rounds.some(round => round.path === 'direct'));
  await f.until(() => !f.link.comparing);
  assert.ok(f.rounds.every(round => round === relay || round.closed), JSON.stringify(f.rounds.map(r => [r.path, r.closed, r.hello?.standby])));
  assert.equal(f.current, relay);
  assert.equal(relay.closed, false);
  assert.deepEqual(f.states, ['connecting', 'connected']);
  const pending = f.request(2);
  await f.until(() => f.read.length === 2);
  await f.publish({ type: 'response', id: 2, result: null });
  await pending;
  assert.equal(f.received.length, 2);
  assert.deepEqual(f.received[1], { type: 'response', id: 2, result: null });
});

test('HostLink outer attempt deadline cools down started silent relays, while user close and background report nothing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 200000 });
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const hk = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const sg = 'https://sg.yuyu-code-relay.anzhiyu.com';
  const ownOrigin = 'https://own.example:7443';
  const hostRelay = { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb', urls: [hk, sg], own: { url: ownOrigin } };

  const runSilentDial = async (mode) => {
    const attempted = [];
    const failed = [];
    const dialed = [];
    const link = new HostLink({
      async dialDirect() { throw new Error('no LAN'); },
      async dialRelay(origin, _id, _tok, _onDrain, _pin, opts) {
        dialed.push(origin);
        return new Promise((_resolve, reject) => {
          opts?.signal?.onCancel(() => reject(new Error('cancelled')));
        });
      },
    }, {
      appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
      isOfficialRelayAllowed: () => true,
      prepareRelayToken: async () => 'scoped-token',
      resolveRelayTargets: () => [
        { origin: hk, pin: null, sendsToken: true, penaltyMs: 0 },
        { origin: ownOrigin, pin: null, sendsToken: false, penaltyMs: 0 },
        { origin: sg, pin: null, sendsToken: true, penaltyMs: 0 },
      ],
      onRelayAttempted: (origin, outcome) => attempted.push([origin, outcome]),
      onRelayFailed: origin => failed.push(origin),
    }, {
      onState() {},
      onReceive() {},
      onConnected() {},
    });
    t.after(() => link.close());
    link.start({ id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
      addresses: [], relay: hostRelay }, key);
    await until(() => dialed.length > 0);
    t.mock.timers.tick(2000);
    await until(() => dialed.length > 1);
    t.mock.timers.tick(2000);
    await until(() => dialed.length > 2);
    assert.deepEqual(dialed, [hk, ownOrigin, sg]);

    if (mode === 'timeout') {
      // 3 relays => outer attemptTimeoutMs = 10000 + 2 * 2000 = 14000ms (already ticked 4000ms).
      t.mock.timers.tick(10000);
      await Promise.resolve();
      await Promise.resolve();
    } else if (mode === 'close') {
      link.close();
      await Promise.resolve();
    } else if (mode === 'background') {
      link.setForeground(false);
      await Promise.resolve();
    }
    return { link, attempted, failed };
  };

  // Outer attempt timer firing must record every started silent relay once and cool them down.
  const timed = await runSilentDial('timeout');
  assert.deepEqual(timed.attempted, [[hk, 'unreachable'], [sg, 'unreachable']]);
  assert.deepEqual(timed.failed, [ownOrigin]);
  assert.equal(timed.link.times.isCoolingDown(`relay ${hk}`), true);
  assert.equal(timed.link.times.isCoolingDown(`relay ${ownOrigin}`), true);
  assert.equal(timed.link.times.isCoolingDown(`relay ${sg}`), true);
  timed.link.close();

  // User-initiated close during dial must report nothing.
  const closed = await runSilentDial('close');
  assert.deepEqual(closed.attempted, []);
  assert.deepEqual(closed.failed, []);
  assert.equal(closed.link.times.isCoolingDown(`relay ${hk}`), false);

  // Moving app to background during dial must report nothing.
  const bg = await runSilentDial('background');
  assert.deepEqual(bg.attempted, []);
  assert.deepEqual(bg.failed, []);
  assert.equal(bg.link.times.isCoolingDown(`relay ${hk}`), false);
  bg.link.close();
});
