import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, RemoteDesktopControlDecoder,
  encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const original = { index: 0, id: 10 };
const beside = { index: 1, id: 11 };
const replacement = { index: 0, id: 12 };
const click = { kind: 'mouseButton', button: 'left', action: 'click', x: 0.4, y: 0.5 };
const avcConfig = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);

// Save the read callback to simulate a delivery already queued when the old stream was retired.
function stream(target, meta) {
  const done = Promise.withResolvers();
  return {
    target, meta, closed: false, done: done.promise,
    onData(read) { this.deliver = read; return () => {}; },
    onEnd(end) { this.ended = end; return () => { this.ended = undefined; }; },
    onClose(close) { this.closedByPeer = close; return () => { this.closedByPeer = undefined; }; },
    consume() {},
    async cancel() {
      if (this.closed) return;
      this.closed = true;
      done.resolve();
      this.closedByPeer?.(new Error('Peer cancelled stream'));
    },
    frame(kind, seq, displayIndex = 0) {
      this.deliver(encodeRemoteDesktopVideoFrame({
        kind, seq, displayIndex, width: 640, height: 480, timestampUs: seq * 1000,
        cursorIncluded: false, hardwareEncoded: true, payload: kind === 'config' ? avcConfig : Uint8Array.of(seq),
      }));
    },
    picture(seq, index = 0) {
      this.frame('config', seq, index);
      this.frame('key', seq + 1, index);
    },
  };
}

async function desktop(t) {
  const f = { videos: [], frames: [], draws: [], inputs: [], controls: 0 };
  const decoder = new RemoteDesktopControlDecoder();
  const lane = {
    route: 'direct', supportsMedia: true, closed: false,
    close() { this.closed = true; },
    async openStream(target, { meta }) {
      const next = stream(target, meta);
      if (target.channel === 'rd/control') {
        f.controls++;
        f.control = next;
        next.write = async bytes => {
          const result = decoder.push(bytes);
          assert.ok(result.ok);
          for (const message of result.messages) {
            if (message.type === 'input') f.inputs.push(message.event);
          }
        };
      } else {
        assert.equal(target.channel, 'rd/video');
        f.videos.push(next);
        if (f.videos.length > 1) {
          next.ack = Promise.withResolvers();
          await next.ack.promise;
        }
      }
      return next;
    },
  };
  t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage(lane.route);
    await request.attach(lane);
    return lane;
  });
  f.viewer = new RemoteDesktopViewer({
    media: { create: assert.fail, clock: { now: () => 1000, after: () => () => {} } },
    update(state) { f.state = state; },
    resetDisplay(presented) { f.presented = presented; },
    video(packet) {
      f.frames.push(packet.seq);
      if (packet.kind === 'key') f.draws.push(f.presented);
    },
    nowMs: () => 1000, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  });
  t.after(() => f.viewer.close('paused'));
  await f.viewer.start({
    link: { hostId: 'host', route: 'direct', features: [DATA_LANE_FEATURE], request: async () => ready },
    options: { host: { id: 'host' } }, allowed: () => true, dispose() {},
  }, new DesktopChoices(), false);

  const viewerId = f.control.meta.viewerId;
  f.report = (type, screen, displays) => f.control.deliver(encodeRemoteDesktopControlMessage({
    type, viewerId, mode: 'control', codec: 'h264', capabilities: ['video.rate'],
    activeDisplayIndex: screen.index, displays,
  }));
  f.status = displays => f.viewer.event({
    type: 'remoteDesktop.status', status: { ...ready, displays, activeController: { viewerId } },
  });
  f.report('session.ready', original, [original, beside]);
  assert.equal(f.videos.length, 1);
  f.old = f.videos[0];
  assert.equal(f.old.meta.media, true);
  f.old.picture(1);
  f.draws[0]();
  assert.equal(f.state.phase, 'live');
  f.viewer.input(click);
  await setImmediate();
  assert.deepEqual(f.inputs.splice(0), [click]);

  f.blocked = async () => {
    f.viewer.input(click);
    await setImmediate();
    assert.deepEqual(f.inputs, [], 'input must wait for the first draw of the confirmed screen');
    assert.equal(f.state.phase, 'opening');
    assert.equal(lane.closed, false);
  };
  return f;
}

async function recover(f, screen) {
  // The old stream can still be delivering pictures while the new open is in flight.
  f.old.picture(7, screen.index);
  f.draws.at(-1)();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2]);
  assert.equal(f.videos.length, 2);
  const next = f.videos[1];
  assert.equal(next.meta.viewerId, f.control.meta.viewerId);
  assert.equal(next.meta.media, true);

  // The host cancels its previous stream before acknowledging the replacement.
  await f.old.cancel();
  await f.blocked();
  next.ack.resolve();
  await setImmediate();
  f.old.picture(9, screen.index);
  next.frame('key', 11, screen.index);
  f.draws.at(-1)();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2], 'the new decoder must not inherit even a late config');
  next.frame('config', 12, screen.index);
  await f.blocked();
  next.frame('key', 13, screen.index);
  f.draws[0]();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2, 12, 13]);
  assert.equal(f.draws.length, 2);
  f.draws[1]();
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.screen, screen.index);
  f.viewer.input(click);
  await setImmediate();
  assert.deepEqual(f.inputs, [click]);
  assert.equal(f.controls, 1);
  assert.equal(f.videos.length, 2);
}

for (const source of ['remoteDesktop.status', 'session.ready', 'displays.changed']) {
  test(source + ' replaces the screen at the same index and retires its video, keeping control', async t => {
    const f = await desktop(t);
    const screens = [replacement, beside];
    if (source === 'remoteDesktop.status') f.status(screens);
    else f.report(source, replacement, screens);
    await recover(f, replacement);
  });
}

for (const empty of [false, true]) {
  test('removing ' + (empty ? 'all screens' : 'the active screen') + ' waits for confirmation before drawing', async t => {
    const f = await desktop(t);
    f.status(empty ? [] : [beside]);
    f.old.picture(3);
    f.draws.at(-1)();
    await f.blocked();
    assert.deepEqual(f.frames, [1, 2]);
    // Even a list containing the old ID again does not confirm which screen the host is now sharing.
    const screen = empty ? original : beside;
    f.status([screen]);
    f.old.picture(5, screen.index);
    f.draws.at(-1)();
    await f.blocked();
    assert.deepEqual(f.frames, [1, 2]);
    f.report('displays.changed', screen, [screen]);
    await recover(f, screen);
  });
}
