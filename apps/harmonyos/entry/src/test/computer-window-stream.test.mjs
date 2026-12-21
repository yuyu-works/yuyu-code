import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMPUTER_LIVE_FEATURE,
  DATA_LANE_FEATURE,
  DataLaneFailure,
  StreamMux,
  utf8Decode,
  utf8Encode,
} from '@yuyu/kit';
import { ComputerWindowStream } from '../main/ets/state/ComputerWindowStream.ts';
import {
  computerLiveDiagnosticsLines,
  computerLiveReasonText,
  computerLiveRouteLabel,
  computerLiveUiStrings,
} from '../main/ets/yuyu/YuyuComputerLiveText.ts';

const EPOCH_1 = '11111111-1111-4111-8111-111111111111';
const VIEWER_1 = '33333333-3333-4333-8333-333333333333';
const CONTROL_1 = '44444444-4444-4444-8444-444444444444';

function makeMinimalJpeg(width, height) {
  const segLen = 11;
  return Uint8Array.of(
    0xff, 0xd8,
    0xff, 0xc0,
    (segLen >> 8) & 0xff, segLen & 0xff,
    8,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    1,
    1, 0x11, 0,
    0xff, 0xd9,
  );
}

function encodeRecord(headerObj, payload) {
  const json = utf8Encode(JSON.stringify(headerObj));
  const out = new Uint8Array(4 + json.length + (payload ? payload.length : 0));
  out[0] = (json.length >>> 24) & 0xff;
  out[1] = (json.length >>> 16) & 0xff;
  out[2] = (json.length >>> 8) & 0xff;
  out[3] = json.length & 0xff;
  out.set(json, 4);
  if (payload) out.set(payload, 4 + json.length);
  return out;
}

function decodeCommand(bytes) {
  const len = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return JSON.parse(utf8Decode(bytes.subarray(4, 4 + len)));
}

function createHarness(opts = {}) {
  let online = opts.online ?? true;
  let visible = opts.visible ?? true;
  let features = opts.features ?? [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE];
  let now = 1000;
  const states = [];
  const sentCommands = [];
  const released = [];
  let subscribed = 0;
  let renewed = 0;
  let unsubscribed = 0;
  let confirmedShowing = 0;
  let statusHandler = null;
  let disconnectHandler = null;
  let activeRequestId = '';
  let hostStream = null;
  let clientMux = null;
  let hostMux = null;
  let lastConsent = null;

  const openLane = opts.openLane ?? (async (_options, viewerId, req) => {
    lastConsent = req?.consent ?? null;
    if (opts.askConsent) {
      const ok = await req.consent(opts.askConsent);
      if (!ok) {
        throw new DataLaneFailure('unreachable', { kind: 'unsupported' }, 'declined', opts.askConsent, 1);
      }
    }
    clientMux = new StreamMux({
      role: 'initiator',
      transport: { async send(f) { hostMux.receive(f); } },
    });
    hostMux = new StreamMux({
      role: 'responder',
      transport: { async send(f) { clientMux.receive(f); } },
      onIncoming({ accept }) {
        hostStream = accept();
        hostStream.onData((chunk) => {
          sentCommands.push(decodeCommand(chunk));
          hostStream.consume(chunk.length);
        });
      },
    });
    const stream = await clientMux.openStream({ kind: 'core', service: 'computer-live' }, { meta: { v: 1, viewerId } });
    return {
      lane: {
        route: opts.route ?? 'direct',
        nodeName: opts.nodeName ?? '',
        close() { clientMux.close(); hostMux.close(); },
      },
      stream,
    };
  });

  const streamCtrl = new ComputerWindowStream({
    host: {
      isOnline: () => online,
      isVisible: () => visible,
      welcomeFeatures: () => features,
      confirmShowing: async () => { confirmedShowing++; return opts.confirmShowing ?? true; },
      connect(requestId, onStatus, onDisconnect) {
        activeRequestId = requestId;
        statusHandler = onStatus;
        disconnectHandler = onDisconnect;
        return {
          features,
          isOfficialRelay: opts.isOfficialRelay ?? false,
          options: {},
          async subscribe() { subscribed++; },
          async renew() { renewed++; },
          unsubscribe() { unsubscribed++; },
          dispose() {},
        };
      },
    },
    language: () => opts.language ?? 'zh-CN',
    decodeFrame: opts.decodeFrame ?? (async (frame) => ({ id: `img-${frame.seq}`, w: frame.width, h: frame.height })),
    releaseImage: (img) => { released.push(img.id); },
    onState: (s) => { states.push(s); },
    nowMs: () => now,
    openLane,
    renewMs: opts.renewMs ?? 60_000,
    statusTimeoutMs: opts.statusTimeoutMs ?? 12_000,
    deadlineMs: opts.deadlineMs ?? 60_000,
    staleMs: opts.staleMs ?? 10_000,
    closeGraceMs: opts.closeGraceMs ?? 40,
  });

  return {
    ctrl: streamCtrl,
    states,
    sentCommands,
    released,
    setNow(v) { now = v; },
    setOnline(v) { online = v; },
    setVisible(v) { visible = v; },
    setFeatures(v) { features = v; },
    get counts() { return { subscribed, renewed, unsubscribed, confirmedShowing }; },
    get requestId() { return activeRequestId; },
    get hostStream() { return hostStream; },
    get lastConsent() { return lastConsent; },
    emitStatus(patch) {
      statusHandler?.({
        requestId: activeRequestId,
        viewerId: VIEWER_1,
        state: 'ready',
        retryable: true,
        actions: ['click', 'type'],
        rev: 1,
        ...patch,
      });
    },
    disconnect() { disconnectHandler?.(); },
  };
}

test('older host without computer-live-v1 stops immediately with update_host and never subscribes', () => {
  const h = createHarness({ features: [DATA_LANE_FEATURE] });
  h.ctrl.start();
  assert.equal(h.counts.subscribed, 0);
  assert.equal(h.counts.confirmedShowing, 0);
  assert.equal(h.ctrl.currentState.olderHost, true);
  assert.equal(h.ctrl.currentState.failed, true);
  assert.equal(h.ctrl.currentState.reason, 'update_host');
  assert.equal(h.ctrl.currentState.retryable, false);
});

test('full ComputerWindowStream flow: confirmShowing -> subscribe -> frame -> ack -> takeOver -> click -> type -> release', async t => {
  const h = createHarness();
  t.after(() => h.ctrl.stop());
  h.ctrl.start();
  for (let i = 0; i < 20 && h.counts.subscribed === 0; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.counts.confirmedShowing, 1);
  assert.equal(h.counts.subscribed, 1);

  h.emitStatus({ state: 'ready', rev: 1 });
  for (let i = 0; i < 40 && !h.ctrl.currentState.connected; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(h.hostStream);
  assert.equal(h.ctrl.currentState.connected, true);
  assert.equal(h.ctrl.currentState.route, 'direct');

  h.emitStatus({ state: 'streaming', rev: 2 });
  const jpeg = makeMinimalJpeg(640, 360);
  await h.hostStream.write(encodeRecord({
    type: 'frame', rev: 2, epoch: EPOCH_1, seq: 1, width: 640, height: 360, mime: 'image/jpeg', bytes: jpeg.length,
  }, jpeg));
  for (let i = 0; i < 40 && !h.ctrl.currentState.image; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.ctrl.currentState.image.id, 'img-1');
  assert.equal(h.ctrl.currentState.canTakeOver, false);

  // Ack only after UI displays frame 1.
  h.ctrl.displayed(1, h.requestId);
  for (let i = 0; i < 40 && h.sentCommands.length < 1; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(h.sentCommands[0], { type: 'ack', epoch: EPOCH_1, seq: 1 });
  assert.equal(h.ctrl.currentState.canTakeOver, true);

  // Take over -> host grants rev 3 + sends frame 2 -> ack -> click & type.
  assert.equal(h.ctrl.takeOver(), true);
  for (let i = 0; i < 40 && h.sentCommands.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.sentCommands[1].type, 'takeOver');

  await h.hostStream.write(encodeRecord({ type: 'result', id: 1, ok: true, controlId: CONTROL_1, rev: 3 }));
  h.emitStatus({ state: 'streaming', rev: 3 });
  await h.hostStream.write(encodeRecord({
    type: 'frame', rev: 3, epoch: EPOCH_1, seq: 2, width: 640, height: 360, mime: 'image/jpeg', bytes: jpeg.length,
  }, jpeg));
  for (let i = 0; i < 40 && h.ctrl.currentState.image?.id !== 'img-2'; i++) await new Promise(r => setTimeout(r, 5));
  h.ctrl.displayed(2, h.requestId);
  assert.equal(h.ctrl.currentState.canClick, true);
  assert.equal(h.ctrl.currentState.canType, true);

  assert.equal(h.ctrl.click(2, 0.4, 0.6), true);
  for (let i = 0; i < 40 && h.sentCommands.length < 4; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(h.sentCommands[3], {
    type: 'click', epoch: EPOCH_1, seq: 2, id: 2, controlId: CONTROL_1, u: 0.4, v: 0.6,
  });

  // 10s stale guard blocks input and triggers refresh.
  await h.hostStream.write(encodeRecord({ type: 'result', id: 2, ok: true }));
  await h.hostStream.write(encodeRecord({
    type: 'frame', rev: 3, epoch: EPOCH_1, seq: 3, width: 640, height: 360, mime: 'image/jpeg', bytes: jpeg.length,
  }, jpeg));
  for (let i = 0; i < 40 && h.ctrl.currentState.image?.id !== 'img-3'; i++) await new Promise(r => setTimeout(r, 5));
  h.ctrl.displayed(3, h.requestId);
  h.setNow(12_500);
  assert.equal(h.ctrl.type('late'), false);
  assert.equal(h.ctrl.currentState.stale, true);
  for (let i = 0; i < 40 && !h.sentCommands.some(c => c.type === 'refresh'); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(h.sentCommands.some(c => c.type === 'refresh'));

  // beginRelease revokes control immediately and rollback callback fails with not_controller.
  const onFail = h.ctrl.beginRelease();
  assert.equal(h.ctrl.currentState.hasControl, false);
  onFail();
  assert.equal(h.ctrl.currentState.reason, 'not_controller');
});

test('single-worker bounded decode drops & releases superseded late decode result (PR #455 parity)', async t => {
  let concurrent = 0;
  let maxConcurrent = 0;
  const resolvers = new Map();
  const h = createHarness({
    decodeFrame: (frame) => new Promise((resolve) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      resolvers.set(frame.seq, (img) => {
        concurrent--;
        resolve(img);
      });
    }),
  });
  t.after(() => h.ctrl.stop());
  h.ctrl.start();
  for (let i = 0; i < 20 && h.counts.subscribed === 0; i++) await new Promise(r => setTimeout(r, 5));
  h.emitStatus({ state: 'ready', rev: 1 });
  for (let i = 0; i < 40 && !h.ctrl.currentState.connected; i++) await new Promise(r => setTimeout(r, 5));
  h.emitStatus({ state: 'streaming', rev: 2 });

  const jpeg = makeMinimalJpeg(320, 240);
  await h.hostStream.write(encodeRecord({
    type: 'frame', rev: 2, epoch: EPOCH_1, seq: 1, width: 320, height: 240, mime: 'image/jpeg', bytes: jpeg.length,
  }, jpeg));
  for (let i = 0; i < 40 && !resolvers.has(1); i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(resolvers.has(1), true);

  // While frame 1 is still decoding, rev bumps to 3 and frame 2 arrives.
  h.emitStatus({ state: 'streaming', rev: 3 });
  await h.hostStream.write(encodeRecord({
    type: 'frame', rev: 3, epoch: EPOCH_1, seq: 2, width: 320, height: 240, mime: 'image/jpeg', bytes: jpeg.length,
  }, jpeg));
  await new Promise(r => setTimeout(r, 15));
  // Frame 2 must NOT start decoding concurrently while frame 1 is still in flight.
  assert.equal(maxConcurrent, 1);
  assert.equal(resolvers.has(2), false);

  // Finish frame 1 late -> must be discarded & released, then worker picks up frame 2.
  resolvers.get(1)({ id: 'late-1' });
  for (let i = 0; i < 40 && !resolvers.has(2); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(h.released.includes('late-1'));
  assert.equal(h.ctrl.currentState.image, undefined);

  resolvers.get(2)({ id: 'fresh-2' });
  for (let i = 0; i < 40 && h.ctrl.currentState.image?.id !== 'fresh-2'; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(maxConcurrent, 1);
  assert.equal(h.ctrl.currentState.image.id, 'fresh-2');
});

test('declining sponsored node consent stops cleanly with relay_declined', async t => {
  const h = createHarness({ askConsent: 'Sponsor Tokyo', isOfficialRelay: true });
  t.after(() => h.ctrl.stop());
  h.ctrl.start();
  for (let i = 0; i < 20 && h.counts.subscribed === 0; i++) await new Promise(r => setTimeout(r, 5));
  h.emitStatus({ state: 'ready', rev: 1 });
  for (let i = 0; i < 40 && h.ctrl.currentState.pendingNodeName !== 'Sponsor Tokyo'; i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(h.ctrl.currentState.pendingNodeName, 'Sponsor Tokyo');
  h.ctrl.resolveNode(false);
  for (let i = 0; i < 40 && !h.ctrl.currentState.failed; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.ctrl.currentState.reason, 'relay_declined');
  assert.equal(h.ctrl.currentState.pendingNodeName, '');
});

test('YuyuComputerLiveText covers all 35 protocol reasons + relay_declined + stages + diagnostics in zh-CN and en', () => {
  const allReasons = [
    'host_timeout', 'no_window', 'idle', 'frame_timeout', 'relay_declined', 'relay_restricted',
    'policy', 'no_rd_node', 'signed-out', 'account_mismatch', 'busy', 'account-limit',
    'update_host', 'update_viewer', 'host_offline', 'disabled', 'remote_disabled',
    'approval_pending', 'forbidden', 'screen_recording', 'accessibility', 'permission_unknown',
    'minimized', 'not_visible', 'window_gone', 'locked', 'screen_only', 'remote_target',
    'capture_unsupported', 'capture_failed', 'frame_too_large', 'control_busy', 'not_controller',
    'stale_frame', 'focus_lost', 'input_unsupported', 'unknown',
  ];
  for (const reason of allReasons) {
    const en = computerLiveReasonText(reason, undefined, false, false, 'en');
    const zh = computerLiveReasonText(reason, undefined, false, false, 'zh-CN');
    assert.ok(en.length > 0 && !/kettu/i.test(en), `EN issue for ${reason}: ${en}`);
    assert.match(zh, /[\u4e00-\u9fff]/, `missing ZH for ${reason}: ${zh}`);
    assert.ok(!/kettu/i.test(zh), `ZH branding leak for ${reason}: ${zh}`);
  }
  // input_unsupported differs when controlling vs view-only.
  assert.notEqual(
    computerLiveReasonText('input_unsupported', undefined, true, true, 'zh-CN'),
    computerLiveReasonText('input_unsupported', undefined, true, false, 'zh-CN'),
  );
  // Stages and route badges.
  for (const stage of [undefined, 'direct', 'p2p', 'ownRelay', 'rdRelay']) {
    assert.match(computerLiveReasonText(undefined, stage, false, false, 'zh-CN'), /[\u4e00-\u9fff]/);
    assert.ok(computerLiveReasonText(undefined, stage, false, false, 'en').length > 0);
  }
  assert.equal(computerLiveRouteLabel('direct', 'zh-CN'), '直连');
  assert.equal(computerLiveRouteLabel('rdRelay', 'en'), 'Sponsored node');
  assert.equal(computerLiveUiStrings('zh-CN').retry, '重试');
  assert.equal(computerLiveUiStrings('en').retry, 'Retry');

  const diag = computerLiveDiagnosticsLines(
    new DataLaneFailure('cellular', { kind: 'negotiation', reason: 'no_stun' }, 'declined', 'Node X', 2),
    'zh-CN',
  );
  assert.equal(diag.length, 3);
  for (const line of diag) assert.match(line, /[\u4e00-\u9fff]/);
});
