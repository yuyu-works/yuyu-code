import { RemoteDesktopAudioBuffer } from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

export function soundSystem() {
  const disk = new Map();
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => disk.get(key) ?? fallback,
    getAllSync: () => Object.fromEntries(disk),
    putSync: (key, value) => disk.set(key, value), deleteSync: key => disk.delete(key), async flush() {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const f = {
    scope: 'official', pairing: 1, device: 2, decoders: [], renderers: [], calls: [], errors: [],
    busy: 0, unplugged: 0, interrupted: [], disk, prefs, intervals: new Set(),
  };
  const listeners = new Map();
  const screens = new Map();
  const commonEventManager = {
    Support: { COMMON_EVENT_SCREEN_OFF: 'off', COMMON_EVENT_SCREEN_LOCKED: 'lock', COMMON_EVENT_SCREEN_UNLOCKED: 'unlock' },
    createSubscriberSync: settings => settings,
    subscribe(subscriber, receive) { screens.set(subscriber, receive); },
    unsubscribe(subscriber) { screens.delete(subscriber); },
  };
  f.commonEventManager = commonEventManager;
  f.screen = (event, target) => {
    for (const [subscriber, receive] of [...screens]) {
      const desktop = subscriber.events.includes('unlock');
      if (target && (target === 'desktop') !== desktop) continue;
      if (subscriber.events.includes(event)) receive(null, { event });
    }
  };
  f.screens = screens;
  function on(type, ...args) { listeners.set(type, args.at(-1)); }
  function off(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); }
  const manager = {
    getRoutingManager: () => manager, getSessionManager: () => manager, getStreamManager: () => manager,
    getPreferredOutputDeviceForRendererInfoSync: () => [{ deviceType: f.device }],
    async activateAudioSession(policy) {
      f.calls.push(['mix', policy.concurrencyMode]);
      if (f.exclusive) { await f.refusal; throw new Error('Busy'); }
    },
    async deactivateAudioSession() { f.calls.push('deactivate'); },
    isStreamActive: usage => usage === f.busy || (usage === 1 && f.music),
    getCurrentAudioCapturerInfoArraySync() {
      return f.recording || f.retained ? [{ capturerInfo: { source: 0, capturerFlags: 0 } }] : [];
    },
    isRecordingAvailable(info) {
      if (info.source !== 0 || info.capturerFlags !== 0) throw new Error('Expected microphone focus check');
      return !f.recording;
    },
    on(type, ...args) {
      if (type === 'deviceChange' && f.routeFailed) throw new Error('route');
      on(type, ...args);
    },
    off,
  };
  const audio = {
    getAudioManager: () => manager,
    AudioSamplingRate: { SAMPLE_RATE_48000: 48000 }, AudioChannel: { CHANNEL_2: 2 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 's16' }, AudioEncodingType: { ENCODING_TYPE_RAW: 'raw' },
    AudioPrivacyType: { PRIVACY_TYPE_PRIVATE: 1 }, DeviceFlag: { OUTPUT_DEVICES_FLAG: 1 },
    StreamUsage: { STREAM_USAGE_MOVIE: 10, STREAM_USAGE_MUSIC: 1, STREAM_USAGE_ALARM: 4,
      STREAM_USAGE_VOICE_COMMUNICATION: 2, STREAM_USAGE_VIDEO_COMMUNICATION: 17, STREAM_USAGE_RINGTONE: 6 },
    SourceType: { SOURCE_TYPE_MIC: 0, SOURCE_TYPE_PLAYBACK_CAPTURE: 2, SOURCE_TYPE_INVALID: -1 },
    DeviceType: { SPEAKER: 2, WIRED_HEADPHONES: 4, BLUETOOTH_A2DP: 8 },
    DeviceChangeType: { DISCONNECT: 1 }, AudioStreamDeviceChangeReason: { REASON_OLD_DEVICE_UNAVAILABLE: 2 },
    AudioState: { STATE_RUNNING: 2, STATE_PAUSED: 3, STATE_STOPPED: 4, STATE_RELEASED: 5, STATE_PREPARED: 1 },
    AudioConcurrencyMode: { CONCURRENCY_MIX_WITH_OTHERS: 1 },
    AudioSessionStateChangeHint: {
      AUDIO_SESSION_STATE_CHANGE_HINT_RESUME: 0, AUDIO_SESSION_STATE_CHANGE_HINT_PAUSE: 1,
      AUDIO_SESSION_STATE_CHANGE_HINT_STOP: 2, AUDIO_SESSION_STATE_CHANGE_HINT_UNDUCK: 5,
      AUDIO_SESSION_STATE_CHANGE_HINT_MUTE_SUGGESTION: 6, AUDIO_SESSION_STATE_CHANGE_HINT_UNMUTE_SUGGESTION: 7,
    },
    InterruptHint: { INTERRUPT_HINT_RESUME: 1, INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3,
      INTERRUPT_HINT_DUCK: 4, INTERRUPT_HINT_UNDUCK: 5, INTERRUPT_HINT_MUTE: 6, INTERRUPT_HINT_UNMUTE: 7 },
    async createAudioRenderer(options) {
      const renderer = {
        options, state: 1,
        on(name, fn) { this[name] = fn; },
        async start() {
          const code = f.startCode;
          if (f.startWait) await f.startWait;
          if (code) {
            const stop = () => this.audioInterrupt({ hintType: 3 });
            if (f.stop === 'before') stop();
            if (f.stop === 'after') setImmediate(stop);
            throw Object.assign(new Error('start'), { code });
          }
          if (f.startFailed) throw new Error('start');
          this.state = 2;
          f.calls.push('start');
        },
        async pause() {
          if (f.rejectPause) throw new Error('pause');
          this.state = 3;
          f.calls.push('pause');
        },
        async flush() { if (f.rejectFlush) throw new Error('flush'); f.calls.push('flush'); },
        async release() {
          f.calls.push('release');
          await f.release;
          if (f.rejectRelease) throw new Error('release');
          this.state = 5;
          if (f.echoRelease) setImmediate(() => f.emit('audioRendererChange', []));
        },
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
  const { DesktopSound, holdDesktopPlayback, lockDesktopPlayback } = load('state/DesktopSound.ets', {
    commonEventManager,
    setInterval(fn, ms) {
      const id = setInterval(fn, ms);
      f.intervals.add(id);
      return id;
    },
    clearInterval(id) { f.intervals.delete(id); clearInterval(id); },
    ...prefs, audio, RemoteDesktopAudioBuffer, currentHostStorageScope: () => f.scope,
    LiveHost: { pairingKey: id => JSON.stringify([f.scope, id, f.pairing]) },
    canIUse: () => true, supportsOpus: () => !f.unsupported,
    observer: { on, off }, call: { hasCallSync: () => !!f.call, TelCallState: { TEL_CALL_STATE_IDLE: 0 } },
    createOpusDecoder(output) {
      const decoder = {
        submit(seq, flags, ms, data) {
          if (f.submit) return f.submit(decoder, seq, flags, ms, data);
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
  f.DesktopSound = DesktopSound;
  f.holdDesktopPlayback = holdDesktopPlayback;
  f.lockDesktopPlayback = lockDesktopPlayback;
  f.emit = (key, event) => {
    if (key === 'callStateChangeEx') f.call = event > 0;
    listeners.get(key)?.(event);
  };
  f.mixes = () => f.calls.filter(c => c[0] === 'mix').length;
  f.starts = () => f.calls.filter(c => c === 'start').length;
  f.focus = (stateChangeHint = 0) => f.emit('audioSessionStateChanged', { stateChangeHint });
  f.listeners = listeners;
  return f;
}
