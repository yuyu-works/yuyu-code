import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import {
  ClientDataLane, DATA_LANE_FEATURE, LANE_CREDIT_THRESHOLD, REMOTE_DESKTOP_REPLACES, RemoteDesktopControlDecoder,
  StreamMux, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import * as kit from '@yuyu/kit';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { toolbarIsMac } from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import { DesktopChoices, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';
import { VoiceInputController } from '../main/ets/state/VoiceInputController.ts';
import { voiceFailure, voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import { soundSystem } from './rd-audio-system.mjs';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-audio-vectors.json', import.meta.url), 'utf8'));
const displays = [{ index: 0 }, { index: 1 }];
const pair = ['rd/control', 'rd/video'];
const move = { kind: 'mouseMove', x: 0.3, y: 0.5 };
const reason = code => ({ code, message: 'Remote audio error' });

// The in-memory phone can return its cancellation before the host write resolves.
async function untilCancelled(write) {
  await write.catch(error => assert.match(error.message, /Peer cancelled stream/));
}

// Supply an in-memory connection at dial time. Both sides run StreamMux, including
// early data, credit, refusals, cancellation and the interval before an ack arrives.
async function desktop(t, {
  hostId = 'one', saved = new Map(), choices = new DesktopChoices(), retry = false,
  capabilities = ['audio.listen'], supported = () => true, mode = 'control',
  node, route = node ? 'rdRelay' : 'direct', early = false, asleep = false, output = true, system, voice,
} = {}) {
  const f = { opens: [], controls: [], frames: [], players: [], notices: [], upstream: [], held: [], peak: 0 };
  const decoder = new RemoteDesktopControlDecoder();
  const phone = new StreamMux({
    role: 'initiator',
    transport: { async send(frame) { computer.receive(frame); } },
  });
  const computer = new StreamMux({
    role: 'responder',
    transport: {
      async send(frame) {
        if (f.hold && frame.value?.type === 'lane.ack') f.held.push(frame);
        else phone.receive(frame);
      },
    },
    onIncoming({ open, accept, reject }) {
      f.opens.push(open);
      if (open.target.channel === 'rd/control') {
        f.id = open.meta.viewerId;
        f.control = accept();
        f.control.onData(chunk => {
          f.controls.push(...decoder.push(chunk).messages);
          f.control.consume(chunk.length);
        });
        if (early) void f.ready(capabilities);
      } else if (open.target.channel === 'rd/video') f.video = accept();
      else if (f.refuse) reject(reason(f.refuse));
      else {
        f.sound = accept();
        f.sound.onData(bytes => f.upstream.push(bytes));
        f.peak = Math.max(f.peak, computer.activeCount);
      }
    },
  });
  const audio = {
    supported,
    load: id => saved.get(id) ?? false,
    save(id, on) { saved.set(id, on); },
    notice(code) { f.notices.push(code); },
    create(events) {
      const player = {
        events, packets: [], active: false, closed: false,
        start() { this.active = true; },
        pause() { this.active = false; },
        close() { this.active = false; this.closed = true; },
        packet(packet, time, done) { this.packets.push({ packet, time }); done(); },
      };
      f.players.push(player);
      return player;
    },
  };
  const view = {
    audio: output ? audio : undefined,
    update(state) { f.state = state; },
    video(frame) { f.frames.push(frame.seq); },
    resetDisplay(presented) { f.presented = presented; },
    nowMs: () => 3456, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  };
  t.after(() => { f.viewer?.close('paused'); phone.close(); computer.close(); });
  f.channels = () => f.opens.map(open => open.target.channel);
  f.playing = () => f.players.filter(player => player.active && !player.closed);
  f.controlMessage = message => f.control.write(encodeRemoteDesktopControlMessage(message));
  f.ready = caps => {
    const ready = {
      type: 'session.ready', viewerId: f.id, mode, activeDisplayIndex: 0, displays, capabilities: caps ?? undefined,
    };
    if (!asleep) return f.controlMessage(ready);
    // Keep the notice with ready so both can arrive before open() returns.
    return f.control.write(Buffer.concat([
      encodeRemoteDesktopControlMessage(ready),
      encodeRemoteDesktopControlMessage({ type: 'notice', viewerId: f.id, code: 'display_asleep' }),
    ]));
  };
  f.draw = async (displayIndex = 0) => {
    const seq = f.frames.length + 1;
    await f.video.write(encodeRemoteDesktopVideoFrame({
      seq, displayIndex, kind: 'jpeg', width: 320, height: 240, timestampUs: seq * 1000,
      cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(seq),
    }));
    assert.equal(f.frames.at(-1), seq);
    f.presented?.();
    f.presented = undefined;
    await setImmediate();
    assert.equal(f.state.phase, 'live');
  };
  f.checkInput = async () => {
    const before = f.controls.filter(m => m.type === 'input').length;
    f.viewer.input(move);
    await setImmediate();
    const inputs = f.controls.filter(m => m.type === 'input');
    assert.equal(inputs.length, before + 1);
    assert.deepEqual(inputs.at(-1).event, move);
  };
  f.tap = async () => { f.viewer.toggleAudio(); await setImmediate(); };
  f.releaseAcks = async () => {
    f.hold = false;
    for (const frame of f.held.splice(0)) phone.receive(frame);
    await setImmediate();
  };
  f.check = listening => {
    assert.equal(f.state.listening, listening);
    assert.equal(f.playing().length, Number(listening));
    assert.equal(phone.activeCount, listening ? 3 : 2);
    assert.equal(computer.activeCount, phone.activeCount);
    assert.ok(f.peak <= 3);
    assert.deepEqual(f.upstream, []);
    for (const open of f.opens.slice(2)) {
      assert.deepEqual(open.target, { ...f.opens[0].target, channel: vectors.channel });
      assert.deepEqual(open.meta, { ...vectors.meta, viewerId: f.id });
    }
  };
  f.sendVector = async name => {
    const vector = vectors.cases.find(c => c.name === name);
    for (const chunk of vector.chunks) {
      const write = f.sound.write(Buffer.from(chunk, 'hex'));
      if (vector.error) await untilCancelled(write);
      else await write;
    }
    await setImmediate();
  };
  const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage(route);
    phone.node = node;
    // A retry on the same node can replace the ID proposed by the initial dial.
    phone.nodeViewerId = node ? request.freshId() : undefined;
    await request.attach(phone);
    return phone;
  });
  const binding = {
    link: {
      hostId, route: 'direct', features: [DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES],
      async request(method) {
        assert.equal(method, 'remoteDesktop.status');
        return { supported: true, installed: true, enabled: true, permissionsReady: true };
      },
    },
    options: { host: { id: hostId } }, allowed: () => true, observe: () => () => {}, dispose() {},
  };
  if (system) {
    const parts = { ...kit, ...layout, ...system.prefs, ...load('yuyu/RemoteDesktopStrings.ets'), $r: name => name };
    const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
      ...parts, ...load('components/RemoteDesktopPanel.ets', parts),
      AppStorage: { get: key => ({ foreground: true, inactive: false, security: { locked: false } })[key] },
      HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
      DesktopChoices, DesktopViewState, RemoteDesktopViewer, DesktopSound: system.DesktopSound,
      RemoteDesktopVideoController: class {
        submit(packet) { view.video(packet); }
        resetDisplay(presented) { view.resetDisplay(presented); }
        decoderQueueDepth() { return 0; }
        close() {}
      },
      emptyRelaySnapshot: () => ({ relayOn: false }), emptySecuritySnapshot: () => ({ locked: false }),
      resolveProtectedPalette: () => ({}), supportsVoiceInput: () => true, hilog: { info() {} },
      systemDateTime: { getUptime: view.nowMs, TimeType: {} }, showAppToast: text => f.notices.push(text),
      ...voice?.parts,
    });
    const store = {
      hostById: () => ({ name: 'Test' }), hostPlugins: () => [], desktopConnection: () => binding,
      hostConnectionGeneration: () => 1,
    };
    f.stage = open(DesktopStage, { store, hostId, language: 'en', palette: {}, phone: true, choices, retry });
    if (voice) {
      f.stage.getUIContext = voice.getUIContext;
      f.stage.cloudVoice = voice.storage.cloud;
    } else f.stage.build = () => f.stage.Panel();
    f.viewer = f.stage.viewer;
    Object.defineProperty(f, 'state', { get: () => f.stage.info });
    await setImmediate();
    t.after(() => f.stage.aboutToDisappear());
  } else {
    f.viewer = new RemoteDesktopViewer(view);
    await f.viewer.start(binding, choices, retry);
  }
  dial.mock.restore();
  if (!early) await f.ready(capabilities);
  if (asleep) await setImmediate();
  else await f.draw();
  assert.equal(f.state.route, route);
  assert.equal(f.opens[1].meta.viewerId, f.id);
  if (node) assert.equal(f.id, phone.nodeViewerId);
  return f;
}

for (const pause of ['worker', 'callback', 'renderer']) {
  for (const pattern of ['middle', 'loss', 'tail', 'loud']) {
    test(`a stalled ${pause} leaves PCM to select ten frames from a ${pattern} burst`, async t => {
      const system = soundSystem();
      const f = await desktop(t, { system });
      await f.tap();
      const decoder = system.decoders[0];
      const pending = [];
      const submitted = [];
      decoder.submit = (seq, flags, ms, data) => {
        assert.equal(pending.length, 0);
        submitted.push(seq);
        const decode = () => {
          const pcm = new Int16Array(1920).fill(data[0] * 100);
          const dispatch = () => decoder.output(seq, flags, ms, pcm);
          if (pause === 'callback') pending.push(dispatch);
          else dispatch();
        };
        if (pause === 'worker') pending.push(decode);
        else decode();
        return true;
      };
      const packets = [];
      const expected = [];
      for (let seq = 0; seq < 11; seq++) {
        if (seq === 1 && pattern === 'loss') continue;
        const quiet = (seq === 1 && pattern === 'middle') || (seq === 10 && pattern === 'tail');
        const packet = Buffer.alloc(1024);
        packet[0] = 1;
        packet.writeUInt16BE(1008, 2);
        packet.writeUInt32BE(seq, 4);
        packet[16] = quiet ? 0 : 10 + seq;
        if (!quiet) expected.push(packet[16] * 100);
        packets.push(packet);
      }
      const burst = Buffer.concat(packets);
      const credit = f.sound.sendCredit;
      await f.sound.write(burst);
      if (pause !== 'renderer') {
        assert.deepEqual(submitted, [0]);
        assert.equal(f.sound.sendCredit, credit - burst.length);
        await f.draw();
        await f.checkInput();
        for (let i = 0; i < 4; i++) pending.shift()();
        assert.equal(f.sound.sendCredit, credit - burst.length + 4096);
        while (pending.length) pending.shift()();
      }
      assert.deepEqual(submitted, packets.map(packet => packet.readUInt32BE(4)));
      assert.deepEqual(Array.from({ length: 10 }, () => system.renderers[0].pull()[960]), expected.slice(-10));
      assert.deepEqual(f.notices, []);
    });
  }
}

for (const late of ['PCM', 'failure']) {
  test(`a discontinuity retires queued audio and a late ${late} only returns its own credit`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const system = soundSystem();
    const f = await desktop(t, { system });
    await f.tap();
    const stream = f.sound;
    const credit = stream.sendCredit;
    const renderer = system.renderers[0];
    const send = (...numbers) => stream.write(Buffer.concat(numbers.map(seq => {
      const packet = Buffer.alloc(1024);
      packet[0] = 1;
      packet[1] = seq === 3 ? 1 : 0;
      packet.writeUInt16BE(1008, 2);
      packet.writeUInt32BE(seq >>> 0, 4);
      packet[16] = 10 + seq;
      return packet;
    })));
    // Leave playable PCM in the renderer in addition to the undecoded burst.
    await send(-4, -3, -2, -1);
    assert.equal(stream.sendCredit, credit);
    const pending = new Map();
    system.submit = (decoder, seq, flags, ms) => {
      pending.set(seq, () => decoder.output(seq, flags, ms,
        seq === 0 && late === 'failure' ? new Int16Array() : new Int16Array(1920).fill(1000 + seq)));
      return true;
    };
    await send(0, 1, 2);
    await send(3, 4);
    assert.ok(renderer.pull().every(sample => sample === 0));
    assert.deepEqual([...pending.keys()], [0, 3]);
    pending.get(0)();
    pending.get(0)();
    assert.deepEqual([...pending.keys()], [0, 3]);
    assert.equal(stream.sendCredit, credit - 5 * 1024);
    assert.ok(renderer.pull().every(sample => sample === 0));
    pending.get(3)();
    assert.equal(stream.sendCredit, credit - 1024);
    pending.get(4)();
    assert.ok(renderer.pull().every(sample => sample === 0));
    await send(5, 6, 7);
    pending.get(5)();
    assert.equal(renderer.pull()[960], 1003);
    pending.get(6)();
    pending.get(7)();
    assert.equal(stream.sendCredit, credit);
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(stream.closed, false);
    assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
    assert.deepEqual(f.notices, []);
    await f.draw();
    await f.checkInput();
  });
}

test('only a full viewer with both audio capabilities can listen', async t => {
  const saved = new Map([['one', true]]);
  for (const options of [{ capabilities: null }, { capabilities: [] }, { capabilities: ['audio.capture'] },
    { supported: () => false }, { supported: () => { throw new Error('No codec service'); } },
    { output: false }]) {
    const f = await desktop(t, { ...options, saved });
    assert.equal(f.state.canListen, false);
    await f.tap();
    f.check(false);
    assert.deepEqual(f.channels(), pair);
    assert.deepEqual(f.players, []);
    assert.deepEqual(f.notices, []);
    await f.checkInput();
    f.viewer.close('paused');
  }
  assert.equal(saved.get('one'), true);
});

test('view-only taps add and cancel a receive-only stream even after an early ready', async t => {
  const f = await desktop(t, { mode: 'view', early: true });
  assert.equal(f.state.canListen, true);
  assert.equal(f.state.control, false);
  assert.deepEqual(f.channels(), pair);
  f.check(false);
  await f.tap();
  f.check(true);
  assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
  await f.sendVector('split');
  const [player] = f.players;
  assert.deepEqual(player.packets.map(({ packet, time }) => [packet.seq, time]), [[1, 3456]]);
  await f.tap();
  f.check(false);
  assert.ok(player.closed && f.sound.closed);
  await f.tap();
  await f.ready([]);
  await setImmediate();
  f.check(false);
  assert.equal(f.state.canListen, false);
  assert.deepEqual(f.notices, []);
});

test('rapid taps during and just after an ack never leave two audio readers', async t => {
  const f = await desktop(t);
  for (const hold of [true, false]) {
    f.hold = hold;
    for (let n = 0; n < 5; n++) f.viewer.toggleAudio();
    await setImmediate();
    if (hold) assert.ok(f.held.length);
    await f.releaseAcks();
    f.check(true);
    for (let n = 0; n < 3; n++) f.viewer.toggleAudio();
    await setImmediate();
    f.check(false);
    assert.deepEqual(f.notices, []);
  }
});

test('leaving before the audio ack cancels even a late success', async t => {
  const f = await desktop(t);
  f.hold = true;
  await f.tap();
  assert.equal(f.held.length, 1);
  f.viewer.disconnected('background');
  assert.equal(f.sound.closed, true);
  await f.releaseAcks();
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.playing().length, 0);
  assert.deepEqual(f.notices, []);
});

test('audio returns receive credit and stale player failures cannot stop a replacement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await desktop(t);
  await f.tap();
  const [first] = f.playing();
  const credit = f.sound.sendCredit;
  const packet = Buffer.from(vectors.cases.find(c => c.name === 'single').chunks[0], 'hex');
  const count = Math.ceil(credit * LANE_CREDIT_THRESHOLD / packet.length);
  await f.sound.write(Buffer.alloc(count * packet.length, packet));
  assert.equal(first.packets.length, count);
  assert.equal(f.sound.sendCredit, credit);
  await f.sound.cancel(reason('audio_failed'));
  assert.equal(f.sound.closed, true);
  await f.draw();
  await f.checkInput();
  t.mock.timers.tick(1000);
  await setImmediate();
  f.check(true);
  first.events.failed();
  await setImmediate();
  f.check(true);
  assert.deepEqual(f.notices, []);
  f.playing()[0].events.failed();
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.deepEqual(f.notices, ['audio_failed']);
  assert.equal(f.opens.length, 4);
  f.check(false);
});

for (const second of ['local', 'remote']) {
  test(`empty PCM retries after one second and a second ${second} failure exhausts that retry`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const system = soundSystem();
    const f = await desktop(t, { system });
    soundTile(f.stage).onClick[0]();
    await setImmediate();
    const first = system.decoders[0];
    // Hold the real packet's completion until after the mux has acknowledged the write.
    let submitted;
    first.submit = (seq, flags, arrival) => { submitted = [seq, flags, arrival]; return true; };
    await f.sendVector('single');
    assert.deepEqual(submitted, [0, 0, 3456]);
    const fail = () => first.output(...submitted, new Int16Array());
    fail();
    await setImmediate();
    assert.ok(first.closed && f.sound.closed);
    assert.equal(system.renderers[0].state, 5);
    const selected = on => {
      assert.equal(soundTile(f.stage).accessibilitySelected[0], on);
      assert.equal(system.output().load('one'), on);
    };
    selected(true);
    assert.deepEqual(f.notices, []);
    await f.draw();
    await f.checkInput();
    t.mock.timers.tick(999);
    await setImmediate();
    assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
    selected(true);
    assert.deepEqual(f.notices, []);
    t.mock.timers.tick(1);
    await setImmediate();
    const retried = [...pair, 'rd/audio', 'rd/audio'];
    assert.deepEqual(f.channels(), retried);
    assert.equal(system.renderers[1].state, 2);
    fail(); // A late completion from the closed decoder must not consume the new stream.
    await setImmediate();
    assert.equal(f.sound.closed, false);
    selected(true);
    assert.deepEqual(f.notices, []);
    if (second === 'local') {
      system.decoders[1].submit = () => false;
      const packet = vectors.cases.find(c => c.name === 'single').chunks[0];
      await untilCancelled(f.sound.write(Buffer.from(packet, 'hex')));
    } else await f.sound.cancel(reason('audio_failed'));
    await setImmediate();
    assert.ok(system.decoders[1].closed && f.sound.closed);
    assert.equal(system.renderers[1].state, 5);
    selected(false);
    t.mock.timers.tick(10000);
    await setImmediate();
    assert.deepEqual(f.channels(), retried);
    assert.deepEqual(f.notices, ['The sound stopped. Tap to try again']);
    await f.draw();
    await f.checkInput();
  });
}

for (const failure of ['routeFailed', 'startFailed', 'startCode']) {
  test('local ' + failure + ' during startup shares the one retry with the remote stream', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const system = soundSystem();
    const f = await desktop(t, { system });
    if (failure !== 'startCode') system[failure] = true;
    await f.tap();
    if (failure === 'startCode') {
      system.renderers[0].audioInterrupt({ hintType: 3 });
      await setImmediate();
      system.startCode = 6800101;
      system.focus();
      await setImmediate();
    }
    system[failure] = false;
    const initial = failure === 'routeFailed' ? 2 : failure === 'startCode' ? 4 : 3;
    t.mock.timers.tick(999);
    await setImmediate();
    assert.equal(f.opens.length, initial);
    assert.equal(f.state.listening, true);
    assert.equal(system.output().load('one'), true);
    assert.deepEqual(f.notices, []);
    await f.draw();
    await f.checkInput();
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(f.opens.length, initial + 1);
    assert.equal(system.renderers.at(-1).state, 2);
    await f.sound.cancel(reason('audio_failed'));
    t.mock.timers.tick(3000);
    await setImmediate();
    assert.equal(f.opens.length, initial + 1);
    assert.equal(f.state.listening, false);
    assert.equal(system.output().load('one'), false);
    assert.deepEqual(f.notices, ['The sound stopped. Tap to try again']);
    await f.draw();
    await f.checkInput();
  });
}

for (const code of ['audio_denied', 'audio_unsupported', 'audio_failed']) {
  for (const when of ['refused', 'cancelled']) {
    test(`audio ${when} with ${code} keeps pictures and input working`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      const saved = new Map();
      const f = await desktop(t, { saved });
      if (when === 'refused') f.refuse = code;
      const fail = async () => {
        if (when === 'cancelled') await f.sound.cancel(reason(code));
        await f.draw();
        await f.checkInput();
      };
      await f.tap();
      await fail();
      if (code === 'audio_failed') {
        assert.deepEqual(f.notices, []);
        t.mock.timers.tick(999);
        await setImmediate();
        assert.equal(f.opens.length, 3);
        t.mock.timers.tick(1);
        await setImmediate();
        assert.equal(f.opens.length, 4);
        await fail();
      }
      t.mock.timers.tick(5000);
      await setImmediate();
      assert.equal(f.opens.length, code === 'audio_failed' ? 4 : 3);
      assert.deepEqual(f.notices, [code]);
      assert.equal(saved.get('one'), false);
      f.check(false);
      await f.draw();
      await f.checkInput();
    });
  }
}

test('bad framing ends only audio and a second bad header exhausts the retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await desktop(t);
  await f.tap();
  await f.sendVector('oversize');
  assert.equal(f.sound.closed, true);
  assert.deepEqual(f.notices, []);
  await f.draw();
  await f.checkInput();
  t.mock.timers.tick(1000);
  await setImmediate();
  f.check(true);
  await f.sendVector('joined');
  assert.deepEqual(f.playing()[0].packets.map(row => row.packet.seq), [0, 1]);
  await f.sendVector('oversize');
  await setImmediate();
  t.mock.timers.tick(10000);
  await setImmediate();
  f.check(false);
  assert.deepEqual(f.notices, ['audio_failed']);
  assert.equal(f.opens.length, 4);
  await f.draw();
  await f.checkInput();
});

for (const ending of ['end', 'cancel', 'other code']) {
  test(`audio ${ending} clears the selection without retrying or changing the saved choice`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const system = soundSystem();
    const f = await desktop(t, { system });
    soundTile(f.stage).onClick[0]();
    await setImmediate();
    assert.equal(soundTile(f.stage).accessibilitySelected[0], true);
    if (ending === 'end') await untilCancelled(f.sound.end());
    else await f.sound.cancel(ending === 'cancel' ? undefined : reason('unavailable'));
    await setImmediate();
    assert.equal(soundTile(f.stage).accessibilitySelected[0], false);
    assert.equal(system.renderers[0].state, 5);
    assert.equal(system.decoders[0].closed, true);
    assert.equal(system.output().load('one'), true);
    t.mock.timers.tick(10000);
    await setImmediate();
    await f.ready(['audio.listen']);
    await f.draw();
    await f.checkInput();
    assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
    assert.ok(f.sound.closed);
    assert.deepEqual(f.notices, []);
    f.stage.leave();
    const reopened = await desktop(t, { system });
    assert.equal(soundTile(reopened.stage).accessibilitySelected[0], true);
    assert.deepEqual(reopened.channels(), [...pair, 'rd/audio']);
  });
}

test('turning off or leaving while waiting for a retry cancels the timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const leave of [false, true]) {
    const f = await desktop(t);
    await f.tap();
    await f.sound.cancel(reason('audio_failed'));
    await setImmediate();
    t.mock.timers.tick(999);
    if (leave) f.viewer.disconnected('background');
    else await f.tap();
    t.mock.timers.tick(10000);
    await setImmediate();
    assert.deepEqual(f.notices, []);
    assert.equal(f.opens.length, 3);
    assert.equal(f.playing().length, 0);
    if (!leave) f.check(false);
  }
});

test('a silent computer neither fails nor reopens audio', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await desktop(t);
  await f.tap();
  t.mock.timers.tick(60000);
  await setImmediate();
  f.check(true);
  assert.equal(f.opens.length, 3);
  assert.deepEqual(f.notices, []);
  await f.sendVector('discontinuity');
  const [row] = f.playing()[0].packets;
  assert.equal(row.packet.flags & 1, 1);
  await f.draw();
  await f.checkInput();
});

for (const on of [true, false]) {
  test(`a display switch, cut, node switch and foreground return keep listening ${on ? 'on' : 'off'}`, async t => {
    const choices = new DesktopChoices();
    const saved = new Map();
    const f = await desktop(t, { choices, saved });
    if (on) await f.tap();
    f.viewer.selectDisplay(1);
    await setImmediate();
    assert.ok(f.controls.some(m => m.type === 'session.selectDisplay' && m.displayIndex === 1));
    await f.controlMessage({ type: 'displays.changed', activeDisplayIndex: 1, displays });
    await f.draw(1);
    f.check(on);
    f.viewer.disconnected('cut');
    assert.ok(f.players.every(p => p.closed));
    if (on) assert.ok(f.sound.closed);
    const retry = { choices, saved, retry: true };
    const relay = await desktop(t, { ...retry, node: { id: 'first' }, early: true });
    relay.check(on);
    const node = { id: 'next' };
    let switched = false;
    assert.ok(relay.viewer.switchNode({ node, authorization: {} }, () => { switched = true; }, () => true));
    relay.viewer.close('paused');
    assert.ok(relay.players.every(p => p.closed));
    if (on) assert.ok(relay.sound.closed);
    const next = await desktop(t, { ...retry, node });
    assert.ok(switched);
    next.check(on);
    next.viewer.disconnected('background');
    assert.equal(next.state.issue, 'paused');
    assert.ok(next.players.every(p => p.closed));
    if (on) assert.ok(next.sound.closed);
    const foreground = await desktop(t, { ...retry, route: 'p2p' });
    foreground.check(on);
    const sessions = [f, relay, next, foreground];
    assert.equal(new Set(sessions.map(s => s.id)).size, sessions.length);
    for (const session of sessions) {
      assert.deepEqual(session.notices, []);
      if (!on) assert.deepEqual(session.channels(), pair);
    }
  });
}

for (const mode of ['view', 'control']) {
  for (const on of [false, true]) {
    test(`a sleeping ${mode} desktop restores Sound ${on ? 'on' : 'off'} before the first picture`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      const system = soundSystem();
      const choices = new DesktopChoices();
      let previous = await desktop(t, { system, mode, choices });
      if (on) {
        soundTile(previous.stage).onClick[0]();
        await setImmediate();
      }
      for (const early of [true, false]) {
        previous.stage.foreground = false;
        previous.stage.checkVisibility();
        await setImmediate();
        assert.equal(previous.state.phase, 'stopped');
        if (on) assert.ok(previous.sound.closed);
        const route = early ? 'p2p' : 'rdRelay';
        const f = await desktop(t, {
          system, mode, choices, route, node: early ? undefined : { id: 'next' }, early, retry: true, asleep: true,
        });
        assert.notEqual(f.id, previous.id);
        const channels = on ? [...pair, 'rd/audio'] : pair;
        const checkSound = () => {
          assert.equal(soundTile(f.stage).accessibilitySelected[0], on);
          assert.deepEqual(f.channels(), channels);
          if (on) {
            assert.deepEqual(f.opens[2].meta, { ...vectors.meta, viewerId: f.id });
            assert.equal(f.sound.closed, false);
            assert.equal(system.renderers.at(-1).state, 2);
          }
          assert.deepEqual(f.notices, []);
        };
        checkSound();
        t.mock.timers.tick(16000);
        await setImmediate();
        assert.equal(f.state.phase, 'live');
        assert.equal(f.state.notice, 'display_asleep');
        assert.equal(f.state.control, mode === 'control');
        assert.deepEqual(f.frames, []);
        assert.equal(choices.lastRoute, previous.state.route);
        checkSound();
        const text = { kind: 'text', text: 'hidden' };
        const inputs = () => f.controls.filter(m => m.type === 'input').map(m => m.event);
        f.viewer.input(move);
        f.viewer.input(text);
        await setImmediate();
        assert.deepEqual(inputs(), mode === 'control' ? [move] : []);
        await f.draw();
        assert.equal(f.state.notice, '');
        assert.equal(choices.lastRoute, route);
        checkSound();
        f.viewer.input(text);
        await setImmediate();
        assert.deepEqual(inputs(), mode === 'control' ? [move, text] : []);
        previous = f;
      }
    });
  }
}

test('voice and exclusive audio must both finish before listening resumes', async t => {
  const f = await desktop(t);
  await f.tap();
  const [player] = f.playing();
  for (const voiceFirst of [true, false]) {
    const voice = active => f.viewer.voiceActive(active);
    const interrupt = active => player.events.interrupt(active);
    const [first, second] = voiceFirst ? [voice, interrupt] : [interrupt, voice];
    first(true);
    assert.equal(player.active, false);
    assert.equal(f.sound.closed, true);
    second(true);
    const count = f.opens.length;
    first(false);
    await setImmediate();
    assert.equal(player.active, false);
    assert.equal(f.opens.length, count);
    second(false);
    await setImmediate();
    f.check(true);
    assert.equal(f.playing()[0], player);
    assert.equal(f.opens.length, count + 1);
  }
  assert.deepEqual(f.notices, []);
});

test('headphone loss while interrupted cancels listening even after a late resume', async t => {
  const saved = new Map();
  const f = await desktop(t, { saved });
  await f.tap();
  const [player] = f.playing();
  player.events.interrupt(true);
  player.events.unplug();
  player.events.interrupt(false);
  await setImmediate();
  f.check(false);
  assert.equal(saved.get('one'), false);
  assert.ok(player.closed);
  await f.tap();
  player.events.unplug();
  player.events.failed();
  await setImmediate();
  f.check(true);
  f.playing()[0].events.unplug();
  assert.equal(f.sound.closed, true);
  f.check(false);
  assert.deepEqual(f.notices, []);
});

test('the listening preference survives a fresh viewer only on the chosen computer', async t => {
  const saved = new Map();
  const first = await desktop(t, { saved });
  await first.tap();
  first.viewer.close('paused');
  assert.ok(first.players.every(p => p.closed));
  const other = await desktop(t, { saved, hostId: 'two' });
  other.check(false);
  assert.deepEqual(other.channels(), pair);
  other.viewer.close('paused');
  const same = await desktop(t, { saved });
  same.check(true);
  await same.tap();
  same.viewer.close('paused');
  const muted = await desktop(t, { saved });
  muted.check(false);
  assert.deepEqual(muted.channels(), pair);
});

function soundTile(stage, label = 'Sound') {
  return all(stage, 'Column').find(node => node.accessibilityText?.[0] === label);
}

// Count starts at the OS boundary, after each real voice engine has acquired its resources.
function recording(system, cloud) {
  const starts = [];
  const notices = [];
  const storage = { cloud, foreground: true, inactive: false, security: { locked: false } };
  const AppStorage = { get: key => storage[key] };
  const getUIContext = () => ({ getHostContext: () => ({}),
    getPromptAction: () => ({ showToast({ message }) { notices.push(message); } }) });
  const voiceVault = {
    revision: 1, load: () => ({ selected: cloud, consent: true, polish: kit.defaultPolish(), auth: {} }),
    watch: () => () => {}, watchAccount: () => () => {},
  };
  const parts = {
    AppStorage, voiceVault, backSteps: new BackSteps(), VoiceInputController, voiceFailure, voiceText, toolbarIsMac,
    HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
    VOLCENGINE_SELECTED: 'cloud', emptySecuritySnapshot: () => storage.security, $r: name => name,
    holdDesktopPlayback: system.holdDesktopPlayback, requestMicrophone: async () => true,
    commonEventManager: system.commonEventManager, lockDesktopPlayback: system.lockDesktopPlayback,
    canIUse: () => false, supportsVoiceInput: () => true, TransitionEffect: { translate: () => ({ animation() {} }) },
    createVoiceEngine: load('state/SystemVoiceInput.ets', {
      speechRecognizer: {
        async createEngine() {
          return {
            setListener(listener) { this.listener = listener; },
            startListening({ sessionId }) {
              starts.push(['system', system.renderers[0].state]);
              this.listener.onStart(sessionId);
            },
            cancel() {}, shutdown() {},
          };
        },
      },
    }).createVoiceEngine,
    VolcengineVoiceInput: load('state/VolcengineVoiceInput.ets', {
      ...kit, voiceVault, AppStorage, DEMO_LAUNCH_KEY: 'demo',
      instanceStore: { activePolicy: () => ({ allowOfficialAccount: true }) },
      HarmonyAsrSocket: class {
        async connect() {}
        async send() {}
        read() { return new Promise(resolve => { this.close = resolve; }); }
      },
      HarmonyChannelCompression: class { async deflate(data) { return gzipSync(data); } },
      audio: {
        AudioSamplingRate: {}, AudioChannel: {}, AudioSampleFormat: {}, AudioEncodingType: {}, SourceType: {},
        async createAudioCapturer() {
          return {
            on() {}, off() {}, async stop() {}, async release() {},
            async start() { starts.push(['cloud', system.renderers[0].state]); },
          };
        },
      },
    }).VolcengineVoiceInput,
  };
  Object.assign(parts, load('components/VoiceRecordingBar.ets', parts, storage));
  return { parts, storage, starts, notices, getUIContext };
}

function newSession(t, voice) {
  const { NewSessionComposer } = load('components/NewSessionComposer.ets', {
    ...voice.parts, scaledFont: size => size, sessionStrings: () => ({}),
  });
  const page = open(NewSessionComposer, {
    host: { id: 'one' }, draftOwner: 'new', strings: { language: 'en' }, palette: {},
    hideLocationRow: true, getUIContext: voice.getUIContext,
  });
  const mic = all(page, 'Button').find(b => b.accessibilityText?.[0] === voiceText('en').title);
  mic.onClick[0]();
  const bar = mountedComponent(page, voice.parts.VoiceRecordingBar);
  assert.ok(bar);
  t.after(() => bar.aboutToDisappear());
  return page;
}

async function waitingForRelease(t, cloud, action) {
  const system = soundSystem();
  const voice = recording(system, cloud);
  const f = await desktop(t, { system, voice });
  const { stage } = f;
  stage.openPanel();
  soundTile(stage).onClick[0]();
  await setImmediate();
  assert.equal(system.renderers[0].state, 2);
  const release = Promise.withResolvers();
  system.release = release.promise;
  t.after(() => release.resolve());
  system.rejectPause = action === 'pause';
  system.rejectFlush = action === 'flush';
  let page = stage;
  if (action === 'new session') {
    soundTile(stage, 'Disconnect').onClick[0]();
    stage.aboutToDisappear();
    page = newSession(t, voice);
  } else {
    if (action === 'mute') soundTile(stage).onClick[0]();
    soundTile(stage, 'Voice input').onClick[0]();
    assert.ok(stage.voiceStep);
    textOn(stage);
  }
  // Force a redraw while release is still pending, including after pause/flush rejected.
  await setImmediate();
  textOn(page);
  await setImmediate();
  assert.ok(system.calls.includes('release'));
  assert.notEqual(system.renderers[0].state, 5);
  assert.equal(f.sound.closed, true);
  assert.deepEqual(voice.starts, []);
  if (page === stage) {
    await f.draw();
    await f.checkInput();
  }
  const finish = async () => {
    release.resolve();
    await setImmediate();
    if (page !== stage || stage.foreground) textOn(page);
    await setImmediate();
  };
  return { f, system, voice, stage, page, finish };
}

for (const backend of ['system', 'cloud']) {
  test(`${backend} retries one failed renderer on each microphone request across pages`, async t => {
    const { system, voice, stage, finish } = await waitingForRelease(t, backend === 'cloud', 'mute');
    system.rejectRelease = true;
    await finish();
    assert.deepEqual(voice.starts, []);
    assert.equal(stage.voiceStep, 0);
    assert.deepEqual(voice.notices, [voiceText('en').failed]);
    stage.aboutToDisappear();
    const releases = () => system.calls.filter(c => c === 'release').length;
    const attempts = releases();
    assert.ok(attempts <= 2);
    newSession(t, voice);
    await setImmediate();
    assert.equal(releases(), attempts + 1);
    assert.deepEqual(voice.starts, []);
    system.rejectRelease = false;
    const page = newSession(t, voice);
    await setImmediate();
    assert.equal(releases(), attempts + 2);
    assert.deepEqual(voice.starts, [[backend, 5]]);
    controls(page).find(c => c.label === 'Cancel').press();
  });

  test(`${backend} cancels a pending retry before recording in a replacement session`, async t => {
    const { system, voice, stage, finish } = await waitingForRelease(t, backend === 'cloud', 'mute');
    system.rejectRelease = true;
    await finish();
    stage.aboutToDisappear();
    const retry = Promise.withResolvers();
    system.release = retry.promise;
    system.rejectRelease = false;
    const old = newSession(t, voice);
    await setImmediate();
    assert.deepEqual(voice.starts, []);
    controls(old).find(c => c.label === 'Cancel').press();
    const current = newSession(t, voice);
    await setImmediate();
    assert.deepEqual(voice.starts, []);
    retry.resolve();
    await setImmediate();
    assert.deepEqual(voice.starts, [[backend, 5]]);
    controls(current).find(c => c.label === 'Cancel').press();
  });

  test(`${backend} bounds the entire silence wait to three seconds and returns desktop input`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { f, system, voice, stage, finish } = await waitingForRelease(t, backend === 'cloud', 'pause');
    assert.ok(controls(stage).some(c => c.label === 'Cancel'));
    t.mock.timers.tick(2999);
    await setImmediate();
    assert.ok(stage.voiceStep);
    assert.deepEqual(voice.starts, []);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(stage.voiceStep, 0);
    assert.deepEqual(voice.notices, [voiceText('en').failed]);
    const count = f.controls.filter(c => c.type === 'input').length;
    stage.input(move, true);
    await setImmediate();
    assert.equal(f.controls.filter(c => c.type === 'input').length, count + 1);
    assert.equal(system.calls.filter(c => c === 'start').length, 1);
    await finish();
    assert.deepEqual(voice.starts, []);
    assert.equal(system.calls.filter(c => c === 'start').length, 2);
  });

  for (const action of ['mute', 'new session', 'pause', 'flush']) {
    test(`${backend} recording waits for desktop release after ${action}`, async t => {
      const { system, voice, page, finish } = await waitingForRelease(t, backend === 'cloud', action);
      await finish();
      assert.equal(system.renderers[0].state, 5);
      assert.deepEqual(voice.starts, [[backend, 5]]);
      const bar = mountedComponent(page, voice.parts.VoiceRecordingBar);
      assert.equal(bar.phase, 'recording');
      controls(page).find(c => c.label === 'Cancel').press();
      assert.equal(bar.phase, 'idle');
    });
  }

  for (const outcome of ['cancel', 'background', 'replace', 'reject release']) {
    test(`${backend} recording rechecks the pending request after ${outcome}`, async t => {
      const { system, voice, stage, finish } = await waitingForRelease(t, backend === 'cloud', 'mute');
      if (outcome === 'background') {
        voice.storage.foreground = stage.foreground = false;
        stage.checkVisibility();
        assert.equal(stage.voiceStep, 0);
      } else if (outcome === 'reject release') {
        system.rejectRelease = true;
      } else {
        const old = stage.voiceStep;
        assert.equal(voice.parts.backSteps.back(), true);
        assert.equal(stage.voiceStep, 0);
        textOn(stage);
        if (outcome === 'replace') {
          stage.openPanel();
          soundTile(stage, 'Voice input').onClick[0]();
          assert.ok(stage.voiceStep && stage.voiceStep !== old);
          textOn(stage);
        }
      }
      await setImmediate();
      assert.deepEqual(voice.starts, []);
      await finish();
      if (outcome === 'replace') {
        assert.deepEqual(voice.starts, [[backend, 5]]);
        const bar = mountedComponent(stage, voice.parts.VoiceRecordingBar);
        assert.equal(bar.phase, 'recording');
        assert.equal(bar.target, stage.voiceStep.toString());
        controls(stage).find(c => c.label === 'Cancel').press();
      } else assert.deepEqual(voice.starts, []);
    });
  }
}

test('the actual panel hides Sound without the capability, then plays the selected viewer in view only', async t => {
  const system = soundSystem();
  const f = await desktop(t, { system, capabilities: null, mode: 'view' });
  assert.equal(soundTile(f.stage), undefined);
  assert.deepEqual(f.channels(), pair);
  system.unsupported = true;
  await f.ready(['audio.listen']);
  assert.equal(soundTile(f.stage), undefined);
  system.unsupported = false;
  await f.ready(['audio.listen']);
  assert.equal(soundTile(f.stage).accessibilitySelected[0], false);
  soundTile(f.stage).onClick[0]();
  await setImmediate();
  assert.equal(soundTile(f.stage).accessibilitySelected[0], true);
  assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
  await f.sendVector('joined');
  const renderer = system.renderers[0];
  assert.ok(renderer.pull().every(x => x === 0));
  const third = Buffer.from(vectors.cases.find(c => c.name === 'discontinuity').chunks[0], 'hex');
  third[1] = 0;
  await f.sound.write(third);
  assert.equal(renderer.pull()[960], 25200);
  system.emit('callStateChangeEx', 1);
  assert.ok(f.sound.closed);
  system.emit('callStateChangeEx', 0);
  await setImmediate();
  assert.equal(f.channels().length, 4);
  assert.ok(!f.sound.closed);
  system.emit('deviceChange', { type: 1, deviceDescriptors: [{ deviceType: 8 }] });
  assert.equal(soundTile(f.stage).accessibilitySelected[0], false);
  assert.ok(f.sound.closed);
  assert.deepEqual(f.notices, []);
  assert.equal(system.listeners.size, 0);
});

test('STOP releases playback and a stopped microphone needs no renderer RESUME or descriptor removal', async t => {
  const system = soundSystem();
  const f = await desktop(t, { system });
  await f.tap();
  const renderer = system.renderers[0];
  system.music = true;
  system.recording = true;
  renderer.audioInterrupt({ hintType: 3 });
  system.focus();
  system.emit('audioRendererChange', []);
  await setImmediate();
  assert.ok(f.sound.closed);
  assert.equal(renderer.state, 5);
  system.recording = false;
  system.retained = true;
  renderer.audioInterrupt({ hintType: 1 });
  await setImmediate();
  assert.ok(f.sound.closed);
  system.emit('audioCapturerChange', []);
  await setImmediate();
  assert.equal(system.renderers.at(-1).state, 2);
  system.emit('audioRendererChange', []);
  system.focus();
  await setImmediate();
  assert.equal(renderer.state, 5);
  assert.equal(system.calls.filter(c => c[0] === 'mix').length, 2);
  assert.deepEqual(f.channels(), [...pair, 'rd/audio', 'rd/audio']);
  assert.ok(!f.sound.closed);
  await f.draw();
  await f.checkInput();
});

test('manual sound requests try mixed focus despite a retained capturer but wait for an alarm', async t => {
  const system = soundSystem();
  const f = await desktop(t, { system });
  system.retained = true;
  await f.tap();
  assert.equal(system.renderers[0].state, 2);
  system.renderers[0].audioInterrupt({ hintType: 3 });
  await setImmediate();
  assert.ok(f.sound.closed);
  await f.tap();
  system.busy = 4;
  await f.tap();
  assert.equal(system.calls.filter(c => c === 'start').length, 1);
  system.busy = 0;
  system.emit('audioRendererChange', []);
  await setImmediate();
  assert.equal(system.calls.filter(c => c === 'start').length, 2);
  assert.equal(system.renderers.at(-1).state, 2);
  assert.ok(!f.sound.closed);
  await f.checkInput();
});

for (const failure of ['pause', 'flush', 'start']) {
  for (const action of ['resume', 'off', 'unplug', 'leave', 'replace']) {
    test(`interruption with failed ${failure} releases the renderer then handles ${action}`, async t => {
      const system = soundSystem();
      const f = await desktop(t, { system });
      if (failure === 'start') system.startCode = 6800301;
      await f.tap();
      const old = system.renderers[0];
      system.rejectPause = failure === 'pause';
      system.rejectFlush = failure === 'flush';
      system.recording = true;
      if (failure !== 'start') old.audioInterrupt({ hintType: 2 });
      await setImmediate();
      assert.equal(old.state, 5);
      assert.ok(f.sound.closed);
      assert.equal(system.listeners.size, 5);
      system.startCode = 0;
      if (action === 'off') await f.tap();
      if (action === 'unplug') system.emit('deviceChange', { type: 1, deviceDescriptors: [{ deviceType: 8 }] });
      if (action === 'leave' || action === 'replace') f.stage.aboutToDisappear();
      const other = action === 'replace' ? await desktop(t, { system, hostId: 'two' }) : undefined;
      system.focus();
      system.emit('audioRendererChange', []);
      await setImmediate();
      assert.equal(system.renderers.length, 1);
      system.recording = false;
      system.retained = true;
      old.audioInterrupt({ hintType: 1 });
      system.emit('audioCapturerChange', []);
      system.emit('audioRendererChange', []);
      system.focus();
      await setImmediate();
      const resumes = action === 'resume';
      const left = action === 'leave' || action === 'replace';
      if (!left) assert.equal(f.state.listening, resumes);
      assert.equal(system.output().load('one'), resumes || left);
      if (other) assert.deepEqual(other.channels(), pair);
      assert.equal(system.calls.filter(c => c === 'start').length, Number(failure !== 'start') + Number(resumes));
      assert.equal(f.channels().length, resumes ? 4 : 3);
      assert.equal(f.sound.closed, !resumes);
      assert.deepEqual(f.notices, []);
      if (!left) { await f.draw(); await f.checkInput(); }
      if (!resumes) assert.equal(system.listeners.size, 0);
    });
  }
}

test('a short refusal recovers on focus alone, and no focus change can reopen a locked viewer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const system = soundSystem();
  const f = await desktop(t, { system });
  await f.tap();
  system.focus(2);
  await setImmediate();
  system.exclusive = true;
  system.focus();
  await setImmediate();
  assert.ok(f.sound.closed);
  t.mock.timers.tick(300);
  system.exclusive = false;
  system.focus();
  await setImmediate();
  assert.ok(!f.sound.closed);
  system.screen('lock');
  await setImmediate();
  system.focus(1);
  system.focus();
  system.emit('audioRendererChange', []);
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.ok(f.sound.closed);
  assert.equal(system.renderers.at(-1).state, 5);
  assert.equal(f.channels().length, 5);
  system.screen('unlock');
  await setImmediate();
  assert.equal(system.calls.filter(c => c === 'start').length, 3);
  assert.equal(f.channels().length, 6);
  assert.deepEqual(f.notices, []);
});

for (const change of ['focus', 'off', 'playback', 'same']) {
  test(`change before the previous denial resolves only reopens a current listener (${change})`, async t => {
    const system = soundSystem();
    const f = await desktop(t, { system });
    await f.tap();
    system.focus(2);
    const denied = Promise.withResolvers();
    system.refusal = denied.promise;
    system.exclusive = true;
    system.focus();
    await setImmediate();
    assert.equal(system.calls.filter(c => c[0] === 'mix').length, 2);
    system.exclusive = false;
    if (change === 'playback') system.playback(9);
    else if (change === 'same') system.playback();
    else system.focus();
    if (change === 'off') await f.tap();
    denied.resolve();
    await setImmediate();
    const resume = change === 'focus' || change === 'playback';
    assert.equal(system.calls.filter(c => c === 'start').length, resume ? 2 : 1);
    assert.equal(f.sound.closed, !resume);
    assert.equal(system.output().load('one'), change !== 'off');
    assert.deepEqual(f.notices, []);
  });
}

for (const cause of ['stop', 'pause', 'focus', 'start', 'start before', 'start after']) {
  test(`a refusal (${cause}) ignores our own streams and preserves the one real retry`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const system = soundSystem();
    const f = await desktop(t, { system });
    await f.tap();
    const old = system.renderers[0];
    const release = Promise.withResolvers();
    system.release = release.promise;
    system.echo = 4;
    system.rejectFlush = cause === 'pause';
    if (cause === 'focus') system.focus(1);
    else old.audioInterrupt({ hintType: cause === 'pause' ? 2 : 3 });
    await setImmediate();
    system.focus(4); // Ducking does not return focus.
    await setImmediate();
    release.resolve();
    await setImmediate();
    await setImmediate();
    assert.equal(f.opens.length, 3);
    assert.ok(f.sound.closed);
    system.exclusive = !cause.startsWith('start');
    system.startCode = system.exclusive ? 0 : 6800301;
    system.stop = cause.split(' ')[1];
    const mixes = () => system.calls.filter(c => c[0] === 'mix').length;
    for (const notify of [() => system.focus(), () => system.playback(8, 9)]) {
      const before = mixes();
      system.echo = 4;
      notify();
      for (let i = 0; i < 6; i++) await setImmediate();
      assert.equal(mixes(), before + 1);
      assert.equal(f.channels().length, before + 3);
      assert.equal(system.calls.filter(c => c === 'start').length, 1);
      assert.ok(f.sound.closed);
      assert.ok(system.renderers.every(r => r.state === 5));
      system.playback(...system.other.toReversed());
      system.emit('audioCapturerChange', []);
      t.mock.timers.tick(4500);
      await setImmediate();
      assert.equal(mixes(), before + 1);
      assert.equal(system.listeners.size, 5);
      assert.ok(f.state.listening && system.output().load('one'));
      assert.deepEqual(f.notices, []);
    }
    await f.draw();
    await f.checkInput();
    system.exclusive = false;
    system.startCode = 0;
    system.playback(8, 10);
    system.playback(10, 8);
    system.emit('audioCapturerChange', []);
    await setImmediate();
    assert.equal(mixes(), 4);
    assert.equal(system.calls.filter(c => c === 'start').length, 2);
    assert.ok(!f.sound.closed && f.peak <= 3);
    await f.sound.cancel(reason('audio_failed'));
    t.mock.timers.tick(999);
    await setImmediate();
    assert.equal(mixes(), 4);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(mixes(), 5);
    system.decoders.at(-1).output(1, 0, 20, new Int16Array());
    t.mock.timers.tick(5000);
    await setImmediate();
    assert.equal(mixes(), 5);
    assert.equal(system.output().load('one'), false);
    assert.deepEqual(f.notices, ['The sound stopped. Tap to try again']);
  });
}

for (const path of ['cut', 'node', 'background', 'reopen']) {
  for (const stop of ['before', 'after', 'absent']) {
    test(`start denied after ${path}, STOP ${stop}: only the current viewer resumes`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      const system = soundSystem();
      const choices = new DesktopChoices();
      const old = await desktop(t, { system, choices, node: path === 'node' ? { id: 'first' } : undefined });
      await old.tap();
      const first = system.renderers[0];
      first.audioInterrupt({ hintType: 3 });
      await setImmediate();
      const node = path === 'node' ? { id: 'next' } : undefined;
      if (node) {
        assert.ok(old.viewer.switchNode({ node, authorization: {} }, () => {}, () => true));
        old.viewer.close('paused');
      } else if (path === 'cut') old.viewer.disconnected('cut');
      else if (path === 'background') {
        old.stage.foreground = false;
        old.stage.checkVisibility();
      } else old.stage.aboutToDisappear();
      system.startCode = 6800301;
      system.stop = stop;
      const f = await desktop(t, { system, choices, retry: true, node });
      assert.notEqual(f.id, old.id);
      first.audioInterrupt({ hintType: 1 });
      await setImmediate();
      t.mock.timers.tick(4500);
      await setImmediate();
      assert.ok(f.state.listening && system.output().load('one'));
      assert.equal(system.listeners.size, 5);
      assert.ok(f.sound.closed);
      assert.deepEqual(f.channels(), [...pair, 'rd/audio']);
      await f.draw();
      await f.checkInput();
      system.startCode = 0;
      system.focus();
      system.emit('audioCapturerChange', []);
      system.emit('audioRendererChange', []);
      await setImmediate();
      assert.deepEqual(f.opens.slice(2).map(o => o.meta.viewerId), [f.id, f.id]);
      assert.ok(!f.sound.closed && f.peak === 3);
      assert.ok(old.sound.closed && old.opens.length === 3);
      assert.equal(system.calls.filter(c => c === 'start').length, 2);
      assert.deepEqual([...old.notices, ...f.notices], []);
    });
  }
}

test('unplugging during a retry cannot send desktop audio to the speaker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const system = soundSystem();
  system.device = 8;
  const f = await desktop(t, { system });
  await f.tap();
  await f.sound.cancel(reason('audio_failed'));
  await setImmediate();
  system.device = 2;
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(system.renderers.length, 1);
  assert.equal(system.renderers[0].state, 5);
  assert.ok(f.sound.closed);
  assert.equal(f.state.listening, false);
  assert.equal(system.output().load('one'), false);
  assert.deepEqual(f.notices, []);
  await f.checkInput();
  await f.tap();
  assert.equal(system.renderers[1].state, 2);
});

test('a failing decoder close cannot break control when audio is withdrawn', async t => {
  const system = soundSystem();
  const f = await desktop(t, { system });
  await f.tap();
  system.decoders[0].close = () => { throw new Error('Decoder unavailable'); };
  await f.ready([]);
  await f.draw();
  await f.checkInput();
  assert.equal(f.state.canListen, false);
  assert.equal(system.renderers[0].state, 5);
  assert.ok(f.sound.closed);
  assert.deepEqual(f.notices, []);
});

test('Sound follows Voice input and all three errors use one localized desktop toast', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await desktop(t, { system: soundSystem() });
  const messages = [
    ['audio_unsupported', "This computer can't share its sound", '那台电脑还听不了声音'],
    ['audio_denied', "Allow audio recording in that computer's system settings", '那台电脑还没允许录制声音，在它的系统设置里打开'],
    ['audio_failed', 'The sound stopped. Tap to try again', '声音断了，再点一次试试'],
  ];
  for (const zh of [false, true]) {
    f.stage.language = zh ? 'zh-CN' : 'en';
    assert.match(textOn(f.stage), zh ? /说话 volume 声音/ : /Voice input volume Sound/);
    const label = zh ? '声音' : 'Sound';
    for (const [code, en, cn] of messages) {
      f.refuse = code;
      controls(f.stage).find(item => item.label === 'volume ' + label).press();
      await setImmediate();
      if (code === 'audio_failed') {
        assert.deepEqual(f.notices, []);
        t.mock.timers.tick(1000);
        await setImmediate();
      }
      assert.deepEqual(f.notices.splice(0), [zh ? cn : en]);
      assert.equal(soundTile(f.stage, label).accessibilitySelected[0], false);
      await f.draw();
      await f.checkInput();
    }
  }
});

for (const order of ['voice first', 'desktop first', 'inactive first', 'bar inactive first', 'unlock while inactive', 'background', 'leave']) {
  test(`physical screen lock and dictation cannot restart a hidden or old desktop: ${order}`, async t => {
    const system = soundSystem();
    const voice = recording(system, order === 'desktop first' || order === 'background');
    const f = await desktop(t, { system, voice });
    const { stage } = f;
    const starts = () => system.calls.filter(c => c === 'start').length;
    const opens = () => f.channels().filter(c => c === 'rd/audio').length;
    stage.openPanel();
    soundTile(stage).onClick[0]();
    await setImmediate();
    soundTile(stage, 'Voice input').onClick[0]();
    textOn(stage);
    await setImmediate();
    assert.equal(voice.starts.length, 1);
    assert.ok(f.sound.closed);
    const bar = mountedComponent(stage, voice.parts.VoiceRecordingBar);
    if (order === 'inactive first' || order === 'bar inactive first') {
      voice.storage.inactive = bar.inactive = true;
      if (order === 'inactive first') {
        stage.inactive = true;
        stage.checkVisibility();
      }
      bar.visibilityChanged();
      await setImmediate();
      assert.equal(opens(), 1);
      stage.inactive = true;
      stage.checkVisibility();
    }
    if (order === 'desktop first' || stage.inactive) system.screen('off', 'desktop');
    system.screen('lock', 'voice');
    await setImmediate();
    assert.equal(stage.voiceStep, 0);
    assert.equal(opens(), 1);
    assert.equal(starts(), 1);
    system.screen('lock', 'desktop');
    if (order === 'background') {
      voice.storage.foreground = stage.foreground = false;
      stage.checkVisibility();
    } else if (order === 'leave') stage.aboutToDisappear();
    else if (order === 'unlock while inactive') {
      voice.storage.inactive = stage.inactive = true;
      stage.checkVisibility();
    } else if (stage.inactive) {
      voice.storage.inactive = stage.inactive = false;
      stage.checkVisibility();
    }
    await setImmediate();
    assert.equal(opens(), 1);
    system.screen('unlock');
    await setImmediate();
    if (order === 'unlock while inactive') {
      assert.equal(starts(), 1);
      assert.equal(opens(), 1);
      voice.storage.inactive = stage.inactive = false;
      stage.checkVisibility();
    }
    system.screen('unlock');
    await setImmediate();
    const expected = order === 'background' || order === 'leave' ? 1 : 2;
    assert.equal(starts(), expected);
    assert.equal(opens(), expected);
    assert.equal(system.calls.filter(c => c[0] === 'mix').length, expected);
    assert.equal(system.output().load('one'), true);
    assert.deepEqual(f.notices, []);
    stage.aboutToDisappear();
    assert.equal(system.screens.size, 0);
  });
}

test('a replaced viewer stays silent through unlock and a new viewer uses its own preference', async t => {
  const system = soundSystem();
  const old = await desktop(t, { system });
  await old.tap();
  system.screen('lock');
  old.stage.foreground = false;
  old.stage.checkVisibility();
  assert.ok(old.sound.closed);
  const other = await desktop(t, { system, hostId: 'two' });
  system.screen('unlock');
  await setImmediate();
  assert.deepEqual(old.channels(), [...pair, 'rd/audio']);
  assert.deepEqual(other.channels(), pair);
  assert.equal(system.calls.filter(c => c === 'start').length, 1);
  await other.checkInput();
  other.stage.aboutToDisappear();
  const next = await desktop(t, { system });
  assert.deepEqual(next.channels(), [...pair, 'rd/audio']);
  assert.notEqual(old.id, next.id);
  assert.equal(next.opens[2].meta.viewerId, next.id);
  assert.equal(system.calls.filter(c => c === 'start').length, 2);
});

test('screen off without a recording also blocks a pending retry until the same viewer is unlocked', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const system = soundSystem();
  const f = await desktop(t, { system });
  await f.tap();
  system.screen('off');
  assert.ok(f.sound.closed);
  await f.draw();
  await f.checkInput();
  system.screen('unlock');
  await setImmediate();
  assert.ok(!f.sound.closed);
  await f.sound.cancel(reason('audio_failed'));
  system.screen('lock');
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(f.channels().length, 4);
  system.screen('unlock');
  await setImmediate();
  assert.equal(f.channels().length, 5);
  assert.equal(system.calls.filter(c => c === 'start').length, 3);
  system.screen('lock');
  await f.tap();
  system.screen('unlock');
  await setImmediate();
  assert.equal(f.channels().length, 5);
  assert.equal(system.output().load('one'), false);
});

test('background, local lock and leaving the real page stop sound and release the renderer', async t => {
  for (const action of ['background', 'lock', 'leave']) {
    const system = soundSystem();
    const f = await desktop(t, { system });
    soundTile(f.stage).onClick[0]();
    await setImmediate();
    assert.equal(system.renderers.length, 1);
    if (action === 'leave') f.stage.leave();
    else {
      if (action === 'lock') f.stage.security.locked = true;
      else f.stage.foreground = false;
      f.stage.checkVisibility();
    }
    assert.ok(f.sound.closed);
    assert.ok(system.decoders[0].closed);
    await setImmediate();
    assert.equal(system.listeners.size, 0);
    assert.equal(system.renderers[0].state, 5);
    assert.deepEqual(f.notices, []);
  }
});
