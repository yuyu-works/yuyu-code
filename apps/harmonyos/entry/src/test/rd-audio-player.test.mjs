import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { soundSystem } from './rd-audio-system.mjs';

function system(t) {
  const f = soundSystem();
  f.sound = f.output();
  f.sound.load('a');
  f.player = f.sound.create({
    failed() { f.errors.push('failed'); },
    unplug() { f.unplugged++; f.player.close(); f.sound.save('a', false); },
    interrupt(paused) {
      f.interrupted.push(paused);
      if (paused) f.player.pause();
      else f.player.start();
    },
  });
  f.send = (seq, flags = 0) => f.player.packet({ seq, flags, payload: Uint8Array.of(seq + 1) }, 20 * seq);
  f.start = async () => {
    f.player.start();
    await setImmediate();
    return f.renderers.at(-1);
  };
  t.after(async () => {
    f.player.close();
    await setImmediate();
    assert.equal(f.listeners.size, 0);
  });
  return f;
}

test('media renderer mixes stereo PCM, buffers three packets and invalidates pending callbacks on pause', async t => {
  const f = system(t);
  assert.equal(f.sound.supported(), true);
  f.unsupported = true;
  assert.equal(f.sound.supported(), false);
  const renderer = await f.start();
  assert.deepEqual(renderer.options.streamInfo, { samplingRate: 48000, channels: 2, sampleFormat: 's16', encodingType: 'raw' });
  assert.equal(renderer.options.rendererInfo.usage, 10);
  assert.deepEqual(f.calls, [['mix', 1], 'start']);
  f.send(0);
  f.send(1);
  assert.ok(renderer.pull().every(x => x === 0));
  f.send(2);
  assert.equal(renderer.pull()[960], 100);
  const paused = f.player.pause();
  assert.ok(renderer.pull().every(x => x === 0));
  await paused;
  assert.deepEqual(f.calls.slice(-2), ['pause', 'flush']);
  assert.ok(f.decoders[0].closed);
  await f.start();
  f.decoders[0].output(1, 0, 20, new Int16Array(0));
  assert.ok(renderer.pull().every(x => x === 0));
  assert.deepEqual(f.errors, []);
  f.decoders[1].output(1, 0, 20, new Int16Array(0));
  assert.deepEqual(f.errors, ['failed']);
});

test('calls, temporary focus loss and a stopped media stream wait for release', async t => {
  const f = system(t);
  const renderer = await f.start();
  renderer.audioInterrupt({ hintType: 2 });
  f.emit('callStateChangeEx', 1);
  renderer.audioInterrupt({ hintType: 1 });
  await setImmediate();
  assert.equal(renderer.state, 5);
  f.emit('callStateChangeEx', 0);
  await setImmediate();
  const second = f.renderers.at(-1);
  assert.equal(second.state, 2);
  second.audioInterrupt({ hintType: 3 });
  f.busy = 4;
  f.emit('audioRendererChange', []);
  await setImmediate();
  assert.equal(second.state, 5);
  f.busy = 0;
  f.emit('audioRendererChange', []);
  await setImmediate();
  const third = f.renderers.at(-1);
  assert.equal(third.state, 2);
  assert.deepEqual(f.errors, []);
  f.emit('callStateChangeEx', 1);
  third.audioInterrupt({ hintType: 3 });
  f.emit('audioRendererChange', []);
  await setImmediate();
  assert.equal(third.state, 5);
  f.emit('callStateChangeEx', 0);
  await setImmediate();
  assert.equal(f.renderers.at(-1).state, 2);
});

test('STOP supersedes PAUSE, waits for calls, alarms and recording, then mixes once with ongoing music', async t => {
  for (const next of ['call', 'alarm', 'recording', 'idle', 'unplug', 'off']) {
    const f = system(t);
    f.music = next !== 'idle';
    const renderer = await f.start();
    if (next === 'idle') f.other = [7];
    renderer.audioInterrupt({ hintType: 2 });
    renderer.audioInterrupt({ hintType: 3 });
    if (next === 'call') f.emit('callStateChangeEx', 1);
    if (next === 'recording') f.recording = true;
    if (next !== 'idle' && next !== 'recording') f.busy = 4;
    f.emit('audioRendererChange', []);
    await setImmediate();
    assert.equal(renderer.state, 5);
    if (next === 'unplug') f.emit('deviceChange', { type: 1, deviceDescriptors: [{ deviceType: 4 }] });
    if (next === 'off') f.player.close();
    f.busy = 0;
    f.recording = false;
    if (next === 'idle') f.playback();
    if (next === 'call') f.emit('callStateChangeEx', 0);
    f.emit('audioCapturerChange', []);
    f.emit('audioRendererChange', []);
    await setImmediate();
    const starts = ['unplug', 'off'].includes(next) ? 1 : 2;
    assert.equal(f.calls.filter(c => c === 'start').length, starts, next);
    assert.equal(f.calls.filter(c => c[0] === 'mix').length, starts, next);
    assert.deepEqual(f.errors, []);
  }
});

for (const block of ['none', 'call', 'alarm', 'local recording', 'exclusive']) {
  test(`session focus resumes with an idle microphone but respects ${block} and the mix result`, async t => {
    const f = system(t);
    const renderer = await f.start();
    f.music = true;
    f.recording = true;
    renderer.audioInterrupt({ hintType: 3 });
    f.emit('audioCapturerChange', []);
    await setImmediate();
    assert.equal(renderer.state, 5);
    f.recording = false;
    f.retained = true;
    if (block === 'call') f.emit('callStateChangeEx', 1);
    if (block === 'alarm') f.busy = 4;
    if (block === 'exclusive') f.exclusive = true;
    const hold = block === 'local recording' ? f.holdDesktopPlayback() : undefined;
    if (hold) await hold.ready;
    f.focus();
    if (['call', 'alarm', 'local recording'].includes(block)) {
      await setImmediate();
      assert.equal(f.calls.filter(c => c[0] === 'mix').length, 1);
      if (block === 'call') f.emit('callStateChangeEx', 0);
      if (block === 'alarm') f.busy = 0;
      hold?.release();
    }
    f.emit('audioRendererChange', []);
    f.emit('audioCapturerChange', []);
    renderer.audioInterrupt({ hintType: 1 });
    await setImmediate();
    assert.equal(f.calls.filter(c => c[0] === 'mix').length, 2);
    assert.equal(f.calls.filter(c => c === 'start').length, f.exclusive ? 1 : 2);
    assert.deepEqual(f.errors, []);
    if (f.exclusive) {
      f.exclusive = false;
      f.focus();
      await setImmediate();
      assert.equal(f.calls.filter(c => c === 'start').length, 2);
    }
  });
}

test('a microphone hold also waits for a closed player and rejects an unconfirmed release', async t => {
  for (const failure of ['pause', 'flush', 'close', 'release']) {
    const f = system(t);
    const renderer = await f.start();
    const release = Promise.withResolvers();
    f.release = release.promise;
    f.rejectPause = failure === 'pause';
    f.rejectFlush = failure === 'flush';
    f.rejectRelease = failure === 'release';
    if (!f.rejectPause && !f.rejectFlush) f.player.close();
    const hold = f.holdDesktopPlayback();
    let started = false;
    const ready = hold.ready.then(() => { started = true; });
    await setImmediate();
    assert.equal(f.calls.at(-1), 'release');
    assert.equal(started, false);
    release.resolve();
    if (f.rejectRelease) {
      await assert.rejects(ready);
      assert.equal(started, false);
    } else {
      await ready;
      assert.equal(renderer.state, 5);
      assert.equal(started, true);
    }
    hold.release();
    assert.deepEqual(f.errors, []);
  }
});

test('one transient release failure is retried on the same queue before the next microphone', async t => {
  const f = system(t);
  const renderer = await f.start();
  f.rejectRelease = true;
  f.player.close();
  await setImmediate();
  assert.equal(renderer.state, 2);
  f.rejectRelease = false;
  const hold = f.holdDesktopPlayback();
  await hold.ready;
  assert.equal(renderer.state, 5);
  assert.deepEqual(f.calls.slice(-3), ['release', 'deactivate', 'release']);
  hold.release();
});

test('a delayed initial release and a stalled retry share a single three second budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = system(t);
  const renderer = await f.start();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  f.release = first.promise;
  f.rejectRelease = true;
  f.player.close();
  const hold = f.holdDesktopPlayback();
  const result = assert.rejects(hold.ready);
  await setImmediate();
  t.mock.timers.tick(2500);
  f.release = second.promise;
  first.resolve();
  await setImmediate();
  assert.equal(f.calls.filter(c => c === 'release').length, 2);
  t.mock.timers.tick(500);
  await result;
  hold.release();
  assert.equal(renderer.state, 2);
  f.rejectRelease = false;
  second.resolve();
  await setImmediate();
  assert.equal(renderer.state, 5);
  assert.equal(f.calls.filter(c => c === 'release').length, 2);
});

test('wired and Bluetooth loss stop playback even while waiting for renderer creation', async t => {
  for (const device of [4, 8]) {
    const f = system(t);
    f.device = device;
    f.sound.save('a', true);
    const waiting = Promise.withResolvers();
    f.delay = waiting.promise;
    const renderer = await f.start();
    if (device === 4) {
      waiting.resolve();
      await setImmediate();
      renderer.outputDeviceChangeWithInfo({ changeReason: 2, devices: [{ deviceType: 2 }] });
      assert.ok(renderer.pull().every(x => x === 0));
    } else {
      f.emit('deviceChange', { type: 1, deviceDescriptors: [{ deviceType: 8 }] });
      waiting.resolve();
    }
    await setImmediate();
    assert.equal(f.unplugged, 1);
    assert.equal(f.sound.load('a'), false);
    assert.equal(renderer.state, 5);
    if (device === 8) assert.deepEqual(f.calls, [['mix', 1], 'release', 'deactivate']);
    else assert.deepEqual(f.calls.slice(-2), ['release', 'deactivate']);
    assert.deepEqual(f.errors, []);
  }
});

test('saved sound belongs to one pairing and never resumes to a speaker after an unplug in the background', async t => {
  const f = system(t);
  f.sound.save('a', true);
  assert.equal(f.output().load('b'), false);
  f.scope = 'company';
  assert.equal(f.output().load('a'), false);
  f.scope = 'official';
  f.pairing++;
  assert.equal(f.output().load('a'), false);
  f.pairing--;
  assert.equal(f.output().load('a'), true);
  const renderer = await f.start();
  f.device = 8;
  renderer.outputDeviceChangeWithInfo({ changeReason: 1, devices: [{ deviceType: 8 }] });
  f.player.close();
  assert.equal(f.output().load('a'), true);
  f.device = 2;
  assert.equal(f.output().load('a'), false);
  f.device = 8;
  assert.equal(f.output().load('a'), false);
  f.sound.save('a', true);
  f.prefs.forgetDesktopSound('company');
  assert.equal(f.output().load('a'), true);
  f.prefs.forgetDesktopSound('official');
  assert.equal(f.output().load('a'), false);
});
