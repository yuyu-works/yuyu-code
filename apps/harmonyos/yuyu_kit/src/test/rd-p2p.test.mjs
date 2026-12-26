import assert from 'node:assert/strict';
import test from 'node:test';
import { CancelController } from '../main/ets/transport/Transport.ts';
import {
  MAX_P2P_CANDIDATES, P2P_DATA_LABEL, P2P_LABEL, P2pBackoff, P2pPunchError, PeerOffer,
  diagnoseNatFromCandidates, normalizeStunUrl, onlyDataSection, parseP2p, selectStunServers,
} from '../main/ets/remote-desktop/P2P.ts';
import * as kit from '../main/ets/index.ts';
import { candidate, FakeChannel, FakePeer, sdp } from './rd-p2p-fixture.mjs';

const mapped = 'candidate:2 1 udp 101 mapped.invalid 11000 typ srflx raddr local.invalid rport 12001';
const shifted = mapped.replace('11000', '11001');
const servers = ['a.invalid:17001', 'stuns:b.invalid', 'turn:blocked.invalid:17002'];

test('P2P signaling admits one bounded data section and no other media, relay or multiline candidates', () => {
  const offer = { type: 'p2p.offer', id: 'sample-id', sdp };
  assert.deepEqual(parseP2p(offer), offer);
  for (const malformed of ['v=0', sdp + sdp, sdp + 'm=audio 9 RTP', sdp + '\r m=video 9 RTP',
    sdp + 'a=x:' + '\u754c'.repeat(5600), sdp + 'a=' + candidate.replace('host', 'relay'),
    sdp + ('a=' + candidate + '\r\n').repeat(MAX_P2P_CANDIDATES + 1)]) {
    assert.equal(onlyDataSection(malformed), false);
    assert.equal(parseP2p({ ...offer, type: 'p2p.answer', sdp: malformed }), null);
  }
  assert.equal(parseP2p({ ...offer, id: '../x' }), null);
  assert.equal(parseP2p({ ...offer, id: 'a'.repeat(65) }), null);
  const ice = { type: 'p2p.candidate', id: 'sample', mid: '0', candidate };
  assert.deepEqual(parseP2p({ ...ice, candidate: 'a=' + candidate }), ice);
  assert.equal(parseP2p({ ...ice, candidate: candidate + '\nm=audio' }), null);
  assert.equal(parseP2p({ ...ice, candidate: candidate + '\u754c'.repeat(175) }), null);
  assert.equal(parseP2p({ ...ice, mid: 'x'.repeat(65) }), null);
  assert.equal(parseP2p({ ...ice, candidate: candidate.replace('host', 'relay') }), null);
  assert.deepEqual(parseP2p({ type: 'p2p.close', id: 'x', reason: 'unrecognized' }),
    { type: 'p2p.close', id: 'x' });
});

test('P2P selects at most three distinct STUN hosts and ranks by RTT while retaining IPv6', () => {
  for (const entry of ['turns:b.invalid', 'TuRn:17001', 'stun:turn:a.invalid:17001',
    'https://a.invalid', 'stun:bad@a.invalid', 'a.invalid:0', 'a.invalid:65536', 'stun:a.invalid:0',
    'a.invalid', 'stun:a.invalid?transport=tcp', 'stun:a.invalid\nstun:b.invalid']) {
    assert.equal(normalizeStunUrl(entry), null);
  }
  assert.deepEqual(selectStunServers(servers), ['stun:a.invalid:17001', 'stuns:b.invalid']);
  const ipv6 = 'stun:[2001:db8::1]:17003';
  const selected = selectStunServers([...servers, 'a.invalid:17004', 'c.invalid:17005', ipv6],
    { max: 30, rtt: (url) => url.includes('17004') ? 2 : url.includes('17005') ? 1 : null });
  assert.deepEqual(selected, ['stun:c.invalid:17005', 'stun:a.invalid:17004', ipv6]);
});

test('NAT diagnostics compare distinct UDP mappings on the same local socket', () => {
  assert.equal(diagnoseNatFromCandidates([candidate], true, 'timeout'), 'udp_blocked');
  assert.equal(diagnoseNatFromCandidates([candidate], false, 'timeout'), 'no_stun');
  assert.equal(diagnoseNatFromCandidates([candidate], false, 'ice_failed'), 'no_stun');
  assert.equal(diagnoseNatFromCandidates(['a=' + mapped, shifted], true, 'timeout'), 'symmetric_nat');
  for (const other of [mapped, shifted.replace('12001', '12002'), shifted.replace('udp', 'tcp')]) {
    assert.equal(diagnoseNatFromCandidates([mapped, other], true, 'ice_failed'), 'ice_failed');
  }
});

test('P2P exponential backoff resets on success, doubles on rate limit and caps at one minute', () => {
  let now = 20;
  const backoff = new P2pBackoff(() => now);
  for (const delay of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    assert.equal(backoff.recordFailure('timeout'), delay);
    now += 10;
    assert.equal(backoff.retryAfterMs(), delay - 10);
    now += delay;
    assert.equal(backoff.retryAfterMs(), 0);
  }
  backoff.recordSuccess();
  assert.equal(backoff.recordFailure('rate_limited'), 4000);
});

function fixture(t, options = {}) {
  const sent = [];
  const peers = [];
  const offer = new PeerOffer({
    system: {
      stunServers: () => servers,
      createPeerConnection: (stun) => {
        assert.deepEqual(stun, ['stun:a.invalid:17001', 'stuns:b.invalid']);
        const pc = new FakePeer();
        peers.push(pc);
        return pc;
      },
    },
    send: message => { sent.push(message); },
    ...options,
  });
  t.after(() => offer.close());
  const answer = () => offer.receive({ type: 'p2p.answer', id: sent.at(-1).id, sdp });
  return { sent, peers, offer, answer };
}

function failed(reason) {
  return error => error instanceof P2pPunchError && error.reason === reason;
}

test('P2P sends offer before ICE, applies the matching answer once and bounds each candidate queue', async t => {
  const { offer, sent, peers, answer } = fixture(t);
  const opening = offer.openData();
  const [pc] = peers;
  const [channel] = pc.channels;
  const { id } = sent[0];
  assert.deepEqual(sent, [{ type: 'p2p.offer', id, sdp }, { type: 'p2p.candidate', id, candidate, mid: '0' }]);
  assert.equal(channel.label, 'kettu-data');
  offer.receive({ type: 'p2p.answer', id: 'other', sdp });
  assert.equal(pc.answers.length, 0);
  for (let i = 0; i < 40; i++) {
    pc.events.onIceCandidate(candidate, '0');
    offer.receive({ type: 'p2p.candidate', id, candidate, mid: '0' });
  }
  assert.equal(sent.length, MAX_P2P_CANDIDATES + 1);
  assert.equal(pc.remoteIce.length, 0);
  answer();
  answer();
  assert.deepEqual(pc.answers, [sdp]);
  assert.equal(pc.remoteIce.length, MAX_P2P_CANDIDATES);
  channel.attach = events => events.onMessage(Uint8Array.of(1));
  channel.open();
  const transport = await opening;
  assert.equal(channel.attached, 1);
  const frames = [];
  channel.events.onMessage(Uint8Array.of(2));
  transport.onFrame(bytes => frames.push(...bytes));
  channel.events.onMessage(Uint8Array.of(3));
  assert.deepEqual(frames, [1, 2, 3]);
  await transport.send(Uint8Array.of(4));
  assert.deepEqual(channel.writes, [Uint8Array.of(4)]);
  transport.close();
  assert.equal(pc.isClosed, true);
  await assert.rejects(transport.send(Uint8Array.of(5)), failed('closed'));
});

test('P2P keeps a shared peer alive across secondary open, cancellation and late callbacks', async t => {
  const { offer, peers, answer } = fixture(t);
  const first = offer.openControl();
  const [pc] = peers;
  assert.equal(pc.channels[0].label, P2P_LABEL);
  answer();
  pc.channels[0].open();
  const control = await first;
  let stale;
  pc.setup = channel => {
    channel.register = callbacks => {
      stale = callbacks;
      channel.isOpen = true;
    };
  };
  const data = await offer.openData();
  stale.onOpen();
  stale.onClose();
  assert.equal(pc.channels[1].attached, 1);
  data.close();
  assert.equal(pc.isClosed, false);

  pc.setup = channel => { channel.register = () => { channel.isClosed = true; }; };
  await assert.rejects(offer.openData(), failed('closed'));
  const cancel = new CancelController();
  pc.setup = channel => { channel.register = callbacks => { cancel.abort(); callbacks.onOpen(); }; };
  await assert.rejects(offer.openData(cancel.signal), failed('closed'));
  assert.equal(pc.channels.at(-1).attached, 0);
  assert.equal(pc.isClosed, false);
  assert.equal(peers.length, 1);

  pc.setup = channel => { channel.register = () => channel.open(); };
  const last = await offer.openData();
  assert.equal(pc.channels.at(-1).attached, 1);
  control.close();
  assert.equal(pc.isClosed, false);
  last.close();
  assert.equal(pc.isClosed, true);
});

test('P2P retains the data-channel listener and refuses non-protocol, unordered and duplicate channels', async t => {
  const accepted = [];
  const { offer, peers, answer } = fixture(t, { onDataChannel: (transport, label) => accepted.push({ transport, label }) });
  const first = offer.openControl();
  const [pc] = peers;
  answer();
  pc.channels[0].open();
  const incoming = (label, ordered) => {
    const channel = new FakeChannel(label);
    channel.ordered = ordered;
    channel.isOpen = true;
    pc.events.onDataChannel(channel);
    return channel;
  };
  assert.equal(incoming('other', true).isClosed, true);
  assert.equal(incoming(P2P_DATA_LABEL, false).isClosed, true);
  assert.equal(incoming(P2P_LABEL, true).isClosed, true);
  // The native queue can dispatch the second channel before the waiter resumes.
  const channel = incoming(P2P_DATA_LABEL, true);
  const control = await first;
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].label, P2P_DATA_LABEL);
  control.close();
  assert.equal(pc.isClosed, false);
  channel.close();
  assert.equal(pc.isClosed, true);
});

test('P2P timeout tears down only the pending channel and ignores a late open', async t => {
  const { offer, peers, answer } = fixture(t, { timeoutMs: 12 });
  const first = offer.openControl();
  const [pc] = peers;
  answer();
  pc.channels[0].open();
  const control = await first;
  const second = offer.openData();
  const channel = pc.channels.at(-1);
  const late = channel.events.onOpen;
  await assert.rejects(second, failed('timeout'));
  late();
  assert.equal(channel.attached, 0);
  assert.equal(channel.isClosed, true);
  assert.equal(pc.isClosed, false);
  control.close();
  assert.equal(pc.isClosed, true);
});

test('P2P separates host failure from local diagnosis and never reuses a failed attempt', async t => {
  const { offer, peers, sent } = fixture(t);
  const first = offer.openData();
  const old = peers[0].events;
  const { id } = sent[0];
  old.onIceCandidate(mapped, '0');
  old.onIceCandidate(shifted, '0');
  offer.receive({ type: 'p2p.close', id, reason: 'ice_failed' });
  await assert.rejects(first, e => failed('ice_failed')(e) && e.localDiagnosis === 'symmetric_nat' && e.retryAfterMs === 2000);
  await assert.rejects(offer.openData(), failed('rate_limited'));
  assert.equal(peers[0].isClosed, true);
  const next = offer.openData(undefined, true);
  old.onFailure('ice_failed');
  old.onIceCandidate(mapped, '0');
  offer.receive({ type: 'p2p.answer', id, sdp });
  assert.equal(peers[1].answers.length, 0);
  offer.close();
  await assert.rejects(next, failed('closed'));
  assert.equal(peers[1].isClosed, true);
});

test('P2P abandons a cancelled attempt and closes the host offer without automatic backoff', async t => {
  const { offer, peers, sent } = fixture(t, { timeoutMs: 12 });
  const cancel = new CancelController();
  const first = offer.openData(cancel.signal);
  cancel.abort();
  await assert.rejects(first, failed('closed'));
  assert.deepEqual(sent.at(-1), { type: 'p2p.close', id: sent[0].id, reason: 'closed' });
  assert.equal(peers[0].isClosed, true);
  await assert.rejects(offer.openData(), failed('udp_blocked'));
  assert.equal(peers[1].isClosed, true);
});

test('P2P peer failure closes both transports and cancels pending opens', async t => {
  const { offer, peers, answer } = fixture(t);
  const first = offer.openControl();
  const [pc] = peers;
  answer();
  pc.channels[0].open();
  const control = await first;
  const data = offer.openData();
  let notified = 0;
  control.onClose(() => { notified++; });
  pc.events.onFailure('closed');
  await assert.rejects(data, failed('closed'));
  assert.equal(notified, 1);
  assert.ok(pc.channels.every(channel => channel.isClosed));
  assert.equal(pc.isClosed, true);
});

test('P2P bounds early binary frames before Noise registers its receiver', async t => {
  const { offer, peers, answer } = fixture(t);
  const first = offer.openData();
  const [pc] = peers;
  answer();
  pc.channels[0].open();
  const data = await first;
  const send = pc.channels[0].events.onMessage;
  for (let i = 0; i < 128; i++) send(Uint8Array.of(i));
  let notified = false;
  data.onClose(() => { notified = true; });
  assert.ok(notified);
  assert.ok(pc.isClosed);
});

test('P2P counts embedded SDP and later ICE candidates against the same limit', async t => {
  const { offer, peers, sent } = fixture(t);
  const first = offer.openData();
  const [pc] = peers;
  const { id } = sent[0];
  const inline = sdp + ('a=' + candidate + '\r\n').repeat(MAX_P2P_CANDIDATES);
  offer.receive({ type: 'p2p.candidate', id, candidate, mid: '0' });
  offer.receive({ type: 'p2p.answer', id, sdp: inline });
  offer.receive({ type: 'p2p.candidate', id, candidate, mid: '0' });
  pc.channels[0].open();
  const transport = await first;
  assert.equal(pc.remoteIce.length, 0);
  transport.close();
});

test('P2P uses local candidates from the offer when gathering has already finished', async t => {
  const { offer, peers, sent } = fixture(t, {
    system: {
      stunServers: () => servers,
      createPeerConnection: () => {
        const pc = new FakePeer();
        pc.createOffer = () => pc.events.onLocalOffer(sdp + 'a=' + mapped + '\r\na=' + shifted + '\r\n');
        peers.push(pc);
        return pc;
      },
    },
  });
  const first = offer.openData();
  const { id } = sent[0];
  offer.receive({ type: 'p2p.close', id, reason: 'ice_failed' });
  await assert.rejects(first, e => e.reason === 'ice_failed' && e.localDiagnosis === 'symmetric_nat');
});

test('P2P blames missing STUN servers rather than the network for a timeout or ICE failure', async t => {
  const stunless = options => fixture(t, {
    ...options, system: { stunServers: () => [], createPeerConnection: () => new FakePeer() },
  });
  const reasons = [['timeout', 'no_stun'], ['ice_failed', 'no_stun'], ['rate_limited', 'rate_limited']];
  for (const [reason, expected] of reasons) {
    const { offer, sent } = stunless();
    const opening = offer.openData();
    offer.receive({ type: 'p2p.close', id: sent[0].id, reason });
    await assert.rejects(opening, e => failed(expected)(e) && !e.localDiagnosis);
  }
  await assert.rejects(stunless({ timeoutMs: 12 }).offer.openData(), failed('no_stun'));
  const { offer, sent } = fixture(t);
  const opening = offer.openData();
  offer.receive({ type: 'p2p.close', id: sent[0].id, reason: 'timeout' });
  await assert.rejects(opening, failed('timeout'));
});

test('P2P fails closed when signaling or a native adapter is unavailable', async t => {
  const unsupported = fixture(t, { system: { stunServers: () => [], createPeerConnection: () => { throw Error(); } } });
  await assert.rejects(unsupported.offer.openData(), failed('unsupported'));
  const lost = fixture(t, { send: async () => { throw Error('disconnected'); } });
  await assert.rejects(lost.offer.openControl(), failed('closed'));
  assert.equal(lost.peers[0].isClosed, true);
});

test('P2P closes an offer when the peer refuses it and applies the rate limit', async t => {
  const { offer, peers, sent } = fixture(t);
  const first = offer.openData();
  offer.receive({ type: 'p2p.close', id: sent[0].id, reason: 'rate_limited' });
  await assert.rejects(first, e => failed('rate_limited')(e) && e.retryAfterMs === 4000 && !e.localDiagnosis);
  assert.equal(peers[0].isClosed, true);
  assert.equal(sent.some(message => message.type === 'p2p.close'), false);
});

test('punch logs count both sets of ICE candidates once without printing any endpoint', async t => {
  for (const end of ['host', 'phone', 'open', 'canceled']) {
    const logs = [];
    let now = 700;
    const trace = new kit.ViewerTrace(false, 'cellular', () => now, line => logs.push(line));
    const { offer, peers, sent } = fixture(t);
    const cancel = new CancelController();
    const first = offer.openData(cancel.signal, false, trace);
    const [pc] = peers;
    const { id } = sent[0];
    now += 30;
    pc.events.onIceCandidate(mapped, '0');
    pc.events.onIceCandidate(mapped, '0');
    const remote = 'candidate:2 1 udp 101 2001:db8::222 34567 typ srflx';
    offer.receive({ type: 'p2p.candidate', id, candidate: remote, mid: '0' });
    now += 20;
    offer.receive({ type: 'p2p.answer', id, sdp: sdp + 'a=' + remote + '\r\n' +
      'a=candidate:1 1 udp 202 192.0.2.5 34567 typ host\r\n' });
    now += 50;
    if (end === 'open') {
      pc.channels[0].open();
      (await first).close();
    } else {
      if (end === 'host') offer.receive({ type: 'p2p.close', id, reason: 'ice_failed' });
      if (end === 'phone') pc.events.onFailure('ice_failed');
      if (end === 'canceled') cancel.abort();
      await assert.rejects(first);
    }
    assert.equal(logs.length, 1, end);
    assert.match(logs[0], /^punch network=cellular offer=0ms answer=50ms /);
    assert.match(logs[0], /phone=2 hostName=1 srflxName=1 stun=30ms/);
    assert.match(logs[0], /host=2 srflx6=1 host4=1 stun=30ms/);
    assert.match(logs[0], /elapsed=100ms/);
    assert.ok(logs[0].includes('end=' + end));
    if (end === 'host') assert.match(logs[0], /reason=ice_failed/);
    assert.doesNotMatch(logs[0], /invalid|2001|34567|192\.|11000|12001|candidate|[.]/);
    assert.ok(!logs[0].includes(id));
  }
});
