import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { RemoteDesktopAudioBuffer } from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

function system(t) {
  const disk = new Map();
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => disk.get(key) ?? fallback,
    getAllSync: () => Object.fromEntries(disk),
    putSync: (key, value) => disk.set(key, value), deleteSync: key => disk.delete(key), async flush() {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const f = {
    scope: 'official', pairing: 1, device: 2, decoders: [], renderers: [], calls: [], errors: [],
    playing: false, unplugged: 0, interrupted: [], disk, prefs,
  };
  const listeners = new Map();
  function on(type, ...args) { listeners.set(type, args.at(-1)); }
  function off(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); }
  const manager = {
    getRoutingManager: () => manager, getSessionManager: () => manager, getStreamManager: () => manager,
    getPreferredOutputDeviceForRendererInfoSync: () => [{ deviceType: f.device }],
    async activateAudioSession(policy) { f.calls.push(['mix', policy.concurrencyMode]); },
    async deactivateAudioSession() { f.calls.push('deactivate'); },
    isStreamActive: usage => usage === f.busy,
    on, off,
  };
  const audio = {
    getAudioManager: () => manager,
    AudioSamplingRate: { SAMPLE_RATE_48000: 48000 }, AudioChannel: { CHANNEL_2: 2 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 's16' }, AudioEncodingType: { ENCODING_TYPE_RAW: 'raw' },
    AudioPrivacyType: { PRIVACY_TYPE_PRIVATE: 1 }, DeviceFlag: { OUTPUT_DEVICES_FLAG: 1 },
    StreamUsage: { STREAM_USAGE_MOVIE: 10, STREAM_USAGE_MUSIC: 1 },
    DeviceType: { SPEAKER: 2, WIRED_HEADPHONES: 4, BLUETOOTH_A2DP: 8 },
    DeviceChangeType: { DISCONNECT: 1 }, AudioStreamDeviceChangeReason: { REASON_OLD_DEVICE_UNAVAILABLE: 2 },
    AudioState: { STATE_RUNNING: 2, STATE_PAUSED: 3, STATE_STOPPED: 4 },
    AudioConcurrencyMode: { CONCURRENCY_MIX_WITH_OTHERS: 1 },
    InterruptHint: { INTERRUPT_HINT_RESUME: 1, INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3 },
    async createAudioRenderer(options) {
      const renderer = {
        options, state: 1,
        on(name, fn) { this[name] = fn; },
        async start() { this.state = 2; f.calls.push('start'); },
        async pause() { this.state = 3; f.calls.push('pause'); },
        async flush() { f.calls.push('flush'); },
        async release() { this.state = 5; f.calls.push('release'); },
        pull() {
          const out = new Int16Array(1920).fill(-1);
          this.writeData(out.buffer);
          return out;
        },
      };
      f.renderers.push(renderer);
      await f.delay;
      return renderer;
    },
  };
  const { DesktopSound } = load('state/DesktopSound.ets', {
    ...prefs, audio, RemoteDesktopAudioBuffer, currentHostStorageScope: () => f.scope,
    LiveHost: { pairingKey: id => JSON.stringify([f.scope, id, f.pairing]) },
    canIUse: () => true, supportsOpus: () => !f.unsupported,
    observer: { on, off }, call: { hasCallSync: () => !!f.call, TelCallState: { TEL_CALL_STATE_IDLE: 0 } },
    createOpusDecoder(output) {
      const decoder = {
        submit(seq, flags, ms, data) {
          output(seq, flags, ms, new Int16Array(1920).fill(data[0] * 100));
          return true;
        },
        output, close() { this.closed = true; },
      };
      f.decoders.push(decoder);
      return decoder;
    },
  });
  f.output = () => new DesktopSound(code => f.errors.push(code));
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
  f.emit = (key, event) => listeners.get(key)?.(event);
  f.send = (seq, flags = 0) => f.player.packet({ seq, flags, payload: Uint8Array.of(seq + 1) }, 20 * seq);
  f.start = async () => {
    f.player.start();
    await setImmediate();
    return f.renderers.at(-1);
  };
  t.after(async () => {
    f.player.close();
    await setImmediate();
    assert.equal(listeners.size, 0);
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
  assert.equal(renderer.state, 3);
  f.emit('callStateChangeEx', 0);
  await setImmediate();
  assert.equal(renderer.state, 2);
  renderer.audioInterrupt({ hintType: 3 });
  f.busy = 1;
  f.emit('audioRendererChange', []);
  await setImmediate();
  assert.equal(renderer.state, 3);
  f.busy = 0;
  f.emit('audioRendererChange', []);
  await setImmediate();
  assert.equal(renderer.state, 2);
  assert.deepEqual(f.errors, []);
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
    if (device === 8) assert.deepEqual(f.calls, ['release']);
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
