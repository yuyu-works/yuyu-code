import test from 'node:test';
import assert from 'node:assert/strict';
import { concatBytes, utf8Decode, utf8Encode } from '../main/ets/crypto/BaseEncoding.ts';
import { encodeRemoteDesktopVideoFrame } from '../main/ets/remote-desktop/RemoteDesktopBinary.ts';
import { CursorGate, InputCopies } from '../main/ets/remote-desktop/MediaCopies.ts';
import {
  MediaDisplay, decodePicture, inlineCandidates, validCandidate,
} from '../main/ets/remote-desktop/MediaProtocol.ts';

function fixture() {
  const timers = new Map();
  const sent = [];
  let now = 0;
  const clock = {
    now: () => now,
    after(ms, run) {
      timers.set(run, now + ms);
      return () => timers.delete(run);
    },
  };
  const copies = new InputCopies(clock, bytes => {
    assert.ok(bytes.length <= 1000);
    sent.push([now, JSON.parse(utf8Decode(bytes))]);
  });
  function advance(ms) {
    const end = now + ms;
    for (const [run, at] of timers) {
      if (at > end) continue;
      timers.delete(run);
      now = at;
      run();
    }
    now = end;
  }
  return { copies, sent, timers, advance };
}

const move = { type: 'input', event: { kind: 'mouseMove', x: 0.3, y: 0.7 } };
const down = { type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } };

test('the first numbered input stays reliable, later copies stop repeating on disconnect', () => {
  const { copies, sent, timers, advance } = fixture();
  assert.equal(copies.take(move), move);
  copies.setOpen(true);
  assert.equal(copies.take(move).n, 1);
  assert.equal(sent.length, 0);
  assert.equal(copies.take(move).n, 2);
  advance(100);
  assert.deepEqual(sent.map(([at]) => at), [0, 20, 50, 100]);
  assert.deepEqual(sent[3][1], [{ n: 2, after: 1, event: move.event }]);
  assert.equal(copies.take({ type: 'video.ack' }).n, undefined);
  assert.equal(copies.take(down).n, 3);
  assert.equal(timers.size, 3);
  copies.setOpen(false);
  assert.equal(timers.size, 0);
  assert.equal(copies.take({ type: 'input.releaseAll' }).n, 4);
  advance(100);
  assert.equal(sent.length, 5);
  copies.setOpen(true);
  copies.take(move);
  assert.deepEqual(sent.at(-1)[1], [{ n: 5, after: 4, event: move.event }]);
  assert.equal(move.n, undefined);
});

for (const type of ['clipboard.target', 'clipboard.cancel']) {
  test('a click copy waits for the reliable ' + type + ' marker', () => {
    const { copies, sent } = fixture();
    copies.setOpen(true);
    assert.equal(copies.take(move).n, 1);
    const marker = copies.take({ type, id: 9 });
    const click = { kind: 'mouseButton', button: 'left', action: 'click', x: 0.3, y: 0.7 };
    const numbered = copies.take({ type: 'input', event: click });
    assert.equal(marker.n, 2);
    assert.equal(numbered.n, 3);
    assert.deepEqual(sent[0][1], [{ n: numbered.n, after: marker.n, event: click }]);
  });
}

test('only hovering moves coalesce, drag samples keep ordering and the side packet stays bounded', () => {
  const { copies, sent, timers } = fixture();
  copies.setOpen(true);
  for (const type of ['clipboard', 'session.setMode', 'session.selectDisplay', 'session.takeOver', 'video.pause']) {
    copies.take({ type });
  }
  for (const input of [move, move, down, move, move]) copies.take(input);
  assert.deepEqual(sent.at(-1)[1].map(({ n, after }) => [n, after]), [[7, 5], [8, 5], [9, 8], [10, 8]]);
  for (let i = 0; i < 12; i++) copies.take(move);
  assert.equal(sent.at(-1)[1].length, 8);
  const count = sent.length;
  assert.equal(copies.take({ type: 'input', event: { kind: 'text', text: '画'.repeat(500) } }).n, 23);
  assert.equal(sent.length, count);
  assert.equal(timers.size, 0);
  copies.take(move);
  assert.deepEqual(sent.at(-1)[1], [{ n: 24, after: 23, event: move.event }]);
});

test('valid cursor copies race reliable state, invalid or unknown images never advance the gate', () => {
  const gate = new CursorGate();
  const state = { type: 'cursor.state', x: 0.5, y: 0.5, visible: true, shape: 'arrow' };
  const copy = extra => gate.copy(utf8Encode(JSON.stringify({ ...state, n: 2, ...extra })));
  assert.equal(gate.reliable(state), true);
  for (const bad of [{ n: 1.5 }, { x: null }, { visible: 1 }, { shape: 'bad' }, { type: 'input' },
    { image: 'i' }, { padding: 'a'.repeat(1000) }]) assert.equal(copy(bad), null);
  assert.equal(gate.copy(Uint8Array.of(0xff)), null);
  assert.equal(gate.reliable({ ...state, n: 1 }), true);
  gate.image('i');
  assert.deepEqual(copy({ image: 'i' }), { ...state, n: 2, image: 'i' });
  assert.equal(gate.reliable({ ...state, n: 2 }), false);
  assert.equal(gate.reliable(state), false);
  for (let i = 0; i < 64; i++) gate.image(String(i));
  assert.equal(copy({ image: 'i', n: 3 }), null);
  assert.equal(gate.reliable({ ...state, n: 3 }), true);
  assert.equal(copy({ n: 3 }), null);
});

const candidate = 'candidate:abc 1 UDP 2147483647 192.0.2.1 65535 typ host';
const offer = ['v=0', 'o=- 1 1 IN IP4 192.0.2.1', 's=-', 't=0 0', 'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=mid:v', 'a=rtpmap:96 H264/90000', ''].join('\r\n');

test('only a single H264 video section is accepted and inline candidates count toward the limit', () => {
  assert.equal(inlineCandidates(offer), 0);
  assert.equal(inlineCandidates(offer + ('a=' + candidate + '\n').repeat(2)), 2);
  for (const bad of ['m=audio 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:v', 'a=rtpmap:96 H264/90000',
    'a=candidate:malformed', 'a=broken\rline', 'a=\0', 'a=' + '画'.repeat(5500)]) {
    assert.equal(inlineCandidates(offer + bad), null);
  }
  for (const [from, to] of [['video 9', 'video 0'], ['mid:v', 'mid:0'], ['H264', 'VP8'], ['96', '96 97']]) {
    assert.equal(inlineCandidates(offer.replace(from, to)), null);
  }
});

test('media ICE validates addresses, component, priority, port and optional extension pairs', () => {
  for (const address of ['192.0.2.1', '2001:db8::2', '::ffff:192.0.2.42', 'peer.local']) {
    assert.equal(validCandidate('a=' + candidate.replace('192.0.2.1', address) + ' generation 0'), true);
  }
  for (const address of ['192.0.2.256', '192.0.02.1', 'example.invalid', '1::2::3', '1:2:3:4:5:6:7:8::']) {
    assert.equal(validCandidate(candidate.replace('192.0.2.1', address)), false);
  }
  for (const bad of [candidate + '\n', candidate + ' ext', candidate + ' ext ' + 'x'.repeat(512),
    candidate.replace('65535', '65536'), candidate.replace('2147483647', '4294967296'),
    candidate.replace('1 UDP', '2 UDP')]) assert.equal(validCandidate(bad), false);
});

function packet(kind, seq, width = 640, displayIndex = 0) {
  return { kind, seq, width, height: 360, displayIndex, timestampUs: 100,
    cursorIncluded: false, hardwareEncoded: true, payload: Uint8Array.of(4, 5, 6) };
}

function picture(...frames) {
  return concatBytes([Uint8Array.of(0), ...frames.map(encodeRemoteDesktopVideoFrame)]).subarray(1);
}

test('a media picture borrows the frame bytes and pairs a config only with its matching key', () => {
  const config = packet('config', 1, 0);
  const key = packet('key', 2);
  const bytes = picture(config, key);
  const decoded = decodePicture(bytes);
  assert.deepEqual(decoded, { config, frame: key });
  assert.equal(decoded.frame.payload.buffer, bytes.buffer);
  assert.equal(decoded.config.payload.buffer, bytes.buffer);
  for (const bad of [picture(config), picture(config, packet('delta', 2)), picture(packet('jpeg', 1)),
    picture(packet('config', 1, 720), key), picture(packet('config', 1, 640, 1), key),
    picture(key, key), bytes.subarray(0, -1)]) assert.equal(decodePicture(bad), null);
});

test('overflow preserves the serial across wrap while a new port starts from scratch', () => {
  const shown = [];
  const display = new MediaDisplay(frame => shown.push(frame.seq));
  display.video(packet('config', 0xfffffffc));
  display.video(packet('key', 0xfffffffd));
  display.media(picture(packet('key', 0xffffffff)));
  display.disconnect(true);
  display.video(packet('key', 0xfffffffe));
  display.video(packet('delta', 0));
  // A host may resend its cached configuration with a fresh key after fallback.
  display.video(packet('config', 0xfffffffc));
  display.video(packet('key', 1));
  display.replaceVideo();
  display.video(packet('config', 0));
  display.video(packet('key', 1));
  assert.deepEqual(shown, [0xfffffffc, 0xfffffffd, 0xffffffff, 0xfffffffc, 1, 0, 1]);
});

test('stale frames and deltas from the wrong line cannot switch the display across wrap or fallback', () => {
  const shown = [];
  const display = new MediaDisplay(frame => shown.push(frame.seq));
  display.video(packet('config', 0xfffffffc));
  display.video(packet('key', 0xfffffffd));
  display.media(picture(packet('delta', 0xfffffffe)));
  display.media(picture(packet('key', 0xffffffff)));
  assert.equal(display.source, 'media');
  display.video(packet('delta', 1));
  display.media(picture(packet('delta', 0)));
  display.video(packet('key', 0xffffffff));
  display.disconnect();
  assert.equal(display.source, undefined);
  display.video(packet('delta', 1));
  display.video(packet('config', 2, 720));
  display.video(packet('key', 3));
  display.video(packet('jpeg', 4));
  display.disconnect();
  assert.equal(display.source, 'video');
  display.close();
  display.video(packet('key', 5));
  display.media(picture(packet('key', 6)));
  assert.deepEqual(shown, [0xfffffffc, 0xfffffffd, 0xffffffff, 0, 4]);
});
