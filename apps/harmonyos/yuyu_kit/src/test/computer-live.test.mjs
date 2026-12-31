import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ClientDataLane,
  COMPUTER_LIVE_FEATURE,
  COMPUTER_LIVE_MAX_FRAME_BYTES,
  COMPUTER_LIVE_MAX_SIDE,
  COMPUTER_LIVE_MAX_TEXT_BYTES,
  ComputerLiveDecoder,
  ComputerLiveError,
  ComputerLiveViewer,
  computerLiveReasonCode,
  currentCryptoPrimitives,
  DATA_LANE_FEATURE,
  DataLaneFailure,
  DataLaneForbidden,
  DataLaneUnsupported,
  dataLaneFailureToComputerLiveReason,
  encodeBase64Url,
  EncryptedChannel,
  generateComputerLiveUuid,
  HostLink,
  LaneRequestError,
  mapWindowTapToNormalized,
  NoiseHandshake,
  parseComputerLiveStatus,
  RD_RELAY_FEATURE,
  StreamMux,
  utf8Decode,
  utf8Encode,
} from '../main/ets/index.ts';

const EPOCH_1 = '11111111-1111-4111-8111-111111111111';
const EPOCH_2 = '22222222-2222-4222-8222-222222222222';
const VIEWER_1 = '33333333-3333-4333-8333-333333333333';
const CONTROL_1 = '44444444-4444-4444-8444-444444444444';

function makeMinimalJpeg(width, height, marker = 0xc0) {
  // SOI + SOF0/SOF2 segment (11 bytes payload = 13 with length) + EOI
  const segLen = 11;
  return Uint8Array.of(
    0xff, 0xd8,
    0xff, marker,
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
  assert.ok(bytes && bytes.length > 4);
  const len = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  assert.equal(bytes.length, 4 + len);
  return JSON.parse(utf8Decode(bytes.subarray(4)));
}

test('ComputerLiveDecoder decodes chunked SOF0/SOF2 frames and result records', () => {
  const jpeg1 = makeMinimalJpeg(640, 360, 0xc0);
  const jpeg2 = makeMinimalJpeg(1280, 720, 0xc2);
  const stream = new Uint8Array([
    ...encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 360, mime: 'image/jpeg', bytes: jpeg1.length,
    }, jpeg1),
    ...encodeRecord({ type: 'result', id: 1, ok: true, controlId: CONTROL_1, rev: 2 }),
    ...encodeRecord({
      type: 'frame', rev: 2, epoch: EPOCH_1, seq: 2, width: 1280, height: 720, mime: 'image/jpeg', bytes: jpeg2.length,
    }, jpeg2),
  ]);

  const decoder = new ComputerLiveDecoder();
  const packets = [];
  for (let i = 0; i < stream.length; i += 7) {
    packets.push(...decoder.push(stream.subarray(i, Math.min(stream.length, i + 7))));
  }
  assert.equal(packets.length, 3);
  assert.equal(packets[0].kind, 'frame');
  assert.equal(packets[0].width, 640);
  assert.equal(packets[0].height, 360);
  assert.deepEqual(packets[0].jpeg, jpeg1);
  assert.deepEqual(packets[1], { kind: 'result', id: 1, ok: true, reason: undefined, controlId: CONTROL_1, rev: 2 });
  assert.equal(packets[2].kind, 'frame');
  assert.equal(packets[2].seq, 2);
  assert.equal(packets[2].width, 1280);
});

test('ComputerLiveDecoder rejects oversized/mismatched JPEG or malformed headers and permanently poisons decoder', () => {
  const jpeg = makeMinimalJpeg(640, 360);
  const badCases = [
    // Mismatched SOF dimensions
    encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 480, mime: 'image/jpeg', bytes: jpeg.length,
    }, jpeg),
    // Side > 1280
    encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: COMPUTER_LIVE_MAX_SIDE + 1, height: 360, mime: 'image/jpeg', bytes: jpeg.length,
    }, jpeg),
    // Bytes > 192KB
    encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 360, mime: 'image/jpeg', bytes: COMPUTER_LIVE_MAX_FRAME_BYTES + 1,
    }),
    // Wrong mime
    encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 360, mime: 'image/png', bytes: jpeg.length,
    }, jpeg),
    // Extra unknown field on frame
    encodeRecord({
      type: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 360, mime: 'image/jpeg', bytes: jpeg.length, extra: 1,
    }, jpeg),
    // Result with ok:true and reason
    encodeRecord({ type: 'result', id: 1, ok: true, reason: 'stale_frame' }),
    // Result with controlId but missing rev
    encodeRecord({ type: 'result', id: 1, ok: true, controlId: CONTROL_1 }),
    // Header length 0
    Uint8Array.of(0, 0, 0, 0),
    // Header length > 32KB
    Uint8Array.of(0, 0, 0x80, 0x01),
  ];

  for (const bad of badCases) {
    const decoder = new ComputerLiveDecoder();
    assert.throws(() => decoder.push(bad), ComputerLiveError);
    // Permanently poisoned even for a valid follow-up record.
    const good = encodeRecord({ type: 'result', id: 1, ok: true });
    assert.throws(() => decoder.push(good), ComputerLiveError);
  }
});

test('parseComputerLiveStatus validates protocol enum reasons, viewerId presence, and actions', () => {
  const valid = parseComputerLiveStatus({
    type: 'computer.live.status',
    requestId: 'req_1',
    viewerId: VIEWER_1,
    state: 'streaming',
    retryable: true,
    actions: ['type', 'click'],
    rev: 3,
  });
  assert.deepEqual(valid, {
    requestId: 'req_1',
    viewerId: VIEWER_1,
    state: 'streaming',
    reason: undefined,
    retryable: true,
    actions: ['click', 'type'],
    rev: 3,
  });

  // Terminal status may omit viewerId; unknown reason maps to 'unknown'.
  const terminal = parseComputerLiveStatus({
    type: 'computer.live.status',
    requestId: 'req-2',
    state: 'unavailable',
    reason: 'future_reason_code',
    retryable: false,
    rev: 1,
  });
  assert.equal(terminal?.reason, 'unknown');
  assert.equal(terminal?.viewerId, undefined);

  // Non-terminal without viewerId is rejected.
  assert.equal(parseComputerLiveStatus({
    type: 'computer.live.status',
    requestId: 'req-3',
    state: 'ready',
    retryable: true,
    rev: 1,
  }), null);
  // Unknown action is rejected.
  assert.equal(parseComputerLiveStatus({
    type: 'computer.live.status',
    requestId: 'req-4',
    viewerId: VIEWER_1,
    state: 'streaming',
    retryable: true,
    actions: ['scroll'],
    rev: 1,
  }), null);
});

test('ComputerLiveViewer enforces 1-in-flight backpressure, revision buffering, takeover grant, click/type limits', () => {
  const viewer = new ComputerLiveViewer('req-1');
  const jpeg = makeMinimalJpeg(640, 360);
  const frame1 = { kind: 'frame', rev: 1, epoch: EPOCH_1, seq: 1, width: 640, height: 360, jpeg };
  const frame2 = { kind: 'frame', rev: 1, epoch: EPOCH_1, seq: 2, width: 640, height: 360, jpeg };
  const frame3 = { kind: 'frame', rev: 2, epoch: EPOCH_1, seq: 3, width: 640, height: 360, jpeg };

  assert.equal(viewer.receiveStatus({
    requestId: 'req-1', viewerId: VIEWER_1, state: 'streaming', retryable: true, actions: ['click', 'type'], rev: 1,
  }), true);

  // Frame 1 accepted; frame 2 on same rev rejected before frame 1 is acknowledged (1-in-flight backpressure).
  assert.equal(viewer.receivePacket(frame1), true);
  assert.equal(viewer.canTakeOver, false);
  assert.equal(viewer.receivePacket(frame2), false);

  // Acking displayed frame 1 unlocks takeover and next frame.
  const ack1 = decodeCommand(viewer.ack(frame1));
  assert.deepEqual(ack1, { type: 'ack', epoch: EPOCH_1, seq: 1 });
  assert.equal(viewer.ack(frame1), null);
  assert.equal(viewer.canTakeOver, true);
  assert.equal(viewer.canClick, false);

  // Take over binds to displayed (epoch, seq) and increments command id.
  const takeOver = decodeCommand(viewer.takeOver());
  assert.deepEqual(takeOver, { type: 'takeOver', epoch: EPOCH_1, seq: 1, id: 1 });
  assert.equal(viewer.pending, true);
  assert.equal(viewer.canTakeOver, false);

  // Host grants control at rev 2 and sends rev-2 frame ahead of rev-2 status.
  assert.equal(viewer.receivePacket({ kind: 'result', id: 1, ok: true, controlId: CONTROL_1, rev: 2 }), true);
  assert.equal(viewer.hasControl, true);
  assert.equal(viewer.frame, undefined);
  assert.equal(viewer.receivePacket(frame3), true);
  // Buffered in `ahead` until rev-2 status arrives.
  assert.equal(viewer.frame, undefined);
  assert.equal(viewer.receiveStatus({
    requestId: 'req-1', viewerId: VIEWER_1, state: 'streaming', retryable: true, actions: ['click', 'type'], rev: 2,
  }), true);
  assert.equal(viewer.frame, frame3);
  assert.equal(viewer.canClick, false);

  // Ack frame 3 -> canClick & canType become true.
  decodeCommand(viewer.ack(frame3));
  assert.equal(viewer.canClick, true);
  assert.equal(viewer.canType, true);

  // Click rejects out-of-range coordinates and binds valid (u, v) to (epoch, seq, controlId).
  assert.equal(viewer.click(-0.01, 0.5), null);
  assert.equal(viewer.click(1, 0.5), null);
  assert.equal(viewer.click(0.5, 1), null);
  const clickCmd = decodeCommand(viewer.click(0.25, 0.75));
  assert.deepEqual(clickCmd, {
    type: 'click', epoch: EPOCH_1, seq: 3, id: 2, controlId: CONTROL_1, u: 0.25, v: 0.75,
  });

  // Stale frame refusal marks staleThrough and requires a newer frame after refresh.
  assert.equal(viewer.receivePacket({ kind: 'result', id: 2, ok: false, reason: 'stale_frame' }), true);
  assert.equal(viewer.reason, 'stale_frame');
  assert.equal(viewer.canClick, false);
  assert.deepEqual(decodeCommand(viewer.refresh()), { type: 'refresh' });

  const frame4 = { kind: 'frame', rev: 2, epoch: EPOCH_1, seq: 4, width: 640, height: 360, jpeg };
  assert.equal(viewer.receivePacket(frame4), true);
  decodeCommand(viewer.ack(frame4));
  assert.equal(viewer.reason, undefined);
  assert.equal(viewer.canType, true);

  // Type enforces UTF-8 <= 4096 bytes and rejects empty strings and lone surrogates.
  assert.equal(viewer.type(''), null);
  assert.equal(viewer.type('\ud800'), null);
  assert.equal(viewer.type('a'.repeat(COMPUTER_LIVE_MAX_TEXT_BYTES + 1)), null);
  assert.equal(viewer.type('中'.repeat(1366)), null); // 1366 * 3 = 4098 > 4096
  const typeCmd = decodeCommand(viewer.type('Hello 世界'));
  assert.deepEqual(typeCmd, {
    type: 'type', epoch: EPOCH_1, seq: 4, id: 3, controlId: CONTROL_1, text: 'Hello 世界',
  });
  // focus_lost keeps control grant intact.
  assert.equal(viewer.receivePacket({ kind: 'result', id: 3, ok: false, reason: 'focus_lost' }), true);
  assert.equal(viewer.hasControl, true);
  assert.equal(viewer.reason, 'focus_lost');

  // Epoch change clears grant.
  const frame5 = { kind: 'frame', rev: 3, epoch: EPOCH_2, seq: 5, width: 640, height: 360, jpeg };
  assert.equal(viewer.receiveStatus({
    requestId: 'req-1', viewerId: VIEWER_1, state: 'streaming', retryable: true, actions: ['click', 'type'], rev: 3,
  }), true);
  assert.equal(viewer.receivePacket(frame5), true);
  assert.equal(viewer.hasControl, false);
});

test('mapWindowTapToNormalized maps taps inside fitted frame and rejects out-of-bounds or invalid sizes', () => {
  assert.deepEqual(mapWindowTapToNormalized(0, 0, 200, 100), { u: 0, v: 0 });
  assert.deepEqual(mapWindowTapToNormalized(100, 25, 200, 100), { u: 0.5, v: 0.25 });
  const edge = mapWindowTapToNormalized(200, 100, 200, 100);
  assert.ok(edge !== null && edge.u >= 0 && edge.u < 1 && edge.v >= 0 && edge.v < 1);
  assert.equal(mapWindowTapToNormalized(-1, 10, 200, 100), null);
  assert.equal(mapWindowTapToNormalized(201, 10, 200, 100), null);
  assert.equal(mapWindowTapToNormalized(10, 10, 0, 100), null);
  assert.equal(mapWindowTapToNormalized(Number.NaN, 10, 200, 100), null);
});

test('dataLaneFailureToComputerLiveReason distinguishes relay_declined, relay_restricted, and protocol reasons', () => {
  const mkFail = (relay) => new DataLaneFailure('unreachable', { kind: 'unsupported' }, relay, 'Node A', 2);
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('declined'), true), 'relay_declined');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('approval-timeout'), true), 'relay_declined');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('busy'), false), 'busy');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('account-limit'), false), 'account-limit');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('signed-out'), false), 'signed-out');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('host-signed-out'), false), 'signed-out');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('forbidden'), false), 'account_mismatch');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('policy'), false), 'policy');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('host-policy'), false), 'policy');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('unsupported'), false), 'update_host');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('no-node'), false), 'no_rd_node');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('no-node'), true), 'relay_restricted');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('unavailable'), true), 'relay_restricted');
  // The computer refusing something else is neither a relay that cannot carry it nor a computer that is gone.
  const refused = (dataReason) => new LaneRequestError({ code: 'restricted', message: 'no', dataReason });
  assert.equal(dataLaneFailureToComputerLiveReason(refused(undefined), true), 'forbidden');
  assert.equal(dataLaneFailureToComputerLiveReason(refused('relay_restricted'), true), 'relay_restricted');
  assert.equal(dataLaneFailureToComputerLiveReason(mkFail('unavailable'), false), 'host_offline');
  assert.equal(dataLaneFailureToComputerLiveReason(new ComputerLiveError(), false), 'capture_failed');
  assert.equal(dataLaneFailureToComputerLiveReason(new DataLaneForbidden('x'), false), 'forbidden');
  assert.equal(
    dataLaneFailureToComputerLiveReason(new LaneRequestError({ code: 'forbidden', message: 'nope', dataReason: 'relay_restricted' }), false),
    'relay_restricted',
  );
  assert.equal(computerLiveReasonCode('screen_recording'), 'screen_recording');
  assert.equal(computerLiveReasonCode('not_a_real_code'), 'unknown');
  assert.equal(computerLiveReasonCode(undefined), undefined);
});

test('ClientDataLane.openComputerLive isolates single computer-live stream and rejects extra streams', async t => {
  const keys = currentCryptoPrimitives();
  const hostPair = await keys.generateX25519KeyPair();
  const devicePair = await keys.generateX25519KeyPair();
  const hostKey = encodeBase64Url(hostPair.publicKey);
  const viewerId = generateComputerLiveUuid();
  const opens = [];
  let helloReceived = null;

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostPair });
      let channel;
      let mux;
      let deliver;
      return {
        onFrame(fn) { deliver = fn; },
        onClose() {},
        close() { mux?.close(); },
        async send(frame) {
          if (channel) return channel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { deliver(bytes); },
            end() {},
            message(msg) {
              if (msg.kind === 'json' && msg.value.type === 'hello') {
                helloReceived = msg.value;
                return channel.send({
                  kind: 'json',
                  value: {
                    type: 'welcome', protocol: 4, role: 'owner',
                    features: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE],
                    resume: 'resume-tok-1',
                    host: { name: 'Mac', platform: 'darwin', version: '1' },
                    addresses: [], device: { id: 'd1', name: 'Phone' }, terminal: false,
                  },
                });
              }
              mux.receive(msg);
            },
          });
          mux = new StreamMux({
            role: 'responder',
            transport: { send(f) { return channel.send(f); } },
            onIncoming({ open, accept }) {
              opens.push(open);
              accept();
            },
          });
          deliver(reply);
        },
      };
    },
    async dialRelay() { throw new Error('offline'); },
  };

  const options = {
    appVersion: '0.2.5',
    osVersion: 'HarmonyOS',
    deviceKey: devicePair,
    host: {
      id: hostKey, hostKey, name: 'Mac', platform: 'darwin', version: '1', route: 'direct',
      addresses: [{ host: '127.0.0.1', port: 12345 }],
    },
    dialer,
    controlFeatures: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE],
  };

  const { lane, stream } = await ClientDataLane.openComputerLive(options, viewerId);
  t.after(() => lane.close());
  assert.ok(helloReceived.features.includes(COMPUTER_LIVE_FEATURE));
  assert.equal(opens.length, 1);
  assert.deepEqual(opens[0].target, { kind: 'core', service: 'computer-live' });
  assert.deepEqual(opens[0].meta, { v: 1, viewerId });

  // A second stream on this dedicated lane is forbidden.
  await assert.rejects(
    lane.openStream({ kind: 'core', service: 'computer-live' }, { meta: { v: 1, viewerId } }),
    DataLaneForbidden,
  );
  // Closing the single stream closes the dedicated lane immediately.
  await stream.cancel();
  assert.equal(lane.closed, true);

  // A data-lane welcome missing computer-live-v1 must fail immediately with DataLaneUnsupported
  // without falling through to P2P, own relays, or sponsored RD relays (issue #5).
  let peerCalls = 0;
  let relayCalls = 0;
  let rdConsentCalls = 0;
  const noFeatureDialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostPair });
      let channel;
      let deliver;
      return {
        onFrame(fn) { deliver = fn; },
        onClose() {},
        close() {},
        async send(frame) {
          if (channel) return channel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { deliver(bytes); },
            end() {},
            message(msg) {
              if (msg.kind === 'json' && msg.value.type === 'hello') {
                return channel.send({
                  kind: 'json',
                  value: {
                    type: 'welcome', protocol: 4, role: 'owner',
                    features: [DATA_LANE_FEATURE],
                    host: { name: 'Mac', platform: 'darwin', version: '1' },
                    addresses: [], device: { id: 'd1', name: 'Phone' }, terminal: false,
                  },
                });
              }
            },
          });
          deliver(reply);
        },
      };
    },
    async dialRelay() { relayCalls++; throw new Error('offline'); },
  };
  const unsupportedOptions = {
    ...options,
    host: {
      ...options.host,
      relay: { id: 'b'.repeat(26), urls: ['https://own.invalid'], own: { url: 'https://own.invalid' } },
    },
    relayTargets: [{ origin: 'https://own.invalid', pin: null, sendsToken: false, own: true }],
    controlFeatures: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE, RD_RELAY_FEATURE, 'p2p-data'],
    dialer: noFeatureDialer,
    async openPeer() { peerCalls++; throw new Error('should not dial peer'); },
    rd: { prepare() { rdConsentCalls++; return Promise.reject(new Error('should not prepare rd')); } },
  };
  let caught;
  try {
    await ClientDataLane.openComputerLive(unsupportedOptions, generateComputerLiveUuid(), {
      async consent() { rdConsentCalls++; return false; },
    });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof DataLaneUnsupported, `expected DataLaneUnsupported, got ${caught?.constructor?.name}`);
  assert.equal(peerCalls, 0);
  assert.equal(relayCalls, 0);
  assert.equal(rdConsentCalls, 0);
  assert.equal(dataLaneFailureToComputerLiveReason(caught, true), 'update_host');
});

test('HostLink.computerLiveConnection advertises features, routes status & purpose rd.prepared, and retires on lock/account', async t => {
  const keys = currentCryptoPrimitives();
  const hostPair = await keys.generateX25519KeyPair();
  const devicePair = await keys.generateX25519KeyPair();
  const hostKey = encodeBase64Url(hostPair.publicKey);
  const relayId = 'b'.repeat(26);
  const relay = { id: relayId, urls: ['https://owner.invalid'] };
  const account = 'acct-1';
  let activeAccount = account;
  let serverChannel;
  const serverMessages = [];
  let serverHello = null;

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostPair });
      let deliver;
      let closed;
      return {
        onFrame(fn) { deliver = fn; },
        onClose(fn) { closed = fn; },
        close() { closed?.(0, ''); },
        async send(frame) {
          if (serverChannel) return serverChannel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          serverChannel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { deliver(bytes); },
            end() {},
            message(msg) {
              if (msg.kind !== 'json') return;
              serverMessages.push(msg.value);
              if (msg.value.type === 'hello') {
                serverHello = msg.value;
                return serverChannel.send({
                  kind: 'json',
                  value: {
                    type: 'welcome', protocol: 4, role: 'owner',
                    features: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE, RD_RELAY_FEATURE],
                    host: { name: 'Mac', platform: 'darwin', version: '1' },
                    addresses: [{ host: '127.0.0.1', port: 12345 }],
                    relay,
                    account,
                    device: { id: 'd1', name: 'Phone' }, terminal: false,
                  },
                });
              }
            },
          });
          deliver(reply);
        },
      };
    },
    async dialRelay() { throw new Error('offline'); },
  };

  let connected = false;
  const link = new HostLink(dialer, {
    appVersion: '0.2.5',
    osVersion: 'HarmonyOS',
    device: { name: 'Phone', model: 'Mate' },
    getAccount: () => activeAccount,
    rdAccess: {
      rdAccountCurrent: v => v === activeAccount,
      allowsRdRelay: () => true,
      isSponsorOrigin: () => false,
      rdGrant: async () => null,
      renewRdGrant: async () => null,
      isRdGrantCurrent: () => true,
      onRdChange: () => () => {},
    },
  }, {
    onState() {},
    onConnected() { connected = true; },
    onReceive() {},
  });
  t.after(() => link.close());

  link.start({
    id: hostKey, hostKey, name: 'Mac', platform: 'darwin', version: '1', route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 12345 }], relay, account,
  }, devicePair);

  for (let i = 0; i < 100 && !connected; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(connected, true);
  assert.ok(serverHello.features.includes(DATA_LANE_FEATURE));
  assert.ok(serverHello.features.includes(COMPUTER_LIVE_FEATURE));

  // Ordinary sendControl rejects computer.live.* spoofing.
  await assert.rejects(link.sendControl(JSON.stringify({ type: 'computer.live.subscribe', requestId: 'x', sessionId: 's' })));

  const statuses = [];
  let disconnects = 0;
  const conn = link.computerLiveConnection(hostKey, 'req-live-1', 'sess-1', s => statuses.push(s), () => { disconnects++; });
  assert.ok(conn);
  await conn.subscribe();
  for (let i = 0; i < 100 && !serverMessages.some(m => m.type === 'computer.live.subscribe'); i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.deepEqual(
    serverMessages.find(m => m.type === 'computer.live.subscribe'),
    { type: 'computer.live.subscribe', requestId: 'req-live-1', sessionId: 'sess-1' },
  );

  // RD prepare includes purpose: 'computer-live-v1' and ignores rd.prepared without matching purpose.
  const rdInfo = { regionId: 's-test', generation: 3, viewerId: VIEWER_1, purpose: COMPUTER_LIVE_FEATURE };
  const prepPromise = conn.options.rd.prepare(rdInfo);
  for (let i = 0; i < 100 && !serverMessages.some(m => m.type === 'rd.prepare'); i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.deepEqual(serverMessages.find(m => m.type === 'rd.prepare'), { type: 'rd.prepare', ...rdInfo });
  await serverChannel.send({ kind: 'json', value: { type: 'rd.prepared', regionId: 's-test', generation: 3, viewerId: VIEWER_1 } });
  await serverChannel.send({ kind: 'json', value: { type: 'rd.prepared', ...rdInfo } });
  assert.equal(await prepPromise, undefined);

  // Host status routes to onStatus; screen lock retires subscription and sends unsubscribe on the open control path.
  await serverChannel.send({
    kind: 'json',
    value: { type: 'computer.live.status', requestId: 'req-live-1', viewerId: VIEWER_1, state: 'ready', retryable: true, rev: 1 },
  });
  for (let i = 0; i < 100 && statuses.length === 0; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(statuses[0].state, 'ready');
  assert.equal(statuses[0].viewerId, VIEWER_1);

  link.setDesktopLocked(true);
  assert.equal(disconnects, 1);
  assert.equal(conn.options.signal.aborted, true);
  for (let i = 0; i < 100 && !serverMessages.some(m => m.type === 'computer.live.unsubscribe'); i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.deepEqual(
    serverMessages.find(m => m.type === 'computer.live.unsubscribe'),
    { type: 'computer.live.unsubscribe', viewerId: VIEWER_1 },
  );

  // Account mismatch retires active Computer Live subscription and terminates the control path.
  link.setDesktopLocked(false);
  const conn2 = link.computerLiveConnection(hostKey, 'req-live-2', 'sess-1', () => {}, () => { disconnects++; });
  assert.ok(conn2);
  activeAccount = 'acct-2';
  link.accountChanged();
  assert.equal(disconnects, 2);
  assert.equal(conn2.options.signal.aborted, true);
  assert.equal(link.signal, 'unreachable');
});

test('HostLink.connectionGeneration ignores metadata pushes and advances on networkChanged / failed move reclaim (issues #1 & #2)', async t => {
  const keys = currentCryptoPrimitives();
  const hostPair = await keys.generateX25519KeyPair();
  const devicePair = await keys.generateX25519KeyPair();
  const hostKey = encodeBase64Url(hostPair.publicKey);
  const relayId = 'c'.repeat(26);
  const relay = { id: relayId, urls: ['https://relay.invalid'] };
  const account = 'acct-1';
  let serverChannel;
  let directCalls = 0;

  const dialer = {
    async dialDirect() {
      directCalls++;
      if (directCalls > 1) throw new Error('probe move failed');
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostPair });
      let deliver;
      let closed;
      return {
        onFrame(fn) { deliver = fn; },
        onClose(fn) { closed = fn; },
        close() { closed?.(0, ''); },
        async send(frame) {
          if (serverChannel) return serverChannel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          serverChannel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { deliver(bytes); },
            end() {},
            message(msg) {
              if (msg.kind !== 'json') return;
              if (msg.value.type === 'hello') {
                return serverChannel.send({
                  kind: 'json',
                  value: {
                    type: 'welcome', protocol: 4, role: 'owner',
                    features: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE],
                    resume: 'resume-tok-1',
                    host: { name: 'Mac', platform: 'darwin', version: '1' },
                    addresses: [{ host: '127.0.0.1', port: 12345 }],
                    relay,
                    account,
                    device: { id: 'd1', name: 'Phone' }, terminal: false,
                  },
                });
              }
              if (msg.value.type === 'ping') {
                return serverChannel.send({ kind: 'json', value: { type: 'pong' } });
              }
            },
          });
          deliver(reply);
        },
      };
    },
    async dialRelay() { throw new Error('relay unavailable'); },
  };

  let connectedCount = 0;
  let readyNotifications = 0;
  const link = new HostLink(dialer, {
    appVersion: '0.2.5',
    osVersion: 'HarmonyOS',
    device: { name: 'Phone', model: 'Mate' },
    getAccount: () => account,
  }, {
    onState() {},
    onConnected() { connectedCount++; },
    onReceive() {},
    onComputerLiveReady() { readyNotifications++; },
  });
  t.after(() => link.close());

  link.start({
    id: hostKey, hostKey, name: 'Mac', platform: 'darwin', version: '1', route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 12345 }], relay, account,
  }, devicePair);

  for (let i = 0; i < 100 && connectedCount === 0; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(connectedCount, 1);
  assert.equal(typeof link.connectionGeneration, 'number');
  const gen1 = link.connectionGeneration;
  const welcome1 = link.welcomeGeneration;
  assert.ok(gen1 >= 1);
  assert.equal(welcome1, 1);

  let retired = 0;
  const conn = link.computerLiveConnection(hostKey, 'req-meta-1', 'sess-1', () => {}, () => { retired++; });
  assert.ok(conn);

  // Routine metadata pushes trigger onConnected(resumed=true) but MUST NOT bump connectionGeneration or retire live stream.
  await serverChannel.send({ kind: 'json', value: { type: 'addresses', addresses: [{ host: '127.0.0.1', port: 12345 }, { host: '10.0.0.2', port: 12345 }] } });
  await serverChannel.send({ kind: 'json', value: { type: 'host.renamed', name: 'Mac Studio' } });
  for (let i = 0; i < 100 && connectedCount < 3; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(connectedCount, 3);
  assert.equal(link.connectionGeneration, gen1);
  assert.equal(link.welcomeGeneration, welcome1);
  assert.equal(retired, 0);
  assert.equal(conn.options.signal.aborted, false);

  // networkChanged() on an already-welcomed link retires active viewer, bumps generation, and notifies readiness.
  const beforeReady = readyNotifications;
  link.networkChanged(false);
  assert.equal(retired, 1);
  assert.ok(link.connectionGeneration > gen1);
  assert.equal(link.welcomeGeneration, welcome1);
  assert.ok(readyNotifications > beforeReady);

  // Foreground return and unlock fire onComputerLiveReady so views recover if their watcher raced the store.
  const readyBeforeFg = readyNotifications;
  link.setForeground(false);
  link.setForeground(true);
  assert.ok(readyNotifications > readyBeforeFg);
  const readyBeforeUnlock = readyNotifications;
  link.setDesktopLocked(true);
  link.setDesktopLocked(false);
  assert.ok(readyNotifications > readyBeforeUnlock);

  // Failed non-standby path move reclaims the original connection, bumps generation, and fires onComputerLiveReady.
  const genBeforeMove = link.connectionGeneration;
  const readyBeforeMove = readyNotifications;
  let moveRetired = 0;
  const connMove = link.computerLiveConnection(hostKey, 'req-move-1', 'sess-1', () => {}, () => { moveRetired++; });
  assert.ok(connMove);
  let attempted = false;
  const failedCandidate = {
    pathKey: 'direct 10.0.0.2:12345',
    // A LAN candidate passes the relay check before its connection attempt fails.
    relayCurrent: true,
    origin: undefined,
    failure: null,
    supportsStandby: false,
    async connectPrepared() {
      attempted = true;
      throw new Error('move candidate failed');
    },
    disconnect() {},
  };
  const moved = await link.move(link.connection, failedCandidate, false);
  assert.equal(attempted, true);
  assert.equal(moved, false);
  assert.equal(moveRetired, 1);
  assert.ok(link.connectionGeneration > genBeforeMove);
  assert.equal(link.welcomeGeneration, welcome1);
  assert.ok(readyNotifications > readyBeforeMove);
});

test('HostLink.welcomeGeneration stays unchanged across network probe and advances on a real reconnect welcome', async t => {
  const keys = currentCryptoPrimitives();
  const hostPair = await keys.generateX25519KeyPair();
  const devicePair = await keys.generateX25519KeyPair();
  const hostKey = encodeBase64Url(hostPair.publicKey);
  const relay = { id: 'd'.repeat(26), urls: ['https://relay.invalid'] };
  const account = 'acct-1';
  let serverChannel;
  let closeCurrent;
  let dialCount = 0;

  const dialer = {
    async dialDirect() {
      dialCount++;
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostPair });
      let deliver;
      let closed;
      let channel;
      closeCurrent = () => closed?.(1006, 'drop');
      return {
        onFrame(fn) { deliver = fn; },
        onClose(fn) { closed = fn; },
        close() { closed?.(0, ''); },
        async send(frame) {
          if (channel) return channel.receive(frame);
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { deliver(bytes); },
            end() {},
            message(msg) {
              if (msg.kind !== 'json') return;
              if (msg.value.type === 'hello') {
                return channel.send({
                  kind: 'json',
                  value: {
                    type: 'welcome', protocol: 4, role: 'owner',
                    features: [DATA_LANE_FEATURE, COMPUTER_LIVE_FEATURE],
                    resume: `resume-tok-${dialCount}`,
                    host: { name: 'Mac', platform: 'darwin', version: '1' },
                    addresses: [{ host: '127.0.0.1', port: 12345 }],
                    relay,
                    account,
                    device: { id: 'd1', name: 'Phone' }, terminal: false,
                  },
                });
              }
              if (msg.value.type === 'ping') {
                return channel.send({ kind: 'json', value: { type: 'pong' } });
              }
            },
          });
          serverChannel = channel;
          deliver(reply);
        },
      };
    },
    async dialRelay() { throw new Error('relay unavailable'); },
  };

  let connectedCount = 0;
  const link = new HostLink(dialer, {
    appVersion: '0.2.18',
    osVersion: 'HarmonyOS',
    device: { name: 'Phone', model: 'Mate' },
    getAccount: () => account,
  }, {
    onState() {},
    onConnected() { connectedCount++; },
    onReceive() {},
  });
  t.after(() => link.close());

  link.start({
    id: hostKey, hostKey, name: 'Mac', platform: 'darwin', version: '1', route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 12345 }], relay, account,
  }, devicePair);

  for (let i = 0; i < 100 && connectedCount < 1; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(link.welcomeGeneration, 1);
  const connGen1 = link.connectionGeneration;

  // Network probe advances connectionGeneration but keeps welcomeGeneration steady across host rename.
  link.networkChanged(false);
  assert.ok(link.connectionGeneration > connGen1);
  assert.equal(link.welcomeGeneration, 1);
  await serverChannel.send({ kind: 'json', value: { type: 'host.renamed', name: 'Mac Pro' } });
  for (let i = 0; i < 100 && connectedCount < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(link.welcomeGeneration, 1);

  // Dropping and completing a real new welcome advances welcomeGeneration.
  closeCurrent();
  link.retry();
  for (let i = 0; i < 150 && connectedCount < 3; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(connectedCount, 3);
  assert.equal(link.welcomeGeneration, 2);
});
