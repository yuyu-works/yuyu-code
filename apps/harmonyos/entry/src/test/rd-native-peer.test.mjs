import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as kit from '@yuyu/kit';

const source = readFileSync(new URL('../main/ets/state/LibDataChannelPeerSystem.ets', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const adapter = new Function(...Object.keys(kit), 'createPeer',
  stripTypeScriptTypes(source) + '\nreturn LibDataChannelPeerSystem;');

const sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:0\r\n';
const candidate = 'candidate:1 1 UDP 100 local.invalid 12001 typ host';
const high = 256 * 1024 + 1;
const frame = v => Uint8Array.of(0, v, 0).subarray(1, 2);

function harness(t) {
  const f = { servers: [], closed: 0, labels: [], removed: [], sent: [], amounts: new Map(), answers: [], ice: [] };
  const native = {
    createChannel(label) { return f.labels.push(label) - 1; },
    offer() { return true; },
    answer(text) { f.answers.push(text); return true; },
    candidate(text, mid) { f.ice.push([text, mid]); return true; },
    bufferedAmount(id) { return f.amounts.get(id) ?? 0; },
    send(id, bytes) { f.sent.push([id, ...bytes]); return true; },
    closeChannel(id) { f.removed.push(id); },
    close() { f.closed++; },
  };
  function createPeer(servers, receive) {
    f.selected = servers;
    f.emit = (type, id = 0, text = '', data) => receive({ type, id, text, mid: '0', data });
    f.open = id => f.emit('open', id);
    f.read = (id, data) => f.emit('message', id, '', data);
    return native;
  }
  const System = adapter(...Object.values(kit), createPeer);
  f.system = new System(() => f.servers);
  f.native = native;
  f.peer = () => {
    const peer = f.system.createPeerConnection(f.servers);
    t.after(() => peer.close());
    return peer;
  };
  return f;
}

test('media uses a separate native peer with the same STUN policy and preserves frame buffers', () => {
  const create = new Function(...Object.keys(kit), 'createPeer',
    stripTypeScriptTypes(source) + '\nreturn createMediaPeer;');
  const picture = { type: 'picture', data: frame(7) };
  const events = [];
  const peer = { openMedia() { return true; } };
  const factory = create(...Object.values(kit), (servers, receive) => {
    assert.deepEqual(servers, ['stun:example.invalid:3478']);
    receive(picture);
    return peer;
  });
  assert.equal(factory(['turn:one.invalid', 'stuns:two.invalid', 'stun:example.invalid:3478'],
    event => events.push(event)), peer);
  assert.equal(events[0].data, picture.data);
});

test('snapshot up to three STUN hosts without TURN, credentials or a stuns downgrade', t => {
  const f = harness(t);
  f.servers = ['turn:one.invalid:1', 'two.invalid:2', 'StUnS:three.invalid', 'stun:user@four.invalid',
    'two.invalid:5', 'stun:six.invalid', 'turns:seven.invalid', 'eight.invalid:8', 'nine.invalid:9'];
  const expected = ['stun:two.invalid:2', 'stun:six.invalid', 'stun:eight.invalid:8'];
  assert.deepEqual(f.system.stunServers(), expected);
  const pc = f.peer();
  assert.deepEqual(f.selected, expected);
  f.servers = [];
  assert.deepEqual(f.system.stunServers(), []);
  assert.throws(() => pc.createDataChannel(kit.P2P_LABEL, false));
  assert.throws(() => pc.setRemoteAnswer(sdp + 'a=' + candidate.replace('host', 'relay')));
  assert.throws(() => pc.addIceCandidate(candidate.replace('host', 'relay'), '0'));
  assert.deepEqual([f.labels, f.answers, f.ice], [[], [], []]);
});

test('offer, ICE, early handshake frames and incoming sibling round trip through PeerOffer', async t => {
  const f = harness(t);
  const sent = [];
  const sibling = Promise.withResolvers();
  const offer = new kit.PeerOffer({
    system: f.system,
    send: message => sent.push(message),
    onDataChannel: (transport, label) => sibling.resolve({ transport, label }),
  });
  t.after(() => offer.close());
  const opening = offer.openData();
  f.emit('candidate', 0, candidate);
  f.emit('offer', 0, sdp);
  const { id } = sent[0];
  assert.deepEqual(sent, [{ type: 'p2p.offer', id, sdp }, { type: 'p2p.candidate', id, candidate, mid: '0' }]);
  offer.receive({ type: 'p2p.candidate', id, candidate, mid: '0' });
  offer.receive({ type: 'p2p.answer', id, sdp });
  assert.deepEqual(f.answers, [sdp]);
  assert.deepEqual(f.ice, [[candidate, '0']]);
  const first = frame(1);
  f.read(0, first);
  first.fill(9);
  f.open(0);
  f.read(0, frame(2));
  f.emit('channel', 8, kit.P2P_LABEL);
  f.read(8, frame(3));
  f.open(8);
  const data = await opening;
  const control = await sibling.promise;
  assert.equal(control.label, kit.P2P_LABEL);
  const frames = [];
  data.onFrame(bytes => frames.push(...bytes));
  control.transport.onFrame(bytes => frames.push(...bytes));
  assert.deepEqual(frames, [1, 2, 3]);
  f.native.send = (channel, bytes) => { queueMicrotask(() => f.read(channel, bytes)); return true; };
  await data.send(frame(4));
  await control.transport.send(frame(5));
  assert.deepEqual(frames, [1, 2, 3, 4, 5]);
  f.emit('channel', 9, 'unknown');
  f.emit('channel', 10, kit.P2P_LABEL);
  assert.deepEqual(f.removed, [9, 10]);
  data.close();
  assert.equal(f.closed, 0);
  control.transport.close();
  assert.equal(f.closed, 1);
  f.read(8, frame(6));
  assert.equal(frames.length, 5);
});

test('early binary frames are bounded and drain in order across callback replacement', t => {
  const f = harness(t);
  const pc = f.peer();
  const events = [];
  const channel = pc.createDataChannel(kit.P2P_DATA_LABEL, true);
  const callbacks = { onError: () => events.push('error'), onClose: () => events.push('close') };
  channel.setCallbacks(callbacks);
  f.open(0);
  for (let i = 0; i < 16; i++) f.read(0, frame(i));
  channel.setCallbacks({ ...callbacks, onMessage(data) { events.push(...data); channel.setCallbacks(null); } });
  assert.deepEqual(events, [0]);
  channel.setCallbacks({ ...callbacks, onMessage: data => events.push(...data) });
  assert.deepEqual(events, Array.from({ length: 16 }, (_, i) => i));
  channel.setCallbacks(callbacks);
  for (let i = 0; i < 17; i++) f.read(0, frame(i));
  f.emit('closed', 0);
  assert.ok(channel.isClosed);
  assert.equal(events.at(-1), 'error');
  assert.equal(events.length, 17);
  assert.deepEqual(f.removed, [0]);
});

test('backpressure preserves subarrays and order; close rejects all outstanding sends', async t => {
  const f = harness(t);
  const pc = f.peer();
  const channel = pc.createDataChannel(kit.P2P_LABEL, true);
  f.open(0);
  f.amounts.set(0, high);
  const bytes = frame(6);
  const pending = [channel.send(bytes), channel.send(frame(7))];
  bytes.fill(99);
  f.emit('low', 0);
  assert.deepEqual(f.sent, []);
  f.amounts.set(0, high - 1);
  f.emit('low', 0);
  await Promise.all(pending);
  assert.deepEqual(f.sent, [[0, 6], [0, 7]]);
  f.amounts.set(0, high);
  const waiting = [channel.send(frame(8)), channel.send(frame(9))];
  pc.close();
  pc.close();
  f.amounts.set(0, 0);
  f.emit('low', 0);
  await Promise.all(waiting.map(p => assert.rejects(p)));
  await assert.rejects(channel.send(frame(10)));
  assert.equal(f.closed, 1);
  assert.equal(f.sent.length, 2);
});

test('an empty candidate mid addresses the single data section', t => {
  const f = harness(t);
  const pc = f.peer();
  pc.addIceCandidate(candidate, '');
  assert.deepEqual(f.ice, [[candidate, '0']]);
});

test('a lost low-water notification cannot hold writes forever', async t => {
  const f = harness(t);
  const pc = f.peer();
  const channel = pc.createDataChannel(kit.P2P_DATA_LABEL, true);
  f.open(0);
  f.amounts.set(0, high);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const blocked = channel.send(frame(3));
  const rejected = assert.rejects(blocked, { name: 'P2pPunchError' });
  t.mock.timers.tick(15_000);
  assert.equal(channel.isClosed, true);
  await rejected;
  f.amounts.set(0, 0);
  f.emit('low', 0);
  assert.deepEqual(f.sent, []);
});

test('native failure cancels an opening peer with its diagnosis and ignores late events', async t => {
  const f = harness(t);
  const offer = new kit.PeerOffer({ system: f.system, send: () => {} });
  t.after(() => offer.close());
  const opening = offer.openControl();
  f.emit('failed', 0, 'ice_failed');
  f.emit('failed', 0, 'closed');
  f.open(0);
  // With no STUN servers here, no candidate could have crossed networks.
  await assert.rejects(opening, e => e.reason === 'no_stun');
  assert.equal(f.closed, 1);
});

test('malformed frames and native send failures notify once and close only the affected channel', async t => {
  const f = harness(t);
  const pc = f.peer();
  const errors = [];
  for (const [id, bad] of [undefined, new Uint8Array(), new Uint8Array(65536), -1, false].entries()) {
    const channel = pc.createDataChannel(kit.P2P_LABEL, true);
    channel.setCallbacks({ onError: () => errors.push(id), onClose: () => errors.push(-1) });
    f.open(id);
    if (bad === -1 || bad === false) {
      if (bad === -1) f.amounts.set(id, -1);
      else f.native.send = () => false;
      await assert.rejects(channel.send(frame(9)));
    } else {
      f.read(id, bad);
    }
    assert.ok(channel.isClosed);
    f.emit('closed', id);
    assert.equal(pc.isClosed, false);
  }
  assert.deepEqual(errors, [0, 1, 2, 3, 4]);
});

test('opening cancellation releases the native peer once and drops late signaling', async t => {
  const f = harness(t);
  const signal = new kit.CancelController();
  const sent = [];
  const offer = new kit.PeerOffer({ system: f.system, send: message => { sent.push(message); } });
  t.after(() => offer.close());
  const opening = offer.openControl(signal.signal);
  f.emit('offer', 0, sdp);
  signal.abort();
  await assert.rejects(opening, e => e.reason === 'closed');
  f.emit('candidate', 0, candidate);
  f.emit('offer', 0, sdp);
  f.open(0);
  assert.deepEqual(sent.map(m => m.type), ['p2p.offer', 'p2p.close']);
  assert.deepEqual(f.removed, [0]);
  assert.equal(f.closed, 1);
});

test('native creation and signaling refusals reject without creating a channel or emitting an offer', t => {
  const f = harness(t);
  const pc = f.peer();
  f.native.createChannel = () => -1;
  f.native.offer = f.native.answer = f.native.candidate = () => false;
  const rejected = e => e instanceof kit.P2pPunchError && e.reason === 'ice_failed';
  assert.throws(() => pc.createDataChannel(kit.P2P_LABEL, true), rejected);
  assert.throws(() => pc.createOffer(), rejected);
  assert.throws(() => pc.setRemoteAnswer(sdp), rejected);
  assert.throws(() => pc.addIceCandidate(candidate, '0'), rejected);
  assert.deepEqual(f.removed, []);
});

test('a full outgoing queue fails all writes and does not affect its sibling', async t => {
  const f = harness(t);
  const pc = f.peer();
  const data = pc.createDataChannel(kit.P2P_DATA_LABEL, true);
  const control = pc.createDataChannel(kit.P2P_LABEL, true);
  f.open(0);
  f.open(1);
  f.amounts.set(0, high);
  const waiting = Array.from({ length: 17 }, (_, i) => data.send(frame(i)));
  await Promise.all(waiting.map(p => assert.rejects(p)));
  assert.equal(data.isClosed, true);
  await control.send(frame(17));
  assert.deepEqual(f.sent, [[1, 17]]);
});

test('duplicate opens and stale events from a retired handle cannot affect a replacement', t => {
  const f = harness(t);
  const pc = f.peer();
  const events = [];
  function attach(label) {
    const channel = pc.createDataChannel(kit.P2P_DATA_LABEL, true);
    channel.setCallbacks({
      onOpen: () => events.push(label + ' open'),
      onClose: () => events.push(label + ' closed'),
      onError: () => events.push(label + ' error'),
      onMessage: data => events.push(...data),
    });
    return channel;
  }
  attach('first');
  f.open(0);
  f.open(0);
  f.emit('closed', 0);
  const second = attach('second');
  f.read(1, frame(2));
  f.open(0);
  f.read(0, frame(99));
  f.emit('low', 0);
  f.emit('closed', 0);
  assert.deepEqual(events, ['first open', 'first closed']);
  f.open(1);
  f.open(1);
  second.close();
  assert.deepEqual(events, ['first open', 'first closed', 'second open', 2, 'second closed']);
  assert.deepEqual(f.removed, [0, 1]);
});
