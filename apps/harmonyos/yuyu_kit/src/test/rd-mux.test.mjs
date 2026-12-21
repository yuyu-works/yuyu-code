import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDataLaneMessage as hostParse } from '../../../../../src/shared/remote/data-lane.ts';
import { MAX_CHANNEL_BYTES } from '../main/ets/protocol/Channel.ts';
import { CancelController } from '../main/ets/transport/Transport.ts';
import {
  DEFAULT_STREAM_WINDOW_BYTES, MAX_LANE_META_BYTES, MAX_LANE_STREAMS,
  MAX_STREAM_WINDOW_BYTES, parseDataLaneMessage,
} from '../main/ets/remote-desktop/DataLane.ts';
import { StreamMux } from '../main/ets/remote-desktop/StreamMux.ts';

const target = { kind: 'plugin', pluginId: 'example.viewer', channel: 'rd/control' };
const open = { type: 'lane.open', stream: 1, target, initWindow: 256 * 1024, meta: { viewerId: 'demo' } };
const ack = { type: 'lane.ack', stream: 1, ok: true, initWindow: 8 };
const rejected = { type: 'lane.ack', stream: 1, ok: false, error: { code: 'busy', message: 'Busy' } };
const credit = { type: 'lane.credit', stream: 1, addBytes: 4 };
const end = { type: 'stream.end', stream: 1 };
const cancel = { type: 'stream.cancel', stream: 1 };
const json = value => ({ kind: 'json', value });
const bytes = (length, stream = 1) => ({ kind: 'bytes', stream, data: new Uint8Array(length) });

function setup(t, options = {}) {
  const frames = [];
  const counts = [];
  const mux = new StreamMux({
    role: 'initiator',
    transport: {
      async send(frame) {
        frames.push(frame);
      },
    },
    onActiveCountChange: count => counts.push(count),
    ...options,
  });
  t.after(() => mux.close());
  return { mux, frames, counts };
}

test('HarmonyOS and desktop accept the same Data Lane control frames and wire limits', () => {
  const keys = JSON.parse('{"__proto__":1,"constructor":2,"prototype":3,"name":"ok"}');
  const safe = { ...open, meta: keys };
  for (const message of [
    open, safe, { ...open, stream: 0xffffffff, initWindow: MAX_STREAM_WINDOW_BYTES },
    { ...open, target: { kind: 'core', service: 'file-transfer' }, meta: { note: 'x'.repeat(MAX_LANE_META_BYTES - 11) } },
    ack, rejected, credit, end, cancel, { ...cancel, error: rejected.error },
  ]) {
    assert.ok(hostParse(message));
    assert.deepEqual(parseDataLaneMessage(message), hostParse(message));
  }
  assert.deepEqual(parseDataLaneMessage(safe).meta, { name: 'ok' });

  for (const message of [
    undefined, null, [], {}, { ...open, stream: 0 }, { ...open, stream: 0x100000000 },
    { ...open, target: { ...target, channel: '../rd' } }, { ...open, target: { ...target, pluginId: 'Bad' } },
    { ...open, target: { kind: 'core', service: 'unknown' } },
    { ...open, initWindow: MAX_STREAM_WINDOW_BYTES + 1 }, { ...open, meta: [] },
    { ...open, meta: { note: '\u00e9'.repeat(MAX_LANE_META_BYTES / 2) } },
    { ...ack, initWindow: 0 }, { ...ack, error: rejected.error }, { ...rejected, initWindow: 1 },
    { ...credit, addBytes: 1.5 }, { ...credit, addBytes: MAX_STREAM_WINDOW_BYTES + 1 },
    { ...end, stream: -1 }, { ...cancel, error: { code: 'bad', message: '' } },
    { ...cancel, error: { code: 'busy', message: 'x'.repeat(1025) } },
  ]) {
    assert.equal(hostParse(message), null);
    assert.equal(parseDataLaneMessage(message), null);
  }
});

test('streams negotiate independent windows, split frames and half-close without blocking their peers', async t => {
  const streams = [];
  const down = [];
  const up = [];
  const { mux: host } = setup(t, {
    role: 'responder',
    transport: { async send(frame) { down.push(frame); client.receive(frame); } },
    onIncoming: request => streams.push(request.accept(8)),
  });
  const { mux: client, counts } = setup(t, {
    transport: { async send(frame) { up.push(frame); host.receive(frame); } },
  });
  const control = await client.openStream(target, { initWindow: open.initWindow, meta: open.meta });
  assert.deepEqual(up[0], json(open));
  const video = await client.openStream({ ...target, channel: 'rd/video' }, { initWindow: 1024 * 1024 });
  assert.equal(video.id, 3);
  assert.equal(streams[1].sendCredit, 1024 * 1024);
  assert.deepEqual(counts, [1, 2]);

  const blocked = control.write(new Uint8Array(10));
  const stop = control.end();
  await assert.rejects(control.write(new Uint8Array(1)), /not writable/);
  assert.equal(control.sendCredit, 0);
  assert.equal(streams[0].remoteEnded, false);
  const data = new Uint8Array(MAX_CHANNEL_BYTES * 2 + 1).fill(17);
  const chunks = [];
  video.onData(chunk => chunks.push(chunk));
  await streams[1].write(data);
  assert.deepEqual(chunks.map(chunk => chunk.length), [MAX_CHANNEL_BYTES, MAX_CHANNEL_BYTES, 1]);
  assert.equal(chunks[2][0], 17);
  assert.equal(control.sendCredit, 0);

  // Bytes sent before installing a reader are still charged against the receive window.
  const received = [];
  streams[0].consume(8);
  streams[0].onData(chunk => received.push(chunk.length));
  streams[0].consume(1);
  assert.equal(down.filter(frame => frame.value?.type === 'lane.credit').length, 0);
  streams[0].consume(1);
  await Promise.all([blocked, stop]);
  assert.deepEqual(received, [8, 2]);
  assert.equal(streams[0].remoteEnded, true);
  assert.equal(control.closed, false);
  await streams[0].write(Uint8Array.of(9));
  const reply = [];
  control.onData(chunk => reply.push(...chunk));
  await streams[0].end();
  await control.done;
  assert.deepEqual(reply, [9]);
  assert.equal(control.closed, true);
  await video.cancel();
  assert.deepEqual(counts, [1, 2, 1, 0]);
  assert.equal(host.activeCount, 0);
});

test('credit is capped at consumption and cannot overflow the send window', async t => {
  const { mux, frames } = setup(t);
  const pending = mux.openStream(target, { initWindow: 16 });
  mux.receive(json(ack));
  const stream = await pending;
  stream.onData(() => {});
  mux.receive(bytes(4));
  stream.consume(128);
  stream.consume(128);
  assert.deepEqual(frames.slice(1), [json(credit)]);
  mux.receive(json({ ...credit, addBytes: MAX_STREAM_WINDOW_BYTES - 8 }));
  assert.equal(stream.sendCredit, MAX_STREAM_WINDOW_BYTES);
  mux.receive(json(credit));
  assert.equal(stream.closed, true);
  assert.equal(frames.at(-1).value.type, 'stream.cancel');
});

test('stream violations cancel only the affected stream and reject pending writes', async t => {
  const { mux, frames } = setup(t);
  for (const violation of ['over-window', 'after-end', 'oversized-frame']) {
    const pending = mux.openStream(target, { initWindow: violation === 'oversized-frame' ? DEFAULT_STREAM_WINDOW_BYTES : 8 });
    const id = frames.at(-1).value.stream;
    mux.receive(json({ ...ack, stream: id }));
    const stream = await pending;
    const first = stream.write(new Uint8Array(9));
    const second = stream.write(new Uint8Array(1));
    const final = stream.end();
    if (violation === 'after-end') mux.receive(json({ ...end, stream: id }));
    mux.receive(bytes(violation === 'oversized-frame' ? MAX_CHANNEL_BYTES + 1 : violation === 'after-end' ? 1 : 9, id));
    await Promise.all([first, second, final].map(promise => assert.rejects(promise, { code: 'invalid_params' })));
    assert.equal(frames.at(-1).value.type, 'stream.cancel');
    assert.equal(mux.activeCount, 0);
    assert.equal(mux.closed, false);
  }
});

test('lane.open rejects invalid parameters, stale ACKs, peer cancellation and timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { mux, counts, frames } = setup(t);
  await assert.rejects(mux.openStream(target, { initWindow: 0 }), { code: 'invalid_params' });
  assert.equal(frames.length, 0);
  const busy = mux.openStream(target);
  mux.receive(json(rejected));
  await assert.rejects(busy, { code: 'busy' });
  const timed = mux.openStream(target, { timeoutMs: 250 });
  t.mock.timers.tick(250);
  await assert.rejects(timed, { code: 'timeout' });
  assert.equal(frames.at(-1).value.type, 'stream.cancel');
  mux.receive(json({ ...ack, stream: 3 }));
  const cancelled = mux.openStream(target);
  mux.receive(json({ ...cancel, stream: 5 }));
  await assert.rejects(cancelled, /cancelled/);
  assert.deepEqual(counts, [1, 0, 1, 0, 1, 0]);
});

test('incoming streams require the opposite parity and explicit acceptance', async t => {
  const { mux, frames } = setup(t);
  mux.receive(json(open));
  mux.receive(json({ ...open, stream: 2, initWindow: 0 }));
  mux.receive(json({ ...open, stream: 4 }));
  assert.deepEqual(frames.map(frame => frame.value.error.code), ['invalid_params', 'unsupported', 'forbidden']);
  assert.equal(mux.activeCount, 0);
  const { mux: host, frames: requests } = setup(t, { role: 'responder' });
  const pending = host.openStream(target);
  assert.equal(requests[0].value.stream, 2);
  host.receive(json(ack));
  host.receive(json({ ...ack, stream: 2 }));
  const stream = await pending;
  assert.equal(stream.id, 2);
  assert.equal(stream.receiveWindow, DEFAULT_STREAM_WINDOW_BYTES);
});

test('cancelling a pending open drops the timer and cannot release a later stream', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { mux, frames } = setup(t);
  const first = new CancelController();
  const openFirst = mux.openStream(target, { signal: first.signal });
  first.abort();
  await assert.rejects(openFirst, /cancelled/);
  await assert.rejects(mux.openStream(target, { signal: first.signal }), /cancelled/);
  mux.receive(json(ack));
  t.mock.timers.tick(15000);
  assert.equal(mux.activeCount, 0);
  assert.deepEqual(frames.slice(1), [json(cancel)]);

  const second = new CancelController();
  const openSecond = mux.openStream(target, { signal: second.signal });
  mux.receive(json({ ...ack, stream: 3 }));
  const stream = await openSecond;
  second.abort();
  assert.equal(stream.closed, false);
  assert.equal(mux.activeCount, 1);
});

test('early data is delivered in order and cancellation releases a stalled writer', async t => {
  const { mux } = setup(t, { transport: { send: () => new Promise(() => {}) } });
  const pending = mux.openStream(target, { initWindow: 6 });
  mux.receive(json(ack));
  for (const chunk of [[1], [2], [3, 4, 5], [6]]) {
    mux.receive({ kind: 'bytes', stream: 1, data: Uint8Array.from(chunk) });
  }
  const stream = await pending;
  const got = [];
  stream.onData(chunk => got.push(...chunk));
  assert.deepEqual(got, [1, 2, 3, 4, 5, 6]);
  const writing = stream.write(new Uint8Array(4));
  await stream.cancel();
  await assert.rejects(writing, /cancelled/);
  assert.equal(mux.activeCount, 0);
});

test('close settles unacknowledged opens, queued writes and a stalled transport', async t => {
  const { mux } = setup(t, { transport: { send: () => new Promise(() => {}) } });
  const first = mux.openStream(target);
  mux.receive(json(ack));
  const stream = await first;
  const writing = stream.write(new Uint8Array(1));
  const opening = Array.from({ length: MAX_LANE_STREAMS - 1 }, () => mux.openStream(target));
  await assert.rejects(mux.openStream(target), { code: 'busy' });
  mux.close(new Error('Disconnected'));
  await Promise.all([...opening, writing].map(promise => assert.rejects(promise, /Disconnected/)));
  assert.equal(mux.activeCount, 0);
  assert.equal(mux.closed, true);
});

test('queued writes remain ordered across credit boundaries and reject excess buffering', async t => {
  const { mux, frames } = setup(t);
  const pending = mux.openStream(target);
  mux.receive(json({ ...ack, initWindow: 1 }));
  const stream = await pending;
  const a = stream.write(Uint8Array.of(1, 2, 3));
  const b = stream.write(Uint8Array.of(4, 5));
  await assert.rejects(stream.write(new Uint8Array(8 * 1024 * 1024)), { code: 'busy' });
  const ended = stream.end();
  mux.receive(json(credit));
  await Promise.all([a, b, ended]);
  assert.deepEqual(frames.slice(1, -1).flatMap(frame => Array.from(frame.data)), [1, 2, 3, 4, 5]);
  assert.deepEqual(frames.at(-1), json(end));
});

test('transport failure closes the whole lane once and clears handshake timers', async t => {
  let failed = 0;
  const { mux, counts } = setup(t, {
    transport: { async send() { throw new Error('Offline'); } },
    onError: () => { failed++; },
  });
  await assert.rejects(mux.openStream(target), /Offline/);
  assert.equal(mux.closed, true);
  assert.deepEqual(counts, [1, 0]);
  assert.equal(failed, 1);
});
