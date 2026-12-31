import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import {
  RemoteDesktopBinarySession, RemoteDesktopControlDecoder, StreamMux,
  encodeRemoteDesktopControlMessage as encode, encodeRemoteDesktopVideoFrame,
} from '../main/ets/index.ts';

const sdp = ['v=0', 'o=- 1 2 IN IP4 192.0.2.1', 's=-', 't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:v', 'a=rtpmap:96 H264/90000', ''].join('\r\n');
const candidate = 'candidate:1 1 UDP 10 192.0.2.1 5000 typ host';
const config = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);

function video(kind, seq) {
  return encodeRemoteDesktopVideoFrame({
    kind, seq, timestampUs: seq * 1000, displayIndex: 0, width: 640, height: 480,
    cursorIncluded: false, hardwareEncoded: true, payload: kind === 'config' ? config : Uint8Array.of(1),
  });
}

async function pair(t, options = {}) {
  const opens = [], sent = [], received = [], frames = [], signals = [], changes = [], peers = [], closed = [];
  let now = 0, control, reliable, media;
  const tasks = new Map();
  const clock = {
    now: () => now,
    after(ms, run) {
      tasks.set(run, now + ms);
      return () => tasks.delete(run);
    },
  };
  async function advance(ms) {
    await settle();
    const end = now + ms;
    for (;;) {
      const next = [...tasks].sort((a, b) => a[1] - b[1])[0];
      if (!next || next[1] > end) break;
      tasks.delete(next[0]);
      now = next[1];
      next[0]();
      await settle();
    }
    now = end;
  }
  function create(receive) {
    if (options.unavailable) throw new Error('no native media');
    const peer = {
      copies: [], closed: 0,
      openMedia: () => true,
      offer() {
        receive({ type: 'candidate', text: candidate, mid: 'v' });
        receive({ type: 'offer', text: sdp });
        return true;
      },
      answer(value) { this.answerSdp = value; return true; },
      candidate(line, mid) { this.remote = [line, mid]; return true; },
      sendSide(data) { this.copies.push(JSON.parse(new TextDecoder().decode(data))); return true; },
      close() { this.closed++; },
      receive,
    };
    peers.push(peer);
    return peer;
  }
  function read(stream, messages) {
    const decoder = new RemoteDesktopControlDecoder();
    stream.onData(data => {
      const result = decoder.push(data);
      assert.ok(result.ok);
      stream.consume(data.length);
      messages.push(...result.messages);
    });
  }
  const viewer = new StreamMux({ role: 'initiator', transport: { async send(f) { host.receive(f); } } });
  const host = new StreamMux({
    role: 'responder', transport: { async send(f) { viewer.receive(f); } },
    onIncoming({ open, accept, reject }) {
      opens.push(open);
      if (open.target.channel === 'rd/control') {
        control = accept();
        read(control, sent);
        void control.write(encode({
          type: 'session.ready', viewerId: open.meta.viewerId, activeDisplayIndex: 0, mode: 'control',
          codec: options.codec ?? 'h264', capabilities: options.capabilities ?? ['video.rate'],
        }));
      } else if (open.target.channel === 'rd/video') {
        options.beforeVideoAck?.(open, reliable);
        reliable = accept();
      } else if (options.refuse) reject({ code: 'busy', message: 'Busy' });
      else {
        media = accept();
        read(media, signals);
      }
    },
  });
  viewer.route = options.route ?? 'direct';
  viewer.supportsMedia = options.supported ?? true;
  const session = await RemoteDesktopBinarySession.attach(viewer, { mode: 'control', quality: options.quality ?? 'auto' }, {
    media: { clock, create, metered: () => options.metered === true },
    quality: options.readQuality,
    discardPictures: options.discardPictures,
    nowUs: () => now * 1000, decoderQueueDepth: () => 0, pluginVersion: '1.2.0',
    onControl(e) { received.push(e); }, onVideo(p) { frames.push(p.seq); },
    onMedia(active) { changes.push(active); }, onClose(error) { closed.push(error); },
  });
  t.after(() => { session.close(); host.close(); });
  const first = async () => {
    await reliable.write(video('config', 1));
    await reliable.write(video('key', 2));
  };
  const probes = async (times = [25, 25, 25]) => {
    const ids = new Set();
    for (const delay of times) {
      await advance(ids.size ? 200 : 0);
      const ping = sent.findLast(m => m.type === 'session.ping');
      assert.ok(ping?.id < 0 && !ids.has(ping.id));
      ids.add(ping.id);
      await control.write(encode({ type: 'session.pong', id: 1 }));
      await advance(delay);
      if (delay < 2000) await control.write(encode({ type: 'session.pong', id: ping.id }));
    }
    await settle();
  };
  async function start() {
    await first();
    await probes();
    const peer = peers.at(-1);
    assert.ok(peer);
    await media.write(encode({ type: 'media.answer', sdp }));
    await media.write(encode({ type: 'media.candidate', candidate, mid: 'v' }));
    assert.equal(peer.answerSdp, sdp);
    assert.deepEqual(peer.remote, [candidate, 'v']);
    peer.receive({ type: 'mediaOpen' });
    return peer;
  }
  return { session, opens, sent, received, frames, closed, peers, changes, viewer, control, reliable,
    signals, get video() { return reliable; }, get media() { return media; }, first, probes, start, advance, tasks };
}

test('old data welcome, relays, JPEG, no rate control and a fast path keep the original video', async t => {
  for (const options of [{ supported: false }, { route: 'ownRelay' }, { route: 'rdRelay' },
    { codec: 'jpeg' }, { capabilities: [] }]) {
    const p = await pair(t, options);
    await p.first();
    await p.advance(15000);
    assert.equal(p.sent.some(m => m.type === 'session.ping'), false);
    assert.equal(p.opens.length, 2);
    assert.deepEqual(p.frames, [1, 2]);
    if (options.supported === false || options.route) {
      assert.ok(p.opens.every(o => !('media' in o.meta)));
    }
  }
  const p = await pair(t);
  await p.advance(5000);
  assert.deepEqual(p.sent, []);
  await p.first();
  await p.probes([100, 24, 100]);
  await p.advance(60000);
  assert.equal(p.opens.length, 2);
});

test('only metered auto uses the cap, and a new lane reads the network again', async t => {
  for (const quality of ['auto', 'smooth', 'crisp', 'native']) {
    for (const metered of [true, false]) {
      const p = await pair(t, { quality, metered });
      const [control, video] = p.opens;
      assert.equal(control.meta.media, true);
      assert.equal(video.meta.media, true);
      assert.equal(video.meta.maxBitrateBps, metered && quality === 'auto' ? 4000000 : undefined);
      assert.ok(!('maxBitrateBps' in control.meta));
    }
  }
});

test('replacing video survives a host close before its ACK and preserves held keys and control', async t => {
  const p = await pair(t, { metered: true, beforeVideoAck: (_, old) => { if (old) void old.cancel(); } });
  await p.first();
  const down = { kind: 'key', code: 'ShiftLeft', action: 'down' };
  await p.session.input(down);
  await p.session.setQuality('crisp');
  await settle();
  assert.equal(p.session.closed, false);
  assert.deepEqual(p.closed, []);
  assert.equal(p.control.closed, false);
  assert.equal(p.viewer.activeCount, 2);
  assert.equal(p.opens.length, 3);
  assert.equal(p.opens[2].target.channel, 'rd/video');
  assert.equal(p.opens[2].meta.viewerId, p.session.viewerId);
  assert.ok(!('maxBitrateBps' in p.opens[2].meta));
  assert.equal(p.sent.some(e => e.type === 'input.releaseAll'), false);
  assert.deepEqual(p.session.keys.pressedCodes(), ['ShiftLeft']);
  await p.video.write(video('config', 3));
  await p.video.write(video('key', 4));
  assert.deepEqual(p.frames, [1, 2, 3, 4]);
});

test('an obsolete metered or quality snapshot is replaced before admitting any early video', async t => {
  for (const change of ['cost', 'quality']) {
    let quality = 'auto';
    let count = 0;
    const options = {
      readQuality: () => quality, metered: true,
      beforeVideoAck() {
        if (++count > 1) return;
        if (change === 'cost') options.metered = false;
        else quality = 'native';
      },
    };
    const p = await pair(t, options);
    assert.equal(count, 2);
    assert.equal(p.opens[1].meta.maxBitrateBps, 4000000);
    assert.ok(!('maxBitrateBps' in p.opens[2].meta));
    assert.equal(p.viewer.activeCount, 2);
    assert.equal(p.control.closed, false);
    if (change === 'quality') assert.ok(p.sent.some(e => e.type === 'session.setQuality' && e.quality === 'native'));
  }
});

test('quality chosen while connecting overrides the initial request', async t => {
  const p = await pair(t, { readQuality: () => 'native', metered: true });
  assert.equal(p.opens[0].meta.quality, 'native');
  assert.ok(!('maxBitrateBps' in p.opens[1].meta));
});

test('a native picture backlog retires the track and requires reliable config plus key without losing input', async t => {
  let drops = 0;
  const p = await pair(t, { discardPictures() { drops++; } });
  const peer = await p.start();
  peer.receive({ type: 'picture', data: video('key', 3) });
  peer.receive({ type: 'failed', text: 'overflow' });
  await settle();
  assert.equal(drops, 1);
  assert.equal(peer.closed, 1);
  assert.equal(p.viewer.activeCount, 2);
  peer.receive({ type: 'picture', data: video('key', 100) });
  await p.reliable.write(video('delta', 4));
  await p.reliable.write(video('key', 5));
  assert.deepEqual(p.frames, [1, 2, 3]);
  await p.session.input({ kind: 'key', code: 'KeyA', action: 'down' });
  assert.equal(p.sent.at(-1).type, 'input');
  await p.reliable.write(video('config', 6));
  await p.reliable.write(video('key', 7));
  assert.deepEqual(p.frames, [1, 2, 3, 6, 7]);
  assert.deepEqual(p.closed, []);
});

test('three correlated probes, including timeouts, open one authorized media stream without delaying video', async t => {
  const p = await pair(t, { route: 'p2p' });
  await p.first();
  assert.deepEqual(p.frames, [1, 2]);
  await p.probes([2000, 25, 50]);
  assert.equal(p.opens.length, 3);
  assert.equal(p.opens[2].target.channel, 'rd/media');
  assert.equal(p.opens[2].initWindow, 262144);
  assert.deepEqual(p.opens[2].meta, { viewerId: p.session.viewerId });
  assert.deepEqual(p.signals, [{ type: 'media.offer', sdp }, { type: 'media.candidate', candidate, mid: 'v' }]);
  assert.equal(p.received.filter(m => m.type === 'session.pong').length, 3);
  await p.reliable.write(video('delta', 3));
  assert.deepEqual(p.frames, [1, 2, 3]);
});

test('only a media key switches the decoder, throttles decode ACKs and changes diagnostics', async t => {
  const p = await pair(t);
  const peer = await p.start();
  peer.receive({ type: 'picture', data: video('delta', 3) });
  assert.deepEqual(p.changes, []);
  await p.reliable.write(video('delta', 3));
  peer.receive({ type: 'picture', data: video('key', 4) });
  await p.reliable.write(video('delta', 5));
  peer.receive({ type: 'picture', data: video('delta', 6) });
  p.session.decoded(4, 7);
  p.session.decoded(6, 8);
  await p.advance(500);
  p.session.decoded(6, 9);
  assert.deepEqual(p.frames, [1, 2, 3, 4, 6]);
  assert.deepEqual(p.changes, [true]);
  assert.deepEqual(p.sent.filter(e => e.type === 'video.ack' && e.seq > 3), [
    { type: 'video.ack', seq: 4, decodeMs: 7 }, { type: 'video.ack', seq: 6, decodeMs: 9 },
  ]);
  peer.receive({ type: 'failed', text: 'silent' });
  await settle();
  assert.equal(peer.closed, 1);
  assert.deepEqual(p.signals.at(-1), { type: 'media.back', reason: 'silent' });
  peer.receive({ type: 'picture', data: video('key', 100) });
  await p.reliable.write(video('key', 7));
  assert.deepEqual(p.changes, [true, false]);
  assert.deepEqual(p.frames, [1, 2, 3, 4, 6, 7]);
  assert.equal(p.sent.at(-1).seq, 7);
  assert.deepEqual(p.closed, []);
});

test('reliable actions retain numbering, copies stop on fallback and late cursors lose the race', async t => {
  const p = await pair(t);
  const peer = await p.start();
  const first = { kind: 'key', code: 'KeyA', action: 'down' };
  const second = { kind: 'key', code: 'KeyA', action: 'up' };
  await p.session.input(first);
  await p.session.input(second);
  assert.deepEqual(p.sent.slice(-2).map(e => e.n), [1, 2]);
  assert.deepEqual(peer.copies[0], [{ n: 2, after: 1, event: second }]);
  const cursor = { type: 'cursor.state', n: 5, x: 12, y: 13, shape: 'arrow', visible: true };
  peer.receive({ type: 'side', data: new TextEncoder().encode(JSON.stringify(cursor)) });
  await p.control.write(encode(cursor));
  assert.equal(p.received.filter(e => e.type === 'cursor.state').length, 1);
  await p.media.write(encode({ type: 'media.back', reason: 'closed' }));
  await p.session.input(first);
  await p.advance(200);
  assert.equal(p.sent.at(-1).n, 3);
  assert.equal(peer.copies.length, 1);
  assert.equal(p.viewer.activeCount, 2);
});

test('silent negotiation, failed creation, refusal and broken signaling leave control and video intact', async t => {
  for (const options of [{}, { unavailable: true }, { refuse: true }, { invalid: true }]) {
    const p = await pair(t, options);
    await p.first();
    await p.probes();
    if (options.invalid) {
      await p.media.write(encode({ type: 'media.answer', sdp: sdp + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' }));
    }
    await p.advance(10000);
    assert.equal(p.viewer.activeCount, 2);
    await p.reliable.write(video('delta', 3));
    await p.session.input({ kind: 'key', code: 'KeyA', action: 'down' });
    assert.deepEqual(p.frames, [1, 2, 3]);
    assert.equal(p.sent.at(-1).type, 'input');
    assert.deepEqual(p.closed, []);
  }
});

test('candidate limit includes inline candidates and rejects changes to the video mid', async t => {
  for (const mid of ['other', 'v']) {
    const p = await pair(t);
    await p.first();
    await p.probes();
    await p.media.write(encode({ type: 'media.answer', sdp: sdp + ('a=' + candidate + '\r\n').repeat(mid === 'v' ? 32 : 0) }));
    await p.media.write(encode({ type: 'media.candidate', mid, candidate }));
    await settle();
    assert.equal(p.peers[0].closed, 1);
    assert.equal(p.viewer.activeCount, 2);
  }
});

test('brief failures back off, a stable line retries quickly, and retiring the viewer cancels work', async t => {
  const p = await pair(t);
  const peer = await p.start();
  peer.receive({ type: 'failed', text: 'stuck' });
  await p.advance(29999);
  assert.equal(p.peers.length, 1);
  await p.advance(1);
  assert.equal(p.peers.length, 2);
  const next = p.peers[1];
  await p.media.write(encode({ type: 'media.answer', sdp }));
  next.receive({ type: 'mediaOpen' });
  next.receive({ type: 'picture', data: video('key', 3) });
  await p.advance(60000);
  next.receive({ type: 'failed', text: 'silent' });
  await p.advance(3000);
  assert.equal(p.peers.length, 3);
  p.session.close();
  await p.advance(600000);
  assert.equal(p.peers.length, 3);
  assert.equal(p.tasks.size, 0);
});

test('a controller handoff during probing can restart from a decodable reliable delta', async t => {
  const p = await pair(t);
  await p.first();
  const interrupted = p.sent.find(m => m.type === 'session.ping').id;
  await p.control.write(encode({ type: 'mode.changed', viewerId: p.session.viewerId, mode: 'view' }));
  await p.reliable.write(video('delta', 3));
  await p.control.write(encode({ type: 'session.pong', id: interrupted }));
  await p.probes();
  assert.deepEqual(p.frames, [1, 2, 3]);
  assert.equal(p.peers.length, 1);
  assert.equal(p.viewer.activeCount, 3);
});

test('pause, display, quality and controller changes retire the old track and its callbacks', async t => {
  for (const action of ['pause', 'display', 'quality', 'mode', 'takeover']) {
    const p = await pair(t);
    const peer = await p.start();
    peer.receive({ type: 'picture', data: video('key', 3) });
    if (action === 'pause') await p.session.pause(true);
    if (action === 'display') await p.session.selectDisplay(1);
    if (action === 'quality') await p.session.setQuality('native');
    if (action === 'mode') await p.control.write(encode({ type: 'mode.changed', viewerId: p.session.viewerId, mode: 'view' }));
    if (action === 'takeover') await p.session.takeOver();
    await settle();
    assert.equal(peer.closed, 1, action);
    peer.receive({ type: 'picture', data: video('key', 4) });
    await p.advance(60000);
    assert.deepEqual(p.frames, [1, 2, 3]);
    assert.equal(p.peers.length, 1);
    assert.equal(p.viewer.activeCount, 2);
    if (action === 'pause') {
      await p.session.pause(false);
      await p.reliable.write(video('config', 5));
      await p.reliable.write(video('key', 6));
      await p.probes();
      assert.equal(p.peers.length, 2);
    }
  }
});
