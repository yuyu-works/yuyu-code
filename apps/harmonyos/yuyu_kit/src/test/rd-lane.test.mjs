import assert from 'node:assert/strict';
import test from 'node:test';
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
      onClose(fn) { notifyClose = fn; },
      close() { record.closed = true; notifyClose?.(0, ''); },
      async send(frame) {
        if (channel) return channel.receive(frame);
        if (name === 'silent') return;
        await handshake.readMessage(frame);
        assert.deepEqual(handshake.remoteStaticKey, options.deviceKey.publicKey);
        const reply = await handshake.writeMessage();
        channel = new EncryptedChannel(await handshake.split(), {
          write(bytes) { deliver(bytes); },
          end() {},
          message(message) {
            record.messages.push(message.value);
            if (message.value.type === 'hello' && response) {
              return channel.send({ kind: 'json', value: response });
            }
          },
        });
        deliver(reply);
      },
    };
  }
  return { options, socket, opened };
}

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
