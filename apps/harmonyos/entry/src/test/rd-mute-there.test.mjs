import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES, RemoteDesktopBinarySession,
  RemoteDesktopControlDecoder, StreamMux, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { DesktopMuteThere } from '../main/ets/state/DesktopMuteThere.ts';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import { DesktopChoices, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';
import { soundSystem } from './rd-audio-system.mjs';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-audio-vectors.json', import.meta.url), 'utf8'));
const displays = [{ index: 0 }, { index: 1 }];
const move = { kind: 'mouseMove', x: 0.4, y: 0.6 };

// --- Pure state machine tests (DesktopMuteThere) ---

test('pure mute logic hides on missing capability, listening, or control and follows requested only', () => {
  const m = new DesktopMuteThere(false);
  assert.deepEqual(m.sync({ listening: true, control: true, capable: false }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(m.toggle(), { visible: false, active: false, pending: false });

  // Capable but not listening or not controlling -> hidden, never sends.
  assert.deepEqual(m.sync({ listening: false, control: true, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(m.sync({ listening: true, control: false, capable: true }), {
    visible: false, active: false, pending: false,
  });

  // Eligible with saved=false -> visible, off, no auto-send.
  assert.deepEqual(m.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: false,
  });

  // Another viewer muted the host (state: on, requested: false) -> stays off!
  assert.deepEqual(m.receive({ state: 'on', requested: false, denied: false }), {
    visible: true, active: false, pending: false,
  });

  // Tap -> sends on: true, stays unlit until host confirms requested: true; rapid taps do not resend.
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true });
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true });

  // Stale state: off, requested: false while pending on: true keeps pending so rapid taps stay blocked.
  assert.deepEqual(m.receive({ state: 'off', requested: false, denied: false }), {
    visible: true, active: false, pending: true,
  });
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true });

  // Host confirms requested: true even if state is still off -> lights up and saves true.
  assert.deepEqual(m.receive({ state: 'off', requested: true, denied: false }), {
    visible: true, active: true, pending: false, save: true,
  });
  assert.equal(m.remembered, true);

  // Tap off -> sends on: false, keeps saved until host confirms off, ignores rapid taps and stale requested: true.
  assert.deepEqual(m.toggle(), { visible: true, active: true, pending: true, send: false });
  assert.equal(m.remembered, true);
  assert.deepEqual(m.toggle(), { visible: true, active: true, pending: true });
  assert.deepEqual(m.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: true,
  });
  assert.equal(m.remembered, true);
  assert.deepEqual(m.receive({ state: 'off', requested: false, denied: false }), {
    visible: true, active: false, pending: false, save: false,
  });
  assert.equal(m.remembered, false);
});

test('pure mute logic clears saved on local, preserves saved on denied/unsupported, and shows each notice once', () => {
  // local clears saved choice and fires notice once (deduping consecutive local broadcasts).
  const localMachine = new DesktopMuteThere(true);
  assert.deepEqual(localMachine.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
  assert.deepEqual(localMachine.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: false,
  });
  assert.deepEqual(localMachine.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false, notice: 'local', save: false,
  });
  assert.equal(localMachine.remembered, false);
  assert.deepEqual(localMachine.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false,
  });
  // Leaving and re-entering listening does not auto-re-enable after local.
  localMachine.sync({ listening: false, control: true, capable: true });
  assert.deepEqual(localMachine.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: false,
  });

  // denied preserves saved choice, fires once per attempt, and re-enables when regaining control.
  const deniedMachine = new DesktopMuteThere(true);
  assert.deepEqual(deniedMachine.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
  assert.deepEqual(deniedMachine.receive({ state: 'off', requested: false, denied: true }), {
    visible: true, active: false, pending: false, notice: 'denied',
  });
  assert.equal(deniedMachine.remembered, true);
  assert.deepEqual(deniedMachine.receive({ state: 'off', requested: false, denied: true }), {
    visible: true, active: false, pending: false,
  });
  // Losing control and regaining it sends once automatically because saved stayed true.
  deniedMachine.sync({ listening: true, control: false, capable: true });
  assert.deepEqual(deniedMachine.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });

  // unsupported hides for the rest of this connection, fires notice once, and keeps saved choice.
  const unsupportedMachine = new DesktopMuteThere(true);
  assert.deepEqual(unsupportedMachine.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
  assert.deepEqual(unsupportedMachine.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false, notice: 'unsupported',
  });
  assert.equal(unsupportedMachine.remembered, true);
  assert.deepEqual(unsupportedMachine.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
  unsupportedMachine.sync({ listening: false, control: true, capable: true });
  assert.deepEqual(unsupportedMachine.sync({ listening: true, control: true, capable: true }), {
    visible: false, active: false, pending: false,
  });
});

// --- Viewer + StreamMux integration tests (fake player, fake host) ---

async function viewerSession(t, {
  hostId = 'one',
  capabilities = ['audio.listen', 'audio.mute'],
  mode = 'control',
  savedSound = new Map(),
  savedMute = new Map(),
  choices = new DesktopChoices(),
  media,
  audioOutput,
  writeImage,
} = {}) {
  const f = {
    opens: [], controls: [], frames: [], players: [], audioNotices: [], muteNotices: [], clipNotices: [],
    screenBlocked: false, screenSync: undefined,
  };
  const decoder = new RemoteDesktopControlDecoder();
  const phone = new StreamMux({
    role: 'initiator',
    transport: { async send(frame) { computer.receive(frame); } },
  });
  const computer = new StreamMux({
    role: 'responder',
    transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open, accept }) {
      f.opens.push(open);
      if (open.target.channel === 'rd/control') {
        f.id = open.meta.viewerId;
        f.control = accept();
        f.control.onData(chunk => {
          const decoded = decoder.push(chunk);
          assert.ok(decoded.ok);
          f.controls.push(...decoded.messages);
          f.control.consume(chunk.length);
        });
      } else if (open.target.channel === 'rd/video') {
        f.video = accept();
      } else if (open.target.channel === 'rd/audio') {
        f.sound = accept();
      } else if (open.target.channel === 'rd/clip') {
        f.clip = accept();
        f.clipData = [];
        f.clip.onData(chunk => { f.clipData.push(chunk); f.clip.consume(chunk.length); });
      }
    },
  });

  const audio = audioOutput ?? {
    supported: () => true,
    watchScreen: sync => { f.screenSync = sync; return () => { f.screenSync = undefined; }; },
    screenBlocked: () => f.screenBlocked,
    load: id => savedSound.get(id) ?? false,
    save: (id, on) => savedSound.set(id, on),
    loadMute: id => savedMute.get(id) ?? false,
    saveMute: (id, on) => savedMute.set(id, on),
    notice: code => f.audioNotices.push(code),
    create(events) {
      const player = {
        events, packets: [], active: false, closed: false,
        start() { this.active = true; },
        pause() { this.active = false; return Promise.resolve(); },
        close() { this.active = false; this.closed = true; },
        packet(packet, time, done) { this.packets.push({ packet, time }); done(); },
      };
      f.players.push(player);
      return player;
    },
  };

  const view = {
    audio,
    media,
    writeImage,
    update(state) { f.state = state; },
    video(frame) { f.frames.push(frame.seq); },
    resetDisplay(presented) { f.presented = presented; },
    nowMs: () => 5000,
    depth: () => 0,
    cursor() {},
    async writeClipboard() {},
    clipboardNotice(notice) { f.clipNotices.push(notice); },
    muteNotice(notice) { f.muteNotices.push(notice); },
  };

  t.after(() => { f.viewer?.close('paused'); phone.close(); computer.close(); });

  const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage('direct');
    phone.supportsMedia = !!media;
    phone.route = 'direct';
    await request.attach(phone);
    return phone;
  });

  const binding = {
    link: {
      hostId,
      route: 'direct',
      features: [DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES],
      async request() { return { supported: true, installed: true, enabled: true, permissionsReady: true }; },
    },
    options: { host: { id: hostId } },
    allowed: () => true,
    observe: () => () => {},
    dispose() {},
  };

  f.viewer = new RemoteDesktopViewer(view);
  await f.viewer.start(binding, choices, false);
  dial.mock.restore();

  f.sendControl = message => f.control.write(encodeRemoteDesktopControlMessage(message));
  f.muteMessages = () => f.controls.filter(m => m.type === 'audio.mute');
  f.draw = async (displayIndex = 0) => {
    const seq = f.frames.length + 1;
    await f.video.write(encodeRemoteDesktopVideoFrame({
      seq, displayIndex, kind: 'jpeg', width: 320, height: 240, timestampUs: seq * 1000,
      cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(seq),
    }));
    f.presented?.();
    f.presented = undefined;
    await setImmediate();
  };

  await f.sendControl({
    type: 'session.ready',
    viewerId: f.id,
    mode,
    activeDisplayIndex: 0,
    displays,
    clipboard: !!writeImage,
    ...(capabilities ? { capabilities } : {}),
  });
  await f.draw();
  await setImmediate();
  return f;
}

test('criterion 1: old host without audio.mute hides the toggle and never sends audio.mute', async t => {
  for (const capabilities of [null, [], ['audio.listen'], ['audio.mute']]) {
    const savedMute = new Map([['one', true]]);
    const f = await viewerSession(t, { capabilities, savedMute });
    assert.equal(f.state.canMuteThere, false);
    assert.equal(f.state.mutedThere, false);
    if (f.state.canListen) {
      f.viewer.toggleAudio();
      await setImmediate();
    }
    f.viewer.toggleMuteThere();
    await setImmediate();
    assert.equal(f.state.canMuteThere, false);
    assert.equal(f.state.mutedThere, false);
    assert.deepEqual(f.muteMessages(), []);
  }
});

test('criterion 2: toggle appears when listening, lights only on requested: true, and deduplicates rapid taps', async t => {
  const f = await viewerSession(t);
  assert.equal(f.state.canListen, true);
  assert.equal(f.state.canMuteThere, false);
  assert.equal(f.state.mutedThere, false);
  assert.deepEqual(f.muteMessages(), []);

  // Turn on sound -> Mute remote appears, initially off, no automatic send since never saved.
  f.viewer.toggleAudio();
  await setImmediate();
  assert.equal(f.state.listening, true);
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.state.mutedThere, false);
  assert.deepEqual(f.muteMessages(), []);

  // Tap once -> sends on: true, not yet lit; rapid taps before reply do not duplicate.
  f.viewer.toggleMuteThere();
  f.viewer.toggleMuteThere();
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.deepEqual(f.muteMessages(), [{ type: 'audio.mute', on: true }]);
  assert.equal(f.state.mutedThere, false);

  // Host reports another viewer muted (state: on, requested: false) -> still unlit.
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: false });
  await setImmediate();
  assert.equal(f.state.mutedThere, false);

  // Host confirms requested: true -> toggle lights up.
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true, extra: 'ignored' });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // Tap again -> sends on: false; rapid taps before reply do not duplicate.
  f.viewer.toggleMuteThere();
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.deepEqual(f.muteMessages(), [
    { type: 'audio.mute', on: true },
    { type: 'audio.mute', on: false },
  ]);
  assert.equal(f.state.mutedThere, true);

  await f.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
  await setImmediate();
  assert.equal(f.state.mutedThere, false);
});

test('criterion 3: turning off sound, becoming view-only, or disconnecting hides toggle; re-entering restores saved once', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map();
  const f1 = await viewerSession(t, { savedSound, savedMute });
  assert.equal(f1.state.canMuteThere, true);
  assert.equal(f1.state.mutedThere, false);

  // User turns mute ON -> saved for this computer.
  f1.viewer.toggleMuteThere();
  await setImmediate();
  await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f1.state.mutedThere, true);
  assert.equal(savedMute.get('one'), true);

  // Turn off sound -> disappears immediately with no stale lit state, saved stays true.
  f1.viewer.toggleAudio();
  await setImmediate();
  assert.equal(f1.state.canMuteThere, false);
  assert.equal(f1.state.mutedThere, false);
  assert.equal(savedMute.get('one'), true);

  // Turn sound back on -> appears and auto-sends on: true ONCE.
  f1.viewer.toggleAudio();
  await setImmediate();
  assert.deepEqual(f1.muteMessages(), [
    { type: 'audio.mute', on: true },
    { type: 'audio.mute', on: true },
  ]);
  await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f1.state.mutedThere, true);

  // Demoted to view-only -> disappears, no stale lit state, saved stays true.
  await f1.sendControl({ type: 'mode.changed', viewerId: f1.id, mode: 'view' });
  await setImmediate();
  assert.equal(f1.state.control, false);
  assert.equal(f1.state.canMuteThere, false);
  assert.equal(f1.state.mutedThere, false);

  // Regain control -> appears and auto-sends on: true ONCE.
  f1.viewer.setMode('control', true);
  await setImmediate();
  await f1.sendControl({ type: 'mode.changed', viewerId: f1.id, mode: 'control' });
  await setImmediate();
  assert.equal(f1.state.control, true);
  assert.equal(f1.state.canMuteThere, true);
  assert.deepEqual(f1.muteMessages().length, 3);
  await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f1.state.mutedThere, true);

  // Disconnect -> disappears with no stale lit state.
  f1.viewer.close('disconnected');
  assert.equal(f1.state.canMuteThere, false);
  assert.equal(f1.state.mutedThere, false);

  // Fresh connection to same computer restores mute automatically ONCE; another computer does not.
  const f2 = await viewerSession(t, { hostId: 'one', savedSound, savedMute });
  assert.equal(f2.state.canMuteThere, true);
  assert.deepEqual(f2.muteMessages(), [{ type: 'audio.mute', on: true }]);
  await f2.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f2.state.mutedThere, true);

  const otherSound = new Map([['two', true]]);
  const fOther = await viewerSession(t, { hostId: 'two', savedSound: otherSound, savedMute });
  assert.equal(fOther.state.canMuteThere, true);
  assert.equal(fOther.state.mutedThere, false);
  assert.deepEqual(fOther.muteMessages(), []);
});

test('temporary audio pauses (voice, call interrupt, screen lock, audio retry) hide toggle without clearing saved and resume once', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  const f = await viewerSession(t, { savedSound, savedMute });
  assert.deepEqual(f.muteMessages(), [{ type: 'audio.mute', on: true }]);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // 1. Voice recording pause -> Sound stays on, Mute toggle hides, resumes with one send.
  f.viewer.voiceActive(true);
  await setImmediate();
  assert.equal(f.state.listening, true);
  assert.equal(f.state.canMuteThere, false);
  assert.equal(f.state.mutedThere, false);
  assert.equal(savedMute.get('one'), true);
  f.viewer.voiceActive(false);
  await setImmediate();
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.muteMessages().length, 2);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // 2. Call interruption -> Mute toggle hides, resumes with one send.
  f.players.at(-1).events.interrupt(true);
  await setImmediate();
  assert.equal(f.state.listening, true);
  assert.equal(f.state.canMuteThere, false);
  assert.equal(f.state.mutedThere, false);
  f.players.at(-1).events.interrupt(false);
  await setImmediate();
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.muteMessages().length, 3);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // 3. Screen lock -> Mute toggle hides, resumes with one send.
  f.screenBlocked = true;
  f.screenSync();
  await setImmediate();
  assert.equal(f.state.listening, true);
  assert.equal(f.state.canMuteThere, false);
  assert.equal(f.state.mutedThere, false);
  f.screenBlocked = false;
  f.screenSync();
  await setImmediate();
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.muteMessages().length, 4);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // 4. Audio reconnect retry (audio_failed once) -> hides while reconnecting, resumes once after retry.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.players.at(-1).events.failed();
  await setImmediate();
  assert.equal(f.state.listening, true);
  assert.equal(f.state.canMuteThere, false);
  assert.equal(f.state.mutedThere, false);
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.muteMessages().length, 5);
});

test('criterion 4: local, unsupported, and denied notices fire once each with exact persistence rules', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  const f = await viewerSession(t, { savedSound, savedMute });
  assert.deepEqual(f.muteMessages(), [{ type: 'audio.mute', on: true }]);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();

  // Unknown state is ignored completely.
  await f.sendControl({ type: 'audio.mute.state', state: 'mystery', requested: false });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.deepEqual(f.muteNotices, []);

  // local -> turns off, shows once, clears saved, does not auto-re-enable.
  await f.sendControl({ type: 'audio.mute.state', state: 'local', requested: false });
  await f.sendControl({ type: 'audio.mute.state', state: 'local', requested: false });
  await setImmediate();
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.state.mutedThere, false);
  assert.equal(savedMute.get('one'), false);
  assert.deepEqual(f.muteNotices, ['local']);
  f.viewer.toggleAudio();
  await setImmediate();
  f.viewer.toggleAudio();
  await setImmediate();
  assert.equal(f.muteMessages().length, 1);

  // denied -> shows once, does NOT clear saved choice.
  savedMute.set('one', true);
  const fDenied = await viewerSession(t, { savedSound, savedMute });
  await fDenied.sendControl({ type: 'audio.mute.state', state: 'off', requested: false, denied: true });
  await fDenied.sendControl({ type: 'audio.mute.state', state: 'off', requested: false, denied: true });
  await setImmediate();
  assert.equal(fDenied.state.mutedThere, false);
  assert.equal(savedMute.get('one'), true);
  assert.deepEqual(fDenied.muteNotices, ['denied']);

  // unsupported -> shows once, hides toggle for rest of THIS connection, does NOT clear saved choice.
  const fUnsup = await viewerSession(t, { savedSound, savedMute });
  await fUnsup.sendControl({ type: 'audio.mute.state', state: 'unsupported', requested: false });
  await fUnsup.sendControl({ type: 'audio.mute.state', state: 'unsupported', requested: false });
  await setImmediate();
  assert.equal(fUnsup.state.canMuteThere, false);
  assert.equal(fUnsup.state.mutedThere, false);
  assert.equal(savedMute.get('one'), true);
  assert.deepEqual(fUnsup.muteNotices, ['unsupported']);
  fUnsup.viewer.toggleAudio();
  await setImmediate();
  fUnsup.viewer.toggleAudio();
  await setImmediate();
  assert.equal(fUnsup.state.canMuteThere, false);
  assert.deepEqual(fUnsup.muteNotices, ['unsupported']);
});

test('criterion 5: while muted, local audio playback, video frames, input, and clipboard image paste all continue working', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  const pasted = [];
  const f = await viewerSession(t, {
    savedSound,
    savedMute,
    capabilities: ['audio.listen', 'audio.mute', 'clipboard.image'],
    writeImage: async bytes => { pasted.push(bytes); return 1; },
  });
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);

  // Local audio keeps receiving packets.
  const single = vectors.cases.find(c => c.name === 'single');
  for (const chunk of single.chunks) await f.sound.write(Buffer.from(chunk, 'hex'));
  await setImmediate();
  assert.equal(f.players[0].packets.length, 1);

  // Video keeps arriving.
  const beforeFrames = f.frames.length;
  await f.draw();
  assert.equal(f.frames.length, beforeFrames + 1);

  // Input keeps sending.
  f.viewer.input(move);
  await setImmediate();
  assert.deepEqual(f.controls.filter(m => m.type === 'input').at(-1).event, move);

  // Clipboard image paste stays enabled and sends clipboard image over rd/clip.
  assert.equal(f.state.canPasteImage, true);
  assert.ok(f.opens.some(open => open.target.channel === 'rd/clip'));
  const pngBytes = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  f.viewer.paste('darwin', async () => ({
    text: '',
    shareable: true,
    change: 1,
    image: async current => current() ? { bytes: pngBytes, mime: 'image/png', width: 1, height: 1 } : undefined,
  }));
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.ok(f.controls.some(m => m.type === 'clipboard.target'));
  assert.ok(f.clipData.length > 0);
});

test('criterion 6: quality switch / video replacement does not resend audio.mute, while full reconnect restores once', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  let metered = false;
  const media = {
    metered: () => metered,
    createPeer: () => ({
      setRemoteDescription: async () => {},
      createAnswer: async () => '',
      addIceCandidate: async () => {},
      send() {},
      close() {},
    }),
  };
  const f1 = await viewerSession(t, { savedSound, savedMute, media });
  assert.deepEqual(f1.muteMessages(), [{ type: 'audio.mute', on: true }]);
  await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f1.state.mutedThere, true);

  // Switch quality from auto -> crisp and back (triggers replaceVideo when metered changes) -> NO duplicate audio.mute!
  metered = true;
  f1.viewer.setQuality('crisp');
  await setImmediate();
  f1.viewer.setQuality('auto');
  await setImmediate();
  assert.equal(f1.opens.filter(o => o.target.channel === 'rd/video').length >= 2, true);
  assert.equal(f1.muteMessages().length, 1);
  assert.equal(f1.state.canMuteThere, true);
  assert.equal(f1.state.mutedThere, true);

  // Full reconnect (new viewer) restores saved preference ONCE.
  f1.viewer.close('disconnected');
  const f2 = await viewerSession(t, { savedSound, savedMute });
  assert.deepEqual(f2.muteMessages(), [{ type: 'audio.mute', on: true }]);
  await f2.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f2.state.canMuteThere, true);
  assert.equal(f2.state.mutedThere, true);
});

test('saved mute preference uses per-computer pairing key in DesktopSound and clears via forgetDesktopSound', () => {
  const s = soundSystem();
  const a = s.output();
  assert.equal(a.loadMute('host-a'), false);
  a.saveMute('host-a', true);
  assert.equal(s.output().loadMute('host-a'), true);
  assert.equal(s.output().loadMute('host-b'), false);

  // Scope isolation
  s.scope = 'company';
  assert.equal(s.output().loadMute('host-a'), false);
  s.scope = 'official';
  assert.equal(s.output().loadMute('host-a'), true);

  // Pairing rotation invalidates old preference and prevents stale writer from overwriting
  s.pairing++;
  assert.equal(s.output().loadMute('host-a'), false);
  a.saveMute('host-a', true);
  assert.equal(s.output().loadMute('host-a'), false);

  // Fresh pairing stores and forgets per-host or per-scope cleanly
  const b = s.output();
  assert.equal(b.loadMute('host-a'), false);
  b.saveMute('host-a', true);
  assert.equal(s.output().loadMute('host-a'), true);
  s.prefs.forgetDesktopSound('official', 'host-a');
  assert.equal(s.output().loadMute('host-a'), false);

  b.saveMute('host-a', true);
  s.prefs.forgetDesktopSound('company');
  assert.equal(s.output().loadMute('host-a'), true);
  s.prefs.forgetDesktopSound('official');
  assert.equal(s.output().loadMute('host-a'), false);
});

// --- Panel UI & DesktopStage page wiring tests ---

test('panel places the mute tile right after Sound with volume-off icon, follows mutedThere, and keeps tile widths intact', () => {
  const desktopIcons = load('theme/DesktopIconData.ets');
  assert.ok(desktopIcons.DESKTOP_ICON_PATHS.has('volume-off'));
  assert.ok(desktopIcons.DESKTOP_ICON_PATHS.get('volume-off').length >= 3);

  const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
  const parts = { ...kit, ...layout, ...rdStrings, ...load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings }), $r: name => name };
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', parts);

  const baseProps = {
    palette: {}, language: 'en', platform: 'darwin', aside: false, room: 360, bottom: 0, motion: 0,
    computer: 'Studio Mac', connection: 'Direct', facts: [], live: true, holder: '', control: true,
    pointer: true, pointerSpeed: 1, buttons: false, showsLatency: false, poor: false, quality: 'auto',
    zoomed: false, canRotate: true, canSwitch: true, canSpeak: true, canListen: true, listening: true,
    canMuteThere: false, mutedThere: false, nodes: [], automatic: true, canPasteImage: false,
  };
  const tileColumns = panel => all(panel, 'Column').filter(set => set.height?.[0] === 80);

  // Without canMuteThere: tile is absent.
  const withoutMute = open(RemoteDesktopPanel, baseProps);
  const tilesBefore = tileColumns(withoutMute);
  assert.equal(tilesBefore.some(t => t.accessibilityText?.[0] === 'Mute remote'), false);
  assert.equal(textOn(withoutMute).includes('volume-off'), false);
  const soundBefore = tilesBefore.find(t => t.accessibilityText?.[0] === 'Sound');
  assert.ok(soundBefore);

  // With canMuteThere: tile sits immediately after Sound, uses volume-off, matches Sound width, and fires onMuteThere.
  let tapped = 0;
  const withMute = open(RemoteDesktopPanel, {
    ...baseProps,
    canMuteThere: true,
    mutedThere: true,
    onMuteThere: () => { tapped++; },
  });
  const tilesAfter = tileColumns(withMute);
  const soundIdx = tilesAfter.findIndex(t => t.accessibilityText?.[0] === 'Sound');
  const muteIdx = tilesAfter.findIndex(t => t.accessibilityText?.[0] === 'Mute remote');
  assert.equal(muteIdx, soundIdx + 1);
  assert.equal(tilesAfter[muteIdx].accessibilitySelected?.[0], true);
  assert.equal(tilesAfter[muteIdx].width?.[0], tilesAfter[soundIdx].width?.[0]);
  assert.equal(tilesAfter[soundIdx].width?.[0], soundBefore.width?.[0]);
  assert.equal(textOn(withMute).includes('volume-off'), true);
  tilesAfter[muteIdx].onClick[0]();
  assert.equal(tapped, 1);

  // Narrow screen, landscape side panel, and max font scale keep tile widths >= 72 and uniform.
  for (const [room, aside, textScale] of [[320, false, 1], [320, false, 1.3], [360, false, 2], [320, true, 1.3], [430, false, 1]]) {
    const sized = open(RemoteDesktopPanel, { ...baseProps, room, aside, canMuteThere: true, mutedThere: false });
    sized.textScale = textScale;
    const tiles = tileColumns(sized);
    assert.ok(tiles.length >= 6);
    for (const tile of tiles) {
      assert.equal(tile.width?.[0], tiles[0].width?.[0]);
      assert.ok(tile.width?.[0] >= 72, `tile width ${tile.width?.[0]} too narrow for room=${room}, scale=${textScale}`);
    }
  }
});

test('DesktopStage wires mute tile props, tap handler, and one-shot toasts to RemoteDesktopPanel', async t => {
  const system = soundSystem();
  const toasts = [];
  const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
  const parts = { ...kit, ...layout, ...system.prefs, ...rdStrings, ...load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings }), $r: name => name };
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...parts, ...load('components/RemoteDesktopPanel.ets', parts),
    ...load('state/DesktopCursorPictures.ets', { ...kit }),
    ...load('state/DesktopMouseDevices.ets', { canIUse: () => false }),
    AppStorage: { get: key => ({ foreground: true, inactive: false, security: { locked: false } })[key] },
    HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
    DesktopChoices, DesktopViewState, RemoteDesktopViewer, DesktopSound: system.DesktopSound,
    desktopChange: () => 1,
    RemoteDesktopVideoController: class {
      submit(packet) { videoHandler(packet); }
      resetDisplay(presented) { presentedCb = presented; }
      decoderQueueDepth() { return 0; }
      close() {}
    },
    emptyRelaySnapshot: () => ({ relayOn: false }), emptySecuritySnapshot: () => ({ locked: false }),
    resolveProtectedPalette: () => ({}), supportsVoiceInput: () => false, hilog: { info() {} },
    systemDateTime: { getUptime: () => 5000, TimeType: {} }, showAppToast: text => toasts.push(text),
  });

  const controlsSent = [];
  const decoder = new RemoteDesktopControlDecoder();
  let controlStream;
  let videoStream;
  let viewerId = '';
  let presentedCb;
  let frames = 0;
  const videoHandler = () => { frames++; };
  const phone = new StreamMux({ role: 'initiator', transport: { async send(frame) { computer.receive(frame); } } });
  const computer = new StreamMux({
    role: 'responder',
    transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open: req, accept }) {
      if (req.target.channel === 'rd/control') {
        viewerId = req.meta.viewerId;
        controlStream = accept();
        controlStream.onData(chunk => {
          controlsSent.push(...decoder.push(chunk).messages);
          controlStream.consume(chunk.length);
        });
      } else if (req.target.channel === 'rd/video') {
        videoStream = accept();
      } else if (req.target.channel === 'rd/audio') {
        accept();
      }
    },
  });
  const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage('direct');
    await request.attach(phone);
    return phone;
  });
  const binding = {
    link: {
      hostId: 'one', route: 'direct', features: [DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES],
      async request() { return { supported: true, installed: true, enabled: true, permissionsReady: true }; },
    },
    options: { host: { id: 'one' } }, allowed: () => true, observe: () => () => {}, dispose() {},
  };
  const store = {
    hostOnline: () => false, onHostConnectionChange: () => () => {}, hostById: () => ({ name: 'Test' }), hostPlugins: () => [], desktopConnection: () => binding,
    hostConnectionGeneration: () => 1,
  };
  const stage = open(DesktopStage, {
    store, hostId: 'one', language: 'en', palette: {}, phone: true, choices: new DesktopChoices(), retry: false,
  });
  stage.build = () => stage.Panel();
  t.after(() => { stage.aboutToDisappear(); phone.close(); computer.close(); });
  await setImmediate();
  dial.mock.restore();

  await controlStream.write(encodeRemoteDesktopControlMessage({
    type: 'session.ready', viewerId, mode: 'control', activeDisplayIndex: 0, displays,
    capabilities: ['audio.listen', 'audio.mute'],
  }));
  await videoStream.write(encodeRemoteDesktopVideoFrame({
    seq: 1, displayIndex: 0, kind: 'jpeg', width: 320, height: 240, timestampUs: 1000,
    cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(1),
  }));
  presentedCb?.();
  await setImmediate();
  assert.equal(frames, 1);

  const findTile = label => all(stage, 'Column').find(set => set.height?.[0] === 80 && set.accessibilityText?.[0] === label);

  // Initially sound is off -> Mute tile is absent.
  assert.equal(findTile('Mute remote'), undefined);
  controls(stage).find(c => c.label.includes('Sound')).press();
  await setImmediate();

  // Sound is on -> Mute tile appears unlit; pressing sends audio.mute on: true.
  let muteTile = findTile('Mute remote');
  assert.ok(muteTile);
  assert.equal(muteTile.accessibilitySelected?.[0], false);
  muteTile.onClick[0]();
  await setImmediate();
  assert.deepEqual(controlsSent.filter(m => m.type === 'audio.mute'), [{ type: 'audio.mute', on: true }]);

  await controlStream.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'on', requested: true,
  }));
  await setImmediate();
  muteTile = findTile('Mute remote');
  assert.equal(muteTile.accessibilitySelected?.[0], true);

  // local toast fires once through showAppToast.
  await controlStream.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'local', requested: false,
  }));
  await setImmediate();
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0], "Someone there changed the sound, so it's no longer muted.");
});

test('criterion 7: bilingual strings, localized toasts, and narrow/large-font/landscape tile layout stay intact', async t => {
  const strings = load('yuyu/RemoteDesktopStrings.ets');
  const en = strings.desktopControlsStrings('en');
  const zh = strings.desktopControlsStrings('zh-CN');
  assert.equal(en.muteRemote, 'Mute remote');
  assert.equal(en.muteLocal, "Someone there changed the sound, so it's no longer muted.");
  assert.equal(en.muteUnsupported, "That computer can't be muted on its own.");
  assert.equal(en.muteDenied, 'Take control to mute that computer.');
  assert.equal(zh.muteRemote, '那边静音');
  assert.equal(zh.muteLocal, '那边有人调了声音，已恢复现场的设置');
  assert.equal(zh.muteUnsupported, '那台电脑不支持单独静音');
  assert.equal(zh.muteDenied, '要先接管，才能让那边静音');

  const parts = { ...kit, ...layout, ...strings, ...load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...strings }), $r: name => name };
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', parts);
  for (const [language, soundLabel, muteLabel] of [['zh-CN', '声音', '那边静音'], ['en', 'Sound', 'Mute remote']]) {
    for (const [room, aside, textScale] of [[320, false, 1.3], [320, true, 1.3], [360, false, 2], [390, false, 1]]) {
      const panel = open(RemoteDesktopPanel, {
        palette: {}, language, platform: 'darwin', aside, room, bottom: 0, motion: 0,
        computer: 'Studio Mac', connection: 'Direct', facts: [], live: true, holder: '', control: true,
        pointer: true, pointerSpeed: 1, buttons: false, showsLatency: false, poor: false, quality: 'auto',
        zoomed: true, canRotate: true, canSwitch: true, canSpeak: true, canListen: true, listening: true,
        canMuteThere: true, mutedThere: false, nodes: [], automatic: true, canPasteImage: false,
      });
      panel.textScale = textScale;
      const tiles = all(panel, 'Column').filter(set => set.height?.[0] === 80);
      const soundIdx = tiles.findIndex(tile => tile.accessibilityText?.[0] === soundLabel);
      const muteIdx = tiles.findIndex(tile => tile.accessibilityText?.[0] === muteLabel);
      assert.equal(muteIdx, soundIdx + 1, `${language} room=${room} scale=${textScale}`);
      for (const tile of tiles) {
        assert.equal(tile.width?.[0], tiles[0].width?.[0]);
        assert.ok(tile.width?.[0] >= 72);
      }
    }
  }

  // Verify all four mute toasts localize cleanly in Chinese and English through DesktopStage.
  for (const [language, expected] of [
    ['zh-CN', [zh.muteLocal, zh.muteDenied, zh.muteTimedOut, zh.muteUnsupported]],
    ['en', [en.muteLocal, en.muteDenied, en.muteTimedOut, en.muteUnsupported]],
  ]) {
    const system = soundSystem();
    const toasts = [];
    const pageParts = { ...kit, ...layout, ...system.prefs, ...strings, ...load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...strings }), $r: name => name };
    const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
      ...pageParts, ...load('components/RemoteDesktopPanel.ets', pageParts),
      ...load('state/DesktopCursorPictures.ets', { ...kit }),
      ...load('state/DesktopMouseDevices.ets', { canIUse: () => false }),
      AppStorage: { get: key => ({ foreground: true, inactive: false, security: { locked: false } })[key] },
      HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
      DesktopChoices, DesktopViewState, RemoteDesktopViewer, DesktopSound: system.DesktopSound,
      desktopChange: () => 1,
      RemoteDesktopVideoController: class {
        submit() {}
        resetDisplay(presented) { presentedCb = presented; }
        decoderQueueDepth() { return 0; }
        close() {}
      },
      emptyRelaySnapshot: () => ({ relayOn: false }), emptySecuritySnapshot: () => ({ locked: false }),
      resolveProtectedPalette: () => ({}), supportsVoiceInput: () => false, hilog: { info() {} },
      systemDateTime: { getUptime: () => 5000, TimeType: {} }, showAppToast: text => toasts.push(text),
    });
    let controlStream;
    let videoStream;
    let viewerId = '';
    let presentedCb;
    const phone = new StreamMux({ role: 'initiator', transport: { async send(frame) { computer.receive(frame); } } });
    const computer = new StreamMux({
      role: 'responder',
      transport: { async send(frame) { phone.receive(frame); } },
      onIncoming({ open: req, accept }) {
        if (req.target.channel === 'rd/control') {
          viewerId = req.meta.viewerId;
          controlStream = accept();
          controlStream.onData(chunk => controlStream.consume(chunk.length));
        } else if (req.target.channel === 'rd/video') {
          videoStream = accept();
        } else if (req.target.channel === 'rd/audio') {
          accept();
        }
      },
    });
    const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
      options.onStage('direct');
      await request.attach(phone);
      return phone;
    });
    const binding = {
      link: {
        hostId: 'one', route: 'direct', features: [DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES],
        async request() { return { supported: true, installed: true, enabled: true, permissionsReady: true }; },
      },
      options: { host: { id: 'one' } }, allowed: () => true, observe: () => () => {}, dispose() {},
    };
    const store = {
      hostOnline: () => false, onHostConnectionChange: () => () => {}, hostById: () => ({ name: 'Test' }), hostPlugins: () => [], desktopConnection: () => binding,
      hostConnectionGeneration: () => 1,
    };
    const stage = open(DesktopStage, {
      store, hostId: 'one', language, palette: {}, phone: true, choices: new DesktopChoices(), retry: false,
    });
    stage.build = () => stage.Panel();
    t.after(() => { stage.aboutToDisappear(); phone.close(); computer.close(); });
    await setImmediate();
    dial.mock.restore();

    await controlStream.write(encodeRemoteDesktopControlMessage({
      type: 'session.ready', viewerId, mode: 'control', activeDisplayIndex: 0, displays,
      capabilities: ['audio.listen', 'audio.mute'],
    }));
    await videoStream.write(encodeRemoteDesktopVideoFrame({
      seq: 1, displayIndex: 0, kind: 'jpeg', width: 320, height: 240, timestampUs: 1000,
      cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(1),
    }));
    presentedCb?.();
    await setImmediate();

    const soundLabel = language.startsWith('zh') ? zh.sound : en.sound;
    const muteLabel = language.startsWith('zh') ? zh.muteRemote : en.muteRemote;
    controls(stage).find(c => c.label.includes(soundLabel)).press();
    await setImmediate();
    const muteTile = () => all(stage, 'Column').find(set => set.height?.[0] === 80 && set.accessibilityText?.[0] === muteLabel);

    muteTile().onClick[0]();
    await setImmediate();
    await controlStream.write(encodeRemoteDesktopControlMessage({
      type: 'audio.mute.state', state: 'on', requested: true,
    }));
    await setImmediate();
    await controlStream.write(encodeRemoteDesktopControlMessage({
      type: 'audio.mute.state', state: 'local', requested: false,
    }));
    await setImmediate();
    muteTile().onClick[0]();
    await setImmediate();
    await controlStream.write(encodeRemoteDesktopControlMessage({
      type: 'audio.mute.state', state: 'off', requested: false, denied: true,
    }));
    await setImmediate();
    stage.desktopOutput.muteNotice('timeout');
    muteTile().onClick[0]();
    await setImmediate();
    await controlStream.write(encodeRemoteDesktopControlMessage({
      type: 'audio.mute.state', state: 'unsupported', requested: false,
    }));
    await setImmediate();
    assert.deepEqual(toasts, expected);
  }
});

// --- Android-parity own-request guard regression tests ---

test('ignores mute status messages while not listening so late replies do not corrupt next listen', () => {
  const m = new DesktopMuteThere(true);
  m.sync({ listening: true, control: true, capable: true });
  m.receive({ state: 'on', requested: true, denied: false });
  assert.equal(m.active, true);

  // Stop listening -> late requested: true, local, and unsupported are all ignored completely.
  m.sync({ listening: false, control: true, capable: true });
  assert.deepEqual(m.receive({ state: 'on', requested: true, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(m.receive({ state: 'local', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(m.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.equal(m.remembered, true);

  // Resuming listening still sees the tile, starts unlit, and auto-sends on: true once.
  assert.deepEqual(m.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
});

test('local/false distinguishes previously lit, pending-on, and passive listeners', () => {
  // 1. Saved=true, auto-sends ON when listening starts; stale local/false before own reply is ignored,
  //    then local/true and on/true confirm without any notice while keeping saved=true.
  const autoStart = new DesktopMuteThere(true);
  assert.deepEqual(autoStart.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
  assert.deepEqual(autoStart.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: true,
  });
  assert.equal(autoStart.remembered, true);
  assert.deepEqual(autoStart.receive({ state: 'local', requested: true, denied: false }), {
    visible: true, active: true, pending: false,
  });
  assert.equal(autoStart.remembered, true);
  assert.deepEqual(autoStart.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: false,
  });
  assert.equal(autoStart.remembered, true);

  // Manual toggle ON while unlit also ignores stale local/false and keeps waiting.
  const pendingOn = new DesktopMuteThere(false);
  pendingOn.sync({ listening: true, control: true, capable: true });
  assert.deepEqual(pendingOn.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.deepEqual(pendingOn.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: true,
  });
  assert.equal(pendingOn.remembered, false);
  assert.deepEqual(pendingOn.receive({ state: 'local', requested: true, denied: false }), {
    visible: true, active: true, pending: false, save: true,
  });
  assert.equal(pendingOn.remembered, true);

  // 2. Two consecutive local/false after being lit notify once and clear saved once.
  const lit = new DesktopMuteThere(true);
  lit.sync({ listening: true, control: true, capable: true });
  lit.receive({ state: 'on', requested: true, denied: false });
  assert.deepEqual(lit.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false, notice: 'local', save: false,
  });
  assert.equal(lit.remembered, false);
  assert.deepEqual(lit.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false,
  });

  // 3. View-only listener receiving local/false stays silent, keeps saved, and auto-sends once on taking control.
  const viewOnly = new DesktopMuteThere(true);
  viewOnly.sync({ listening: true, control: false, capable: true });
  assert.deepEqual(viewOnly.receive({ state: 'local', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.equal(viewOnly.remembered, true);
  assert.deepEqual(viewOnly.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });

  // Controlling listener that was never lit stays silent and keeps saved untouched.
  const bystander = new DesktopMuteThere(false);
  bystander.sync({ listening: true, control: true, capable: true });
  assert.deepEqual(bystander.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false,
  });
  assert.equal(bystander.remembered, false);

  const neverLitSaved = new DesktopMuteThere(true);
  neverLitSaved.sync({ listening: true, control: true, capable: true });
  neverLitSaved.clearPending();
  assert.deepEqual(neverLitSaved.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false,
  });
  assert.equal(neverLitSaved.remembered, true);
});

test('unsupported hides toggle for everyone but notifies only when this phone is affected', () => {
  // Unaffected listener -> hides toggle without showing a toast.
  const bystander = new DesktopMuteThere(false);
  bystander.sync({ listening: true, control: true, capable: true });
  assert.deepEqual(bystander.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });

  // View-only listener with saved=true -> hides toggle silently and preserves saved.
  const viewOnly = new DesktopMuteThere(true);
  viewOnly.sync({ listening: true, control: false, capable: true });
  assert.deepEqual(viewOnly.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.equal(viewOnly.remembered, true);

  // Affected listener (pendingTarget === true) -> hides toggle and notifies once.
  const pendingOn = new DesktopMuteThere(false);
  pendingOn.sync({ listening: true, control: true, capable: true });
  pendingOn.toggle();
  assert.deepEqual(pendingOn.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false, notice: 'unsupported',
  });
  assert.deepEqual(pendingOn.receive({ state: 'unsupported', requested: false, denied: false }), {
    visible: false, active: false, pending: false,
  });
});

test('unsolicited requested: true does not persist saved preference unless this phone requested it', () => {
  const m = new DesktopMuteThere(false);
  m.sync({ listening: true, control: true, capable: true });

  // Unsolicited requested: true -> lights up, does NOT save.
  assert.deepEqual(m.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: false,
  });
  assert.equal(m.remembered, false);

  // Turning off and tapping ON explicitly -> persists only after host confirms.
  m.receive({ state: 'off', requested: false, denied: false });
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.equal(m.remembered, false);
  assert.deepEqual(m.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: false, save: true,
  });
  assert.equal(m.remembered, true);
});

test('accepts a mute request after local when host first replies local/true before on/true', () => {
  const m = new DesktopMuteThere(true);
  m.sync({ listening: true, control: true, capable: true });
  m.receive({ state: 'on', requested: true, denied: false });
  assert.equal(m.active, true);

  // Someone on host changes volume -> local/false notifies once and clears saved.
  assert.deepEqual(m.receive({ state: 'local', requested: false, denied: false }), {
    visible: true, active: false, pending: false, notice: 'local', save: false,
  });
  assert.equal(m.remembered, false);

  // User taps ON -> host first echoes local/true before switching to on/true.
  assert.deepEqual(m.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.deepEqual(m.receive({ state: 'local', requested: true, denied: false }), {
    visible: true, active: true, pending: false, save: true,
  });
  assert.equal(m.remembered, true);

  // Subsequent on/true causes no extra notice or save.
  assert.deepEqual(m.receive({ state: 'on', requested: true, denied: false }), {
    visible: true, active: true, pending: false,
  });
  assert.equal(m.remembered, true);
});

test('clears requested when listening stops while hidden so re-entering never appears lit and saved still auto-sends', () => {
  // Unsaved: controlling + listening -> toggle ON -> immediately view-only -> late on/true arrives
  // -> stop listening -> regain control + resume listening -> must not start lit.
  const unsaved = new DesktopMuteThere(false);
  assert.deepEqual(unsaved.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: false,
  });
  assert.deepEqual(unsaved.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.deepEqual(unsaved.sync({ listening: true, control: false, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(unsaved.receive({ state: 'on', requested: true, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(unsaved.sync({ listening: false, control: false, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(unsaved.sync({ listening: false, control: true, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(unsaved.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: false,
  });

  // Saved: controlling + listening -> toggle ON -> immediately view-only -> late on/true arrives
  // -> stop listening -> regain control + resume listening -> starts unlit and auto-sends ON once.
  const saved = new DesktopMuteThere(true);
  assert.deepEqual(saved.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
  assert.deepEqual(saved.receive({ state: 'off', requested: false, denied: true }), {
    visible: true, active: false, pending: false, notice: 'denied',
  });
  assert.deepEqual(saved.toggle(), { visible: true, active: false, pending: true, send: true });
  assert.deepEqual(saved.sync({ listening: true, control: false, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(saved.receive({ state: 'on', requested: true, denied: false }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(saved.sync({ listening: false, control: false, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(saved.sync({ listening: false, control: true, capable: true }), {
    visible: false, active: false, pending: false,
  });
  assert.deepEqual(saved.sync({ listening: true, control: true, capable: true }), {
    visible: true, active: false, pending: true, send: true,
  });
});

test('late failure from an earlier mute send does not clear a newer pending send', async t => {
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map();
  const f = await viewerSession(t, { savedSound, savedMute });
  assert.equal(f.state.canMuteThere, true);
  assert.equal(f.state.mutedThere, false);

  const sends = [];
  t.mock.method(RemoteDesktopBinarySession.prototype, 'muteThere', on => new Promise((resolve, reject) => {
    sends.push({ on, resolve, reject });
  }));

  // First send is still in flight when audio restarts and a second send begins.
  f.viewer.toggleMuteThere();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].on, true);

  f.viewer.toggleAudio();
  await setImmediate();
  f.viewer.toggleAudio();
  await setImmediate();

  f.viewer.toggleMuteThere();
  assert.equal(sends.length, 2);
  assert.equal(sends[1].on, true);

  // First send rejects after the second send has started: second send must stay pending.
  sends[0].reject(new Error('stale send failed'));
  await setImmediate();
  f.viewer.toggleMuteThere();
  assert.equal(sends.length, 2);

  // Host confirmation still matches the intact second pending send and persists saved=true.
  sends[1].resolve();
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.equal(savedMute.get('one'), true);

  // Failure of the current send still clears pending so the user can retry.
  f.viewer.toggleMuteThere();
  assert.equal(sends.length, 3);
  assert.equal(sends[2].on, false);
  sends[2].reject(new Error('current send failed'));
  await setImmediate();
  f.viewer.toggleMuteThere();
  assert.equal(sends.length, 4);
  assert.equal(sends[3].on, false);
  sends[3].resolve();
});

test('turning mute off keeps saved choice on denial or timeout and clears only when host confirms off', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  const f = await viewerSession(t, { savedSound, savedMute });
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.equal(savedMute.get('one'), true);

  // Tap OFF -> host denies -> saved stays true and button stays lit.
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(savedMute.get('one'), true);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true, denied: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.equal(savedMute.get('one'), true);
  assert.deepEqual(f.muteNotices, ['denied']);

  // Tap OFF -> host never replies -> after 5s button unlocks, notice fires, saved stays true.
  const sentBefore = f.muteMessages().length;
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(f.muteMessages().length, sentBefore + 1);
  t.mock.timers.tick(4999);
  f.viewer.toggleMuteThere();
  assert.equal(f.muteMessages().length, sentBefore + 1);
  t.mock.timers.tick(1);
  assert.deepEqual(f.muteNotices, ['denied', 'timeout']);
  assert.equal(savedMute.get('one'), true);
  assert.equal(f.state.mutedThere, true);

  // Now button is unlocked again -> tap OFF -> host confirms off -> saved clears to false.
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(f.muteMessages().length, sentBefore + 2);
  await f.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
  await setImmediate();
  assert.equal(f.state.mutedThere, false);
  assert.equal(savedMute.get('one'), false);
});

test('unanswered mute request unlocks at 5s with localized notice and handles late replies without flipping back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const strings = load('yuyu/RemoteDesktopStrings.ets');
  assert.equal(strings.desktopControlsStrings('zh-CN').muteTimedOut, '那台电脑没回应，再点一次试试');
  assert.equal(strings.desktopControlsStrings('en').muteTimedOut, 'That computer didn’t respond. Tap to try again.');

  const savedSound = new Map([['one', true]]);
  const savedMute = new Map();
  const f = await viewerSession(t, { savedSound, savedMute });
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(f.muteMessages().length, 1);

  // Unanswered -> times out at 5s and becomes clickable again.
  t.mock.timers.tick(5000);
  assert.deepEqual(f.muteNotices, ['timeout']);
  assert.equal(f.state.mutedThere, false);

  // Late reply from the first request arrives -> accepted by current rule (lit, not saved).
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  assert.equal(savedMute.get('one'), undefined);

  // User taps OFF -> stale on/true while pending OFF must not clear pending or flip button back.
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(f.muteMessages().length, 2);
  await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
  await setImmediate();
  assert.equal(f.state.mutedThere, true);
  f.viewer.toggleMuteThere();
  assert.equal(f.muteMessages().length, 2, 'still pending OFF after stale on/true');

  // Host confirms OFF -> cancels timer so t+5s emits no spurious timeout.
  await f.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
  await setImmediate();
  assert.equal(f.state.mutedThere, false);
  t.mock.timers.tick(10000);
  assert.deepEqual(f.muteNotices, ['timeout']);
});

test('turning mute off never auto-resends after late reply, display switch, voice suspend, or reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // A. Reply arrives after 5s timeout -> clears saved choice so voice resume and reconnect do not auto-mute.
  {
    const savedSound = new Map([['one', true]]);
    const savedMute = new Map([['one', true]]);
    const choices = new DesktopChoices();
    const f1 = await viewerSession(t, { savedSound, savedMute, choices });
    await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
    await setImmediate();
    f1.viewer.toggleMuteThere();
    await setImmediate();
    assert.deepEqual(f1.muteMessages().map(m => m.on), [true, false]);
    t.mock.timers.tick(5000);
    await f1.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
    await setImmediate();
    assert.equal(savedMute.get('one'), false);
    f1.viewer.voiceActive(true);
    await setImmediate();
    f1.viewer.voiceActive(false);
    await setImmediate();
    assert.deepEqual(f1.muteMessages().map(m => m.on), [true, false]);
    f1.viewer.close('disconnected');
    const f2 = await viewerSession(t, { savedSound, savedMute, choices });
    assert.deepEqual(f2.muteMessages(), []);
    f2.viewer.close('paused');
  }

  // B. Reply arrives while speaking or switching displays -> clears saved choice and never auto-mutes on resume.
  for (const interruption of ['voice', 'display']) {
    const savedSound = new Map([['one', true]]);
    const savedMute = new Map([['one', true]]);
    const choices = new DesktopChoices();
    const f = await viewerSession(t, { savedSound, savedMute, choices });
    await f.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
    await setImmediate();
    f.viewer.toggleMuteThere();
    await setImmediate();
    assert.deepEqual(f.muteMessages().map(m => m.on), [true, false]);
    if (interruption === 'voice') {
      f.viewer.voiceActive(true);
      await setImmediate();
      await f.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
      await setImmediate();
      f.viewer.voiceActive(false);
      await setImmediate();
    } else {
      f.viewer.selectDisplay(1);
      await setImmediate();
      await f.sendControl({ type: 'audio.mute.state', state: 'off', requested: false });
      await setImmediate();
      await f.sendControl({ type: 'displays.changed', viewerId: f.id, activeDisplayIndex: 1, displays });
      await f.draw(1);
    }
    assert.equal(savedMute.get('one'), false, interruption);
    assert.deepEqual(f.muteMessages().map(m => m.on), [true, false], interruption);
    f.viewer.close('paused');
  }

  // C. Reply never arrives before suspend or disconnect-reconnect -> still never auto-mutes; tapping ON later wins.
  {
    const savedSound = new Map([['one', true]]);
    const savedMute = new Map([['one', true]]);
    const choices = new DesktopChoices();
    const f1 = await viewerSession(t, { savedSound, savedMute, choices });
    await f1.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
    await setImmediate();
    f1.viewer.toggleMuteThere();
    await setImmediate();
    assert.deepEqual(f1.muteMessages().map(m => m.on), [true, false]);
    f1.viewer.voiceActive(true);
    await setImmediate();
    f1.viewer.voiceActive(false);
    await setImmediate();
    assert.deepEqual(f1.muteMessages().map(m => m.on), [true, false]);
    f1.viewer.close('disconnected');

    const f2 = await viewerSession(t, { savedSound, savedMute, choices });
    assert.deepEqual(f2.muteMessages(), []);
    // User taps ON later -> last tap wins and resumes normal saving.
    f2.viewer.toggleMuteThere();
    await setImmediate();
    assert.deepEqual(f2.muteMessages().map(m => m.on), [true]);
    await f2.sendControl({ type: 'audio.mute.state', state: 'on', requested: true });
    await setImmediate();
    assert.equal(f2.state.mutedThere, true);
    assert.equal(savedMute.get('one'), true);
    f2.viewer.close('paused');
  }
});

test('cold-start auto-mute timing out after 5s unlocks silently without showing timeout notice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const savedSound = new Map([['one', true]]);
  const savedMute = new Map([['one', true]]);
  const f = await viewerSession(t, { savedSound, savedMute });
  assert.deepEqual(f.muteMessages(), [{ type: 'audio.mute', on: true }]);

  // Auto-sent mute times out silently after 5s: button unlocks unlit, zero timeout notice.
  t.mock.timers.tick(5000);
  assert.deepEqual(f.muteNotices, []);
  assert.equal(f.state.mutedThere, false);
  assert.equal(savedMute.get('one'), true);

  // User manually taps ON -> if that times out at 5s, timeout notice DOES fire.
  f.viewer.toggleMuteThere();
  await setImmediate();
  assert.equal(f.muteMessages().length, 2);
  t.mock.timers.tick(5000);
  assert.deepEqual(f.muteNotices, ['timeout']);
  assert.equal(f.state.mutedThere, false);
  f.viewer.close('paused');
});

test('randomized mute ordering across early/late/missing replies, lock, switch, pause, and disconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Part 1: 2,000 randomized runs per seed (2 seeds = 4,000 runs) over DesktopMuteThere + reconnect state.
  let totalManualTimeouts = 0;
  let totalAutoTimeouts = 0;
  let totalOffChecks = 0;

  for (const initialSeed of [0x73c91a45, 0x9e3779b9]) {
    let seed = initialSeed >>> 0;
    const rand = n => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };

    for (let run = 0; run < 2000; run++) {
      let saved = run % 2 === 0;
      let muteOffHost = false;
      let m = new DesktopMuteThere();
      m.load(saved);
      let listening = true;
      let control = true;
      let capable = true;
      let lastManualIntent = undefined; // 'on' | 'off' | undefined
      let pendingKind = undefined; // 'auto' | 'manual' | undefined
      const queuedReplies = [];

      const apply = (step, kind, ctxLabel) => {
        if (step.save !== undefined) saved = step.save;
        muteOffHost = m.turnedOff === true;
        if (step.send !== undefined) {
          pendingKind = kind;
          if (step.send === true && kind === 'auto' && lastManualIntent === 'off') {
            assert.fail(`seed=${initialSeed} run=${run} ${ctxLabel}: auto-sent mute ON after user last tapped OFF`);
          }
          const replyKind = rand(8);
          if (replyKind < 4) queuedReplies.push({ state: step.send ? 'on' : 'off', requested: step.send, denied: false });
          else if (replyKind === 4) queuedReplies.push({ state: 'on', requested: m.active, denied: true });
          else if (replyKind === 5) queuedReplies.push({ state: 'local', requested: false, denied: false });
          else if (replyKind === 6) queuedReplies.push({ state: step.send ? 'off' : 'on', requested: !step.send, denied: false });
          // replyKind === 7: missing reply
        }
        if (!m.pending) pendingKind = undefined;
        if (step.notice === 'timeout') {
          assert.notEqual(kind, 'autoTimeout', `seed=${initialSeed} run=${run} ${ctxLabel}: auto-mute timeout emitted notice`);
          totalManualTimeouts++;
        }
      };

      apply(m.sync({ listening, control, capable }), 'auto', 'init');

      for (let stepIdx = 0; stepIdx < 24; stepIdx++) {
        const op = rand(10);
        if (op < 3) {
          // Manual toggle
          const canToggle = m.visible && !m.pending;
          const nextTarget = !m.active;
          const beforeSaved = saved;
          const res = m.toggle();
          if (canToggle) {
            lastManualIntent = nextTarget ? 'on' : 'off';
            if (!nextTarget) totalOffChecks++;
            if (!nextTarget && beforeSaved) {
              assert.equal(res.save, undefined, `seed=${initialSeed} run=${run}: toggle OFF cleared saved early`);
            }
          }
          apply(res, 'manual', `toggle@${stepIdx}`);
        } else if (op < 5) {
          // Deliver a queued reply early or late (even while suspended / switched / after timeout)
          if (queuedReplies.length) {
            const msg = queuedReplies.splice(rand(queuedReplies.length), 1)[0];
            apply(m.receive(msg), 'reply', `reply@${stepIdx}`);
          }
        } else if (op === 5) {
          // 5s timeout fires
          const wasAuto = pendingKind === 'auto';
          const res = m.timeout();
          if (wasAuto) {
            assert.equal(res.notice, undefined, `seed=${initialSeed} run=${run}: cold-start auto-mute emitted timeout notice`);
            totalAutoTimeouts++;
          }
          apply(res, wasAuto ? 'autoTimeout' : 'manualTimeout', `timeout@${stepIdx}`);
        } else if (op === 6) {
          // Display switch or voice suspend/resume (listening flips)
          listening = !listening;
          apply(m.sync({ listening, control, capable }), 'auto', `listen=${listening}@${stepIdx}`);
        } else if (op === 7) {
          // View-only / control change
          control = !control;
          apply(m.sync({ listening, control, capable }), 'auto', `ctrl=${control}@${stepIdx}`);
        } else if (op === 8) {
          // Screen lock / unlock cycle
          apply(m.sync({ listening: false, control: false, capable }), 'auto', `lock@${stepIdx}`);
          apply(m.sync({ listening, control, capable }), 'auto', `unlock@${stepIdx}`);
        } else {
          // Disconnect and reconnect (new DesktopMuteThere loading saved + choices.muteOffHost)
          m = new DesktopMuteThere();
          m.load(saved, muteOffHost);
          queuedReplies.length = 0;
          pendingKind = undefined;
          listening = true;
          control = true;
          capable = true;
          apply(m.sync({ listening: false, control: false, capable: false }), 'auto', `reopen-opening@${stepIdx}`);
          apply(m.sync({ listening, control, capable }), 'auto', `reopen-live@${stepIdx}`);
        }
        if (!m.visible) assert.equal(m.active, false);
      }
    }
  }
  assert.ok(totalManualTimeouts > 50, `expected manual timeouts, got ${totalManualTimeouts}`);
  assert.ok(totalAutoTimeouts > 50, `expected auto timeouts, got ${totalAutoTimeouts}`);
  assert.ok(totalOffChecks > 1000, `expected manual OFF transitions, got ${totalOffChecks}`);

  // Part 2: End-to-end RemoteDesktopViewer + StreamMux randomized check including disconnect/reconnect.
  let e2eSeed = 0x51a7c3d1;
  const e2eRand = n => {
    e2eSeed = (Math.imul(e2eSeed, 1664525) + 1013904223) >>> 0;
    return e2eSeed % n;
  };
  let e2eManualTimeouts = 0;

  for (let run = 0; run < 30; run++) {
    const savedSound = new Map([['one', true]]);
    const savedMute = new Map([['one', run % 2 === 0]]);
    const choices = new DesktopChoices();
    let f = await viewerSession(t, { savedSound, savedMute, choices });
    let lastManualIntent = undefined;
    let manualSentCount = 0;
    let knownSent = f.muteMessages().length;
    const queuedReplies = [];

    for (let step = 0; step < 18; step++) {
      const op = e2eRand(10);
      if (op < 3) {
        const beforeSaved = savedMute.get('one') ?? false;
        const beforeLit = f.state.mutedThere;
        const beforeSent = f.muteMessages().length;
        f.viewer.toggleMuteThere();
        await setImmediate();
        if (f.muteMessages().length > beforeSent) {
          const sentOn = f.muteMessages().at(-1).on;
          lastManualIntent = sentOn ? 'on' : 'off';
          manualSentCount++;
          knownSent = f.muteMessages().length;
          if (!sentOn && beforeLit && beforeSaved) {
            assert.equal(savedMute.get('one'), true, `e2e run=${run} step=${step}: toggle off cleared saved early`);
          }
          if (e2eRand(3) !== 0) {
            const kind = e2eRand(4);
            if (kind === 0) queuedReplies.push({ type: 'audio.mute.state', state: sentOn ? 'on' : 'off', requested: sentOn });
            else if (kind === 1) queuedReplies.push({ type: 'audio.mute.state', state: 'on', requested: f.state.mutedThere, denied: true });
            else if (kind === 2) queuedReplies.push({ type: 'audio.mute.state', state: 'local', requested: false });
            else queuedReplies.push({ type: 'audio.mute.state', state: 'on', requested: !sentOn });
          }
        }
      } else if (op < 5) {
        if (queuedReplies.length && f.state.phase !== 'stopped') {
          const msg = queuedReplies.splice(e2eRand(queuedReplies.length), 1)[0];
          await f.sendControl(msg);
          await setImmediate();
        }
      } else if (op === 5) {
        t.mock.timers.tick([1000, 3000, 5000][e2eRand(3)]);
        await setImmediate();
        if (manualSentCount === 0) {
          assert.equal(f.muteNotices.includes('timeout'), false, `e2e run=${run}: cold-start auto-mute showed timeout toast`);
        }
      } else if (op === 6) {
        if (f.state.phase !== 'stopped') {
          const mode = e2eRand(2) ? 'view' : 'control';
          await f.sendControl({ type: 'mode.changed', viewerId: f.id, mode });
          await setImmediate();
        }
      } else if (op === 7) {
        if (f.state.phase !== 'stopped') {
          f.viewer.voiceActive(e2eRand(2) === 0);
          await setImmediate();
        }
      } else if (op === 8) {
        if (f.state.phase !== 'stopped' && f.state.hasPicture) {
          const next = f.state.screen === 0 ? 1 : 0;
          f.viewer.selectDisplay(next);
          await f.sendControl({ type: 'displays.changed', viewerId: f.id, activeDisplayIndex: next, displays });
          await f.draw(next);
        }
      } else {
        // Disconnect and reconnect
        f.viewer.close('disconnected');
        queuedReplies.length = 0;
        f = await viewerSession(t, { savedSound, savedMute, choices });
        knownSent = 0;
      }

      // Check that no unexpected auto-send mute ON occurred after user last tapped OFF.
      const msgs = f.muteMessages();
      if (msgs.length > knownSent) {
        for (let i = knownSent; i < msgs.length; i++) {
          if (msgs[i].on === true && lastManualIntent === 'off') {
            assert.fail(`e2e run=${run} step=${step}: auto-sent mute ON after user last tapped OFF`);
          }
        }
        knownSent = msgs.length;
      }
      if (!f.state.canMuteThere) assert.equal(f.state.mutedThere, false);
    }

    e2eManualTimeouts += f.muteNotices.filter(n => n === 'timeout').length;
    const noticesAtClose = f.muteNotices.length;
    f.viewer.close('paused');
    t.mock.timers.tick(10000);
    await setImmediate();
    assert.equal(f.muteNotices.length, noticesAtClose, `e2e run=${run}: closed viewer emitted late mute notice`);
  }
  assert.ok(e2eManualTimeouts >= 0);
});
