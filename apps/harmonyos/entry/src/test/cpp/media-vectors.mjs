// Feed only input steps to the native runner. Keep all expectations here so
// feedback, recovered frames and timer firings come from the production code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { MediaDisplay } from '../../../../yuyu_kit/src/main/ets/remote-desktop/MediaProtocol.ts';
import {
  decodeRemoteDesktopVideoFrame,
  encodeRemoteDesktopVideoFrame,
} from '../../../../yuyu_kit/src/main/ets/remote-desktop/RemoteDesktopBinary.ts';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../../src/shared/remote/rd-media-vectors.json', import.meta.url), 'utf8',
));
assert.equal(vectors.version, 1);
const runner = process.argv[2];
assert.ok(runner, 'Provide the path to the compiled MediaVectorTest runner');

function run(mode, steps) {
  const input = steps.map(({ at, hidden, packet }) => {
    const data = packet === null ? null : Buffer.from(packet, 'base64');
    return [at, hidden === null ? -1 : Number(hidden), data?.length ?? -1, ...(data ?? [])].join(' ');
  }).join('\n');
  const output = execFileSync(runner, [mode], { input, encoding: 'utf8', timeout: 10000 });
  return output.trim().split('\n').map(line => {
    const [at, kind, data, extra] = line.split(' ');
    return { at: Number(at), kind, data, extra };
  });
}

const b64 = bytes => Buffer.from(bytes).toString('base64');
const timestamp = value => value === '-1' ? null : Number(value);

function trace({ name, steps }) {
  const send = [];
  const show = [];
  let index = 0;
  for (const { at, kind, data, extra } of run('trace', steps)) {
    const step = steps[index];
    const label = `${name} step ${index} at ${at} ms`;
    assert.equal(at, step?.at, label);
    if (kind === 'send') {
      send.push(b64(Buffer.from(data, 'hex')));
    } else if (kind === 'show') {
      show.push({ bytes: b64(Buffer.from(data, 'hex')), captured: Number(extra) });
    } else {
      assert.equal(kind, 'state', label);
      assert.deepEqual(send.splice(0), step.send, label);
      assert.deepEqual(show.splice(0), step.show, label);
      assert.equal(timestamp(data), step.waitingSince, label);
      assert.equal(timestamp(extra), step.lastReceived, label);
      index++;
    }
  }
  assert.equal(index, steps.length, name);
}

function viewer(vector) {
  const { name, steps } = vector;
  const send = [];
  const show = [];
  const back = [];
  let index = 0;
  let now = 0;
  const display = new MediaDisplay(frame => {
    show.push({ at: now, bytes: b64(encodeRemoteDesktopVideoFrame(frame)) });
  });
  for (const { at, kind, data } of run('viewer', steps)) {
    now = at;
    if (kind === 'action') {
      // The native clock has caught up. Process reliable video before any
      // media frame delivered by the packet at the same instant.
      const step = steps[index++];
      assert.equal(at, step?.at, name);
      if (step.video !== null) {
        const video = decodeRemoteDesktopVideoFrame(Buffer.from(step.video, 'base64'));
        assert.ok(video, name);
        display.video(video);
      }
    } else if (kind === 'show') {
      display.media(Buffer.from(data, 'hex'));
    } else if (kind === 'send') {
      send.push({ at, bytes: b64(Buffer.from(data, 'hex')) });
    } else {
      assert.equal(kind, 'back', name);
      back.push({ at, reason: data });
      display.disconnect();
    }
  }
  display.close();
  assert.equal(index, steps.length, name);
  assert.deepEqual(send, vector.send, name + ' feedback');
  assert.deepEqual(show, vector.show, name + ' display');
  assert.deepEqual(back, vector.back, name + ' fallback');
}

function wire(binary) {
  const commands = [];
  const expected = [];
  const hex = data => Buffer.from(data, 'base64').toString('hex');
  const bytes = data => {
    const buffer = Buffer.from(data, 'base64');
    return [buffer.length, ...buffer].join(' ');
  };
  function check(command, result = '') {
    commands.push(command);
    expected.push(result);
  }
  for (const { bytes: data, shard: s } of vectors.shards) {
    check('shard ' + bytes(data), s ? [s.frame, s.bytes, +s.key, s.captured, s.blocks, s.block,
      s.data, s.parity, s.index, s.sequence, s.segment, +s.resent, s.sent, s.rtt, hex(s.payload)].join(' ') : '');
  }
  for (const ping of vectors.pings) check('ping ' + bytes(ping.bytes), String(ping.frame ?? ''));
  for (const side of vectors.sides) check('side ' + bytes(side.payload), side.bytes ? hex(side.bytes) : '');
  for (const picture of vectors.pictures) {
    check('picture ' + bytes(picture.bytes), picture.frame ? String(+(picture.frame.kind === 'key')) : '');
  }
  for (const { bytes: data, feedback } of vectors.feedback) {
    if (!feedback) check('invalid ' + bytes(data));
    else check(feedback.samples.length ? 'full' : 'empty', hex(data));
  }
  for (const { data, parity, missing, repaired } of vectors.parity) {
    const inputs = [...data, ...parity].map((shard, i) => i + ' ' + bytes(shard))
      .filter((_, i) => !missing.includes(i)).slice(0, data.length);
    check(['parity', data.length, Buffer.from(data[0], 'base64').length, inputs.length, ...inputs].join(' '),
      repaired ? data.map(hex).join('') : '');
  }
  const output = execFileSync(binary, [], { input: commands.join('\n'), encoding: 'utf8', timeout: 10000 });
  assert.deepEqual(output.split('\n').slice(0, -1), expected);
  console.log('Matched ' + commands.length + ' wire examples.');
}

wire(process.argv[3]);
assert.ok(vectors.traces.length && vectors.viewers.length);
vectors.traces.forEach(trace);
vectors.viewers.forEach(viewer);
console.log(`Matched ${vectors.traces.length} native receiver traces and ${vectors.viewers.length} viewers.`);
