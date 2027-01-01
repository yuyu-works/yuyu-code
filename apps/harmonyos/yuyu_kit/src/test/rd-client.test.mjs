import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RemoteDesktopBinarySession, RemoteDesktopClient, RemoteDesktopControlDecoder, RemoteDesktopDisabled,
  RemoteDesktopKeyTracker, StreamMux, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
  harmonyKeyCodeToW3C, sanitizeRemoteDesktopInputEvent, pluginSupportsRemoteDesktopInputReleaseAll,
  currentCryptoPrimitives, encodeBase64Url, DataLaneFailure, CancelController,
} from '../main/ets/index.ts';

const config = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);
function video(kind, seq, displayIndex = 0, payload = kind === 'config' ? config : Uint8Array.of(1)) {
  return encodeRemoteDesktopVideoFrame({
    kind, seq, timestampUs: seq * 1000, displayIndex, width: 640, height: 480,
    cursorIncluded: false, hardwareEncoded: true, payload,
  });
}

async function pair(t, version = '1.1.1', rejectVideo = false, signal) {
  const opens = [], controls = [], frames = [], closed = [];
  const decoder = new RemoteDesktopControlDecoder();
  const state = { now: 5000, depth: 0 };
  const viewer = new StreamMux({ role: 'initiator', transport: { async send(frame) { host.receive(frame); } } });
  const host = new StreamMux({
    role: 'responder', transport: { async send(frame) { viewer.receive(frame); } },
    onIncoming({ open, accept, reject }) {
      opens.push(open);
      if (open.target.channel === 'rd/control') {
        state.control = accept();
        state.control.onData(chunk => {
          const result = decoder.push(chunk);
          assert.ok(result.ok);
          controls.push(...result.messages);
          state.control.consume(chunk.length);
        });
        void state.control.write(encodeRemoteDesktopControlMessage({
          type: 'session.ready', viewerId: open.meta.viewerId, activeDisplayIndex: 0, mode: 'control',
        }));
      } else if (rejectVideo) reject({ code: 'busy', message: 'Unavailable' });
      else state.video = accept();
    },
  });
  t.after(() => { viewer.close(); host.close(); });
  const pending = RemoteDesktopBinarySession.attach(viewer, { mode: 'control' }, {
    nowUs: () => state.now, decoderQueueDepth: () => state.depth, pluginVersion: version,
    onControl() {}, onVideo(frame) { frames.push(frame); }, onClose(error) { closed.push(error); },
  }, signal);
  if (rejectVideo) {
    await assert.rejects(pending, /Unavailable/);
    assert.ok(viewer.closed);
    assert.equal(viewer.activeCount, 0);
    assert.equal(closed.length, 1);
    return;
  }
  return { session: await pending, state, opens, controls, frames, closed, viewer };
}

test('control and video share the viewer, return credit per chunk, and acknowledge before decode', async t => {
  const { session, opens, state, controls, frames, closed, viewer } = await pair(t);
  assert.deepEqual(opens.map(o => [o.target.pluginId, o.target.channel, o.initWindow]), [
    ['sh.kettu.remote-desktop', 'rd/control', 262144], ['sh.kettu.remote-desktop', 'rd/video', 1048576],
  ]);
  assert.match(session.viewerId, /^rd_[0-9a-f]{16}$/);
  assert.deepEqual(opens.map(o => o.meta.viewerId), [session.viewerId, session.viewerId]);
  await state.video.write(video('config', 1));
  await state.video.write(video('key', 2, 0, new Uint8Array(2 * 1024 * 1024)));
  assert.deepEqual(frames.map(f => f.seq), [1, 2]);
  assert.deepEqual(controls[1], { type: 'video.ack', seq: 2, bytes: 2097176, recvAtUs: 5000 });
  session.decoded(2, 8);
  assert.deepEqual(controls[2], { type: 'video.ack', seq: 2, decodeMs: 8 });
  state.depth = 3;
  await state.video.write(video('delta', 3));
  assert.equal(controls.length, 3);
  state.depth = 1;
  session.decoderDrained();
  assert.equal(controls.at(-1).seq, 3);
  await state.control.end();
  assert.equal(closed.length, 1);
  assert.equal(viewer.closed, true);
});

test('replacement at the same index requires a fresh video configuration', async t => {
  const { state, frames } = await pair(t);
  const report = id => state.control.write(encodeRemoteDesktopControlMessage({
    type: 'displays.changed', activeDisplayIndex: 0, displays: [{ index: 0, id }],
  }));
  await report(0);
  await state.video.write(video('config', 1));
  await state.video.write(video('key', 2));
  await report(0);
  await state.video.write(video('delta', 3));
  await report(123);
  await state.video.write(video('key', 4));
  await state.video.write(video('config', 5));
  await state.video.write(video('key', 6));
  assert.deepEqual(frames.map(f => f.seq), [1, 2, 3, 5, 6]);
});

test('display changes require fresh configuration and ignore late frames from the old display', async t => {
  const { session, state, controls, frames } = await pair(t);
  await state.video.write(video('config', 1));
  await state.video.write(video('key', 2));
  await session.selectDisplay(1);
  await state.control.write(encodeRemoteDesktopControlMessage({ type: 'displays.changed', activeDisplayIndex: 1 }));
  await state.video.write(video('jpeg', 3, 0));
  await state.video.write(video('delta', 4, 1));
  await state.video.write(video('key', 5, 1));
  await state.video.write(video('config', 6, 1));
  await state.video.write(video('key', 7, 1));
  assert.deepEqual(frames.map(f => f.seq), [1, 2, 6, 7]);
  assert.equal(controls.filter(c => c.type === 'video.requestKeyframe').length, 1);
  await state.control.write(encodeRemoteDesktopControlMessage({ type: 'mode.changed', viewerId: 'other', mode: 'control' }));
  assert.ok(session.closed);
});

test('a failed video open disposes the control stream', async t => { await pair(t, '1.2.0', true); });

test('view-only releases held keys, including the old plugin fallback, then blocks input', async t => {
  for (const version of ['1.1.0', '1.1.1']) {
    const { session, controls } = await pair(t, version);
    await session.input({ kind: 'key', code: 'ShiftLeft', action: 'down' });
    await session.input({ kind: 'key', code: 'KeyA', action: 'down' });
    await session.setMode('view');
    if (version === '1.1.0') {
      assert.deepEqual(controls.slice(2, -1).map(c => [c.event.action, c.event.code]), [['up', 'KeyA'], ['up', 'ShiftLeft']]);
    } else assert.equal(controls[2].type, 'input.releaseAll');
    assert.equal(controls.at(-1).mode, 'view');
    await assert.rejects(session.input({ kind: 'text', text: 'hello' }), /view-only/);
    assert.equal(session.keys.size, 0);
    session.close();
  }
});

test('cancelling an established viewer stops both streams and closes the lane exactly once', async t => {
  const cancel = new CancelController();
  const { viewer, session, closed } = await pair(t, '1.1.1', false, cancel.signal);
  cancel.abort();
  assert.equal(viewer.closed, true);
  assert.equal(session.closed, true);
  session.close();
  assert.equal(closed.length, 1);
});

test('legacy open omits an unchosen quality before serialization and preserves explicit Auto', async () => {
  const calls = [];
  const client = new RemoteDesktopClient({
    route: 'direct', features: [],
    request: async (method, params) => { calls.push([method, params]); return {}; },
  });
  await client.openLegacy({ mode: 'control' });
  await client.openLegacy({ mode: 'control', quality: 'auto' });
  assert.deepEqual(calls.map(([method]) => method), ['remoteDesktop.open', 'remoteDesktop.open']);
  assert.equal(Object.hasOwn(calls[0][1], 'quality'), false);
  assert.equal(calls[1][1].quality, 'auto');
});

test('legacy input requires confirmed control of that viewer and stops on demotion or close', async () => {
  const calls = [];
  const client = new RemoteDesktopClient({
    route: 'direct', features: [],
    async request(method, params) {
      calls.push(method);
      if (method === 'remoteDesktop.open') return { viewerId: 'v', mode: 'view' };
      if (method === 'remoteDesktop.setMode') return { mode: params.mode };
      return {};
    },
  });
  const input = { kind: 'text', text: 'hello' };
  await client.openLegacy({ mode: 'view' });
  await assert.rejects(client.input('v', input), /view-only/);
  await client.setMode('v', 'control');
  await assert.rejects(client.input('other', input), /view-only/);
  await client.input('v', input);
  const lock = client.setMode('v', 'view');
  await assert.rejects(client.input('v', input), /view-only/);
  await lock;
  await client.setMode('v', 'control');
  await client.close('v');
  await assert.rejects(client.input('v', input), /view-only/);
  assert.equal(calls.filter(m => m === 'remoteDesktop.input').length, 1);
});

test('legacy RPC requires an unrestricted old host and rechecks each send', async () => {
  const calls = [];
  const link = { route: 'direct', features: [], async request(method) { calls.push(method); return {}; } };
  const client = new RemoteDesktopClient(link);
  await client.openLegacy({ mode: 'view' });
  link.route = 'ownRelay';
  await client.pause('v', true);
  for (const route of ['p2p', 'cloud', 'offline']) {
    link.route = route;
    await assert.rejects(client.openLegacy({ mode: 'view' }));
    await assert.rejects(client.input('v', { kind: 'text', text: 'sample' }));
  }
  link.route = 'direct';
  link.features = ['data-lane'];
  await assert.rejects(client.openLegacy({ mode: 'control' }));
  assert.deepEqual(calls, ['remoteDesktop.open', 'remoteDesktop.pause']);
});

test('only explicit disabled status replaces three-stage diagnostics, with no fallback RPC', async () => {
  const pair = await currentCryptoPrimitives().generateX25519KeyPair();
  const id = encodeBase64Url(pair.publicKey);
  const options = { host: { id, hostKey: id, addresses: [] }, controlFeatures: null };
  for (const status of [{ enabled: false }, { enabled: true }, {}, null]) {
    const calls = [];
    const client = new RemoteDesktopClient({ hostId: id, route: 'cloud', features: ['data-lane'],
      async request(method) { calls.push(method); return status; } });
    await assert.rejects(client.open(options, { mode: 'view' }, {}), status?.enabled === false ? RemoteDesktopDisabled : DataLaneFailure);
    assert.deepEqual(calls, ['remoteDesktop.status']);
  }
});

test('physical keys, composition, shortcut capture, repeat and reverse key releases match the desktop', () => {
  for (const [keyCode, code] of [[2000, 'Digit0'], [2017, 'KeyA'], [2042, 'KeyZ'], [2055, 'Backspace'],
    [2071, 'Delete'], [2076, 'MetaLeft'], [2101, 'F12'], [2827, 'F24'], [2119, 'NumpadEnter'], [18, undefined]]) {
    assert.equal(harmonyKeyCodeToW3C(keyCode), code);
  }
  const keys = new RemoteDesktopKeyTracker();
  const ctrl = { code: 'ControlLeft', ctrlKey: true };
  const opt = { mode: 'control', captureShortcuts: true };
  assert.deepEqual(keys.plan('down', ctrl, { mode: 'view' }).events, []);
  assert.deepEqual(keys.plan('down', { code: 'KeyA', isComposing: true }, opt).events, []);
  assert.deepEqual(keys.plan('down', ctrl, { mode: 'control' }).events, []);
  assert.equal(keys.plan('down', ctrl, opt).events.length, 1);
  assert.equal(keys.plan('down', ctrl, opt).events.length, 0);
  keys.plan('down', { code: 'KeyA', ctrlKey: true }, opt);
  assert.deepEqual(keys.releaseAll().map(e => e.code), ['KeyA', 'ControlLeft']);
  assert.deepEqual(keys.plan('up', ctrl, opt).events, []);
  assert.ok(!pluginSupportsRemoteDesktopInputReleaseAll('1.1.0'));
  assert.ok(pluginSupportsRemoteDesktopInputReleaseAll('1.1.1'));
  assert.ok(!pluginSupportsRemoteDesktopInputReleaseAll('unknown'));
});

test('the input envelope enforces byte limits and finite coordinates', () => {
  assert.ok(sanitizeRemoteDesktopInputEvent({ kind: 'text', text: '\u00e9'.repeat(2048) }));
  assert.equal(sanitizeRemoteDesktopInputEvent({ kind: 'text', text: '\u00e9'.repeat(2049) }), null);
  assert.equal(sanitizeRemoteDesktopInputEvent({ kind: 'wheel', deltaX: NaN, deltaY: 1 }), null);
  assert.equal(sanitizeRemoteDesktopInputEvent({ kind: 'mouseButton', action: 'up', button: 'left', x: 1 }), null);
  assert.deepEqual(sanitizeRemoteDesktopInputEvent({ kind: 'mouseMove', x: -1, y: 2 }), { kind: 'mouseMove', x: 0, y: 1 });
});

test('a click goes out with the count it has, and without one that is out of range', () => {
  for (const action of ['down', 'up', 'click']) {
    const click = { kind: 'mouseButton', button: 'left', action, x: 0.5, y: 0.5 };
    for (const clicks of [1, 2, 9]) {
      assert.deepEqual(sanitizeRemoteDesktopInputEvent({ ...click, clicks }), { ...click, clicks });
    }
    for (const clicks of [undefined, null, 0, 10, -1, 1.5, NaN, Infinity, '2', true, [2]]) {
      assert.deepEqual(sanitizeRemoteDesktopInputEvent({ ...click, clicks }), click);
    }
  }
});

test('only the desktop control stream offers clipboard sharing', async t => {
  const { opens } = await pair(t);
  assert.equal(opens[0].meta.clipboard, true);
  assert.equal(opens[1].meta.clipboard, undefined);
});

test('clipboard parts stop at the input gate when control ends', async t => {
  const { session, controls } = await pair(t);
  const part = { type: 'clipboard', id: 0, part: 0, parts: 1, text: 'paste', paste: true };
  await session.clipboard(part);
  await session.setMode('view');
  await assert.rejects(session.clipboard(part), /view-only/);
  assert.deepEqual(controls.filter(message => message.type === 'clipboard'), [part]);
});
