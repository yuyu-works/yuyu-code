import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CancelController } from '../main/ets/transport/Transport.ts';
import { currentCryptoPrimitives } from '../main/ets/crypto/Primitives.ts';
import { encodeBase64Url } from '../main/ets/crypto/BaseEncoding.ts';
import { NoiseHandshake } from '../main/ets/crypto/Noise.ts';
import { EncryptedChannel } from '../main/ets/protocol/Channel.ts';
import { RELAY_URL } from '../main/ets/protocol/Relay.ts';
import {
  ClientDataLane, DataLaneCancelled, DataLaneFailure, DataLaneForbidden, LocalNetworkDenied,
} from '../main/ets/remote-desktop/ClientDataLane.ts';
import { P2pPunchError } from '../main/ets/remote-desktop/P2PProtocol.ts';
import * as kit from '../main/ets/index.ts';
import { RemoteDesktopClient, REMOTE_DESKTOP_PLUGIN_ID } from '../main/ets/remote-desktop/RemoteDesktopClient.ts';

const keys = currentCryptoPrimitives();
const address = host => ({ host, port: 12345 });
const owner = 'https://owner.invalid';
const relayId = 'a'.repeat(26);
const welcome = {
  type: 'welcome', protocol: 4, role: 'owner', features: ['data-lane'],
  host: { name: 'Fixture', platform: 'test', version: '1' }, addresses: [],
  device: { id: 'test', name: 'Viewer' }, terminal: false,
};

async function fixture() {
  const host = await keys.generateX25519KeyPair();
  const hostKey = encodeBase64Url(host.publicKey);
  const options = {
    appVersion: '1', osVersion: 'test', deviceKey: await keys.generateX25519KeyPair(),
    host: { ...welcome.host, id: hostKey, hostKey, addresses: [], route: 'direct' },
    dialer: { async dialDirect() { throw new Error('offline'); }, async dialRelay() { throw new Error('offline'); } },
    controlFeatures: ['data-lane', 'p2p-data'],
  };
  const opened = [];
  async function socket(name, response = welcome, pair = host) {
    const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: pair });
    const record = { name, closed: false, messages: [] };
    opened.push(record);
    let channel, deliver, notifyClose;
    return {
      onFrame(fn) { deliver = fn; },
      onClose(fn) { notifyClose = fn; record.disconnect = code => fn(code, ''); },
      close() { record.closed = true; notifyClose?.(0, ''); },
      async send(frame) {
        if (channel) {
          if (record.blockWrites) await record.blockWrites;
          return channel.receive(frame);
        }
        if (name === 'silent') return;
        await handshake.readMessage(frame);
        assert.deepEqual(handshake.remoteStaticKey, options.deviceKey.publicKey);
        const reply = await handshake.writeMessage();
        channel = new EncryptedChannel(await handshake.split(), {
          write(bytes) { deliver(bytes); },
          end() {},
          message(message) {
            if (message.kind === 'bytes') {
              record.messages.push({ type: 'bytes', stream: message.stream });
              return;
            }
            record.messages.push(message.value);
            if (name === 'rd' && message.value.type === 'lane.open') {
              return channel.send({ kind: 'json', value: {
                type: 'lane.ack', stream: message.value.stream, ok: true, initWindow: 256 * 1024,
              } });
            }
            if (message.value.type === 'hello' && response) {
              return channel.send({ kind: 'json', value: response });
            }
          },
        });
        record.send = value => channel.send({ kind: 'json', value });
        record.write = (stream, data = Uint8Array.of(1)) => channel.send({ kind: 'bytes', stream, data });
        deliver(reply);
      },
    };
  }
  return { options, socket, opened };
}

async function until(predicate) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await delay(1);
  }
  assert.fail('Timed out waiting for a data lane message');
}

test('only this authenticated data welcome enables desktop media on direct and punched paths', async t => {
  for (const route of ['direct', 'p2p']) {
    const { options, socket } = await fixture();
    let response = welcome;
    if (route === 'direct') {
      options.host.addresses = [address('one.invalid')];
      options.dialer.dialDirect = () => socket('rd', response);
    } else options.openPeer = () => socket('rd', response);
    for (const advertised of [true, false]) {
      options.controlFeatures = ['data-lane', 'p2p-data'];
      if (!advertised) options.controlFeatures.push('remote-desktop-media');
      response = advertised ? { ...welcome, features: ['data-lane', 'remote-desktop-media'] } : welcome;
      const lane = await ClientDataLane.dial(options);
      t.after(() => lane.close());
      assert.equal(lane.route, route);
      assert.equal(lane.supportsMedia, advertised);
      lane.close();
    }
  }
});

async function desktopLane(t, route = 'direct') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { options, socket, opened } = await fixture();
  if (route === 'direct') {
    options.host.addresses = [address('one.invalid')];
    options.dialer.dialDirect = () => socket('rd');
  } else {
    options.openPeer = () => socket('rd');
  }
  const lane = await ClientDataLane.dial(options);
  t.after(() => lane.close());
  assert.equal(lane.route, route);
  const open = channel => lane.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_PLUGIN_ID, channel }, {});
  const control = await open('rd/control');
  const video = await open('rd/video');
  return { lane, host: opened[0], control, video };
}

for (const route of ['direct', 'p2p']) {
  test(`a quiet ${route} desktop survives ten minutes with heartbeat replies alone`, async t => {
    const { lane, host } = await desktopLane(t, route);
    for (let i = 1; i <= 60; i++) {
      t.mock.timers.tick(10000);
      await until(() => host.messages.filter(m => m.type === 'ping').length === i);
      await host.send({ type: 'ping' });
      await until(() => host.messages.filter(m => m.type === 'pong').length === i);
    }
    assert.equal(lane.closed, false);
  });
}

test('a data lane heartbeat queued behind a write gets its full reply window', async t => {
  const { lane, host, control } = await desktopLane(t);
  const gate = Promise.withResolvers();
  host.blockWrites = gate.promise;
  const pending = control.write(Uint8Array.of(1));
  pending.catch(() => {});
  t.mock.timers.tick(10000);
  t.mock.timers.tick(6000);
  assert.equal(host.messages.some(m => m.type === 'ping'), false);
  assert.equal(lane.closed, false);
  gate.resolve();
  await pending;
  await until(() => host.messages.at(-1).type === 'ping');
  t.mock.timers.tick(4999);
  assert.equal(lane.closed, false);
  t.mock.timers.tick(1);
  assert.equal(lane.closed, true);
});

test('inbound data during a data lane heartbeat write supersedes its timeout', async t => {
  const { lane, host, control } = await desktopLane(t);
  const gate = Promise.withResolvers();
  host.blockWrites = gate.promise;
  t.mock.timers.tick(10000);
  const received = Promise.withResolvers();
  control.onData(received.resolve);
  await host.write(control.id);
  await received.promise;
  gate.resolve();
  await until(() => host.messages.at(-1).type === 'ping');
  t.mock.timers.tick(9999);
  assert.equal(lane.closed, false);
  t.mock.timers.tick(1);
  await until(() => host.messages.filter(m => m.type === 'ping').length === 2);
  t.mock.timers.tick(5000);
  assert.equal(lane.closed, true);
});

test('a stalled data lane heartbeat write cannot keep a silent lane open forever', async t => {
  const { lane, host } = await desktopLane(t);
  host.blockWrites = new Promise(() => {});
  t.mock.timers.tick(10000);
  t.mock.timers.tick(9999);
  assert.equal(lane.closed, false);
  t.mock.timers.tick(1);
  assert.equal(lane.closed, true);
});

test('a data lane pong goes ahead of queued stream writes', async t => {
  const { host, control, video } = await desktopLane(t);
  const gate = Promise.withResolvers();
  host.blockWrites = gate.promise;
  const first = control.write(Uint8Array.of(1));
  const second = video.write(Uint8Array.of(2));
  const received = Promise.withResolvers();
  control.onData(received.resolve);
  await host.send({ type: 'ping' });
  await host.write(control.id);
  await received.promise;
  gate.resolve();
  await Promise.all([first, second]);
  await until(() => host.messages.some(m => m.type === 'pong'));
  assert.deepEqual(host.messages.slice(-3).map(m => m.type), ['bytes', 'pong', 'bytes']);
});

test('direct race waits for authenticated IK, greets only the winner and closes late sockets', async t => {
  const { options, socket, opened } = await fixture();
  options.host.addresses = ['silent', 'mismatch', 'late', 'winner'].map(address);
  const wrong = await keys.generateX25519KeyPair();
  const late = Promise.withResolvers();
  options.dialer.dialDirect = async host => host === 'late' ? late.promise
    : socket(host, welcome, host === 'mismatch' ? wrong : undefined);
  const lane = await ClientDataLane.dial(options);
  t.after(() => lane.close());
  assert.equal(lane.route, 'direct');
  late.resolve(await socket('late'));
  await new Promise(resolve => setImmediate(resolve));
  const other = opened.filter(o => o.name !== 'winner');
  assert.equal(other.length, 3);
  assert.ok(other.every(o => o.closed && !o.messages.length));
  const [hello] = opened.find(o => o.name === 'winner').messages;
  assert.equal(hello.type, 'hello');
  assert.equal(hello.role, 'data');
  assert.ok(hello.features.includes('data-lane'));
  assert.equal(hello.resume, undefined);
});

test('cellular skips LAN, tries P2P before owner routes and never sends a relay token', async t => {
  const { options, socket, opened } = await fixture();
  options.host.addresses = [address('test.local')];
  options.cellularOnly = true;
  options.host.relay = { id: relayId, urls: [RELAY_URL], owns: [{ url: owner }, { url: RELAY_URL }] };
  options.relayTargets = [
    { origin: RELAY_URL, sendsToken: false, own: true, pin: null },
    { origin: 'https://other.invalid', sendsToken: false, own: true, pin: null },
    { origin: owner, sendsToken: true, own: true, pin: null },
    { origin: owner, sendsToken: false, own: true, pin: null },
  ];
  const calls = [];
  options.openPeer = async () => { calls.push('peer'); throw new P2pPunchError('udp_blocked'); };
  options.dialer.dialRelay = async (origin, id, token) => {
    calls.push([origin, id, token]);
    return socket('owner');
  };
  const lane = await ClientDataLane.dial(options);
  t.after(() => lane.close());
  assert.equal(lane.route, 'ownRelay');
  assert.deepEqual(calls, ['peer', [owner, relayId, null]]);
  assert.equal(opened.length, 1);
});

test('stages keep their own failure reasons without inferring LAN permission errors', async () => {
  const { options } = await fixture();
  options.host.addresses = [address('test.local')];
  options.openPeer = async () => { throw new P2pPunchError('ice_failed', 500, 'symmetric_nat'); };
  options.host.relay = { id: relayId, urls: [owner] };
  options.relayTargets = [{ origin: owner, pin: null, sendsToken: true }];
  const fails = (direct, kind) => assert.rejects(ClientDataLane.dial(options), e => {
    assert.ok(e instanceof DataLaneFailure);
    assert.equal(e.direct, direct);
    assert.equal(e.peer.kind, kind);
    if (kind === 'negotiation') {
      assert.equal(e.peer.reason, 'ice_failed');
      assert.equal(e.peer.localDiagnosis, 'symmetric_nat');
      assert.equal(e.peer.retryAfterMs, 500);
    }
    assert.equal(e.relay, 'unavailable');
    return true;
  });
  await fails('unreachable', 'negotiation');
  options.dialer.dialDirect = async () => { throw new LocalNetworkDenied(); };
  options.controlFeatures = null;
  await fails('localNetworkDenied', 'offline');
  options.cellularOnly = true;
  options.controlFeatures = [];
  await fails('cellular', 'unsupported');
  options.host.addresses = [];
  await fails('noAddresses', 'unsupported');
});

test('missing feature, invalid role, unsupported version and missing welcome close the lane', async () => {
  const { options, socket, opened } = await fixture();
  options.welcomeTimeoutMs = 100;
  for (const response of [{ ...welcome, features: [] }, { ...welcome, role: 'guest' },
    { ...welcome, protocol: 999 }, null]) {
    options.openPeer = async () => socket('bad', response);
    await assert.rejects(ClientDataLane.dial(options), e => e.peer.kind === 'handshake');
    assert.equal(opened.at(-1).closed, true);
  }
});

test('removal and cancellation stop the route chain, even with an unresolved dial', async () => {
  const { options, socket, opened } = await fixture();
  options.host.addresses = [address('one.invalid')];
  options.dialer.dialDirect = async () => socket('one', { type: 'closing', reason: 'removed' });
  let peers = 0;
  options.openPeer = async () => { peers++; return socket('peer'); };
  await assert.rejects(ClientDataLane.dial(options), DataLaneForbidden);
  assert.ok(opened[0].closed);
  const cancel = new CancelController();
  options.signal = cancel.signal;
  options.dialer.dialDirect = () => new Promise(() => {});
  const pending = ClientDataLane.dial(options);
  cancel.abort();
  await assert.rejects(pending, DataLaneCancelled);
  assert.equal(peers, 0);
});

test('direct deadlines and the zero-stream idle timer both close their transports', async () => {
  const { options, socket, opened } = await fixture();
  options.dialTimeoutMs = 80;
  options.host.addresses = [address('one.invalid')];
  options.dialer.dialDirect = () => socket('silent');
  await assert.rejects(ClientDataLane.dial(options), e => e.direct === 'timedOut');
  assert.ok(opened[0].closed);
  options.host.addresses = [];
  options.dialTimeoutMs = 2000;
  options.openPeer = async () => socket('peer');
  options.idleTimeoutMs = 10;
  const ended = Promise.withResolvers();
  options.onEnded = () => ended.resolve();
  const lane = await ClientDataLane.dial(options);
  assert.equal(lane.route, 'p2p');
  await ended.promise;
  assert.ok(lane.closed && opened[1].closed);
});

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-relay-vectors.json', import.meta.url), 'utf8'));
const account = 'test-account';
const features = ['data-lane', 'rd-relay-v1'];
const rdRequest = { viewerId: 'rd_example', language: 'en', consent: async () => true };
const rdEntry = JSON.parse(Buffer.from(vectors.sponsors.payload, 'base64url')).regions[0];
const rdClaims = JSON.parse(Buffer.from(vectors.token.split('.')[1], 'base64url'));

async function nodeFixture(t) {
  const { options, opened, socket } = await fixture();
  const entry = rdEntry;
  const grant = {
    node: { id: entry.id, name: 'Test node', names: {}, generation: entry.rd.generation,
      maxStreams: entry.rd.maxStreams, ordinary: entry.url, pin: entry.pin,
      origin: entry.url.replace(/:\d+$/, ':' + entry.rd.port), penaltyMs: 0, load: 0 },
    token: vectors.token, expiresAtMs: rdClaims.e, account: rdClaims.a, family: rdClaims.f, authorization: {},
  };
  const log = [];
  const watched = new Set();
  const cancel = new CancelController();
  t.after(() => cancel.abort());
  const access = {
    rdAccountCurrent: id => id === account,
    allowsRdRelay: () => true,
    rdGrant: async previous => { log.push(previous ? 'revalidate' : 'grant'); return grant; },
    renewRdGrant: async () => null,
    isRdGrantCurrent: item => item.authorization === grant.authorization,
    onRdChange(listener) { watched.add(listener); return () => watched.delete(listener); },
  };
  const rd = {
    access, account, check: () => undefined,
    prepare: async binding => { log.push(['prepare', binding]); },
    cancel: binding => log.push(['cancel', binding]),
  };
  const state = { reply: { ...welcome, features, account } };
  options.signal = cancel.signal;
  options.host.relay = { id: relayId, urls: [RELAY_URL] };
  options.controlFeatures = features;
  options.rd = rd;
  options.dialer.dialRelay = async () => { log.push('ordinary'); throw new Error('ordinary'); };
  options.dialer.dialRdRelay = async (id, item, { current }) => {
    assert.equal(id, relayId);
    assert.ok(current(item));
    log.push('dedicated');
    const transport = await socket('rd', state.reply);
    transport.renew = async next => { assert.ok(current(next)); log.push('renewed'); };
    return transport;
  };
  return { options, opened, log, grant, cancel, rd, state, socket, watched, notify: () => watched.forEach(fn => fn()) };
}

test('RD node 16-way compatibility matrix sends no traffic on ordinary relays', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (let i = 0; i < 16; i++) {
    const { options, rd, opened, log } = await nodeFixture(t);
    if (!(i & 1)) options.rd = undefined;
    if (!(i & 2)) rd.access.rdGrant = async () => null;
    if (!(i & 4)) options.controlFeatures = ['data-lane'];
    if (!(i & 8)) rd.prepare = async () => 'unavailable';
    const dial = ClientDataLane.dial(options, rdRequest);
    if (i !== 15) {
      await assert.rejects(dial, DataLaneFailure);
      assert.equal(opened.length, 0);
    } else {
      const lane = await dial;
      t.after(() => lane.close());
      assert.equal(lane.route, 'rdRelay');
      assert.equal(opened.length, 1);
      const hello = opened[0].messages[0];
      assert.equal(hello.account, account);
      assert.equal(hello.role, 'data');
      assert.ok(hello.features.includes('rd-relay-v1'));
      assert.deepEqual(hello.rd, { regionId: rdEntry.id, generation: rdEntry.rd.generation, viewerId: rdRequest.viewerId });
      assert.deepEqual(log, ['grant', ['prepare', hello.rd], 'revalidate', 'dedicated']);
      lane.close();
      assert.deepEqual(log.at(-1), ['cancel', hello.rd]);
    }
    assert.ok(!log.includes('ordinary'));
  }
});

test('RD node binds the prepared viewer to exactly one control and video pair', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, opened, log, watched } = await nodeFixture(t);
  const client = new RemoteDesktopClient({ features, route: 'cloud', hostId: options.host.id });
  const session = await client.open(options, { mode: 'view' }, {
    consent: async name => { log.push(name); return true; },
    onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
  });
  t.after(() => session.close());
  const [hello, control, video] = opened[0].messages;
  assert.equal(log[1], 'Test node');
  assert.equal(hello.rd.viewerId, session.viewerId);
  assert.deepEqual([control, video].map(m => [m.target.channel, m.meta.viewerId]),
    [['rd/control', session.viewerId], ['rd/video', session.viewerId]]);
  const again = channel => session.lane.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_PLUGIN_ID, channel },
    { meta: { viewerId: session.viewerId } });
  await assert.rejects(again('rd/control'));
  await assert.rejects(again('rd/video'));
  assert.equal(opened[0].messages.length, 3);
  session.close();
  assert.equal(watched.size, 0);
  assert.equal(opened[0].closed, true);
});

test('RD node confines audio and image lanes to the acknowledged pair without retiring either stream', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, opened } = await nodeFixture(t);
  const lane = await ClientDataLane.dial(options, rdRequest);
  t.after(() => lane.close());
  const peer = opened[0];
  const open = (channel, viewerId = rdRequest.viewerId, v = 1, pluginId = REMOTE_DESKTOP_PLUGIN_ID) =>
    lane.openStream({ kind: 'plugin', pluginId, channel }, { meta: { viewerId, v } });
  await assert.rejects(open('rd/audio'), DataLaneForbidden);
  const control = await open('rd/control');
  const waiting = open('rd/video');
  await assert.rejects(open('rd/clip'), DataLaneForbidden);
  await assert.rejects(open('rd/audio'), DataLaneForbidden);
  const video = await waiting;
  await assert.rejects(open('rd/audio', 'wrong'), DataLaneForbidden);
  await assert.rejects(open('rd/audio', undefined, 2), DataLaneForbidden);
  await assert.rejects(open('rd/audio', undefined, 1, 'other'), DataLaneForbidden);
  await assert.rejects(open('rd/clip', 'wrong'), DataLaneForbidden);
  const images = open('rd/clip');
  const listening = open('rd/audio');
  await assert.rejects(open('rd/clip'), DataLaneForbidden);
  const [clip, audio] = await Promise.all([images, listening]);
  await assert.rejects(open('rd/audio'), DataLaneForbidden);
  await audio.cancel();
  const again = await open('rd/audio');
  let code;
  again.onClose(error => { code = error?.code; });
  await peer.send({ type: 'stream.cancel', stream: again.id, error: { code: 'audio_denied', message: 'Denied' } });
  await until(() => again.closed);
  assert.equal(code, 'audio_denied');
  assert.equal(clip.closed, false);
  await clip.cancel();
  await control.write(Uint8Array.of(7));
  assert.equal(video.closed, false);
  assert.equal(peer.closed, false);
  assert.deepEqual(peer.messages.filter(m => m.type === 'lane.open').map(m => m.target.channel),
    ['rd/control', 'rd/video', 'rd/clip', 'rd/audio', 'rd/audio']);
});

test('RD node rejects a foreign viewer, video first, files and mismatched data welcomes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const patch of [{ account: 'other' }, { account: undefined }, { features: ['data-lane'] }]) {
    const { options, state, opened } = await nodeFixture(t);
    Object.assign(state.reply, patch);
    await assert.rejects(ClientDataLane.dial(options, rdRequest), DataLaneFailure);
    assert.equal(opened.length, 1);
    assert.ok(opened[0].closed);
  }
  const { options, opened } = await nodeFixture(t);
  const lane = await ClientDataLane.dial(options, rdRequest);
  t.after(() => lane.close());
  const open = (channel, viewerId, pluginId = REMOTE_DESKTOP_PLUGIN_ID) =>
    lane.openStream({ kind: 'plugin', pluginId, channel }, { meta: { viewerId } });
  await assert.rejects(open('rd/control', 'other'));
  await assert.rejects(open('rd/video', rdRequest.viewerId));
  await assert.rejects(open('rd/control', rdRequest.viewerId, 'files'));
  assert.equal(opened[0].messages.length, 1);
});

test('a desktop switch refuses a substituted grant before preparing or contacting the node', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, log, grant, rd } = await nodeFixture(t);
  const target = { node: grant.node, authorization: {} };
  rd.access.rdApproval = async () => ({ approved: () => true, remember: assert.fail });
  await assert.rejects(ClientDataLane.dial(options, { ...rdRequest, switchTo: target }),
    { relay: 'no-node' }, 'reject replacement authorization');
  assert.deepEqual(log, ['grant']);
});

test('a desktop switch cannot race a direct or peer path or use a missing approval', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, log, grant, rd } = await nodeFixture(t);
  const switchTo = { node: grant.node, authorization: grant.authorization };
  options.host.addresses = [{ host: '192.168.1.2', port: 80 }];
  options.controlFeatures = [...features, 'p2p-data'];
  options.openPeer = options.dialer.dialDirect = async () => { log.push('other'); throw new Error(); };
  const request = { ...rdRequest, switchTo, consent: async () => false };
  await assert.rejects(ClientDataLane.dial(options, request), { relay: 'declined' });
  assert.deepEqual(log, ['grant'], 'only the approved node may be tried');
  rd.access.rdApproval = async () => ({ approved: () => true, remember: assert.fail });
  const acquire = rd.access.rdGrant;
  rd.access.rdGrant = async (previous, preferred) => {
    if (!previous) assert.equal(preferred, grant.node);
    return acquire(previous);
  };
  const lane = await ClientDataLane.dial(options, request);
  assert.equal(lane.route, 'rdRelay');
  assert.equal(log.includes('other'), false);
  lane.close();
});

test('a full switch target reports only that node in the failure and trace', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const lastRoute of ['rdRelay', undefined]) {
    const { options, grant, rd } = await nodeFixture(t);
    const switchTo = { node: grant.node, authorization: grant.authorization };
    const failures = [];
    options.lastRoute = lastRoute;
    options.host.addresses = [address('192.168.1.2')];
    options.controlFeatures = [...features, 'p2p-data'];
    options.openPeer = options.dialer.dialDirect = assert.fail;
    options.trace = { mark() {}, failed: (route, reason) => failures.push([route, reason]) };
    rd.access.rdApproval = async () => ({ approved: () => true });
    rd.prepare = async () => 'busy';
    await assert.rejects(ClientDataLane.dial(options, { ...rdRequest, switchTo }), error => {
      assert.equal(error.relay, 'busy');
      assert.equal(error.nodeName, 'Test node');
      assert.equal(error.direct, undefined, 'a switch did not try a direct connection');
      assert.equal(error.peer, undefined, 'a switch did not try P2P');
      return true;
    });
    assert.deepEqual(failures, [['rdRelay', 'busy']]);
  }
});

test('a switch without node access cannot report an own relay failure', async t => {
  const { options, grant } = await nodeFixture(t);
  const switchTo = { node: grant.node, authorization: grant.authorization };
  options.rd = undefined;
  await assert.rejects(ClientDataLane.dial(options, { ...rdRequest, switchTo }), { relay: 'no-node' });
});

test('RD node never prepares without consent and never follows changed authorization', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { rd, grant, options, opened, log } = await nodeFixture(t);
  const dial = consent => ClientDataLane.dial(options, { ...rdRequest, consent });
  for (const answer of [undefined, async () => false]) {
    await assert.rejects(dial(answer), e => e instanceof DataLaneFailure && e.relay === 'declined');
  }
  assert.ok(!log.some(Array.isArray));
  rd.access.rdGrant = async old => old ? { ...grant, authorization: {} } : grant;
  await assert.rejects(dial(rdRequest.consent), DataLaneFailure);
  assert.equal(log.at(-1)[0], 'cancel');
  assert.equal(opened.length, 0);
});

test('RD node reports an approval timeout after two minutes without an answer', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, log, watched } = await nodeFixture(t);
  const prompted = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const dial = ClientDataLane.dial(options, {
    ...rdRequest, consent: () => { prompted.resolve(); return answer.promise; },
  });
  await prompted.promise;
  t.mock.timers.tick(119_999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(watched.size, 1);
  t.mock.timers.tick(1);
  await assert.rejects(dial, { relay: 'approval-timeout', nodeName: 'Test node' });
  assert.equal(watched.size, 0);
  answer.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['grant']);
});

test('RD node reports a connection failure when dialing fails after approval', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, log } = await nodeFixture(t);
  options.dialer.dialRdRelay = async () => { throw new Error('offline'); };
  await assert.rejects(ClientDataLane.dial(options, rdRequest), { relay: 'node-failed', nodeName: 'Test node' });
  assert.equal(log.at(-1)[0], 'cancel');
});

test('RD node revocation interrupts outstanding consent, preparation and an active viewer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const stage of ['consent', 'prepare', 'live']) {
    const { options, rd, opened, watched, notify, log } = await nodeFixture(t);
    const blocked = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const stall = () => { entered.resolve(); return blocked.promise; };
    if (stage === 'prepare') rd.prepare = stall;
    const dial = ClientDataLane.dial(options, { ...rdRequest, consent: stage === 'consent' ? stall : rdRequest.consent });
    const lane = stage === 'live' ? await dial : await entered.promise;
    rd.access.isRdGrantCurrent = () => false;
    notify();
    if (stage === 'live') {
      assert.ok(lane.closed);
      assert.ok(opened[0].closed);
    } else {
      await assert.rejects(dial, DataLaneFailure);
      blocked.resolve(true);
      assert.equal(opened.length, 0);
    }
    assert.equal(watched.size, 0);
    assert.equal(log.filter(x => x[0] === 'cancel').length, stage === 'consent' ? 0 : 1);
  }
});

test('RD node distinguishes capacity and authorization at preparation, join and live close', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const [code, reason] of [[4430, 'busy'], [4431, 'account-limit'], [4429, 'node-failed'], [4403, 'forbidden']]) {
    const match = e => e instanceof DataLaneFailure && e.relay === reason && e.nodeName === 'Test node' &&
      e.maxStreams === rdEntry.rd.maxStreams && e.direct === 'noAddresses' && e.peer.kind === 'unsupported';
    const { rd, options, opened } = await nodeFixture(t);
    const prepare = rd.prepare;
    if (code !== 4429) {
      rd.prepare = async () => reason;
      await assert.rejects(ClientDataLane.dial(options, rdRequest), match);
      rd.prepare = prepare;
    }
    const realDial = options.dialer.dialRdRelay;
    options.dialer.dialRdRelay = async () => { throw Object.assign(new Error(), { code }); };
    await assert.rejects(ClientDataLane.dial(options, rdRequest), match);
    options.dialer.dialRdRelay = realDial;
    const ended = Promise.withResolvers();
    options.onEnded = ended.resolve;
    const lane = await ClientDataLane.dial(options, rdRequest);
    t.after(() => lane.close());
    opened[0].disconnect(code);
    assert.ok(match(await ended.promise));
    assert.equal(lane.closed, true);
  }
});

function rotate(grant, delta) {
  const claims = { ...rdClaims, i: rdClaims.i + delta, e: rdClaims.e + delta };
  const token = ['kr2', Buffer.from(JSON.stringify(claims)).toString('base64url'), vectors.token.split('.')[2]].join('.');
  return { ...grant, token, expiresAtMs: claims.e };
}

test('RD node retries a rejected join only once with a fresh credential for the same authorization', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now + 60_000 });
  for (const code of [4401, 4403]) {
    const { rd, options, grant } = await nodeFixture(t);
    let attempts = 0, exchanges = 0;
    options.dialer.dialRdRelay = async (_id, current) => {
      attempts++;
      assert.equal(current.token === grant.token, attempts === 1);
      throw Object.assign(new Error(), { code });
    };
    rd.access.renewRdGrant = async (old, rejected) => {
      assert.equal(rejected, true);
      exchanges++;
      return rotate(old, 60_000);
    };
    await assert.rejects(ClientDataLane.dial(options, rdRequest), e => e.relay === 'forbidden');
    assert.equal(attempts, 2);
    assert.equal(exchanges, 1);
  }
});

test('RD node renews on the same socket before expiry and never revives an expired grant', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: rdClaims.e - 61000 });
  const { rd, options, opened, log, grant } = await nodeFixture(t);
  const blocked = Promise.withResolvers();
  let renewals = 0;
  rd.access.renewRdGrant = async (old, rejected) => {
    assert.equal(rejected, false);
    return ++renewals === 1 ? rotate(old, 2000) : blocked.promise;
  };
  options.idleTimeoutMs = 120000;
  const lane = await ClientDataLane.dial(options, rdRequest);
  t.after(() => lane.close());
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(log.filter(x => x === 'renewed').length, 1);
  t.mock.timers.tick(2000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(renewals, 2);
  t.mock.timers.tick(60000);
  blocked.resolve(rotate(grant, 9000));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened[0].closed, true);
  assert.equal(log.filter(x => x === 'renewed').length, 1);
});

test('a punch can win during consent without sending a byte to the node or preparing it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, log, opened, cancel } = await nodeFixture(t);
  const peer = await fixture();
  options.host.id = options.host.hostKey = peer.options.host.id;
  options.deviceKey = peer.options.deviceKey;
  options.controlFeatures = [...features, 'p2p-data'];
  const punch = Promise.withResolvers(), answer = Promise.withResolvers();
  options.openPeer = () => punch.promise;
  let asked = 0, withdrawn = 0;
  const dial = ClientDataLane.dial(options, { ...rdRequest, consent: () => { asked++; return answer.promise; },
    withdraw: () => { withdrawn++; } });
  t.after(async () => { cancel.abort(); await dial.catch(() => {}); });
  await delay(1);
  assert.deepEqual(log, ['grant'], 'look up the grant while punching');
  t.mock.timers.tick(2999);
  await delay(1);
  assert.equal(asked, 0);
  t.mock.timers.tick(1);
  await until(() => asked === 1);
  assert.deepEqual(log, ['grant']);
  punch.resolve(await peer.socket('peer'));
  const lane = await dial;
  t.after(() => lane.close());
  assert.equal(lane.route, 'p2p');
  assert.equal(withdrawn, 1);
  answer.resolve(true);
  await delay(1);
  assert.deepEqual(log, ['grant']);
  assert.equal(opened.length, 0);
});

test('desktop paths start after 300ms, let direct catch up and dispose the peer and owner socket', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { options, opened, socket } = await fixture();
  const cancel = new CancelController();
  options.signal = cancel.signal;
  options.host.addresses = [address('test.local')];
  options.host.relay = { id: relayId, urls: [RELAY_URL], own: { url: owner } };
  options.relayTargets = [{ origin: owner, sendsToken: false, own: true, pin: null }];
  const direct = Promise.withResolvers(), stages = [], ends = [];
  options.dialer.dialDirect = () => direct.promise;
  options.dialer.dialRelay = () => socket('owner');
  options.openPeer = () => socket('peer');
  options.onStage = stage => stages.push(stage);
  options.onEnded = error => ends.push(error);
  const dial = ClientDataLane.dial(options, rdRequest);
  t.after(async () => { cancel.abort(); await dial.catch(() => {}); });
  t.mock.timers.tick(299);
  assert.deepEqual(stages, ['direct']);
  t.mock.timers.tick(1);
  assert.deepEqual(stages, ['direct', 'p2p', 'ownRelay']);
  await until(() => opened.filter(s => s.messages.length).length === 2);
  t.mock.timers.tick(1100);
  direct.resolve(await socket('direct'));
  const lane = await dial;
  t.after(() => lane.close());
  assert.equal(lane.route, 'direct');
  assert.deepEqual(opened.filter(s => !s.closed).map(s => s.name), ['direct']);
  assert.equal(ends.length, 0);
});

test('desktop and window use the same approval only after rechecking the live grant', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const f = await nodeFixture(t);
  const { options, rd, log, grant } = f;
  let agreed = false, prompts = 0;
  rd.access.rdApproval = async (accountId, node) => {
    assert.equal(accountId, account);
    assert.equal(node, grant.node);
    return { approved: () => agreed, remember: () => { agreed = true; } };
  };
  const consent = async () => { prompts++; return true; };
  const first = await ClientDataLane.dial(options, { ...rdRequest, consent });
  first.close();
  assert.equal(agreed, true, 'remember a checked yes');
  options.controlFeatures = [...features, 'computer-live-v1'];
  f.state.reply.features = options.controlFeatures;
  const { lane } = await ClientDataLane.openComputerLive(options, '01234567-1234-1234-1234-0123456789ab', { consent });
  lane.close();
  assert.equal(prompts, 1);
  agreed = false;
  log.length = 0;
  await assert.rejects(ClientDataLane.dial(options, { ...rdRequest, consent: async () => {
    rd.access.isRdGrantCurrent = () => false;
    return true;
  } }));
  assert.equal(agreed, false);
  assert.deepEqual(log, ['grant']);
});

test('a prepared node loses to a punch, or wins after 3s and cancels the outstanding punch', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  for (const result of ['peer', 'late', 'failedHere']) {
    const { options, log, opened, rd, cancel, socket } = await nodeFixture(t);
    const punch = Promise.withResolvers(), notes = [];
    options.punchFailed = result === 'failedHere';
    options.notePunch = through => notes.push(through);
    options.controlFeatures = [...features, 'p2p-data'];
    let aborted = false;
    options.openPeer = signal => { signal.onCancel(() => { aborted = true; }); return punch.promise; };
    rd.access.rdApproval = async () => ({ approved: () => true, remember: assert.fail });
    const dial = ClientDataLane.dial(options, { ...rdRequest, consent: assert.fail });
    t.after(async () => { cancel.abort(); await dial.catch(() => {}); });
    await delay(1);
    assert.ok(log.includes('dedicated'), 'an approved node dials alongside the punch');
    await until(() => opened[0]?.messages.length);
    if (result === 'peer') {
      punch.resolve(await socket('peer'));
      const lane = await dial;
      assert.equal(lane.route, 'p2p');
      assert.ok(opened[0].closed);
      assert.equal(log.at(-1)[0], 'cancel');
      assert.deepEqual(notes, [true]);
    } else {
      if (result === 'late') t.mock.timers.tick(3000);
      const lane = await dial;
      assert.equal(lane.route, 'rdRelay');
      assert.ok(aborted);
      assert.deepEqual(notes, result === 'late' ? [false] : []);
      assert.equal(opened[0].closed, false);
    }
    cancel.abort();
    assert.ok(opened.every(s => s.closed));
    assert.equal(log.filter(entry => entry[0] === 'cancel').length, 1);
  }
});

test('node close 1000 and 4404 report the host leaving, 44xx refusals are final', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const [code, ending] of [[1000, 'left'], [4404, 'left'], [4403, 'refused'], [4429, 'refused'], [1006, 'lost']]) {
    const { options, opened } = await nodeFixture(t);
    const ended = Promise.withResolvers();
    options.onEnded = ended.resolve;
    await ClientDataLane.dial(options, rdRequest);
    opened[0].disconnect(code);
    assert.equal((await ended.promise).nodeEnd, ending, String(code));
  }
});

test('a replacement uses only the control welcome and never combines replaces with takeOver', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  for (const supports of [true, false]) {
    const { options, opened } = await nodeFixture(t);
    const features = supports ? ['data-lane', 'remote-desktop-replaces'] : ['data-lane'];
    const client = new RemoteDesktopClient({ features, route: 'cloud', hostId: options.host.id });
    const replaces = 'rd_0123456789abcdef';
    const session = await client.open(options, { mode: 'control', takeOver: true, replaces }, {
      consent: async () => true, onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
    });
    session.close();
    const meta = opened[0].messages[1].meta;
    assert.equal(meta.replaces, supports ? replaces : undefined);
    assert.equal(meta.takeOver, supports ? undefined : true);
  }
});

test('the desktop trace times the node and gives a closed vocabulary for errors and networks', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, grant } = await nodeFixture(t);
  const lines = [];
  const write = line => lines.push(line);
  const trace = new kit.ViewerTrace(false, 'wifi', Date.now, write);
  options.trace = trace;
  const lane = await ClientDataLane.dial(options, rdRequest);
  trace.finish('picture', lane.route);
  lane.close();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /network=wifi .*rdRelay=0ms.*listed=0ms.*ask=0ms.*prepare=0ms.*prepared=0ms.*socket=0ms.*welcome=0ms.*picked=0ms.*picture=0ms route=rdRelay/);
  assert.ok(!lines[0].includes(grant.token) && !lines[0].includes(grant.node.id));
  const bad = new kit.ViewerTrace(true, 'secret', Date.now, write);
  bad.mark('secret');
  bad.failed('direct', 'secret');
  bad.finish('secret', 'secret');
  assert.doesNotMatch(lines.join(' '), /secret|Test node|invalid|alice|https|example/);
});

const onChannel = (host, name) => host.messages.find(m => m.target?.channel === 'rd/' + name);
async function acceptStream(host, name) {
  await until(() => onChannel(host, name));
  const open = onChannel(host, name);
  await host.send({ type: 'lane.ack', stream: open.stream, ok: true, initWindow: 256 * 1024 });
  return open;
}

async function openingPaths(t, modern = true, withOwner = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { options, opened, socket } = await fixture();
  const direct = Promise.withResolvers(), cancel = new CancelController();
  const picked = [], controls = [], frames = [], ends = [], punch = [], demotions = [];
  options.signal = cancel.signal;
  options.host.addresses = [address('test.local')];
  options.dialer.dialDirect = () => direct.promise;
  options.openPeer = () => socket('peer');
  if (withOwner) {
    options.host.relay = { id: relayId, urls: [RELAY_URL], own: { url: owner } };
    options.relayTargets = [{ origin: owner, sendsToken: false, own: true, pin: null }];
    options.dialer.dialRelay = () => socket('owner');
  }
  options.selected = route => picked.push(route);
  options.notePunch = ok => punch.push(ok);
  const client = new RemoteDesktopClient({ hostId: options.host.id, route: 'direct',
    features: ['data-lane', ...(modern ? ['remote-desktop-replaces'] : [])] });
  const result = client.open(options, { mode: 'control', takeOver: true }, {
    keepViewOnly: () => demotions.push('view'),
    onControl: event => controls.push(event), onVideo: frame => frames.push(frame),
    onClose: error => ends.push(error), decoderQueueDepth: () => 0, nowUs: () => 0,
  });
  void result.catch(() => {});
  t.after(() => cancel.abort());
  t.mock.timers.tick(300);
  await until(() => punch[0] === true);
  direct.resolve(await socket('direct'));
  const peer = opened.find(s => s.name === 'peer');
  const first = opened.find(s => s.name === 'direct');
  await until(() => onChannel(first, 'control'));
  const control = onChannel(first, 'control');
  const write = message => first.write(control.stream,
    kit.encodeRemoteDesktopControlMessage({ viewerId: control.meta.viewerId, ...message }));
  const startVideo = async () => {
    await acceptStream(first, 'control');
    await until(() => onChannel(first, 'video'));
  };
  async function usePeer() {
    assert.equal(peer.closed, false, 'keep the connected peer until both streams open');
    const next = await acceptStream(peer, 'control');
    assert.notEqual(next.meta.viewerId, control.meta.viewerId);
    assert.deepEqual(picked, []);
    const video = await acceptStream(peer, 'video');
    const session = await result;
    assert.equal(session.viewerId, next.meta.viewerId);
    assert.equal(video.meta.viewerId, session.viewerId);
    assert.deepEqual(picked, ['p2p']);
    assert.equal(first.closed, true);
    assert.equal(session.closed, false);
    assert.deepEqual(ends, []);
    return next.meta;
  }
  return { first, peer, relay: opened.find(s => s.name === 'owner'), result, picked, control,
    write, startVideo, usePeer, controls, frames, ends, demotions };
}

test('direct breaks after welcome and the already connected punch opens the desktop', async t => {
  const f = await openingPaths(t);
  assert.deepEqual(f.picked, [], 'welcome alone cannot select a route');
  f.first.disconnect(1006);
  const next = await f.usePeer();
  assert.equal(next.replaces, f.control.meta.viewerId);
  assert.equal(next.takeOver, undefined);
});

test('a first opening names the first candidate even when only the third opens both streams', async t => {
  const f = await openingPaths(t, true, true);
  assert.equal(f.control.meta.replaces, undefined);
  f.first.disconnect(1006);
  await until(() => onChannel(f.peer, 'control'));
  const second = onChannel(f.peer, 'control').meta;
  assert.equal(second.replaces, f.control.meta.viewerId);
  f.peer.disconnect(1006);
  const third = await acceptStream(f.relay, 'control');
  assert.equal(third.meta.replaces, f.control.meta.viewerId, 'the first viewer remains the replacement target');
  assert.equal(third.meta.takeOver, undefined);
  await acceptStream(f.relay, 'video');
  assert.equal((await f.result).viewerId, third.meta.viewerId);
  assert.deepEqual(f.picked, ['ownRelay']);
});

test('video open timeout keeps the punch and isolates early and late direct events', async t => {
  const f = await openingPaths(t);
  await f.startVideo();
  await f.write({ type: 'session.ready', activeDisplayIndex: 0, mode: 'control' });
  await f.first.send({ type: 'ping' });
  await until(() => f.first.messages.some(m => m.type === 'pong'));
  t.mock.timers.tick(15000);
  const next = await f.usePeer();
  await f.write({ type: 'mode.changed', mode: 'view' });
  await f.write({ type: 'session.closed', reason: 'host_disconnected' });
  await f.first.write(onChannel(f.first, 'video').stream, kit.encodeRemoteDesktopVideoFrame({
    kind: 'jpeg', seq: 1, timestampUs: 10, displayIndex: 0, width: 300, height: 200,
    hardwareEncoded: false, cursorIncluded: false, payload: Uint8Array.of(1),
  }));
  f.first.disconnect(1006);
  await f.peer.write(onChannel(f.peer, 'control').stream, kit.encodeRemoteDesktopControlMessage({
    type: 'session.ready', viewerId: next.viewerId, activeDisplayIndex: 0, mode: 'control',
  }));
  await until(() => f.controls.some(event => event.viewerId === next.viewerId));
  assert.deepEqual(f.controls.map(event => event.viewerId), [next.viewerId]);
  assert.deepEqual(f.demotions, [], 'ignore a demotion from the retired path');
  assert.deepEqual(f.frames, []);
  assert.deepEqual(f.ends, []);
});

for (const modern of [true, false]) {
  test('view-only during setup follows the next viewer ' + (modern ? 'with replaces' : 'on an old host'), async t => {
    const f = await openingPaths(t, modern);
    await f.startVideo();
    await f.write({ type: 'session.ready', activeDisplayIndex: 0, mode: 'control' });
    await f.write({ type: 'mode.changed', mode: 'view' });
    await f.first.send({ type: 'ping' });
    await until(() => f.first.messages.some(m => m.type === 'pong'));
    assert.deepEqual(f.demotions, ['view'], 'apply the demotion before switching paths');
    f.first.disconnect(1006);
    const next = await f.usePeer();
    assert.equal(next.replaces, modern ? f.control.meta.viewerId : undefined);
    assert.equal(next.takeOver, undefined);
    assert.equal(next.mode, 'view');
    assert.deepEqual(f.demotions, ['view']);
    assert.deepEqual(f.controls, []);
  });
}

for (const end of ['host_disconnected', 'permission_lost', 'remote_off', 'forbidden']) {
  test('no other path opens when the host stops setup with ' + end, async t => {
    const f = await openingPaths(t);
    await f.startVideo();
    if (end === 'host_disconnected') await f.write({ type: 'session.closed', reason: end });
    if (end === 'permission_lost') await f.write({ type: 'notice', code: end });
    if (end === 'remote_off') await f.first.send({ type: 'closing', reason: end });
    if (end === 'forbidden') await f.first.send({ type: 'lane.ack', ok: false,
      stream: onChannel(f.first, 'video').stream, error: { code: end, message: 'Denied' } });
    await until(() => f.peer.closed || onChannel(f.peer, 'control'));
    assert.deepEqual(f.picked, [], 'no route was established');
    await assert.rejects(f.result);
    assert.equal(f.peer.closed, true);
    assert.equal(onChannel(f.peer, 'control'), undefined);
    if (end === 'host_disconnected') assert.equal(f.controls.at(-1).reason, end);
    if (end === 'permission_lost') assert.equal(f.controls.at(-1).code, end);
  });
}

test('a pending node question lasts through control and is withdrawn only after video opens', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, socket, opened, log } = await nodeFixture(t);
  options.controlFeatures = [...features, 'p2p-data'];
  const peer = Promise.withResolvers(), answer = Promise.withResolvers();
  options.openPeer = () => peer.promise;
  const events = [];
  const client = new RemoteDesktopClient({ hostId: options.host.id, route: 'cloud', features });
  const result = client.open(options, { mode: 'view' }, {
    consent: () => { events.push('ask'); return answer.promise; }, withdraw: () => events.push('withdraw'),
    onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
  });
  void result.catch(() => {});
  t.mock.timers.tick(3000);
  await until(() => events.length);
  peer.resolve(await socket('peer'));
  await acceptStream(opened[0], 'control');
  await until(() => onChannel(opened[0], 'video'));
  assert.deepEqual(events, ['ask'], 'the question still matters until video opens');
  await acceptStream(opened[0], 'video');
  const session = await result;
  assert.deepEqual(events, ['ask', 'withdraw']);
  answer.resolve(true);
  await delay(1);
  assert.deepEqual(log, ['grant']);
  session.close();
});

test('an old host stays view-only across two failed paths and only the winning ready event is published', async t => {
  const f = await openingPaths(t, false, true);
  await f.startVideo();
  await f.write({ type: 'session.ready', activeDisplayIndex: 0, mode: 'view' });
  await f.first.send({ type: 'ping' });
  await until(() => f.first.messages.some(m => m.type === 'pong'));
  assert.equal(f.peer.closed, false, 'a punch is still available');
  f.first.disconnect(1006);
  await until(() => onChannel(f.peer, 'control'));
  assert.equal(onChannel(f.peer, 'control').meta.mode, 'view');
  f.peer.disconnect(1006);
  const control = await acceptStream(f.relay, 'control');
  assert.equal(control.meta.mode, 'view', 'read-only survives a second lost path');
  assert.equal(control.meta.takeOver, undefined);
  assert.equal(control.meta.replaces, undefined);
  await f.relay.write(control.stream, kit.encodeRemoteDesktopControlMessage({
    type: 'session.ready', viewerId: control.meta.viewerId, activeDisplayIndex: 0, mode: 'view',
  }));
  await acceptStream(f.relay, 'video');
  const session = await f.result;
  assert.deepEqual(f.picked, ['ownRelay']);
  assert.deepEqual(f.controls.map(e => e.viewerId), [session.viewerId]);
  assert.equal(new Set([f.control.meta.viewerId, onChannel(f.peer, 'control').meta.viewerId, session.viewerId]).size, 3);
});

test('a lost punch cannot hide a later node approval timeout', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, socket, opened, log } = await nodeFixture(t);
  options.controlFeatures = [...features, 'p2p-data'];
  const peer = Promise.withResolvers(), asked = Promise.withResolvers();
  options.openPeer = () => opened.length ? Promise.reject(new Error('offline')) : peer.promise;
  const client = new RemoteDesktopClient({ hostId: options.host.id, route: 'cloud', features,
    request: async () => ({ enabled: true }) });
  const result = client.open(options, { mode: 'view' }, {
    consent: () => { asked.resolve(); return new Promise(() => {}); },
    onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
  }).catch(error => error);
  t.mock.timers.tick(3000);
  await asked.promise;
  peer.resolve(await socket('peer'));
  await acceptStream(opened[0], 'control');
  await until(() => onChannel(opened[0], 'video'));
  opened[0].disconnect(1006);
  await delay(1);
  t.mock.timers.tick(120000);
  assert.equal((await result).relay, 'approval-timeout', 'the last refusal still ends the opening');
  assert.deepEqual(log, ['grant']);
});

async function openingNode(t, waiting = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, rd, opened, log, state, socket, notify } = await nodeFixture(t);
  const punch = Promise.withResolvers(), picked = [];
  let canceled = false;
  options.punchFailed = !waiting;
  let welcomed = false;
  options.onStage = route => { if (route === 'rdRelay') welcomed = true; };
  options.controlFeatures = [...features, 'p2p-data'];
  options.openPeer = signal => {
    signal.onCancel(() => { canceled = true; });
    return punch.promise;
  };
  options.canRetryNode = () => true;
  options.selected = route => picked.push(route);
  options.dialer.dialRdRelay = () => socket('node', state.reply);
  rd.access.rdApproval = async () => ({ approved: () => true, remember: assert.fail });
  const client = new RemoteDesktopClient({ hostId: options.host.id, features, route: 'cloud',
    request: async () => ({ enabled: true }) });
  const result = client.open(options, { mode: 'control' }, {
    consent: assert.fail, onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
  });
  void result.catch(() => {});
  await until(() => welcomed);
  const node = opened[0];
  if (!waiting) {
    await acceptStream(node, 'control');
    await until(() => onChannel(node, 'video'));
  }
  return { node, log, picked, result, socket, punch, opened, canceled: () => canceled,
    revoke() { rd.access.isRdGrantCurrent = () => false; notify(); } };
}

for (const [code, reason] of [[4430, 'busy'], [4403, 'forbidden'], [4429, 'refused'], [null, 'revoked']]) {
  test('a node that is ' + reason + ' during video setup leaves the punch in progress', async t => {
    const f = await openingNode(t);
    if (code === null) f.revoke();
    else f.node.disconnect(code);
    await until(() => f.node.closed);
    await delay(1);
    assert.equal(f.canceled(), false, 'node refusal must leave the punch running');
    t.mock.timers.tick(1100);
    await delay(1);
    assert.equal(f.log.filter(event => event[0] === 'prepare').length, 1, 'never retry a refused node');
    assert.equal(f.log.filter(event => event[0] === 'cancel').length, 1);
    f.punch.resolve(await f.socket('peer'));
    const peer = f.opened.at(-1);
    await acceptStream(peer, 'control');
    await acceptStream(peer, 'video');
    const session = await f.result;
    assert.deepEqual(f.picked, ['p2p']);
    assert.equal(session.viewerId, onChannel(peer, 'control').meta.viewerId);
    assert.equal(session.closed, false);
    session.close();
  });
}

test('a busy node still explains the failure when the remaining punch also breaks', async t => {
  const f = await openingNode(t);
  f.node.disconnect(4430);
  await delay(1);
  f.punch.resolve(await f.socket('peer'));
  const peer = f.opened.at(-1);
  await until(() => peer.closed || onChannel(peer, 'control'));
  assert.ok(onChannel(peer, 'control'), 'try the remaining route before reporting capacity');
  peer.disconnect(1006);
  await assert.rejects(f.result, error => error instanceof DataLaneFailure && error.relay === 'busy' &&
    error.nodeEnd === 'refused' && error.nodeName === 'Test node' && error.maxStreams === rdEntry.rd.maxStreams);
  assert.deepEqual(f.picked, []);
});

test('a host forbidding the video stream over a node ends the entire dial', async t => {
  const f = await openingNode(t);
  await f.node.send({ type: 'lane.ack', stream: onChannel(f.node, 'video').stream, ok: false,
    error: { code: 'forbidden', message: 'Denied', data: { reason: 'rd_owner_disconnected' } } });
  await until(() => f.node.closed);
  await delay(1);
  assert.equal(f.canceled(), true, 'a host refusal must stop the punch even over a node');
  await assert.rejects(f.result, { code: 'forbidden', dataReason: 'rd_owner_disconnected' });
  assert.deepEqual(f.picked, []);
});

for (const reason of ['remote_off', 'removed', 'rejected']) {
  test('a host refusal on a waiting punch stops all paths immediately: ' + reason, async t => {
    const f = await openingPaths(t, true, true);
    await f.startVideo();
    await f.peer.send({ type: 'closing', reason });
    await until(() => f.peer.closed);
    assert.ok(f.first.closed, 'stop the video open without waiting for the direct path to break');
    assert.ok(f.relay.closed);
    await assert.rejects(f.result, e => e instanceof DataLaneForbidden && e.message === reason);
    assert.equal(onChannel(f.relay, 'control'), undefined);
    assert.deepEqual(f.picked, []);
  });
}

test('a lost waiting punch still leaves the owner route available', async t => {
  const f = await openingPaths(t, true, true);
  await f.startVideo();
  f.peer.disconnect(1006);
  await until(() => f.peer.closed);
  assert.equal(f.first.closed, false);
  f.first.disconnect(1006);
  await acceptStream(f.relay, 'control');
  await acceptStream(f.relay, 'video');
  const session = await f.result;
  assert.deepEqual(f.picked, ['ownRelay']);
  session.close();
});

test('the computer can refuse a desktop before welcome even through a node', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, state, opened } = await nodeFixture(t);
  state.reply = { type: 'closing', reason: 'removed' };
  await assert.rejects(ClientDataLane.dial(options, rdRequest), DataLaneForbidden);
  assert.equal(opened[0].closed, true);
});

async function waitingNode(t) {
  const f = await openingNode(t, true);
  f.punch.resolve(await f.socket('peer'));
  const peer = f.opened.at(-1);
  await acceptStream(peer, 'control');
  await until(() => onChannel(peer, 'video'));
  assert.equal(onChannel(f.node, 'control'), undefined);
  return { ...f, peer };
}

for (const [code, reason] of [[4430, 'busy'], [4403, 'forbidden'], [null, 'policy'], [4431, 'account-limit']]) {
  test('a waiting node explains the last failure after ' + reason, async t => {
    const f = await waitingNode(t);
    if (code === null) f.revoke();
    else f.node.disconnect(code);
    assert.equal(f.peer.closed, false);
    f.peer.disconnect(1006);
    await assert.rejects(f.result, e => {
      assert.ok(e instanceof DataLaneFailure, 'report the node refusal, not just the lost punch');
      assert.equal(e.relay, reason);
      assert.equal(e.nodeEnd, code === null ? undefined : 'refused');
      assert.equal(e.nodeName, 'Test node');
      assert.equal(e.maxStreams, rdEntry.rd.maxStreams);
      assert.equal(e.peer.kind, 'handshake');
      return true;
    });
    assert.deepEqual(f.picked, []);
    assert.equal(f.log.filter(entry => entry[0] === 'cancel').length, 1);
  });
}

test('a waiting node refusal does not interrupt the punch that opens both streams', async t => {
  const f = await waitingNode(t);
  f.node.disconnect(4430);
  await acceptStream(f.peer, 'video');
  const session = await f.result;
  assert.deepEqual(f.picked, ['p2p']);
  assert.equal(session.closed, false);
  session.close();
});

test('a host refusal through a waiting node stops the punch', async t => {
  const f = await waitingNode(t);
  await f.node.send({ type: 'closing', reason: 'remote_off' });
  await until(() => f.node.closed);
  assert.equal(f.peer.closed, true);
  await assert.rejects(f.result, DataLaneForbidden);
});

for (const reason of ['busy', 'account-limit']) {
  test('a full node from the last picture reports ' + reason + ' at preparation', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
    const { options, rd } = await nodeFixture(t);
    options.lastRoute = 'rdRelay';
    options.controlFeatures = [...features, 'p2p-data'];
    let punches = 0;
    options.openPeer = async () => { punches++; throw new Error('unreachable'); };
    rd.access.rdApproval = async () => ({ approved: () => true });
    rd.prepare = async () => reason;
    await assert.rejects(ClientDataLane.dial(options, rdRequest), e =>
      e instanceof DataLaneFailure && e.relay === reason && e.nodeName === 'Test node');
    assert.equal(punches, 0, 'report capacity on the previous route without another punch');
  });
}

test('a later failed direct dial cannot turn a waiting node limit into a refusal of the punch', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: vectors.now });
  const { options, rd, socket, opened } = await nodeFixture(t);
  const direct = Promise.withResolvers(), prepared = Promise.withResolvers();
  options.lastRoute = 'rdRelay';
  options.host.addresses = [address('test.local')];
  options.dialer.dialDirect = () => direct.promise;
  options.controlFeatures = [...features, 'p2p-data'];
  options.openPeer = () => socket('peer');
  rd.access.rdApproval = async () => ({ approved: () => true });
  rd.prepare = () => prepared.promise;
  let welcomed = false;
  options.onStage = route => { if (route === 'rdRelay') welcomed = true; };
  const client = new RemoteDesktopClient({ hostId: options.host.id, features, route: 'cloud',
    request: async () => ({ enabled: true }) });
  const result = client.open(options, { mode: 'view' }, {
    consent: assert.fail, onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
  });
  void result.catch(() => {});
  t.mock.timers.tick(300);
  await until(() => opened.length);
  const peer = opened[0];
  await acceptStream(peer, 'control');
  await until(() => onChannel(peer, 'video'));
  prepared.resolve();
  await until(() => welcomed);
  opened[1].disconnect(4431);
  direct.reject(new Error('direct unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peer.closed, false, 'a waiting node cannot veto the opening punch');
  await acceptStream(peer, 'video');
  const session = await result;
  assert.equal(session.viewerId, onChannel(peer, 'control').meta.viewerId);
  session.close();
});

test('queued clipboard sends are discarded before sealing and refund credit without closing the node', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
  const { options, opened } = await nodeFixture(t);
  const lane = await ClientDataLane.dial(options, rdRequest);
  t.after(() => lane.close());
  const open = channel => lane.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_PLUGIN_ID, channel },
    { meta: { viewerId: rdRequest.viewerId, v: 1 } });
  const control = await open('rd/control'), video = await open('rd/video'), clip = await open('rd/clip');
  const peer = opened[0], gate = Promise.withResolvers();
  peer.blockWrites = gate.promise;
  const busy = control.write(Uint8Array.of(1));
  let live = true;
  const credit = clip.sendCredit;
  const frame = clip.write(Uint8Array.of(2), { current: () => live, partial: () => assert.fail() });
  assert.equal(clip.sendCredit, credit - 1);
  live = false;
  gate.resolve();
  await Promise.all([busy, frame]);
  assert.equal(clip.sendCredit, credit);
  await control.write(Uint8Array.of(3));
  await clip.write(Uint8Array.of(4));
  assert.deepEqual(peer.messages.filter(m => m.type === 'bytes').map(m => m.stream),
    [control.id, control.id, clip.id]);
  assert.equal(video.closed || peer.closed, false);
});
