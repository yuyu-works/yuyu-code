import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import { controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { DesktopChoices, DesktopReconnect, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';

const hostId = 'desktop';
const networkCostKey = 'test-network-cost';
const avcConfig = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);

// Keep both the page and the binary viewer real. Only the transport and the phone services are fakes.
function desktop(t, cost = 'free', { beforeActivate, videoController, createMediaPeer, now, connection } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const clientOpen = t.mock.method(kit.RemoteDesktopClient.prototype, 'open');
  const lines = [];
  const network = { cost };
  const choices = new DesktopChoices();
  choices.scope = 'paired-desktop';
  const reconnect = new DesktopReconnect(() => true, () => choices.reopen(), () => {}, () => 1234);
  t.mock.method(kit.ClientDataLane, 'dial', async (options, request) => {
    options.onStage('direct');
    const line = { videos: [], controls: [] };
    line.phone = new kit.StreamMux({
      role: 'initiator', transport: { async send(frame) { line.host.receive(frame); } },
    });
    line.phone.route = 'direct';
    line.phone.supportsMedia = true;
    line.host = new kit.StreamMux({
      role: 'responder', transport: { async send(frame) { line.phone.receive(frame); } },
      onIncoming({ open, accept }) {
        if (open.target.channel === 'rd/control') {
          line.controlMeta = open.meta;
          line.control = accept();
          const decoder = new kit.RemoteDesktopControlDecoder();
          line.control.onData(bytes => {
            line.controls.push(...decoder.push(bytes).messages);
            line.control.consume(bytes.length);
          });
        } else if (open.target.channel === 'rd/media') {
          line.media = accept();
          line.media.onData(bytes => line.media.consume(bytes.length));
        } else {
          assert.equal(open.target.channel, 'rd/video');
          line.meta = open.meta;
          line.video = accept();
          line.videos.push(line.video);
        }
      },
    });
    lines.push(line);
    await request.attach(line.phone);
    await beforeActivate?.(line);
    return line.phone;
  });

  let panel;
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    RemoteDesktopPanel: props => { panel = props; },
    ...load('state/DesktopCursorPictures.ets', { ...kit }),
    ...load('state/DesktopMouseDevices.ets', { canIUse: () => false }),
    ...kit, ...layout, ...load('yuyu/RemoteDesktopStrings.ets'), DesktopChoices, DesktopViewState, RemoteDesktopViewer,
    connection, HOST_NETWORK_COST_KEY: networkCostKey,
    AppStorage: { get: key => key === networkCostKey ? network.cost : undefined },
    desktopChange: () => 0,
    relayRegions: { stunServers: () => [] }, createMediaPeer: createMediaPeer ?? assert.fail,
    DesktopSound: class { supported() { return false; } },
    RemoteDesktopVideoController: videoController ?? class {
      resetDisplay(presented) { this.presented = presented; }
      submit(frame) { if (frame.kind === 'key') this.presented?.(); }
      decoderQueueDepth() { return 0; }
      close() {}
    },
    emptyRelaySnapshot: () => ({ relayOn: false }), emptySecuritySnapshot: () => ({ locked: false, loaded: true }),
    loadStoredBooleanPref: (_, fallback) => fallback, loadStoredNumberPref: (_, fallback) => fallback,
    resolveProtectedPalette: () => ({}), supportsVoiceInput: () => true, hilog: { info() {} },
    systemDateTime: { getUptime: now ?? (() => 1234), TimeType: {} }, $r: name => name,
  });
  const store = {
    hostOnline: () => false, onHostConnectionChange: () => () => {},
    overviewResolutionScope: () => 'paired-desktop',
    hostById: () => ({ name: 'Desktop' }), hostPlugins: () => [],
    desktopConnection: () => ({
      link: {
        hostId, route: 'direct', features: [kit.DATA_LANE_FEATURE, kit.REMOTE_DESKTOP_REPLACES],
        async request(method) {
          assert.equal(method, 'remoteDesktop.status');
          return { supported: true, installed: true, enabled: true, permissionsReady: true };
        },
      },
      options: { host: { id: hostId } }, allowed: () => true, observe: () => () => {}, dispose() {},
    }),
  };
  const stage = open(DesktopStage, { choices, reconnect, store, hostId, language: 'en', palette: {}, phone: true });
  t.after(() => {
    stage.aboutToDisappear();
    reconnect.stop();
    for (const line of lines) { line.phone.close(); line.host.close(); }
  });

  async function picture() {
    await setImmediate();
    const line = lines.at(-1);
    assert.equal(line.meta.media, true);
    await line.control.write(kit.encodeRemoteDesktopControlMessage({
      type: 'session.ready', viewerId: line.meta.viewerId, mode: 'control', codec: 'h264',
      activeDisplayIndex: 0, displays: [{ index: 0 }], capabilities: ['video.rate'],
    }));
    for (const [kind, seq, payload] of [['config', 1, avcConfig], ['key', 2, Uint8Array.of(1)]]) {
      await line.video.write(kit.encodeRemoteDesktopVideoFrame({
        kind, seq, payload, displayIndex: 0, width: 640, height: 480, timestampUs: seq * 1000,
        cursorIncluded: false, hardwareEncoded: true,
      }));
    }
    await setImmediate();
    if (videoController) t.mock.timers.tick(16);
    assert.equal(stage.info.phase, 'live');
    return line;
  }

  function visibility(foreground, locked = false) {
    stage.foreground = foreground;
    stage.security.locked = locked;
    stage.checkVisibility();
    t.mock.timers.tick(1);
    t.mock.timers.tick(1);
  }
  return {
    stage, lines, network, picture, visibility, sink: () => clientOpen.mock.calls.at(-1).arguments[2],
    panel() { stage.Panel(); return panel; },
  };
}

test('the media route uses the existing P2P label and restores the direct route on fallback', async t => {
  const f = desktop(t);
  await f.picture();
  const direct = f.stage.route();
  assert.ok(direct && direct !== 'P2P');
  const sink = f.sink();
  assert.equal(typeof sink.media.create, 'function');
  assert.equal(sink.media.metered(), false);
  f.network.cost = 'metered';
  assert.equal(sink.media.metered(), true);
  sink.onMedia(true);
  assert.equal(f.stage.info.media, true);
  assert.equal(f.stage.route(), 'P2P');
  const samples = t.mock.method(kit.RemoteDesktopBinarySession.prototype, 'decoded');
  f.stage.video.onDecoded(15, 6);
  assert.deepEqual(samples.mock.calls[0].arguments, [15, 6]);
  sink.onMedia(false);
  assert.equal(f.stage.video.onDecoded, undefined);
  assert.equal(f.stage.info.media, false);
  assert.equal(f.stage.route(), direct);
});

test('Auto rechecks metering on the same Wi-Fi before using video, even with a stale network event', async t => {
  let metered = false;
  const f = desktop(t, 'free', {
    connection: {
      getDefaultNetSync: () => ({ netId: 7 }),
      getNetCapabilitiesSync: () => ({ bearerTypes: [1] }),
      NetBearType: { BEARER_WIFI: 1 },
      isDefaultNetMeteredSync: () => metered,
    },
    beforeActivate() { metered = true; },
  });
  const first = await f.picture();
  assert.equal(first.videos.length, 2);
  assert.equal(first.videos[0].closed, true);
  assert.equal(first.meta.maxBitrateBps, 4000000);
  assert.equal(f.lines.length, 1);
  f.network.cost = 'metered';
  metered = false;
  f.stage.viewer.setQuality('auto');
  await setImmediate();
  assert.equal(first.videos.length, 3);
  assert.ok(!('maxBitrateBps' in first.meta));
  assert.equal(first.control.closed, false);
});

test('background closes the viewer, foreground opens video first and rechecks the cost for auto quality', async t => {
  const f = desktop(t);
  const first = await f.picture();
  assert.ok(!('maxBitrateBps' in first.meta));
  const old = f.sink();
  old.onMedia(true);
  f.visibility(false);
  assert.equal(f.stage.info.phase, 'stopped');
  assert.equal(first.phone.activeCount, 0);
  assert.equal(f.stage.info.media, false);
  f.network.cost = 'metered';
  f.visibility(true);
  const next = await f.picture();
  assert.equal(f.lines.length, 2);
  assert.notEqual(first.meta.viewerId, next.meta.viewerId);
  assert.equal(next.meta.maxBitrateBps, 4000000);
  old.onMedia(true);
  assert.equal(f.stage.info.media, false);
  assert.notEqual(f.stage.route(), 'P2P');
  f.sink().onMedia(true);
  assert.equal(f.stage.route(), 'P2P');
});

for (const early of [0, 1]) {
  test('only early frames for the confirmed display start media probes, early index ' + early, async t => {
    const f = desktop(t);
    await setImmediate();
    const [line] = f.lines;
    const probes = () => line.controls.filter(m => m.type === 'session.ping' && m.id < 0);
    async function picture(displayIndex, seq) {
      for (const [kind, payload] of [['config', avcConfig], ['key', Uint8Array.of(1)]]) {
        await line.video.write(kit.encodeRemoteDesktopVideoFrame({
          kind, seq, displayIndex, width: 640, height: 480, timestampUs: seq * 1000,
          cursorIncluded: false, hardwareEncoded: true, payload,
        }));
        seq++;
      }
    }
    await picture(early, 1);
    assert.deepEqual(line.controls.filter(m => m.type === 'video.ack').map(m => m.seq), [1, 2]);
    assert.equal(probes().length, 0);
    await line.control.write(kit.encodeRemoteDesktopControlMessage({
      type: 'session.ready', viewerId: line.meta.viewerId, mode: 'control', codec: 'h264',
      activeDisplayIndex: 0, displays: [{ index: 0 }, { index: 1 }], capabilities: ['video.rate'],
    }));
    if (early === 1) {
      assert.equal(f.stage.info.hasPicture, false);
      assert.equal(probes().length, 0);
      await picture(0, 3);
    }
    assert.equal(f.stage.info.hasPicture, true);
    assert.equal(probes().length, 1);
    assert.equal(line.phone.activeCount, 2);
  });
}

test('the panel can switch to the only remaining screen while video waits for confirmation', async t => {
  const f = desktop(t);
  const line = await f.picture();
  await line.control.write(kit.encodeRemoteDesktopControlMessage({
    type: 'displays.changed', activeDisplayIndex: 0, displays: [{ index: 1 }],
  }));
  const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', {
    ...kit, ...layout, ...rdStrings, ...load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings }),
  });
  f.stage.openPanel();
  const panel = open(RemoteDesktopPanel, f.panel());
  assert.equal(panel.live, false);
  const button = controls(panel).find(item => item.label.includes('Switch display'));
  assert.ok(button, 'the remaining screen should be selectable');
  button.press();
  await setImmediate();
  assert.deepEqual(line.controls.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [1]);
  assert.equal(f.panel().canSwitch, false);
  assert.equal(line.videos.length, 1);
  assert.equal(line.control.closed, false);
});

test('a nonempty list without an active screen before activation still has a deadline', async t => {
  const f = desktop(t, 'free', { beforeActivate: async line => {
    await line.control.write(kit.encodeRemoteDesktopControlMessage({
      type: 'session.ready', viewerId: line.meta.viewerId, mode: 'control', codec: 'h264',
      activeDisplayIndex: 1, displays: [{ index: 0 }], capabilities: ['video.rate'],
    }));
  } });
  await setImmediate();
  assert.equal(f.lines[0].video.closed, true);
  t.mock.timers.tick(15000);
  assert.equal(f.stage.info.issue, 'timeout');
  assert.equal(f.stage.info.phase, 'stopped');
});

test('a loss queued before activation retires video until a valid active screen returns', async t => {
  const f = desktop(t, 'free', { beforeActivate: async line => {
    await line.control.write(kit.encodeRemoteDesktopControlMessage({
      type: 'session.ready', viewerId: line.meta.viewerId, mode: 'control', codec: 'h264',
      activeDisplayIndex: 0, displays: [{ index: 0 }], capabilities: ['video.rate'],
    }));
    await line.control.write(kit.encodeRemoteDesktopControlMessage({ type: 'notice', code: 'no_active_display' }));
  } });
  await setImmediate();
  const [line] = f.lines;
  assert.equal(line.video.closed, true);
  t.mock.timers.tick(16000);
  assert.equal(line.control.closed, false);
  assert.equal(line.phone.activeCount, 1);
  await line.control.write(kit.encodeRemoteDesktopControlMessage({
    type: 'displays.changed', activeDisplayIndex: 0, displays: [{ index: 0 }],
  }));
  await setImmediate();
  assert.equal(line.videos.length, 2);
  assert.equal(line.phone.activeCount, 2);
  await f.picture();
  assert.equal(line.videos.length, 2);
});

for (const limit of ['frames', 'bytes']) {
  test('a stalled media decoder falls back once at the ' + limit + ' limit and keeps the last draw', async t => {
    const sdp = ['v=0', 'o=- 1 2 IN IP4 192.0.2.1', 's=-', 't=0 0',
      'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:v', 'a=rtpmap:96 H264/90000', ''].join('\r\n');
    let now = 1000, receive, closed = 0, stopped = 0, count = 0, bytes = 0;
    const reliable = [];
    const { RemoteDesktopVideoController } = load('components/RemoteDesktopVideoSurface.ets', {
      ...kit, XComponentController: class {},
      createDecoder: () => ({
        submit(kind, w, h, time, data, seq) {
          if (seq === undefined) reliable.push(time);
          else if (seq > 3) {
            bytes += data.length;
            if (++count > 64 || bytes > 8 * 1024 * 1024) return 'overflow';
          }
          return true;
        },
        poll: () => ({ depth: count, width: 640, height: 480, rendered: 1, completed: 1 }),
        close() { stopped++; },
      }),
    });
    const f = desktop(t, 'free', {
      videoController: RemoteDesktopVideoController, now: () => now,
      createMediaPeer(_, onEvent) {
        receive = onEvent;
        return {
          openMedia: () => true, answer: () => true, sendSide: () => true,
          offer() { receive({ type: 'offer', text: sdp }); return true; },
          close() { closed++; },
        };
      },
    });
    const output = [];
    const controller = f.stage.video;
    controller.bindOutput((w, h) => output.push([w, h]));
    controller.onSurfaceCreated('1');
    const line = await f.picture();
    for (let i = 0; i < 3; i++) {
      if (i) t.mock.timers.tick(200);
      const ping = line.controls.findLast(m => m.type === 'session.ping' && m.id < 0);
      now += 25;
      await line.control.write(kit.encodeRemoteDesktopControlMessage({ type: 'session.pong', id: ping.id }));
    }
    await setImmediate();
    await line.media.write(kit.encodeRemoteDesktopControlMessage({ type: 'media.answer', sdp }));
    receive({ type: 'mediaOpen' });
    const frame = (kind, seq, payload = Uint8Array.of(1)) => kit.encodeRemoteDesktopVideoFrame({
      kind, seq, payload, displayIndex: 0, width: 640, height: 480, timestampUs: seq * 1000,
      cursorIncluded: false, hardwareEncoded: true,
    });
    receive({ type: 'picture', data: frame('key', 3) });
    t.mock.timers.tick(16);
    const drawn = output.slice();
    assert.deepEqual(drawn.at(-1), [640, 480]);
    const key = { kind: 'key', code: 'ShiftLeft', action: 'down' };
    f.stage.viewer.input(key);
    const bound = limit === 'frames' ? 64 : 2;
    const data = new Uint8Array(limit === 'frames' ? 1 : 4 * 1024 * 1024);
    for (let i = 0; i < bound; i++) receive({ type: 'picture', data: frame('delta', 4 + i, data) });
    assert.equal(count, bound);
    assert.equal(f.stage.info.media, true);
    receive({ type: 'picture', data: frame('delta', 4 + bound) });
    assert.equal(f.stage.info.media, false);
    receive({ type: 'failed', text: 'overflow' });
    receive({ type: 'picture', data: frame('key', 999) });
    f.stage.viewer.input({ ...key, action: 'up' });
    await setImmediate();
    assert.deepEqual([closed, stopped, controller.decoderQueueDepth()], [1, 1, 0]);
    assert.equal(f.stage.info.hasPicture, true);
    assert.deepEqual(output, drawn);
    assert.equal(line.media.closed, true);
    assert.equal(line.phone.activeCount, 2);
    assert.equal(line.control.closed, false);
    assert.equal(line.video.closed, false);
    assert.deepEqual(line.controls.filter(m => m.type === 'input').map(m => m.event.action), ['down', 'up']);
    assert.equal(line.controls.filter(m => m.type === 'video.requestKeyframe').length, 1);
    await line.video.write(frame('delta', 100));
    await line.video.write(frame('key', 101));
    assert.deepEqual(reliable, [1000, 2000]);
    await line.video.write(frame('config', 102, avcConfig));
    await line.video.write(frame('key', 103));
    assert.deepEqual(reliable, [1000, 2000, 102000, 103000]);
  });
}

test('metered Auto is explicit on the next connection without reopening media on the first tap', async t => {
  const f = desktop(t, 'metered');
  const first = await f.picture();
  assert.equal(Object.hasOwn(first.controlMeta, 'quality'), false);
  assert.equal(first.meta.maxBitrateBps, 4000000);
  assert.equal(f.panel().quality, undefined);
  f.panel().onQuality('auto');
  f.panel().onQuality('auto');
  await setImmediate();
  assert.deepEqual(first.controls.filter(m => m.type === 'session.setQuality').map(m => m.quality), ['auto']);
  assert.equal(first.videos.length, 1);
  assert.equal(f.lines.length, 1);
  f.visibility(false);
  f.visibility(true);
  const next = await f.picture();
  assert.equal(next.controlMeta.quality, 'auto');
  assert.equal(next.meta.maxBitrateBps, 4000000);
  assert.equal(f.panel().quality, 'auto');
  assert.equal(f.lines.length, 2);
  assert.equal(next.videos.length, 1);
  assert.ok(!next.controls.some(m => m.type === 'session.setQuality' || m.type === 'session.takeOver'));
});

test('a metered quality switch replaces video only when its bitrate ceiling changes', async t => {
  const f = desktop(t, 'metered');
  const line = await f.picture();
  const control = line.control;
  const viewer = f.stage.viewer;
  f.stage.ime = true;
  viewer.setQuality('native');
  await setImmediate();
  assert.equal(line.videos.length, 2);
  assert.ok(!('maxBitrateBps' in line.meta));
  viewer.setQuality('crisp');
  await setImmediate();
  assert.equal(line.videos.length, 2);
  viewer.setQuality('auto');
  await setImmediate();
  assert.equal(line.meta.maxBitrateBps, 4000000);
  assert.equal(line.videos.length, 3);
  assert.equal(line.phone.activeCount, 2);
  assert.equal(f.lines.length, 1);
  assert.equal(f.stage.viewer, viewer);
  assert.equal(line.control, control);
  assert.equal(control.closed, false);
  assert.equal(f.stage.ime, true);
});

test('app lock closes both streams and unlock reopens once, manual qualities remain uncapped', async t => {
  const f = desktop(t, 'metered');
  let line = await f.picture();
  assert.equal(line.meta.maxBitrateBps, 4000000);
  for (const quality of ['crisp', 'native']) {
    f.stage.viewer.setQuality(quality);
    await setImmediate();
    f.sink().onMedia(true);
    const count = f.lines.length;
    f.visibility(true, true);
    assert.equal(f.stage.info.phase, 'stopped');
    assert.equal(f.stage.info.media, false);
    assert.equal(line.phone.activeCount, 0);
    f.visibility(true);
    f.visibility(true); // Repeated visibility notifications still resume just once.
    line = await f.picture();
    assert.equal(f.lines.length, count + 1);
    assert.equal(f.stage.info.quality, quality);
    assert.ok(!('maxBitrateBps' in line.meta));
    assert.equal(f.stage.info.media, false);
  }
});
